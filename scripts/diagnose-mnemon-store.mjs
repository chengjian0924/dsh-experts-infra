#!/usr/bin/env node
/**
 * diagnose-mnemon-store.mjs — 记忆空间建不出来 / 面板「存储异常」/ shell 里没有 mnemon 的离线体检
 *
 * 触发场景（2026-12-22 内网报障）：部署最新专家插件后 ① 会话里建空间被沙箱拒
 * （workspace-write 不许写用户配置目录）；② 三个空间目录都在，却一个 `mnemon.db`
 * 也没有；③ 终端里 `mnemon` 不在 PATH，于是连自定义数据目录都配不了。
 *
 * 为什么必须在**宿主终端**（会话之外）跑本脚本：
 * - 会话的文件工具与 bash 受 DSH 文件沙箱约束，写 `~/.mnemon`、`~/.dsh` 恒为
 *   `Operation not permitted`；单次申请到的 danger-full-access 也不会转交给
 *   dsh-mnemon 的记忆工具或它委派的写子代理。建库只发生在宿主插件进程的 CLI 通道
 *   （记忆工具）或这个终端里，二者都不经过会话沙箱。
 * - 宿主面板「存储异常」徽标 = dsh-mnemon 健康探针 `mnemon status` 失败；且宿主发现
 *   逻辑跳过没有 `mnemon.db` 的目录（`if (!existsSync(join(storeDir, "mnemon.db")))`）
 *   ⇒ 「目录建了、库没建出来」在面板上等价于「这个空间不存在」。
 * - dsh-mnemon 找 CLI 用的是它自己的发现序（cliPath → `$MNEMON_CLI_PATH` → PATH →
 *   常见安装目录），GUI/容器启动的进程 PATH 与登录终端往往不同：终端 `which mnemon`
 *   有不代表宿主找得到，反之亦然。本脚本复用 src/memory.js 的同序发现，不依赖你的 shell。
 *
 * 用法：
 *   node scripts/diagnose-mnemon-store.mjs [选项]
 *     --data-dir <base>   体检的基础目录（默认 = 插件 wikiMemoryDataDir → $MNEMON_DATA_DIR → ~/.mnemon）
 *     --store <slug>      追加要体检的空间（可重复）
 *     --bin <name|路径>   指定 mnemon CLI（覆盖发现结果）
 *     --dsh-home <dir>    覆盖 ~/.dsh（扫 cordis.patch.yml 用）
 *     --probe             在目标目录建一个临时库再删掉（唯一写盘动作，判定「这里能不能建库」）
 *     --json              机器可读输出
 *
 * 除 `--probe` 外全程只读（含 `mnemon status --readonly` —— CLI 自述「reject writes;
 * create no WAL files」）。退出码：0 未见异常；1 有异常（缺库 / 不可写 / 找不到 CLI / 目录与登记不一致）；2 参数非法。
 *
 * 零依赖、Plain ESM、Node >= 18。
 */

import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { mnemonBinCandidates, resolveMnemonBin } from '../src/memory.js'

// 与 src/config.js 的默认值同源（同 provision 脚本的约定：改默认必须同步这里）。
const DEFAULT_STORES = ['experts-wiki', 'experts-kb', 'experts-kb-state']
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
const CLI_TIMEOUT_MS = 20000
const MNEMON_KEYS = ['storageScope', 'dataDir', 'cliPath', 'memorySpacesScope', 'writeEnabled', 'remoteAccess']

function usage(code = 2) {
  process.stdout.write(
    'Usage: node scripts/diagnose-mnemon-store.mjs [--data-dir <base>] [--store <slug>]... [--bin <mnemon|路径>]\n' +
      '                                          [--dsh-home <dir>] [--probe] [--json]\n' +
      `  默认体检空间：${DEFAULT_STORES.join(' ')}（外加配置里的 store、<base>/data 下扫到的）\n` +
      '  --probe 会在目标目录建一个临时库再删除，是唯一写盘的动作\n',
  )
  process.exit(code)
}

const args = { stores: [], probe: false, json: false }
for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i]
  if (a === '--help' || a === '-h') usage(0)
  else if (a === '--data-dir') args.dataDir = process.argv[++i]
  else if (a === '--store') args.stores.push(process.argv[++i])
  else if (a === '--bin') args.bin = process.argv[++i]
  else if (a === '--dsh-home') args.dshHome = process.argv[++i]
  else if (a === '--probe') args.probe = true
  else if (a === '--json') args.json = true
  else if (a.startsWith('--')) {
    process.stderr.write(`未知参数：${a}\n`)
    usage()
  }
  else if (!args.positional) args.positional = a
}
if (args.positional !== undefined) {
  process.stderr.write(`多余参数：${args.positional}\n`)
  usage()
}
for (const store of args.stores) {
  if (!SLUG.test(store)) {
    process.stderr.write(`非法 store id：${JSON.stringify(store)}（mnemon 只接受 ASCII slug）\n`)
    process.exit(2)
  }
}

const JSON_OUT = args.json
const problems = []
const notes = []
const storeRows = []
/** 中文按两格宽算，否则标签列对不齐。 */
const width = (text) => [...String(text)].reduce((n, char) => n + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿＀-｠￠-￦]/.test(char) ? 2 : 1), 0)
const pad = (text) => String(text) + ' '.repeat(Math.max(1, 28 - width(text)))
let section = 0
const out = (text = '') => {
  if (!JSON_OUT) process.stdout.write(`${text}\n`)
}
const head = (text) => out(`\n== ${++section}. ${text} ==`)
const say = (label, value) => out(`${pad(label)} ${value}`)
const clip = (text, n = 220) => {
  const oneLine = String(text ?? '').trim().replace(/\s*\n\s*/g, ' / ')
  return oneLine.length <= n ? oneLine : `${oneLine.slice(0, n)}…`
}
const accessCode = (path, mode) => {
  try {
    accessSync(path, mode)
    return null
  } catch (error) {
    return error?.code ?? error?.message ?? String(error)
  }
}
const runCli = (cliArgs) => spawnSync(cli.command, [...cli.argsPrefix, ...cliArgs], { encoding: 'utf8', timeout: CLI_TIMEOUT_MS, ...(cli.env ? { env: cli.env } : {}) })

/** `!!js process.env.X?.trim() || 'fallback'` 的有效值推断（只读原文，绝不执行表达式）。 */
function effectiveValue(raw) {
  const envName = /process\.env\.([A-Z0-9_]+)/.exec(raw)?.[1]
  const envValue = envName !== undefined && process.env[envName] !== undefined ? process.env[envName] : undefined
  const literal = /'([^']*)'|(?:\|\|\s*undefined)/.exec(raw)
  const fallback = literal ? (literal[1] ?? '(未设 = 不设该值)') : raw
  return { envName, envValue, effective: envValue ?? fallback }
}

/**
 * 行级扫描 cordis.patch.yml（零依赖：`!!js` 自定义标签会让通用 YAML 解析器直接罢工）。
 * 命中 `- id: <wanted>` 段后，抓 4 空格缩进键，更深缩进的续行拼回上一个键。
 */
function scanPatchConfig(file, wanted) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const found = new Map()
  let capture = false
  let lastKey
  for (const line of text.split('\n')) {
    const entry = /^-\s+(?:id|name):\s*(.+?)\s*$/.exec(line)
    if (entry) {
      const id = entry[1].replace(/^["']|["']$/g, '')
      capture = wanted.has(id) || wanted.has(id.split('/').pop())
      if (capture) found.set('__entry__', id)
      lastKey = undefined
      continue
    }
    if (!capture) continue
    const key = /^ {4}([A-Za-z][\w]*):\s*(.*)$/.exec(line)
    if (key) {
      found.set(key[1], key[2])
      lastKey = key[1]
      continue
    }
    const cont = /^ {6,}(\S.*)$/.exec(line)
    if (cont !== null && lastKey !== undefined) found.set(lastKey, `${found.get(lastKey)} ${cont[1]}`)
  }
  return found.size > 0 ? found : null
}

function profilePatchFiles(dshHome) {
  const list = []
  const root = join(dshHome, 'profiles')
  let names = []
  try {
    names = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() || e.isSymbolicLink()).map((e) => e.name)
  } catch {
    return list
  }
  for (const name of names) {
    const file = join(root, name, 'cordis.patch.yml')
    if (existsSync(file)) list.push({ profile: name, file })
  }
  return list
}

/** 目标路径所在挂载行（fstype 取 mount 自报的字段，不靠猜 statfs magic number）。 */
function mountEntryFor(path) {
  let lines = []
  let fromProc = true
  try {
    lines = readFileSync('/proc/mounts', 'utf8').split('\n')
  } catch {
    fromProc = false
    const run = spawnSync('mount', [], { encoding: 'utf8', timeout: CLI_TIMEOUT_MS })
    if (run.error || run.status !== 0) return null
    lines = (run.stdout ?? '').split('\n')
  }
  let best = null
  for (const line of lines) {
    const text = line.trim()
    if (text === '') continue
    const mountpoint = fromProc ? text.split(/\s+/)[1] : /\son\s(\S+)/.exec(text)?.[1]
    if (mountpoint === undefined || mountpoint === '') continue
    const inside = path === mountpoint || path.startsWith(mountpoint === '/' ? '/x' : `${mountpoint}/`) || mountpoint === '/'
    if (inside && (best === null || mountpoint.length > (fromProc ? best.text.split(/\s+/)[1] : /\son\s(\S+)/.exec(best.text)?.[1] ?? '').length)) {
      best = { text, mountpoint, fstype: fromProc ? text.split(/\s+/)[2] : /\(([^,)]+)/.exec(text)?.[1] }
    }
  }
  return best
}

function readRegistry(base) {
  const file = join(base, 'data', '.dsh-memory-bodies.json')
  if (!existsSync(file)) return { file, bodies: [], missing: true }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return { file, bodies: Array.isArray(parsed?.bodies) ? parsed.bodies : [] }
  } catch (error) {
    return { file, bodies: [], error: error instanceof Error ? error.message : String(error) }
  }
}

// ---------- CLI 定位 ----------
const dshHome = resolve(args.dshHome ?? process.env.DSH_HOME?.trim() ?? join(homedir(), '.dsh'))
out(`宿主环境  platform=${process.platform}  node=${process.version}  home=${homedir()}  DSH_HOME=${dshHome}${process.getuid ? `  uid/gid=${process.getuid()}/${process.getgid()}` : ''}`)
if (process.env.DSH_SESSION_ID || process.env.DSH_SHELL) {
  out(`⚠ 本脚本正跑在 DSH 会话的 shell 里（DSH_SESSION_ID=${process.env.DSH_SESSION_ID ?? '(未设)'}）：`)
  out('   会话的文件沙箱（默认 workspace-write）会把对 ~/.mnemon、~/.dsh 的写探测报成 EPERM，')
  out('   那是**沙箱**在拦，不是文件系统只读。要判断内网那台机器的实情，请在宿主终端（会话之外）重跑本脚本。')
  notes.push('跑在会话 shell 里：下面的「不可写」结论可能被文件沙箱污染，不可当作宿主的真实结论')
}

head('mnemon CLI 定位（与宿主同序：显式路径 → $MNEMON_CLI_PATH → PATH → 常见安装目录）')
let cli = null
try {
  cli = resolveMnemonBin({ bin: args.bin ?? 'mnemon' })
  const version = runCli(['--version'])
  const versionText = version.error ? `${version.error.code ?? version.error.name}: ${version.error.message}` : version.status === 0 ? clip(version.stdout) : `exit ${version.status}: ${clip(version.stderr)}`
  say('命中', cli.resolvedPath + (cli.launcher ? '（JS launcher → 交给本进程 node 跑，钉 ELECTRON_RUN_AS_NODE=1）' : ''))
  say('版本', versionText)
  if (version.error || version.status !== 0) problems.push(`CLI 找到了但跑不起来：${versionText}（${cli.resolvedPath}）`)
} catch (error) {
  const candidates = mnemonBinCandidates({ bin: args.bin ?? 'mnemon' })
  say('命中', `未找到（按宿主同序试过 ${candidates.length} 个候选）`)
  out(`  ${candidates.join('\n  ')}`)
  problems.push('找不到可执行的 mnemon CLI —— 宿主面板的记忆工具走的也是这套发现序，「空间建不出来」与「存储异常」大概率同源')
  notes.push('注意：这里试的是**本终端进程**的 PATH。宿主 GUI 进程的 PATH 可能不同，配绝对路径最稳。')
}

// ---------- 配置回显 ----------
head('相关配置（profile 的 cordis.patch.yml 行级扫描；!!js 表达式按「环境变量优先，否则字面量回退」推断，不执行）')
const patchFiles = profilePatchFiles(dshHome)
const blocks = []
for (const entry of patchFiles) {
  const mnemon = scanPatchConfig(entry.file, new Set(['mnemon', 'dsh-mnemon', '@deepseek-ai/dsh-mnemon']))
  const experts = scanPatchConfig(entry.file, new Set(['dsh-experts']))
  if (mnemon) blocks.push({ ...entry, ns: 'dsh-mnemon', config: mnemon })
  if (experts) blocks.push({ ...entry, ns: 'dsh-experts', config: experts })
}
if (blocks.length === 0) {
  out(`  未读到 ${join(dshHome, 'profiles', '*', 'cordis.patch.yml')} —— 装机布局不同？用 --dsh-home 指准（面板里的实际配置以此为准，本脚本不猜）`)
  notes.push('没读到 profile 配置：下面「基础目录」一节按环境变量/默认值体检')
}
const cfgOf = (ns) => blocks.find((b) => b.ns === ns)?.config
const expertsCfg = cfgOf('dsh-experts') ?? new Map()
const mnemonCfg = cfgOf('dsh-mnemon') ?? new Map()
const show = (map, key, group) => {
  if (!map.has(key)) {
    out(`  ${key}：未配（走内置默认）`)
    return undefined
  }
  const raw = map.get(key)
  const eff = /^!!js/.test(raw) ? effectiveValue(raw) : { effective: raw }
  say(`  ${key} [${group}]`, `${eff.effective}${eff.envName ? `  ← ${eff.envName}=${process.env[eff.envName] ?? '未设'}` : ''}`)
  return eff.effective
}
out(`  配置文件：${blocks.map((b) => `${b.profile}/${b.ns}`).join('、') || '(无)'}`)
const sink = show(expertsCfg, 'wikiSink', 'experts')
const cfgDataDir = show(expertsCfg, 'wikiMemoryDataDir', 'experts')
show(expertsCfg, 'wikiMemoryBin', 'experts')
const cfgStores = [show(expertsCfg, 'wikiMemoryStore', 'experts'), show(expertsCfg, 'kbMemoryStore', 'experts'), show(expertsCfg, 'collectorStateStore', 'experts')].filter((s) => typeof s === 'string' && SLUG.test(s))
const collectorOn = show(expertsCfg, 'collectorEnabled', 'experts')
for (const key of MNEMON_KEYS) show(mnemonCfg, key, 'mnemon')
if (expertsCfg.size === 0) notes.push('没扫到 dsh-experts 的配置段：确认插件在同一个 profile 里装载（`- id: dsh-experts`）')

// ---------- 基础目录 ----------
head('基础目录（插件写入的与宿主扫描的必须同源，否则面板看不到库）')
const baseSource = args.dataDir ? '--data-dir' : typeof cfgDataDir === 'string' && cfgDataDir !== '(未设 = 不设该值)' ? 'wikiMemoryDataDir' : process.env.MNEMON_DATA_DIR ? 'MNEMON_DATA_DIR' : '默认 ~/.mnemon'
const base = resolve(args.dataDir ?? (baseSource === 'wikiMemoryDataDir' ? cfgDataDir : process.env.MNEMON_DATA_DIR?.trim() || join(homedir(), '.mnemon')))
const dataRoot = join(base, 'data')
say('体检基础目录', `${base}  (${baseSource})`)
say('  <base>', existsSync(base) ? `存在，可写性 ${accessCode(base, constants.W_OK) ?? 'writable'}` : '不存在')
say('  <base>/data', existsSync(dataRoot) ? `存在，可写性 ${accessCode(dataRoot, constants.W_OK) ?? 'writable'}` : '不存在')
const mount = existsSync(base) ? mountEntryFor(base) : null
if (mount !== null) say('  所在挂载', `${mount.mountpoint} (${mount.fstype ?? '?'})${/\b(nfs|nfs4|cifs|smbfs|fuse|9p|sshfs)\b/i.test(String(mount.fstype)) ? ' ← 网络/用户态文件系统，sqlite 建库常栽在这儿' : ''}`)
if (!existsSync(dataRoot)) problems.push(`数据根目录不存在：${dataRoot}（首次建库时由 CLI 创建；一直不存在说明建库从来没成功过）`)
else if (accessCode(dataRoot, constants.W_OK)) problems.push(`<base>/data 不可写（${accessCode(dataRoot, constants.W_OK)}）—— sqlite 要写库文件与 -wal/-shm`)
if (mnemonCfg.has('dataDir')) {
  const raw = mnemonCfg.get('dataDir')
  const eff = /^!!js/.test(raw) ? effectiveValue(raw).effective : raw.replace(/^["']|["']$/g, '')
  if (eff && eff !== '(未设 = 不设该值)' && resolve(eff) !== base) problems.push(`dsh-mnemon 的 dataDir=${eff} 与本插件写入的 ${base} 不是同一目录 → 面板扫不到插件写的库`)
}
if (mnemonCfg.get('storageScope') && !String(mnemonCfg.get('storageScope')).includes('custom')) {
  notes.push('dsh-mnemon 的 storageScope 不是 custom：宿主扫的是它自己的默认目录，本脚本这里体检的是 CLI 侧 base，两者若不同源请以面板为准')
}
if (sink !== undefined && sink !== 'mnemon') notes.push(`wikiSink=${sink}：M3 纪要走文件通道，不依赖记忆空间（采集侧仍用空间）`)

// ---------- 空间逐项 ----------
head('空间逐项（<base>/data/<store>/mnemon.db 是宿主认库的硬条件）')
const registry = readRegistry(base)
say('登记清单', `${registry.file}${registry.missing ? '（尚未生成）' : registry.error ? `（读取失败：${registry.error}）` : `（${registry.bodies.length} 条）`}`)
let scanned = []
try {
  scanned = readdirSync(dataRoot, { withFileTypes: true }).filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith('.')).map((e) => e.name)
} catch {
  // 读不到目录：第 3 节已报
}
const stores = [...new Set([...DEFAULT_STORES, ...cfgStores, ...args.stores, ...scanned])]
for (const store of stores) {
  const dir = join(dataRoot, store)
  const db = join(dir, 'mnemon.db')
  const body = registry.bodies.find((b) => b?.id === store || b?.name === store)
  const dirExists = existsSync(dir)
  const dbExists = dirExists && existsSync(db)
  const stat = dbExists ? statSync(db) : null
  const writeCode = dirExists ? accessCode(dir, constants.W_OK) : null
  const status = dbExists ? 'OK' : dirExists ? 'EMPTY-DIR' : 'ABSENT'
  const verdict = status === 'OK' ? '库在' : status === 'EMPTY-DIR' ? '目录建了、库没建出来' : '目录都没有'
  say(store, `${verdict} | db ${dbExists ? `${stat.size}B @ ${stat.mtime.toISOString()}` : '缺失'} | 目录可写 ${dirExists ? (writeCode ?? 'yes') : 'no-dir'} | 属主 ${dirExists ? `${statSync(dir).uid}/${statSync(dir).gid}` : 'n/a'}${body ? ` | 已登记 id=${body.id} active=${body.active === true ? 'true' : 'false'}` : ' | 宿主未登记'}`)
  storeRows.push({ store, dir, db, status, dbSize: stat?.size, dirWritable: dirExists ? writeCode === null : null, registered: body !== undefined, spaceId: body?.id, active: body?.active })
  if (status === 'EMPTY-DIR') {
    problems.push(`${store}：目录存在但没有 mnemon.db —— 宿主发现会跳过它（面板上等价于「没有这个空间」）。这是 CLI 建库时 sqlite 打开失败，不是「建到一半」的中间态`)
    if (writeCode !== null) problems.push(`${store}：目录不可写（${writeCode}）`)
    if (body?.active === true) problems.push(`${store}：登记清单里 active=true 却没有库 → 面板必然显示「存储异常」（那个徽标就是 mnemon status 探针失败）`)
    if (mount !== null && /\b(nfs|nfs4|cifs|smbfs|fuse|9p|sshfs)\b/i.test(String(mount.fstype))) problems.push(`${store}：位于 ${mount.fstype} 挂载（${mount.mountpoint}）—— 换本地卷再建库`)
  }
  if (status === 'OK' && writeCode !== null) problems.push(`${store}：库在但目录不可写（${writeCode}）—— 写入会失败`)
  if (status === 'OK' && body === undefined) notes.push(`${store}：有库但未进登记清单 → 宿主读路径扫描后自动登记（默认 active:false，需在面板手动打开）`)
  if (status === 'OK' && body?.active === false) notes.push(`${store}：已登记但 active=false → 固定源（Memory View）里读不到它，面板打开开关即可`)
}
if (scanned.length > 0) out(`  磁盘上扫到的空间目录：${scanned.join(' ')}`)
const ghostBodies = registry.bodies.map((b) => b?.id).filter((id) => typeof id === 'string' && !stores.includes(id))
if (ghostBodies.length > 0) problems.push(`登记清单里有 ${ghostBodies.length} 个空间在 <base>/data 下没有对应目录（${ghostBodies.join(' ')}）—— 面板会列出它们，但库文件已不在（换过 dataDir、被清理，或登记来自别的机器）`)
const uuidDirs = scanned.filter((name) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(name))
if (uuidDirs.length > 0) notes.push(`UUID 命名的库目录（${uuidDirs.join(' ')}）= 记忆工具/面板那条通道建的；slug 目录 = CLI/脚本通道。两条通道并存即两套互不可见的库`)

// ---------- 健康探针 ----------
if (cli !== null) {
  head('宿主健康探针等价（`mnemon status --readonly`：不写盘、不建 WAL）')
  const targets = storeRows.filter((row) => row.status === 'OK')
  if (targets.length === 0) out('  没有带库的空间可探（先解决「空间逐项」一节的缺库问题）')
  for (const row of targets) {
    const run = runCli(['status', '--store', row.store, '--data-dir', base, '--readonly'])
    if (run.error) {
      out(`- ${row.store}：探针跑不起来 ${run.error.code ?? run.error.name}: ${run.error.message}`)
      problems.push(`${row.store}：探针进程异常`)
      continue
    }
    if (run.status !== 0) {
      out(`- ${row.store}：探针失败 exit ${run.status}：${clip(run.stderr || run.stdout)}`)
      problems.push(`${row.store}：宿主面板会显示「存储异常」（原文见上；unable to open database file (14) 这类通常就是盘或权限问题）`)
      continue
    }
    const size = /"db_size_bytes"\s*:\s*(\d+)/.exec(run.stdout)?.[1] ?? '?'
    out(`- ${row.store}：探针 OK（db ${size}B）`)
  }
}

// ---------- 建库写盘实测 ----------
if (cli !== null && args.probe) {
  head('建库写盘实测（--probe：建临时库 → 验库 → 删）')
  const probe = 'dsh-experts-doctor'
  const created = runCli(['store', 'create', probe, '--data-dir', base])
  const probeDb = existsSync(join(dataRoot, probe, 'mnemon.db'))
  if (created.error) out(`- store create：${created.error.code ?? created.error.name}: ${created.error.message}`)
  else out(`- store create：exit ${created.status ?? '?'} ${clip(created.stderr || created.stdout)}`)
  out(`- 临时库落盘：${probeDb ? '是 → 这个目录能建库，故障在别处（配置不同源 / 宿主 PATH / 固定源）' : '否 → 复现故障：CLI 能建目录，sqlite 建不出库'}`)
  if (!probeDb) problems.push(`${base} 建不出库（store create 之后没有 ${probe}/mnemon.db）。对照 README「存储异常」排查表四因：网络盘 / 属主 uid / 满盘 / CLI 版本（本机验证版本 0.2.15）`)
  const removed = runCli(['store', 'remove', probe, '--data-dir', base])
  out(`- 清理：${removed.status === 0 ? '临时库已删（registry 同步剪枝）' : `删除失败 exit ${removed.status}：${clip(removed.stderr || removed.stdout)} → 手动跑 mnemon store remove ${probe} --data-dir ${base}`}`)
}

// ---------- 结论 ----------
head(problems.length === 0 ? '结论：未发现异常' : `结论：${problems.length} 项异常`)
for (const problem of problems) out(`! ${problem}`)
for (const note of notes) out(`· ${note}`)
out()
out('处置顺序（会话里一条都做不了——文件沙箱与固定源都发生在会话之外/跨轮）：')
out('  A. 先让宿主找得到 CLI：把 mnemon 装到宿主进程 PATH 里，或设 MNEMON_CLI_PATH=<绝对路径>')
out('     （dsh-mnemon 与本插件同认这一个），或在面板把 dsh-mnemon 的 cliPath / 本插件的 wikiMemoryBin')
out('     配成绝对路径。改环境变量需重启宿主才生效。')
out('  B. 若出现 EMPTY-DIR：把库换到本地卷——面板设 dsh-mnemon storageScope=custom + dataDir=<本地卷>，')
out('     本插件 wikiMemoryDataDir 指同一基础目录；删掉空目录，重跑本脚本加 --probe 确认能建库，')
out(`     再 node ${join('scripts', 'provision-mnemon-space.mjs')}${cli ? ` --bin ${cli.resolvedPath}` : ''} --data-dir ${base} 预建（或让主会话首用自建）。`)
out(`  C. 只想先把专家团跑起来：wikiSink=file${collectorOn !== undefined && collectorOn !== 'false' ? ' + collectorEnabled=false（采集开关要求 wikiSink=mnemon，不同关会 fail loud）' : ''}，改完重启宿主。`)
out('  D. 别在会话里建空间/建库：文件工具写 ~/.mnemon 恒 EPERM，danger-full-access 也不转交给记忆工具；')
out('     固定源按轮钉住——根会话 create/启用后隔一轮才追认，委派子会话跨轮不追认。')

if (JSON_OUT) {
  process.stdout.write(`${JSON.stringify({ base, dataRoot, cli: cli?.resolvedPath ?? null, mount: mount?.text ?? null, config: { wikiSink: sink, collectorEnabled: collectorOn, dshMnemonDataDir: mnemonCfg.get('dataDir') ?? null }, stores: storeRows, problems, notes }, null, 2)}\n`)
}
process.exit(problems.length > 0 ? 1 : 0)
