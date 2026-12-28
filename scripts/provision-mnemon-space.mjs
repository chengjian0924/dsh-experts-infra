#!/usr/bin/env node
/**
 * 离线预建 / 体检 mnemon 记忆空间库（2026-12-22 起为**兜底工具**，非部署必选步骤）。
 *
 * 现状：三个空间默认由主会话首用时经 dsh-mnemon 记忆工具自建（`mnemon_memory_bodies` 按 name
 * 查目录 → 缺失才 `mnemon_memory_body_create` → 补启用 → 哨兵条目验库），用户不需要跑本脚本。
 * 本脚本保留用于：① `--check` 离线巡检库在不在（缺失退出码 3，供部署校验/CI）；② 内网想把库
 * 目录名固定成 slug 时的预建；③ 迁移核对。
 *
 * 两条真实边界（同日取证，docs/seams.md §20c）：
 * - 会话的**文件工具**受宿主沙箱（默认 workspace-write）约束，写 ~/.mnemon、~/.dsh 恒为
 *   `Operation not permitted`，danger-full-access 也不转交给记忆工具或它委派的子代理——所以
 *   会话里只能靠记忆工具建库，不能靠 bash；本脚本正是「在宿主会话之外的终端里跑」的那条通道。
 * - **id 不同源**：记忆工具/面板建的空间 id 是 UUID（库目录同名），本脚本建的库目录名是 slug。
 *   同一个 name 两边都建＝两套互不可见的库，只能选一条通道。
 *
 * 用法：
 *   node scripts/provision-mnemon-space.mjs            # 不带参数 = 预建随包默认三空间
 *   node scripts/provision-mnemon-space.mjs experts-kb experts-wiki experts-kb-state
 *   node scripts/provision-mnemon-space.mjs <store...> [--data-dir <base>] [--bin mnemon]
 *                                          [--check | --dry-run] [--json]
 *
 * 默认三空间对应随包配置默认值：`wikiMemoryStore`=experts-wiki（M3 纪要）、
 * `kbMemoryStore`=experts-kb（M10 业务缓存）、`collectorStateStore`=experts-kb-state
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

import { resolveMnemonBin } from '../src/memory.js'

const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
const CLI_TIMEOUT_MS = 30000
/** 与 src/config.js 的三个 store 默认值同源（改默认必须同步这里）。 */
const DEFAULT_STORES = ['experts-wiki', 'experts-kb', 'experts-kb-state']

function usage(code = 2) {
  process.stdout.write(
    'Usage: node scripts/provision-mnemon-space.mjs [store...] [--data-dir <base>] [--bin mnemon]\n' +
      '                                          [--check] [--dry-run] [--json]\n' +
      `  不带 store 参数 = 预建默认三空间 ${DEFAULT_STORES.join(' ')}\n` +
      '  <store> 必须是 ASCII slug（^[A-Za-z0-9][A-Za-z0-9_-]*$）；默认 --data-dir $MNEMON_DATA_DIR 或 ~/.mnemon\n' +
      '  --bin 默认 mnemon：不在 PATH 也能跑，按与插件运行期同款的发现序找可执行文件\n' +
      '       （$MNEMON_CLI_PATH → PATH → ~/.local/bin → /opt/homebrew/bin → /usr/local/bin → /usr/bin）\n' +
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
          '中文名请留在面板的空间 name 上，库 id 用 experts-kb / experts-wiki / experts-kb-state 这类短横线名。\n',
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

function createStore({ invocation, base, store }) {
  const args = ['store', 'create', store, '--data-dir', base]
  const run = spawnSync(invocation.command, [...invocation.argsPrefix, ...args], {
    encoding: 'utf8',
    timeout: CLI_TIMEOUT_MS,
    ...(invocation.env ? { env: invocation.env } : {}),
  })
  if (run.error) {
    return { ok: false, detail: `${run.error.code ?? run.error.name}: ${run.error.message}（bin=${invocation.resolvedPath}）` }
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

// 先定位 CLI 再建库：内网常见形态是 mnemon 装了但不在宿主 PATH 里（同款发现序，无需先 export PATH）。
let invocation = null
if (!opts.check && !opts.dryRun) {
  try {
    invocation = resolveMnemonBin({ bin: opts.bin })
    if (!opts.json) process.stdout.write(`mnemon CLI ${invocation.resolvedPath}${invocation.launcher ? '（JS 入口，经 node 运行）' : ''}\n`)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  }
}

for (const store of opts.stores) {
  const { dir, db } = storePaths(opts.dataDir, store)
  const before = existsSync(db)
  let action = before ? 'exists' : opts.check ? 'missing' : opts.dryRun ? 'would-create' : 'created'
  let detail = before ? db : ''
  if (!before && !opts.check && !opts.dryRun) {
    const run = createStore({ invocation, base: opts.dataDir, store })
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
      '\n收尾（本脚本是离线兜底：正常部署不必跑，主会话首用会自建空间）：\n' +
        '  1. 打开/刷新记忆面板一次，触发宿主扫描 <base>/data 自动登记新空间（登记后默认 active:false）；\n' +
        '  2. 在面板里把开关打开（自动启用只能由用户点）；\n' +
        '  3. 固定源（Memory View）按轮钉住：当前会话**再发一句**即纳入新启用的空间，隔轮 mnemon_recall 自检通了就算可用；\n' +
        '     委派子会话沿用父会话当轮的 pin，不会跨轮追认——所以刚建好那一轮别急着派遣采集；\n' +
        '  注意：记忆工具/面板自建的空间 id 是 UUID（库目录同名），本脚本建的目录名是 slug，\n' +
        '     同一个 name 两边都建＝两套互不可见的库，只能选一条通道；\n' +
        '  插件侧把 wikiMemoryStore / kbMemoryStore / collectorStateStore 配成这里的 slug，' +
          '并确认 dsh-mnemon 的 writeEnabled 非只读。\n',
    )
  }
}

if (opts.check && results.some((r) => r.action === 'missing' || r.action === 'failed')) process.exit(3)
process.exit(failed ? 1 : 0)
