import assert from 'node:assert/strict'
import { describe, it, before, after } from 'node:test'
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validateTeam } from '../src/manifest.js'
import { BASE_MANIFEST, cleanup, tempDir, writeTeam } from './helpers.js'

const WORKFLOWS = { availableWorkflows: ['review', 'advice'] }

describe('validateTeam (happy paths)', () => {
  let root

  before(async () => {
    root = await tempDir()
  })
  after(async () => {
    await cleanup(root)
  })

  it('accepts the minimal valid team and loads cards + prose', async () => {
    const teamDir = await writeTeam(root, {}, { 'TEAM.md': '# 约定\n\n- 测试\n' })
    const manifest = await validateTeam(teamDir, WORKFLOWS)
    assert.equal(manifest.name, 'demo-team')
    assert.equal(manifest.experts.length, 2)
    assert.equal(manifest.experts.filter((e) => e.role === 'coordinator').length, 1)
    assert.equal(manifest.experts.find((e) => e.id === 'coder').role, 'specialist')
    assert.equal(manifest.cards.get('coder'), BASE_MANIFEST_TEXT)
    assert.ok(manifest.teamProse.includes('测试'))
    assert.equal(manifest.reportLanguage, 'zh')
  })

  it('TEAM.md is optional', async () => {
    const teamDir = await writeTeam(root, { name: 'no-prose' })
    const manifest = await validateTeam(teamDir, WORKFLOWS)
    assert.equal(manifest.teamProse, '')
  })

  it('accepts a declared knowledge channel and freezes it', async () => {
    const teamDir = await writeTeam(root, { name: 'demo-knowledge', knowledge: { mcp: { server: 'njcb-kb' } } })
    const manifest = await validateTeam(teamDir, WORKFLOWS)
    assert.deepEqual(manifest.knowledge, { mcp: { server: 'njcb-kb' } })
    assert.ok(Object.isFrozen(manifest.knowledge))
    assert.ok(Object.isFrozen(manifest.knowledge.mcp))
  })
})

const BASE_MANIFEST_TEXT = '# 测试专家卡片\n\n人设：测试用。\n'

describe('validateTeam (fail-loud violations)', () => {
  let root

  before(async () => {
    root = await tempDir()
  })
  after(async () => {
    await cleanup(root)
  })

  async function expectInvalid(overrides, matcher) {
    const teamDir = await writeTeam(root, overrides)
    await assert.rejects(
      () => validateTeam(teamDir, WORKFLOWS),
      (error) => error.code === 'INVALID_TEAM' && error.message.includes(join(teamDir, 'team.json')) && (!matcher || matcher(error.message)),
    )
  }

  it('unknown top-level key', async () => {
    await expectInvalid({ name: 't-unknown-top', expert: [] }, (m) => m.includes('unknown key'))
  })
  it('unknown expert key', async () => {
    await expectInvalid({ name: 't-unknown-expert', escalations: [], experts: [{ id: 'lead', role: 'coordinator', card: 'experts/lead.md',cards:'x' }] }, (m) => m.includes('experts[0]'))
  })
  it('non-kebab name', () => expectInvalid({ name: 'Bad_Name' }, (m) => m.includes('kebab-case')))
  it('name must equal directory name', async () => {
    const teamDir = join(root, 't-mismatch')
    await mkdir(join(teamDir, 'experts'), { recursive: true })
    await writeFile(join(teamDir, 'experts', 'lead.md'), '# 卡\n', 'utf8')
    await writeFile(
      join(teamDir, 'team.json'),
      JSON.stringify({ name: 'different-name', description: 'x', workflow: 'review', escalations: [], experts: [{ id: 'lead', role: 'coordinator', card: 'experts/lead.md' }] }),
      'utf8',
    )
    await assert.rejects(
      () => validateTeam(teamDir, WORKFLOWS),
      (error) => error.code === 'INVALID_TEAM' && error.message.includes('directory name'),
    )
  })
  it('empty description', () => expectInvalid({ name: 't-desc', description: '  ' }, (m) => m.includes('description')))
  it('overlong description', () => expectInvalid({ name: 't-desc2', description: 'x'.repeat(501) }, (m) => m.includes('500')))
  it('unknown workflow', () => expectInvalid({ name: 't-wf', workflow: 'develop' }, (m) => m.includes('workflow')))
  it('empty experts array', () => expectInvalid({ name: 't-empty', experts: [] }, (m) => m.includes('non-empty array')))
  it('more than MAX_EXPERTS (13) experts', () => {
    const experts = [{ id: 'lead', role: 'coordinator', card: 'experts/lead.md' }]
    for (let i = 1; i <= 13; i += 1) experts.push({ id: `expert-${i}`, card: 'experts/lead.md' })
    return expectInvalid({ name: 't-toomany', experts }, (m) => m.includes('exceeds the maximum of 13'))
  })
  it('duplicate expert ids', () =>
    expectInvalid(
      { name: 't-dup', experts: [{ id: 'lead', role: 'coordinator', card: 'experts/lead.md' }, { id: 'lead', card: 'experts/lead.md' }] },
      (m) => m.includes('duplicate expert id'),
    ))
  it('zero coordinators', () =>
    expectInvalid(
      { name: 't-nocoord', escalations: [], experts: [{ id: 'lead', card: 'experts/lead.md' }] },
      (m) => m.includes('exactly one'),
    ))
  it('two coordinators', () =>
    expectInvalid(
      { name: 't-twocoord', escalations: [], experts: [{ id: 'a', role: 'coordinator', card: 'experts/lead.md' }, { id: 'b', role: 'coordinator', card: 'experts/lead.md' }] },
      (m) => m.includes('exactly one'),
    ))
  it('bad role value', () =>
    expectInvalid(
      { name: 't-role', escalations: [], experts: [{ id: 'lead', role: 'boss', card: 'experts/lead.md' }] },
      (m) => m.includes('coordinator'),
    ))
  it('missing card file fails as CARD_READ_FAILED with path', async () => {
    const teamDir = join(root, 't-card404')
    await mkdir(join(teamDir, 'experts'), { recursive: true })
    await writeFile(
      join(teamDir, 'team.json'),
      JSON.stringify({ name: 't-card404', description: 'x', workflow: 'review', escalations: [], experts: [{ id: 'lead', role: 'coordinator', card: 'experts/ghost.md' }] }),
      'utf8',
    )
    await assert.rejects(
      () => validateTeam(teamDir, WORKFLOWS),
      (error) => error.code === 'CARD_READ_FAILED' && error.message.includes('ghost.md'),
    )
  })
  it('absolute card path rejected', async () => {
    const teamDir = join(root, 't-abs')
    await mkdir(join(teamDir, 'experts'), { recursive: true })
    const absoluteCard = process.platform === 'win32' ? 'C:/etc/passwd' : '/etc/passwd'
    await writeFile(
      join(teamDir, 'team.json'),
      JSON.stringify({ name: 't-abs', description: 'x', workflow: 'review', escalations: [], experts: [{ id: 'lead', role: 'coordinator', card: absoluteCard }] }),
      'utf8',
    )
    await assert.rejects(
      () => validateTeam(teamDir, WORKFLOWS),
      (error) => error.code === 'INVALID_TEAM' && error.message.includes('absolute'),
    )
  })
  it('card path escaping via .. rejected', async () => {
    const teamDir = await writeTeam(root, { name: 't-escape', experts: [{ id: 'lead', role: 'coordinator', card: 'experts/../../outside.md' }] })
    await assert.rejects(
      () => validateTeam(teamDir, WORKFLOWS),
      (error) => error.code === 'INVALID_TEAM' && error.message.includes('escapes'),
    )
  })
  it('card path escaping via symlink rejected', { skip: process.platform === 'win32' && 'symlink creation needs privileges on Windows' }, async () => {
    const outside = join(root, 'outside.md')
    await writeFile(outside, 'x', 'utf8')
    const teamDir = await writeTeam(root, { name: 't-symlink' })
    await rm(join(teamDir, 'experts', 'lead.md')) // POSIX symlink() refuses to replace an existing file
    await symlink(outside, join(teamDir, 'experts', 'lead.md'))
    await assert.rejects(
      () => validateTeam(teamDir, WORKFLOWS),
      (error) => error.code === 'INVALID_TEAM' && error.message.includes('escapes'),
    )
  })
  it('escalation referencing unknown expert', () =>
    expectInvalid({ name: 't-esc404', escalations: [{ from: 'ghost', to: 'lead', when: 'x', priority: 'P1' }] }, (m) => m.includes('unknown expert')))
  it('self-escalation rejected', () =>
    expectInvalid({ name: 't-selfesc', escalations: [{ from: 'lead', to: 'lead', when: 'x', priority: 'P1' }] }, (m) => m.includes('itself')))
  it('bad priority rejected', () =>
    expectInvalid({ name: 't-prio', escalations: [{ from: 'coder', to: 'lead', when: 'x', priority: 'P9' }] }, (m) => m.includes('priority')))
  it('unknown escalation key rejected', () =>
    expectInvalid({ name: 't-esckey', escalations: [{ from: 'coder', to: 'lead', when: 'x', priority: 'P1', ttl: 5 }] }, (m) => m.includes('unknown key')))
  it('bad reportLanguage rejected', () => expectInvalid({ name: 't-lang', reportLanguage: 'fr' }, (m) => m.includes('reportLanguage')))
  // ---- knowledge channel (M6 MCP) ----
  it('knowledge must be an object', () =>
    expectInvalid({ name: 't-kn', knowledge: 'mcp' }, (m) => m.includes('knowledge must be an object')))
  it('knowledge.mcp must be an object', () =>
    expectInvalid({ name: 't-knmcp', knowledge: { mcp: 'kb' } }, (m) => m.includes('knowledge.mcp must be an object')))
  it('unknown knowledge.mcp key rejected', () =>
    expectInvalid({ name: 't-mcpkey', knowledge: { mcp: { server: 'kb', extra: 1 } } }, (m) => m.includes('knowledge.mcp')))
  it('knowledge.mcp.server must match MCP server name rules', () =>
    expectInvalid({ name: 't-mcpsrv', knowledge: { mcp: { server: 'kb server' } } }, (m) => m.includes('mcp.server must be an MCP server name')))
  it('blank knowledge.mcp.server rejected', () =>
    expectInvalid({ name: 't-mcpblank', knowledge: { mcp: { server: '   ' } } }, (m) => m.includes('mcp.server must be an MCP server name')))

  // ---- knowledge.notes (库内实况数据文件，2026-12-28 从 compose.js 常量迁来) ----
  // 文本要**逐字**拼进装配段落中间，所以这里的约束与卡片同源：单行、无竖线、无 4+ 反引号围栏。
  // 拼错的键、坏路径、坏分节都必须 fail loud 且一次定位到字段——静默跳过等于把假阴性送回正文。
  const NOTES_OK = '## 检索实况\n库内没有叫「月报」的文件。\n\n## 采集手册短式\n文件名与正文都不含「月报」二字\n'
  const FENCE4 = '`'.repeat(4)

  // `notes` 传 undefined = 整条 notes 不声明；传字符串 = 按声明走（含坏值，交给断言）。
  async function notesTeam(name, notes, file = NOTES_OK, knowledge) {
    return writeTeam(root, {
      name,
      knowledge: knowledge ?? { mcp: { server: 'njcb-kb' }, ...(notes === undefined ? {} : { notes }) },
    }, file === null ? {} : { 'KB-NOTES.md': file })
  }
  async function expectNotesError(teamDir, code, matcher) {
    await assert.rejects(
      () => validateTeam(teamDir, WORKFLOWS),
      (error) => error.code === code && error.message.includes('knowledge.notes') && (!matcher || matcher(error.message)),
    )
  }
  /** 写一个 notes 变体团队，断言它按 code 报错。 */
  async function notesFails(name, notes, file, matcher, code = 'INVALID_TEAM') {
    await expectNotesError(await notesTeam(name, notes, file), code, matcher)
  }

  it('notes 未知键（拼写保护）', () =>
    expectInvalid({ name: 't-notekey', knowledge: { mcp: { server: 'kb' }, note: 'KB-NOTES.md' } }, (m) => m.includes('unknown key')))
  it('notes 非字符串', () => notesFails('t-notetype', 7, undefined, (m) => m.includes('must be a non-empty relative path')))
  it('notes 空白串', () => notesFails('t-noteblank', '   ', undefined, (m) => m.includes('must be a non-empty relative path')))
  it('只声明 notes、没声明 mcp.server → 要求补齐通道声明', async () => {
    await expectNotesError(
      await notesTeam('t-notenomcp', undefined, NOTES_OK, { notes: 'KB-NOTES.md' }),
      'INVALID_TEAM',
      (m) => m.includes('requires knowledge.mcp.server'),
    )
  })
  it('notes 路径逃逸出团队目录', () => notesFails('t-noteescape', '../KB-NOTES.md', undefined, (m) => m.includes('escape')))
  it('notes 文件缺失 → KB_NOTES_READ_FAILED（不是静默跳过）', () =>
    notesFails('t-notemissing', 'KB-NOTES.md', null, (m) => m.includes('not found'), 'KB_NOTES_READ_FAILED'))
  it('notes 指向目录而非文件 → KB_NOTES_READ_FAILED', async () => {
    const teamDir = await notesTeam('t-notedir', 'KB-NOTES.md', null)
    await mkdir(join(teamDir, 'KB-NOTES.md'), { recursive: true })
    await expectNotesError(teamDir, 'KB_NOTES_READ_FAILED', (m) => m.includes('not a regular file'))
  })
  it('缺分节', () => notesFails('t-notes-missing-sec', 'KB-NOTES.md', '## 检索实况\n只有上半段。\n', (m) => m.includes('missing section "## 采集手册短式"')))
  it('未知分节', () => notesFails('t-notes-unknown-sec', 'KB-NOTES.md', NOTES_OK + '\n## 随手加的\n无意义\n', (m) => m.includes('unknown section')))
  it('重复分节', () => notesFails('t-notes-dup-sec', 'KB-NOTES.md', NOTES_OK + '\n## 检索实况\n又来一遍\n', (m) => m.includes('repeats section')))
  it('空分节', () => notesFails('t-notes-empty-sec', 'KB-NOTES.md', '## 检索实况\n\n## 采集手册短式\n短式\n', (m) => m.includes('is empty')))
  it('分节多行（拼进段落中间，必须单行）', () =>
    notesFails('t-notes-multiline', 'KB-NOTES.md', '## 检索实况\n第一行\n第二行\n\n## 采集手册短式\n短式\n', (m) => m.includes('must be a single line')))
  it('分节含竖线（破坏花名册表结构）', () =>
    notesFails('t-notes-pipe', 'KB-NOTES.md', '## 检索实况\n含 | 的文本\n\n## 采集手册短式\n短式\n', (m) => m.includes('contains "|"')))
  it('分节含 4+ 反引号围栏（破坏技能正文围栏）', () =>
    notesFails('t-notes-fence', 'KB-NOTES.md', `## 检索实况\n${FENCE4}围栏内文本\n\n## 采集手册短式\n短式\n`, (m) => m.includes('4+ backtick fence')))
  it('单节超 8KB', () =>
    notesFails('t-notes-bigsec', 'KB-NOTES.md', `## 检索实况\n${'汉'.repeat(3000)}\n\n## 采集手册短式\n短式\n`, (m) => m.includes('exceeds 8192 bytes')))
  it('整文件超 16KB', () =>
    notesFails('t-notes-bigfile', 'KB-NOTES.md', `## 检索实况\n${'汉'.repeat(3000)}\n\n## 采集手册短式\n${'字'.repeat(3000)}\n`, (m) => m.includes('exceeds 16384 bytes')))

  it('accepts knowledge.notes and freezes the parsed sections', async () => {
    const teamDir = await notesTeam('demo-notes-ok', 'KB-NOTES.md')
    const manifest = await validateTeam(teamDir, WORKFLOWS)
    assert.deepEqual(manifest.knowledge, { mcp: { server: 'njcb-kb' }, notes: 'KB-NOTES.md' })
    assert.ok(Object.isFrozen(manifest.knowledge))
    assert.deepEqual(manifest.kbNotes, { search: '库内没有叫「月报」的文件。', handbook: '文件名与正文都不含「月报」二字' })
    assert.ok(Object.isFrozen(manifest.kbNotes))
  })
  it('oversized card rejected', async () => {
    const teamDir = await writeTeam(root, { name: 't-bigcard' })
    await writeFile(join(teamDir, 'experts', 'lead.md'), 'x'.repeat(32 * 1024 + 1), 'utf8')
    await assert.rejects(() => validateTeam(teamDir, WORKFLOWS), (e) => e.code === 'INVALID_TEAM' && e.message.includes('bytes'))
  })
  it('invalid JSON fails with parse context', async () => {
    const teamDir = join(root, 't-badjson')
    await mkdir(join(teamDir, 'experts'), { recursive: true })
    await writeFile(join(teamDir, 'team.json'), '{not json', 'utf8')
    await assert.rejects(() => validateTeam(teamDir, WORKFLOWS), (e) => e.code === 'INVALID_TEAM' && e.message.includes('invalid JSON'))
  })
  it('missing team.json fails as TEAM_READ_FAILED', async () => {
    const teamDir = join(root, 't-nojson')
    await mkdir(teamDir, { recursive: true })
    await assert.rejects(() => validateTeam(teamDir, WORKFLOWS), (e) => e.code === 'TEAM_READ_FAILED')
  })

  // ---- adversarial-review regressions ----
  it('drive-prefixed card path rejected on every platform (win32 drive-relative escape)', async () => {
    const teamDir = join(root, 't-drive')
    await mkdir(join(teamDir, 'experts'), { recursive: true })
    await writeFile(
      join(teamDir, 'team.json'),
      JSON.stringify({ name: 't-drive', description: 'x', workflow: 'review', escalations: [], experts: [{ id: 'lead', role: 'coordinator', card: 'C:Windows/win.ini' }] }),
      'utf8',
    )
    await assert.rejects(
      () => validateTeam(teamDir, WORKFLOWS),
      (error) => error.code === 'INVALID_TEAM' && error.message.includes('drive prefix'),
    )
  })
  it('NUL byte in card path rejected', async () => {
    const teamDir = join(root, 't-nul')
    await mkdir(join(teamDir, 'experts'), { recursive: true })
    await writeFile(
      join(teamDir, 'team.json'),
      JSON.stringify({ name: 't-nul', description: 'x', workflow: 'review', escalations: [], experts: [{ id: 'lead', role: 'coordinator', card: 'experts/lea\0d.md' }] }),
      'utf8',
    )
    await assert.rejects(
      () => validateTeam(teamDir, WORKFLOWS),
      (error) => error.code === 'INVALID_TEAM' && error.message.includes('NUL'),
    )
  })
  it('oversized TEAM.md fails loud instead of being silently dropped', async () => {
    const teamDir = await writeTeam(root, { name: 't-bigprose' }, { 'TEAM.md': 'x'.repeat(64 * 1024 + 1) })
    await assert.rejects(
      () => validateTeam(teamDir, WORKFLOWS),
      (error) => error.code === 'INVALID_TEAM' && error.message.includes('TEAM.md exceeds'),
    )
  })
  for (const [field, build] of [
    ['description', (v) => ({ description: v })],
    ['whenToUse', (v) => ({ whenToUse: v })],
  ]) {
    it(`${field} with newline or pipe rejected (markdown injection)`, async () => {
      for (const bad of ['line1\nline2 ## forged', 'before | after']) {
        const teamDir = await writeTeam(root, { name: `t-inj-${field}`, ...build(bad) })
        await assert.rejects(
          () => validateTeam(teamDir, WORKFLOWS),
          (error) => error.code === 'INVALID_TEAM' && error.message.includes(field),
        )
      }
    })
  }
  it('displayName accepted and trimmed', async () => {
    const teamDir = await writeTeam(root, { name: 't-dn-ok', displayName: '  数字银行管理部  ' })
    const manifest = await validateTeam(teamDir, WORKFLOWS)
    assert.equal(manifest.displayName, '数字银行管理部')
  })
  it('displayName absent stays absent', async () => {
    const teamDir = await writeTeam(root, { name: 't-dn-none' })
    const manifest = await validateTeam(teamDir, WORKFLOWS)
    assert.equal(manifest.displayName, undefined)
  })
  it('displayName empty or non-string rejected', async () => {
    await expectInvalid({ name: 't-dn-empty', displayName: '   ' }, (m) => m.includes('displayName'))
    await expectInvalid({ name: 't-dn-num', displayName: 123 }, (m) => m.includes('displayName'))
  })
  it('displayName with newline or pipe rejected (injection)', () =>
    expectInvalid({ name: 't-dn-inj', displayName: 'a\n| forged |' }, (m) => m.includes('displayName')))
  it('displayName over 100 chars rejected', () =>
    expectInvalid({ name: 't-dn-long', displayName: '字'.repeat(101) }, (m) => m.includes('displayName exceeds')))
  it('escalation when with pipe rejected (table injection)', () =>
    expectInvalid({ name: 't-escpipe', escalations: [{ from: 'coder', to: 'lead', when: 'SQL | NoSQL', priority: 'P1' }] }, (m) => m.includes('escalations[0].when')))
  it('modelHint with newline rejected (roster injection)', () =>
    expectInvalid(
      { name: 't-hintnl', experts: [{ id: 'lead', role: 'coordinator', card: 'experts/lead.md', modelHint: 'flash\n| forged | row |' }] },
      (m) => m.includes('modelHint'),
    ))
  it('card containing a 4+ backtick fence line rejected (skill-body fence break)', async () => {
    const teamDir = await writeTeam(root, { name: 't-fence' }, { 'experts/lead.md': 'ok\n````\nbroken\n' })
    // writeTeam writes BASE cards first; overwrite lead's card with the fence content
    await writeFile(join(teamDir, 'experts', 'lead.md'), 'ok\n````markdown\nbroken\n', 'utf8')
    await assert.rejects(
      () => validateTeam(teamDir, WORKFLOWS),
      (error) => error.code === 'INVALID_TEAM' && error.message.includes('backtick'),
    )
  })
})
