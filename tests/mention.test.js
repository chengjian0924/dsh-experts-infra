/**
 * M1 unit tests: lexicon from team data, mention matching rules, injection
 * message shape, per-turn dedupe, failure isolation. Pure functions plus a
 * stubbed injector — no harness required.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  arbitrate,
  buildLexicon,
  createMentionInjector,
  detectMentions,
  extractTeamDefinition,
  matchQualified,
  renderMentionInstruction,
  renderMentionedSkill,
  renderNearMissInstruction,
  toLexiconAliases,
} from '../src/mention.js'

const userMessage = (text, id) => ({ id: id ?? 'm1', role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
const nextEnter = async (payload) => ({ kind: 'enter', messages: payload.messages })

const NJCB_DEFINITION = {
  name: 'experts-njcb-digital-banking',
  metadata: {
    team: 'njcb-digital-banking',
    expertRoster: [{ id: 'director', role: 'coordinator', card: '# 专家：director（数字银行管理部总经理）\n\n## 人设\n' }],
  },
  content: '# 专家团：njcb-digital-banking\n正文',
}

function lexicon() {
  return buildLexicon([extractTeamDefinition(NJCB_DEFINITION)], { 数字银行管理部专家: 'njcb-digital-banking' })
}

describe('lexicon construction (from team DATA)', () => {
  it('covers skill name, team name, card title, and config aliases; ids are never terms', () => {
    const texts = new Set(lexicon().map((entry) => entry.text))
    for (const expected of ['experts-njcb-digital-banking', 'njcb-digital-banking', '数字银行管理部总经理', '数字银行管理部专家']) {
      assert.ok(texts.has(expected), `missing lexicon entry ${expected}`)
    }
    // 2026-12-18 decision: expert ids are display-hidden, so they must not
    // become mentionable (or suggestion-visible) lexicon terms.
    assert.ok(!texts.has('director'), 'expert id must not be a lexicon term')
  })

  it('card without parenthesised title contributes no expert term', () => {
    const def = { name: 'experts-x', metadata: { team: 'x', expertRoster: [{ id: 'lead', card: '# 专家：lead\n' }] } }
    const texts = buildLexicon([extractTeamDefinition(def)]).map((e) => e.text)
    assert.ok(!texts.includes('lead'), 'untitled card: id stays out of the lexicon')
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

  it('team displayName is a lexicon term that claims the whole team (2026-12-18)', () => {
    const def = {
      name: 'experts-demo-team',
      metadata: {
        team: 'demo-team',
        displayName: '演示团队',
        expertRoster: [{ id: 'lead', card: '# 专家：lead（演示负责人）\n' }],
      },
    }
    const reduced = extractTeamDefinition(def)
    assert.equal(reduced.displayName, '演示团队')
    const hits = detectMentions('@演示团队 帮我评审这份材料', buildLexicon([reduced]), { matchMode: 'prefix' })
    assert.equal(hits.length, 1)
    assert.equal(hits[0].text, '演示团队')
    assert.equal(hits[0].skillName, 'experts-demo-team')
    assert.equal(hits[0].team, 'demo-team')
  })

  it('displayName equal to the team id contributes one entry, not a collision', () => {
    const def = { name: 'experts-a', metadata: { team: 'a', displayName: 'a', expertRoster: [] } }
    const lex = buildLexicon([extractTeamDefinition(def)])
    assert.equal(lex.filter((entry) => entry.text === 'a').length, 1)
  })
})

describe('detectMentions', () => {
  const lex = lexicon()

  it('hits roster terms inside a realistic prompt', () => {
    const hits = detectMentions('@数字银行管理部专家 帮我看这份务虚材料，@数字银行管理部总经理 也看下', lex, { matchMode: 'prefix' })
    assert.deepEqual(hits.map((h) => h.skillName).filter(Boolean), [
      'experts-njcb-digital-banking',
      'experts-njcb-digital-banking',
    ])
    assert.ok(hits.some((h) => h.text === '数字银行管理部总经理' && h.expertId === 'director'))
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
    const text = '@数字银行管理部总经理助手 是谁'
    assert.deepEqual(detectMentions(text, lex, { matchMode: 'exact' }), [])
    const hits = detectMentions(text, lex, { matchMode: 'prefix' })
    assert.equal(hits.length, 1)
    assert.equal(hits[0].text, '数字银行管理部总经理')
  })

  it('exact 边界拒绝的候选进 rejectedOut，供注入侧确认（不静默吞掉）', () => {
    const rejected = []
    const hits = detectMentions('@数字银行管理部总经理助手 是谁', lex, { matchMode: 'exact', rejectedOut: rejected })
    assert.deepEqual(hits, [])
    assert.equal(rejected.length, 1)
    assert.equal(rejected[0].text, '数字银行管理部总经理')
    assert.equal(rejected[0].tail, '助手 是谁')
    assert.ok(Array.isArray(rejected[0].matches))
    // prefix 模式本来就会命中，不该再产生 near-miss
    const none = []
    detectMentions('@数字银行管理部总经理助手 是谁', lex, { matchMode: 'prefix', rejectedOut: none })
    assert.deepEqual(none, [])
    // 空格分隔是真命中，也不进 rejectedOut
    const spaced = []
    assert.equal(detectMentions('@数字银行管理部总经理 是谁', lex, { matchMode: 'exact', rejectedOut: spaced }).length, 1)
    assert.deepEqual(spaced, [])
  })

  it('detectMentions 的默认 matchMode 与出厂配置同为 exact（两处不得再分叉）', () => {
    assert.deepEqual(detectMentions('@数字银行管理部总经理助手 是谁', lex), [])
    assert.equal(detectMentions('@数字银行管理部总经理 是谁', lex).length, 1)
  })

  it('renderNearMissInstruction 只要求确认，不装载也不猜', () => {
    const rejected = []
    detectMentions('@数字银行管理部总经理助手 是谁', lex, { matchMode: 'exact', rejectedOut: rejected })
    const text = renderNearMissInstruction(rejected)
    assert.match(text, /最接近的是 @数字银行管理部总经理/)
    assert.match(text, /确认/)
    assert.match(text, /不要装载任何专家团或专家正文/)
    assert.ok(!text.includes('请立即加载'))
    assert.equal(renderNearMissInstruction([]), null)
    assert.equal(renderNearMissInstruction(undefined), null)
  })

  it('requireMentionLineStart restricts to line-initial @', () => {
    const lex2 = buildLexicon([{ skillName: 'experts-a', team: 'a', experts: [{ id: 'analyst', cardTitle: '分析师' }] }])
    assert.equal(detectMentions('请 @分析师 看下', lex2, { requireMentionLineStart: true }).length, 0)
    assert.equal(detectMentions('@分析师 看下\n这行没有@分析师', lex2, { requireMentionLineStart: true }).length, 1)
  })

  it('same-name teams produce one ambiguous hit, never a guess', () => {
    const lex2 = buildLexicon([
      { skillName: 'experts-a', team: 'a', experts: [{ id: 'director', cardTitle: '首席负责人' }] },
      { skillName: 'experts-b', team: 'b', experts: [{ id: 'director', cardTitle: '首席负责人' }] },
    ])
    const hits = detectMentions('@首席负责人 判断', lex2, { matchMode: 'prefix' })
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

  it('注入侧：exact 连写不装载团队正文，只提示确认（agent-inject 仍一条）', async () => {
    const pack = services({
      extra: {
        resolved: {
          mentionEnabled: true,
          mentionMatchMode: 'exact',
          mentionExtraTerms: [],
          mentionAliases: { 数字银行管理部专家: 'njcb-digital-banking' },
        },
      },
    })
    const injector = createMentionInjector(pack.services)
    const payload = { messages: [userMessage('@数字银行管理部专家团帮我看这份材料', 'm1')], turn: 1, agent: { id: 'a1' } }
    const decision = await injector(payload, () => nextEnter(payload))
    assert.equal(decision.kind, 'enter')
    assert.equal(decision.messages.length, 2)
    const injected = decision.messages[1]
    assert.equal(injected.content.length, 1) // 只有一条确认提示，没有任何技能正文
    const text = injected.content[0].text
    assert.match(text, /最接近的是 @数字银行管理部专家/)
    assert.ok(!text.includes('等价于用户直接调用'))
    const again = await injector(payload, () => nextEnter(payload))
    assert.equal(again.messages.length, 1) // 同一轮不重复提示
  })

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
    const mk = (turn, step) => ({ messages: [userMessage(`@数字银行管理部总经理 追问${step}`, 'm' + turn + step)], turn, agent: { id: 'a4' } })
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
    const payload = { messages: [userMessage('@数字银行管理部总经理 看材料', 'm1')], turn: 1, agent: { id: 'a5' } }
    const decision = await injector(payload, () => nextEnter(payload))
    assert.equal(decision.messages, payload.messages)
  })

  it('respects a downstream reject: injection is skipped when the turn will not enter', async () => {
    const { services: svcs } = services()
    const injector = createMentionInjector(svcs)
    const payload = { messages: [userMessage('@数字银行管理部总经理 看材料', 'm1')], turn: 1, agent: { id: 'a6' } }
    const decision = await injector(payload, async () => ({ kind: 'reject' }))
    assert.deepEqual(decision, { kind: 'reject' })
  })

  it('lexicon cache TTL bounds rediscovery across turns', async () => {
    let clock = 1000
    const pack = services({ ttlClock: () => clock })
    const injector = createMentionInjector(pack.services)
    const mk = (turn, text) => ({ messages: [userMessage(text, 'm' + turn)], turn, agent: { id: 'a7' } })
    const p1 = mk(1, '@数字银行管理部总经理 一')
    await injector(p1, () => nextEnter(p1))
    clock = 1500 // within 2s TTL
    const p2 = mk(2, '@数字银行管理部总经理 二')
    await injector(p2, () => nextEnter(p2))
    assert.equal(pack.calls(), 1)
    clock = 4000 // expired
    const p3 = mk(3, '@数字银行管理部总经理 三')
    await injector(p3, () => nextEnter(p3))
    assert.equal(pack.calls(), 2)
  })
})

// M5-3 harness: N teams with rank, plus config overrides for arbitration.
function stubbedInjector(definitions, config) {
  const resolved = {
    mentionEnabled: true,
    mentionArbitration: 'ask',
    mentionMatchMode: 'exact',
    mentionExtraTerms: [],
    mentionAliases: {},
    ...config,
  }
  return {
    services: {
      resolved,
      discover: async () => definitions.map((d, i) => ({ locator: { teamDir: 't' + i, rank: d.rank } })),
      load: async (candidate) => definitions.find((d) => 't' + definitions.indexOf(d) === candidate.locator.teamDir),
      now: () => 0,
      randomId: () => 'inj-m5',
      logger: { warn() {} },
    },
  }
}

/* ------------------------------------------------------------------ *
 * M5-3: cross-team ambiguity arbitration + qualified @team/expert.
 * ------------------------------------------------------------------ */

const ALPHA = { skillName: 'experts-alpha', team: 'alpha', rank: 100, expertIds: ['director'], experts: [{ id: 'director', cardTitle: '首席' }] }
const BRAVO = { skillName: 'experts-bravo', team: 'bravo', rank: 400, expertIds: ['director', 'risk'], experts: [{ id: 'director', cardTitle: '首席' }, { id: 'risk' }] }

describe('M5-3 arbitrate (deterministic cross-team resolution)', () => {
  it('ask (default) keeps a multi-team word ambiguous', () => {
    const both = [
      { skillName: 'experts-bravo', team: 'bravo', rank: 400 },
      { skillName: 'experts-alpha', team: 'alpha', rank: 100 },
    ]
    assert.deepEqual(arbitrate(both, 'ask'), both, 'order and length preserved: the engine must not guess')
    assert.deepEqual(arbitrate(both), both, 'omitting the strategy keeps the safe default')
  })

  it('nearest collapses to the lowest rank, ties broken by skill name', () => {
    const both = [
      { skillName: 'experts-bravo', team: 'bravo', rank: 400 },
      { skillName: 'experts-alpha', team: 'alpha', rank: 100 },
    ]
    assert.deepEqual(arbitrate(both, 'nearest'), [both[1]])
    // reversal of discovery order must not change the outcome
    assert.deepEqual(arbitrate([...both].reverse(), 'nearest'), [both[1]])
    const tie = [
      { skillName: 'experts-zulu', team: 'zulu', rank: 300 },
      { skillName: 'experts-alpha', team: 'alpha', rank: 300 },
    ]
    assert.equal(arbitrate(tie, 'nearest')[0].skillName, 'experts-alpha')
  })

  it('a missing rank sorts last (unknown provenance never wins)', () => {
    const ranked = { skillName: 'experts-bundled', team: 'bundled', rank: 600 }
    assert.deepEqual(arbitrate([ranked, { skillName: 'experts-mystery', team: 'mystery' }], 'nearest'), [ranked])
  })

  it('buildLexicon applies the strategy to the entry buckets', () => {
    const shared = (rank, skill) => ({ skillName: skill, team: skill.replace('experts-', ''), rank, expertIds: ['director'], experts: [{ id: 'director', cardTitle: '首席' }] })
    const defs = [shared(400, 'experts-bravo'), shared(100, 'experts-alpha')]
    const ask = buildLexicon(defs, {}, 'ask').find((e) => e.text === '首席')
    assert.equal(ask.matches.length, 2)
    const nearest = buildLexicon(defs, {}, 'nearest').find((e) => e.text === '首席')
    assert.equal(nearest.matches.length, 1)
    assert.equal(nearest.matches[0].skillName, 'experts-alpha')
  })

  it('a team whose name equals its own expert id is not self-ambiguous', () => {
    // roster authoring trap: team "director" with expert "director"
    const def = { skillName: 'experts-director', team: 'director', rank: 400, expertIds: ['director'], experts: [{ id: 'director' }] }
    const entry = buildLexicon([def]).find((e) => e.text === 'director')
    assert.equal(entry.matches.length, 1, 'same skillName must dedupe within one bucket')
    const hits = detectMentions('请 @director 评审', buildLexicon([def]))
    assert.equal(hits.length, 1)
    assert.equal(hits[0].ambiguous, false)
  })

  it('alias entries keep rank so nearest arbitration still applies to them', () => {
    const defs = [{ ...ALPHA }, { ...BRAVO }]
    const aliases = { 首席负责人: 'alpha' }
    const lex = buildLexicon(defs, aliases, 'ask')
    const entry = lex.find((e) => e.text === '首席负责人')
    assert.equal(entry.matches[0].rank, 100)
  })
})

describe('M5-3 matchQualified (@team/expert syntax)', () => {
  const byTeam = new Map([['alpha', ALPHA], ['bravo', BRAVO]])

  it('resolves a known team and known expert', () => {
    const hit = matchQualified('bravo/risk 请看这份材料', byTeam)
    assert.deepEqual(hit, { qualified: true, skillName: 'experts-bravo', team: 'bravo', expertId: 'risk' })
  })

  it('resolves a bare @team and flags an expert the roster lacks', () => {
    assert.equal(matchQualified('alpha 评审', byTeam).expertId, undefined)
    const ghost = matchQualified('alpha/ghost', byTeam)
    assert.equal(ghost.skillName, 'experts-alpha')
    assert.equal(ghost.unknownExpert, 'ghost')
  })

  it('claims only team-shaped tokens, so emails and prose stay untouched', () => {
    assert.equal(matchQualified('nobody@example.com', byTeam), undefined, 'a bare unknown handle stays unclaimed')
    assert.equal(matchQualified('nosuchteam/x', byTeam).unknownTeam, true, '<team>/<x> with a slash is a deliberate reference')
    assert.equal(matchQualified('somehandle', byTeam), undefined, 'bare unknown @handle must stay unclaimed')
    assert.equal(matchQualified('数字银行管理部专家 你好', byTeam), undefined, 'CJK goes through the alias lexicon, not the qualified path')
  })

  it('detectMentions only takes the qualified path at a word boundary', () => {
    const lex = buildLexicon([ALPHA, BRAVO])
    const opts = { matchMode: 'exact', teamByName: byTeam, knownTeams: ['alpha', 'bravo'] }
    const direct = detectMentions('请用 @alpha/director 处理', lex, opts)
    assert.equal(direct.length, 1)
    assert.equal(direct[0].qualified, true)
    assert.equal(direct[0].skillName, 'experts-alpha')
    assert.equal(direct[0].text, 'alpha/director')

    // M1 semantics: the alias lexicon still matches an @ anywhere, but the
    // qualified form is only claimed at a boundary, so this is a plain team hit.
    const mail = detectMentions('抄送 finance@alpha/report.md 即可', lex, opts)
    assert.equal(mail.length, 1)
    assert.equal(mail[0].qualified, undefined, 'not routed through the qualified path')
    assert.equal(mail[0].skillName, 'experts-alpha')
  })

  it('a qualified mention beats the ambiguous alias lexicon', () => {
    const lex = buildLexicon([ALPHA, BRAVO])
    const ambiguous = detectMentions('@首席 看看', lex, { matchMode: 'exact', teamByName: byTeam, knownTeams: ['alpha', 'bravo'] })
    assert.equal(ambiguous[0].ambiguous, true)
    const qualified = detectMentions('@alpha/director 看看', lex, { matchMode: 'exact', teamByName: byTeam, knownTeams: ['alpha', 'bravo'] })
    assert.equal(qualified[0].ambiguous, false)
    assert.equal(qualified[0].skillName, 'experts-alpha')
  })

  it('an unknown team yields a guidance hit carrying the available teams', () => {
    const lex = buildLexicon([ALPHA])
    const hits = detectMentions('@nosuchteam/director 帮忙', lex, { matchMode: 'exact', teamByName: byTeam, knownTeams: ['alpha', 'bravo'] })
    assert.equal(hits.length, 1)
    assert.equal(hits[0].unknownTeam, true)
    assert.deepEqual(hits[0].knownTeams, ['alpha', 'bravo'])
  })
})

describe('M5-3 renderMentionInstruction (qualified + unknown)', () => {
  it('tells the model a qualified hit is unambiguous', () => {
    const text = renderMentionInstruction([{ text: 'alpha/director', qualified: true, skillName: 'experts-alpha', team: 'alpha', expertId: 'director' }])
    assert.match(text, /限定格式/)
    assert.match(text, /不存在歧义/)
    assert.match(text, /\/experts-alpha/)
  })

  it('warns about an expert that is not on the roster', () => {
    const text = renderMentionInstruction([{ text: 'alpha/ghost', qualified: true, skillName: 'experts-alpha', team: 'alpha', expertId: 'ghost', unknownExpert: 'ghost' }])
    assert.match(text, /花名册中没有 ghost/)
    assert.match(text, /不要臆造成员/)
  })

  it('lists the real teams when the referenced team does not exist', () => {
    const text = renderMentionInstruction([{ text: 'ghost/director', unknownTeam: true, team: 'ghost', expertId: 'director', knownTeams: ['alpha', 'bravo'] }])
    assert.match(text, /专家团 ghost 不存在/)
    assert.match(text, /alpha、bravo/)
    assert.match(text, /不要自行选择团队/)
  })

  it('ambiguity guidance now offers the qualified form as well', () => {
    const candidates = [
      { skillName: 'experts-alpha', team: 'alpha', rank: 100, expertId: 'director' },
      { skillName: 'experts-bravo', team: 'bravo', rank: 400, expertId: 'director' },
    ]
    const text = renderMentionInstruction([{ text: 'director', ambiguous: true, candidates }])
    assert.match(text, /\/experts-alpha、\/experts-bravo/)
    assert.match(text, /@alpha\/director 或 @bravo\/director/)
    const cjk = renderMentionInstruction([{ text: '首席', ambiguous: true, candidates: [{ skillName: 'experts-x', team: '数字银行', expertId: 'director' }] }])
    assert.ok(!cjk.includes('限定写法'), 'a team name outside the qualified charset gets no broken hint')
  })
})

describe('M5-3 injector end-to-end (rank + qualified)', () => {
  it('resolves a same-word cross-team hit deterministically under nearest', async () => {
    const defs = [
      { name: 'experts-bravo', rank: 400, metadata: { team: 'bravo', expertRoster: [{ id: 'director', card: '# 专家：director（首席负责人）\n' }] }, content: 'B body' },
      { name: 'experts-alpha', rank: 100, metadata: { team: 'alpha', expertRoster: [{ id: 'director', card: '# 专家：director（首席负责人）\n' }] }, content: 'A body' },
    ]
    const pack = stubbedInjector(defs, { mentionArbitration: 'nearest' })
    const injector = createMentionInjector(pack.services)
    const payload = { messages: [userMessage('@首席负责人 评审材料')], turn: 1, agent: { id: 'a1' } }
    const out = await injector(payload, () => nextEnter(payload))
    const injected = out.messages[out.messages.length - 1]
    const flat = injected.content.map((b) => b.text).join('\n')
    assert.match(flat, /\/experts-alpha/)
    assert.ok(!flat.includes('同时命中多个专家团'), 'nearest must not ask')
    assert.equal(injected.content.length, 2, 'only the winning body is rendered')
    assert.match(injected.content[1].text, /A body/)
  })

  it('still asks under the default ask strategy', async () => {
    const defs = [
      { name: 'experts-bravo', rank: 400, metadata: { team: 'bravo', expertRoster: [{ id: 'director', card: '# 专家：director（首席负责人）\n' }] }, content: 'B body' },
      { name: 'experts-alpha', rank: 100, metadata: { team: 'alpha', expertRoster: [{ id: 'director', card: '# 专家：director（首席负责人）\n' }] }, content: 'A body' },
    ]
    const pack = stubbedInjector(defs, {})
    const injector = createMentionInjector(pack.services)
    const payload = { messages: [userMessage('@首席负责人 评审材料')], turn: 1, agent: { id: 'a1' } }
    const out = await injector(payload, () => nextEnter(payload))
    const flat = out.messages[out.messages.length - 1].content.map((b) => b.text).join('\n')
    assert.match(flat, /同时命中多个专家团/)
    // ask never guesses: both copyable qualified forms are offered (order = candidate order)
    assert.match(flat, /限定写法/)
    assert.ok(flat.includes('@alpha/director') && flat.includes('@bravo/director'), flat)
    assert.equal(out.messages[out.messages.length - 1].content.length, 1, 'an ambiguous word loads no body')
  })

  it('a qualified mention loads exactly that team even when the word is shared', async () => {
    const defs = [
      { name: 'experts-bravo', rank: 400, metadata: { team: 'bravo', expertRoster: [{ id: 'director', card: '# 专家：director（首席负责人）\n' }] }, content: 'B body' },
      { name: 'experts-alpha', rank: 100, metadata: { team: 'alpha', expertRoster: [{ id: 'director', card: '# 专家：director（首席负责人）\n' }] }, content: 'A body' },
    ]
    const pack = stubbedInjector(defs, {})
    const injector = createMentionInjector(pack.services)
    const payload = { messages: [userMessage('@bravo/director 请看')], turn: 1, agent: { id: 'a1' } }
    const out = await injector(payload, () => nextEnter(payload))
    const injection = out.messages[out.messages.length - 1]
    const flat = injection.content.map((b) => b.text).join('\n')
    assert.match(flat, /限定格式显式请求/)
    assert.match(flat, /B body/)
    assert.ok(!flat.includes('A body'))
  })

  it('an unknown qualified team informs the user without loading any body', async () => {
    const pack = stubbedInjector([ALPHA_FULL], {})
    const injector = createMentionInjector(pack.services)
    const payload = { messages: [userMessage('@zulu/director 帮忙')], turn: 1, agent: { id: 'a1' } }
    const out = await injector(payload, () => nextEnter(payload))
    const injection = out.messages[out.messages.length - 1]
    const flat = injection.content.map((b) => b.text).join('\n')
    assert.match(flat, /专家团 zulu 不存在/)
    assert.equal(injection.content.length, 1, 'no skill body is injected for a team that does not exist')
  })
})

const ALPHA_FULL = {
  name: 'experts-alpha',
  rank: 100,
  metadata: { team: 'alpha', expertRoster: [{ id: 'director', role: 'coordinator', card: '# 专家：director（首席负责人）\n' }] },
  content: 'alpha body',
}
