/**
 * M7-2b composer expert-chip tests (client.js).
 *
 * Drives the real browser module the same way tests/client-mention.test.js
 * does (ModuleLoader stub + fresh dynamic import + stubbed fetch + fake host
 * context), then renders the registered conversation.input.left component
 * with a minimal hook-capable React shim. The dropdown is the host
 * primitives Menu (seam S12): the test provides a Menu marker stub and
 * asserts the exact bridge the component builds — anchor chip, items data,
 * pinned footer, controlled search, side/portal wiring, onSelect/onClose
 * behavior. Keyboard walk, outside-click and Escape dismissal belong to the
 * host primitive and are intentionally not re-tested here.
 *
 * The route payload shape (experts roster) is covered against the real
 * serializer in tests/mentionmenu.test.js; pure row building
 * (composerRows / composerPickText / composerRowId) is exercised through
 * the driven open/filter/pick flows.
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
  IconAgentsOutlineMedium: function IconAgentsOutlineMediumStub() {},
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

const menuNode = (node) => node.type === MenuStub

// ---------- module loading + fake host context ----------

/** Fresh module instance; returns the left-slot registration and renderer. */
async function loadButton({ translate } = {}) {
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
    if (name === PRIMITIVES_ID) return primitivesStub
    throw new Error(`unexpected require: ${name}`)
  })
  assert.deepEqual(mod.inject, ['slots', 'locale', 'inputTriggers', 'configForms'])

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
      throw new Error(`unexpected ctx.get: ${name}`)
    },
  }
  mod.apply(ctx)

  const entry = registrations.find((candidate) => candidate.options.name === 'conversation.input.left')
  assert.ok(entry, 'conversation.input.left registration missing')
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
  return render(component, props) // items carry the loaded menu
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
  let tree = render(entry.component, props)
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
  assert.deepEqual(
    menu.props.items,
    [{ type: 'label', id: 'dsh-experts:loading', text: 'composer.loading' }],
    'closed menu carries a single loading label entry, no data rows',
  )

  // No inputActions at all: still a closed chip, no crash.
  tree = render(entry.component, {})
  assert.equal(findNodes(tree, menuNode)[0].props.open, false, 'closed without session props')
})

test('open menu data: one team section — header, whole-team row, then its experts', async (t) => {
  const { entry, render } = await loadButton({
    translate: (key) => (key === 'composer.expertCount' ? '{count} 位专家' : key),
  })
  const props = buttonProps()
  const tree = await openMenu(entry.component, render, props, t)
  const menu = findNodes(tree, menuNode)[0]

  assert.equal(menu.props.open, true)
  assert.equal(menu.props.anchor.props['aria-expanded'], true, 'chip reflects open state')
  assert.equal(menu.props.maxVisibleRows, 10, 'fixed-height scrollable list (seam S12 cap)')
  assert.deepEqual(
    menu.props.items.map((item) => item.id),
    [
      'dsh-experts:section:demo-team', 'team:demo-team',
      'expert:demo-team/lead', 'expert:demo-team/coder',
    ],
    'team header label, whole-team row, then the experts nested under that one team',
  )
  assert.equal(menu.props.items[0].type, 'label', 'section header is a readonly label row')
  assert.equal(menu.props.items[0].text, '演示团队', 'section header is the Chinese displayName')

  const [header, teamItem, leadItem, coderItem] = menu.props.items
  assert.equal(typeof teamItem.icon.type, 'function', 'team glyph is an element (TeamGlyph)')
  assert.equal(teamItem.icon.props.size, 16, 'team glyph sized for the menu row')
  const teamTexts = collectTexts(teamItem.label)
  assert.ok(teamTexts.includes('composer.wholeTeam'), 'team row states the whole-team action')
  assert.ok(teamTexts.some((part) => part.includes('2')), 'team row shows the expert count')
  assert.ok(!teamTexts.includes('演示负责人'), 'team row no longer duplicates the coordinator title')
  assert.ok(!teamTexts.some((part) => part.includes('@demo-team')), 'team row omits the raw mention code')

  const leadTexts = collectTexts(leadItem.label)
  assert.ok(leadTexts.includes('演示负责人'), 'persona title shown as the row name')
  assert.ok(!leadTexts.some((part) => part === 'lead'), 'expert id is hidden from the row')
  assert.ok(leadTexts.includes('panel.coordinator'), 'coordinator badge on the lead row')
  assert.ok(!collectTexts(coderItem.label).includes('panel.coordinator'), 'no badge on the specialist row')
  assert.ok(collectTexts(coderItem.label).includes('演示工程师'), 'persona title shown as label')
  assert.ok(
    coderItem.icon && typeof coderItem.icon.type === 'function' && coderItem.icon.props.expertId === 'coder',
    'specialist row icon is the expert glyph keyed by the internal id',
  )})

test('Menu bridge wiring: side top, portal, align start, controlled search', async (t) => {
  const { entry, render } = await loadButton()
  const props = buttonProps()
  const tree = await openMenu(entry.component, render, props, t)
  const menu = findNodes(tree, menuNode)[0]

  assert.equal(menu.props.side, 'top', 'opens above the composer')
  assert.equal(menu.props.portal, true, 'list portals into document.body')
  assert.equal(menu.props.align, 'start')
  assert.equal(typeof menu.props.onSelect, 'function')
  assert.equal(typeof menu.props.onClose, 'function')
  assert.equal(menu.props.search.label, 'composer.searchPlaceholder')
  assert.equal(menu.props.search.value, '', 'search starts empty')
  assert.equal(menu.props.footer, undefined, 'no footer without a pending insert')
})

test('selecting an expert item inserts the persona-title mention with the captured span', async (t) => {
  const { entry, render } = await loadButton()
  const { actions, insertions } = fakeInputActions()
  const props = buttonProps({ actions })
  const tree = await openMenu(entry.component, render, props, t)

  findNodes(tree, menuNode)[0].props.onSelect('expert:demo-team/coder')

  assert.equal(insertions.length, 1)
  // 2026-12-18: the pick text is the persona title — a cardTitle lexicon term
  // the M1 pre-step claims at expert level; no id is ever inserted.
  assert.equal(insertions[0].text, '@演示工程师 ')
  assert.deepEqual(insertions[0].span, { start: 3, end: 3 })

  const closed = render(entry.component, props)
  assert.equal(findNodes(closed, menuNode)[0].props.open, false, 'menu closed after pick')
})

test('selecting the team item inserts the plain team mention', async (t) => {
  const { entry, render } = await loadButton()
  const { actions, insertions } = fakeInputActions()
  const props = buttonProps({ actions })
  const tree = await openMenu(entry.component, render, props, t)

  findNodes(tree, menuNode)[0].props.onSelect('team:demo-team')
  assert.deepEqual(insertions.map((call) => call.text), ['@demo-team '])
})

test('unknown item ids are ignored without closing the menu', async (t) => {
  const { entry, render } = await loadButton()
  const { actions, insertions } = fakeInputActions()
  const props = buttonProps({ actions })
  const tree = await openMenu(entry.component, render, props, t)

  findNodes(tree, menuNode)[0].props.onSelect('some-other-source:item')
  assert.equal(insertions.length, 0)
  const stillOpen = render(entry.component, props)
  assert.equal(findNodes(stillOpen, menuNode)[0].props.open, true, 'menu stays open on a foreign id')
})

test('a span-CAS loss pins a retry footer and the retry inserts the mention', async (t) => {
  const { entry, render } = await loadButton()
  const { actions, insertions, failNext } = fakeInputActions()
  const props = buttonProps({ actions })
  let tree = await openMenu(entry.component, render, props, t)

  failNext()
  findNodes(tree, menuNode)[0].props.onSelect('team:demo-team')
  assert.equal(insertions.length, 1, 'the failed insert was attempted')

  tree = render(entry.component, props)
  const menu = findNodes(tree, menuNode)[0]
  assert.ok(Array.isArray(menu.props.footer), 'conflict footer rendered')
  assert.equal(menu.props.footer[0].type, 'label')
  assert.equal(menu.props.footer[0].text, 'composer.insertFailed')
  assert.equal(menu.props.footer[1].id, 'dsh-experts:retry-insert')
  assert.equal(menu.props.footer[1].label, 'composer.retryInsert')
  assert.ok(menu.props.open === true, 'menu stays open for the retry')

  menu.props.onSelect('dsh-experts:retry-insert')
  assert.equal(insertions.length, 2)
  assert.equal(insertions[1].text, '@demo-team ')
  const closed = render(entry.component, props)
  assert.equal(findNodes(closed, menuNode)[0].props.open, false, 'menu closed after successful retry')
})

test('the controlled search field filters rows and reports no matches', async (t) => {
  const { entry, render } = await loadButton()
  const props = buttonProps()
  let tree = await openMenu(entry.component, render, props, t)

  let menu = findNodes(tree, menuNode)[0]
  // 2026-12-18: expert ids are display-hidden, so filtering runs on persona
  // titles only — '工程师' keeps the coder row and drops the lead row.
  menu.props.search.onChange('工程师')
  tree = render(entry.component, props)
  menu = findNodes(tree, menuNode)[0]
  assert.deepEqual(
    menu.props.items.map((item) => item.id),
    ['dsh-experts:section:demo-team', 'team:demo-team', 'expert:demo-team/coder'],
    'team section stays (haystack includes the persona title), lead expert row filtered out',
  )
  assert.equal(menu.props.search.value, '工程师', 'search value mirrors the field')

  // Filtering on a hidden id finds nothing: ids are not searchable either.
  menu.props.search.onChange('coder')
  tree = render(entry.component, props)
  menu = findNodes(tree, menuNode)[0]
  assert.equal(menu.props.items.length, 1)
  assert.equal(menu.props.items[0].type, 'label')
  assert.equal(menu.props.items[0].text, 'composer.empty')

  menu.props.search.onChange('nomatch')
  tree = render(entry.component, props)
  menu = findNodes(tree, menuNode)[0]
  assert.equal(menu.props.items.length, 1)
  assert.equal(menu.props.items[0].type, 'label')
  assert.equal(menu.props.items[0].text, 'composer.empty')
})

test('onClose (host Escape / outside click) closes and clears the search', async (t) => {
  const { entry, render } = await loadButton()
  const props = buttonProps()
  let tree = await openMenu(entry.component, render, props, t)

  let menu = findNodes(tree, menuNode)[0]
  menu.props.search.onChange('coder')
  tree = render(entry.component, props)
  menu = findNodes(tree, menuNode)[0]
  menu.props.onClose()

  const closed = render(entry.component, props)
  const closedMenu = findNodes(closed, menuNode)[0]
  assert.equal(closedMenu.props.open, false, 'menu closed by onClose')
  assert.equal(closedMenu.props.search.value, '', 'search cleared on close')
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
  const menu = findNodes(tree, menuNode)[0]

  assert.equal(calls.length, 1)
  assert.equal(menu.props.items[0].type, 'label')
  assert.ok(menu.props.items[0].text.includes('HTTP 500'), 'failure reason surfaced')
  assert.equal(menu.props.items[1].id, 'dsh-experts:retry-load')
  assert.equal(menu.props.items[1].label, 'composer.retryLoad')

  menu.props.onSelect('dsh-experts:retry-load')
  render(entry.component, props)
  await tick()
  tree = render(entry.component, props)
  assert.equal(calls.length, 2)
  assert.deepEqual(
    findNodes(tree, menuNode)[0].props.items.map((item) => item.id),
    [
      'dsh-experts:section:demo-team', 'team:demo-team',
      'expert:demo-team/lead', 'expert:demo-team/coder',
    ],
    'menu rows after successful reload',
  )
})

test('a payload without experts degrades to team-only items', async (t) => {
  const { entry, render } = await loadButton()
  const props = buttonProps()
  const payload = menuPayload()
  delete payload.teams[0].experts
  stubFetch(t, () => jsonResponse(payload))

  let tree = render(entry.component, props)
  findNodes(tree, menuNode)[0].props.anchor.props.onClick()
  render(entry.component, props)
  await tick()
  tree = render(entry.component, props)

  const items = findNodes(tree, menuNode)[0].props.items
  assert.deepEqual(
    items.map((item) => item.id),
    ['dsh-experts:section:demo-team', 'team:demo-team'],
    'empty expert section drops its rows too',
  )
})

test('a coordinator-only roster collapses to the team row', async (t) => {
  const { entry, render } = await loadButton()
  const props = buttonProps()
  const payload = menuPayload()
  payload.teams[0].experts = [{ id: 'lead', coordinator: true, label: '演示负责人' }]
  stubFetch(t, () => jsonResponse(payload))

  let tree = render(entry.component, props)
  findNodes(tree, menuNode)[0].props.anchor.props.onClick()
  render(entry.component, props)
  await tick()
  tree = render(entry.component, props)

  const items = findNodes(tree, menuNode)[0].props.items
  assert.deepEqual(
    items.map((item) => item.id),
    ['dsh-experts:section:demo-team', 'team:demo-team'],
    'no lone coordinator expert row',
  )

  // Searching the coordinator title still surfaces the team (team.search
  // carries the roster titles); it never grows a duplicate expert row.
  let menu = findNodes(tree, menuNode)[0]
  menu.props.search.onChange('负责人')
  tree = render(entry.component, props)
  menu = findNodes(tree, menuNode)[0]
  assert.deepEqual(
    menu.props.items.map((item) => item.id),
    ['dsh-experts:section:demo-team', 'team:demo-team'],
  )
})

test('a search that hits only an expert row shows just the experts section', async (t) => {
  const { entry, render } = await loadButton()
  const props = buttonProps()
  const payload = menuPayload()
  // Strip the persona titles from the team haystack: only the coder row can match.
  payload.teams[0].search = 'experts-demo-team demo-team 测试用最小团队'
  stubFetch(t, () => jsonResponse(payload))

  let tree = render(entry.component, props)
  findNodes(tree, menuNode)[0].props.anchor.props.onClick()
  render(entry.component, props)
  await tick()
  tree = render(entry.component, props)

  let menu = findNodes(tree, menuNode)[0]
  menu.props.search.onChange('工程师')
  tree = render(entry.component, props)
  menu = findNodes(tree, menuNode)[0]
  assert.deepEqual(
    menu.props.items.map((item) => item.id),
    ['dsh-experts:section:demo-team', 'team:demo-team', 'expert:demo-team/coder'],
    'expert-only hits still carry the parent team section + dispatch row, lead row filtered out',
  )
})

test('package.json declares the primitives external the factory requires', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.deepEqual(pkg.dsh.client.external, [PRIMITIVES_ID])
  // The require-side guard: loadButton asserts requireNames deep-equals
  // ['react', PRIMITIVES_ID]; a drift on either side turns some test red.
})
