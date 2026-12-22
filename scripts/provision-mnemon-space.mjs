#!/usr/bin/env node
/**
 * 部署期预建 mnemon 记忆空间库（P4 采集 / M3 纪要的写侧前置）。
 *
 * 为什么需要这个脚本：采集子会话的文件工具跑在宿主沙箱里（默认 workspace-write），
 * 写 ~/.mnemon、~/.dsh 恒为 `Operation not permitted`，而且 danger-full-access 的申请
 * 不会转交给 dsh-mnemon 的记忆工具、也不会转交给它自己委派的写子代理——所以「让专家
 * 插件自己在记忆空间里新建目录」在任何沙箱策略下都走不通（2026-12-22 内网复现取证）。
 * 空间的建库动作必须在宿主会话之外做一次：终端里跑本脚本（或给该会话 full-access 后
 * 由脚本调用），空间本身则只需在面板里启用。
 *
 * 用法：
 *   node scripts/provision-mnemon-space.mjs            # 不带参数 = 预建随包默认三空间
 *   node scripts/provision-mnemon-space.mjs kb-digest chat-digest kb-state
 *   node scripts/provision-mnemon-space.mjs <store...> [--data-dir <base>] [--bin mnemon]
 *                                          [--check | --dry-run] [--json]
 *
 * 默认三空间对应随包配置默认值：`wikiMemoryStore`=chat-digest（M3 纪要）、
 * `kbMemoryStore`=kb-digest（M10 业务缓存）、`collectorStateStore`=kb-state
 * （2026-12-22 起采集状态是这里的一条全局记忆，不再是文件）。改了配置就把
 * 实际 slug 作为参数传进来。
 *
 * 默认 --data-dir `$MNEMON_DATA_DIR` 或 `~/.mnemon`，与 dsh-mnemon 宿主发现的基础目录一致
 * （库文件落在 `<base>/data/<store>/mnemon.db`，宿主扫描后以 slug 为空间 id 登记）。
 * store id 必须是 ASCII slug：中文库名会被 mnemon CLI 拒（`invalid store name`）。
 *
 * 退出码：0 全部就绪；1 建库失败/CLI 不可用；2 参数非法；3 --check 模式下有空间缺失。
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
const CLI_TIMEOUT_MS = 30000
/** 与 src/config.js 的三个 store 默认值同源（改默认必须同步这里）。 */
const DEFAULT_STORES = ['chat-digest', 'kb-digest', 'kb-state']

function usage(code = 2) {
  process.stdout.write(
    'Usage: node scripts/provision-mnemon-space.mjs [store...] [--data-dir <base>] [--bin mnemon]\n' +
      '                                          [--check] [--dry-run] [--json]\n' +
      `  不带 store 参数 = 预建默认三空间 ${DEFAULT_STORES.join(' ')}\n` +
      '  <store> 必须是 ASCII slug（^[A-Za-z0-9][A-Za-z0-9_-]*$）；默认 --data-dir $MNEMON_DATA_DIR 或 ~/.mnemon\n' +
      '  --check  只体检不建库（缺失即退出码 3）\n' +
      '  --dry-run 只打印将要执行的命令\n',
  )
  process.exit(code)
}

function parseArgs(argv) {
  const out = { stores: [], bin: 'mnemon', dataDir: process.env.MNEMON_DATA_DIR?.trim() || join(homedir(), '.mnemon'), check: false, dryRun: false, json: false }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--help' || a === '-h') usage(0)
    else if (a === '--bin') out.bin = argv[++i] ?? usage()
    else if (a === '--data-dir') out.dataDir = argv[++i] ?? usage()
    else if (a === '--check') out.check = true
    else if (a === '--dry-run') out.dryRun = true
    else if (a === '--json') out.json = true
    else if (a.startsWith('--')) {
      process.stderr.write(`未知参数：${a}\n`)
      usage()
    } else out.stores.push(a)
  }
  if (out.stores.length === 0) {
    out.stores = [...DEFAULT_STORES]
    out.usedDefaults = true
  }
  if (out.check && out.dryRun) {
    process.stderr.write('--check 与 --dry-run 互斥\n')
    process.exit(2)
  }
  const seen = new Set()
  for (const store of out.stores) {
    if (!SLUG.test(store)) {
      process.stderr.write(
        `非法 store id：${JSON.stringify(store)}。mnemon 只接受 ASCII slug（^[A-Za-z0-9][A-Za-z0-9_-]*$）；` +
          '中文名请留在面板的空间 name 上，库 id 用 kb-digest / chat-digest / kb-state 这类短横线名。\n',
      )
      process.exit(2)
    }
    if (seen.has(store)) continue
    seen.add(store)
  }
  out.stores = [...seen]
  out.dataDir = resolve(out.dataDir)
  return out
}

/** 宿主扫描登记的空间清单（读不到不算失败：登记发生在宿主读路径上）。 */
function readRegistry(base) {
  const file = join(base, 'data', '.dsh-memory-bodies.json')
  if (!existsSync(file)) return { file, bodies: [] }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return { file, bodies: Array.isArray(parsed?.bodies) ? parsed.bodies : [] }
  } catch (error) {
    return { file, bodies: [], error: error instanceof Error ? error.message : String(error) }
  }
}

function storePaths(base, store) {
  return { dir: join(base, 'data', store), db: join(base, 'data', store, 'mnemon.db') }
}

function createStore({ bin, base, store }) {
  const args = ['store', 'create', store, '--data-dir', base]
  const run = spawnSync(bin, args, { encoding: 'utf8', timeout: CLI_TIMEOUT_MS })
  if (run.error) {
    return { ok: false, detail: `${run.error.code ?? run.error.name}: ${run.error.message}（bin=${bin}；确认 mnemon CLI 已装并在 PATH，或用 --bin 指到可执行文件）` }
  }
  if (run.status !== 0) {
    const noise = [run.stderr, run.stdout].filter(Boolean).join('\n').trim().split('\n').slice(0, 3).join(' / ')
    return { ok: false, detail: `exit ${run.status}: ${noise || '(无输出)'}` }
  }
  return { ok: true, detail: (run.stdout ?? '').trim().split('\n')[0] || 'ok' }
}

const opts = parseArgs(process.argv.slice(2))
const registry = readRegistry(opts.dataDir)
const results = []
let failed = false

for (const store of opts.stores) {
  const { dir, db } = storePaths(opts.dataDir, store)
  const before = existsSync(db)
  let action = before ? 'exists' : opts.check ? 'missing' : opts.dryRun ? 'would-create' : 'created'
  let detail = before ? db : ''
  if (!before && !opts.check && !opts.dryRun) {
    const run = createStore({ bin: opts.bin, base: opts.dataDir, store })
    action = run.ok ? 'created' : 'failed'
    detail = run.detail
    if (!run.ok) failed = true
  }
  const body = registry.bodies.find((b) => b?.id === store || b?.name === store)
  results.push({
    store,
    dir,
    db,
    action,
    detail,
    registered: body !== undefined,
    spaceId: body?.id,
    active: body?.active,
  })
}

if (opts.json) {
  process.stdout.write(JSON.stringify({ dataDir: opts.dataDir, registryFile: registry.file, registryError: registry.error, results }, null, 2) + '\n')
} else {
  process.stdout.write(`基础目录 ${opts.dataDir}（登记清单 ${registry.file}${registry.error ? `，读取失败：${registry.error}` : ''}）\n`)
  for (const r of results) {
    const state = {
      exists: '库已存在，跳过',
      'would-create': '待创建（--dry-run，未执行）',
      created: `已执行 mnemon store create${r.detail ? ` → ${r.detail}` : ''}`,
      missing: '库缺失（--check 未创建）',
      failed: `建库失败：${r.detail}`,
    }[r.action]
    process.stdout.write(`- ${r.store}：${state}\n  db ${r.db}\n`)
    if (r.registered) process.stdout.write(`  宿主登记：id=${r.spaceId}，active=${r.active === true ? 'true' : 'false'}\n`)
    else process.stdout.write('  宿主登记：尚未出现（宿主读路径会扫描 <base>/data/* 并自动登记）\n')
  }
  if (!opts.check && !failed) {
    process.stdout.write(
      '\n收尾三步（缺一步面板就看不到或写不进）：\n' +
        '  1. 打开/刷新记忆面板一次，触发宿主扫描 <base>/data 自动登记新空间；\n' +
        '  2. 新登记的空间默认 active:false，在面板里把开关打开（自动启用只能由用户点）；\n' +
        '  3. 新开一个**会话**再派遣——已钉住旧 View 的会话不追认新空间，它派出的子会话也沿用同一 View（无效）；必要时重启宿主；\n' +
        '     自检：新会话里 mnemon_recall(memoryBodyIds=[该空间 id]) 通了才算可用；\n' +
        '  插件侧把 wikiMemoryStore / kbMemoryStore / collectorStateStore 配成这里的 slug，' +
          '并确认 dsh-mnemon 的 writeEnabled 非只读。\n',
    )
  }
}

if (opts.check && results.some((r) => r.action === 'missing' || r.action === 'failed')) process.exit(3)
process.exit(failed ? 1 : 0)
