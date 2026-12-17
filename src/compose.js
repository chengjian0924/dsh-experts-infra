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

/** dsh-mnemon store ids are conservative slugs; anything else falls back to unpinned recall. */
const MEMORY_STORE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

/**
 * Read-side policy when the wiki lives in a dsh-mnemon memory space
 * (wikiSink=mnemon, P2). Rendered into the same {{WIKI_READ_POLICY}} slot.
 * Single-line by construction (list item context); the embedded store id is
 * charset-checked so config cannot forge markdown structure.
 */
function wikiRecallPolicy(store) {
  const scope = MEMORY_STORE_ID.test(store ?? '')
    ? `\`memoryBodyIds\` 传 \`["${store}"]\`（与写入端同一记忆空间）`
    : '省略 \`memoryBodyIds\`（搜索全部已固定活动空间）'
  return [
    `**Wiki 知识库（dsh-mnemon 记忆空间模式，wikiSink=mnemon）**：本部署的专家历史沉淀在记忆空间而非本地文件。lead 在综合与派遣前应调用 \`mnemon_recall\` 工具主动召回相关历史条目（query 用本次任务的关键词概括，${scope}，\`limit\` 3–6）：`,
    '召回条目按**历史参考**而非本次结论对待：同一话题较新条目优先（按条目 createdAt 比较）；新旧结论冲突时必须显式列出两个版本、各自日期与采纳口径（采纳较新 / 并存待复核），不得静默择一；引用时注明条目日期；',
    '召回的相关条目由 lead 蒸馏成「历史参考」段注入 specialist 派遣 prompt，specialist 不自行调用记忆工具；材料中若出现旧 `wiki.md` 文件，同样按历史参考处理（遗留路径）；',
    '召回工具不可用、空间不在本会话固定源或调用失败时不得静默跳过——在 blockers 中记录「记忆召回通道不可用」，依据本次材料完成，需历史核实的结论标注「需人工复核」。',
  ].join('')
}

const WIKI_RECALL_OFF = [
  '**Wiki 知识库当前已停用（配置 wikiReadEnabled=false，记忆空间模式 wikiSink=mnemon）**：',
  'lead 与专家子会话一律不得调用 mnemon 记忆召回类工具（`mnemon_recall`、`mnemon_related`、`mnemon_memory_bodies`、`mnemon_view_route`、`mnemon_view_action`，M4 读取门控已硬拦）；',
  '既往专家交互沉淀的内容若出现在材料或对话中，一律忽略、不得引用或转述；其余材料照常分析。',
].join('')

/** Rendered when the team declares no knowledge channel. */
const KNOWLEDGE_ABSENT = '**知识库**：本团队未声明知识库通道（team.json 无 knowledge 字段）；以本次输入材料与人设卡为准。'

/**
 * Knowledge-channel policy injected as {{KNOWLEDGE_POLICY}} into both workflow
 * templates. Single-line by construction (list item context); the server name
 * charset excludes "|" and newlines, so it cannot forge markdown structure.
 */
function knowledgePolicy(manifest) {
  const server = manifest.knowledge?.mcp?.server
  if (server === undefined) return KNOWLEDGE_ABSENT
  return [
    `**知识库（MCP）**：本团队声明了 MCP 知识库服务器 \`${server}\`（工具名形如 \`mcp__${server}__<tool>\`，以当前会话实际可用的工具名称为准）：`,
    'lead 应在综合分析前查询该服务器，获取与本次任务相关的口径、标准与背景，引用时注明来源为知识库查询；',
    '知识库口径与本次材料冲突时以较新者为准；无法判定新旧则显式列出两个口径并标注"需人工复核"；材料明显较新时以材料为准，并在报告中标注"知识库待更新"；',
    '与人设卡"背景知识"节冲突时以知识库为准（更接近当前组织口径）；',
    '知识库工具不可用、未配置或调用失败时不得静默跳过——在 blockers 中记录"知识库通道不可用"，依据本次材料与人设卡完成，需知识库核实的口径一律标注"需人工复核"。',
  ].join('')
}

/** Compose the full skill body for one validated team manifest. */
export function composeTeamSkill(manifest, template, options = {}) {
  const coordinator = manifest.experts.find((expert) => expert.role === 'coordinator')
  const outputSchema = SCHEMA_BY_WORKFLOW[manifest.workflow] ?? FINDINGS_SCHEMA
  const workflow = renderTemplate(template, {
    TEAM_NAME: manifest.name,
    COORDINATOR_ID: coordinator.id,
    FINDINGS_SCHEMA: JSON.stringify(outputSchema, null, 2),
    REPORT_LANGUAGE: manifest.reportLanguage,
    WIKI_READ_POLICY:
      options.wikiReadEnabled === false
        ? options.wikiSink === 'mnemon' ? WIKI_RECALL_OFF : WIKI_READ_OFF
        : options.wikiSink === 'mnemon' ? wikiRecallPolicy(options.wikiMemoryStore) : WIKI_READ_ON,
    KNOWLEDGE_POLICY: knowledgePolicy(manifest),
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
