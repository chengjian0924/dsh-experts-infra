import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  composeCollectorSkill,
  composeCoordinatorSkill,
  composeExpertDirectSkill,
  composePersonaSkill,
  composeTeamSkill,
  readWorkflowTemplate,
} from '../src/compose.js'
import { validateTeam } from '../src/manifest.js'
import { bundledTeamsDir } from '../src/paths.js'
import { join } from 'node:path'

const WORKFLOWS = { availableWorkflows: ['review', 'advice'] }

async function bundledTeamManifest() {
  return validateTeam(join(bundledTeamsDir(), 'njcb-digital-banking'), WORKFLOWS)
}

/** Every body is composed from the same resolved config the plugin injects. */
const OPTS = {
  wikiSink: 'mnemon',
  wikiReadEnabled: true,
  wikiMemoryStore: 'experts-wiki',
  collectorEnabled: true,
  kbMemoryStore: 'experts-kb',
  collectorStateStore: 'experts-kb-state',
  collectorMinProbeHours: 6,
  collectorRecollectWeeks: 8,
}

async function bodies(manifest, workflow = 'advice') {
  const template = await readWorkflowTemplate(workflow)
  return {
    team: composeTeamSkill(manifest, template, OPTS),
    coordinator: composeCoordinatorSkill(manifest, template, OPTS),
    persona: composePersonaSkill(manifest, template, 'ai-innovation', OPTS),
    collector: composeCollectorSkill(manifest, OPTS),
    direct: composeExpertDirectSkill(manifest, template, 'ai-innovation', OPTS),
  }
}

describe('advice workflow template', () => {
  it('declares the four sections and the placeholders each one needs', async () => {
    const text = await readWorkflowTemplate('advice')
    for (const section of ['ENTRY', 'COORDINATOR', 'EXPERT', 'SINGLE']) {
      assert.ok(
        text.includes(`<!-- BEGIN ${section} -->`) && text.includes(`<!-- END ${section} -->`),
        `advice.md lost the ${section} section`,
      )
    }
    for (const key of [
      '{{TEAM_NAME}}',
      '{{COORDINATOR_ID}}',
      '{{COORDINATOR_SKILL}}',
      '{{DISPATCH_CONTRACT}}',
      '{{ENTRY_POLICY}}',
      '{{FINDINGS_SCHEMA}}',
      '{{KNOWLEDGE_POLICY}}',
      '{{WIKI_READ_POLICY}}',
      '{{EXPERT_ID}}',
      '{{EXPERT_TITLE}}',
      '{{HISTORY_POLICY}}',
      '{{REPORT_LANGUAGE}}',
    ]) {
      assert.ok(text.includes(key), `advice.md lost ${key}`)
    }
    assert.ok(!text.includes('{{SPECIALIST_COUNT}}'), 'specialist-count placeholder must not return (single-expert teams)')
    assert.ok(!text.includes('{{COLLECTOR_POLICY}}'), 'the collector handbook is a body of its own now, not a lead-side slot')
  })

  it('is selectable: bundled team validates against review+advice workflow list', async () => {
    const manifest = await bundledTeamManifest()
    assert.equal(manifest.workflow, 'advice')
  })

  it('composes a 团长件 that carries the protocol but no persona card', async () => {
    const manifest = await bundledTeamManifest()
    const { team } = await bodies(manifest)
    assert.ok(team.includes('# 专家团：njcb-digital-banking'))
    assert.ok(team.includes('## 合规立场（先读）'))
    for (const step of ['## 第 0 步：入口必做', '## 第 1 步：请总经理研判', '## 第 2 步：按清单派遣专家', '## 第 3 步：回传总经理定稿', '## 第 4 步：转发']) {
      assert.ok(team.includes(step), `团长件 lost ${step}`)
    }
    assert.ok(team.includes('## 花名册') && team.includes('## 升级路由矩阵') && team.includes('## 团队约定（TEAM.md）'))
    // 规则 3：按需装载 —— 团长件只给装载坐标（人设件名 + 卡片路径），不给正文
    assert.ok(team.includes('specialist-njcb-digital-banking-ai-innovation'), 'roster must name the persona body')
    assert.ok(team.includes('coordinator-njcb-digital-banking-director'), 'roster must name the coordinator body')
    assert.ok(!/^##\s*专家：/m.test(team), 'no persona card may be inlined into the 团长件')
    assert.ok(!team.includes('## 人设卡'), 'no persona section in the 团长件')
    assert.ok(!/\{\{[A-Z_]+\}\}/.test(team), 'unresolved placeholders remain')
  })

  it('the other four bodies each stay inside their own boundary', async () => {
    const manifest = await bundledTeamManifest()
    const { coordinator, persona, collector, direct } = await bodies(manifest)

    // 总经理件：本人卡 + 研判/定稿协议，不含其他专家人设，也不含入口协议
    assert.ok(coordinator.includes('# 专家团：njcb-digital-banking · 总经理：'))
    assert.ok(coordinator.includes('## 派遣清单的回传形状') && coordinator.includes('"experts"'))
    assert.ok(!/^##\s*专家：(?:综合管理部经理|数据架构经理)/m.test(coordinator), 'coordinator body must not carry member cards')
    assert.ok(!coordinator.includes('## 第 2 步：按清单派遣专家'), 'coordinator body must not carry the entry protocol')

    // 人设件：只有这一位 + 输出契约
    assert.ok(persona.includes('# 专家人设：人工智能创新部经理（ai-innovation）'))
    assert.ok(persona.includes('## 回传契约') && persona.includes('"suggestions"'), '人设件必须自带输出契约')
    assert.ok(!persona.includes('## 花名册'), 'a persona body carries no roster')
    assert.ok(!persona.includes('## 第 1 步'), 'a persona body carries no entry protocol')

    // 采集件：作业手册，不含专家人设与派遣协议
    assert.ok(collector.includes('# 知识库采集作业手册 · njcb-digital-banking'))
    assert.ok(!collector.includes('## 派遣清单的回传形状'))

    // 单专家正文：这位专家 + 单专家规则，不派遣团队
    assert.ok(direct.includes('# 专家团：njcb-digital-banking · 单专家：人工智能创新部经理'))
    assert.ok(direct.includes('## 本档规则'))
    assert.ok(!direct.includes('## 第 1 步：请总经理研判'), '单专家正文不得带团流程')
    for (const body of [coordinator, persona, collector, direct]) {
      assert.ok(!/\{\{[A-Z_]+\}\}/.test(String(body)), 'unresolved placeholders remain')
    }
  })

  it('review template remains loadable and composable (regression)', async () => {
    const manifest = await bundledTeamManifest()
    const { team, persona } = await bodies(manifest, 'review')
    assert.ok(team.includes('## 安全立场（先读）'))
    assert.ok(team.includes('## 第 2 步：按清单派遣专家'))
    assert.ok(persona.includes('## 安全立场'))
    assert.ok(!/\{\{[A-Z_]+\}\}/.test(team) && !/\{\{[A-Z_]+\}\}/.test(persona))
  })
})

describe('advice knowledge policy (M6)', () => {
  it('template keeps the knowledge policy as a read-channel slot in COORDINATOR', async () => {
    const text = await readWorkflowTemplate('advice')
    const coordinator = text.split('<!-- BEGIN COORDINATOR -->')[1].split('<!-- END COORDINATOR -->')[0]
    assert.ok(coordinator.includes('{{KNOWLEDGE_POLICY}}'), 'coordinator section lost its knowledge slot')
    assert.ok(coordinator.includes('{{WIKI_READ_POLICY}}'), 'coordinator section lost its read slot')
    const expert = text.split('<!-- BEGIN EXPERT -->')[1].split('<!-- END EXPERT -->')[0]
    assert.ok(expert.includes('{{KNOWLEDGE_POLICY}}') && expert.includes('{{HISTORY_POLICY}}'))
  })

  it('njcb team declares the kb MCP channel (team.json knowledge.mcp.server) in the composed bodies', async () => {
    const manifest = await bundledTeamManifest()
    const { coordinator, persona } = await bodies(manifest)
    assert.match(coordinator, /\*\*知识通道\*\*/)
    assert.ok(coordinator.includes('mcp__kb__'))
    assert.ok(persona.includes('**知识通道**'), 'a dispatched expert must be told what it may verify')
  })

  it('teams without a knowledge channel get the absent-policy line', async () => {
    const manifest = await bundledTeamManifest()
    const bare = { ...manifest, knowledge: undefined }
    const template = await readWorkflowTemplate('advice')
    const coordinator = composeCoordinatorSkill(bare, template, OPTS)
    assert.match(coordinator, /\*\*知识通道\*\*：本团队未声明知识库通道/)
    assert.ok(composePersonaSkill(bare, template, 'ai-innovation', OPTS).includes('本团队未接知识库通道'))
  })

  it('collector bodies disappear when the sink or the switch is off', async () => {
    const manifest = await bundledTeamManifest()
    assert.equal(composeCollectorSkill(manifest, { ...OPTS, collectorEnabled: false }), null)
    assert.equal(composeCollectorSkill(manifest, { ...OPTS, wikiSink: 'file' }), null)
    const team = composeTeamSkill(manifest, await readWorkflowTemplate('advice'), { ...OPTS, collectorEnabled: false })
    assert.ok(!team.includes('collector-njcb-digital-banking'), 'off state must not advertise the collector part')
    assert.ok(!/\{\{[A-Z_]+\}\}/.test(team))
  })
})

describe('composeTeamSkill render guard', () => {
  it('fails loud when a template carries a placeholder the engine does not provide', () => {
    assert.throws(
      () => composeTeamSkillTeam('you are {{COORDINATOR_ID}} of {{TEAM_NAME}}, ghost {{EXPERT_NAME}}'),
      (error) => error.code === 'TEMPLATE_MISSING' && error.message.includes('EXPERT_NAME'),
    )
  })

  it('fails loud when a section marker is missing (never silently drops a stage)', () => {
    assert.throws(
      () => composeTeamSkill({ ...syntheticManifest(), teamDir: 't' }, 'no markers at all'),
      (error) => error.code === 'TEMPLATE_MISSING' && error.message.includes('ENTRY'),
    )
  })
})

// minimal synthetic manifest for the guard test (no disk team needed)
function syntheticManifest() {
  return {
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
}

function composeTeamSkillTeam(body) {
  const manifest = syntheticManifest()
  // readWorkflowTemplate is disk-based; composeTeamSkill accepts the raw text, so
  // feed a sectioned template with an unknown placeholder.
  return composeTeamSkill(
    { ...manifest, teamDir: 't' },
    `<!-- BEGIN ENTRY -->\nyou are {{COORDINATOR_ID}} of {{TEAM_NAME}}, ghost {{EXPERT_NAME}}\n<!-- END ENTRY -->\n<!-- BEGIN COORDINATOR -->\nx\n<!-- END COORDINATOR -->\n<!-- BEGIN EXPERT -->\nx\n<!-- END EXPERT -->\n<!-- BEGIN SINGLE -->\nx\n<!-- END SINGLE -->`,
  )
}
