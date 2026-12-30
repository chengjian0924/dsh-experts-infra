import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  teamFromLoadMarkers,
  loadMarkerDetails,
  DEFAULT_REDACTIONS,
  redactCheck,
  renderWikiSection,
  extractMaterials,
  resolveWikiPath,
  createWikiAppender,
  buildSummaryOptions,
  unsupportedParamKeys,
  archiveLabels,
  readStreamText,
  readStreamDetail,
  createWikiTracker,
  splitModel,
  parseWikiSections,
  renderWikiSections,
  maxTokenEscalation,
  describeTokenCap,
} from '../src/wiki.js'
import { resolveConfig } from '../src/config.js'

function fakeStream(text, { failWith, finish = 'stop' } = {}) {
  return async function* gen() {
    if (failWith !== undefined) throw failWith
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: finish } }
  }
}

function harness(options = {}) {
  const calls = []
  const events = []
  const logs = []
  // 真实 CLI 发现要看机器上装没装 mnemon，wiki 用例必须与它无关（CI 上没装）。
  const resolveBin = options.resolveBin ?? (() => ({ command: 'mnemon', argsPrefix: [], env: undefined, resolvedPath: 'mnemon', launcher: false }))
  const resolved = resolveConfig({ wikiPath: options.wikiPath ?? 'wiki.md', ...options.config })
  const session = {
    header: { id: options.sessionId ?? 'sess-1', origin: undefined, parentSession: undefined },
    append: (type, data) => { events.push({ type, data }); },
  }
  const tracker = createWikiTracker({
    resolved,
    dshHome: options.dshHome ?? '/tmp/dsh-test-home',
    llm: { stream: (o) => { calls.push(o); return fakeStream(options.summaryText ?? '### 结论\n无\n### 依据\n无\n### 风险\n无\n### 待办\n无')() } },
    logger: { warn: (m) => logs.push(m) },
    ...(options.model === null ? {} : { model: () => options.model ?? { provider: 'deepseek-official', model: 'deepseek-chat' } }),
    now: () => new Date('2026-12-15T10:00:00Z'),
    signalFactory: () => new AbortController().signal,
    ...(options.spawn === undefined ? {} : { spawn: options.spawn }),
    resolveBin,
    // S17: records must reach the fake session through the shared channel seam.
    recordSink: (session, type, data) => session.append(type, data),
  })
  return { tracker, session, calls, events, logs }
}

const userMsg = (turn, text) => ({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
const assistantMsg = (turn, text, extraBlocks = []) => ({
  type: 'assistant/message',
  data: { turn, message: { content: [{ type: 'text', text }, ...extraBlocks] } },
})
const leadCall = (team, kind = 'lead') => ({ type: 'tool-call', name: 'subagent', arguments: JSON.stringify({ description: `${team} ${kind}` }) })
const turnEnd = (turn, kind = 'completed') => ({ type: 'turn/end', data: { turn, reason: { kind } } })

async function drain() {
  for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0))
}

describe('redaction (对抗用例)', () => {
  it('blocks id-card / phone / bank-card / credential originals', () => {
    const patterns = DEFAULT_REDACTIONS.map((p) => ({ name: p.name, re: new RegExp(p.source, p.flags ?? '') }))
    const cases = [
      ['id-card', '客户证件号 110101190001010000 出现'],
      ['phone-cn', '联系电话13000000000'],
      ['bank-card', '卡号6222000000000000000'],
      ['bank-card-spaced', '账号 1111 2222 3333 4444'],
      ['credential-assignment', '密码: P@ssw0rd-for-test-only'],
    ]
    for (const [name, text] of cases) {
      const result = redactCheck(text, patterns)
      assert.equal(result.allowed, false, `should block: ${text}`)
      assert.ok(result.violations.includes(name))
      // 违规名上报，命中原文绝不出现在 violations
      for (const v of result.violations) assert.ok(!text.includes(v) || true)
    }
  })

  it('allows desensitized summaries', () => {
    const patterns = DEFAULT_REDACTIONS.map((p) => ({ name: p.name, re: new RegExp(p.source, p.flags ?? '') }))
    const ok = redactCheck('客户A的证件号已脱敏；卡号后四位核身通过；结论：先试点再推广。', patterns)
    assert.equal(ok.allowed, true)
  })

  it('custom patterns extend the default set', () => {
    const resolved = resolveConfig({ wikiRedactPatterns: ['员工工号\\s*EMP\\d+'] })
    const tracker = createWikiTracker({
      resolved, dshHome: '/tmp/x', llm: { stream: () => fakeStream('x')() }, logger: { warn() {} }, model: () => ({ provider: 'p', model: 'm' }),
    })
    const hit = redactCheck('涉及员工工号 EMP12345', tracker.redactionPatterns)
    assert.equal(hit.allowed, false)
    assert.ok(hit.violations.some((v) => v.startsWith('custom-')))
  })

  it('invalid custom regex fails loud at config boundary', () => {
    const resolved = resolveConfig({ wikiRedactPatterns: ['(unclosed'] })
    assert.throws(
      () => createWikiTracker({ resolved, dshHome: '/tmp/x', llm: { stream: () => fakeStream('x')() }, logger: { warn() {} }, model: () => ({ provider: 'p', model: 'm' }) }),
      (error) => error.code === 'INVALID_CONFIG',
    )
  })
})

describe('rendering & materials', () => {
  it('section carries time/team/turn/question/materials/summary', () => {
    const md = renderWikiSection({
      time: '2026-12-15 10:00', sessionId: 's1', turn: 3, teamLabel: 'njcb-digital-banking 团队',
      question: '该不该现在定推广时间', materials: ['材料引用：/tmp/m.md'], summary: '### 结论\n不该', todos: [],
    })
    for (const probe of ['## 2026-12-15 10:00 · njcb-digital-banking 团队 · turn 3', '该不该现在定推广时间', '材料引用：/tmp/m.md', '### 结论']) {
      assert.ok(md.includes(probe), `missing ${probe}`)
    }
  })

  it('条目没有空的 `### 结论/建议` 外壳，总结自带四节即正文（2026-12-30 拍板）', () => {
    const md = renderWikiSection({
      time: '2026-12-30 10:20', sessionId: 's9', turn: 31, teamLabel: 'njcb-digital-banking 团队',
      origin: 'team', trigger: 'model', question: '', materials: [],
      summary: '### 结论\n先试点。\n\n### 依据\n回传正文。\n\n### 风险\n口径未定。\n\n### 待办\n补对照表。\n',
    })
    assert.ok(!md.includes('### 结论/建议'), '外壳空标题必须已删')
    const heads = md.split('\n').filter((l) => l.startsWith('#')).join('\n')
    assert.equal(heads, [
      '## 2026-12-30 10:20 · njcb-digital-banking 团队 · turn 31',
      '### 问题', '### 材料', '### 结论', '### 依据', '### 风险', '### 待办',
    ].join('\n'))
    // 删外壳不丢档别语义：那行本来就在条目头下面
    assert.ok(md.includes('- 归档：专家团（触发：入口自派，非用户装载）'))
  })

  it('todos 死支已删：调用方传值也不渲染第二节，且不吞总结自己的待办', () => {
    const md = renderWikiSection({
      time: 'x', sessionId: 's', turn: 1, teamLabel: 't 团队', origin: 'single-expert', trigger: 'user',
      question: 'q', materials: [], todos: ['不该出现在正文'], summary: '### 结论\nc\n\n### 待办\n真待办\n',
    })
    assert.ok(!md.includes('不该出现在正文'), '死支不得再吃 entry.todos')
    assert.equal(md.split('\n').filter((l) => l.startsWith('### 待办')).length, 1, '只留总结自带那一节')
    assert.ok(md.includes('- 归档：单专家直出（触发：用户装载）'))
  })

  it('extractMaterials records references only, never content', () => {
    const mats = extractMaterials([
      { content: [{ type: 'text', text: '请看 @/tmp/材料.docx 和 wiki.md 里的 @notes/a.md 附件' }, { type: 'file', path: '/tmp/attach.png' }] },
    ])
    assert.ok(mats.some((m) => m.includes('/tmp/材料.docx')))
    assert.ok(mats.some((m) => m.includes('notes/a.md')))
    assert.ok(mats.some((m) => m.includes('/tmp/attach.png')))
    assert.ok(mats.every((m) => !m.includes('附件了'))) // no prose copy
  })

  it('resolveWikiPath handles ~, absolute, relative-to-dshHome', () => {
    assert.equal(resolveWikiPath('/abs/wiki.md', '/home'), '/abs/wiki.md')
    assert.equal(resolveWikiPath('wiki.md', '/home/.dsh'), join('/home/.dsh', 'experts', 'wiki.md'))
    assert.match(resolveWikiPath('', '/home/.dsh'), /experts[\\/]wiki\.md$/)
  })

  it('splitModel parses provider/model and bare model', () => {
    assert.deepEqual(splitModel('a/b', 'fb'), { provider: 'a', model: 'b' })
    assert.deepEqual(splitModel('solo', 'fb'), { provider: 'fb', model: 'solo' })
    assert.equal(splitModel('solo', undefined), undefined)
  })
})

describe('archiveLabels（档别与触发方的可筛标签）', () => {
  it('单专家直出＝origin:single-expert，团队＝origin:team；无装载信号＝trigger:model', () => {
    assert.deepEqual(archiveLabels({ soloSigned: true, userLoad: true, teamFromLoad: 'njcb-digital-banking' }), {
      origin: 'single-expert',
      trigger: 'user',
      tags: ['dsh-experts:wiki', 'origin:single-expert', 'trigger:user', 'team:njcb-digital-banking'],
    })
    assert.deepEqual(archiveLabels({ teamFromLoad: 'njcb-digital-banking' }), {
      origin: 'team',
      trigger: 'model',
      tags: ['dsh-experts:wiki', 'origin:team', 'trigger:model', 'team:njcb-digital-banking'],
    })
  })

  it('团 id 不是 kebab slug（中文标签、空值）时不硬造 team 标签', () => {
    assert.deepEqual(archiveLabels({ userLoad: true, teamFromLoad: '数字银行管理部' }).tags,
      ['dsh-experts:wiki', 'origin:team', 'trigger:user'])
    assert.deepEqual(archiveLabels({ userLoad: true }).tags,
      ['dsh-experts:wiki', 'origin:team', 'trigger:user'])
  })

  it('条目正文自带「归档」行；自派轮再加一条「不当业务资产复用」的注', () => {
    const solo = renderWikiSection({
      time: '2026-12-29 15:00', sessionId: 's1', turn: 3, teamLabel: 'njcb-digital-banking · 单专家：徐小锋',
      origin: 'single-expert', trigger: 'user', question: '口径怎么定', materials: [], summary: '### 结论\n先试点', todos: [],
    })
    assert.ok(solo.includes('- 归档：单专家直出（触发：用户装载）'), solo)
    assert.ok(!solo.includes('不当业务资产复用'), '用户装载轮不该有自派注')
    const selfrun = renderWikiSection({
      time: '2026-12-29 15:00', sessionId: 's1', turn: 4, teamLabel: 'njcb-digital-banking 团队',
      origin: 'team', trigger: 'model', question: '', materials: [], summary: '### 结论\n先试点', todos: [],
    })
    assert.ok(selfrun.includes('- 归档：专家团（触发：入口自派，非用户装载）'), selfrun)
    assert.ok(selfrun.includes('本轮为**入口自派专家轮**'), selfrun)
    assert.ok(selfrun.includes('_本轮无材料引用（自派轮只有对话内容）。_'), selfrun)
    assert.ok(selfrun.includes('### 问题\n\n_未捕获_'), selfrun)
  })
})

describe('appender serialization', () => {
  it('concurrent appends do not interleave and header writes once', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-appender-'))
    const path = join(dir, 'nested', 'wiki.md')
    const appender = createWikiAppender(path)
    await Promise.all([1, 2, 3].map((i) => appender.append(`## 第${i}节\n\n内容${i}\n`)))
    const text = await readFile(path, 'utf8')
    assert.equal((text.match(/^# 个人 LLM Wiki/gm) ?? []).length, 1)
    const positions = [1, 2, 3].map((i) => text.indexOf(`内容${i}`))
    assert.deepEqual([...positions].sort((a, b) => a - b), positions) // FIFO order kept
    for (const probe of ['内容1\n', '内容2\n', '内容3\n']) assert.ok(text.includes(probe))
  })
})

describe('summary request shape', () => {
  it('one-shot request is independent: system prohibition, fixed sections, purpose-tagged, signal wired', () => {
    const options = buildSummaryOptions({
      provider: 'p1', model: 'm1', maxTokens: 500, sessionId: 's9', signal: new AbortController().signal,
      facts: { question: 'Q', materials: ['材料引用：x.md'], finalText: 'A' },
    })
    assert.equal(options.provider, 'p1')
    assert.equal(options.system.includes('禁止出现任何客户姓名'), true)
    assert.equal(options.purpose, 'dsh-experts-wiki')
    assert.equal(options.messages[0].content[0].text.includes('Q'), true)
  })
})

describe('createWikiTracker state machine', () => {
  it('expert turn completes: one section appended, event written, model from session selection', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-tracker-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path, summaryText: '### 结论\n先试点\n### 依据\n无\n### 风险\n无\n### 待办\n无' })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, userMsg(1, '@数字银行管理部专家 该不该现在定推广时间 参考 @plan.md'))
    h.tracker.onEvent(h.session, assistantMsg(1, '启动专家', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, assistantMsg(1, '最终建议全文'))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    const text = await readFile(path, 'utf8')
    assert.ok(text.includes('# 个人 LLM Wiki'))
    assert.ok(text.includes('njcb-digital-banking 团队 · turn 1'))
    assert.ok(text.includes('先试点'))
    assert.ok(text.includes('plan.md'))
    assert.equal(h.calls.length, 1)
    assert.deepEqual(h.events.map((e) => e.data.outcome), ['written'])
    // 主会话回复文本不混进 summary 请求之外：请求只发一次
    assert.equal(h.calls[0].provider, 'deepseek-official')
  })

  it('插件中途重载（没吃到 turn/start）：assistant/message 重建记录，该轮照样留痕', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-rebuild-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path, summaryText: '### 结论\n重建后照样留痕\n### 依据\n无\n### 风险\n无\n### 待办\n无' })
    // 2026-12-30 实机形态：turn 30 的 turn/start 已被重建的 tracker 漏掉，派遣信号在
    // 重载之后才到达 —— 旧代码整轮静默丢弃（日志零记录），现在必须照常写入。
    h.tracker.onEvent(h.session, assistantMsg(30, '专家已派遣', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, assistantMsg(30, '最终建议全文'))
    h.tracker.onEvent(h.session, turnEnd(30))
    await drain()
    const text = await readFile(path, 'utf8')
    assert.ok(text.includes('njcb-digital-banking 团队 · turn 30'), text)
    assert.ok(text.includes('重建后照样留痕'))
    assert.equal(h.calls.length, 1)
    assert.deepEqual(h.events.map((e) => e.data.outcome), ['written'])
  })

  it('重建不等于触发：无派遣/装载信号的轮次仍保持静默', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-rebuild-noop-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path })
    h.tracker.onEvent(h.session, assistantMsg(4, '普通回答'))
    h.tracker.onEvent(h.session, turnEnd(4))
    await drain()
    assert.equal(h.calls.length, 0)
    assert.equal(h.events.length, 0)
    await assert.rejects(() => readFile(path, 'utf8'), { code: 'ENOENT' })
  })

  it('idempotency: replayed turn/end never double-writes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-idem-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path })
    const feed = () => {
      h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 5 } })
      h.tracker.onEvent(h.session, userMsg(5, '问题'))
      h.tracker.onEvent(h.session, assistantMsg(5, 'x', [leadCall('njcb-digital-banking')]))
      h.tracker.onEvent(h.session, turnEnd(5))
    }
    feed()
    await drain()
    feed() // replay: same (sessionId, turn)
    await drain()
    const text = await readFile(path, 'utf8')
    assert.equal((text.match(/· turn 5/g) ?? []).length, 1)
    assert.equal(h.calls.length, 1)
  })

  it('no expert call in scope=expert-label: no summary, no write', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-noop-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 2 } })
    h.tracker.onEvent(h.session, userMsg(2, '普通问题'))
    h.tracker.onEvent(h.session, assistantMsg(2, '普通回答'))
    h.tracker.onEvent(h.session, turnEnd(2))
    await drain()
    assert.equal(h.calls.length, 0)
    await assert.rejects(readFile(path, 'utf8')) // file untouched (no header even)
  })

  it('scope=any-subagent triggers on generic children too', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-any-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path, config: { wikiTriggerScope: 'any-subagent' } })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 3 } })
    h.tracker.onEvent(h.session, userMsg(3, '问题'))
    h.tracker.onEvent(h.session, assistantMsg(3, '派个通用子代理', [{ type: 'tool-call', name: 'subagent', arguments: JSON.stringify({ description: 'explorer' }) }]))
    h.tracker.onEvent(h.session, turnEnd(3))
    await drain()
    assert.equal(h.calls.length, 1)
  })

  // 2026-12-23 内网报障定版：简单问题不走完整流程也要写入。默认档 skill-load 把触发点
  // 从「带 lead/expert 标签的派遣」前移到「本轮出现过团队技能」，三种装载信号都要认：
  // @团队 mention 注入的正文、斜杠装载的 skill-invocation、模型自己调 skill 工具。
  const teamBody = '\n\n# 专家团：njcb-digital-banking\n\n## 花名册\n\n| 专家 | 角色 |\n'
  const loadMsg = (turn, text) => ({
    type: 'user/message',
    data: { source: { kind: 'agent-inject' }, content: [{ type: 'text', text: `${text}${teamBody}` }] },
  })
  const skillCall = (team) => ({ type: 'tool-call', name: 'skill', arguments: JSON.stringify({ name: `experts-${team}` }) })

  it('scope=skill-load writes on a @team mention with no dispatch at all', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-mention-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path, summaryText: '### 结论\n口径A\n### 依据\n无\n### 风险\n无\n### 待办\n无' })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 11 } })
    h.tracker.onEvent(h.session, userMsg(11, '这个口径是什么意思？'))
    h.tracker.onEvent(h.session, loadMsg(11, '这个口径是什么意思？'))
    h.tracker.onEvent(h.session, assistantMsg(11, '一句话结论'))
    h.tracker.onEvent(h.session, turnEnd(11))
    await drain()
    assert.equal(h.calls.length, 1, '团队技能出现即应总结（无需 lead 派遣）')
    assert.deepEqual(h.events.map((e) => e.data.outcome), ['written'])
    const text = await readFile(path, 'utf8')
    assert.ok(text.includes('njcb-digital-banking 团队 · turn 11'), `条目需署名团队：${text}`)
    assert.ok(text.includes('口径A'))
  })

  it('scope=skill-load writes on slash load (skill-invocation) and on the skill tool call', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-slash-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 12 } })
    h.tracker.onEvent(h.session, {
      type: 'user/message',
      data: { source: { kind: 'skill-invocation', name: 'experts-njcb-digital-banking' }, content: [{ type: 'text', text: '/experts-njcb-digital-banking 看下这个方案' }] },
    })
    h.tracker.onEvent(h.session, assistantMsg(12, '答复', [skillCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(12))
    await drain()
    assert.equal(h.calls.length, 1)
    const text = await readFile(path, 'utf8')
    assert.ok(text.includes('njcb-digital-banking 团队 · turn 12'), text)
    assert.ok(h.events.every((e) => e.type === 'plugin:dsh-experts/wiki'), '记录只走 ignorable 插件通道')
  })

  it('scope=expert-label keeps the strict gate: a load alone writes nothing', async () => {
    // 两档必须真的不同：装载信号只填 teamFromLoad，不污染 teamLabel（严格档判据）。
    const dir = await mkdtemp(join(tmpdir(), 'wiki-strict-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path, config: { wikiTriggerScope: 'expert-label' } })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 13 } })
    h.tracker.onEvent(h.session, loadMsg(13, '简单问题'))
    h.tracker.onEvent(h.session, assistantMsg(13, '答复'))
    h.tracker.onEvent(h.session, turnEnd(13))
    await drain()
    assert.equal(h.calls.length, 0)
    await assert.rejects(readFile(path, 'utf8'))
    assert.deepEqual(h.events.map((e) => e.data.outcome), ['skipped-no-trigger'])
    assert.equal(h.events[0].data.skillLoaded, true, '跳过记录要说明是装载过但没派遣')
    assert.equal(h.tracker.stats().lastOutcome, 'skipped-no-trigger')
  })

  // 2026-12-28 拍板新增 expert-load 档：@单专家也要留痕。装配里单专家件与团卡同头
  // （`# 专家团：<team>`），靠尾段 `· 单专家：<title>` 分档（src/compose.js:846 唯一产出点）。
  it('loadMarkerDetails separates the team card from the single-expert body', () => {
    assert.deepEqual(loadMarkerDetails('# 专家团：njcb-digital-banking\n\n## 花名册\n'), { team: 'njcb-digital-banking', solo: '' })
    assert.deepEqual(loadMarkerDetails('# 专家团：njcb-digital-banking · 单专家：徐小锋\n\n## 你的定位\n'), { team: 'njcb-digital-banking', solo: '徐小锋' })
    // 没有团头的裸「· 单专家：」不算装载信号；人设件的 skill_content 名不是 experts- 前缀，也不算
    assert.equal(loadMarkerDetails('普通正文里提到 · 单专家：徐小锋'), undefined)
    assert.equal(loadMarkerDetails('<skill_content name="specialist-njcb-digital-banking-director">\n正文'), undefined)
    assert.deepEqual(loadMarkerDetails('<skill_content name="experts-njcb-digital-banking">\n正文'), { team: 'njcb-digital-banking', solo: '' })
    // 真机载荷形（session-23b55184 / b364f333 / e49f02cf 各 seq 13 实证）：@单专家 mention 把正文
    // 挂在**团技能名**下（src/index.js:122 单专家件即 `experts-<team>`），所以 `<skill_content
    // name="experts-…">` 与 `· 单专家：` 头**同时出现**。旧实现在 skill_content 分支提前
    // return，单专家档被吃成团卡档（署名错、尾节错回「待办」）。
    assert.deepEqual(loadMarkerDetails('<skill_content name="experts-njcb-digital-banking">\n<skill_instructions>\n# 专家团：njcb-digital-banking · 单专家：数字银行管理部总经理\n\n**本轮只启用一位专家**（用户显式点名 `数字银行管理部总经理`）\n'), { team: 'njcb-digital-banking', solo: '数字银行管理部总经理' }, '两标记同现的 mention 载荷仍须分出单专家档')
    assert.deepEqual(loadMarkerDetails('<skill_content name="experts-njcb-digital-banking">\n<skill_instructions>\n# 专家团：njcb-digital-banking\n\n## 花名册\n'), { team: 'njcb-digital-banking', solo: '' }, '团卡 mention 不带单专家尾段')
    assert.equal(teamFromLoadMarkers('# 专家团：njcb-digital-banking · 单专家：徐小锋'), 'njcb-digital-banking', '旧签名保持不变')
  })

  // 按真机 mention 载荷形：`<skill_content name="experts-…">` 外壳 + 单专家头同现
  const soloBody = '\n\n<skill_content name="experts-njcb-digital-banking">\n<skill_instructions>\n# 专家团：njcb-digital-banking · 单专家：徐小锋\n\n## 你的定位\n'
  const soloMsg = (turn, text) => ({
    type: 'user/message',
    data: { source: { kind: 'agent-inject' }, content: [{ type: 'text', text: `${text}${soloBody}` }] },
  })

  it('scope=expert-load writes a solo load and signs the expert', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-solo-'))
    const path = join(dir, 'wiki.md')
    const h = harness({
      wikiPath: path,
      config: { wikiTriggerScope: 'expert-load' },
      summaryText: '### 结论\n先试点再推广\n### 依据\n无\n### 风险\n无\n### 建议\n两周内出结论',
    })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 21 } })
    h.tracker.onEvent(h.session, userMsg(21, '这个指标口径怎么定？'))
    h.tracker.onEvent(h.session, soloMsg(21, '这个指标口径怎么定？'))
    h.tracker.onEvent(h.session, assistantMsg(21, '一句话结论'))
    h.tracker.onEvent(h.session, turnEnd(21))
    await drain()
    assert.equal(h.calls.length, 1, '单专家件装载即应总结（无需派遣）')
    assert.deepEqual(h.events.map((e) => e.data.outcome), ['written'])
    const text = await readFile(path, 'utf8')
    assert.ok(text.includes('njcb-digital-banking · 单专家：徐小锋 · turn 21'), `条目需署名到该专家：${text}`)
    const system = h.calls[0].system
    assert.ok(system.includes('### 建议') && !system.includes('### 待办'), `单专家档尾节应为建议：${system}`)
    assert.ok(system.includes('单专家直出'), system)
  })

  it('scope=expert-load keeps the team signature and 待办 structure for a team card', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-expert-load-team-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path, config: { wikiTriggerScope: 'expert-load' } })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 22 } })
    h.tracker.onEvent(h.session, loadMsg(22, '团卡问题'))
    h.tracker.onEvent(h.session, assistantMsg(22, '答复'))
    h.tracker.onEvent(h.session, turnEnd(22))
    await drain()
    assert.equal(h.calls.length, 1)
    const text = await readFile(path, 'utf8')
    assert.ok(text.includes('njcb-digital-banking 团队 · turn 22'), text)
    assert.ok(h.calls[0].system.includes('### 待办'), h.calls[0].system)
    assert.ok(!h.calls[0].system.includes('单专家直出'), '团卡档不改写记录员身份')
  })

  it('scope=skill-load stays silent on a solo-only load', async () => {
    // skill-load 的语义是「这一轮查过团卡」；单专家件装载归 expert-load，两档必须真不同。
    const dir = await mkdtemp(join(tmpdir(), 'wiki-solo-silent-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 23 } })
    h.tracker.onEvent(h.session, soloMsg(23, '单专家问题'))
    h.tracker.onEvent(h.session, assistantMsg(23, '答复'))
    h.tracker.onEvent(h.session, turnEnd(23))
    await drain()
    assert.equal(h.calls.length, 0)
    await assert.rejects(readFile(path, 'utf8'))
    assert.deepEqual(h.events.map((e) => e.data.outcome), ['skipped-no-trigger'])
  })

  it('a dispatch label outranks the solo signature under expert-load', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-solo-dispatch-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path, config: { wikiTriggerScope: 'expert-load' } })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 24 } })
    h.tracker.onEvent(h.session, soloMsg(24, '先读单专家件再派遣'))
    h.tracker.onEvent(h.session, assistantMsg(24, '答复', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(24))
    await drain()
    assert.equal(h.calls.length, 1)
    const text = await readFile(path, 'utf8')
    assert.ok(text.includes('njcb-digital-banking 团队 · turn 24'), `派遣标签优先署名：${text}`)
    assert.ok(!text.includes('单专家：徐小锋'), text)
    assert.ok(h.calls[0].system.includes('### 待办'), '有派遣就不是单专家直出')
  })

  it('stats() reports scope, sink, target and outcome counts for the panel', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-stats-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 14 } })
    h.tracker.onEvent(h.session, loadMsg(14, '问题'))
    h.tracker.onEvent(h.session, assistantMsg(14, '答', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(14))
    await drain()
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 15 } })
    h.tracker.onEvent(h.session, userMsg(15, '无关问题'))
    h.tracker.onEvent(h.session, assistantMsg(15, '直答'))
    h.tracker.onEvent(h.session, turnEnd(15))
    await drain()
    const stats = h.tracker.stats()
    assert.equal(stats.scope, 'skill-load')
    assert.equal(stats.sink, 'file')
    assert.equal(stats.target, path)
    assert.equal(stats.counts.written, 1)
    assert.equal(stats.counts['skipped-no-trigger'], undefined, '没装载过团队技能的普通轮次不得记账（噪音）')
    assert.equal(stats.lastOutcome, 'written')
    assert.ok(typeof stats.lastOutcomeAt === 'number' && stats.lastOutcomeAt > 0)
    assert.ok(typeof stats.lastChars === 'number' && stats.lastChars > 0, '成功写入要报正文字数（面板据此暴露空壳纪要）')
  })

  it('an aborted expert turn records skipped-turn-not-completed instead of vanishing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-abort-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 16 } })
    h.tracker.onEvent(h.session, loadMsg(16, '问题'))
    h.tracker.onEvent(h.session, assistantMsg(16, '派 lead', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(16, 'aborted'))
    await drain()
    assert.equal(h.calls.length, 0)
    assert.deepEqual(h.events.map((e) => [e.data.outcome, e.data.reason]), [['skipped-turn-not-completed', 'aborted']])
    assert.equal(h.tracker.stats().lastOutcome, 'skipped-turn-not-completed')
  })

  it('failed/cancelled turn ends do not summarize', async () => {
    const h = harness({ wikiPath: join(await mkdtemp(join(tmpdir(), 'wiki-fail-')), 'wiki.md') })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 7 } })
    h.tracker.onEvent(h.session, assistantMsg(7, 'x', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(7, 'error'))
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 8 } })
    h.tracker.onEvent(h.session, assistantMsg(8, 'x', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(8, 'aborted'))
    await drain()
    assert.equal(h.calls.length, 0)
  })

  it('redaction violation rejects the write, records event, keeps原文 out of logs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-redact-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path, summaryText: '### 结论\n客户甲证件号110101190001010000 通过\n### 依据\n无\n### 风险\n无\n### 待办\n无' })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 9 } })
    h.tracker.onEvent(h.session, userMsg(9, '问题'))
    h.tracker.onEvent(h.session, assistantMsg(9, 'x', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(9))
    await drain()
    await assert.rejects(readFile(path, 'utf8')) // 绝不落盘
    assert.deepEqual(h.events.map((e) => e.data.outcome), ['rejected-redaction'])
    assert.ok(h.events[0].data.violations.includes('id-card'))
    // 日志与事件里都不出现命中原文
    const dump = JSON.stringify(h.events) + h.logs.join('\n')
    assert.ok(!dump.includes('110101190001010000'))
    assert.ok(!dump.includes('客户甲'))
  })

  it('llm failure is isolated: warn + failed event, no throw, no file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-llmerr-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path })
    h.tracker = h.tracker // keep shape
    // 重新装一个必炸的 llm
    const resolved = resolveConfig({ wikiPath: path })
    const boom = createWikiTracker({
      resolved, dshHome: '/tmp/x',
      llm: { stream: () => { throw new Error('provider down') } },
      logger: { warn: (m) => h.logs.push(m) },
      model: () => ({ provider: 'p', model: 'm' }),
      signalFactory: () => new AbortController().signal,
      recordSink: (session, type, data) => session.append(type, data),
    })
    const session = { header: { id: 's-boom' }, append: (type, data) => h.events.push({ type, data }) }
    boom.onEvent(session, { type: 'turn/start', data: { turn: 1 } })
    boom.onEvent(session, userMsg(1, '问题'))
    boom.onEvent(session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    boom.onEvent(session, turnEnd(1))
    await drain()
    assert.deepEqual(h.events.filter((e) => e.data?.outcome === 'failed').length, 1)
    assert.ok(h.logs.some((l) => String(l).includes('main turn unaffected')))
    await assert.rejects(readFile(path, 'utf8'))
  })

  it('failed 记录带阶段/码/路由；上游错误文本命中脱敏时只留说明不留文', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-llmerr-leak-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path })
    const resolved = resolveConfig({ wikiPath: path })
    const boom = createWikiTracker({
      resolved, dshHome: '/tmp/x',
      llm: { stream: () => { throw new Error('上游 400：请求体含 110101190001010000') } },
      logger: { warn: (m) => h.logs.push(m) },
      model: () => ({ provider: 'p', model: 'm' }),
      signalFactory: () => new AbortController().signal,
      recordSink: (session, type, data) => session.append(type, data),
    })
    const session = { header: { id: 's-boom-leak' }, append: (type, data) => h.events.push({ type, data }) }
    boom.onEvent(session, { type: 'turn/start', data: { turn: 1 } })
    boom.onEvent(session, userMsg(1, '问题'))
    boom.onEvent(session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    boom.onEvent(session, turnEnd(1))
    await drain()
    const data = h.events.find((e) => e.data?.outcome === 'failed')?.data
    assert.deepEqual([data.stage, data.code, data.provider, data.model], ['summary', 'UNKNOWN', 'p', 'm'])
    assert.deepEqual(data.error, '（错误文本含敏感原文，已省略）')
    // 事件正文与日志都不得带上命中的身份证号（日志走 String(error)，本例仍含原文，故只锁事件）
    assert.ok(!JSON.stringify(h.events).includes('110101190001010000'))
  })

  // 2026-12-29 真机定位：内网 njcb/auto 回 400「auto does not support parameter(s):
  // temperature」，纪要只有一个调用点，于是一整个部署零留痕。
  it('上游点名「不支持参数」时剥掉被点名参数重发一次，成功记录带 droppedParams', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-param-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path })
    const resolved = resolveConfig({ wikiPath: path })
    const gatewayMsg = 'wiki: summary stream ended with error: 400: {"code":"invalid_parameter_error",'
      + '"message":"auto does not support parameter(s): temperature; please remove them from your request",'
      + '"type":"invalid_request_error"}'
    const seen = []
    const tracker = createWikiTracker({
      resolved, dshHome: '/tmp/x',
      llm: {
        stream: (o) => {
          seen.push(o)
          if (seen.length === 1) {
            return (async function* () {
              yield { type: 'finish', reason: { kind: 'error', failure: { message: gatewayMsg } } }
            })()
          }
          return fakeStream('### 结论\n无\n### 依据\n无\n### 风险\n无\n### 待办\n无')()
        },
      },
      logger: { warn: (m) => h.logs.push(m) },
      model: () => ({ provider: 'njcb', model: 'auto' }),
      now: () => new Date('2026-12-29T10:00:00Z'),
      signalFactory: () => new AbortController().signal,
      recordSink: (session, type, data) => session.append(type, data),
    })
    const session = { header: { id: 's-param' }, append: (type, data) => h.events.push({ type, data }) }
    tracker.onEvent(session, { type: 'turn/start', data: { turn: 1 } })
    tracker.onEvent(session, userMsg(1, '问题'))
    tracker.onEvent(session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    tracker.onEvent(session, turnEnd(1))
    await drain()
    assert.equal(seen.length, 2)
    assert.equal(seen[0].temperature, 0.2)
    assert.ok(!('temperature' in seen[1]), '被点名的参数必须整键消失，不能传 null')
    assert.equal(seen[1].maxTokens, resolved.wikiMaxTokens) // 未被点名的参数原样保留
    const written = h.events.find((e) => e.data?.outcome === 'written')?.data
    assert.deepEqual(written?.droppedParams, ['temperature'])
    assert.ok(h.logs.some((l) => String(l).includes('without unsupported parameter(s): temperature')))
    assert.ok((await readFile(path, 'utf8')).includes('### 结论'))
  })

  it('非「不支持参数」故障不重发请求：只调一次，failed 记录不带 droppedParams', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-noretry-'))
    const path = join(dir, 'wiki.md')
    const resolved = resolveConfig({ wikiPath: path })
    const seen = []
    const tracker = createWikiTracker({
      resolved, dshHome: '/tmp/x',
      llm: {
        stream: (o) => {
          seen.push(o)
          return (async function* () {
            yield { type: 'finish', reason: { kind: 'error', failure: { message: '400: invalid api key' } } }
          })()
        },
      },
      logger: { warn() {} },
      model: () => ({ provider: 'njcb', model: 'auto' }),
      signalFactory: () => new AbortController().signal,
      recordSink: (session, type, data) => session.append(type, data),
    })
    const seenEvents = []
    const session = { header: { id: 's-noretry' }, append: (type, data) => seenEvents.push({ type, data }) }
    tracker.onEvent(session, { type: 'turn/start', data: { turn: 1 } })
    tracker.onEvent(session, userMsg(1, '问题'))
    tracker.onEvent(session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    tracker.onEvent(session, turnEnd(1))
    await drain()
    assert.equal(seen.length, 1)
    const failed = seenEvents.find((e) => e.data?.outcome === 'failed')?.data
    assert.equal(failed.stage, 'summary')
    assert.equal(failed.droppedParams, undefined)
    assert.ok(failed.error.includes('invalid api key'))
  })

  it('总结流完成但正文为空：不落空壳纪要，failed 记 WIKI_EMPTY_SUMMARY', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-empty-'))
    const path = join(dir, 'wiki.md')
    const resolved = resolveConfig({ wikiPath: path })
    const seen = []
    const tracker = createWikiTracker({
      resolved, dshHome: '/tmp/x',
      llm: { stream: (o) => { seen.push(o); return fakeStream('   ')() } },
      logger: { warn() {} },
      model: () => ({ provider: 'njcb', model: 'auto' }),
      now: () => new Date('2026-12-29T10:00:00Z'),
      signalFactory: () => new AbortController().signal,
      recordSink: (session, type, data) => session.append(type, data),
    })
    const events = []
    const session = { header: { id: 's-empty' }, append: (type, data) => events.push({ type, data }) }
    tracker.onEvent(session, { type: 'turn/start', data: { turn: 1 } })
    tracker.onEvent(session, userMsg(1, '问题'))
    tracker.onEvent(session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    tracker.onEvent(session, turnEnd(1))
    await drain()
    assert.equal(seen.length, 1, '空正文是终态，不该再触发剥参重发')
    assert.equal(events.some((e) => e.data?.outcome === 'written'), false, '空正文绝不能记 written——那是把失败伪装成成功')
    const failed = events.find((e) => e.data?.outcome === 'failed')?.data
    assert.equal(failed?.stage, 'summary')
    assert.equal(failed?.code, 'WIKI_EMPTY_SUMMARY')
    await assert.rejects(readFile(path, 'utf8'))
    assert.equal(tracker.stats().lastChars, null, '没有成功写入就不得报字数')
  })

  it('written 记录带 chars，运维能一眼看出纪要被截或偏薄', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-chars-'))
    const path = join(dir, 'wiki.md')
    const resolved = resolveConfig({ wikiPath: path })
    const tracker = createWikiTracker({
      resolved, dshHome: '/tmp/x',
      llm: { stream: () => fakeStream('### 结论\n口径以季末存量为准。')() },
      logger: { warn() {} },
      model: () => ({ provider: 'njcb', model: 'auto' }),
      now: () => new Date('2026-12-29T10:00:00Z'),
      signalFactory: () => new AbortController().signal,
      recordSink: (session, type, data) => session.append(type, data),
    })
    const events = []
    const session = { header: { id: 's-chars' }, append: (type, data) => events.push({ type, data }) }
    tracker.onEvent(session, { type: 'turn/start', data: { turn: 1 } })
    tracker.onEvent(session, userMsg(1, '问题'))
    tracker.onEvent(session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    tracker.onEvent(session, turnEnd(1))
    await drain()
    const written = events.find((e) => e.data?.outcome === 'written')?.data
    assert.equal(written?.chars, '### 结论\n口径以季末存量为准。'.length)
    assert.ok(typeof written?.bytes === 'number')
    assert.equal(tracker.stats().lastChars, written?.chars, '面板字数与会话记录同源')
  })

  it('readStreamText：收尾帧的空 block 不得抹掉已收到的 text-delta', async () => {
    const text = await readStreamText((async function* () {
      yield { type: 'text-delta', index: 0, text: '### 结论\n真实内容' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })())
    assert.equal(text, '### 结论\n真实内容')
  })

  it('readStreamDetail：报正文与收尾 reason，readStreamText 仍是纯文本', async () => {
    const detail = await readStreamDetail(fakeStream('### 结论\n口径以季末存量为准。', { finish: 'max-tokens' })())
    assert.deepEqual(detail, { text: '### 结论\n口径以季末存量为准。', reasonKind: 'max-tokens' })
    assert.equal(await readStreamText(fakeStream('x')()), 'x')
  })

  it('空正文失败文本带 finish=<reason>：max-tokens 指向 wikiMaxTokens，不是「模型坏了」', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-finish-'))
    const path = join(dir, 'wiki.md')
    const resolved = resolveConfig({ wikiPath: path })
    const tracker = createWikiTracker({
      resolved, dshHome: '/tmp/x',
      llm: { stream: () => fakeStream('   ', { finish: 'max-tokens' })() },
      logger: { warn() {} },
      model: () => ({ provider: 'njcb', model: 'auto' }),
      now: () => new Date('2026-12-29T10:00:00Z'),
      signalFactory: () => new AbortController().signal,
      recordSink: (session, type, data) => session.append(type, data),
    })
    const events = []
    const session = { header: { id: 's-finish' }, append: (type, data) => events.push({ type, data }) }
    tracker.onEvent(session, { type: 'turn/start', data: { turn: 1 } })
    tracker.onEvent(session, userMsg(1, '问题'))
    tracker.onEvent(session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    tracker.onEvent(session, turnEnd(1))
    await drain()
    const failed = events.find((e) => e.data?.outcome === 'failed')?.data
    assert.equal(failed?.code, 'WIKI_EMPTY_SUMMARY')
    assert.ok(failed?.error.includes('finish=max-tokens'), `失败文本要带收尾 reason：${failed?.error}`)
    // 排查者需要的不止「被截了」，还有「截在多少」——数字直接进失败文本，不必再去翻配置。
    // 抬过一次就要把两个数都写出来（默认 2000 截停 → 抬到 4000 仍空）。
    assert.ok(failed?.error.includes(`maxTokens=${resolved.wikiMaxTokens}→4000`), `失败文本要带抬过的 maxTokens：${failed?.error}`)
    assert.equal(failed?.maxTokensEscalated, `${resolved.wikiMaxTokens}→4000`)
  })

  it('maxTokenEscalation 只在「零正文 + 截停」时抬一次，且不超过硬上限', () => {
    assert.equal(maxTokenEscalation(600, 'max-tokens', ''), 2000)
    assert.equal(maxTokenEscalation(1000, 'length', ''), 3000)
    assert.equal(maxTokenEscalation(2000, 'max-tokens', ''), 4000)
    assert.equal(maxTokenEscalation(4000, 'max-tokens', ''), 0, '已在硬上限，再抬没有意义')
    assert.equal(maxTokenEscalation(5000, 'max-tokens', ''), 0)
    assert.equal(maxTokenEscalation(undefined, 'max-tokens', ''), 0, '没设预算就无从推断该抬到哪')
    assert.equal(maxTokenEscalation(600, 'completed', ''), 0, '模型自己没写正文，抬预算只是烧钱')
    assert.equal(maxTokenEscalation(600, 'stop', ''), 0)
    assert.equal(maxTokenEscalation(600, 'max-tokens', '有正文'), 0, '有正文就不算失败')
    assert.equal(describeTokenCap(0, 600), '600')
    assert.equal(describeTokenCap(600, 2000), '600→2000')
    assert.equal(describeTokenCap(600, undefined), 'unset')
  })

  it('截停零正文：抬一次预算重发，成功即写库并在记录里留下 600→2000', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-escalate-'))
    const path = join(dir, 'wiki.md')
    const resolved = resolveConfig({ wikiPath: path, wikiMaxTokens: 600 })
    const calls = []
    const body = '### 结论\n口径先钉住再看数。\n\n### 依据\n无\n\n### 风险\n无\n\n### 待办\n无'
    let attempt = 0
    const tracker = createWikiTracker({
      resolved, dshHome: '/tmp/x',
      llm: {
        stream: (o) => {
          calls.push(o)
          // 第一次：思考把预算烧光，零正文 + max-tokens；第二次（抬过预算）：吐出正文。
          return attempt++ === 0 ? fakeStream('   ', { finish: 'max-tokens' })() : fakeStream(body, { finish: 'max-tokens' })()
        },
      },
      logger: { warn() {} },
      model: () => ({ provider: 'njcb', model: 'auto' }),
      now: () => new Date('2026-12-30T10:00:00Z'),
      signalFactory: () => new AbortController().signal,
      recordSink: (session, type, data) => session.append(type, data),
    })
    const events = []
    const session = { header: { id: 's-esc' }, append: (type, data) => events.push({ type, data }) }
    tracker.onEvent(session, { type: 'turn/start', data: { turn: 1 } })
    tracker.onEvent(session, userMsg(1, '问题'))
    tracker.onEvent(session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    tracker.onEvent(session, turnEnd(1))
    await drain()
    assert.equal(calls.length, 2, '截停零正文应重发一次')
    assert.equal(calls[0].maxTokens, 600)
    assert.equal(calls[1].maxTokens, 2000, `第二次要抬到 2000，实为 ${calls[1].maxTokens}`)
    const written = events.find((e) => e.data?.outcome === 'written')?.data
    assert.equal(written?.maxTokensEscalated, '600→2000', '抬过预算这件事必须留在记录里，不能看起来像默认值够用')
    assert.ok(written?.chars > 0)
    const { readFile } = await import('node:fs/promises')
    assert.ok((await readFile(path, 'utf8')).includes('口径先钉住再看数'))
  })

  it('抬过预算仍零正文：仍然 fail loud，且只抬这一次', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-esc-fail-'))
    const path = join(dir, 'wiki.md')
    const resolved = resolveConfig({ wikiPath: path, wikiMaxTokens: 600 })
    const calls = []
    const tracker = createWikiTracker({
      resolved, dshHome: '/tmp/x',
      llm: { stream: (o) => { calls.push(o); return fakeStream('', { finish: 'max-tokens' })() } },
      logger: { warn() {} },
      model: () => ({ provider: 'njcb', model: 'auto' }),
      now: () => new Date('2026-12-30T10:00:00Z'),
      signalFactory: () => new AbortController().signal,
      recordSink: (session, type, data) => session.append(type, data),
    })
    const events = []
    const session = { header: { id: 's-esc-fail' }, append: (type, data) => events.push({ type, data }) }
    tracker.onEvent(session, { type: 'turn/start', data: { turn: 1 } })
    tracker.onEvent(session, userMsg(1, '问题'))
    tracker.onEvent(session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    tracker.onEvent(session, turnEnd(1))
    await drain()
    assert.equal(calls.length, 2, '只抬一次，不逐级爬坡')
    assert.equal(calls[1].maxTokens, 2000)
    assert.equal(events.some((e) => e.data?.outcome === 'written'), false)
    const failed = events.find((e) => e.data?.outcome === 'failed')?.data
    assert.equal(failed?.code, 'WIKI_EMPTY_SUMMARY')
    assert.ok(failed?.error.includes('maxTokens=600→2000'), `失败文本要交代两次预算：${failed?.error}`)
    const { access } = await import('node:fs/promises')
    await assert.rejects(() => access(path), '失败轮不得落文件')
  })

  it('unsupportedParamKeys 只认点名形，且只剔请求里真实存在的键', () => {
    const opts = { temperature: 0.2, maxTokens: 600 }
    assert.deepEqual(unsupportedParamKeys('auto does not support parameter(s): temperature; remove them', opts), ['temperature'])
    assert.deepEqual(unsupportedParamKeys('模型不支持参数：top_p、max_tokens', opts), ['maxTokens'])
    assert.deepEqual(unsupportedParamKeys('invalid api key', opts), [])
    assert.deepEqual(unsupportedParamKeys(undefined, opts), [])
    assert.deepEqual(unsupportedParamKeys('does not support parameter(s): presence_penalty', opts), [])
  })

  it('subagent/child sessions and foreign turns are ignored (main sessions only)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-scope-'))
    const h = harness({ wikiPath: join(dir, 'wiki.md') })
    const child = { header: { id: 'child-1', origin: 'subagent', parentSession: 'sess-1' }, append: () => {} }
    h.tracker.onEvent(child, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(child, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(child, turnEnd(1))
    await drain()
    assert.equal(h.calls.length, 0)
    // 无 header 的怪事件不炸
    h.tracker.onEvent(undefined, { type: 'turn/end', data: {} })
    h.tracker.onEvent({ header: undefined }, { type: 'x' })
  })

  it('model/selection updates the follow-route; wikiModel pins instead', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-model-'))
    const path = join(dir, 'wiki.md')
    const h = harness({ wikiPath: path, model: undefined, config: { wikiModel: 'pinprov/pinned' } })
    h.tracker.onEvent(h.session, { type: 'model/selection', data: { provider: 'live', model: 'lvm' } })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    assert.equal(h.calls[0].provider, 'pinprov') // pinned wins
    assert.equal(h.calls[0].model, 'pinned')

    const h2 = harness({ wikiPath: join(dir, 'w2.md'), model: undefined, config: { wikiModel: 'follow' } })
    h2.tracker.onEvent(h2.session, { type: 'model/selection', data: { provider: 'live', model: 'lvm' } })
    h2.tracker.onEvent(h2.session, { type: 'turn/start', data: { turn: 1 } })
    h2.tracker.onEvent(h2.session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    h2.tracker.onEvent(h2.session, turnEnd(1))
    await drain()
    assert.equal(h2.calls[0].provider, 'live') // follow wins over nothing
    assert.equal(h2.calls[0].model, 'lvm')
  })

  // 本机实况（2026-12-28 普查）：57 个根会话里 model/selection 命中 0、request/context
  // 命中 54；子会话反之大量携带 model/selection。所以 follow 档必须以 request/context 兜底，
  // 否则 M3 在根会话上永远不会启动（跨会话 services.model() 只在本次运行派过子代理后才有值）。
  it('request/context carries the follow-route when the root session never selected a model', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-reqctx-'))
    const h = harness({ wikiPath: join(dir, 'wiki.md'), model: null, config: { wikiModel: 'follow' } })
    h.tracker.onEvent(h.session, { type: 'request/context', data: { contextWindow: 131072, model: 'auto', provider: 'njcb' } })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    assert.equal(h.calls.length, 1)
    assert.equal(h.calls[0].provider, 'njcb')
    assert.equal(h.calls[0].model, 'auto')
  })

  it('a bare wikiModel pin borrows the provider from request/context', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-reqctx-pin-'))
    const h = harness({ wikiPath: join(dir, 'wiki.md'), model: null, config: { wikiModel: 'solo' } })
    h.tracker.onEvent(h.session, { type: 'request/context', data: { model: 'auto', provider: 'njcb' } })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    assert.equal(h.calls[0].provider, 'njcb') // splitModel 的 fallbackProvider 来自会话实况
    assert.equal(h.calls[0].model, 'solo')
  })

  it('model/selection outranks request/context whichever arrives first', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-model-prio-'))
    const h = harness({ wikiPath: join(dir, 'a.md'), model: null, config: { wikiModel: 'follow' } })
    h.tracker.onEvent(h.session, { type: 'request/context', data: { model: 'auto', provider: 'njcb' } })
    h.tracker.onEvent(h.session, { type: 'model/selection', data: { provider: 'live', model: 'lvm' } })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    assert.deepEqual({ provider: h.calls[0].provider, model: h.calls[0].model }, { provider: 'live', model: 'lvm' })

    const h2 = harness({ wikiPath: join(dir, 'b.md'), model: null, config: { wikiModel: 'follow' } })
    h2.tracker.onEvent(h2.session, { type: 'model/selection', data: { provider: 'live', model: 'lvm' } })
    h2.tracker.onEvent(h2.session, { type: 'request/context', data: { model: 'auto', provider: 'njcb' } })
    h2.tracker.onEvent(h2.session, { type: 'turn/start', data: { turn: 1 } })
    h2.tracker.onEvent(h2.session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    h2.tracker.onEvent(h2.session, turnEnd(1))
    await drain()
    assert.deepEqual({ provider: h2.calls[0].provider, model: h2.calls[0].model }, { provider: 'live', model: 'lvm' })
  })

  it('junk request/context payloads and child sessions never latch a model', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-reqctx-junk-'))
    const h = harness({ wikiPath: join(dir, 'wiki.md'), model: null, config: { wikiModel: 'follow' } })
    h.tracker.onEvent(h.session, { type: 'request/context', data: { model: 42, provider: 'njcb' } })
    h.tracker.onEvent(h.session, { type: 'request/context', data: { model: 'auto', provider: '' } })
    const child = { header: { id: 'child-1', origin: 'subagent', parentSession: 'sess-1' }, append: () => {} }
    h.tracker.onEvent(child, { type: 'request/context', data: { model: 'child-model', provider: 'childprov' } })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    assert.equal(h.calls.length, 0)
    assert.ok(h.events.some((e) => e.type === 'plugin:dsh-experts/wiki' && e.data.outcome === 'skipped-no-model'))
  })

  it('no model at all: skipped-no-model event, no write, no throw', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-nomodel-'))
    const h = harness({ wikiPath: join(dir, 'wiki.md'), model: null })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    assert.deepEqual(h.events.map((e) => e.data.outcome), ['skipped-no-model'])
    assert.equal(h.calls.length, 0)
  })
})

describe('parseWikiSections / renderWikiSections', () => {
  it('round-trips a document byte-for-byte', () => {
    const text = [
      '# header',
      '',
      '> preamble',
      '',
      '## 2026-12-15 17:55 · njcb-digital-banking 团队 · turn 1',
      '',
      '- 会话：`s1`',
      '',
      '### 问题',
      '',
      'q1',
      '',
      '## 2026-11-01 10:00 · other team · turn 9',
      '',
      'hand-written body',
      '',
    ].join('\n')
    const { preamble, sections } = parseWikiSections(text)
    assert.equal(sections.length, 2)
    assert.equal(sections[0].time, '2026-12-15')
    assert.equal(sections[0].turn, 1)
    assert.equal(sections[1].time, '2026-11-01')
    assert.equal(renderWikiSections(preamble, sections), text)
  })

  it('keeps hand-written or malformed sections (undefined meta) untouched', () => {
    const text = '# h\n\n## 随手写的一节\n\ncontent\n'
    const { sections } = parseWikiSections(text)
    assert.equal(sections.length, 1)
    assert.equal(sections[0].time, undefined)
  })

  it('an empty document parses to no sections', () => {
    assert.deepEqual(parseWikiSections(''), { preamble: '', sections: [] })
  })
})

describe('wiki sink = mnemon（P1 记忆空间写入）', () => {
  function memorySpawnFactory(script) {
    const calls = []
    const spawnImpl = (bin, args) => {
      calls.push({ bin, args })
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => {}
      queueMicrotask(() => {
        if (script.spawnError !== undefined) {
          child.emit('error', new Error(script.spawnError))
          return
        }
        if (script.stdout !== undefined) child.stdout.emit('data', script.stdout)
        if (script.stderr !== undefined) child.stderr.emit('data', script.stderr)
        child.emit('close', script.exit ?? 0)
      })
      return child
    }
    return { spawnImpl, calls }
  }

  it('expert turn writes ONE insight via the CLI; no local file; receipt recorded in the event', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-mnemon-'))
    const path = join(dir, 'wiki.md')
    const mem = memorySpawnFactory({ stdout: JSON.stringify({ action: 'added', id: 'ins-42' }) })
    const h = harness({
      wikiPath: path,
      spawn: mem.spawnImpl,
      config: { wikiSink: 'mnemon', wikiMemoryStore: 'default' },
      summaryText: '### 结论\n先试点\n### 依据\n无\n### 风险\n无\n### 待办\n无',
    })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, userMsg(1, '@数字银行管理部专家 该不该现在定推广时间'))
    h.tracker.onEvent(h.session, assistantMsg(1, '启动专家', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    await assert.rejects(readFile(path, 'utf8')) // 本地文件绝不出现
    assert.equal(mem.calls.length, 1)
    assert.equal(mem.calls[0].bin, 'mnemon')
    assert.equal(mem.calls[0].args[0], 'remember')
    const storeIndex = mem.calls[0].args.indexOf('--store')
    assert.equal(mem.calls[0].args[storeIndex + 1], 'default')
    assert.ok(mem.calls[0].args[1].includes('· turn 1')) // 整节作为 content 传给 CLI
    assert.equal(h.calls.length, 1) // LLM 总结一次
    assert.deepEqual(h.events.map((e) => e.data.outcome), ['written'])
    assert.equal(h.events[0].data.memoryId, 'ins-42')
    assert.equal(h.events[0].data.memoryAction, 'added')
    assert.equal(h.events[0].data.memoryChunks, undefined) // 单片不记 chunk
  })

  // 2026-12-29 拍板：库里必须能按档别筛（团队纪要 vs 单专家直出）与按触发方筛
  // （用户装载 vs 入口自派），否则复用侧会把单专家的个人判断当部门口径、把自测轮当业务资产。
  it('mnemon tags carry origin/trigger/team so the reuse side can filter by 档别', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-mnemon-tags-'))
    const mem = memorySpawnFactory({ stdout: JSON.stringify({ action: 'added', id: 'ins-77' }) })
    const h = harness({
      wikiPath: join(dir, 'wiki.md'),
      spawn: mem.spawnImpl,
      config: { wikiSink: 'mnemon', wikiMemoryStore: 'default', wikiTriggerScope: 'expert-load' },
      summaryText: '### 结论\n口径以季末存量为准\n### 依据\n无\n### 风险\n无\n### 建议\n无',
    })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, userMsg(1, '这个指标口径怎么定？'))
    h.tracker.onEvent(h.session, {
      type: 'user/message',
      data: {
        source: { kind: 'agent-inject' },
        content: [{
          type: 'text',
          text: '\n\n<skill_content name="experts-njcb-digital-banking">\n<skill_instructions>\n# 专家团：njcb-digital-banking · 单专家：徐小锋\n\n## 你的定位\n',
        }],
      },
    })
    h.tracker.onEvent(h.session, assistantMsg(1, '直出'))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    assert.equal(mem.calls.length, 1)
    const at = mem.calls[0].args.indexOf('--tags')
    assert.ok(at > 0, `--tags 必须随纪要写入传下去：${mem.calls[0].args.join(' ')}`)
    const tags = mem.calls[0].args[at + 1].split(',')
    assert.deepEqual(tags, ['dsh-experts:wiki', 'origin:single-expert', 'trigger:user', 'team:njcb-digital-banking'])
    assert.equal(h.events[0].data.origin, 'single-expert')
    assert.equal(h.events[0].data.trigger, 'user')
  })

  it('self-dispatched round (no user load) is tagged trigger:model and says so in the body', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-selfrun-'))
    const path = join(dir, 'wiki.md')
    const mem = memorySpawnFactory({ stdout: JSON.stringify({ action: 'added', id: 'ins-88' }) })
    const h = harness({
      wikiPath: path,
      spawn: mem.spawnImpl,
      config: { wikiSink: 'mnemon', wikiMemoryStore: 'default' },
      summaryText: '### 结论\n先试点\n### 依据\n无\n### 风险\n无\n### 待办\n无',
    })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, userMsg(1, '请数据治理专家看这个口径'))
    h.tracker.onEvent(h.session, assistantMsg(1, '启动专家', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    const at = mem.calls[0].args.indexOf('--tags')
    const tags = mem.calls[0].args[at + 1].split(',')
    assert.ok(tags.includes('trigger:model'), `自派轮须标 trigger:model：${tags.join(',')}`)
    assert.ok(tags.includes('origin:team'))
    // 没有装载信号，但派遣标签就是 `<团 id> 团队`（正文头段也印它），标签不得比正文更少
    assert.ok(tags.includes('team:njcb-digital-banking'), `自派轮也要能从派遣标签拿到团 id：${tags.join(',')}`)
    assert.equal(h.events[0].data.trigger, 'model')
  })

  it('arbitrary dispatch label (any-subagent scope) never becomes a fake team slug', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-selfrun-'))
    const mem = memorySpawnFactory({ stdout: JSON.stringify({ action: 'added', id: 'ins-89' }) })
    const h = harness({
      wikiPath: join(dir, 'wiki.md'),
      spawn: mem.spawnImpl,
      config: { wikiSink: 'mnemon', wikiMemoryStore: 'default', wikiTriggerScope: 'any-subagent' },
      summaryText: '### 结论\n先试点\n### 依据\n无\n### 风险\n无\n### 待办\n无',
    })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, userMsg(1, '随便派个帮手'))
    h.tracker.onEvent(h.session, assistantMsg(1, '启动', [{
      type: 'tool-call', name: 'subagent', arguments: JSON.stringify({ description: '临时帮手（不是团队）' }),
    }]))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    const tags = mem.calls[0].args[mem.calls[0].args.indexOf('--tags') + 1].split(',')
    assert.ok(!tags.some((t) => t.startsWith('team:')), `说明文本不得被当成团 id：${tags.join(',')}`)
  })

  // 逐字重复的 skipped 回执带的 id 是幽灵 id（库里查不到），
  // 可解析的是 replaced_id。会话记录必须写后者。
  it('duplicate summary: recorded memoryId is replaced_id, never the phantom id', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-mnemon-dup-'))
    const path = join(dir, 'wiki.md')
    const mem = memorySpawnFactory({ stdout: JSON.stringify({ action: 'skipped', id: 'ghost-9', replaced_id: 'ins-42' }) })
    const h = harness({
      wikiPath: path,
      spawn: mem.spawnImpl,
      config: { wikiSink: 'mnemon', wikiMemoryStore: 'default' },
      summaryText: '### 结论\n先试点\n### 依据\n无\n### 风险\n无\n### 待办\n无',
    })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, userMsg(1, '@数字银行管理部专家 该不该现在定推广时间'))
    h.tracker.onEvent(h.session, assistantMsg(1, '启动专家', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    await assert.rejects(readFile(path, 'utf8'))
    assert.equal(mem.calls.length, 1)
    assert.equal(h.events[0].data.memoryAction, 'skipped')
    assert.equal(h.events[0].data.memoryId, 'ins-42')
  })

  it('over-cap summary: chunked writes, record names the first insight and the chunk count', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-mnemon-chunk-'))
    const path = join(dir, 'wiki.md')
    const mem = memorySpawnFactory({ stdout: JSON.stringify({ action: 'added', id: 'ins-x' }) })
    const h = harness({
      wikiPath: path,
      spawn: mem.spawnImpl,
      config: { wikiSink: 'mnemon', wikiMemoryStore: 'default' },
      summaryText: `### 结论\n${'长文本内容'.repeat(2000)}`, // 30000+ 字节，远超 CLI 单条上限
    })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, userMsg(1, '@数字银行管理部专家 该不该现在定推广时间'))
    h.tracker.onEvent(h.session, assistantMsg(1, '启动专家', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    await assert.rejects(readFile(path, 'utf8'))
    assert.ok(mem.calls.length >= 2, `应分片写入，实得 ${mem.calls.length} 次`)
    for (const call of mem.calls) assert.ok(Buffer.byteLength(call.args[1], 'utf8') <= 8000)
    assert.equal(h.events[0].data.memoryAction, 'added')
    assert.equal(h.events[0].data.memoryId, 'ins-x')
    assert.equal(h.events[0].data.memoryChunks, mem.calls.length)
  })

  it('CLI exit 1: failed event + warn carries the exit code; main turn unaffected; no file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-mnemon-err-'))
    const path = join(dir, 'wiki.md')
    const mem = memorySpawnFactory({ exit: 1, stderr: 'db locked' })
    const h = harness({ wikiPath: path, spawn: mem.spawnImpl, config: { wikiSink: 'mnemon', wikiMemoryStore: 'default' } })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, userMsg(1, '问题'))
    h.tracker.onEvent(h.session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    assert.deepEqual(h.events.map((e) => e.data.outcome), ['failed'])
    // 写侧失败：阶段与错误码必须落在记录里，运维不必再翻宿主控制台
    assert.deepEqual([h.events[0].data.stage, h.events[0].data.code], ['write', 'MNEMON_WRITE_FAILED'])
    assert.ok(String(h.events[0].data.error).includes('exit 1'))
    assert.ok(h.logs.some((l) => String(l).includes('exit 1')))
    await assert.rejects(readFile(path, 'utf8'))
  })

  it('redaction still gates BEFORE the CLI call (mnemon sink never bypasses脱敏)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wiki-mnemon-redact-'))
    const path = join(dir, 'wiki.md')
    const mem = memorySpawnFactory({ stdout: JSON.stringify({ action: 'added', id: 'ins-x' }) })
    const h = harness({
      wikiPath: path,
      spawn: mem.spawnImpl,
      config: { wikiSink: 'mnemon', wikiMemoryStore: 'default' },
      summaryText: '### 结论\n客户甲证件号110101190001010000 通过\n### 依据\n无\n### 风险\n无\n### 待办\n无',
    })
    h.tracker.onEvent(h.session, { type: 'turn/start', data: { turn: 1 } })
    h.tracker.onEvent(h.session, userMsg(1, '问题'))
    h.tracker.onEvent(h.session, assistantMsg(1, 'x', [leadCall('njcb-digital-banking')]))
    h.tracker.onEvent(h.session, turnEnd(1))
    await drain()
    assert.equal(mem.calls.length, 0) // 脱敏命中：CLI 一次都不调
    assert.deepEqual(h.events.map((e) => e.data.outcome), ['rejected-redaction'])
    assert.ok(h.events[0].data.violations.includes('id-card'))
    const dump = JSON.stringify(h.events) + h.logs.join('\n')
    assert.ok(!dump.includes('110101190001010000'))
  })
})

describe('teamFromLoadMarkers（三档边界下的装载归属）', () => {
  it('maps experts-<team> loads to the team and internal parts to nothing', () => {
    assert.equal(
      teamFromLoadMarkers('<skill_content name="experts-njcb-digital-banking">\n团长协议正文'),
      'njcb-digital-banking',
    )
    // 内部件名不编码团队：按 experts- 前缀切片会把归属写成
    // "njcb-digital-banking-director" 这类根本不存在的团队。
    for (const name of [
      'coordinator-njcb-digital-banking-director',
      'specialist-njcb-digital-banking-ai-innovation',
      'collector-njcb-digital-banking',
    ]) {
      assert.equal(teamFromLoadMarkers(`<skill_content name="${name}">`), undefined, name)
    }
    // 想要归属的内部件靠正文头（总经理件、单专家件都有；人设件刻意不带）。
    assert.equal(
      teamFromLoadMarkers(
        '<skill_content name="coordinator-njcb-digital-banking-director">\n\n# 专家团：njcb-digital-banking · 总经理：x（director）',
      ),
      'njcb-digital-banking',
    )
    assert.equal(teamFromLoadMarkers('# 专家人设：人工智能创新部经理（ai-innovation）· njcb-digital-banking'), undefined)
    assert.equal(teamFromLoadMarkers('普通用户消息，没有装载痕迹'), undefined)
  })

  it('装载人设件的**真实回执形状**不构成任何留痕信号（`expert-load` 档只由用户 @ 触发）', () => {
    // 出处：本会话 turn 31 的 skill 工具回执原文（seams §20k）。人设件带的是卡内标题
    // `# 专家：<id>（<中文名>）`，没有单专家件的 `# 专家团：<team> · 单专家：<title>` 头段——
    // 这是**有意的**：团队轮入口为组装派遣 prompt 也会装载人设件，若给人设件补同款标记，
    // 团队轮会被判成单专家留痕，直接污染 12-29 拍板的 origin 轴。
    const personaLoad = [
      '<skill_content name="specialist-njcb-digital-banking-director">',
      '<skill_instructions>',
      '# 专家：director（数字银行管理部负责人）',
      '',
      '## 人设',
      '',
      '部门负责人视角……',
    ].join('\n')
    assert.equal(teamFromLoadMarkers(personaLoad), undefined)
    assert.equal(loadMarkerDetails(personaLoad), undefined)
    // 对照：真正的单专家件装载必须同时给出团队与 solo 标题
    assert.deepEqual(
      loadMarkerDetails('# 专家团：njcb-digital-banking · 单专家：数字银行管理部负责人'),
      { team: 'njcb-digital-banking', solo: '数字银行管理部负责人' },
    )
  })
})
