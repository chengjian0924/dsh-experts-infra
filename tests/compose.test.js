import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { composeTeamSkill, FINDINGS_SCHEMA, ADVICE_SCHEMA, readWorkflowTemplate } from '../src/compose.js'
import { validateTeam } from '../src/manifest.js'
import { bundledTeamsDir } from '../src/paths.js'
import { join } from 'node:path'

const WORKFLOWS = { availableWorkflows: ['review', 'advice'] }

async function bundledNjcbTeamManifest() {
  return validateTeam(join(bundledTeamsDir(), 'njcb-digital-banking'), WORKFLOWS)
}

describe('FINDINGS_SCHEMA', () => {
  it('uses only the conservative JSON Schema subset', () => {
    const ALLOWED = new Set(['type', 'properties', 'items', 'required', 'additionalProperties', 'enum'])
    function walkSchema(node) {
      for (const [key, value] of Object.entries(node)) {
        assert.ok(ALLOWED.has(key), `unexpected schema keyword "${key}"`)
        if (key === 'properties') {
          for (const child of Object.values(value)) walkSchema(child)
        } else if (key === 'items') {
          walkSchema(value)
        } else if (key === 'required' || key === 'enum') {
          for (const item of value) assert.ok(['string', 'number', 'boolean'].includes(typeof item), `${key} must hold scalars`)
        }
      }
    }
    walkSchema(FINDINGS_SCHEMA)
    assert.equal(FINDINGS_SCHEMA.type, 'object') // object-rooted
  })
})

describe('composeTeamSkill (bundled njcb-digital-banking)', () => {
  it('body contains all five mandatory sections and no unresolved placeholders', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const template = await readWorkflowTemplate(manifest.workflow)
    const body = composeTeamSkill(manifest, template)
    assert.ok(body.includes('# 专家团：njcb-digital-banking'))
    assert.ok(body.includes('## 花名册'))
    assert.ok(body.includes('## 专家人设卡（由 lead 在 prompt 中全文注入）'))
    assert.ok(body.includes('### 专家人设卡：director'))
    assert.ok(body.includes('## 升级路由矩阵'))
    assert.ok(body.includes('## 工作流'))
    assert.ok(body.includes('## 团队约定（TEAM.md）'))
    assert.ok(!/\{\{[A-Z_]+\}\}/.test(body), 'unresolved placeholders remain')
  })

  it('uses lead-first dynamic dispatch instead of direct main-agent coordination', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const body = composeTeamSkill(manifest, await readWorkflowTemplate(manifest.workflow))
    assert.ok(body.includes('## 阶段 1：启动 Lead'))
    assert.ok(body.includes('真正的 lead subagent'))
    assert.ok(body.includes('只为确实相关的 specialist 创建 child'))
    assert.ok(body.includes('list_agents'))
    assert.ok(body.includes('send_message'))
    assert.ok(body.includes('完成前必须调用 `report`'))
    assert.ok(!body.includes('即当前主代理扮演的调度角色，不单独派遣'))
  })

  it('inlines every persona card inside four-backtick fences', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const body = composeTeamSkill(manifest, await readWorkflowTemplate(manifest.workflow))
    for (const expert of manifest.experts) {
      const card = manifest.cards.get(expert.id).trim()
      assert.ok(body.includes(card), `card of ${expert.id} not inlined verbatim`)
    }
    const fences = body.match(/````markdown\n/g) ?? []
    assert.equal(fences.length, manifest.experts.length)
  })

  it('template placeholders are all consumed by the composer', async () => {
    const template = await readWorkflowTemplate('review')
    for (const key of ['{{TEAM_NAME}}', '{{COORDINATOR_ID}}', '{{FINDINGS_SCHEMA}}', '{{REPORT_LANGUAGE}}', '{{KNOWLEDGE_POLICY}}']) {
      assert.ok(template.includes(key), `template lost placeholder ${key}`)
    }
  })

  it('escalation matrix renders rows for every declared escalation', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const body = composeTeamSkill(manifest, await readWorkflowTemplate(manifest.workflow))
    for (const esc of manifest.escalations) {
      assert.ok(body.includes(`| ${esc.from} | ${esc.to} |`))
    }
  })

  it('embeds the ADVICE schema for the advice-workflow team', async () => {
    const manifest = await bundledNjcbTeamManifest() // workflow: advice
    const body = composeTeamSkill(manifest, await readWorkflowTemplate('advice'))
    const match = body.match(/```json\n(\{[\s\S]*?\n\})\n```/)
    assert.notEqual(match, null)
    assert.deepEqual(JSON.parse(match[1]), ADVICE_SCHEMA)
  })

  it('wiki read policy toggles with options.wikiReadEnabled', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const template = await readWorkflowTemplate('advice')
    const on = composeTeamSkill(manifest, template, { wikiReadEnabled: true })
    assert.match(on, /较新条目优先/)
    assert.match(on, /注明条目日期/)
    const off = composeTeamSkill(manifest, template, { wikiReadEnabled: false })
    assert.match(off, /Wiki 知识库当前已停用/)
    assert.match(off, /一律忽略其内容/)
    assert.doesNotMatch(off, /较新条目优先/)
    // default (no options) stays on
    assert.match(composeTeamSkill(manifest, template), /较新条目优先/)
  })

  it('wiki read policy switches to mnemon recall when wikiSink=mnemon (P2)', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const template = await readWorkflowTemplate('advice')
    const on = composeTeamSkill(manifest, template, { wikiReadEnabled: true, wikiSink: 'mnemon', wikiMemoryStore: 'default' })
    assert.match(on, /mnemon_recall/)
    assert.match(on, /\["default"\]/)
    assert.match(on, /createdAt/)
    assert.match(on, /较新条目优先/)
    assert.match(on, /记忆召回通道不可用/)
    assert.doesNotMatch(on, /材料中出现 wiki 知识库文件/) // file-based wording is gone
    const off = composeTeamSkill(manifest, template, { wikiReadEnabled: false, wikiSink: 'mnemon', wikiMemoryStore: 'default' })
    assert.match(off, /Wiki 知识库当前已停用/)
    assert.match(off, /记忆召回类工具/)
    assert.doesNotMatch(off, /createdAt/)
    assert.doesNotMatch(off, /limit\W*3–6/)
  })

  it('mnemon recall policy degrades to unpinned recall for unsafe or missing store ids', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const template = await readWorkflowTemplate('advice')
    for (const wikiMemoryStore of ['bad store!', undefined]) {
      const body = composeTeamSkill(manifest, template, { wikiReadEnabled: true, wikiSink: 'mnemon', wikiMemoryStore })
      assert.match(body, /省略 `memoryBodyIds`/)
      assert.doesNotMatch(body, /memoryBodyIds\W*传/)
    }
    const poisoned = composeTeamSkill(manifest, template, { wikiReadEnabled: true, wikiSink: 'mnemon', wikiMemoryStore: 'a|b' })
    assert.doesNotMatch(poisoned, /a\|b/) // untrusted id never lands in the body
  })

  it('still embeds the FINDINGS schema through the review template (compat)', async () => {
    // 生产路径 template 与 manifest.workflow 始终配对；此处用 review workflow 的清单模拟旧团队
    const adviceManifest = await bundledNjcbTeamManifest()
    const manifest = Object.freeze({ ...adviceManifest, workflow: 'review' })
    const body = composeTeamSkill(manifest, await readWorkflowTemplate('review'))
    const match = body.match(/```json\n(\{[\s\S]*?\n\})\n```/)
    assert.notEqual(match, null)
    assert.deepEqual(JSON.parse(match[1]), FINDINGS_SCHEMA)
  })
})

describe('readWorkflowTemplate', () => {
  it('fails loud with TEMPLATE_MISSING for an unknown workflow', async () => {
    await assert.rejects(
      () => readWorkflowTemplate('nope'),
      (error) => error.code === 'TEMPLATE_MISSING',
    )
  })
})

describe('knowledge channel policy (M6)', () => {
  it('declared server renders the MCP channel as advice stage-2 item 2, single line', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const body = composeTeamSkill(manifest, await readWorkflowTemplate('advice'))
    const line = body.split('\n').find((l) => l.includes('知识库（MCP）'))
    assert.ok(line !== undefined, 'knowledge policy line missing')
    assert.ok(line.startsWith('2. '), 'policy must be advice stage-2 list item 2')
    assert.ok(line.includes('`mcp__njcb-kb__<tool>`'))
    assert.ok(line.includes('知识库通道不可用'), 'unavailability must map to a blocker, not silence')
  })

  it('declared server renders as review stage-2 item 3', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const body = composeTeamSkill({ ...manifest, workflow: 'review' }, await readWorkflowTemplate('review'))
    const line = body.split('\n').find((l) => l.includes('知识库（MCP）'))
    assert.ok(line !== undefined)
    assert.ok(line.startsWith('3. '), 'policy must be review stage-2 list item 3')
  })

  it('absent knowledge renders the absent-policy line at the same slot', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const bare = { ...manifest, knowledge: undefined }
    const body = composeTeamSkill(bare, await readWorkflowTemplate('advice'))
    const line = body.split('\n').find((l) => l.includes('未声明知识库通道'))
    assert.ok(line !== undefined)
    assert.ok(line.startsWith('2. '))
  })
})
