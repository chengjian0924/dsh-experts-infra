import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { apply } from '../src/index.js'

function fakeContext() {
  const registrations = []
  const listeners = []
  const injections = []
  const lifecycle = new AbortController()
  let invalidations = 0
  const ctx = {
    skills: {
      registerProvider(create) {
        const provider = create({ signal: lifecycle.signal, invalidate: () => { invalidations += 1 } })
        registrations.push(provider)
      },
    },
    llm: { stream: async function* () {} },
    logger: { warn() {} },
    on(event, handler) {
      listeners.push({ event, handler })
      return () => {}
    },
    // Optional-service injection (cordis Context core API): the fake never
    // resolves webServer, so the M7-1 panel bridge stays dormant here exactly
    // like a headless profile without a web server.
    inject(serviceNames, callback) {
      injections.push({ serviceNames, callback })
      return () => {}
    },
  }
  return { ctx, registrations, listeners, injections, lifecycle, invalidations: () => invalidations }
}

describe('apply (plugin entry)', () => {
  it('registers exactly one provider named by config', () => {
    const { ctx, registrations } = fakeContext()
    apply(ctx, {})
    assert.equal(registrations.length, 1)
    assert.equal(registrations[0].name, 'dsh-experts')
    assert.equal(typeof registrations[0].list, 'function')
    assert.equal(typeof registrations[0].get, 'function')
  })

  it('honors providerName override', () => {
    const { ctx, registrations } = fakeContext()
    apply(ctx, { providerName: 'my-experts' })
    assert.equal(registrations[0].name, 'my-experts')
  })

  it('invalid config fails loud instead of registering', () => {
    const { ctx, registrations } = fakeContext()
    assert.throws(() => apply(ctx, { nope: 1 }), (error) => error.code === 'INVALID_CONFIG')
    assert.equal(registrations.length, 0)
  })

  it('wiki enabled wires a session/event listener; missing ctx.llm.stream fails loud', () => {
    const { ctx, listeners } = fakeContext()
    apply(ctx, {})
    assert.ok(listeners.some((l) => l.event === 'session/event'))

    const noLlm = fakeContext()
    delete noLlm.ctx.llm
    assert.throws(() => apply(noLlm.ctx, {}), (error) => error.code === 'MODEL_UNAVAILABLE')

    // egress (on by default) and the M5-2 modelHint auditor (on by default)
    // both ride session/event, so only turning all of them off removes the
    // shared dispatcher listener.
    const { ctx: offCtx, listeners: offListeners } = fakeContext()
    apply(offCtx, { wikiEnabled: false, egressEnabled: false, modelHintAuditEnabled: false })
    assert.ok(!offListeners.some((l) => l.event === 'session/event'))
    assert.ok(!offListeners.some((l) => l.event === 'tools/pre-execute'))
  })

  it('egress enabled wires tools/pre-execute and keeps the event dispatcher', () => {
    const { ctx, listeners } = fakeContext()
    apply(ctx, { wikiEnabled: false, egressEnabled: true })
    assert.ok(listeners.some((l) => l.event === 'tools/pre-execute'))
    assert.ok(listeners.some((l) => l.event === 'session/event'))
  })

  it('apply wires the panel and mention-menu bridges on the optional webServer service', async () => {
    const { ctx, injections } = fakeContext()
    apply(ctx, { wikiEnabled: false })
    const wired = injections.find((i) => Array.isArray(i.serviceNames) && i.serviceNames.includes('webServer'))
    assert.notEqual(wired, undefined, 'apply must inject on the optional webServer service')

    // Simulate the service resolving: the nested callback registers the
    // read-only routes (roster panel + composer '@' mention menu) plus the
    // M8 write-through refresh ping.
    const routes = []
    wired.callback({ webServer: { register(route) { routes.push(route); return () => {} } } })
    assert.deepEqual(
      routes.map((r) => ({ kind: r.kind, path: r.path })),
      [
        { kind: 'exact', path: '/api/dsh-experts/teams' },
        { kind: 'exact', path: '/api/dsh-experts/mention-menu' },
        { kind: 'exact', path: '/api/dsh-experts/refresh' },
      ],
    )
    // M8: the refresh route answers POST (running the shared invalidator) and
    // refuses everything else, mirroring the read-only routes' discipline.
    const refresh = routes.find((r) => r.path === '/api/dsh-experts/refresh')
    const ok = await refresh.resource({ method: 'POST', url: 'http://x/api/dsh-experts/refresh', body: null })
    assert.equal(ok.status, 200)
    assert.deepEqual(await ok.json(), { ok: true })
    const bad = await refresh.resource({ method: 'GET', url: 'http://x/api/dsh-experts/refresh', body: null })
    assert.equal(bad.status, 405)
  })

  it('list() surfaces the bundled team end-to-end through the provider closure', async () => {
    const { ctx, registrations } = fakeContext()
    apply(ctx, {})
    const candidates = await registrations[0].list({ cwd: undefined })
    const bundled = candidates.find((c) => c.name === 'experts-njcb-digital-banking')
    assert.notEqual(bundled, undefined)
    const definition = await registrations[0].get(bundled, {})
    assert.ok(definition.content.includes('# 专家团：njcb-digital-banking'))
    assert.equal(definition.provider, 'dsh-experts')
  })
})
