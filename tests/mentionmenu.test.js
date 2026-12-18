/**
 * P3 composer '@' mention-menu route tests (src/web.js registerMentionMenuRoute).
 *
 * Same fake-webServer contract as web.test.js; fixture candidates enter
 * through an injected discover function. The payload must stay derived from
 * the same mention.js pure functions the agent/pre-step matches against:
 * label comes from the coordinator persona card title, the lexicon from
 * buildLexicon including config aliases and extra terms.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { registerMentionMenuRoute } from '../src/web.js'
import { tempDir, cleanup, testConfig } from './helpers.js'
import { pluginError } from '../src/errors.js'

const ROUTE_PATH = '/api/dsh-experts/mention-menu'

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

/** One synthetic candidate whose persona cards declare display titles. */
function menuCandidate() {
  return {
    name: 'experts-demo-team',
    description: '测试用最小团队',
    whenToUse: '务虚汇报与方案评审',
    source: 'bundled',
    rank: 600,
    metadata: {
      team: 'demo-team',
      displayName: '演示团队',
      workflow: 'review',
      coordinator: 'lead',
      expertRoster: [
        { id: 'lead', role: 'coordinator', card: '# 专家：lead（演示负责人）\n\n人设：演示。\n' },
        { id: 'coder', role: 'specialist', card: '# 专家：coder（演示工程师）\n\n人设：演示。\n' },
      ],
      escalations: [],
      reportLanguage: 'zh',
    },
  }
}

test('mention menu registers exactly one exact resource route', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  const dispose = registerMentionMenuRoute(hostCtx, { resolved: testConfig(), discover: async () => [] })

  assert.equal(routes.length, 1)
  assert.deepEqual(
    { kind: routes[0].kind, path: routes[0].path },
    { kind: 'exact', path: ROUTE_PATH },
  )
  assert.equal(typeof routes[0].resource, 'function')

  dispose()
  assert.equal(routes.length, 0)
})

test('GET answers one menu entry per team with coordinator label and lexicon', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  registerMentionMenuRoute(hostCtx, { resolved: testConfig(), discover: async () => [menuCandidate()] })

  const response = await routes[0].resource(request({ method: 'GET' }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')

  const payload = await bodyOf(response)
  assert.equal(payload.provider, 'dsh-experts')
  assert.equal('complete' in payload, false, 'complete is appended only when false')
  assert.equal(payload.teams.length, 1)
  const team = payload.teams[0]
  assert.equal(team.name, 'demo-team')
  assert.equal(team.label, '演示负责人')
  assert.equal(team.displayName, '演示团队', 'team displayName threads through for the section header')
  assert.equal(team.description, '测试用最小团队')
  assert.equal(typeof team.search, 'string')
  assert.ok(team.search.includes('experts-demo-team'), team.search)
  assert.ok(team.search.includes('demo-team'), team.search)
  assert.ok(team.search.includes('演示团队'), 'displayName is searchable')
  assert.ok(team.search.includes('测试用最小团队'), team.search)
  assert.ok(team.search.includes('务虚汇报与方案评审'), team.search)
  assert.ok(team.search.includes('演示工程师'), team.search)
  // Composer-button roster: coordinator pinned first, card title as label.
  assert.deepEqual(team.experts, [
    { id: 'lead', coordinator: true, label: '演示负责人' },
    { id: 'coder', label: '演示工程师' },
  ])

  // buildLexicon output, longest term first: every discoverable mention term
  // is offered for draft decoration. Expert ids are display-hidden
  // (2026-12-18) and must not appear as suggestion terms.
  const lexicon = payload.lexicon
  assert.ok(Array.isArray(lexicon))
  for (const term of ['experts-demo-team', 'demo-team', '演示负责人', '演示工程师']) {
    assert.ok(lexicon.includes(term), `lexicon missing ${term}`)
  }
  assert.ok(!lexicon.includes('lead') && !lexicon.includes('coder'), 'expert ids stay out of the suggestion lexicon')
  assert.equal(lexicon.indexOf('experts-demo-team'), 0, 'lexicon is sorted longest first')
})

test('GET omits label when the coordinator card declares no persona title', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  const plain = {
    ...menuCandidate(),
    whenToUse: undefined,
    metadata: {
      ...menuCandidate().metadata,
      expertRoster: [
        { id: 'lead', role: 'coordinator', card: '# 测试专家卡片\n\n人设：测试用。\n' },
      ],
    },
  }
  registerMentionMenuRoute(hostCtx, { resolved: testConfig(), discover: async () => [plain] })

  const payload = await bodyOf(await routes[0].resource(request({ method: 'GET' })))
  const team = payload.teams[0]
  assert.equal(team.name, 'demo-team')
  assert.equal('label' in team, false, 'label is optional and omitted without a card title')
  assert.ok(team.search.includes('demo-team') && !team.search.includes('undefined'), team.search)
  assert.deepEqual(team.experts, [{ id: 'lead', coordinator: true }])
})

test('GET omits displayName when the manifest declares none', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  const bare = { ...menuCandidate(), metadata: { ...menuCandidate().metadata } }
  delete bare.metadata.displayName
  registerMentionMenuRoute(hostCtx, { resolved: testConfig(), discover: async () => [bare] })

  const payload = await bodyOf(await routes[0].resource(request({ method: 'GET' })))
  const team = payload.teams[0]
  assert.equal('displayName' in team, false, 'displayName is optional and omitted when absent')
  assert.ok(!team.search.includes('undefined'), team.search)
})

test('GET pins the coordinator first in the experts roster regardless of manifest order', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  const reordered = {
    ...menuCandidate(),
    metadata: {
      ...menuCandidate().metadata,
      expertRoster: [
        { id: 'coder', role: 'specialist', card: '# 专家：coder（演示工程师）\n\n人设：演示。\n' },
        { id: 'lead', role: 'coordinator', card: '# 专家：lead（演示负责人）\n\n人设：演示。\n' },
      ],
    },
  }
  registerMentionMenuRoute(hostCtx, { resolved: testConfig(), discover: async () => [reordered] })

  const payload = await bodyOf(await routes[0].resource(request({ method: 'GET' })))
  assert.deepEqual(payload.teams[0].experts.map((expert) => expert.id), ['lead', 'coder'])
  assert.equal(payload.teams[0].experts[0].coordinator, true)
  assert.equal('coordinator' in payload.teams[0].experts[1], false)
})

test('config aliases and extra terms extend the menu lexicon', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  registerMentionMenuRoute(hostCtx, {
    resolved: testConfig({ mentionAliases: { 演示: 'demo-team' }, mentionExtraTerms: ['银行'] }),
    discover: async () => [menuCandidate()],
  })

  const payload = await bodyOf(await routes[0].resource(request({ method: 'GET' })))
  assert.ok(payload.lexicon.includes('演示'), 'alias missing from menu lexicon')
  assert.ok(payload.lexicon.includes('银行'), 'extra term missing from menu lexicon')
})

test('non-GET/HEAD answers 405 with Allow', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  registerMentionMenuRoute(hostCtx, { resolved: testConfig(), discover: async () => [] })

  const response = await routes[0].resource(request({ method: 'POST' }))
  assert.equal(response.status, 405)
  assert.equal(response.headers.get('allow'), 'GET, HEAD')
  const payload = await bodyOf(response)
  assert.equal(payload.error.code, 'METHOD_NOT_ALLOWED')
})

test('GET rejects a query string: the bundled layer takes no scoping', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  registerMentionMenuRoute(hostCtx, { resolved: testConfig(), discover: async () => [] })

  const response = await routes[0].resource(
    new Request(`http://127.0.0.1:9${ROUTE_PATH}?query=${encodeURIComponent('demo')}`, { method: 'GET' }),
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
  registerMentionMenuRoute(hostCtx, { resolved: testConfig(), discover: async () => [] })

  const response = await routes[0].resource(request({ method: 'HEAD' }))
  assert.equal(response.status, 200)
  assert.equal(await response.text(), '')
})

test('GET fails loud when a candidate lacks mention-menu metadata (红线 2)', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  const missing = menuCandidate()
  delete missing.metadata.coordinator
  registerMentionMenuRoute(hostCtx, { resolved: testConfig(), discover: async () => [missing] })

  const response = await routes[0].resource(request({ method: 'GET' }))
  assert.equal(response.status, 500)
  const payload = await bodyOf(response)
  assert.equal(payload.error.code, 'INVALID_CONFIG')
  assert.ok(payload.error.message.includes('experts-demo-team'), payload.error.message)
})

test('invalid team data fails loud: 500 with the engine error code and path', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const badPath = join(root, 'broken-team')
  const { hostCtx, routes } = fakeWebServer()
  registerMentionMenuRoute(hostCtx, {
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
  registerMentionMenuRoute(hostCtx, {
    resolved: testConfig(),
    discover: async () => ({ complete: false, candidates: [menuCandidate()] }),
  })

  const payload = await bodyOf(await routes[0].resource(request({ method: 'GET' })))
  assert.equal(payload.complete, false)
  assert.equal(payload.teams.length, 1)
})

test('registerMentionMenuRoute fails loud on broken arguments (红线 2)', async () => {
  assert.throws(() => registerMentionMenuRoute(null, { resolved: {} }), (error) => error.code === 'INVALID_CONFIG')
  assert.throws(() => registerMentionMenuRoute({ webServer: {} }, { resolved: {} }), (error) => error.code === 'INVALID_CONFIG')
  assert.throws(
    () => registerMentionMenuRoute({ webServer: { register: () => () => {} } }, { resolved: null }),
    (error) => error.code === 'INVALID_CONFIG',
  )
})
