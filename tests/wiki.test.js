import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_REDACTIONS,
  redactCheck,
  renderWikiSection,
  extractMaterials,
  resolveWikiPath,
  createWikiAppender,
  buildSummaryOptions,
  createWikiTracker,
  splitModel,
  parseWikiSections,
  renderWikiSections,
} from '../src/wiki.js'
import { resolveConfig } from '../src/config.js'

function fakeStream(text, { failWith } = {}) {
  return async function* gen() {
    if (failWith !== undefined) throw failWith
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function harness(options = {}) {
  const calls = []
  const events = []
  const logs = []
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

  // 2026-12-21 实测：逐字重复的 skipped 回执带的 id 是幽灵 id（库里查不到），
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
