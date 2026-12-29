/**
 * M7-1 web panel data bridge tests (src/web.js).
 *
 * A fake webServer captures register() calls; the resource contract is
 * exercised through real fetch Request/Response objects so the route answers
 * exactly what the browser client will send. Fixture rosters enter through
 * an injected discover function (discovery itself only reads the bundled
 * layer and is covered by teams.test.js).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { registerTeamsRoute } from '../src/web.js'
import { tempDir, cleanup, testConfig } from './helpers.js'
import { pluginError } from '../src/errors.js'

const ROUTE_PATH = '/api/dsh-experts/teams'

function fakeWebServer() {
  const routes = []
  const webServer = {
    register(route) {
      routes.push(route)
      return () => {
        const index = routes.indexOf(route)
        if (index >= 0) routes.splice(index, 1)
      }
    },
  }
  return { hostCtx: { webServer }, routes }
}

function request(init = {}) {
  return new Request(`http://127.0.0.1:9${ROUTE_PATH}`, init)
}

async function bodyOf(response) {
  return JSON.parse(await response.text())
}

/** One synthetic candidate carrying a rich roster for payload mapping. */
function rosterCandidate() {
  return {
    name: 'experts-demo-team',
    description: '测试用最小团队',
    source: 'bundled',
    rank: 600,
    metadata: {
      team: 'demo-team',
      displayName: '数字银行管理部',
      workflow: 'review',
      coordinator: 'lead',
      expertRoster: [
        { id: 'lead', role: 'coordinator', card: '# 测试专家卡片\n\n人设：测试用。\n', modelHint: 'deepseek-v4-pro', overridden: true },
        { id: 'coder', role: 'specialist', card: '# 测试专家卡片\n\n人设：测试用。\n' },
      ],
      // M7-1b detail-view fields (strict: provider always emits them):
      escalations: [
        { from: 'coder', to: 'lead', when: '实现方案存在安全隐患', priority: 'P1' },
        { from: 'lead', to: 'coder', when: '需要返工', priority: 'P2' },
      ],
      reportLanguage: 'zh',
      // Optional manifest features, present here for payload mapping:
      knowledge: { mcp: { server: 'demo-kb' } },
      teamProse: '# 团队约定\n\n测试团队约定正文。\n',
    },
  }
}

test('web bridge registers exactly one exact resource route', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  const dispose = registerTeamsRoute(hostCtx, { resolved: testConfig(), discover: async () => [] })

  assert.equal(routes.length, 1)
  assert.deepEqual(
    { kind: routes[0].kind, path: routes[0].path },
    { kind: 'exact', path: ROUTE_PATH },
  )
  assert.equal(typeof routes[0].resource, 'function')

  dispose()
  assert.equal(routes.length, 0)
})

test('GET answers the roster JSON with cards and coordinator', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, { resolved: testConfig(), discover: async () => [rosterCandidate()] })

  const response = await routes[0].resource(request({ method: 'GET' }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.match(response.headers.get('content-type'), /^application\/json/)

  const payload = await bodyOf(response)
  assert.equal(payload.provider, 'dsh-experts')
  // M12.1 sink gate: the payload is the panel's only source for wikiSink —
  // a settings snapshot can never carry it (host volatileForm projection).
  // Default resolved config is the file sink.
  assert.equal(payload.wikiSink, 'file')
  assert.equal('complete' in payload, false, 'complete is appended only when false')
  // M8 diagnostics: the live-config surface always answers with a boolean
  // `available` and the schemastery probe report (schema.js records one row
  // per candidate; in the test env schemastery is resolvable from this
  // package's test node_modules only when installed — probe rows may be all
  // `missing`, which is still a valid, precise answer).
  assert.equal(typeof payload.liveConfig.available, 'boolean')
  assert.equal(typeof payload.liveConfig.probe.dshHome, 'string')
  assert.ok(Array.isArray(payload.liveConfig.probe.candidates))
  for (const row of payload.liveConfig.probe.candidates) {
    assert.equal(typeof row.path, 'string')
    assert.ok(['missing', 'load-failed', 'not-a-factory', 'no-volatile-support', 'loaded'].includes(row.outcome), `outcome ${row.outcome} must stay in the published vocabulary`)
    if (row.outcome === 'load-failed' && row.error !== undefined) {
      assert.equal(typeof row.error, 'string', 'load-failed error text must survive serialization')
    }
  }
  assert.equal(payload.teams.length, 1)
  const team = payload.teams[0]
  assert.equal(team.skillName, 'experts-demo-team')
  assert.equal(team.team, 'demo-team')
  assert.equal(team.displayName, '数字银行管理部')
  assert.equal(team.workflow, 'review')
  assert.equal(team.coordinator, 'lead')
  assert.equal(team.source, 'bundled')
  assert.equal(team.experts.length, 2)
  assert.deepEqual(
    { id: team.experts[0].id, role: team.experts[0].role, modelHint: team.experts[0].modelHint },
    { id: 'lead', role: 'coordinator', modelHint: 'deepseek-v4-pro' },
  )
  assert.ok(team.experts[0].card.includes('测试专家卡片'))
  assert.equal('modelHint' in team.experts[1], false)
  assert.deepEqual(team.escalations, rosterCandidate().metadata.escalations)
  assert.equal(team.reportLanguage, 'zh')
  assert.deepEqual(team.knowledge, { mcp: { server: 'demo-kb' } })
  assert.equal(team.teamProse, '# 团队约定\n\n测试团队约定正文。\n')
})

test('payload echoes the effective wikiSink so the panel gate reads truth', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, {
    resolved: testConfig({ wikiSink: 'mnemon', wikiMemoryStore: 'experts-wiki' }),
    discover: async () => [],
  })
  const payload = await bodyOf(await routes[0].resource(request({ method: 'GET' })))
  assert.equal(payload.wikiSink, 'mnemon')
})

// ---------- M13 wikiOps（2026-12-23 内网报障：面板要能回答「为什么记忆空间没东西」）----------

function fakeLogger() {
  const lines = []
  return {
    lines,
    warn: (message) => lines.push(String(message)),
    info: (message) => lines.push(String(message)),
    error: (message) => lines.push(String(message)),
  }
}

test('payload carries the whitelisted wikiOps keys from the stats callback', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, {
    resolved: testConfig({ wikiSink: 'mnemon', wikiMemoryStore: 'experts-wiki' }),
    discover: async () => [],
    wikiStats: () => ({
      scope: 'skill-load',
      sink: 'mnemon',
      target: 'experts-wiki',
      lastOutcome: 'skipped-no-trigger',
      lastOutcomeAt: 1766000000000,
      lastChars: 412,
      counts: { 'skipped-no-trigger': 3, written: 1 },
      sessionsTouched: 2,
      internalLeak: 'must not travel',
    }),
  })
  const payload = await bodyOf(await routes[0].resource(request({ method: 'GET' })))
  assert.deepEqual(payload.wikiOps, {
    scope: 'skill-load',
    sink: 'mnemon',
    target: 'experts-wiki',
    lastOutcome: 'skipped-no-trigger',
    lastOutcomeAt: 1766000000000,
    lastChars: 412,
    counts: { 'skipped-no-trigger': 3, written: 1 },
    sessionsTouched: 2,
  })
  assert.ok(!JSON.stringify(payload).includes('must not travel'), 'stats 白名单外的字段不得进载荷')
})

test('payload keeps no wikiOps key when the route is wired without a stats callback', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, { resolved: testConfig({ wikiSink: 'file' }), discover: async () => [] })
  const payload = await bodyOf(await routes[0].resource(request({ method: 'GET' })))
  assert.equal('wikiOps' in payload, false, '未接线时不得凭空造一个提示对象')
})

test('a throwing stats callback drops only the hint; teams still serve and the reason is logged', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  const logger = fakeLogger()
  registerTeamsRoute(hostCtx, {
    resolved: testConfig(),
    discover: async () => [],
    logger,
    wikiStats: () => {
      throw new Error('tracker exploded')
    },
  })
  const response = await routes[0].resource(request({ method: 'GET' }))
  assert.ok(response.ok, '运维提示不得把路由打成错误响应')
  const payload = await bodyOf(response)
  assert.ok(Array.isArray(payload.teams))
  assert.equal(payload.wikiOps, undefined)
  assert.ok(logger.lines.join('\n').includes('tracker exploded'), `失败原因必须落日志：${logger.lines.join('\n')}`)
})

test('registerTeamsRoute rejects a non-function wikiStats at registration (红线 2)', () => {
  const { hostCtx, routes } = fakeWebServer()
  assert.throws(
    () => registerTeamsRoute(hostCtx, { resolved: testConfig(), discover: async () => [], wikiStats: 'nope' }),
    (error) => error.code === 'INVALID_CONFIG' && error.message.includes('wikiStats'),
  )
  assert.equal(routes.length, 0, '契约违规不得留下半截注册')
})

test('GET omits optional detail keys the manifest did not declare', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  const candidate = rosterCandidate()
  delete candidate.metadata.knowledge
  delete candidate.metadata.teamProse
  delete candidate.metadata.displayName
  registerTeamsRoute(hostCtx, { resolved: testConfig(), discover: async () => [candidate] })

  const team = (await bodyOf(await routes[0].resource(request({ method: 'GET' })))).teams[0]
  assert.equal('knowledge' in team, false)
  assert.equal('teamProse' in team, false)
  assert.equal('displayName' in team, false)
  assert.equal(Array.isArray(team.escalations), true)
  assert.equal(team.reportLanguage, 'zh')
})

test('GET fails loud when a candidate lacks M7-1b detail metadata (红线 2)', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  const missing = rosterCandidate()
  delete missing.metadata.escalations
  const badLang = rosterCandidate()
  badLang.metadata.reportLanguage = 'fr'
  registerTeamsRoute(hostCtx, {
    resolved: testConfig(),
    discover: async () => [missing, badLang],
  })

  const response = await routes[0].resource(request({ method: 'GET' }))
  assert.equal(response.status, 500)
  const payload = await bodyOf(response)
  assert.equal(payload.error.code, 'INVALID_CONFIG')
  assert.ok(payload.error.message.includes('experts-demo-team'), payload.error.message)
})

test('GET rejects a query string: the bundled layer takes no scoping', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, { resolved: testConfig(), discover: async () => [] })

  const response = await routes[0].resource(
    new Request(`http://127.0.0.1:9${ROUTE_PATH}?cwd=${encodeURIComponent('/some/dir')}`, { method: 'GET' }),
  )
  assert.equal(response.status, 400)
  const payload = await bodyOf(response)
  assert.equal(payload.error.code, 'BAD_REQUEST')
  assert.match(payload.error.message, /takes no query parameters/)
})

test('HEAD answers 200 without a body', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, { resolved: testConfig(), discover: async () => [] })

  const response = await routes[0].resource(request({ method: 'HEAD' }))
  assert.equal(response.status, 200)
  assert.equal(await response.text(), '')
})

test('non-GET/HEAD answers 405 with Allow', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, { resolved: testConfig(), discover: async () => [] })

  const response = await routes[0].resource(request({ method: 'POST' }))
  assert.equal(response.status, 405)
  assert.equal(response.headers.get('allow'), 'GET, HEAD')
  const payload = await bodyOf(response)
  assert.equal(payload.error.code, 'METHOD_NOT_ALLOWED')
})

test('invalid team data fails loud: 500 with the engine error code and path', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const badPath = join(root, 'broken-team')
  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, {
    resolved: testConfig(),
    discover: async () => {
      throw pluginError(`invalid team manifest: ${join(badPath, 'team.json')}: name is required`, 'INVALID_TEAM', {
        path: badPath,
      })
    },
  })

  const response = await routes[0].resource(request({ method: 'GET' }))
  assert.equal(response.status, 500)
  const payload = await bodyOf(response)
  assert.equal(payload.error.code, 'INVALID_TEAM')
  assert.ok(payload.error.message.includes(badPath), payload.error.message)
})

test('aborted request signal surfaces the incomplete observation', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, { resolved: testConfig(), discover: async () => ({ complete: false, candidates: [] }) })

  const response = await routes[0].resource(request({ method: 'GET' }))
  assert.equal(response.status, 200)
  const payload = await bodyOf(response)
  assert.equal(payload.complete, false)
})

test('injecting a narrower discover function keeps the payload contract', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  let observedOptions
  registerTeamsRoute(hostCtx, {
    resolved: testConfig(),
    discover: async (options = {}) => {
      observedOptions = options
      return [rosterCandidate()]
    },
  })

  const payload = await bodyOf(await routes[0].resource(request({ method: 'GET' })))
  assert.equal(observedOptions.cwd, undefined) // no cwd key is ever produced
  assert.equal(observedOptions.signal !== undefined, true) // fetch Request always carries a signal
  assert.deepEqual(payload.teams[0].experts[0], rosterCandidate().metadata.expertRoster[0])
  // 2026-12-22: the per-expert override marker must pass through the payload
  // verbatim (panel chip + restore affordance read it); absent stays absent.
  assert.equal(payload.teams[0].experts[0].overridden, true, 'override marker passes through')
  assert.ok(!('overridden' in payload.teams[0].experts[1]), 'file-sourced expert carries no marker key')
})

test('registerTeamsRoute fails loud on broken arguments (红线 2)', async () => {
  assert.throws(() => registerTeamsRoute(null, { resolved: {} }), (error) => error.code === 'INVALID_CONFIG')
  assert.throws(() => registerTeamsRoute({ webServer: {} }, { resolved: {} }), (error) => error.code === 'INVALID_CONFIG')
  const resolved = testConfig()
  assert.throws(() => registerTeamsRoute({ webServer: { register: () => () => {} } }, { resolved: null }), (error) => error.code === 'INVALID_CONFIG')
})
