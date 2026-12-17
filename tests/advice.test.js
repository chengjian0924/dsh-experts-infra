import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { composeTeamSkill, readWorkflowTemplate } from '../src/compose.js'
import { validateTeam } from '../src/manifest.js'
import { bundledTeamsDir } from '../src/paths.js'
import { join } from 'node:path'

const WORKFLOWS = { availableWorkflows: ['review', 'advice'] }

async function bundledTeamManifest() {
  return validateTeam(join(bundledTeamsDir(), 'njcb-digital-banking'), WORKFLOWS)
}

describe('advice workflow template', () => {
  it('loads and declares all engine placeholders ({{SPECIALIST_COUNT}} removed on purpose)', async () => {
    const text = await readWorkflowTemplate('advice')
    for (const key of ['{{TEAM_NAME}}', '{{COORDINATOR_ID}}', '{{FINDINGS_SCHEMA}}', '{{REPORT_LANGUAGE}}', '{{WIKI_READ_POLICY}}', '{{KNOWLEDGE_POLICY}}']) {
      assert.ok(text.includes(key), `advice.md lost ${key}`)
    }
    assert.ok(!text.includes('{{SPECIALIST_COUNT}}'), 'specialist-count placeholder must not return (single-expert teams)')
  })

  it('is selectable: bundled team validates against review+advice workflow list', async () => {
    const manifest = await bundledTeamManifest()
    assert.equal(manifest.workflow, 'advice')
  })

  it('composes a full body with advice-specific sections', async () => {
    const manifest = await bundledTeamManifest()
    const body = composeTeamSkill(manifest, await readWorkflowTemplate('advice'))
    assert.ok(body.includes('# 专家团：njcb-digital-banking'))
    assert.ok(body.includes('的建议工作流'))
    assert.ok(body.includes('## 合规立场（先读）'))
    assert.ok(body.includes('## 阶段 2：Lead 读料'))
    assert.ok(body.includes('## 阶段 5：综合（Lead 执行）'))
    assert.ok(body.includes('不得虚构子专家'))
    assert.ok(body.includes('```json'))
    assert.ok(!/\{\{[A-Z_]+\}\}/.test(body), 'unresolved placeholders remain')
  })

  it('review template remains loadable and composable (regression)', async () => {
    const manifest = await bundledTeamManifest()
    const body = composeTeamSkill(manifest, await readWorkflowTemplate('review'))
    assert.ok(body.includes('## 阶段 2：Lead 准备'))
    assert.ok(!/\{\{[A-Z_]+\}\}/.test(body))
  })
})

describe('advice knowledge policy (M6)', () => {
  it('template keeps the knowledge policy as stage-2 list item 2', async () => {
    const text = await readWorkflowTemplate('advice')
    assert.ok(text.includes('2. {{KNOWLEDGE_POLICY}}'))
  })

  it('njcb team declares the njcb-kb MCP channel in the composed body', async () => {
    const manifest = await bundledTeamManifest()
    const body = composeTeamSkill(manifest, await readWorkflowTemplate('advice'))
    assert.match(body, /2\. \*\*知识库（MCP）\*\*/)
    assert.ok(body.includes('mcp__njcb-kb__'))
  })

  it('teams without a knowledge channel get the absent-policy line', async () => {
    const manifest = await bundledTeamManifest()
    const bare = { ...manifest, knowledge: undefined }
    const body = composeTeamSkill(bare, await readWorkflowTemplate('advice'))
    assert.match(body, /2\. \*\*知识库\*\*：本团队未声明知识库通道/)
  })
})

describe('composeTeamSkill render guard', () => {
  it('fails loud when a template carries a placeholder the engine does not provide', () => {
    const varsOnly = { TEAM_NAME: 't', COORDINATOR_ID: 'c', FINDINGS_SCHEMA: '{}', REPORT_LANGUAGE: 'zh' }
    assert.throws(
      () => composeTeamSkillTeam(varsOnly),
      (error) => error.code === 'TEMPLATE_MISSING' && error.message.includes('EXPERT_NAME'),
    )
  })
})

// minimal synthetic manifest for the guard test (no disk team needed)
function composeTeamSkillTeam(vars) {
  const manifest = {
    name: 'guard-team',
    description: 'x',
    whenToUse: undefined,
    workflow: 'synthetic',
    reportLanguage: 'zh',
    experts: [{ id: 'c', role: 'coordinator', card: 'experts/c.md' }],
    escalations: [],
    teamProse: '',
    cards: new Map([['c', '# card']]),
  }
  // readWorkflowTemplate is disk-based; composeTeamSkill accepts the raw text,
  // so feed a template with an unknown placeholder directly.
  return composeTeamSkill(manifest, 'you are {{COORDINATOR_ID}} of {{TEAM_NAME}}, schema {{FINDINGS_SCHEMA}}, lang {{REPORT_LANGUAGE}}, ghost {{EXPERT_NAME}}')
}
