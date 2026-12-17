/**
 * M7-1 web panel data bridge tests (src/web.js).
 *
 * A fake webServer captures register() calls; the resource contract is
 * exercised through real fetch Request/Response objects so the route answers
 * exactly what the browser client will send.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { registerTeamsRoute } from '../src/web.js'
import { tempDir, cleanup, writeTeam, testConfig, BASE_MANIFEST } from './helpers.js'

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

test('web bridge registers exactly one exact resource route', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  const resolved = testConfig({ teamDirs: [root] })
  const dispose = registerTeamsRoute(hostCtx, { resolved })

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
  await writeTeam(root, {
    experts: [
      { id: 'lead', role: 'coordinator', card: 'experts/lead.md', modelHint: 'deepseek-v4-pro' },
      { id: 'coder', card: 'experts/coder.md' },
    ],
  })
  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, { resolved: testConfig({ teamDirs: [root] }) })

  const response = await routes[0].resource(request({ method: 'GET' }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.match(response.headers.get('content-type'), /^application\/json/)

  const payload = await bodyOf(response)
  assert.equal(payload.provider, 'dsh-experts')
  assert.equal(payload.teams.length, 1)
  const team = payload.teams[0]
  assert.equal(team.skillName, 'experts-demo-team')
  assert.equal(team.team, 'demo-team')
  assert.equal(team.workflow, 'review')
  assert.equal(team.coordinator, 'lead')
  assert.equal(team.source, 'custom')
  assert.equal(team.experts.length, 2)
  assert.deepEqual(
    { id: team.experts[0].id, role: team.experts[0].role, modelHint: team.experts[0].modelHint },
    { id: 'lead', role: 'coordinator', modelHint: 'deepseek-v4-pro' },
  )
  assert.ok(team.experts[0].card.includes('测试专家卡片'))
  assert.equal('modelHint' in team.experts[1], false)
})

test('GET honors the cwd query parameter for project-layer discovery', async (t) => {
  const project = await tempDir()
  t.after(() => cleanup(project))
  const projectRoot = join(project, 'repo')
  await mkdir(join(projectRoot, '.dsh', 'experts', 'proj-team', 'experts'), { recursive: true })
  const manifest = { ...BASE_MANIFEST, name: 'proj-team' }
  await writeFile(join(projectRoot, '.dsh', 'experts', 'proj-team', 'team.json'), JSON.stringify(manifest), 'utf8')
  await writeFile(join(projectRoot, '.dsh', 'experts', 'proj-team', 'experts', 'lead.md'), '# 卡\n', 'utf8')
  await writeFile(join(projectRoot, '.dsh', 'experts', 'proj-team', 'experts', 'coder.md'), '# 卡\n', 'utf8')
  await writeFile(join(projectRoot, '.git'), '', 'utf8')

  // project discovery requires a git root under cwd: no cwd → project layer
  // invisible even with default roots on (user layer points at an isolated
  // temp dshHome so the developer's real ~/.dsh never leaks in).
  const isolatedHome = await tempDir()
  t.after(() => cleanup(isolatedHome))
  const config = testConfig({ includeDefaultRoots: true, dshHome: isolatedHome })
  const withoutCwd = fakeWebServer()
  registerTeamsRoute(withoutCwd.hostCtx, { resolved: config })
  const bare = await bodyOf(await withoutCwd.routes[0].resource(request({ method: 'GET' })))
  assert.equal(bare.teams.some((team) => team.team === 'proj-team'), false)

  const withCwd = fakeWebServer()
  registerTeamsRoute(withCwd.hostCtx, { resolved: config })
  const seen = await bodyOf(
    await withCwd.routes[0].resource(new Request(`http://127.0.0.1:9${ROUTE_PATH}?cwd=${encodeURIComponent(projectRoot)}`)),
  )
  assert.equal(seen.teams.some((team) => team.team === 'proj-team'), true)
})

test('HEAD answers 200 without a body', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  await writeTeam(root)
  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, { resolved: testConfig({ teamDirs: [root] }) })

  const response = await routes[0].resource(request({ method: 'HEAD' }))
  assert.equal(response.status, 200)
  assert.equal(await response.text(), '')
})

test('non-GET/HEAD answers 405 with Allow', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, { resolved: testConfig({ teamDirs: [root] }) })

  const response = await routes[0].resource(request({ method: 'POST' }))
  assert.equal(response.status, 405)
  assert.equal(response.headers.get('allow'), 'GET, HEAD')
  const payload = await bodyOf(response)
  assert.equal(payload.error.code, 'METHOD_NOT_ALLOWED')
})

test('invalid team data fails loud: 500 with the engine error code and path', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  await mkdir(join(root, 'broken-team'), { recursive: true })
  await writeFile(join(root, 'broken-team', 'team.json'), JSON.stringify({ description: 'no name' }), 'utf8')

  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, { resolved: testConfig({ teamDirs: [root] }) })

  const response = await routes[0].resource(request({ method: 'GET' }))
  assert.equal(response.status, 500)
  const payload = await bodyOf(response)
  assert.equal(payload.error.code, 'INVALID_TEAM')
  assert.ok(payload.error.message.includes(join(root, 'broken-team')), payload.error.message)
})

test('aborted request signal surfaces the incomplete observation', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  await writeTeam(root)
  const { hostCtx, routes } = fakeWebServer()
  registerTeamsRoute(hostCtx, { resolved: testConfig({ teamDirs: [root] }) })

  const controller = new AbortController()
  controller.abort()
  const response = await routes[0].resource(request({ method: 'GET', signal: controller.signal }))
  assert.equal(response.status, 200)
  const payload = await bodyOf(response)
  assert.equal(payload.complete, false)
})

test('injecting a narrower discover function keeps the payload contract', async (t) => {
  const root = await tempDir()
  t.after(() => cleanup(root))
  await writeTeam(root)
  const { hostCtx, routes } = fakeWebServer()
  let observedOptions
  registerTeamsRoute(hostCtx, {
    resolved: testConfig({ teamDirs: [root] }),
    discover: async (options = {}) => {
      observedOptions = options
      return [{ name: 'experts-demo-team', description: 'd', source: 'custom', rank: 300, metadata: { team: 'demo-team', workflow: 'review', coordinator: 'lead', expertRoster: [{ id: 'lead', role: 'coordinator', card: '# c' }] } }]
    },
  })

  const payload = await bodyOf(await routes[0].resource(request({ method: 'GET' })))
  assert.equal(observedOptions.cwd, undefined) // no cwd param → no cwd key
  assert.equal(observedOptions.signal !== undefined, true) // fetch Request always carries a signal
  assert.deepEqual(payload.teams[0].experts, [{ id: 'lead', role: 'coordinator', card: '# c' }])
})

test('registerTeamsRoute fails loud on broken arguments (红线 2)', async () => {
  assert.throws(() => registerTeamsRoute(null, { resolved: {} }), (error) => error.code === 'INVALID_CONFIG')
  assert.throws(() => registerTeamsRoute({ webServer: {} }, { resolved: {} }), (error) => error.code === 'INVALID_CONFIG')
  const resolved = testConfig()
  assert.throws(() => registerTeamsRoute({ webServer: { register: () => () => {} } }, { resolved: null }), (error) => error.code === 'INVALID_CONFIG')
})
