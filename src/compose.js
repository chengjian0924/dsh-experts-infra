/**
 * Skill body composition: engine workflow template + team roster + inlined
 * prompt persona cards + escalation matrix + optional team prose.
 *
 * Cards are INLINED (not referenced by path) because user/bundled team
 * directories sit outside the agent workspace and may not be readable by the
 * model's file tools. Fences use four backticks so cards containing triple
 * fences stay intact.
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pluginError } from './errors.js'
import { templatesDir } from './paths.js'

/**
 * Findings output schema handed to each specialist's subagent call. Kept to a
 * conservative JSON Schema subset (type/properties/items/required/
 * additionalProperties/enum) that in-process subagent providers accept.
 */
export const FINDINGS_SCHEMA = Object.freeze({
  type: 'object',
  required: ['scores', 'findings', 'blockers'],
  additionalProperties: false,
  properties: {
    scores: {
      type: 'array',
      items: {
        type: 'object',
        required: ['dimension', 'value', 'evidence'],
        additionalProperties: false,
        properties: {
          dimension: { type: 'string' },
          value: { type: 'number' },
          evidence: { type: 'string' },
        },
      },
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'severity', 'title', 'evidence', 'recommendation'],
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          severity: { type: 'string', enum: ['P0', 'P1', 'P2'] },
          title: { type: 'string' },
          evidence: { type: 'string' },
          files: { type: 'array', items: { type: 'string' } },
          recommendation: { type: 'string' },
        },
      },
    },
    blockers: { type: 'array', items: { type: 'string' } },
  },
})

/**
 * Advice-workflow output schema: material-led consulting instead of
 * review's score matrix. Same conservative JSON Schema subset constraint
 * as {@link FINDINGS_SCHEMA} (in-process subagent providers accept it).
 */
export const ADVICE_SCHEMA = Object.freeze({
  type: 'object',
  required: ['material_summary', 'suggestions', 'risks', 'todos', 'blockers'],
  additionalProperties: false,
  properties: {
    material_summary: {
      type: 'array',
      items: {
        type: 'object',
        required: ['material', 'kind', 'gist'],
        additionalProperties: false,
        properties: {
          material: { type: 'string' },
          kind: { type: 'string', enum: ['file', 'image', 'pasted', 'other'] },
          gist: { type: 'string' },
        },
      },
    },
    suggestions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'priority', 'title', 'rationale', 'basis', 'change'],
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          priority: { type: 'string', enum: ['P0', 'P1', 'P2'] },
          title: { type: 'string' },
          rationale: { type: 'string' },
          basis: { type: 'string' },
          change: { type: 'string' },
        },
      },
    },
    risks: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'risk', 'impact', 'mitigation'],
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          risk: { type: 'string' },
          impact: { type: 'string' },
          mitigation: { type: 'string' },
          unverified: { type: 'boolean' },
        },
      },
    },
    todos: { type: 'array', items: { type: 'string' } },
    blockers: { type: 'array', items: { type: 'string' } },
  },
})

/** Schema selected per workflow; unknown workflows keep the review contract. */
const SCHEMA_BY_WORKFLOW = { review: FINDINGS_SCHEMA, advice: ADVICE_SCHEMA }

/** Read one workflow template by name from the package templates directory. */
export async function readWorkflowTemplate(workflow) {
  const path = join(templatesDir(), `${workflow}.md`)
  let template
  try {
    template = await readFile(path, 'utf8')
  } catch (cause) {
    throw pluginError(`dsh-experts: workflow template missing: ${path}`, 'TEMPLATE_MISSING', { path, cause })
  }
  return template
}

function renderTemplate(template, vars, templateName) {
  const missing = new Set()
  const rendered = template.replace(/\{\{([A-Z_]+)\}\}/g, (whole, key) => {
    if (!Object.prototype.hasOwnProperty.call(vars, key)) {
      missing.add(key)
      return whole
    }
    return String(vars[key])
  })
  if (missing.size > 0) {
    throw pluginError(
      `dsh-experts: template ${templateName}.md references unknown placeholders: ${[...missing].sort().join(', ')}`,
      'TEMPLATE_MISSING',
    )
  }
  if (/\{\{[A-Z_]+\}\}/.test(rendered)) {
    throw pluginError(
      `dsh-experts: template ${templateName}.md still contains unresolved placeholders after substitution`,
      'DISCOVERY_FAILED',
    )
  }
  return rendered
}

function rosterTable(manifest) {
  const rows = manifest.experts.map((expert) => {
    const role = expert.role === 'coordinator' ? 'coordinator（不参与评分派遣）' : 'specialist'
    const hint = expert.modelHint === undefined ? '—' : expert.modelHint
    return `| ${expert.id} | ${role} | ${hint} |`
  })
  return ['| 专家 | 角色 | 模型提示 |', '|---|---|---|', ...rows].join('\n')
}

function escalationTable(manifest) {
  if (manifest.escalations.length === 0) return '_本团队未声明升级路由；发现跨域问题由协调者直接记录为发现。_'
  const rows = manifest.escalations.map((esc) => `| ${esc.from} | ${esc.to} | ${esc.when} | ${esc.priority} |`)
  return ['| 发现方 | 升级给 | 触发条件 | 优先级 |', '|---|---|---|---|', ...rows].join('\n')
}

function cardBlocks(manifest) {
  return manifest.experts
    .map((expert) => `### 专家人设卡：${expert.id}\n\n\`\`\`\`markdown\n${manifest.cards.get(expert.id).trim()}\n\`\`\`\``)
    .join('\n\n')
}

const WIKI_READ_ON = [
  '材料中出现 wiki 知识库文件（`wiki.md` 等由既往专家交互自动沉淀的总结）时，按**历史参考**而非本次结论对待，遵守三条：',
  '同一话题较新条目优先于较旧条目（按 `## ` 标题行的时间戳比较）；',
  '发现新旧结论冲突时，必须显式列出两个版本、各自日期与你采纳的口径（采纳较新 / 并存待复核），不得静默择一；',
  '引用时注明条目日期。',
].join('')

const WIKI_READ_OFF = [
  '**Wiki 知识库当前已停用（配置 wikiReadEnabled=false）**：材料中若出现 `wiki.md` 等既往交互沉淀的 wiki 文件，',
  '一律忽略其内容，不得引用、不得据其给出建议，也不得向用户转述其中结论；其余材料照常分析。',
].join('')

/** Compose the full skill body for one validated team manifest. */
export function composeTeamSkill(manifest, template, options = {}) {
  const coordinator = manifest.experts.find((expert) => expert.role === 'coordinator')
  const outputSchema = SCHEMA_BY_WORKFLOW[manifest.workflow] ?? FINDINGS_SCHEMA
  const workflow = renderTemplate(template, {
    TEAM_NAME: manifest.name,
    COORDINATOR_ID: coordinator.id,
    FINDINGS_SCHEMA: JSON.stringify(outputSchema, null, 2),
    REPORT_LANGUAGE: manifest.reportLanguage,
    WIKI_READ_POLICY: options.wikiReadEnabled === false ? WIKI_READ_OFF : WIKI_READ_ON,
  }, manifest.workflow)

  const sections = [
    `# 专家团：${manifest.name}`,
    '',
    manifest.description,
    '',
    manifest.whenToUse === undefined ? '' : `**何时使用**：${manifest.whenToUse}`,
    '',
    '## 花名册',
    '',
    rosterTable(manifest),
    '',
    '## 专家人设卡（由 lead 在 prompt 中全文注入）',
    '',
    cardBlocks(manifest),
    '',
    '## 升级路由矩阵',
    '',
    escalationTable(manifest),
    '',
    '## 工作流',
    '',
    workflow,
  ]
  if (manifest.teamProse.trim() !== '') {
    sections.push('', '## 团队约定（TEAM.md）', '', manifest.teamProse.trim())
  }
  return sections.join('\n')
}
