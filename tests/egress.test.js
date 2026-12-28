import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createEgressGuard, createWikiReadPredicate } from '../src/egress.js'
import { resolveConfig } from '../src/config.js'

function session(id) {
  const appended = []
  return { header: { id }, appended, append: (type, data) => appended.push({ type, data }) }
}

function guard(overrides = {}) {
  const resolved = resolveConfig({ dshHome: '/home/u', wikiPath: 'wiki.md', ...overrides })
  // S17: denials travel through the shared record channel into the fake session.
  return createEgressGuard({ resolved, dshHome: '/home/u', recordSink: (session, type, data) => session.append(type, data) })
}

function execOf(g, toolName, args, sessionId = 'lead-1') {
  return { name: toolName, arguments: args, agent: { session: session(sessionId) } }
}

const catalog = (childId, label) => ({ type: 'subagent/catalog', data: { childId, label } })
const allow = async () => ({ kind: 'allow' })

describe('egress registry (subagent/catalog lineage)', () => {
  it('gates lead/expert-labelled children and their descendants, not the main session', () => {
    const g = guard()
    const main = session('main')
    g.onEvent(main, catalog('lead-1', 'njcb-digital-banking lead'))
    g.onEvent(main, catalog('other-1', 'general helper'))
    g.onEvent(session('lead-1'), catalog('spec-1', 'njcb-digital-banking expert:director'))
    g.onEvent(session('other-1'), catalog('nested-1', 'anything at all'))
    assert.equal(g.isGatedSession('main'), false)
    assert.equal(g.isGatedSession('lead-1'), true)
    assert.equal(g.isGatedSession('spec-1'), true) // label-free descendants inside a gated tree
    assert.equal(g.isGatedSession('other-1'), false)
    assert.equal(g.isGatedSession('nested-1'), false) // ungated parent: label protocol still applies
  })

  it('gates every role the dispatch protocol emits, not just lead/expert (M4 axis)', () => {
    // 2026-12-28 audit: the composed pieces tag children `<team> coordinator` and
    // `<team> collector`; sharing src/wiki.js LEAD_LABEL left both ungated.
    const g = guard()
    const main = session('main')
    const labels = [
      ['dir-1', 'njcb-digital-banking coordinator'],
      ['col-1', 'njcb-digital-banking collector'],
      ['exp-1', 'njcb-digital-banking expert:retail-data'],
      ['lead-1', 'njcb-digital-banking lead'],
      ['zh-1', '数字银行专家团队 collector'], // lenient twin: Chinese team label
    ]
    for (const [childId, label] of labels) g.onEvent(main, catalog(childId, label))
    for (const [childId] of labels) assert.equal(g.isGatedSession(childId), true, `${childId} must be gated`)
    // And the negative controls: prose and unrelated delegations stay open.
    g.onEvent(main, catalog('plain-1', 'general helper'))
    g.onEvent(main, catalog('prose-1', 'the team lead'))
    g.onEvent(main, catalog('noise-1', 'njcb-digital-banking wiki'))
    for (const id of ['plain-1', 'prose-1', 'noise-1', 'main']) {
      assert.equal(g.isGatedSession(id), false, `${id} must stay ungated`)
    }
  })

  it('any-subagent scope gates every delegated child', () => {
    const g = guard({ wikiTriggerScope: 'any-subagent' })
    g.onEvent(session('main'), catalog('any-1', 'bankApp points'))
    assert.equal(g.isGatedSession('any-1'), true)
    assert.equal(g.isGatedSession('main'), false)
  })

  it('malformed events are ignored, not thrown', () => {
    const g = guard()
    for (const bad of [undefined, {}, { type: 'subagent/catalog' }, { type: 'subagent/catalog', data: { childId: 7 } }]) {
      g.onEvent(session('main'), bad)
    }
    g.onEvent(undefined, catalog('x', 'a lead'))
    assert.equal(g.gatedCount(), 0)
  })
})

describe('egress gate (tools/pre-execute)', () => {
  it('denies blocked web tools inside expert sessions, case-insensitively', async () => {
    const g = guard()
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    for (const tool of ['web_search', 'web_fetch', 'WEB_SEARCH']) {
      const decision = await g.onPreExecute(execOf(g, tool, { q: 'x' }, 'lead-1'), allow)
      assert.equal(decision.kind, 'deny', tool)
      assert.match(decision.reason, /外发门控/)
    }
  })

  it('records one plugin:dsh-experts/egress entry per denial', async () => {
    const g = guard()
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const s = session('lead-1')
    await g.onPreExecute({ name: 'web_fetch', arguments: { url: 'https://x' }, agent: { session: s } }, allow)
    await new Promise((r) => setTimeout(r, 0)) // S17: records commit on the deferred channel
    assert.equal(s.appended.length, 1)
    assert.equal(s.appended[0].type, 'plugin:dsh-experts/egress')
    assert.equal(s.appended[0].data.outcome, 'denied')
    assert.equal(s.appended[0].data.tool, 'web_fetch')
  })

  it('lets the same tools through in non-expert sessions', async () => {
    const g = guard()
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const mainS = session('main')
    const decision = await g.onPreExecute({ name: 'web_search', arguments: {}, agent: { session: mainS } }, allow)
    assert.equal(decision.kind, 'allow') // from next()
    assert.equal(mainS.appended.length, 0)
  })

  it('gates a coordinator-labelled child and blocks the knowledge write channel only', async () => {
    const g = guard()
    g.onEvent(session('main'), catalog('dir-1', 'njcb-digital-banking coordinator'))
    const web = await g.onPreExecute(execOf(g, 'web_search', { q: 'x' }, 'dir-1'), allow)
    assert.equal(web.kind, 'deny')
    assert.match(web.reason, /外发门控/)
    const up = await g.onPreExecute(execOf(g, 'mcp__kb__kb_upload_files', { files: [] }, 'dir-1'), allow)
    assert.equal(up.kind, 'deny')
    assert.match(up.reason, /专家只读/)
    const read = await g.onPreExecute(execOf(g, 'mcp__kb__kb_search', { keyword: 'x' }, 'dir-1'), allow)
    assert.equal(read.kind, 'allow') // knowledge reads stay reachable inside the tree
  })

  it('honours a custom blocked list', async () => {
    const g = guard({ egressBlockedTools: ['bash'] })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const denied = await g.onPreExecute(execOf(g, 'bash', { command: 'curl http://x' }, 'lead-1'), allow)
    const web = await g.onPreExecute(execOf(g, 'web_search', { q: 'a' }, 'lead-1'), allow)
    assert.equal(denied.kind, 'deny')
    assert.equal(web.kind, 'allow')
  })

  it('fail-open: a broken exec object still reaches next()', async () => {
    const g = guard()
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const circular = {}
    circular.self = circular
    const decision = await g.onPreExecute({ name: 'read', arguments: circular, agent: { session: session('lead-1') } }, allow)
    assert.equal(decision.kind, 'allow') // our bug must not wedge the pipeline
  })
})

describe('egress wiki-read gate (wikiReadEnabled=false hard block)', () => {
  const wikiPath = '/home/u/experts/wiki.md'

  it('denies expert reads/greps/bash touching the wiki file when reads are disabled', async () => {
    const g = guard({ wikiReadEnabled: false })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const cases = [
      ['read', { file_path: wikiPath }],
      ['grep', { path: '/home/u/experts', pattern: '结论' }],
      ['bash', { command: `cat ${wikiPath}` }],
    ]
    for (const [tool, args] of cases) {
      const decision = await g.onPreExecute(execOf(g, tool, args, 'lead-1'), allow)
      assert.equal(decision.kind, 'deny', tool)
      assert.match(decision.reason, /wiki 知识库已停用/)
    }
  })

  it('leaves other files and other sessions alone', async () => {
    const g = guard({ wikiReadEnabled: false })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const other = await g.onPreExecute(execOf(g, 'read', { file_path: '/tmp/report.md' }, 'lead-1'), allow)
    assert.equal(other.kind, 'allow')
    const mainRead = await g.onPreExecute(execOf(g, 'read', { file_path: wikiPath }, 'main'), allow)
    assert.equal(mainRead.kind, 'allow') // main session (the user) keeps wiki access
  })

  it('allows wiki reads inside expert sessions when the switch stays on', async () => {
    const g = guard({ wikiReadEnabled: true })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const decision = await g.onPreExecute(execOf(g, 'read', { file_path: wikiPath }, 'lead-1'), allow)
    assert.equal(decision.kind, 'allow')
  })
})

describe('egress memory-recall gate (P2: wikiSink=mnemon, wikiReadEnabled=false)', () => {
  it('denies dsh-mnemon read tools inside expert sessions', async () => {
    const g = guard({ wikiSink: 'mnemon', wikiMemoryStore: 'default', wikiReadEnabled: false })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    for (const tool of ['mnemon_recall', 'mnemon_related', 'mnemon_memory_bodies', 'mnemon_view_route', 'mnemon_view_action']) {
      const decision = await g.onPreExecute(execOf(g, tool, { query: 'x' }, 'lead-1'), allow)
      assert.equal(decision.kind, 'deny', tool)
      assert.match(decision.reason, /wiki 记忆召回已停用/)
    }
  })

  it('leaves write-side mnemon tools alone (M3 writes via the external CLI)', async () => {
    const g = guard({ wikiSink: 'mnemon', wikiMemoryStore: 'default', wikiReadEnabled: false })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const decision = await g.onPreExecute(execOf(g, 'mnemon_remember', { content: 'x' }, 'lead-1'), allow)
    assert.equal(decision.kind, 'allow')
  })

  it('keeps recall reachable while the switch is on', async () => {
    const g = guard({ wikiSink: 'mnemon', wikiMemoryStore: 'default', wikiReadEnabled: true })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const decision = await g.onPreExecute(execOf(g, 'mnemon_recall', { query: 'x' }, 'lead-1'), allow)
    assert.equal(decision.kind, 'allow')
  })

  it('does not gate mnemon tools when the sink stays file', async () => {
    const g = guard({ wikiReadEnabled: false })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const decision = await g.onPreExecute(execOf(g, 'mnemon_recall', { query: 'x' }, 'lead-1'), allow)
    assert.equal(decision.kind, 'allow')
  })

  it('never gates the main session', async () => {
    const g = guard({ wikiSink: 'mnemon', wikiMemoryStore: 'default', wikiReadEnabled: false })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const decision = await g.onPreExecute(execOf(g, 'mnemon_recall', { query: 'x' }, 'main'), allow)
    assert.equal(decision.kind, 'allow')
  })
})

describe('egress config validation', () => {
  it('defaults: enabled with the documented web tool blacklist', () => {
    const resolved = resolveConfig({})
    assert.equal(resolved.egressEnabled, true)
    assert.deepEqual(resolved.egressBlockedTools, ['web_search', 'web_fetch'])
  })

  it('rejects wrong types loudly', () => {
    assert.throws(() => resolveConfig({ egressEnabled: 'yes' }), (e) => e.code === 'INVALID_CONFIG')
    assert.throws(() => resolveConfig({ egressEnabled: null }), (e) => e.code === 'INVALID_CONFIG')
    assert.throws(() => resolveConfig({ egressBlockedTools: 'web_search' }), (e) => e.code === 'INVALID_CONFIG')
    assert.throws(() => resolveConfig({ egressBlockedTools: ['ok', ''] }), (e) => e.code === 'INVALID_CONFIG')
    assert.throws(() => resolveConfig({ egressBlockedTools: null }), (e) => e.code === 'INVALID_CONFIG')
  })

  it('blocked list accepts trailing-* wildcards, rejects bare and misplaced stars', () => {
    const resolved = resolveConfig({ egressBlockedTools: ['web_*', 'bash'] })
    assert.deepEqual(resolved.egressBlockedTools, ['web_*', 'bash'])
    assert.throws(() => resolveConfig({ egressBlockedTools: ['*'] }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('would block every tool'))
    assert.throws(() => resolveConfig({ egressBlockedTools: ['we*arch'] }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('trailing'))
  })
})

describe('createWikiReadPredicate (separator portability)', () => {
  // Regression: on Windows `path.join` yields backslashes. The original
  // ancestor-directory test compared them with '/' only, so the wiki read
  // gate silently allowed `grep path=<experts dir>` inside expert sessions.
  const winWiki = 'C:\\Users\\u\\.dsh\\experts\\wiki.md'
  const posixWiki = '/home/u/.dsh/experts/wiki.md'

  it('matches a windows ancestor directory passed with backslashes', () => {
    const touches = createWikiReadPredicate(winWiki)
    assert.equal(touches('grep', { path: 'C:\\Users\\u\\.dsh\\experts', pattern: 'x' }), true)
    assert.equal(touches('glob', { path: 'C:/Users/u/.dsh/experts/' }), true)
    assert.equal(touches('bash', { command: 'type C:\\Users\\u\\.dsh\\experts\\wiki.md' }), true)
  })

  it('matches a posix ancestor directory', () => {
    const touches = createWikiReadPredicate(posixWiki)
    assert.equal(touches('grep', { path: '/home/u/.dsh/experts', pattern: 'x' }), true)
    assert.equal(touches('read', { file_path: '/home/u/.dsh/experts/wiki.md' }), true)
  })

  it('does not match unrelated directories or shorter basename collisions', () => {
    const touches = createWikiReadPredicate(posixWiki)
    assert.equal(touches('read', { file_path: '/home/u/notes.md' }), false)
    assert.equal(touches('grep', { path: '/home/other' }), false) // not an ancestor (/home/u itself IS one)
    assert.equal(touches('grep', { pattern: 'wiki.md is old' }), false) // prose, no path context
  })

  it('is case-insensitive on the basename token (windows is case-preserving)', () => {
    const touches = createWikiReadPredicate(winWiki)
    assert.equal(touches('read', { file_path: 'C:\\Users\\u\\.dsh\\experts\\WIKI.md' }), true)
  })
})

describe('egress MCP allowlist (M6: egressMcpAllowServers)', () => {
  it('denies non-allowlisted mcp servers, allows allowlisted ones', async () => {
    const g = guard({ egressMcpAllowServers: ['njcb-kb'] })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const denied = await g.onPreExecute(execOf(g, 'mcp__other-kb__query', { q: 'x' }, 'lead-1'), allow)
    assert.equal(denied.kind, 'deny')
    assert.match(denied.reason, /MCP 门控/)
    const allowed = await g.onPreExecute(execOf(g, 'mcp__njcb-kb__search', { q: 'x' }, 'lead-1'), allow)
    assert.equal(allowed.kind, 'allow')
  })

  it('server-segment matching is case-insensitive', async () => {
    const g = guard({ egressMcpAllowServers: ['NJCB-KB'] })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const allowed = await g.onPreExecute(execOf(g, 'mcp__njcb-kb__search', {}, 'lead-1'), allow)
    assert.equal(allowed.kind, 'allow')
  })

  it('empty allowlist blocks every mcp tool; non-mcp tools still pass the list gate', async () => {
    const g = guard({ egressMcpAllowServers: [] })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const denied = await g.onPreExecute(execOf(g, 'mcp__njcb-kb__search', {}, 'lead-1'), allow)
    assert.equal(denied.kind, 'deny')
    const plain = await g.onPreExecute(execOf(g, 'bash', { command: 'ls' }, 'lead-1'), allow)
    assert.equal(plain.kind, 'allow')
  })

  it('no allowlist configured: mcp tools pass through (v0.1 compatibility)', async () => {
    const g = guard()
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const decision = await g.onPreExecute(execOf(g, 'mcp__anything__goes', {}, 'lead-1'), allow)
    assert.equal(decision.kind, 'allow')
  })

  it('the main session is never gated by the MCP allowlist', async () => {
    const g = guard({ egressMcpAllowServers: ['njcb-kb'] })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const decision = await g.onPreExecute(execOf(g, 'mcp__other__query', {}, 'main'), allow)
    assert.equal(decision.kind, 'allow')
  })

  it('mcp denial lands a plugin:dsh-experts/egress event naming the server', async () => {
    const g = guard({ egressMcpAllowServers: ['njcb-kb'] })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const s = session('lead-1')
    await g.onPreExecute({ name: 'mcp__other__query', arguments: {}, agent: { session: s } }, allow)
    await new Promise((r) => setTimeout(r, 0)) // S17: records commit on the deferred channel
    assert.equal(s.appended.length, 1)
    assert.equal(s.appended[0].data.outcome, 'denied')
    assert.equal(s.appended[0].data.tool, 'mcp__other__query')
    assert.ok(JSON.stringify(s.appended[0].data).includes('MCP server'))
  })

  it('wildcard blocked entries deny by prefix inside expert sessions', async () => {
    const g = guard({ egressBlockedTools: ['web_*'] })
    g.onEvent(session('main'), catalog('lead-1', 'njcb-digital-banking lead'))
    const denied = await g.onPreExecute(execOf(g, 'web_search', { q: 'x' }, 'lead-1'), allow)
    assert.equal(denied.kind, 'deny')
    const allowed = await g.onPreExecute(execOf(g, 'websocket', {}, 'lead-1'), allow)
    assert.equal(allowed.kind, 'allow') // 'web_' prefix does not match 'websocket'
  })
})
