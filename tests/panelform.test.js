/**
 * M8 panel tests (client.js): the configForms write layer.
 *
 * Drives the real browser module the same way tests/composerbutton.test.js
 * does (ModuleLoader stub + fresh dynamic import + stubbed fetch + fake host
 * context), then renders the registered `main` panel component with a
 * hook-capable React shim. The host primitives (Menu / Button / Switch /
 * Input / Modal) are marker stubs: the tests assert the exact bridge atoms
 * the panel builds — team rows with enable switches, the detail modal with
  * per-expert switches, the edit dialog with validation — and the
  * whole-array writes they produce through form.set
  * (seam S13: disabledTeams / disabledExperts / teamEdits).
 *
 * Composer behavior (conversation.input.left) is covered by
 * tests/composerbutton.test.js and stays untouched here.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const MODULE_PATH = new URL('../client.js', import.meta.url)
const PRIMITIVES_ID = '@deepseek-ai/dsh-client-ui-primitives/client'
const SETTINGS_ID = '@deepseek-ai/dsh-client-ui-settings'

let capturedEntry = null
globalThis.window = {
  __ModuleLoader__: {
    load(entry) {
      capturedEntry = entry
    },
  },
  // ExpertsPanel installs a window-level '/' / Escape handler via
  // useEffect; the fake window only needs to accept the listener.
  addEventListener() {},
  removeEventListener() {},
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

// ---------- minimal hook-capable React shim (one component instance) ----------

function createReact() {
  const hooks = []
  let cursor = 0
  const pendingEffects = []
  const ReactShim = {
    createElement(type, props, ...children) {
      return {
        type,
        props: props ?? {},
        children: children.flat(Infinity).filter((child) => child !== null && child !== undefined),
      }
    },
    Fragment: Symbol('react.fragment'),
    useState(initial) {
      const i = cursor++
      if (hooks[i] === undefined) hooks[i] = { value: typeof initial === 'function' ? initial() : initial }
      const slot = hooks[i]
      return [
        slot.value,
        (next) => {
          slot.value = typeof next === 'function' ? next(slot.value) : next
        },
      ]
    },
    useRef(initial) {
      const i = cursor++
      if (hooks[i] === undefined) hooks[i] = { current: initial }
      return hooks[i]
    },
    useEffect(fn, deps) {
      const i = cursor++
      if (hooks[i] === undefined) hooks[i] = { deps: undefined, cleanup: null, ran: false }
      const slot = hooks[i]
      const changed = !slot.ran || deps === undefined || deps.some((dep, k) => dep !== slot.deps[k])
      if (changed) {
        if (typeof slot.cleanup === 'function') slot.cleanup()
        pendingEffects.push(() => {
          slot.cleanup = fn()
          slot.ran = true
          slot.deps = deps
        })
      }
    },
  }
  function render(Component, props) {
    cursor = 0
    const tree = Component(props)
    for (const run of pendingEffects.splice(0)) run()
    return tree
  }
  return { ReactShim, render }
}

// ---------- host primitives stubs ----------

function MenuStub() {}
function ButtonStub() {}
function SwitchStub() {}
function InputStub() {}
function ModalStub() {}
function IconAgentsOutlineMediumStub() {}

const primitivesStub = {
  Menu: MenuStub,
  Button: ButtonStub,
  Switch: SwitchStub,
  Input: InputStub,
  Modal: ModalStub,
  IconAgentsOutlineMedium: IconAgentsOutlineMediumStub,
  IconChevronDownOutlineRegular: function IconChevronDownOutlineRegularStub() {},
}

// ---------- tree walking helpers ----------

function findNodes(node, pred, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) {
    for (const child of node) findNodes(child, pred, out)
    return out
  }
  if (typeof node !== 'object') return out
  if (pred(node)) out.push(node)
  for (const child of node.children) findNodes(child, pred, out)
  return out
}

function collectTexts(node, out = []) {
  if (node === null || node === undefined) return out
  if (typeof node === 'string') {
    out.push(node)
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) collectTexts(child, out)
    return out
  }
  if (typeof node === 'object') {
    for (const child of node.children) collectTexts(child, out)
  }
  return out
}

const switches = (node) => findNodes(node, (n) => n.type === SwitchStub)
const buttons = (node) => findNodes(node, (n) => n.type === ButtonStub)
const modals = (node) => findNodes(node, (n) => n.type === ModalStub)
const inputs = (node) => findNodes(node, (n) => n.type === InputStub)
const textareas = (node) => findNodes(node, (n) => n.type === 'textarea')

/** Find a primitives button by its (translated) label text. */
function buttonByLabel(node, label) {
  return buttons(node).find((button) => collectTexts(button).join('') === label)
}

/** Open a team's detail modal via the row's 查看团队 footer button. Since
 *  2026-12-18 (user m03448) the card body itself is inert — this is the only
 *  way in, and editing lives inside the modal footer from here. */
function openTeamDetail(root, name) {
  const row = findNodes(root, (n) => n.props.className === 'dsh-experts-teamrow'
    && collectTexts(n).includes(name))[0]
  assert.ok(row !== undefined, `team row for ${name} missing`)
  const btn = buttonByLabel(row, 'team.view')
  assert.ok(btn !== undefined, `team.view button for ${name} missing`)
  btn.props.onClick()
}

// ---------- module loading + fake host context ----------

/** Fake settings form (seam S13). Records writes; `result` steers set(). */
function fakeForm({ value, result = true, fail = null, status = 'ready', writable = true } = {}) {
  const sets = []
  const listeners = []
  return {
    sets,
    listeners,
    form: {
      getSnapshot: () => ({ status, value: value ?? {}, revision: 1, writable }),
      subscribe(listener) {
        listeners.push(listener)
        return () => {}
      },
      set: async (field, next) => {
        if (fail !== null) throw fail
        sets.push({ field, next })
        return result
      },
    },
  }
}

/**
 * Fake `remote.pluginInventory` namespace (M12.1, seam S15). `entries` is the
 * Loader snapshot the gate reads (PluginInventoryEntry grammar: entryId /
 * moduleName / enabled / fiberPhase); `fail` makes list() reject; `hang` keeps
 * the probe pending so the in-flight-disabled assertion can see it.
 */
// The host remote transport answers with a ConnectionRpcResult envelope
// ({ok:true,value}|{ok:false,error:{code,message,details}}) — the fake must
// mirror that, never the bare snapshot (2026-12-22 m02475: a bare-entries
// fake let the probe ship reading snap.entries off an {ok,value} object).
function fakeInventory({ entries = [], fail = null, hang = false, notOk = null } = {}) {
  const calls = []
  return {
    calls,
    remote: {
      pluginInventory: {
        list: () => {
          calls.push(1)
          if (hang) return new Promise(() => {})
          if (fail !== null) return Promise.reject(fail)
          if (notOk !== null) return Promise.resolve({ ok: false, error: notOk })
          return Promise.resolve({ ok: true, value: { entries } })
        },
      },
    },
  }
}

/**
 * Fresh module instance with a fake host context. `configForms` is the
 * property the panel's apply() reads (seam S13: service delivered via
 * dsh.client.inject, not via ctx.get). `remote` (M12.1, seam S15) is the
 * host remote facade carrying the pluginInventory namespace the collector
 * gate probes; absent → the gate must surface "cannot verify", never pass.
 */
async function loadPanel({ configForms, translate, remote, pluginNav } = {}) {
  const { ReactShim, render } = createReact()
  capturedEntry = null
  const requireNames = []
  const url = `${MODULE_PATH.href}?v=${Math.random().toString(36).slice(2)}`
  await import(url)
  assert.ok(capturedEntry, 'ModuleLoader.load was not called')
  assert.equal(capturedEntry.id, 'dsh-experts')

  const mod = capturedEntry.factory((name) => {
    requireNames.push(name)
    if (name === 'react') return ReactShim
    if (name === PRIMITIVES_ID) return primitivesStub
    throw new Error(`unexpected require: ${name}`)
  })
  assert.deepEqual(mod.inject, ['slots', 'locale', 'inputTriggers', 'configForms', 'remote', 'remote.pluginInventory'])

  const registrations = []
  const configFormsCalls = []
  const ctx = {
    locale: {
      register: () => () => {},
      bind: () => (translate ?? ((key) => key)),
    },
    slots: {
      inject(slot, thunk) {
        thunk()
        return () => {}
      },
      register(options, component) {
        const entry = { options, component }
        registrations.push(entry)
        return () => {
          const index = registrations.indexOf(entry)
          if (index >= 0) registrations.splice(index, 1)
        }
      },
    },
    effect(fn) {
      fn()
      return undefined
    },
    get(name) {
      if (name === 'inputTriggers') return { registerSource: () => () => {} }
      if (name === 'pluginNavigation') return pluginNav
      throw new Error(`unexpected ctx.get: ${name}`)
    },
    configForms: configForms === undefined ? undefined : {
      get: (id) => {
        configFormsCalls.push(id)
        return configForms
      },
    },
    ...(remote === undefined ? {} : { remote }),
  }
  // Cordis client-runtime semantics: reading a service property the module
  // did not declare in `inject` throws `cannot get property "X" without
  // inject` instead of returning undefined — and the allowlist keys on the
  // FULL PATH, not the service root (2026-12-22 m02412: the collector gate
  // declared 'remote' yet `ctx.remote.pluginInventory` threw
  // `cannot get property "remote.pluginInventory" without inject`; the host
  // plugin manager declares the path itself, asar lib/client.js). Wrap the
  // harness ctx in that exact recursive proxy so every test here enforces
  // the contract (also the 2026-12-18 `configForms` regression防线).
  const declared = new Set(mod.inject)
  // The `remote` facade gates its DIRECT namespaces against declared
  // `remote.<ns>` paths (the host manager calls .list() on a returned
  // namespace without declaring 'remote.pluginInventory.list' — so the gate
  // is one level deep on the facade, not a recursive ctx proxy).
  const remoteFacade = ctx.remote === undefined ? undefined : new Proxy(ctx.remote, {
    get(inner, prop) {
      if (typeof prop !== 'string') return Reflect.get(inner, prop)
      if (!declared.has(`remote.${prop}`)) {
        throw new Error(`cannot get property "remote.${prop}" without inject`)
      }
      return Reflect.get(inner, prop)
    },
  })
  const strictCtx = new Proxy(ctx, {
    get(target, prop) {
      if (typeof prop !== 'string' || prop === 'get' || prop === 'effect') {
        return Reflect.get(target, prop)
      }
      if (!declared.has(prop)) {
        throw new Error(`cannot get property "${prop}" without inject`)
      }
      if (prop === 'remote' && remoteFacade !== undefined) return remoteFacade
      return Reflect.get(target, prop)
    },
  })
  mod.apply(strictCtx)

  const entry = registrations.find((candidate) => candidate.options.name === 'main')
  assert.ok(entry, 'main registration missing')
  return { entry, render, registrations, configFormsCalls, requireNames }
}

/** Stub global fetch to serve one teams payload. */
function stubFetch(t, payload) {
  const calls = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (input, init) => {
    calls.push({ input: String(input), init })
    return Promise.resolve({ ok: true, json: async () => payload })
  }
  t.after(() => { globalThis.fetch = realFetch })
  return calls
}

// ---------- payload fixtures ----------

const BASE_VALUE = {
  disabledTeams: ['legacy-team'],
  disabledExperts: ['legacy-team/lead'],
  teamEdits: [{ team: 'legacy-team', description: '改过的描述' }],
}

/** The inventory answer that lets collector-on through. */
const MNEMON_READY = [{ entryId: 'm', moduleName: 'dsh-mnemon', enabled: true, fiberPhase: 'active' }]

function basePayload() {
  return {
    complete: true,
    // M12.1 sink gate reads THIS key (src/web.js echoes resolved.wikiSink);
    // a settings-form snapshot can never carry it — the host projects only
    // volatile fields (seam S13), so fixtures must not pretend otherwise.
    wikiSink: 'mnemon',
    teams: [
      {
        skillName: 'experts-demo-team',
        team: 'demo-team',
        displayName: '数字银行管理部',
        description: 'Demo team for panel tests',
        whenToUse: 'Use for demos',
        workflow: 'advice',
        coordinator: 'lead',
        source: 'bundled',
        rank: 600,
        reportLanguage: 'zh',
        experts: [
          { id: 'lead', role: 'coordinator', card: '# 首席\n\nleads the demo' },
          { id: 'coder', role: 'engineer', card: '# 工程师\n\nwrites the demo' },
        ],
        escalations: [{ from: 'coder', to: 'lead', when: 'stuck', priority: 'P1' }],
        teamProse: '## 约定\n按流程走',
      },
      {
        skillName: 'experts-legacy-team',
        team: 'legacy-team',
        description: 'Legacy disabled team',
        workflow: 'review',
        coordinator: 'lead',
        source: 'bundled',
        rank: 600,
        reportLanguage: 'en',
        disabled: true,
        edited: true,
        experts: [],
        escalations: [],
        disabledExperts: [{ id: 'lead', role: 'coordinator' }],
      },
    ],
  }
}

/**
 * Load + fetch + render until the panel is ready, then select `tab`
 * (M9 keeps old assertions on the teams view; new tests pass 'experts').
 * Returns tree + helpers.
 */
async function readyPanel(t, { form, payload, translate, tab = 'teams', remote, pluginNav } = {}) {
  const harness = await loadPanel({
    configForms: form === null ? undefined : (form ?? fakeForm({ value: BASE_VALUE }).form),
    translate,
    remote,
    pluginNav,
  })
  const calls = stubFetch(t, payload ?? basePayload())
  const props = harness.entry.options.inject()
  let tree = harness.render(harness.entry.component, props)
  await tick()
  tree = harness.render(harness.entry.component, props)
  const tabs = findNodes(tree, (n) => n.type === 'button' && n.props['data-tab'] === tab)
  assert.equal(tabs.length, 1, `tab button ${tab} missing`)
  tabs[0].props.onClick()
  return { ...harness, calls, props, get tree() { return harness.render(harness.entry.component, props) } }
}

// ---------- tests ----------

test('main registration injects the configForms form with the entry id', async () => {
  const fake = fakeForm({ value: BASE_VALUE })
  const harness = await loadPanel({ configForms: fake.form })
  assert.deepEqual(harness.configFormsCalls, ['dsh-experts'])
  const props = harness.entry.options.inject()
  assert.equal(props.form, fake.form)
  assert.equal(typeof props.t, 'function')
  // The settings service is delivered through dsh.client.inject, never a
  // factory require: only react + primitives are required.
  assert.deepEqual(harness.requireNames.sort(), [PRIMITIVES_ID, 'react'])
})

test('readonly degradation: no configForms service at all', async (t) => {
  const panel = await readyPanel(t, { form: null })
  const tree = panel.tree
  // No write affordances without the form...
  assert.equal(switches(tree).length, 0)
  // ...except the view-team buttons (m03448): opening a detail modal is a
  // read, so it stays; the edit entry inside the modal is writable-gated.
  assert.deepEqual(buttons(tree).map((b) => collectTexts(b).join('')), ['team.view', 'team.view'])
  // ...and one explicit readonly notice line.
  assert.ok(collectTexts(tree).includes('panel.readonly'))
  // Rows still render with the disabled chip for the legacy team.
  assert.ok(collectTexts(tree).includes('team.disabled'))
})

test('readonly degradation: settings form reports unavailable', async (t) => {
  const unavailable = {
    getSnapshot: () => ({ status: 'unavailable' }),
    subscribe: () => () => {},
  }
  const panel = await readyPanel(t, { form: unavailable })
  const tree = panel.tree
  assert.equal(switches(tree).length, 0)
  assert.deepEqual(buttons(tree).map((b) => collectTexts(b).join('')), ['team.view', 'team.view'])
  assert.ok(collectTexts(tree).includes('panel.readonly'))
})

// 2026-12-21 dead-code audit (m01901): a snapshot that is READY but not
// writable used to render neither switches nor the read-only notice — a
// silent gap. The notice condition is now `!writable`, so every state the
// user cannot write from says so.
test('readonly degradation: ready snapshot with writable:false shows the notice', async (t) => {
  const readyNotWritable = fakeForm({ value: BASE_VALUE, status: 'ready', writable: false })
  const panel = await readyPanel(t, { form: readyNotWritable.form })
  const tree = panel.tree
  assert.equal(switches(tree).length, 0)
  assert.ok(collectTexts(tree).includes('panel.readonly'), 'ready-but-writable:false must not be silent')
})

test('readonly degradation: liveConfig probe detail renders when unavailable', async (t) => {
  const payload = basePayload()
  payload.liveConfig = {
    available: false,
    probe: {
      dshHome: '/home/qa/.dsh',
      loaded: false,
      candidates: [
        { path: '/home/qa/.dsh/profiles/node_modules/@deepseek-ai/schemastery', outcome: 'no-volatile-support' },
        { path: '/home/qa/.dsh/profiles/desktop/node_modules/@deepseek-ai/schemastery', outcome: 'missing' },
        { path: '/home/qa/.dsh/profiles/acp/node_modules/@deepseek-ai/schemastery', outcome: 'load-failed', error: 'Error: Cannot find module @deepseek-ai/cosmokit' },
      ],
    },
  }
  const panel = await readyPanel(t, { form: null, payload })
  const texts = collectTexts(panel.tree)
  assert.ok(texts.includes('panel.readonly'))
  const detail = texts.find((s) => s.startsWith('schemastery:'))
  assert.ok(detail, 'probe detail line missing')
  assert.match(detail, /dshHome=\/home\/qa\/\.dsh/)
  assert.match(detail, /no-volatile-support/)
  assert.match(detail, /missing/)
  // load-failed rows carry the failure text so a user locates the cause in
  // one read instead of guessing (2026-12-18 desktop load-failed incident).
  assert.match(detail, /load-failed \(Error: Cannot find module @deepseek-ai\/cosmokit\)/)
})

test('readonly degradation: no probe detail when liveConfig reports available', async (t) => {
  const payload = basePayload()
  payload.liveConfig = { available: true, probe: { dshHome: '/h', loaded: true, candidates: [] } }
  const panel = await readyPanel(t, { form: null, payload })
  const texts = collectTexts(panel.tree)
  assert.ok(texts.includes('panel.readonly'))
  assert.equal(texts.find((s) => s.startsWith('schemastery:')), undefined)
})

test('writable rows: enable switches, view buttons, status chips', async (t) => {
  const panel = await readyPanel(t)
  const tree = panel.tree
  const rowSwitches = switches(tree).filter((n) => n.props.label !== 'ops.collector')
  assert.equal(rowSwitches.length, 2)
  const demo = rowSwitches.find((n) => n.props.checked === true)
  const legacy = rowSwitches.find((n) => n.props.checked === false)
  assert.ok(demo, 'demo-team switch missing')
  assert.ok(legacy, 'legacy-team switch missing')
  assert.equal(demo.props.label, 'team.enabled')
  assert.equal(demo.props.title, 'team.disableHint')
  const viewButtons = buttons(tree).filter((n) => collectTexts(n).join('') === 'team.view')
  assert.equal(viewButtons.length, 2)
  assert.equal(buttons(tree).filter((n) => collectTexts(n).join('') === 'team.edit').length, 0,
    'edit entry left the cards; it lives in the detail modal footer only')
  const texts = collectTexts(tree).join('\n')
  assert.ok(texts.includes('team.edited'))
  assert.ok(texts.includes('team.disabled'))
})

test('team card layout: single badge glyph, view button in bottom row, inert body', async (t) => {
  const panel = await readyPanel(t)
  const rows = findNodes(panel.tree, (n) => n.props.className === 'dsh-experts-teamrow')
  assert.equal(rows.length, 2)
  for (const row of rows) {
    // The badge is the shared TeamBadgeMark component (composer rows reuse
    // it); the shim does not expand function components, so match by name.
    assert.equal(findNodes(row, (n) => typeof n.type === 'function' && n.type.name === 'TeamBadgeMark').length, 1,
      'exactly one team badge per card (avatar stack retired)')
    const [top, footer] = row.children
    // m03448: the card body is inert — no open button anywhere in the row.
    assert.equal(findNodes(row, (n) => n.type === 'button' && String(n.props['aria-label'] || '').includes('card.open')).length, 0,
      'whole-row open button retired')
    const viewIn = (node) => buttons(node).some((b) => collectTexts(b).join('') === 'team.view')
    assert.ok(viewIn(footer), 'view team button lives in the bottom row')
    assert.ok(!viewIn(top), 'view team button not in the top row')
    assert.ok(collectTexts(footer).join('').includes('panel.expertCount'), 'expert count sits in the bottom row')
    assert.equal(switches(top).length, 1, 'enable switch stays in the top row')
  }
  assert.ok(collectTexts(rows[0]).includes('数字银行管理部'), 'card is named by its displayName')
})

// ---------- card gist (2026-18 user request: one sentence per card; the same
// day's follow-up restored the TEAM row to full text, visually clamped to two
// lines — expert cards keep the one-sentence gist) ----------

test('cards show a one-sentence gist only; whenToUse prose stays off cards', async (t) => {
  const payload = basePayload()
  payload.teams[0].description = '第一句概括团队。第二句是不该出现在卡片上的补充说明。'
  payload.teams[0].whenToUse = '这段使用时机文字不应出现在卡片上'
  payload.teams[0].experts[0].card = '# 首席\n\n人设首句。第二句不上卡片。'
  const teams = await readyPanel(t, { payload, tab: 'teams' })
  let texts = collectTexts(teams.tree).join('\n')
  assert.ok(texts.includes('第一句概括团队。'), 'team card carries the first sentence')
  assert.ok(texts.includes('第二句是不该出现在卡片上的补充说明。'), 'team row carries the full description')
  const desc = findNodes(teams.tree, (n) => n.type === 'p' && String(n.props.style?.WebkitLineClamp ?? '') === '2')
  assert.ok(desc.length >= 1, 'description paragraph clamped to two lines')
  assert.ok(!texts.includes('这段使用时机文字不应出现在卡片上'), 'whenToUse no longer rendered on team cards')
  const experts = await readyPanel(t, { payload, tab: 'experts' })
  texts = collectTexts(experts.tree).join('\n')
  assert.ok(texts.includes('人设首句。'), 'expert card carries the persona first sentence')
  assert.ok(!texts.includes('第二句不上卡片。'), 'persona excerpt cut to one sentence')
  // 2026-12-18 follow-up: gist ≤50 chars and fully visible — no line-clamp
  // class may survive on any card paragraph.
  for (const p of findNodes(experts.tree, (n) => n.type === 'p')) {
    const cls = p.props.className ?? ''
    assert.ok(!String(cls).includes('clamp'), 'card paragraph is not line-clamped')
  }
  for (const p of findNodes(teams.tree, (n) => n.type === 'p')) {
    assert.ok(!String(p.props.className ?? '').includes('clamp'), 'team row paragraph is not line-clamped')
  }
  // A first sentence longer than 50 chars is hard-trimmed to 50 + ellipsis.
  payload.teams[0].experts[0].card = '# 首席\n\n' + '甲'.repeat(60) + '。尾句。\n'
  const long = await readyPanel(t, { payload, tab: 'experts' })
  const longTexts = collectTexts(long.tree).join('\n')
  assert.ok(longTexts.includes('甲'.repeat(50) + '…'), 'over-long first sentence trims to 50 chars')
  assert.ok(!longTexts.includes('甲'.repeat(51)), 'never more than 50 sentence chars on a card')
})

// ---------- M9 tabs + expert cards ----------

test('M9 shell: header card, tab cards with counts, filter row', async (t) => {
  const panel = await readyPanel(t, { tab: 'experts' })
  const tree = panel.tree
  const texts = collectTexts(tree).join('\n')
  assert.ok(texts.includes('panel.title'))
  assert.ok(texts.includes('panel.headerHint'))
  assert.ok(texts.includes('panel.tabExperts'))
  assert.ok(texts.includes('panel.tabTeams'))
  // Counts: 3 expert rows (2 live + 1 individually disabled), 2 of them
  // enabled (legacy team is team-disabled); 2 teams, 1 enabled.
  const tabs = findNodes(tree, (n) => n.type === 'button' && typeof n.props['data-tab'] === 'string')
  assert.equal(tabs.length, 2)
  const expertsTab = tabs.find((n) => n.props['data-tab'] === 'experts')
  const teamsTab = tabs.find((n) => n.props['data-tab'] === 'teams')
  assert.equal(collectTexts(expertsTab).join(''), 'panel.tabExperts3panel.tabEnabled 2')
  assert.equal(collectTexts(teamsTab).join(''), 'panel.tabTeams2panel.tabEnabled 1')
  assert.equal(expertsTab.props['aria-pressed'], true)
  assert.equal(teamsTab.props['aria-pressed'], false)
  // Search box lives in the filter card and drives both tabs.
  const search = findNodes(tree, (n) => n.type === 'input')[0]
  assert.ok(search, 'search input missing')
})

test('M9 experts tab: card per roster entry incl. disabled, locks respected', async (t) => {
  const panel = await readyPanel(t, { tab: 'experts' })
  const tree = panel.tree
  const texts = collectTexts(tree).join('\n')
  // Team chip shows the Chinese displayName, not the kebab id.
  assert.ok(texts.includes('数字银行管理部'), 'expert card chip should render displayName')
  assert.ok(!texts.includes('demo-team'), 'expert card chip must not leak the kebab team id')
  // Fixture cards carry no （title） suffix, so the name falls back to the
  // roster order excerpt text; persona titles surface when present.
  assert.ok(texts.includes('leads the demo'))
  assert.ok(texts.includes('writes the demo'))
  // Individually disabled entry carries the disabled chip and its role text.
  assert.ok(texts.includes('coordinator'))
  assert.ok(texts.includes('team.disabled'))
  const expertSwitches = switches(tree).filter((n) => n.props.label === 'detail.expertEnabled')
  assert.equal(expertSwitches.length, 3)
  const lead = expertSwitches.find((n) => n.props.checked === true && n.props.title === 'detail.coordinatorLock')
  assert.ok(lead, 'demo coordinator switch missing')
  assert.equal(lead.props.disabled, true, 'coordinator stays locked')
  const coder = expertSwitches.find((n) => n.props.checked === true && n.props.title === 'team.disableHint')
  assert.ok(coder, 'coder switch missing')
  const legacy = expertSwitches.find((n) => n.props.checked === false)
  assert.equal(legacy.props.disabled, true, 'experts of a disabled team cannot be toggled')
  // Every writable card offers the per-expert edit button (2026-12-18: the
  // footer action is 编辑专家, not 查看团队 — see the expert dialog test).
  const expertEdits = buttons(tree).filter((n) => collectTexts(n).join('') === 'expert.edit')
  assert.equal(expertEdits.length, 3)
})

test('M9 experts tab: toggling coder off appends the qualified disabledExperts key', async (t) => {
  const fake = fakeForm({ value: BASE_VALUE })
  const panel = await readyPanel(t, { form: fake.form, tab: 'experts' })
  const coder = switches(panel.tree)
    .find((n) => n.props.label === 'detail.expertEnabled' && n.props.title === 'team.disableHint' && n.props.checked === true)
  coder.props.onChange(false)
  await tick()
  panel.tree
  assert.deepEqual(fake.sets.map((s) => s.field), ['disabledExperts'])
  assert.deepEqual(fake.sets[0].next, ['legacy-team/lead', 'demo-team/coder'])
})

test('M12 ops bar: collector switch reads snapshot and writes collectorEnabled (mnemon sink)', async (t) => {
  const fake = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: false } })
  const inv = fakeInventory({ entries: MNEMON_READY })
  const panel = await readyPanel(t, { form: fake.form, remote: inv.remote })
  const sw = switches(panel.tree).find((n) => n.props.label === 'ops.collector')
  assert.ok(sw, 'ops.collector switch missing')
  assert.equal(sw.props.checked, false)
  assert.equal(sw.props.disabled, false, 'mnemon sink must leave the switch writable')
  sw.props.onChange(true)
  await tick()
  assert.deepEqual(fake.sets.map((s) => s.field), ['collectorEnabled'])
  assert.equal(fake.sets[0].next, true)
  assert.equal(inv.calls.length, 1, 'M12.1: collector-on must consult the plugin inventory first')
  assert.equal(modals(panel.tree).length, 0, 'an installed+enabled dsh-mnemon must not open the gate modal')
  const texts = collectTexts(panel.tree).join('\n')
  assert.ok(texts.includes('ops.collectorOn'))
})

test('M12 ops bar: collector switch disabled and gated with a reason when sink is not mnemon', async (t) => {
  const fake = fakeForm({ value: BASE_VALUE })
  const panel = await readyPanel(t, { form: fake.form, payload: { ...basePayload(), wikiSink: 'file' } })
  const sw = switches(panel.tree).find((n) => n.props.label === 'ops.collector')
  assert.ok(sw, 'ops.collector switch missing')
  assert.equal(sw.props.disabled, true)
  assert.equal(sw.props.title, 'ops.collectorNeedsSink')
  sw.props.onChange(true)
  await tick()
  assert.deepEqual(fake.sets, [], 'no write may escape a gated switch')
})

test('M12 sink gate reads the payload, never the snapshot (host-shape regression)', async (t) => {
  // The production bug: describe().value is projected through volatileForm,
  // so a real host snapshot only ever holds the four volatile keys. With the
  // sink ready on the payload, that host-shaped snapshot must leave the
  // switch writable.
  const host = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: false } })
  const inv = fakeInventory({ entries: MNEMON_READY })
  const panel = await readyPanel(t, { form: host.form, remote: inv.remote })
  const sw = switches(panel.tree).find((n) => n.props.label === 'ops.collector')
  assert.ok(sw, 'ops.collector switch missing')
  assert.equal(sw.props.disabled, false, 'payload wikiSink=mnemon must open the gate without a snapshot key')
  sw.props.onChange(true)
  await tick()
  assert.deepEqual(host.sets.map((s) => s.field), ['collectorEnabled'])
  // And the reverse: a snapshot that wrongly advertises wikiSink (no real
  // host sends this shape) must NOT open the gate once the payload stops
  // declaring it — the payload is the single source, fail-closed.
  const lying = fakeForm({ value: { ...BASE_VALUE, wikiSink: 'mnemon', collectorEnabled: false } })
  const stale = await readyPanel(t, { form: lying.form, remote: inv.remote, payload: { ...basePayload(), wikiSink: undefined } })
  const sw2 = switches(stale.tree).find((n) => n.props.label === 'ops.collector')
  assert.equal(sw2.props.disabled, true, 'a payload without wikiSink fails closed even if the snapshot lies')
})

// ---------- M12.1 collector-on plugin gate (seam S15: remote.pluginInventory) ----------

// ---------- M13 纪要写入运维提示（2026-12-23 内网报障：面板要能回答「为什么记忆空间没东西」）----------

const TRIGGER_SKIP_ZH = '最近一次跳过：本轮未触发专家流程（累计 {n} 次）'

test('M13 wiki hint: renders the last outcome from the payload with {n} interpolated', async (t) => {
  const fake = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: false } })
  const inv = fakeInventory({ entries: MNEMON_READY })
  const panel = await readyPanel(t, {
    form: fake.form,
    remote: inv.remote,
    translate: (key) => (key === 'ops.wiki.skipped-no-trigger' ? TRIGGER_SKIP_ZH : key),
    payload: {
      ...basePayload(),
      wikiSink: 'mnemon',
      wikiOps: {
        scope: 'skill-load', sink: 'mnemon', target: 'experts-wiki',
        lastOutcome: 'skipped-no-trigger', lastOutcomeAt: 1766000000000,
        counts: { 'skipped-no-trigger': 3, written: 1 }, sessionsTouched: 2,
      },
    },
  })
  const texts = collectTexts(panel.tree).join('\n')
  assert.ok(texts.includes('ops.wikiLabel'), `缺少提示行前缀：${texts.slice(0, 200)}`)
  assert.ok(texts.includes('累计 3 次'), `计数未注入：${texts}`)
  assert.equal(fake.sets.length, 0, '运维提示只读，不得触发任何配置写入')
})

test('M13 wiki hint: a written outcome and a failed outcome each get their own line', async (t) => {
  const inv = fakeInventory({ entries: MNEMON_READY })
  const stats = (lastOutcome, counts, lastChars = null) => ({
    scope: 'skill-load', sink: 'mnemon', target: 'experts-wiki',
    lastOutcome, lastOutcomeAt: 1766000000000, lastChars, counts, sessionsTouched: 1,
  })
  const charsTranslate = (key) => (key === 'ops.wiki.chars' ? '（{n} 字）' : key)
  const written = await readyPanel(t, {
    remote: inv.remote,
    translate: charsTranslate,
    payload: { ...basePayload(), wikiSink: 'mnemon', wikiOps: stats('written', { written: 2 }, 412) },
  })
  const writtenTexts = collectTexts(written.tree).join('\n')
  assert.ok(writtenTexts.includes('ops.wiki.written'))
  // 2026-12-29 真机那条 163 字节空壳纪要在面板上只显示「已写入」；正文字数是把这类
  // 失败暴露出来的最短路径，所以 written 行必须带字数。
  assert.ok(writtenTexts.includes('（412 字）'), `written 行要带正文字数：${writtenTexts}`)
  // 老服务端载荷没有 lastChars：照常出 written 行，但绝不把缺席渲染成（0 字）。
  const legacy = await readyPanel(t, {
    remote: inv.remote,
    translate: charsTranslate,
    payload: { ...basePayload(), wikiSink: 'mnemon', wikiOps: stats('written', { written: 1 }) },
  })
  const legacyTexts = collectTexts(legacy.tree).join('\n')
  assert.ok(legacyTexts.includes('ops.wiki.written'), '旧载荷没有 lastChars 也照常出 written 行')
  assert.ok(!legacyTexts.includes('字）'), '缺席的字数不得渲染成（0 字）或（null 字）')
  const failed = await readyPanel(t, {
    remote: inv.remote,
    translate: charsTranslate,
    payload: { ...basePayload(), wikiSink: 'mnemon', wikiOps: stats('failed', { failed: 1 }, 0) },
  })
  const failedTexts = collectTexts(failed.tree).join('\n')
  assert.ok(failedTexts.includes('ops.wiki.failed'), '失败口径必须指向 README P4')
  assert.ok(!failedTexts.includes('ops.wiki.written'))
  assert.ok(!failedTexts.includes('字）'), '字数只属于成功写入')
})

test('M13 wiki hint: absent wikiOps renders no line, empty stats read as 尚无写入尝试 not failure', async (t) => {
  const inv = fakeInventory({ entries: MNEMON_READY })
  // 老服务端/未接线：面板不知道，就不许编一句「尚未写入」冒充知情（红线 2 的诚实降级）。
  const absent = await readyPanel(t, { remote: inv.remote, payload: { ...basePayload(), wikiSink: 'mnemon' } })
  const absentTexts = collectTexts(absent.tree).join('\n')
  assert.ok(!absentTexts.includes('ops.wikiLabel'), '无 wikiOps 时整行缺席')
  assert.ok(absentTexts.includes('panel.expertCount') || absentTexts.includes('team.view'), '团队列表本身照常渲染')
  const empty = await readyPanel(t, {
    remote: inv.remote,
    payload: { ...basePayload(), wikiSink: 'mnemon', wikiOps: { scope: 'skill-load', sink: 'mnemon', target: 'experts-wiki', lastOutcome: null, lastOutcomeAt: null, counts: {}, sessionsTouched: 0 } },
  })
  const emptyTexts = collectTexts(empty.tree).join('\n')
  assert.ok(emptyTexts.includes('ops.wikiLabel'), '有 stats 就要出提示行')
  assert.ok(emptyTexts.includes('ops.wiki.none'))
  assert.ok(!emptyTexts.includes('ops.wiki.failed'), '零尝试不得渲染成失败')
})

test('M13 wiki hint: unknown outcome degrades to the raw value instead of dropping the line', async (t) => {
  const inv = fakeInventory({ entries: MNEMON_READY })
  const panel = await readyPanel(t, {
    remote: inv.remote,
    // 真实宿主按字典取值，兜底文案自带 {outcome} 占位；identity translate 会把占位吞掉，
    // 所以这里按宿主形态给一条真文案，验「未知口径原样可见」而不是被抹成空串。
    translate: (key) => (key === 'ops.wiki.other' ? '最近一次：{outcome}' : key),
    payload: {
      ...basePayload(), wikiSink: 'mnemon',
      wikiOps: { scope: 'file', sink: 'file', target: '/x/wiki.md', lastOutcome: 'skipped-brand-new', lastOutcomeAt: 1, counts: { 'skipped-brand-new': 1 } },
    },
  })
  const texts = collectTexts(panel.tree).join('\n')
  assert.ok(texts.includes('ops.wikiLabel'), '兜底也要保留提示行前缀')
  assert.ok(texts.includes('skipped-brand-new'), `兜底要带原始口径值：${texts}`)
})

test('M13 wiki hint: zh and en dictionaries stay in lockstep for the new keys', () => {
  const source = readFileSync(MODULE_PATH, 'utf8')
  for (const key of ['ops.wikiLabel', 'ops.wiki.none', 'ops.wiki.written', 'ops.wiki.failed', 'ops.wiki.rejected-redaction', 'ops.wiki.skipped-no-model', 'ops.wiki.skipped-no-trigger', 'ops.wiki.skipped-turn-not-completed', 'ops.wiki.other']) {
    const hits = source.match(new RegExp(`'${key.replace(/\./g, '\\.')}':`, 'g')) ?? []
    assert.equal(hits.length, 2, `${key} 必须 zh/en 各一份，实测 ${hits.length}`)
  }
})

test('M12.1 gate: path-installed dsh-mnemon counts as installed', async (t) => {
  const fake = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: false } })
  const inv = fakeInventory({ entries: [{ entryId: 'p', moduleName: '/Users/dev/repos/dsh-mnemon', enabled: true }] })
  const panel = await readyPanel(t, { form: fake.form, remote: inv.remote })
  switches(panel.tree).find((n) => n.props.label === 'ops.collector').props.onChange(true)
  await tick()
  assert.deepEqual(fake.sets.map((s) => s.next), [true], 'the endsWith match lets local installs through')
})

test('M12.1 gate: missing dsh-mnemon opens the install modal and writes nothing', async (t) => {
  const fake = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: false } })
  const inv = fakeInventory({ entries: [{ entryId: 'c', moduleName: 'dsh-context', enabled: true }] })
  const panel = await readyPanel(t, { form: fake.form, remote: inv.remote })
  switches(panel.tree).find((n) => n.props.label === 'ops.collector').props.onChange(true)
  await tick()
  assert.deepEqual(fake.sets, [], 'a refused collector-on writes nothing')
  const modal = modals(panel.tree).find((n) => n.props.title === 'ops.gateTitle')
  assert.ok(modal, 'gate modal missing')
  assert.equal(modal.props.description, 'ops.gateMissing')
  assert.equal(modal.props.closeLabel, 'ops.gateClose')
  modal.props.onClose()
  assert.equal(modals(panel.tree).find((n) => n.props.title === 'ops.gateTitle'), undefined, 'close clears the gate')
})

test('M12.1 gate: installed-but-disabled dsh-mnemon asks to enable it', async (t) => {
  const fake = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: false } })
  const inv = fakeInventory({ entries: [{ entryId: 'm', moduleName: 'dsh-mnemon', enabled: false }] })
  const panel = await readyPanel(t, { form: fake.form, remote: inv.remote })
  switches(panel.tree).find((n) => n.props.label === 'ops.collector').props.onChange(true)
  await tick()
  assert.deepEqual(fake.sets, [], 'a disabled plugin is not a pass')
  const modal = modals(panel.tree).find((n) => n.props.title === 'ops.gateTitle')
  assert.ok(modal, 'gate modal missing')
  assert.equal(modal.props.description, 'ops.gateDisabled')
})

test('M12.1 gate: absent remote namespace surfaces as unknown, never as ready', async (t) => {
  const fake = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: false } })
  const panel = await readyPanel(t, { form: fake.form })
  switches(panel.tree).find((n) => n.props.label === 'ops.collector').props.onChange(true)
  await tick()
  assert.deepEqual(fake.sets, [], 'cannot verify → cannot write')
  const modal = modals(panel.tree).find((n) => n.props.title === 'ops.gateTitle')
  assert.ok(modal, 'gate modal missing')
  // 2026-12-22 (m02367): 'unknown' must name its branch — the gate text plus
  // a 诊断： suffix, never a bare "cannot verify".
  assert.ok(modal.props.description.startsWith('ops.gateUnknown'), 'gate text missing')
  assert.ok(modal.props.description.includes('ctx.remote'), `unknown reason lost: ${modal.props.description}`)
})

test('M12.1 gate: a rejecting inventory list is unknown, not missing', async (t) => {
  const fake = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: false } })
  const inv = fakeInventory({ fail: new Error('rpc down') })
  const panel = await readyPanel(t, { form: fake.form, remote: inv.remote })
  switches(panel.tree).find((n) => n.props.label === 'ops.collector').props.onChange(true)
  await tick()
  assert.deepEqual(fake.sets, [], 'an RPC failure must not be laundered into a verdict')
  const modal = modals(panel.tree).find((n) => n.props.title === 'ops.gateTitle')
  assert.ok(modal, 'gate modal missing')
  assert.ok(modal.props.description.startsWith('ops.gateUnknown'), 'gate text missing')
  assert.ok(modal.props.description.includes('rpc down'), `thrown error lost: ${modal.props.description}`)
})

test('M12.1 gate: turning the collector off writes directly without probing', async (t) => {
  const fake = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: true } })
  const inv = fakeInventory({ entries: [] })
  const panel = await readyPanel(t, { form: fake.form, remote: inv.remote })
  switches(panel.tree).find((n) => n.props.label === 'ops.collector').props.onChange(false)
  await tick()
  assert.deepEqual(fake.sets.map((s) => s.next), [false])
  assert.equal(inv.calls.length, 0, 'the off direction never needs the plugin')
})

test('M12.1 gate: an ok:false envelope refusal surfaces the remote error verbatim', async (t) => {
  const fake = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: false } })
  const inv = fakeInventory({ notOk: { code: 'plugin-inventory/unavailable', message: 'gateway offline', details: {} } })
  const panel = await readyPanel(t, { form: fake.form, remote: inv.remote })
  switches(panel.tree).find((n) => n.props.label === 'ops.collector').props.onChange(true)
  await tick()
  assert.deepEqual(fake.sets, [], 'an ok:false envelope must not be laundered into a write')
  const modal = modals(panel.tree).find((n) => n.props.title === 'ops.gateTitle')
  assert.ok(modal, 'gate modal missing')
  assert.ok(modal.props.description.startsWith('ops.gateUnknown'), 'gate text missing')
  assert.ok(modal.props.description.includes('gateway offline'), `envelope error lost: ${modal.props.description}`)
  assert.ok(modal.props.description.includes('plugin-inventory/unavailable'), 'error code lost')
})

test('M12.1 gate (legacy shape guard): a bare-snapshot reply is an unknown, never a pass', async (t) => {
  const fake = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: false } })
  const inv = {
    calls: [],
    remote: { pluginInventory: { list: () => Promise.resolve({ entries: [{ entryId: 'm', moduleName: 'dsh-mnemon', enabled: true }] }) } },
  }
  const panel = await readyPanel(t, { form: fake.form, remote: inv.remote })
  switches(panel.tree).find((n) => n.props.label === 'ops.collector').props.onChange(true)
  await tick()
  assert.deepEqual(fake.sets, [], 'no {ok:true} marker means no verdict, whatever the payload looks like')
  const modal = modals(panel.tree).find((n) => n.props.title === 'ops.gateTitle')
  assert.ok(modal && modal.props.description.includes('信封'), `shape refusal not diagnosed: ${modal && modal.props.description}`)
})

test('M12.1 gate: the switch stays disabled while the probe is in flight', async (t) => {
  const fake = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: false } })
  const inv = fakeInventory({ hang: true })
  const panel = await readyPanel(t, { form: fake.form, remote: inv.remote })
  const sw = switches(panel.tree).find((n) => n.props.label === 'ops.collector')
  sw.props.onChange(true)
  const busyTree = panel.tree
  const busySw = switches(busyTree).find((n) => n.props.label === 'ops.collector')
  assert.equal(busySw.props.disabled, true, 'an in-flight probe must grey the switch (no double-fire)')
  assert.deepEqual(fake.sets, [], 'nothing written before the probe answers')
})

test('M12.2 gate: the go button jumps to the plugin page, closes the modal, writes nothing', async (t) => {
  const fake = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: false } })
  const inv = fakeInventory({ entries: [] })
  const opened = []
  const panel = await readyPanel(t, {
    form: fake.form,
    remote: inv.remote,
    pluginNav: { openBundle: (name) => opened.push(name) },
  })
  switches(panel.tree).find((n) => n.props.label === 'ops.collector').props.onChange(true)
  await tick()
  const modal = modals(panel.tree).find((n) => n.props.title === 'ops.gateTitle')
  assert.ok(modal, 'gate modal missing')
  const go = findNodes(modal.props.footer, (n) => n.type === ButtonStub)[0]
  assert.ok(go, 'gate modal missing its jump button')
  assert.deepEqual(collectTexts(go), ['ops.gateGo'])
  go.props.onClick()
  assert.deepEqual(opened, ['dsh-mnemon'], 'the jump is openBundle(dsh-mnemon), nothing else')
  assert.deepEqual(fake.sets, [], 'jumping is navigating, never writing')
  assert.equal(modals(panel.tree).find((n) => n.props.title === 'ops.gateTitle'), undefined, 'the modal closes on jump')
})

test('M12.2 gate: no pluginNavigation service → no jump button, never a dead control', async (t) => {
  const fake = fakeForm({ value: { ...BASE_VALUE, collectorEnabled: false } })
  const inv = fakeInventory({ entries: [] })
  const panel = await readyPanel(t, { form: fake.form, remote: inv.remote })
  switches(panel.tree).find((n) => n.props.label === 'ops.collector').props.onChange(true)
  await tick()
  const modal = modals(panel.tree).find((n) => n.props.title === 'ops.gateTitle')
  assert.ok(modal, 'gate modal missing')
  assert.ok(modal.props.footer === null || modal.props.footer === undefined, 'absent service must drop the footer entirely')
  assert.equal(modal.props.closeLabel, 'ops.gateClose', 'the plain-close path still works')
})

test('M9 experts tab: disabled expert renders its persona title (card travels in payload)', async (t) => {
  const payload = basePayload()
  const legacy = payload.teams.find((x) => x.team === 'legacy-team')
  legacy.disabledExperts = [{ id: 'lead', role: 'coordinator', card: '# 专家：lead（停用经理）\n\nretired persona text' }]
  const panel = await readyPanel(t, { payload, tab: 'experts' })
  const texts = collectTexts(panel.tree).join('\n')
  assert.ok(texts.includes('停用经理'), 'grid card shows the Chinese persona title, not the raw id')
  assert.ok(texts.includes('retired persona text'), 'grid card shows the persona excerpt')
  // Detail-modal disabled section uses the same card.
  const tabs = findNodes(panel.tree, (n) => n.type === 'button' && typeof n.props['data-tab'] === 'string')
  tabs.find((n) => n.props['data-tab'] === 'teams').props.onClick()
  openTeamDetail(panel.tree, 'legacy-team')
  const modalTexts = collectTexts(modals(panel.tree)[0]).join('\n')
  assert.ok(modalTexts.includes('停用经理'), 'detail modal disabled row keeps the Chinese title')
})

test('M9: card-less disabled entries (legacy payload) keep the role fallback in the modal', async (t) => {
  const panel = await readyPanel(t)
  openTeamDetail(panel.tree, 'legacy-team')
  const modalTexts = collectTexts(modals(panel.tree)[0]).join('\n')
  assert.ok(modalTexts.includes('coordinator'), 'role text stays as fallback when no card is present')
})

test('M9 status filter: dropdown switches between all / enabled / disabled', async (t) => {
  const payload = basePayload()
  const legacy = payload.teams.find((x) => x.team === 'legacy-team')
  legacy.disabledExperts = [{ id: 'lead', role: 'coordinator', card: '# 专家：lead（停用经理）\n\nretired persona text' }]
  const panel = await readyPanel(t, { payload, tab: 'experts' })
  const findStatusMenu = () => findNodes(panel.tree, (n) => n.type === MenuStub)
    .find((n) => Array.isArray(n.props.items) && n.props.items.some((i) => i.id === 'disabled'))
  const menu = findStatusMenu()
  assert.ok(menu, 'status filter Menu missing')
  assert.deepEqual(menu.props.items.map((i) => i.id), ['all', 'enabled', 'disabled'])
  assert.ok(collectTexts(menu.props.anchor).join('').includes('filter.all'), 'anchor shows current selection')
  const pick = async (id) => {
    findStatusMenu().props.onSelect(id)
    await tick()
    return collectTexts(panel.tree).join('\n')
  }
  let texts = await pick('enabled')
  assert.ok(texts.includes('writes the demo'), 'enabled expert stays visible')
  assert.ok(!texts.includes('停用经理'), 'disabled expert filtered out of the enabled view')
  texts = await pick('disabled')
  assert.ok(texts.includes('停用经理'), 'disabled expert visible in the disabled view')
  assert.ok(!texts.includes('writes the demo'), 'enabled experts hidden in the disabled view')
  texts = await pick('all')
  assert.ok(texts.includes('writes the demo') && texts.includes('停用经理'), 'all view restores both')
  assert.ok(collectTexts(findStatusMenu().props.anchor).join('').includes('filter.all'), 'anchor label follows selection')
})

test('expert dialog: edit-expert opens bio above, this expert only below', async (t) => {
  const fake = fakeForm({ value: BASE_VALUE })
  const panel = await readyPanel(t, { form: fake.form, tab: 'experts' })
  const edits = buttons(panel.tree).filter((n) => collectTexts(n).join('') === 'expert.edit')
  edits[1].props.onClick() // coder card (roster order: demo lead, demo coder, legacy lead)
  const tree = panel.tree
  assert.equal(modals(tree).length, 1, 'exactly one dialog opens')
  const texts = collectTexts(modals(tree)[0]).join('\n')
  assert.ok(texts.includes('expert.bio'), 'profile section missing')
  // 2026-12-18 redesign: the 该专家配置 heading and the technical hint line
  // were deleted; the persona label stays, the section carries the card glyph.
  assert.ok(!texts.includes('expert.settings'), 'settings heading removed')
  assert.ok(!texts.includes('edit.expertCardHint'), 'technical hint line removed')
  assert.ok(texts.includes('edit.expertCard'), 'persona label missing')
  // The shim does not expand function components, so assert the avatar disc
  // (span with the 50% round border) that wraps ExpertGlyph.
  assert.ok(
    findNodes(modals(tree)[0], (n) => n.type === 'span' && n.props.style?.borderRadius === '50%').length >= 1,
    'colored avatar disc missing',
  )
  assert.ok(texts.includes('数字银行管理部'), 'team chip missing')
  assert.ok(texts.includes('panel.specialist'), 'role chip missing')
  assert.ok(texts.includes('writes the demo'), 'persona excerpt missing')
  assert.ok(!texts.includes('leads the demo'), 'no other expert content in this dialog')
  // Exactly one textarea, carrying coder's own card — not the whole roster.
  const areas = textareas(tree)
  assert.equal(areas.length, 1)
  assert.ok(areas[0].props.value.includes('writes the demo'))
  // Unchanged save: closes without any write.
  buttonByLabel(modals(tree)[0].props.footer, 'edit.save').props.onClick()
  await tick()
  assert.equal(fake.sets.length, 0)
  assert.equal(modals(panel.tree).length, 0, 'dialog closed after unchanged save')
})

test('expert dialog: save merges {id, card} into the team entry, preserving peers', async (t) => {
  const fake = fakeForm({ value: {
    ...BASE_VALUE,
    teamEdits: [{ team: 'demo-team', experts: [{ id: 'lead', card: 'kept lead edit' }] }],
  } })
  const panel = await readyPanel(t, { form: fake.form, tab: 'experts' })
  const edits = buttons(panel.tree).filter((n) => collectTexts(n).join('') === 'expert.edit')
  edits[1].props.onClick()
  textareas(panel.tree)[0].props.onChange({ target: { value: '# 工程师\n新卡片' } })
  buttonByLabel(modals(panel.tree)[0].props.footer, 'edit.save').props.onClick()
  await tick()
  assert.deepEqual(fake.sets.map((s) => s.field), ['teamEdits'])
  // upsertExpertEdit: coder appended after the stored lead edit inside the
  // same demo-team entry (peers preserved — the array is merged, not replaced).
  assert.deepEqual(fake.sets[0].next, [
    { team: 'demo-team', experts: [
      { id: 'lead', card: 'kept lead edit' },
      { id: 'coder', card: '# 工程师\n新卡片' },
    ] },
  ])
  assert.equal(modals(panel.tree).length, 0, 'dialog closed after a successful save')
})

// 2026-12-22 (user m02690/m02696): a teamEdits card masks the file card —
// the panel must surface that per expert (chip + hint) and offer a one-click
// restore that REMOVES only that expert's card entry from teamEdits.
test('overridden card: chip on grid, hint + restore button in dialog, restore merges', async (t) => {
  const payload = basePayload()
  payload.teams[0].experts[1].overridden = true
  const fake = fakeForm({ value: {
    ...BASE_VALUE,
    teamEdits: [
      { team: 'legacy-team', description: '改过的描述' },
      { team: 'demo-team', whenToUse: '覆盖时机', experts: [{ id: 'coder', card: '覆盖卡' }] },
    ],
  } })
  const panel = await readyPanel(t, { form: fake.form, payload, tab: 'experts' })
  const all = () => collectTexts(panel.tree).join('\n')
  assert.ok(all().includes('edit.overriddenChip'), 'grid chip missing on the overridden row')
  const edits = buttons(panel.tree).filter((n) => collectTexts(n).join('') === 'expert.edit')
  edits[0].props.onClick() // demo lead — file-sourced, must show no affordance
  await tick()
  const leadModal = modals(panel.tree)[0]
  assert.ok(leadModal !== undefined, 'lead dialog missing')
  assert.equal(buttonByLabel(leadModal.props.footer, 'edit.restoreFileCard'), undefined,
    'no restore button for a file-sourced expert')
  assert.ok(!collectTexts(leadModal).join('\n').includes('edit.overriddenHint'), 'hint leaked to lead dialog')
  buttonByLabel(leadModal.props.footer, 'edit.cancel').props.onClick()
  await tick()
  edits[1].props.onClick() // coder — overridden
  await tick()
  const modal = modals(panel.tree)[0]
  const texts = collectTexts(modal).join('\n')
  assert.ok(texts.includes('edit.overriddenChip'), 'dialog chip missing')
  assert.ok(texts.includes('edit.overriddenHint'), 'masking hint missing')
  buttonByLabel(modal.props.footer, 'edit.restoreFileCard').props.onClick()
  await tick()
  assert.deepEqual(fake.sets.map((s) => s.field), ['teamEdits'])
  // removeExpertEdit drops coder's entry only: the whenToUse overlay and the
  // legacy-team entry survive untouched.
  assert.deepEqual(fake.sets[0].next, [
    { team: 'legacy-team', description: '改过的描述' },
    { team: 'demo-team', whenToUse: '覆盖时机' },
  ])
  assert.equal(modals(panel.tree).length, 0, 'dialog closed after restore')
})

test('restore drops the whole teamEdits entry when the card was its only field', async (t) => {
  const payload = basePayload()
  payload.teams[0].experts[1].overridden = true
  const fake = fakeForm({ value: {
    ...BASE_VALUE,
    teamEdits: [{ team: 'demo-team', experts: [{ id: 'coder', card: '覆盖卡' }] }],
  } })
  const panel = await readyPanel(t, { form: fake.form, payload, tab: 'experts' })
  const edits = buttons(panel.tree).filter((n) => collectTexts(n).join('') === 'expert.edit')
  edits[1].props.onClick()
  await tick()
  buttonByLabel(modals(panel.tree)[0].props.footer, 'edit.restoreFileCard').props.onClick()
  await tick()
  // A bare {team} residue would keep flipping payload `edited` — the whole
  // entry (the only one here) is removed, leaving an empty list.
  assert.deepEqual(fake.sets[0].next, [])
})

test('M9 search: experts tab filters by persona text, no-match box is expert-shaped', async (t) => {
  const panel = await readyPanel(t, { tab: 'experts' })
  const search = findNodes(panel.tree, (n) => n.type === 'input')[0]
  search.props.onChange({ target: { value: 'writes' } })
  let tree = panel.tree
  let texts = collectTexts(tree).join('\n')
  assert.ok(texts.includes('writes the demo'))
  assert.ok(!texts.includes('leads the demo'), 'non-matching expert hidden')
  search.props.onChange({ target: { value: 'zzz-no-such' } })
  tree = panel.tree
  texts = collectTexts(tree).join('\n')
  assert.ok(texts.includes('panel.noMatchExperts'))
  assert.ok(texts.includes('panel.noMatchExpertsHint'))
})

test('M9 tabs round-trip: experts grid <-> team rows without losing the query', async (t) => {
  const panel = await readyPanel(t, { tab: 'experts' })
  const search = findNodes(panel.tree, (n) => n.type === 'input')[0]
  search.props.onChange({ target: { value: 'Legacy' } })
  // teams tab: legacy team matches on team text; experts tab: no expert
  // carries that token (role/card hay only).
  const tabs = findNodes(panel.tree, (n) => n.type === 'button' && typeof n.props['data-tab'] === 'string')
  tabs.find((n) => n.props['data-tab'] === 'teams').props.onClick()
  let texts = collectTexts(panel.tree).join('\n')
  assert.ok(texts.includes('Legacy disabled team'))
  assert.ok(!texts.includes('Demo team for panel tests'))
  tabs.find((n) => n.props['data-tab'] === 'experts').props.onClick()
  texts = collectTexts(panel.tree).join('\n')
  assert.ok(texts.includes('panel.noMatchExperts'))
})

test('disabling a team writes the whole disabledTeams array', async (t) => {
  const fake = fakeForm({ value: BASE_VALUE })
  const panel = await readyPanel(t, { form: fake.form })
  const tree = panel.tree
  const demo = switches(tree).find((n) => n.props.checked === true)
  demo.props.onChange(false)
  await tick()
  panel.tree // re-render to flush busy state
  assert.deepEqual(fake.sets.map((s) => s.field), ['disabledTeams'])
  assert.deepEqual(fake.sets[0].next, ['legacy-team', 'demo-team'])
})

test('re-enabling a disabled team removes it from disabledTeams', async (t) => {
  const fake = fakeForm({ value: BASE_VALUE })
  const panel = await readyPanel(t, { form: fake.form })
  const legacy = switches(panel.tree).find((n) => n.props.label === 'team.enabled' && n.props.checked === false)
  legacy.props.onChange(true)
  await tick()
  panel.tree
  assert.deepEqual(fake.sets.map((s) => s.field), ['disabledTeams'])
  assert.deepEqual(fake.sets[0].next, [])
})

test('detail modal: roster switches, coordinator lock, disabled-expert re-enable', async (t) => {
  const fake = fakeForm({ value: BASE_VALUE })
  const panel = await readyPanel(t, { form: fake.form })
  // Open the demo team row.
  openTeamDetail(panel.tree, '数字银行管理部')
  let tree = panel.tree
  assert.equal(modals(tree).length, 1)
  // Roster rows: lead locked, coder free. Roster switches carry the
  // detail.expertEnabled label; team-row switches carry team.enabled.
  const roster = switches(tree).filter((n) => n.props.label === 'detail.expertEnabled')
  const lead = roster.find((n) => n.props.title === 'detail.coordinatorLock')
  const coder = roster.find((n) => n.props.title === 'team.disableHint')
  assert.ok(lead, 'coordinator switch missing')
  assert.equal(lead.props.disabled, true)
  assert.ok(coder, 'coder switch missing')
  coder.props.onChange(false)
  await tick()
  tree = panel.tree
  assert.deepEqual(fake.sets.map((s) => s.field), ['disabledExperts'])
  assert.deepEqual(fake.sets[0].next, ['legacy-team/lead', 'demo-team/coder'])

  // Re-enable path: open the legacy team and flip its disabled expert back.
  fake.sets.length = 0
  openTeamDetail(tree, 'legacy-team')
  tree = panel.tree
  const reenable = switches(tree).find((n) => n.props.label === 'detail.reenable')
  assert.ok(reenable, 're-enable switch missing')
  reenable.props.onChange(true)
  await tick()
  assert.deepEqual(fake.sets[0].next, [])
})

test('detail modal: hero badge + footer is edit/close only (reset retired)', async (t) => {
  const panel = await readyPanel(t)
  openTeamDetail(panel.tree, '数字银行管理部')
  let tree = panel.tree
  const modal = modals(tree)[0]
  // m03568: the reset button and its confirm dialog are gone — the footer is
  // edit (writable) + close, nothing else, even for an edited team.
  assert.equal(buttonByLabel(modal.props.footer, 'team.edit') !== undefined, true)
  assert.equal(buttonByLabel(modal.props.footer, 'modal.close') !== undefined, true)
  assert.equal(buttons(modal.props.footer).length, 2, 'no reset affordance left in the footer')
  // m03659: the badge shares the header title line with the team name, and
  // the expert-count line sits under the name inside that same title node;
  // the body keeps description / chips / italic whenToUse in their original
  // order with no badge and no count paragraph left in it.
  assert.equal(modal.props.description, undefined, 'description stays a body paragraph')
  // Headless rework (2026-12-21): the host Modal contract types `title` as the
  // aria-label STRING, so the badge header is self-drawn in children instead —
  // assert the contract hold: string title, headless mode, no closeLabel.
  assert.equal(typeof modal.props.title, 'string', 'title is the aria-label string')
  assert.equal(modal.props.headless, true, 'detail dialog runs headless')
  assert.equal(modal.props.closeLabel, undefined, 'headless mode drops closeLabel')
  assert.ok(modal.props.title.includes('数字银行管理部'), 'aria-label carries the team name')
  assert.ok(modal.props.title.includes('panel.expertCount'), 'aria-label carries the count line')
  const wrap = Array.isArray(modal.children) ? modal.children[0] : modal.children
  const [headerRow, bodyDiv] = wrap.children
  assert.equal(findNodes(headerRow, (n) => typeof n.type === 'function' && n.type.name === 'TeamBadgeMark').length, 1,
    'team badge sits on the self-drawn header row')
  const closeBtn = findNodes(headerRow, (n) => n.type === 'button' && n.props.className === 'dsh-experts-modal-close')[0]
  assert.ok(closeBtn !== undefined, 'header row carries the mirrored close button')
  assert.equal(closeBtn.props['aria-label'], 'modal.close')
  const headerTexts = collectTexts(headerRow).join('\n')
  assert.ok(headerTexts.includes('panel.expertCount'), 'count line sits under the name')
  assert.ok(headerTexts.includes('数字银行管理部'), 'header row carries the team name')
  const [descP, chipRow] = bodyDiv.children
  assert.ok(collectTexts(descP).join('') === 'Demo team for panel tests', 'description paragraph leads the body')
  assert.equal(findNodes(chipRow, (n) => typeof n.type === 'function' && n.type.name === 'TeamBadgeMark').length, 0,
    'chips row carries no badge')
  const bodyTexts = collectTexts(bodyDiv).join('\n')
  assert.ok(bodyTexts.includes('Use for demos'), 'whenToUse line stays under the chips')
  assert.equal(bodyTexts.includes('panel.expertCount'), false, 'count line no longer duplicated in the body')

  openTeamDetail(tree, 'legacy-team')
  tree = panel.tree
  const legacy = modals(tree)[0]
  assert.equal(buttons(legacy.props.footer).length, 2, 'edited team: still just edit + close, no reset')
  assert.ok(collectTexts(legacy).join('\n').includes('team.edited'), 'edited chip still informs')
})

test('edit dialog: only changed fields are written via upsert', async (t) => {
  const fake = fakeForm({ value: BASE_VALUE })
  const panel = await readyPanel(t, { form: fake.form })
  openTeamDetail(panel.tree, '数字银行管理部')
  let tree = panel.tree
  buttonByLabel(modals(tree)[0].props.footer, 'team.edit').props.onClick()
  tree = panel.tree
  // Team-level dialog (2026-12-18 redesign): one Input (whenToUse), zero
  // textareas — cards left this dialog; the roster renders on top as a
  // two-column icon grid reusing the expert-card glyphs.
  assert.equal(inputs(tree).length, 1)
  assert.equal(textareas(tree).length, 0)
  const editTexts = collectTexts(tree).join('\n')
  assert.ok(editTexts.includes('expert.roster'), 'roster section missing')
  assert.ok(editTexts.includes('lead') && editTexts.includes('coder'), 'roster rows missing')
  // Second-round ordering (2026-12-18): read-only intro on top, whenToUse under
  // it, roster last — all scoped to the dialog itself.
  const modalTexts = collectTexts(modals(tree)[0]).join('\n')
  const atIntro = modalTexts.indexOf('edit.intro')
  const atWhen = modalTexts.indexOf('edit.whenToUse')
  const atRoster = modalTexts.indexOf('expert.roster')
  assert.ok(modalTexts.includes('Demo team for panel tests'), 'team intro line missing')
  assert.ok(atIntro !== -1 && atIntro < atWhen && atWhen < atRoster, 'dialog section order changed')
  // Intro carries the same gradient team mark as the sidebar cards (2026-12-18);
  // the mark is the shared TeamBadgeMark component (shim keeps it opaque).
  assert.ok(
    findNodes(modals(tree)[0], (n) => typeof n.type === 'function' && n.type.name === 'TeamBadgeMark').length >= 1,
    'team badge icon missing from intro panel',
  )
  assert.ok(
    findNodes(modals(tree)[0], (n) => n.type === 'span' && n.props.style?.borderRadius === 999).length >= 2,
    'roster avatar discs missing',
  )
  const whenToUse = inputs(tree).find((n) => n.props.value === 'Use for demos')
  whenToUse.props.onChange({ target: { value: '新时机' } })
  tree = panel.tree
  buttonByLabel(modals(tree)[0].props.footer, 'edit.save').props.onClick()
  await tick()
  tree = panel.tree
  assert.deepEqual(fake.sets.map((s) => s.field), ['teamEdits'])
  // Whole-array upsert: the pre-existing legacy-team entry is preserved.
  assert.deepEqual(fake.sets[0].next, [
    { team: 'legacy-team', description: '改过的描述' },
    { team: 'demo-team', whenToUse: '新时机' },
  ])
  // A successful save closes the dialog.
  assert.equal(inputs(tree).length, 0)
})

test('edit dialog: unchanged save closes without any write', async (t) => {
  const fake = fakeForm({ value: BASE_VALUE })
  const panel = await readyPanel(t, { form: fake.form })
  openTeamDetail(panel.tree, '数字银行管理部')
  buttonByLabel(modals(panel.tree)[0].props.footer, 'team.edit').props.onClick()
  buttonByLabel(modals(panel.tree)[0].props.footer, 'edit.save').props.onClick()
  await tick()
  assert.equal(fake.sets.length, 0)
  assert.equal(inputs(panel.tree).length, 0)
})

test('edit dialog: a roster cell opens that expert persona card on top', async (t) => {
  const fake = fakeForm({ value: BASE_VALUE })
  const panel = await readyPanel(t, { form: fake.form })
  openTeamDetail(panel.tree, '数字银行管理部')
  buttonByLabel(modals(panel.tree)[0].props.footer, 'team.edit').props.onClick()
  // Roster cells are buttons keyed by expert id (2026-12-18 second round).
  const cell = findNodes(panel.tree, (n) => n.type === 'button' && n.props['data-open-expert'] === 'coder')
  assert.equal(cell.length, 1)
  cell[0].props.onClick()
  let tree = panel.tree
  assert.equal(modals(tree).length, 2, 'persona dialog stacks over the team dialog')
  assert.equal(textareas(tree).length, 1)
  assert.equal(inputs(tree).length, 1, 'team draft stays alive underneath')
  assert.equal(textareas(tree)[0].props.value, '# 工程师\n\nwrites the demo')
  // Saving there upserts only this expert's card and leaves the team dialog open.
  textareas(tree)[0].props.onChange({ target: { value: '# 工程师\n\nv2' } })
  tree = panel.tree
  buttonByLabel(modals(tree)[1].props.footer, 'edit.save').props.onClick()
  await tick()
  tree = panel.tree
  assert.equal(fake.sets.length, 1)
  assert.deepEqual(fake.sets[0].next, [
    { team: 'legacy-team', description: '改过的描述' },
    { team: 'demo-team', experts: [{ id: 'coder', card: '# 工程师\n\nv2' }] },
  ])
  assert.equal(modals(tree).length, 1, 'team dialog stays open after the expert save')
  assert.equal(inputs(tree).length, 1)
  // Cancelling the persona dialog without a save keeps the team draft untouched.
  findNodes(tree, (n) => n.type === 'button' && n.props['data-open-expert'] === 'lead')[0].props.onClick()
  tree = panel.tree
  buttonByLabel(modals(tree)[1].props.footer, 'edit.cancel').props.onClick()
  assert.equal(modals(panel.tree).length, 1)
  assert.equal(fake.sets.length, 1, 'an unchanged persona draft must not write')
})

test('edit dialog: client-side validation blocks bad fields before any write', async (t) => {
  const fake = fakeForm({ value: BASE_VALUE })
  const panel = await readyPanel(t, { form: fake.form })
  /** Detail modal via the row's view button, then footer edit; returns the edit tree. */
  const openEdit = () => {
    openTeamDetail(panel.tree, '数字银行管理部')
    buttonByLabel(modals(panel.tree)[0].props.footer, 'team.edit').props.onClick()
    return panel.tree
  }

  const badCases = [
    { value: '两行\n描述', expect: 'edit.err.line' },
    { value: '带竖线|的字段', expect: 'edit.err.line' },
    { value: '', expect: 'edit.err.empty' },
  ]
  for (const { value, expect } of badCases) {
    const editTree = openEdit()
    const whenToUse = inputs(editTree).find((n) => n.props.value === 'Use for demos')
    whenToUse.props.onChange({ target: { value } })
    const saveTree = panel.tree
    buttonByLabel(modals(saveTree)[0].props.footer, 'edit.save').props.onClick()
    await tick()
    assert.ok(
      collectTexts(panel.tree).includes(expect),
      `expected error text ${expect} for value ${JSON.stringify(value)}`,
    )
    assert.equal(fake.sets.length, 0, 'no write may happen for an invalid draft')
    // Cancel out of the still-open dialog.
    buttonByLabel(modals(panel.tree)[0].props.footer, 'edit.cancel').props.onClick()
  }

  // Persona-card gates now live in the per-expert dialog: fence, then byte budget.
  const expertTab = findNodes(panel.tree, (n) => n.type === 'button' && n.props['data-tab'] === 'experts')
  expertTab[0].props.onClick()
  const openCoderExpertDialog = () => {
    const edits = buttons(panel.tree).filter((n) => collectTexts(n).join('') === 'expert.edit')
    edits[1].props.onClick()
    return panel.tree
  }
  const cardCases = [
    { value: '````bad fence', expect: 'edit.err.cardFence' },
    { value: 'a'.repeat(32769), expect: 'edit.err.cardBytes' },
  ]
  for (const { value, expect } of cardCases) {
    const editTree = openCoderExpertDialog()
    textareas(editTree)[0].props.onChange({ target: { value } })
    const saveTree = panel.tree
    buttonByLabel(modals(saveTree)[0].props.footer, 'edit.save').props.onClick()
    await tick()
    assert.ok(collectTexts(panel.tree).includes(expect))
    assert.equal(fake.sets.length, 0)
    buttonByLabel(modals(panel.tree)[0].props.footer, 'edit.cancel').props.onClick()
  }
})

test('form.set rejection surfaces a loud notice and keeps the dialog open', async (t) => {
  const fake = fakeForm({ value: BASE_VALUE, result: false })
  const panel = await readyPanel(t, { form: fake.form })
  openTeamDetail(panel.tree, '数字银行管理部')
  buttonByLabel(modals(panel.tree)[0].props.footer, 'team.edit').props.onClick()
  const whenToUse = inputs(panel.tree).find((n) => n.props.value === 'Use for demos')
  whenToUse.props.onChange({ target: { value: '新时机' } })
  buttonByLabel(modals(panel.tree)[0].props.footer, 'edit.save').props.onClick()
  await tick()
  const tree = panel.tree
  assert.ok(collectTexts(tree).includes('panel.writeRejected'))
  assert.equal(inputs(tree).length, 1, 'dialog stays open after a rejected write')
})

test('form.set throwing surfaces the failure reason', async (t) => {
  const fake = fakeForm({ value: BASE_VALUE, fail: new Error('engine offline') })
  // Identity translation keeps every assertion key-shaped; this one test
  // maps the writeFailed template so tfmt's {reason} interpolation shows.
  const translate = (key) => (key === 'panel.writeFailed' ? 'panel.writeFailed {reason}' : key)
  const panel = await readyPanel(t, { form: fake.form, translate })
  openTeamDetail(panel.tree, '数字银行管理部')
  buttonByLabel(modals(panel.tree)[0].props.footer, 'team.edit').props.onClick()
  const whenToUse = inputs(panel.tree).find((n) => n.props.value === 'Use for demos')
  whenToUse.props.onChange({ target: { value: '新时机' } })
  buttonByLabel(modals(panel.tree)[0].props.footer, 'edit.save').props.onClick()
  await tick()
  const texts = collectTexts(panel.tree).join('\n')
  assert.ok(texts.includes('panel.writeFailed'))
  assert.ok(texts.includes('engine offline'))
})

test('a form subscription bumps formTick and refetches the roster', async (t) => {
  const fake = fakeForm({ value: BASE_VALUE })
  const panel = await readyPanel(t, { form: fake.form })
  assert.equal(panel.calls.length, 1)
  assert.equal(fake.listeners.length, 1)
  fake.listeners[0]()
  panel.tree // re-render: the effect deps [reloadKey, formTick] changed
  await tick()
  panel.tree
  assert.equal(panel.calls.length, 2)
})

test('an expert id outside the qualified-key grammar is refused without a write', async (t) => {
  const payload = basePayload()
  payload.teams[0].experts.push({ id: 'evil id', role: 'engineer', card: '# 坏人\ninjection' })
  const fake = fakeForm({ value: BASE_VALUE })
  const panel = await readyPanel(t, { form: fake.form, payload })
  openTeamDetail(panel.tree, '数字银行管理部')
  const tree = panel.tree
  // The malformed expert renders a switch (payload is engine-shaped), but
  // the client gate refuses its key before any write leaves the panel.
  const unlocked = switches(tree).filter(
    (n) => n.props.label === 'detail.expertEnabled' && n.props.title === 'team.disableHint',
  )
  assert.equal(unlocked.length, 2, 'expected coder + malformed expert switches')
  const evil = unlocked[1]
  evil.props.onChange(false)
  await tick()
  assert.equal(fake.sets.length, 0)
  assert.ok(collectTexts(panel.tree).includes('panel.writeRejected'))
})

test('package.json wires the settings service into dsh.client.inject', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.deepEqual(manifest.dsh.client.inject, [
    '@deepseek-ai/dsh-api-remotes',
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-input-trigger',
    SETTINGS_ID,
  ])
  // Primitives stay the only factory externals.
  assert.deepEqual(manifest.dsh.client.external, [PRIMITIVES_ID])
})

test('dsh-mnemon gate fixtures ride the verified entry grammar (S15)', () => {
  // PluginInventoryEntry: { entryId, moduleName, enabled, fiberPhase } — the
  // fake inventory in this file and the panel probe must agree on it.
  const probeSource = readFileSync(MODULE_PATH, 'utf8')
  assert.ok(probeSource.includes("const MNEMON_PLUGIN_ID = 'dsh-mnemon'"), 'the gate names the verified npm id')
  assert.ok(probeSource.includes('.endsWith(`/${MNEMON_PLUGIN_ID}`)'), 'path-installed entries match too')
})

test('client module declares every ctx service it touches', () => {
  const source = readFileSync(MODULE_PATH, 'utf8')
  const touched = new Set()
  for (const match of source.matchAll(/\bctx\.([A-Za-z_$][\w$]*)/g)) {
    touched.add(match[1])
  }
  // Base-context methods are always available, injected services are not.
  touched.delete('get')
  touched.delete('effect')
  const moduleSource = source.slice(source.indexOf('return {'))
  const injectMatch = moduleSource.match(/inject:\s*\[([^\]]+)\]/)
  assert.ok(injectMatch, 'module inject list not found')
  const declared = new Set(injectMatch[1].split(',').map((entry) => entry.trim().replace(/['"]/g, '')))
  for (const service of touched) {
    assert.ok(
      declared.has(service),
      `client.js reads ctx.${service} but the module inject list does not declare it — cordis throws "cannot get property without inject"`,
    )
  }
})
