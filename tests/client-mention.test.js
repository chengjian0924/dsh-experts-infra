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
      if (name === 'pluginNavigation') return undefined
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
  assert.deepEqual(mod.inject, ['slots', 'locale', 'inputTriggers', 'configForms', 'remote', 'remote.pluginInventory'])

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

test('an empty query collapses the menu to drillable team rows', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  const calls = stubFetch(t, () => jsonResponse(menuPayload()))

  const candidates = await registered[0].candidates(null, {})
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, MENTION_MENU_URL)
  // t() is identity in the fake context, so sections are the raw locale keys.
  // The list collapses to team rows. `name` is the Chinese displayName (shown
  // primary; the host renders label ?? name, so we never set label — kebab id
  // must not leak). `value` JSON-encodes the team id, the display label and the
  // drill mention '@<displayName>/' (settling inserts the label; the id rides
  // as fallback for teams without one). `drill:true` is the host's signal to
  // render a chevron + <kbd>Tab </kbd> hint on the row and route Tab to
  // onPick(action:'drill').
  assert.deepEqual(candidates, [
    {
      name: '演示团队',
      value: '{"k":"t","team":"demo-team","label":"演示团队","mention":"@演示团队/"}',
      section: 'panel.tabTeams',
      drill: true,
    },
  ])
})

test('query-path with a slash lists the drilled team roster; tail filters by title', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  stubFetch(t, () => jsonResponse(menuPayload()))
  const source = registered[0]

  // '@demo-team/' → drill state: the host has inserted '@demo-team/' at the
  // caret, req.query='demo-team/'. The roster lists both experts; no section/
  // description (the breadcrumb already names the team). Values JSON-encode
  // {k:'e',team,title} so settling onPick inserts the Chinese title.
  assert.deepEqual(await source.candidates(null, { query: 'demo-team/', drilled: true }), [
    { name: '演示负责人', value: '{"k":"e","team":"demo-team","title":"演示负责人"}' },
    { name: '演示工程师', value: '{"k":"e","team":"demo-team","title":"演示工程师"}' },
  ])
  // '@demo-team/工程师' → tail filters to the one matching title.
  assert.deepEqual(await source.candidates(null, { query: 'demo-team/工程师', drilled: true }), [
    { name: '演示工程师', value: '{"k":"e","team":"demo-team","title":"演示工程师"}' },
  ])
  // '@nosuchteam/' → unknown teamKey returns empty (the breadcrumb crumb keeps
  // the current team label; the user can click the root crumb or delete '/').
  assert.deepEqual(await source.candidates(null, { query: 'nosuchteam/', drilled: true }), [])
  // A trailing-slash-free query 'nomatch' at the team level filters by haystack,
  // nothing hits — still an empty team list.
  assert.deepEqual(await source.candidates(null, { query: 'nomatch' }), [])
})

test('header returns the breadcrumb only while drilled and inside a path', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  stubFetch(t, () => jsonResponse(menuPayload()))
  const source = registered[0]
  await source.candidates(null, {})

  // Not drilled → no breadcrumb (host header seam returns undefined).
  assert.equal(source.header(null, { query: '', drilled: false }), undefined)
  // Drilled but no slash in the query (e.g. after clicking the root crumb, the
  // caret sits on a bare '@') → no breadcrumb.
  assert.equal(source.header(null, { query: '', drilled: true }), undefined)
  // Drilled into a known team → [root crumb, current team crumb]. Both values
  // JSON-encode their drill payloads; the last crumb carries current:true so
  // the host renders it disabled.
  assert.deepEqual(source.header(null, { query: 'demo-team/', drilled: true }), [
    { label: 'panel.tabTeams', value: '{"k":"root","mention":"@"}' },
    {
      label: '演示团队',
      value: '{"k":"t","team":"demo-team","mention":"@demo-team/","label":"演示团队"}',
      current: true,
    },
  ])
  // Drilled but teamKey not in the settled menu → crumb still renders with
  // teamKey as the fallback label; the user can still escape via the root.
  const orphan = source.header(null, { query: 'ghost/', drilled: true })
  assert.equal(orphan[1].label, 'ghost')
  assert.equal(orphan[1].current, true)
})

test('a settled menu is cached: repeat keystrokes do not refetch within the TTL', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  const calls = stubFetch(t, () => jsonResponse(menuPayload()))
  const source = registered[0]

  await source.candidates(null, {})
  await source.candidates(null, { query: 'demo-team/', drilled: true })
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
  // and no expert rows (and no description, so no id leak). drill:true still
  // renders the chevron — Tabbing into an empty roster is a no-op, harmless.
  assert.deepEqual(await source.candidates(null, {}), [
    {
      name: 'demo-team',
      value: '{"k":"t","team":"demo-team","label":"demo-team","mention":"@demo-team/"}',
      section: 'panel.tabTeams',
      drill: true,
    },
  ])
  assert.deepEqual(source.lexicon(), ['demo-team'])
})

test('drilled expert rows carry no description; the breadcrumb handles containment', async (t) => {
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

  // '@alpha/' drills into alpha only; beta is invisible. The team containment is
  // stated by the breadcrumb + the query prefix, not by a row description — so
  // expert rows carry only name + value. (The '阿尔法师' filter test above
  // already proves title filtering; this proves per-team scoping under drill.)
  assert.deepEqual(await source.candidates(null, { query: 'alpha/', drilled: true }), [
    { name: '阿尔法师', value: '{"k":"e","team":"alpha","title":"阿尔法师"}' },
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

test('onPick routes settling vs drill by action, decoding the JSON value', async () => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  const source = registered[0]

  // Settling on a team row inserts '@<team-id> ' (the pre-step's team-level
  // claim key) and closes the menu.
  assert.deepEqual(
    source.onPick({ action: 'pick', candidate: { value: '{"k":"t","team":"demo-team","mention":"@demo-team/"}' } }),
    { text: '@demo-team ' },
  )
  // Settling on an expert row inserts '@<title> ' (the pre-step's expert-level
  // claim key — the persona card title).
  assert.deepEqual(
    source.onPick({ action: 'pick', candidate: { value: '{"k":"e","team":"demo-team","title":"演示工程师"}' } }),
    { text: '@演示工程师 ' },
  )
  // Drill on a team row (Tab / chevron) inserts the mention '@<id>/' WITHOUT a
  // trailing space (caret right after the slash so the next keystroke filters
  // the roster) and carries continue:true so the host keeps the menu open and
  // re-fetches candidates with req.drilled=true.
  assert.deepEqual(
    source.onPick({ action: 'drill', candidate: { value: '{"k":"t","team":"demo-team","mention":"@demo-team/"}' } }),
    { text: '@demo-team/', continue: true },
  )
  // Drill on the root crumb resets to a bare '@', menu stays open showing teams.
  assert.deepEqual(
    source.onPick({ action: 'drill', candidate: { value: '{"k":"root","mention":"@"}' } }),
    { text: '@', continue: true },
  )
  // Defensive: value not JSON (a borrowed source, or a stale lexicon entry) —
  // settle falls back to candidate.value ?? name; drill defaults to bare '@'.
  assert.deepEqual(
    source.onPick({ action: 'pick', candidate: { name: 'legacy', value: 'legacy-id' } }),
    { text: '@legacy-id ' },
  )
  assert.deepEqual(
    source.onPick({ action: 'drill', candidate: { name: 'legacy' } }),
    { text: '@', continue: true },
  )
  // Malformed JSON (e.g. someone typed into the value) — same fallbacks.
  assert.deepEqual(
    source.onPick({ action: 'pick', candidate: { name: 'x', value: '{not-json}' } }),
    { text: '@{not-json} ' },
  )
})

test('team picks settle as the Chinese displayName; drill and roster accept it', async (t) => {
  const mod = await freshClientModule()
  const { registered } = applyClient(mod)
  stubFetch(t, () => jsonResponse(menuPayload()))
  const source = registered[0]

  // Settled team pick: label first (an engine lexicon term since the M1
  // displayName change), kebab id never surfaces.
  assert.deepEqual(
    source.onPick({ action: 'pick', candidate: { value: '{"k":"t","team":"demo-team","label":"演示团队","mention":"@演示团队/"}' } }),
    { text: '@演示团队 ' },
  )
  // Drill descends on the Chinese path too.
  assert.deepEqual(
    source.onPick({ action: 'drill', candidate: { value: '{"k":"t","team":"demo-team","label":"演示团队","mention":"@演示团队/"}' } }),
    { text: '@演示团队/', continue: true },
  )
  // A typed Chinese path resolves the same roster as the kebab id does.
  assert.deepEqual(await source.candidates(null, { query: '演示团队/工程师', drilled: true }), [
    { name: '演示工程师', value: '{"k":"e","team":"demo-team","title":"演示工程师"}' },
  ])
  // The breadcrumb renders for the Chinese path too.
  const crumbs = source.header(null, { query: '演示团队/', drilled: true })
  assert.equal(crumbs[1].label, '演示团队')
  assert.deepEqual(JSON.parse(crumbs[1].value), { k: 't', team: '演示团队', mention: '@演示团队/', label: '演示团队' })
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
