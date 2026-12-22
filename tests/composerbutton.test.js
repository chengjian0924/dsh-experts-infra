/**
 * M7-2b composer expert-chip tests (client.js).
 *
 * Drives the real browser module the same way tests/client-mention.test.js
 * does (ModuleLoader stub + fresh dynamic import + stubbed fetch + fake host
 * context), then renders the registered conversation.input.left component with
 * a minimal hook-capable React shim. The dropdown is the host primitives Menu
 * used as a SHELL (seam S12): the test asserts the bridge the component builds
 * — anchor chip, open/close, side/portal/align/autoFocus, and that the body is
 * custom children (a 专家/专家团 tab bar above a search field above the list),
 * NOT the old items/search/onSelect/footer/maxVisibleRows menu props. Picking,
 * tab switching and filtering are exercised through the children's own onClick
 * /onChange handlers. Outside-click and Escape dismissal belong to the host
 * primitive and are intentionally not re-tested here.
 *
 * The route payload shape (experts roster) is covered against the real
 * serializer in tests/mentionmenu.test.js; pure helpers
 * (composerSections / composerTeamRows / composerPickText / composerRowId) are
 * exercised through the driven open/filter/pick flows.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const MODULE_PATH = new URL('../client.js', import.meta.url)
const PRIMITIVES_ID = '@deepseek-ai/dsh-client-ui-primitives/client'

let capturedEntry = null
globalThis.window = {
  __ModuleLoader__: {
    load(entry) {
      capturedEntry = entry
    },
  },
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

/** Marker: the tree node for h(Menu, props) carries the whole bridge. */
function MenuStub() {}

const primitivesStub = {
  Menu: MenuStub,
  // The real primitives/client module also exports Modal/Button/Switch/Input;
  // the factory's HOST_UI gate (2026-12-21, host 0.2.2 compat plan A+) checks
  // Menu+Modal, so the stub must mirror the real export shape.
  Modal: function ModalStub() {},
  IconAgentsOutlineMedium: function IconAgentsOutlineMediumStub() {},
  IconChevronDownOutlineRegular: function IconChevronDownOutlineRegularStub() {},
}

// ---------- tree walking helpers ----------

// The Menu renders its body as `props.children` and its trigger as
// `props.anchor`, so traversal must descend into those props-valued subtrees,
// not only the variadic `children` the createElement shim collected.
function childNodes(node) {
  const out = []
  for (const child of node.children) out.push(child)
  for (const key of ['children', 'anchor', 'footerBar']) {
    const value = node.props ? node.props[key] : undefined
    if (value === null || value === undefined) continue
    if (Array.isArray(value)) out.push(...value.filter((v) => v !== null && v !== undefined))
    else if (typeof value === 'object') out.push(value)
  }
  return out
}

function findNodes(node, pred, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) {
    for (const child of node) findNodes(child, pred, out)
    return out
  }
  if (typeof node !== 'object') return out
  if (pred(node)) out.push(node)
  for (const child of childNodes(node)) findNodes(child, pred, out)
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
    for (const child of childNodes(node)) collectTexts(child, out)
  }
  return out
}

const menuNode = (node) => node.type === MenuStub
const isTab = (node) => node.props && node.props.role === 'tab'
const isRow = (node) => node.props && node.props.role === 'menuitem'
const isInput = (node) => node.type === 'input'

/** The custom popover body subtree carried by the Menu shell. */
function bodyOf(tree) {
  const menu = findNodes(tree, menuNode)[0]
  assert.ok(menu, 'Menu rendered')
  return menu.props.children
}

function tabLabels(body) {
  return findNodes(body, isTab).map((tab) => collectTexts(tab)[0])
}

function rowTexts(row) {
  return collectTexts(row)
}

// ---------- module loading + fake host context ----------

/** Fresh module instance; returns the left-slot registration and renderer.
 *  hostPrimitives:false simulates a 0.2.2-rc.5 host whose module loader has no
 *  registered factory for the primitives client bundle — the require throws
 *  exactly like the host's ModuleLoader does (2026-12-21 compat plan A+). */
async function loadButton({ translate, hostPrimitives = true } = {}) {
  const { ReactShim, render } = createReact()
  capturedEntry = null
  const requireNames = []
  // See client-mention.test.js: importing via the file URL directly avoids
  // the Windows doubled-drive prefix that pathToFileURL(pathname) produced.
  const url = `${MODULE_PATH.href}?v=${Math.random().toString(36).slice(2)}`
  await import(url)
  assert.ok(capturedEntry, 'ModuleLoader.load was not called')
  assert.equal(capturedEntry.id, 'dsh-experts')

  const mod = capturedEntry.factory((name) => {
    requireNames.push(name)
    if (name === 'react') return ReactShim
    if (name === PRIMITIVES_ID) {
      if (!hostPrimitives) throw new Error(`no registered package factory: ${name}`)
      return primitivesStub
    }
    throw new Error(`unexpected require: ${name}`)
  })
  assert.deepEqual(mod.inject, ['slots', 'locale', 'inputTriggers', 'configForms', 'remote', 'remote.pluginInventory'])

  const registrations = []
  const injectOffs = []
  const ctx = {
    locale: {
      register: () => () => {},
      bind: () => (translate ?? ((key) => key)),
    },
    slots: {
      inject(slot, thunk) {
        const off = thunk()
        injectOffs.push({ slot, off })
        return () => {
          if (typeof off === 'function') off()
        }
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
      if (name === 'pluginNavigation') return undefined
      throw new Error(`unexpected ctx.get: ${name}`)
    },
  }
  mod.apply(ctx)

  const entry = registrations.find((candidate) => candidate.options.name === 'conversation.input.left')
  if (hostPrimitives) assert.ok(entry, 'conversation.input.left registration missing')
  return { entry, render, registrations, injectOffs, requireNames }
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
        search: 'experts-demo-team demo-team 测试用最小团队 演示团队 务虚 演示负责人 演示工程师',
        experts: [
          { id: 'lead', coordinator: true, label: '演示负责人' },
          { id: 'coder', label: '演示工程师' },
        ],
      },
    ],
    lexicon: ['demo-team', 'lead', 'coder'],
  }
}

function fakeInputActions() {
  const insertions = []
  const forcedOutcomes = []
  const actions = {
    captureInsertion: () => ({ start: 3, end: 3 }),
    insertText(text, span) {
      insertions.push({ text, span })
      return forcedOutcomes.length > 0 ? forcedOutcomes.shift() : true
    },
  }
  return {
    actions,
    insertions,
    failNext() {
      forcedOutcomes.push(false)
    },
  }
}

/** Standard props the host injects for conversation.input.left. */
function buttonProps({ actions } = {}) {
  return { sessionId: 'session-1', inputActions: actions }
}

/** Open the menu: click the anchor chip, flush the load effect, rerender. */
async function openMenu(component, render, props, t, handler = () => jsonResponse(menuPayload())) {
  stubFetch(t, handler)
  let tree = render(component, props)
  const menu = findNodes(tree, menuNode)[0]
  assert.ok(menu, 'Menu rendered')
  assert.equal(menu.props.open, false, 'menu starts closed')
  menu.props.anchor.props.onClick()
  tree = render(component, props) // load effect starts
  await tick() // fetch settles
  return render(component, props) // body carries the loaded menu
}

/** Switch to the 专家团 tab and rerender. */
function switchToTeams(body, render, props) {
  const teamsTab = findNodes(body, isTab).find((tab) => collectTexts(tab)[0] === 'panel.tabTeams')
  assert.ok(teamsTab, '专家团 tab present')
  teamsTab.props.onClick()
  return render(props && render._component ? render._component : render, props)
}

test('client registers the expert chip into conversation.input.left', async (t) => {
  const { entry, render, registrations, injectOffs, requireNames } = await loadButton()
  assert.deepEqual(
    registrations.map((candidate) => candidate.options.name).sort(),
    ['conversation.input.left', 'main', 'sidebar.panellist'],
  )

  assert.equal(entry.options.id, 'dsh-experts')
  assert.equal(entry.options.order, 40)
  assert.equal(typeof entry.options.label, 'function')
  assert.equal(entry.options.label(), 'composer.label')
  assert.equal(typeof entry.component, 'function')

  // The factory pulls React plus exactly the declared primitives external.
  assert.deepEqual(requireNames, ['react', PRIMITIVES_ID])

  const leftOff = injectOffs.find((candidate) => candidate.slot === 'conversation.input.left')
  assert.equal(typeof leftOff.off, 'function')
  leftOff.off()
  assert.equal(registrations.length, 2, 'left registration removed by its disposer')

  // Sanity: the chip still renders after sibling registrations dropped.
  const tree = render(entry.component, buttonProps())
  assert.ok(findNodes(tree, menuNode)[0], 'Menu still rendered')
})

test('closed chip renders the host-style anchor and tolerates missing session props', async (t) => {
  const { entry, render } = await loadButton()
  const props = buttonProps()
  const tree = render(entry.component, props)
  const menu = findNodes(tree, menuNode)[0]
  assert.ok(menu, 'Menu rendered')

  const anchor = menu.props.anchor
  assert.equal(anchor.type, 'button')
  assert.equal(anchor.props.className, 'dsh-experts-chip')
  assert.equal(anchor.props['aria-haspopup'], 'menu')
  assert.equal(anchor.props['aria-expanded'], false)
  assert.ok(collectTexts(anchor).includes('composer.label'), 'chip label visible')
  assert.equal(anchor.children[0].type, primitivesStub.IconAgentsOutlineMedium, 'agents glyph leads the chip')
  assert.equal(
    anchor.children[anchor.children.length - 1].type,
    primitivesStub.IconChevronDownOutlineRegular,
    'chevron closes the chip',
  )

  // The shell carries the custom body, not the old menu-row props.
  assert.ok(menu.props.children, 'body rendered as Menu children')
  assert.equal(menu.props.items, undefined, 'no host items array anymore')
  assert.equal(menu.props.onSelect, undefined, 'no onSelect bridge anymore')
  assert.equal(menu.props.search, undefined, 'search is a custom child, not the host prop')

  // No inputActions at all: still a closed chip, no crash.
  const bare = render(entry.component, {})
  assert.equal(findNodes(bare, menuNode)[0].props.open, false, 'closed without session props')
})

test('Menu shell wiring: side top, portal, align start, autoFocus off, onClose', async (t) => {
  const { entry, render } = await loadButton()
  const props = buttonProps()
  const tree = await openMenu(entry.component, render, props, t)
  const menu = findNodes(tree, menuNode)[0]

  assert.equal(menu.props.open, true)
  assert.equal(menu.props.anchor.props['aria-expanded'], true, 'chip reflects open state')
  assert.equal(menu.props.side, 'top', 'opens above the composer')
  assert.equal(menu.props.portal, true, 'body portals into document.body')
  assert.equal(menu.props.align, 'start')
  assert.equal(menu.props.autoFocus, false, 'host does not grab the first row; we focus the search field')
  assert.equal(menu.props.maxVisibleRows, undefined, 'list scrolls via the custom body, not the host cap')
  assert.equal(typeof menu.props.onClose, 'function', 'host Escape / outside click routes here')
})

test('experts tab lists only experts, grouped under the team header — no whole-team row', async (t) => {
  const { entry, render } = await loadButton({
    translate: (key) => (key === 'composer.expertCount' ? '{count} 位专家' : key),
  })
  const props = buttonProps()
  const tree = await openMenu(entry.component, render, props, t)
  const body = bodyOf(tree)

  // Two tabs, experts first.
  assert.deepEqual(tabLabels(body), ['panel.tabExperts', 'panel.tabTeams'], '专家 / 专家团 segmented tabs')

  const rows = findNodes(body, isRow)
  assert.deepEqual(
    rows.map((row) => rowTexts(row)[0]),
    ['演示负责人', '演示工程师'],
    'experts tab shows both experts (coordinator included), no team-dispatch row',
  )
  // Team header is rendered above the expert rows.
  const texts = collectTexts(body)
  assert.ok(texts.includes('演示团队'), 'team displayName heads the section')
  assert.ok(texts.includes('panel.coordinator'), 'coordinator badge on the lead row')
  assert.ok(!texts.some((part) => part === 'lead' || part === 'coder'), 'expert ids stay hidden')
  // The expert row glyph is keyed by internal id.
  const coderRow = rows[1]
  const glyph = findNodes(coderRow, (n) => n.props && n.props.expertId)[0]
  assert.equal(glyph && glyph.props.expertId, 'coder', 'expert glyph keyed by internal id')
})

test('teams tab lists only whole-team dispatch rows', async (t) => {
  const { entry, render } = await loadButton({
    translate: (key) => (key === 'composer.expertCount' ? '{count} 位专家' : key),
  })
  const props = buttonProps()
  const tree = await openMenu(entry.component, render, props, t)
  let body = bodyOf(tree)

  const teamsTab = findNodes(body, isTab).find((tab) => collectTexts(tab)[0] === 'panel.tabTeams')
  teamsTab.props.onClick()
  body = bodyOf(render(entry.component, props))

  const rows = findNodes(body, isRow)
  assert.equal(rows.length, 1, 'one whole-team row')
  // 2026-12-18 user request: the dropdown team row carries the same gradient
  // TeamBadgeMark as the sidebar team cards (the old TeamGlyph svg is retired).
  const badge = findNodes(rows[0], (n) => typeof n.type === 'function' && n.type.name === 'TeamBadgeMark')
  assert.equal(badge.length, 1, 'team row leads with the shared gradient badge')
  assert.equal(badge[0].props.size, 20, 'badge scaled to row height')
  const texts = rowTexts(rows[0])
  assert.ok(texts.includes('演示团队'), 'team row names the team by displayName')
  assert.ok(texts.some((part) => part.includes('2')), 'team row shows the expert count')
  assert.ok(!texts.includes('演示负责人') && !texts.includes('演示工程师'), 'no expert rows leak into the teams tab')
})

test('picking an expert row inserts the persona-title mention with the captured span', async (t) => {
  const { entry, render } = await loadButton()
  const { actions, insertions } = fakeInputActions()
  const props = buttonProps({ actions })
  const tree = await openMenu(entry.component, render, props, t)

  const coderRow = findNodes(bodyOf(tree), isRow).find((row) => rowTexts(row).includes('演示工程师'))
  coderRow.props.onClick()

  assert.equal(insertions.length, 1)
  // The pick text is the persona title — a cardTitle lexicon term the M1
  // pre-step claims at expert level; no id is ever inserted.
  assert.equal(insertions[0].text, '@演示工程师 ')
  assert.deepEqual(insertions[0].span, { start: 3, end: 3 })

  const closed = render(entry.component, props)
  assert.equal(findNodes(closed, menuNode)[0].props.open, false, 'menu closed after pick')
})

test('picking a team row inserts the Chinese team mention', async (t) => {
  const { entry, render } = await loadButton()
  const { actions, insertions } = fakeInputActions()
  const props = buttonProps({ actions })
  let tree = await openMenu(entry.component, render, props, t)

  const teamsTab = findNodes(bodyOf(tree), isTab).find((tab) => collectTexts(tab)[0] === 'panel.tabTeams')
  teamsTab.props.onClick()
  tree = render(entry.component, props)
  findNodes(bodyOf(tree), isRow)[0].props.onClick()

  // displayName first (M1 lexicon term since 2026-12-18); the kebab id stays
  // only as fallback for teams without a display name (see client-mention).
  assert.deepEqual(insertions.map((call) => call.text), ['@演示团队 '])
})

test('the search field filters experts by persona title, hides ids from search', async (t) => {
  const { entry, render } = await loadButton()
  const props = buttonProps()
  let tree = await openMenu(entry.component, render, props, t)

  let input = findNodes(bodyOf(tree), isInput)[0]
  // Expert ids are display-hidden, so filtering runs on persona titles only.
  input.props.onChange({ target: { value: '工程师' } })
  tree = render(entry.component, props)

  let rows = findNodes(bodyOf(tree), isRow)
  assert.deepEqual(rows.map((row) => rowTexts(row)[0]), ['演示工程师'], 'only the matching expert row survives')
  input = findNodes(bodyOf(tree), isInput)[0]
  assert.equal(input.props.value, '工程师', 'search value mirrors the field')

  // A hidden expert id is not searchable — it matches nothing.
  findNodes(bodyOf(tree), isInput)[0].props.onChange({ target: { value: 'coder' } })
  tree = render(entry.component, props)
  assert.deepEqual(
    collectTexts(bodyOf(tree)).filter((s) => s === 'composer.emptyExperts'),
    ['composer.emptyExperts'],
    'experts tab shows the empty-state when nothing matches',
  )
  assert.equal(findNodes(bodyOf(tree), isRow).length, 0, 'no rows under the empty state')
})

test('a span-CAS loss keeps the menu open and pins a retry that re-inserts', async (t) => {
  const { entry, render } = await loadButton()
  const { actions, insertions, failNext } = fakeInputActions()
  const props = buttonProps({ actions })
  let tree = await openMenu(entry.component, render, props, t)

  failNext()
  findNodes(bodyOf(tree), isRow)[0].props.onClick() // lead row -> @演示负责人
  assert.equal(insertions.length, 1, 'the failed insert was attempted')

  tree = render(entry.component, props)
  const body = bodyOf(tree)
  assert.equal(findNodes(tree, menuNode)[0].props.open, true, 'menu stays open for the retry')
  const retry = findNodes(body, (n) => n.type === 'button' && collectTexts(n)[0] === 'composer.retryInsert')[0]
  assert.ok(retry, 'retry-insert button present')
  assert.ok(collectTexts(body).includes('composer.insertFailed'), 'conflict message shown')

  retry.props.onClick()
  assert.equal(insertions.length, 2)
  assert.equal(insertions[1].text, '@演示负责人 ')
  assert.equal(findNodes(render(entry.component, props), menuNode)[0].props.open, false, 'closed after retry')
})

test('onClose (host Escape / outside click) clears the search and resets the tab', async (t) => {
  const { entry, render } = await loadButton()
  const props = buttonProps()
  let tree = await openMenu(entry.component, render, props, t)

  let body = bodyOf(tree)
  findNodes(body, isInput)[0].props.onChange({ target: { value: '工程师' } })
  const teamsTab = findNodes(body, isTab).find((tab) => collectTexts(tab)[0] === 'panel.tabTeams')
  teamsTab.props.onClick()
  tree = render(entry.component, props)

  findNodes(tree, menuNode)[0].props.onClose()
  const closed = render(entry.component, props)
  const closedMenu = findNodes(closed, menuNode)[0]
  assert.equal(closedMenu.props.open, false, 'menu closed by onClose')
  const closedBody = closedMenu.props.children
  assert.equal(findNodes(closedBody, isInput)[0].props.value, '', 'search cleared on close')
  // Experts tab is active again: first tab is aria-selected.
  const tabs = findNodes(closedBody, isTab)
  assert.equal(tabs[0].props['aria-selected'], true, 'experts tab reselected after close')
  assert.equal(tabs[1].props['aria-selected'], false, 'teams tab deselected after close')
})

test('a failed load shows the error detail and the retry reloads the menu', async (t) => {
  const translate = (key) => (key === 'composer.errorDetail' ? '菜单加载失败：{reason}' : key)
  const { entry, render } = await loadButton({ translate })
  const props = buttonProps()
  const calls = stubFetch(t, (n) => (n === 1 ? errorResponse() : jsonResponse(menuPayload())))

  let tree = render(entry.component, props)
  findNodes(tree, menuNode)[0].props.anchor.props.onClick()
  render(entry.component, props)
  await tick()
  tree = render(entry.component, props)

  assert.equal(calls.length, 1)
  let body = bodyOf(tree)
  const texts = collectTexts(body)
  assert.ok(texts.some((part) => String(part).includes('HTTP 500')), 'failure reason surfaced')
  const reload = findNodes(body, (n) => n.type === 'button' && collectTexts(n)[0] === 'composer.retryLoad')[0]
  assert.ok(reload, 'retry-load button present')

  reload.props.onClick()
  render(entry.component, props)
  await tick()
  tree = render(entry.component, props)
  assert.equal(calls.length, 2)
  body = bodyOf(tree)
  assert.deepEqual(
    findNodes(body, isRow).map((row) => rowTexts(row)[0]),
    ['演示负责人', '演示工程师'],
    'expert rows after a successful reload',
  )
})

test('a roster with no experts empties the experts tab but keeps the team in the teams tab', async (t) => {
  const { entry, render } = await loadButton()
  const props = buttonProps()
  const payload = menuPayload()
  delete payload.teams[0].experts
  const tree = await openMenu(entry.component, render, props, t, () => jsonResponse(payload))
  const body = bodyOf(tree)

  assert.deepEqual(collectTexts(body).filter((s) => s === 'composer.emptyExperts'), ['composer.emptyExperts'],
    'experts tab empty when the team has no roster')
  assert.equal(findNodes(body, isRow).length, 0, 'no expert rows')

  const teamsTab = findNodes(body, isTab).find((tab) => collectTexts(tab)[0] === 'panel.tabTeams')
  teamsTab.props.onClick()
  const teamsBody = bodyOf(render(entry.component, props))
  assert.equal(findNodes(teamsBody, isRow).length, 1, 'the team is still dispatchable in the teams tab')
})

test('the static composer body drops the old host-Menu row props', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  // The composer no longer delegates its rows/search to the host Menu: the
  // body is custom children, so these props must not reappear anywhere.
  assert.ok(!/maxVisibleRows:/.test(source), 'composer no longer caps rows via the host Menu')
  assert.ok(!/composerItem\b/.test(source), 'the old Menu-item builder is gone')
  assert.ok(!/composerRows\b/.test(source), 'the old flat row list builder is gone')
})

// ---------- host 0.2.2-rc.5 degrade (2026-12-21 compat plan A+) ----------

test('without the primitives client module the chip is skipped and main renders the notice', async () => {
  const { entry, render, registrations } = await loadButton({ hostPrimitives: false })
  assert.equal(entry, undefined, 'no Menu-dependent chip on a host without primitives/client')
  const main = registrations.find((candidate) => candidate.options.name === 'main')
  assert.ok(main, 'the main panel slot is still registered')
  const tree = render(main.component, {})
  const texts = collectTexts(tree)
  assert.ok(texts.includes('panel.degradedTitle'), 'degraded notice title rendered through the dictionary')
  assert.ok(texts.includes('panel.degradedHint'), '@-menu guidance shown so the panel degrade is not a dead end')
  // The shim keeps component children as {type: fn} nodes, so assert the badge
  // binding itself: no stub icon may appear, and the bound glyph must be the
  // inline function — calling it must yield a pure-React (svg) tree.
  const glyphs = findNodes(tree, (node) => typeof node.type === 'function')
  assert.ok(glyphs.length > 0, 'a team glyph component is present')
  for (const node of glyphs) {
    assert.notEqual(node.type, primitivesStub.IconAgentsOutlineMedium, 'host-only 0.3.0 icon never bound when degraded')
    assert.equal(node.type.name, 'TeamGlyphInline', 'glyph resolves to the inline fallback')
    assert.equal(node.type({ size: 34 }).type, 'svg', 'inline glyph renders without any host module')
  }
  assert.equal(findNodes(tree, menuNode).length, 0, 'the host Menu primitive is never touched when degraded')
  assert.ok(registrations.some((candidate) => candidate.options.name === 'sidebar.panellist'),
    'sidebar entry (pure inline svg) survives the degrade')
})

test('client.js guards the primitives require and never renders a bare icon binding', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.ok(/try \{\s*PRIMITIVES_CLIENT = require\('@deepseek-ai\/dsh-client-ui-primitives\/client'\)/.test(source),
    'the primitives/client require sits inside try/catch')
  assert.ok(!/require\('@deepseek-ai\/dsh-client-ui-primitives\/client'\)\s*\n\s*const \{/.test(source),
    'no unguarded destructuring of the primitives module returns')
  assert.ok(!/h\(IconAgentsOutlineMedium/.test(source),
    'team glyphs go through the version-laddered TeamIcon, never the raw 0.3.0-only binding')
})
