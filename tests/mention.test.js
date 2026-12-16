/**
 * M1 unit tests: lexicon from team data, mention matching rules, injection
 * message shape, per-turn dedupe, failure isolation. Pure functions plus a
 * stubbed injector — no harness required.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildLexicon,
  createMentionInjector,
  detectMentions,
  extractTeamDefinition,
  renderMentionInstruction,
  renderMentionedSkill,
  toLexiconAliases,
} from '../src/mention.js'

const NJCB_DEFINITION = {
  name: 'experts-njcb-digital-banking',
  metadata: {
    team: 'njcb-digital-banking',
    expertRoster: [{ id: 'director', role: 'coordinator', card: '# 专家：director（数字银行管理部负责人）\n\n## 人设\n' }],
  },
  content: '# 专家团：njcb-digital-banking\n正文',
}

function lexicon() {
  return buildLexicon([extractTeamDefinition(NJCB_DEFINITION)], { 数字银行管理部专家: 'njcb-digital-banking' })
}

describe('lexicon construction (from team DATA)', () => {
  it('covers skill name, team name, expert id, card title, and config aliases', () => {
    const texts = new Set(lexicon().map((entry) => entry.text))
    for (const expected of ['experts-njcb-digital-banking', 'njcb-digital-banking', 'director', '数字银行管理部负责人', '数字银行管理部专家']) {
      assert.ok(texts.has(expected), `missing lexicon entry ${expected}`)
    }
  })

  it('card without parenthesised title contributes only the id', () => {
    const def = { name: 'experts-x', metadata: { team: 'x', expertRoster: [{ id: 'lead', card: '# 专家：lead（协调者）\n' }] } }
    const texts = buildLexicon([extractTeamDefinition(def)]).map((e) => e.text)
    assert.ok(texts.includes('lead'))
    assert.ok(!texts.includes('lead（协调者）'))
  })

  it('mentionExtraTerms resolve to the single discovered team; skipped when ambiguous', () => {
    const one = toLexiconAliases({ extraTerms: ['首席专家'], aliasMap: {}, definitions: [extractTeamDefinition(NJCB_DEFINITION)] })
    assert.equal(one['首席专家'], 'njcb-digital-banking')
    const two = toLexiconAliases({
      extraTerms: ['首席专家'],
      aliasMap: {},
      definitions: [extractTeamDefinition(NJCB_DEFINITION), { skillName: 'experts-a', team: 'a', experts: [] }],
    })
    assert.equal(two['首席专家'], undefined)
  })
})

describe('detectMentions', () => {
  const lex = lexicon()

  it('hits roster terms inside a realistic prompt', () => {
    const hits = detectMentions('@数字银行管理部专家 帮我看这份务虚材料，@director 也看下', lex, { matchMode: 'prefix' })
    assert.deepEqual(hits.map((h) => h.skillName).filter(Boolean), [
      'experts-njcb-digital-banking',
      'experts-njcb-digital-banking',
    ])
    assert.ok(hits.some((h) => h.text === 'director' && h.expertId === 'director'))
  })

  it('longest entry wins at the same position', () => {
    const hits = detectMentions('@数字银行管理部专家团队怎么看', lex, { matchMode: 'prefix' })
    assert.equal(hits.length, 1)
    assert.equal(hits[0].text, '数字银行管理部专家')
  })

  it('misses typos and plain text', () => {
    assert.deepEqual(detectMentions('@数字银行管理不家 看看', lex, { matchMode: 'prefix' }), [])
    assert.deepEqual(detectMentions('今天材料很多，没有提及', lex, { matchMode: 'prefix' }), [])
  })

  it('email addresses do not trigger', () => {
    for (const text of ['联系 a@example.com 确认', '抄送 board@njcb.com.cn']) {
      assert.deepEqual(detectMentions(text, lex, { matchMode: 'prefix' }), [], text)
    }
  })

  it('exact mode refuses word-character continuation; prefix mode allows it', () => {
    const text = '@director-general 是谁'
    assert.deepEqual(detectMentions(text, lex, { matchMode: 'exact' }), [])
    const hits = detectMentions(text, lex, { matchMode: 'prefix' })
    assert.equal(hits.length, 1)
    assert.equal(hits[0].text, 'director')
  })

  it('requireMentionLineStart restricts to line-initial @', () => {
    const lex2 = buildLexicon([{ skillName: 'experts-a', team: 'a', experts: [{ id: 'analyst' }] }])
    assert.equal(detectMentions('请 @analyst 看下', lex2, { requireMentionLineStart: true }).length, 0)
    assert.equal(detectMentions('@analyst 看下\n这行没有@analyst', lex2, { requireMentionLineStart: true }).length, 1)
  })

  it('same-name teams produce one ambiguous hit, never a guess', () => {
    const lex2 = buildLexicon([
      { skillName: 'experts-a', team: 'a', experts: [{ id: 'director' }] },
      { skillName: 'experts-b', team: 'b', experts: [{ id: 'director' }] },
    ])
    const hits = detectMentions('@director 判断', lex2, { matchMode: 'prefix' })
    assert.equal(hits.length, 1)
    assert.equal(hits[0].ambiguous, true)
    assert.equal(hits[0].skillName, undefined)
    const instruction = renderMentionInstruction(hits)
    assert.ok(instruction.includes('/experts-a') && instruction.includes('/experts-b'))
    assert.ok(instruction.includes('歧义') || instruction.includes('无法自动选择'))
  })

  it('instruction text asserts equivalence to a user-explicit invocation', () => {
    const hits = detectMentions('@数字银行管理部专家 看材料', lex, { matchMode: 'prefix' })
    assert.match(renderMentionInstruction(hits), /等价于用户直接调用 \/experts-njcb-digital-banking/)
  })

  it('skill render wraps body in harness-shaped skill_content with escaping', () => {
    const rendered = renderMentionedSkill({ name: 'experts-x"y', content: 'BODY' })
    assert.ok(rendered.startsWith('<skill_content name="experts-x&quot;y">'))
    assert.ok(rendered.includes('BODY'))
    assert.ok(rendered.endsWith('</skill_content>'))
    const fenceCount = (rendered.match(/```/g) ?? []).length
    assert.equal(fenceCount % 2, 0)
  })
})

describe('createMentionInjector (pre-step wiring)', () => {
  const userMessage = (text, id) => ({ id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
  const nextEnter = async (payload) => ({ kind: 'enter', messages: payload.messages })

  function services(overrides = {}) {
    const resolved = {
      mentionEnabled: true,
      mentionMatchMode: 'prefix',
      mentionExtraTerms: [],
      mentionAliases: { 数字银行管理部专家: 'njcb-digital-banking' },
    }
    let calls = 0
    return {
      calls: () => calls,
      services: {
        resolved,
        discover: async () => {
          calls += 1
          return overrides.discoverFail ? Promise.reject(new Error('boom')) : [{ locator: { teamDir: 'x' } }]
        },
        load: async () => (overrides.loadFail ? Promise.reject(new Error('load-boom')) : NJCB_DEFINITION),
        now: () => (overrides.ttlClock === undefined ? 0 : overrides.ttlClock()),
        randomId: () => 'inj-1',
        logger: { warn() {} },
        ...overrides.extra,
      },
    }
  }

  it('injects one instruction message plus the skill body after next() enters', async () => {
    const { services: svcs } = services()
    const injector = createMentionInjector(svcs)
    const payload = { messages: [userMessage('@数字银行管理部专家 帮我看这份材料', 'm1')], turn: 1, agent: { id: 'a1' } }
    const decision = await injector(payload, () => nextEnter(payload))
    assert.equal(decision.kind, 'enter')
    assert.equal(decision.messages.length, 2)
    const injected = decision.messages[1]
    assert.equal(injected.role, 'user')
    assert.deepEqual(injected.source, { kind: 'agent-inject' })
    const text = injected.content.map((b) => b.text).join('')
    assert.ok(text.includes('等价于用户直接调用'))
    assert.ok(text.includes('<skill_content'))
  })

  it('no @ in text: passes through without discovery', async () => {
    const pack = services()
    const injector = createMentionInjector(pack.services)
    const payload = { messages: [userMessage('帮我总结材料', 'm1')], turn: 1, agent: { id: 'a2' } }
    const decision = await injector(payload, () => nextEnter(payload))
    assert.equal(decision.messages, payload.messages)
    assert.equal(pack.calls(), 0)
  })

  it('non-user source messages (tool continuations) are ignored', async () => {
    const { services: svcs } = services()
    const injector = createMentionInjector(svcs)
    const synthetic = { id: 'm2', role: 'user', content: [{ type: 'text', text: '@数字银行管理部专家' }], source: { kind: 'skill-invocation' } }
    const payload = { messages: [synthetic], turn: 1, agent: { id: 'a3' } }
    const decision = await injector(payload, () => nextEnter(payload))
    assert.equal(decision.messages.length, 1)
  })

  it('same turn repeats do not double-inject; a new turn re-fires', async () => {
    const { services: svcs } = services()
    const injector = createMentionInjector(svcs)
    const mk = (turn, step) => ({ messages: [userMessage(`@director 追问${step}`, 'm' + turn + step)], turn, agent: { id: 'a4' } })
    const first = mk(2, 1)
    await injector(first, () => nextEnter(first))
    const again = mk(2, 2) // same turn (step 2): already seen
    const decision = await injector(again, () => nextEnter(again))
    assert.equal(decision.messages.length, 1)
    const nextTurn = mk(3, 1)
    const d3 = await injector(nextTurn, () => nextEnter(nextTurn))
    assert.equal(d3.messages.length, 2)
  })

  it('discovery failure passes the turn through untouched (failure isolation)', async () => {
    const { services: svcs } = services({ discoverFail: true })
    const injector = createMentionInjector(svcs)
    const payload = { messages: [userMessage('@director 看材料', 'm1')], turn: 1, agent: { id: 'a5' } }
    const decision = await injector(payload, () => nextEnter(payload))
    assert.equal(decision.messages, payload.messages)
  })

  it('respects a downstream reject: injection is skipped when the turn will not enter', async () => {
    const { services: svcs } = services()
    const injector = createMentionInjector(svcs)
    const payload = { messages: [userMessage('@director 看材料', 'm1')], turn: 1, agent: { id: 'a6' } }
    const decision = await injector(payload, async () => ({ kind: 'reject' }))
    assert.deepEqual(decision, { kind: 'reject' })
  })

  it('lexicon cache TTL bounds rediscovery across turns', async () => {
    let clock = 1000
    const pack = services({ ttlClock: () => clock })
    const injector = createMentionInjector(pack.services)
    const mk = (turn, text) => ({ messages: [userMessage(text, 'm' + turn)], turn, agent: { id: 'a7' } })
    const p1 = mk(1, '@director 一')
    await injector(p1, () => nextEnter(p1))
    clock = 1500 // within 2s TTL
    const p2 = mk(2, '@数字银行管理部负责人 二')
    await injector(p2, () => nextEnter(p2))
    assert.equal(pack.calls(), 1)
    clock = 4000 // expired
    const p3 = mk(3, '@director 三')
    await injector(p3, () => nextEnter(p3))
    assert.equal(pack.calls(), 2)
  })
})
