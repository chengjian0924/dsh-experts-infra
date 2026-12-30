#!/usr/bin/env node
/**
 * replay-wiki-turn.mjs — 用真实会话日志离线复跑 M3 留痕链路（只读，不写任何库）。
 *
 * 为什么需要它：M3 的代码改动要重启宿主才生效（纯 ESM、cordis 静态装载，没有免重启的
 * 重载通道），于是「改完想验」和「能验」之间隔着一轮重启。本脚本把某个会话里**真实那一轮
 * 的事件帧**喂给当前 `src/wiki.js` 的状态机，LLM 流与 `mnemon` 进程都用假件顶掉，因此
 * 回答的是「新逻辑遇到这轮真实材料会产出什么」，而不是「运行中的旧进程产出了什么」：
 *   - 写进库的正文（含「归档」行、四节形状）
 *   - `mnemon remember` 的完整参数（`--tags` 是否带全 origin/trigger/team）
 *   - `plugin:dsh-experts/wiki` 记录的字段（outcome / stage / code / chars / origin / trigger）
 *   - 空正文那一支：必须 `failed` + `WIKI_EMPTY_SUMMARY` + **零 spawn**（不落空壳）
 *
 * 它不证明的事（仍须重启后真机走一轮）：真实 `mnemon` CLI 是否可执行、真实模型是否吐正文、
 * 宿主记录通道的实际落盘。脚本会把这些边界打印出来，别让离线结论冒充真机结论。
 *
 * 用法：
 *   node scripts/replay-wiki-turn.mjs --turn 20                     # 本会话最近一轮（默认日志）
 *   node scripts/replay-wiki-turn.mjs --log <session.v4.jsonl.zstd> --turn 1
 *   node scripts/replay-wiki-turn.mjs --turn 20 --mode empty        # 复现空正文支路
 *   node scripts/replay-wiki-turn.mjs --list                        # 列出可复跑的轮次
 *   DSH_EXPERTS_LOG=<path> 覆盖默认日志路径
 *
 * 只读：读会话日志与 `~/.dsh`，写操作全部走假件；退出码 0=跑通，2=找不到该轮，3=依赖缺失。
 */
import { readFileSync, existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { decompressLog } from './session-frames.mjs'
import { createWikiTracker } from '../src/wiki.js'
import { resolveConfig } from '../src/config.js'

const GOOD_SUMMARY = [
  '### 结论',
  '（假件正文）先小范围试点，一个月后复核。',
  '### 依据',
  '本轮真实对话材料与派遣回传。',
  '### 风险',
  '数据口径未统一即定档期。',
  '### 待办',
  '下轮补部门对照表。',
].join('\n')

/** 工作区路径 → 宿主会话目录名（`--Users-…--`，非词字符全替为 `-`）。 */
function workspaceSlug(cwd) {
  return `--${cwd.replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '')}--`
}

function parseArgs(argv) {
  const out = { mode: 'nonempty', turn: null, log: process.env.DSH_EXPERTS_LOG ?? null, list: false }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--list') out.list = true
    else if (a === '--turn') out.turn = Number(argv[++i])
    else if (a === '--log') out.log = argv[++i]
    else if (a === '--mode') out.mode = argv[++i]
    else if (a === '--help' || a === '-h') out.help = true
    else {
      process.stderr.write(`replay-wiki-turn: 未知参数 ${a}（--help 看用法）\n`)
      process.exit(2)
    }
  }
  return out
}

function loadEvents(logPath, turn) {
  if (!existsSync(logPath)) {
    throw new Error(`SESSION_LOG_NOT_FOUND: ${logPath}（用 --log 指定会话日志）`)
  }
  const lines = decompressLog(readFileSync(logPath)).toString('utf8').split('\n').filter(Boolean)
  const all = []
  for (const line of lines) {
    try {
      all.push(JSON.parse(line))
    } catch {
      /* 一帧解不开不影响找轮次；真机读取由宿主负责 */
    }
  }
  return all
}

function turnWindow(all, turn) {
  const startIdx = all.findIndex((e) => e.type === 'turn/start' && e.data?.turn === turn)
  const endIdx = all.findIndex((e) => e.type === 'turn/end' && e.data?.turn === turn)
  if (startIdx < 0 || endIdx < 0) return null
  // 模型锁存读 request/context / model/selection，它们出现在轮次之前——把窗口前最近一条带上
  const ctxIdx = all
    .map((e, i) => (e.type === 'request/context' || e.type === 'model/selection' ? i : -1))
    .filter((i) => i >= 0 && i < startIdx)
    .pop()
  return [...(ctxIdx === undefined ? [] : [all[ctxIdx]]), ...all.slice(startIdx, endIdx + 1)]
}

function fakeSpawn(sink) {
  return (bin, args) => {
    sink.push({ bin, args })
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => {}
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from(JSON.stringify({ action: 'added', id: 'replay-insight-id', ids: ['replay-insight-id'] })))
      child.emit('close', 0)
    })
    return child
  }
}

function buildTracker({ mode, spawns, records, streamCalls, dshHome }) {
  const empty = mode === 'empty'
  const resolved = resolveConfig({
    wikiSink: 'mnemon',
    wikiMemoryStore: 'experts-wiki',
    wikiTriggerScope: 'expert-load',
  })
  const session = { header: { id: 'replay-session', origin: undefined }, append: () => {} }
  const tracker = createWikiTracker({
    resolved,
    dshHome,
    llm: {
      stream: (options) => {
        streamCalls.push(options)
        return (async function* stream() {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          if (!empty) yield { type: 'text-delta', index: 0, text: GOOD_SUMMARY }
          // 真机取证形态：收尾块里的 text 是空的（src/wiki.js readStreamText 不得拿它覆盖已累积正文）
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '' } }
          yield { type: 'finish', reason: { kind: empty ? 'max-tokens' : 'stop' } }
        })()
      },
    },
    logger: { warn: (message) => records.push({ type: 'WARN', data: String(message).slice(0, 300) }) },
    model: () => ({ provider: 'replay', model: 'fake' }),
    now: () => new Date(),
    signalFactory: () => new AbortController().signal,
    spawn: fakeSpawn(spawns),
    resolveBin: () => ({ command: 'mnemon', argsPrefix: [], env: undefined, resolvedPath: 'mnemon', launcher: false }),
    recordSink: (ignoredSession, type, data) => records.push({ type, data }),
  })
  return { tracker, session }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    process.stdout.write('用法：node scripts/replay-wiki-turn.mjs [--log <session.v4.jsonl.zstd>] [--turn N] [--mode nonempty|empty] [--list]\n')
    return
  }
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  let logPath = opts.log
  if (!logPath) {
    // 默认取本工作目录下最近改动的会话日志（一个工作区往往有几十条）
    const wsDir = join(home, 'sessions', workspaceSlug(process.cwd()))
    if (!existsSync(wsDir)) {
      process.stderr.write(`replay-wiki-turn: 会话目录不存在 ${wsDir}，请显式传 --log <path>\n`)
      process.exit(3)
    }
    const { readdirSync, statSync } = await import('node:fs')
    const found = readdirSync(wsDir)
      .map((name) => join(wsDir, name, 'session.v4.jsonl.zstd'))
      .filter((p) => existsSync(p))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    if (found.length === 0) {
      process.stderr.write(`replay-wiki-turn: ${wsDir} 下没有 v4 会话日志\n`)
      process.exit(3)
    }
    logPath = found[0]
  }
  if (!existsSync(logPath)) {
    process.stderr.write(`SESSION_LOG_NOT_FOUND: ${logPath}（用 --log 指定会话日志）\n`)
    process.exit(3)
  }
  const all = loadEvents(logPath, opts.turn)

  if (opts.list) {
    const turns = all
      .filter((e) => e.type === 'turn/end')
      .map((e) => e.data?.turn)
      .filter((t) => typeof t === 'number')
    process.stdout.write(`${JSON.stringify({ log: logPath, turns: [...new Set(turns)].slice(-40) }, null, 2)}\n`)
    return
  }
  if (!Number.isInteger(opts.turn)) {
    process.stderr.write('replay-wiki-turn: 需要 --turn N（先用 --list 看有哪些轮）\n')
    process.exit(2)
  }
  const events = turnWindow(all, opts.turn)
  if (events === null) {
    process.stderr.write(`replay-wiki-turn: 日志里没有 turn ${opts.turn} 的完整窗口（--list 看可用轮次）\n`)
    process.exit(2)
  }

  const spawns = []
  const records = []
  const streamCalls = []
  const dshHome = existsSync(join(home, 'profiles')) ? `${home}${home.endsWith('/') ? '' : '/'}` : tmpdir()
  const { tracker, session } = buildTracker({ mode: opts.mode, spawns, records, streamCalls, dshHome })
  for (const event of events) await tracker.onEvent(session, event)
  await new Promise((resolve) => setTimeout(resolve, 400))

  const remember = spawns[0]
  const body = remember ? remember.args.find((a) => typeof a === 'string' && a.startsWith('## ')) ?? null : null
  const tagAt = remember ? remember.args.indexOf('--tags') : -1
  const wikiRecords = records.filter((r) => String(r.type).endsWith('plugin:dsh-experts/wiki') || String(r.type) === 'plugin:dsh-experts/wiki')
  process.stdout.write(`${JSON.stringify({
    log: logPath,
    turn: opts.turn,
    mode: opts.mode,
    eventsFed: events.length,
    llmStreamCalls: streamCalls.length,
    spawnCount: spawns.length,
    tags: tagAt >= 0 ? remember.args[tagAt + 1] : null,
    record: wikiRecords.map((r) => r.data),
    warnings: records.filter((r) => r.type === 'WARN').map((r) => r.data),
    bodyChars: body ? [...body].length : 0,
    body,
  }, null, 2)}\n`)
  process.stdout.write('\n注意：假件顶掉了真实模型与 mnemon CLI；真机是否可写、模型是否吐正文仍须重启宿主后走一轮（README P4 排查表）。\n')
}

main().catch((error) => {
  process.stderr.write(`replay-wiki-turn failed: ${error?.stack ?? error}\n`)
  process.exit(1)
})
