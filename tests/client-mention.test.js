/**
 * P3 composer '@' mention source client-module tests (client.js).
 *
 * client.js is a browser module: it registers through
 * window.__ModuleLoader__.load({id, factory}) and only touches DOM globals
 * inside component effects. Node can drive the whole registration + mention
 * path by stubbing `window.__ModuleLoader__` before a fresh dynamic import
 * (a distinct URL query gives a fresh module instance per test, so the
 * menu cache state never leaks between tests), stubbing global fetch for
 * the menu payload, and feeding apply() a minimal fake host context whose
 * inputTriggers service records the registered source.
 *
 * The engine-side guarantee — menu terms equal the M1 pre-step lexicon — is
 * covered by tests/mentionmenu.test.js against the route serializer; here
 * the contract under test is the client side: registration shape, query
 * filtering, cache single-flight, silent-failure semantics, pick text and
 * lexicon decoration hooks.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

const MODULE_PATH = new URL('../client.js', import.meta.url)
const MENTION_MENU_URL = '/api/dsh-experts/mention-menu'

let capturedEntry = null
globalThis.window = {
  __ModuleLoader__: {
    load(entry) {
      capturedEntry = entry
    },
  },
}

const reactShim = {
  createElement: () => null,
  Fragment: Symbol('react.fragment'),
  useEffect: () => {},
  useRef: () => ({ current: null }),
  useState: () => [null, () => {}],
}

// The client factory also requires the host UI primitives (dsh.client
// external, seam S12); the mention path never renders them, markers suffice.
const primitivesShim = {
  Menu: function MenuStub() {},
  IconAgentsOutlineMedium: function IconAgentsOutlineMediumStub() {},
  IconChevronDownOutlineRegular: function IconChevronDownOutlineRegularStub() {},
}

/** Fresh module instance (cache state included) per call. */
async function freshClientModule() {
  capturedEntry = null
  // Use the file URL as-is: round-tripping through .pathname re-derives an
  // absolute path and pathToFileURL() re-prefixes the drive on Windows
  // (D:\D:\...), breaking module resolution there. The query alone makes
  // each import a distinct module instance.
  const url = `${MODULE_PATH.href}?v=${Math.random().toString(36).slice(2)}`
  await import(url)
  assert.ok(capturedEntry, 'ModuleLoader.load was not called')
  assert.equal(capturedEntry.id, 'dsh-experts')
  return capturedEntry.factory((name) => {
    if (name === 'react') return reactShim
    if (name === '@deepseek-ai/dsh-client-ui-primitives/client') return primitivesShim
    throw new Error(`unexpected require: ${name}`)
  })
}

/** Minimal host context: records effect disposers and registered sources. */
function applyClient(mod) {
  const disposers = []
  const registered = []
  const inputTriggers = {
    registerSource(source) {
      registered.push(source)
      return () => {
        const index = registered.indexOf(source)
        if (index >= 0) registered.splice(index, 1)
      }
    },
  }
  const ctx = {
    locale: {
      register: () => () => {},
      bind: () => (key) => key,
    },
    slots: {
      inject: (_slot, thunk) => {
        const off = thunk()
        return () => {
          if (typeof off === 'function') off()
        }
      },
      register: () => () => {},
    },
    effect(fn, _label) {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push(disposer)
      return disposer
    },
    get(name) {
      if (name === 'inputTriggers') return inputTriggers
      throw new Error(`unexpected ctx.get: ${name}`)
    },
  }
  mod.apply(ctx)
  return { registered, disposers }
}

/** Stub global fetch; handler receives the 1-based call number. */
function stubFetch(t, handler) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = (url, init) => {
    calls.push({ url, init })
    return Promise.resolve(handler(calls.length))
  }
  t.after(() => {
    globalThis.fetch = original
  })
  return calls
}

const jsonResponse = (payload) => new Response(JSON.stringify(payload), { status: 200 })
const errorResponse = () => new Response('{}', { status: 500 })

function menuPayload() {
  return {
    provider: 'dsh-experts',
    teams: [
      {
        name: 'demo-team',
        label: '演示负责人',
        displayName: '演示团队',
        description: '测试用最小团队',
        // Real payload haystack (web.js serializeMentionMenu): skillName, team
        // id, description, displayName and expert card titles — never ids.
        search: 'experts-demo-team demo-team 测试用最小团队 演示团队 演示负责人 演示工程师',
        experts: [
          { id: 'lead', coordinator: true, label: '演示负责人' },
          { id: 'coder', label: '演示工程师' },
        ],
      },
    ],
    lexicon: ['demo-team', 'lead', 'coder'],
  }
}

test('client module declares the inputTriggers inject and registers an @ source', async (t) => {
  const mod = await freshClientModule()
  assert.deepEqual(mod.inject, ['slots', 'locale', 'inputTriggers', 'configForms'])

  const { registered, disposers } = applyClient(mod)
  assert.equal(registered.length, 1)
  const source = registered[0]
  assert.equal(source.trigger, '@')
  assert.equal(source.name, 'dsh-experts')
  // -1 pins the group above the host reference (0) and plugin (1) '@' sources.
  assert.equal(source.order, -1)
  assert.equal(typeof source.candidates, 'function')
  assert.equal(typeof source.onPick, 'function')
  assert.equal(typeof source.warm, 'function')
  assert.equal(typeof source.lexicon, 'function')
  assert.equal(typeof source.subscribeLexicon, 'function')

  const dispose = disposers[disposers.length - 1]
  assert.equal(typeof dispose, 'function')
  dispose()
  assert.equal(registered.length, 0)
})

test('an empty query collapses the menu to team rows only', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  const calls = stubFetch(t, () => jsonResponse(menuPayload()))

  const candidates = await registered[0].candidates(null, {})
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, MENTION_MENU_URL)
  // t() is identity in the fake context, so sections are the raw locale keys.
  // A 13-expert team must not flood the default list: with no query only the
  // whole-team dispatch row shows (Chinese displayName in `name`, kebab id in
  // `value`); the roster stays hidden until the user drills in by typing.
  assert.deepEqual(candidates, [
    { name: '演示团队', value: 'demo-team', section: 'panel.tabTeams' },
  ])
})

test('typing a team identity drills into its roster; typing a title surfaces just that expert', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  stubFetch(t, () => jsonResponse(menuPayload()))
  const source = registered[0]

  // '演示' is in the team identity (displayName) → identityHit → whole roster
  // revealed under the team row: 1 team + 2 expert rows.
  assert.equal((await source.candidates(null, { query: '演示' })).length, 3)
  // 'demo' is in the team id, which is part of the identity → same drill-in.
  assert.equal((await source.candidates(null, { query: 'demo' })).length, 3)
  // '工程师' matches one card title but NOT the team identity, so only that
  // expert surfaces beside its team row (containment header): 1 + 1 rows.
  const narrow = await source.candidates(null, { query: '工程师' })
  assert.equal(narrow.length, 2, 'team row + the single title-matching expert')
  assert.deepEqual(narrow, [
    { name: '演示团队', value: 'demo-team', section: 'panel.tabTeams' },
    { name: '演示工程师', value: '演示工程师', section: 'panel.tabExperts', description: '演示团队' },
  ])
  assert.deepEqual(await source.candidates(null, { query: 'nomatch' }), [])
})

test('a settled menu is cached: repeat keystrokes do not refetch within the TTL', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  const calls = stubFetch(t, () => jsonResponse(menuPayload()))
  const source = registered[0]

  await source.candidates(null, {})
  await source.candidates(null, { query: '演示' })
  await source.candidates(null, {})
  assert.equal(calls.length, 1)
})

test('a failed fetch yields an empty menu for that keystroke and recovers on the next', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  let fail = true
  const calls = stubFetch(t, () => (fail ? errorResponse() : jsonResponse(menuPayload())))
  const source = registered[0]

  assert.deepEqual(await source.candidates(null, {}), [])
  assert.equal(calls.length, 1)
  // Same keystroke window: the in-flight failure settled, so a retry refetches.
  // An empty query collapses to the single team row.
  fail = false
  assert.equal((await source.candidates(null, {})).length, 1)
  assert.equal(calls.length, 2)
})

test('a malformed payload is treated as a failed fetch, defensive per-entry', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  let payload = { nope: true }
  stubFetch(t, () => jsonResponse(payload))
  const source = registered[0]

  assert.deepEqual(await source.candidates(null, {}), [])

  payload = {
    provider: 'dsh-experts',
    teams: [
      { label: 'no name is dropped' },
      { name: 'demo-team', label: '', description: 'd' },
      'not-an-object',
    ],
    lexicon: ['demo-team', '', 42],
  }
  // Only the second entry survives normalization (no displayName, no roster):
  // a lone whole-team row under the team section, kebab id shown as fallback,
  // and no expert rows (and no description, so no id leak).
  assert.deepEqual(await source.candidates(null, {}), [
    { name: 'demo-team', value: 'demo-team', section: 'panel.tabTeams' },
  ])
  assert.deepEqual(source.lexicon(), ['demo-team'])
})

test('expert rows group by team: a matching team surfaces its roster, a non-matching team drops out', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  stubFetch(t, () =>
    jsonResponse({
      provider: 'dsh-experts',
      teams: [
        {
          name: 'alpha',
          displayName: '阿尔法团队',
          search: 'alpha 阿尔法团队 阿尔法师',
          experts: [{ id: 'a1', label: '阿尔法师' }],
        },
        {
          name: 'beta',
          displayName: '贝塔团队',
          search: 'beta 贝塔团队 贝塔师',
          experts: [{ id: 'b1', label: '贝塔师' }],
        },
      ],
      lexicon: [],
    }),
  )
  const source = registered[0]

  // Typing one team's expert title matches that team's haystack (card titles
  // live there) but not the other's: only alpha's team row + its roster appear,
  // and they stay adjacent so the host renders one team section + one expert
  // section without beta interleaving.
  const out = await source.candidates(null, { query: '阿尔法' })
  assert.deepEqual(out, [
    { name: '阿尔法团队', value: 'alpha', section: 'panel.tabTeams' },
    { name: '阿尔法师', value: '阿尔法师', section: 'panel.tabExperts', description: '阿尔法团队' },
  ])
})

test('an aborted request short-circuits without touching the route', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  const calls = stubFetch(t, () => jsonResponse(menuPayload()))

  const out = await registered[0].candidates(null, { signal: { aborted: true } })
  assert.deepEqual(out, [])
  assert.equal(calls.length, 0)
})

test('onPick inserts the plain-text mention the pre-step claims', async () => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  // value is the opaque pick payload; name only backs it up when absent.
  const outcome = registered[0].onPick({ candidate: { name: '演示负责人', value: 'demo-team' } })
  assert.deepEqual(outcome, { text: '@demo-team ' })
  const fallback = registered[0].onPick({ candidate: { name: 'demo-team' } })
  assert.deepEqual(fallback, { text: '@demo-team ' })
})

test('lexicon stays undefined until the first successful fetch, then mirrors the payload', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  stubFetch(t, () => jsonResponse(menuPayload()))
  const source = registered[0]

  assert.equal(source.lexicon(), undefined)
  await source.candidates(null, {})
  assert.deepEqual(source.lexicon(), ['demo-team', 'lead', 'coder'])
})

test('subscribeLexicon listeners are notified on a successful fetch and can unsubscribe', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  let fail = true
  const calls = stubFetch(t, () => (fail ? errorResponse() : jsonResponse(menuPayload())))
  const source = registered[0]

  // A failed fetch must not notify (nothing settled).
  await source.candidates(null, {})
  let notified = 0
  const unsubscribe = source.subscribeLexicon(null, () => {
    notified += 1
  })
  fail = false
  await source.candidates(null, {})
  assert.equal(notified, 1)

  unsubscribe()
  // No further fetch happens inside the TTL; nothing to notify either way.
  await source.candidates(null, {})
  assert.equal(notified, 1)
  assert.equal(calls.length, 2)
})

test('warm prefetches the menu and swallows fetch failures', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  let fail = true
  const calls = stubFetch(t, () => (fail ? errorResponse() : jsonResponse(menuPayload())))
  const source = registered[0]

  source.warm()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.length, 1)
  // Rejection was swallowed (no unhandled rejection) and nothing settled.
  assert.equal(source.lexicon(), undefined)

  fail = false
  source.warm()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.length, 2)
  assert.deepEqual(source.lexicon(), ['demo-team', 'lead', 'coder'])
})
