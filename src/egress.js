/**
 * M4 — egress gating for expert sub-sessions (banking compliance).
 *
 * Once a team's expert tree is running, none of its sessions (the lead child,
 * its specialists, and any further descendants) may reach the outside world:
 * `tools/pre-execute` denies the configured web tools outright. Optionally,
 * with `wikiReadEnabled=false`, the same gate stops expert sessions from
 * reading the wiki file through file/shell tools (wikiSink=file), and denies
 * the dsh-mnemon memory recall tools (wikiSink=mnemon, P2), so the read-side
 * kill switch is deterministic and not only a prompt policy — on both read
 * paths. Write-side mnemon tools are not touched: M3 writes via the external
 * CLI, never through in-session tools.
 *
 * When `egressMcpAllowServers` is configured (an allowlist of MCP server
 * names), the gate additionally denies every `mcp__<server>__<tool>` call
 * inside expert trees whose server is not on the list — knowledge-channel
 * servers stay reachable while everything else (including outbound MCP) is
 * blocked. Left unset, MCP tools pass through (v0.1 compatibility).
 *
 * Session attribution comes from the `subagent/catalog` events observed on the
 * `session/event` feed (docs/seams.md S2/S4): a catalog entry whose label
 * matches the team lead/expert protocol seeds a gated tree; every later
 * catalog emitted by a session already inside the tree extends it. Main
 * sessions are never gated — the user keeps full web access.
 *
 * The label vocabulary is M4's own (`TREE_LABEL` below), not the M3 trigger's
 * `LEAD_LABEL`: compliance gating must cover the coordinator and collector
 * children the dispatch protocol actually emits, while M3 must keep on
 * summarizing only lead/expert turns.
 *
 * The guard is best-effort by construction (v1): it fires only for children
 * created while the plugin was loaded, and matching is on tool name / argument
 * strings, not sandbox enforcement. Deny messages are model-facing.
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveWikiPath } from './wiki.js'
import { mcpServerOfToolName } from './mcp.js'
import { createRecordChannel, RECORD_NAMESPACE } from './record.js'

const TREE_LIMIT = 1024 // bounded session tree; oldest roots are not evicted, inserts stop instead

const WEB_TOOL_FALLBACK = ['web_search', 'web_fetch'] // documented blacklist names when config stays default

/**
 * MCP tools that leave the building even when the knowledge server is allowlisted.
 * `kb_upload_files` is the only outbound write channel on the simulated intranet
 * mirror (and on the real package it uploads documents), so a gated expert session
 * must never reach it — reading the knowledge base stays allowed, publishing to it
 * is an outward write. Exact names, matched case-insensitively like the web list.
 */
const KB_WRITE_TOOLS = ['mcp__kb__kb_upload_files']

/**
 * M4 tree labels (2026-12-28 audit fix). The gate has to cover **every** role the
 * composed dispatch protocol emits, i.e. `<team> lead` / `coordinator` / `collector`
 * / `expert:<id>`. This is deliberately NOT `src/wiki.js`'s `LEAD_LABEL`: that matcher
 * is the M3 summary trigger and must keep `collector` out of it (tests/guard.test.js
 * pins it, seams §18 — a collection run must not get its own wiki section). Sharing one
 * regex silently left coordinator and collector children with full web access, which the
 * 2026-12-28 probe measured (`<team> collector` child: web_search/web_fetch allowed).
 * Compliance needs its own axis, so M4 owns its label vocabulary here.
 */
const TREE_LABEL = /^([a-z0-9]+(?:-[a-z0-9]+)*)\s+(?:lead|coordinator|collector|expert:\S+)$/
/** Lenient twin of the M3 matcher: Chinese team labels are a display-layer concern. */
const TREE_LABEL_LENIENT = /^(\S{2,60})\s+(?:lead|coordinator|collector|expert:\S+)(?:\s*[（(][^\n）)]{0,60}[）)])?$/

export function isTreeLabel(label) {
  const text = typeof label === 'string' ? label : ''
  return TREE_LABEL.test(text) || TREE_LABEL_LENIENT.test(text)
}

/**
 * dsh-mnemon read/traversal tool names as registered app-level by the plugin
 * (CLAUDE.md ledger: tools are model-visible without the `mcp__` prefix).
 * `mnemon_view_route`/`mnemon_view_action` are envelope-driven but read-only,
 * so they ride the same list. Write-side tools are deliberately absent.
 */
const MEMORY_RECALL_TOOLS = new Set([
  'mnemon_recall',
  'mnemon_related',
  'mnemon_memory_bodies',
  'mnemon_view_route',
  'mnemon_view_action',
])

/**
 * Build the registry + gate pair.
 *
 * @param services - `{ resolved, dshHome?, logger?, now? }`.
 * @returns `{ onEvent, onPreExecute, isGatedSession, gatedCount }` —
 *   `onEvent` wires into the shared `session/event` listener, `onPreExecute`
 *   into `ctx.on('tools/pre-execute', …)`.
 */
export function createEgressGuard(services) {
  const { resolved, logger } = services
  const record = createRecordChannel(services, logger, 'egress')
  const blockedEntries = (resolved.egressBlockedTools ?? WEB_TOOL_FALLBACK).map((name) => name.toLowerCase())
  const blockedExact = new Set(blockedEntries.filter((name) => !name.endsWith('*')))
  const blockedPrefixes = blockedEntries.filter((name) => name.endsWith('*')).map((name) => name.slice(0, -1))
  const kbWriteExact = new Set(KB_WRITE_TOOLS.map((name) => name.toLowerCase()))
  const mcpAllow =
    resolved.egressMcpAllowServers === undefined
      ? undefined
      : new Set(resolved.egressMcpAllowServers.map((server) => server.toLowerCase()))
  const gateWikiReads = resolved.wikiReadEnabled === false
  const gateMemoryRecall = gateWikiReads && resolved.wikiSink === 'mnemon'
  const dshHome = services.dshHome ?? join(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), '')
  const wikiFile = resolveWikiPath(resolved.wikiPath ?? 'wiki.md', dshHome)
  const wikiReadToolTouchesFile = createWikiReadPredicate(wikiFile)
  const parentOf = new Map() // childSessionId -> parentSessionId (string keys)
  const roots = new Set() // expert-tree root session ids (the lead/expert children themselves)

  function noteParent(childId, parentId) {
    if (parentOf.size >= TREE_LIMIT || childId === parentId) return
    parentOf.set(childId, parentId)
  }

  function isGatedSession(sessionId) {
    let cursor = sessionId === undefined ? undefined : String(sessionId)
    let hops = 0
    while (cursor !== undefined && hops < 64) {
      if (roots.has(cursor)) return true
      cursor = parentOf.get(cursor)
      hops += 1
    }
    return false
  }

  function onEvent(session, event) {
    try {
      if (event?.type !== 'subagent/catalog') return
      const emitterId = session?.header?.id
      const data = event.data ?? {}
      if (typeof data.childId !== 'string' || emitterId === undefined) return
      noteParent(data.childId, String(emitterId))
      const label = typeof data.label === 'string' ? data.label : ''
      const inside = isGatedSession(emitterId)
      if (inside) {
        roots.add(data.childId) // descendants of a gated tree are gated too
        return
      }
      if (resolved.wikiTriggerScope === 'any-subagent') {
        roots.add(data.childId) // every delegation runs under the egress gate
        return
      }
      if (isTreeLabel(label)) roots.add(data.childId)
    } catch (error) {
      logger?.warn?.(`dsh-experts: egress registry ignored an event: ${String(error)}`)
    }
  }

  function deny(reason) {
    return { kind: 'deny', reason }
  }

  async function onPreExecute(exec, next) {
    try {
      const sessionId = exec?.agent?.session?.header?.id
      if (sessionId === undefined || !isGatedSession(sessionId)) return await next()
      const toolName = String(exec?.name ?? '').toLowerCase()
      if (blockedExact.has(toolName) || blockedPrefixes.some((prefix) => toolName.startsWith(prefix))) {
        recordDenial(exec, `egress gate: tool ${toolName} is not allowed inside expert sub-sessions`)
        return deny(`[dsh-experts M4] 外发门控：专家子会话禁止调用 ${toolName}（材料内容不得外发）。请改用已读取的本地材料完成分析，并在报告中标注哪些外部信息需要人工另行核实（unverified）。`)
      }
      if (kbWriteExact.has(toolName)) {
        // Read-only knowledge channel policy: an expert session may query the intranet
        // knowledge base but never publish into it (upload = outbound write).
        recordDenial(exec, `egress gate: knowledge write channel ${toolName} is not allowed inside expert sub-sessions`)
        return deny(`[dsh-experts M4] 外发门控：专家子会话禁止调用 ${toolName}（向知识库写入/上传属于外发操作，专家只读）。请改为读取知识库已有条目完成分析；需要归档请由团队入口在用户确认后执行。`)
      }
      if (mcpAllow !== undefined) {
        const server = mcpServerOfToolName(toolName)
        if (server !== undefined && !mcpAllow.has(server)) {
          recordDenial(exec, `egress gate: MCP server ${server} is not on the allowlist (egressMcpAllowServers)`)
          return deny(`[dsh-experts M4] MCP 门控：专家子会话仅允许调用已放行的 MCP 服务器（mcp__<server>__<tool>）：${toolName} 不在放行名单（egressMcpAllowServers）。请改用本次材料与已放行的知识库通道完成分析。`)
        }
      }
      if (gateWikiReads && wikiReadToolTouchesFile(toolName, exec.arguments)) {
        recordDenial(exec, 'egress gate: wiki reads are disabled (wikiReadEnabled=false)')
        return deny('[dsh-experts M4] 读取门控：wiki 知识库已停用（wikiReadEnabled=false），专家子会话不得读取 wiki 文件。请基于本次材料作答。')
      }
      if (gateMemoryRecall && MEMORY_RECALL_TOOLS.has(toolName)) {
        recordDenial(exec, 'egress gate: wiki memory recall is disabled (wikiReadEnabled=false, wikiSink=mnemon)')
        return deny(`[dsh-experts M4] 读取门控：wiki 记忆召回已停用（wikiReadEnabled=false，wikiSink=mnemon），专家子会话不得调用 ${toolName}。请基于本次材料作答。`)
      }
    } catch (error) {
      logger?.warn?.(`dsh-experts: egress guard failed open for one call: ${String(error)}`)
      // fail-open on our own bug: a broken gate must not wedge the tool pipeline
    }
    return await next()
  }

  function recordDenial(exec, what) {
    // S17: ignorable plugin-record channel, never a raw session append.
    record(exec?.agent?.session, `${RECORD_NAMESPACE}egress`, { outcome: 'denied', tool: exec?.name, detail: what })
  }

  return {
    onEvent,
    onPreExecute,
    isGatedSession,
    gatedCount: () => roots.size,
    wikiFile,
    memoryRecallGate: gateMemoryRecall,
    blockedTools: [...blockedEntries],
    mcpAllowServers: mcpAllow === undefined ? undefined : [...mcpAllow],
  }
}

const READ_TOOLS = Object.freeze(['read', 'grep', 'glob', 'bash', 'read_image'])

/**
 * Build a predicate deciding whether a tool call targets the wiki file:
 * exact resolved path, or the file's basename appearing as a path-like token
 * in the serialized arguments (covers `~`, relative and quoted forms).
 * Best-effort string matching — documented v1 limitation.
 */
export function createWikiReadPredicate(wikiFile) {
  const posixWiki = toPosix(wikiFile)
  const base = posixWiki.split('/').filter(Boolean).pop() ?? ''
  const baseRe = base === '' ? null : new RegExp(`(^|[\\\'"]|[/])${escapeRe(base)}($|[\\"'\s,;]|$)`, 'i')
  return function wikiReadToolTouchesFile(toolName, args) {
    if (!READ_TOOLS.includes(toolName)) return false
    let flat
    try {
      flat = JSON.stringify(args ?? '')
    } catch {
      return false
    }
    const flatPosix = toPosix(flat)
    if (posixWiki !== '' && flatPosix.includes(posixWiki)) return true
    if (baseRe !== null && baseRe.test(flatPosix)) return true
    // An argument string that IS the wiki file, CONTAINS it (e.g. a shell command),
    // or is one of its ancestor directories (e.g. grep/glob path=<experts dir>).
    // Both sides are separator-normalized: on Windows `path.join` yields backslashes,
    // so a raw `wikiFile.startsWith(dir + '/')` test silently missed every directory.
    for (const value of stringLeaves(args)) {
      const trimmed = toPosix(value).replace(/\/+$/, '')
      if (trimmed.length < 4) continue
      if (trimmed === posixWiki || posixWiki.startsWith(trimmed + '/') || trimmed.includes(posixWiki)) return true
    }
    return false
  }
}

/** Normalize separators so gating never depends on the host platform. */
function toPosix(text) {
  return String(text).replace(/\\/g, '/')
}


/** Recursive string leaves of the parsed arguments (bounded depth). */
function* stringLeaves(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return
  if (typeof value === 'string') {
    yield value
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) yield* stringLeaves(item, depth + 1)
    return
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value)) yield* stringLeaves(item, depth + 1)
  }
}

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
