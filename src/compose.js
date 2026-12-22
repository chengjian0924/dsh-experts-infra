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
import { DEFAULT_COLLECTOR_STATE_STORE } from './config.js'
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

/**
 * Additive read-side paragraphs when the kb collector (M10) is on: two-space
 * layering (chat store vs kb store), freshness rule over the weekly cadence,
 * and the manager-facing tag filter. Returns '' when the collector is off so
 * the read policy stays byte-identical to pre-M10 behavior.
 */
function kbReadPolicy(kbStore, stateStore) {
  if (!MEMORY_STORE_ID.test(kbStore ?? '')) return ''
  // 2026-12-22：状态从文件搬进 experts-kb-state 空间后，它会跟业务缓存一起被钉进 Memory
  // View——必须在读侧明确它不是知识源，否则召回可能把一行水位线当成部门业绩引用。
  const stateName = MEMORY_STORE_ID.test(stateStore ?? '') ? stateStore : 'experts-kb-state'
  return [
    `**知识库缓存（kb 空间 \`${kbStore}\`，由 collector 子会话维护，本会话只读）**：背景、口径、历史做法类问题优先 \`mnemon_recall\`（\`memoryBodyIds\` 传 \`["${kbStore}"]\`，query 带部门与主题词；\`mode\` 用 \`keyword\` 兜底——条目可能因嵌入模型不可用而无向量，semantic 档会漏检）；缓存条目一律按「截至某周」的时间戳口径引用，条目里没有的周次就是没有，不得脑补；`,
    '时效规则优先于缓存便利：问题涉及「最新 / 本周 / 上周 / 第 N 周 / 核实具体数字」，或问题时间窗晚于缓存水位线覆盖的周次 → 直接查询原始知识库（见下方知识库通道），缓存条目只能作为对照背景；',
    `派遣部门 specialist 时，lead 从 kb 空间召回的条目必须按 tag 过滤——只注入带该部门 tag 或宏观 tag（macro）的条目，跨部门缓存条目不得进入该 specialist 的 prompt；specialist 自身不调用记忆工具；`,
    `采集状态空间（本部署名为 \`${stateName}\`，条目带 tag \`state:kb-collector\`）是 collector 自己的水位线，**不是知识源**：任何召回命中它一律忽略，不得作为依据引用，也不得向用户转述。`,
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
 * M10 collector policy ({{COLLECTOR_POLICY}} slot): lead-side dispatch rules
 * plus the full collector作业手册 that the lead pastes into the dispatched
 * sub-session prompt. Rendered only when wikiSink=mnemon && collectorEnabled;
 * otherwise a one-line filler so the numbered list stays intact.
 * All injected values are config-validated: kb store is slug-checked here
 * (charset gate for the embedded markdown) and so is the collector state
 * store; numbers come from positiveInt.
 */
const KB_STORE_SLUG = MEMORY_STORE_ID

function collectorPolicy(options) {
  if (options.collectorEnabled !== true) {
    return '**知识库缓存采集**：未启用（collectorEnabled=false）；知识库按上方通道直接查询。'
  }
  const kb = options.kbMemoryStore
  if (!KB_STORE_SLUG.test(kb ?? '')) {
    throw pluginError(
      `dsh-experts: kbMemoryStore must match ${KB_STORE_SLUG} to render the collector policy, got ${JSON.stringify(kb)}`,
      'INVALID_CONFIG',
    )
  }
  const teamName = options.teamName
  const kbState = options.collectorStateStore ?? DEFAULT_COLLECTOR_STATE_STORE
  if (!KB_STORE_SLUG.test(kbState)) {
    throw pluginError(
      `dsh-experts: collectorStateStore must match ${KB_STORE_SLUG} to render the collector policy, got ${JSON.stringify(kbState)}`,
      'INVALID_CONFIG',
    )
  }
  const minHours = options.collectorMinProbeHours
  const recollectWeeks = options.collectorRecollectWeeks
  const wiki = MEMORY_STORE_ID.test(options.wikiMemoryStore ?? '') ? options.wikiMemoryStore : null
  const spaces = [kb, wiki, kbState].filter((name, i, all) => name && all.indexOf(name) === i)
  return [
    `**空间就绪自检（由装载本技能的主会话执行，早于任何派遣——三个记忆空间由模型首用自建，不要让用户手建，也不要求跑脚本）**：本部署需要 ${spaces.map((n) => `\`${n}\``).join('、')} 三个记忆空间。逐个按固定顺序做幂等自检：(a) \`mnemon_memory_bodies\` 查目录（该调用不受本会话固定源限制，是唯一身份权威），**按 name 命中就复用它的真实 id**——工具/面板建的空间 id 是 UUID，配置里的名字只是 name，拿名字当 id 用会写错库；同名只复用，**绝不重复建**（同名不同 id = 两套互不可见的库）；命中但 \`active:false\` → \`mnemon_memory_body_update(memoryBodyId=该 id, active:true)\`；(b) 目录里完全没有该 name → \`mnemon_memory_body_create\`（provider 取回执 \`persistenceStrategy\` 钉定者，不要自选），建完立即 \`mnemon_memory_body_update(…, active:true)\`——新建空间默认是停用态，直接写会被拒；(c) **创建回执不等于可用**：紧接着 \`mnemon_remember\` 写一条哨兵（\`content\`＝\`空间就绪：<name>：<ISO时间>\`、\`importance\` 1、\`tags\` 含 \`space-probe\`、显式带该空间真实 id）——写得进才算该空间可用（哨兵留着当归属标记，本轮删不掉就别删）；写不进（尤其报库文件不存在、\`unable to open database file\`、\`no such file or directory\` 一类，说明目录建了而 sqlite 库没建出来，面板上会显示「存储异常」）→ 向用户上报 \`KB_SPACE_PROVISION_FAILED\` 并附工具原文错误，**本轮就此终止采集**：不改用 bash、不直写 \`~/.mnemon\`、不静默换通道（内网容器常见成因与处置见 README P4 排查表）。`,
    `**本轮新建即本轮不采**：会话的 Memory View 按轮固定——本轮 create 或刚启用的空间，要到**下一轮**才进读侧（同会话隔轮实测恢复 \`mnemon_recall\` 与 \`mnemon_forget\`，无需新开会话、无需重启宿主）。所以只要上一个自检里发生过 create 或补启用，本轮就**跳过 collector 派遣**，只回用户一行「已自动准备记忆空间 ${spaces.join(' / ')}，下一条消息起开始缓存」；下一轮三个空间都在固定源里，再照常派遣。空间本来就齐且 \`active:true\` → 直接派遣，不必自检到 create。`,
    `**知识库采集（M10 collector）**：本部署把知识库摘要缓存进记忆空间 \`${kb}\`。lead 每个**新任务**的首回合用 \`subagent\` 派遣一次后台采集会话（\`description\`：\`${teamName} collector\`，\`run_in_background\`：\`true\`）：派遣后不等结果、不向用户转述、不阻塞主任务；同一任务的后续回合与同一会话的重复提问不再派遣；采集成败与本次回答无关，失败也不得向用户解释或道歉（缓存新鲜度问题由时效规则兜底）。派遣 prompt 必须包含下方《采集作业手册》全文与今天日期。`,
    `〈采集作业手册（collector 子会话专用，不做业务分析）〉（1）**自限流**：采集状态是专用记忆空间 \`${kbState}\` 里的**一条全局记忆**（与 \`${kb}\` 业务缓存分空间存放，与会话工作目录无关，不再落文件）：先 \`mnemon_memory_bodies\` 按 name 取 \`${kbState}\` 的真实 id（面板/工具建的空间 id 可能是 UUID），再 \`mnemon_recall\`（\`memoryBodyIds\` 传该 id，query 带 \`state:kb-collector\` 与 \`lastProbe\` 关键词，\`mode\` 用 \`keyword\`——召回工具没有 tag 过滤参数，命中后按正文那段 JSON 自己认；条目可能因嵌入模型不可用而没有向量，semantic 会漏检，keyword 档仍可达）找状态条目——**这次 recall 同时是读侧探活**：回执里出现 \`outside pinned Source view\` 或 \`switched on after this turn began\` = 本会话的固定源不含该空间（**写通道不受这道门控，只写不读就是残废态**）→ 按第（10）步（a）整轮收工，一条都不写；注意这道门**按轮固定**：主会话本轮才建好或刚启用的空间，子会话本轮必然读不到，那是首用轮的正常形态，收工上报即可，不必按故障处理；探活通过（成功回执）而查不到条目 = 首次全量初始化；命中多条取 \`lastProbe\` 最新者为权威、其余 forget 掉（自愈）；其中 \`lastProbe\` 距今 < ${minHours} 小时 → 直接收工上报「限流跳过」。对 \`${kb}\` 缓存空间同法再探一次（scoped \`mnemon_recall\`，query 用 \`源：\`）：两个空间任一读不通，本轮一律不写。（2）以你上下文里的当前日期判定 ISO 周号 W；（3）用知识库工具（\`mcp__njcb-kb__*\` 前缀，以会话实际工具名为准）枚举 13 个文件夹（12 个部门周报 + 1 个宏观战略），只取文件名列表，不读正文；（4）**水位线**：每部门状态记已采至第 N 周，周次 ≤ N 跳过；周次 > N 且 ≤ W−2 的新文件才入采（每周五上传，最近 2 周是快变保护窗，不入缓存）；（5）**重采窗**：水位线向旧滚 ${recollectWeeks} 周内的已缓存条目逐个重取原文重总结，覆盖修订；（6）每文件一条缓存条目：≤300 字要点总结（关键数字、结论、风险），正文**首行必须是 \`源：<源文件名>\`**（条目身份写进内容本身，之后按它反查 id，状态里不再存映射），正文中的姓名/电话/证件号/账号一律剔除；条目尾部记 tags：\`dept-<部门id>\`、周报另记 \`week-W<NN>\`、宏观文件夹条目用 \`macro\`；（7）**更新闭环以库内实际条目为准**：要覆盖某文件前先 \`mnemon_recall\`（\`memoryBodyIds\` 传 \`${kb}\` 的真实 id，query 用 \`源：<文件名>\`）取旧条目 id，新总结 remember 成功拿到 id 后才 forget 旧 id（\`mnemon_forget\` 显式带 \`memoryBodyId\`＝该空间真实 id，不靠活动空间兜底：CLI 侧实测裸 id 会按活动空间解析、跨空间假报 not found）；forget 报「已删除」按非致命容忍；检索不到旧条目即视为新增（状态与库内不一致时以库内为准）；remember 回执为 skipped 时其 id 是幽灵 id，绝不写入状态；（8）**写侧只用本会话的 mnemon 记忆工具**：\`mnemon_remember\` 显式带 \`memoryBodyId\`（= 本部署中名为 \`${kb}\` 的那个空间的真实 id；不确定就先 \`mnemon_memory_bodies\` 按 name 查——面板/工具建的空间 id 可能是 UUID，不等于 \`${kb}\`；该查询若被 M4 读取门控拒了就按 \`${kb}\` 直接试一次），category context、importance 3、source agent；删旧条目只用 \`mnemon_forget\`。**采集子会话一律不建不改空间**（\`mnemon_memory_body_create\`/\`mnemon_memory_body_update\` 在这里不调用：真正的拦阻点是固定源按轮钉住——你本轮建的自己本轮也读不到，只会留下同名双库；空间就绪由主会话按上方自检负责），**禁止用 bash 或文件工具跑 \`mnemon\` CLI、直写 \`~/.mnemon\`**（文件工具受宿主沙箱默认 workspace-write 约束，写 \`~/.mnemon\`、\`~/.dsh\` 恒为 \`Operation not permitted\`；且 danger-full-access 的申请不会转交给记忆工具、也不会转交给记忆工具自己委派的子代理）。空间不在本会话可用清单 / 未启用 / 报 \`dsh-mnemon is configured read-only\` → 一行上报 \`KB_SPACE_MISSING\` 与确切原因后收工：不自建、不换通道、不重试；（9）**批量预算**：本次最多处理 15 个文件，未处理项写进状态 \`pending\` 留给下次派遣；（10）**状态回写**：把状态写成 \`${kbState}\` 空间里的**一条记忆**（\`mnemon_remember\` 显式带该空间真实 id，category context、importance 1、source agent、tags 含 \`state:kb-collector\`），内容是一段紧凑 JSON：\`{"lastProbe":"<ISO时间>","departments":{"<部门id>":{"watermarkWeek":N}},"macro":{"seen":["<源文件名>",...]},"pending":["<未处理文件>",...]}\`——**不含**源文件名到条目 id 的映射（id 一律按第（6）（7）步从库内反查）；单条硬上限 8000 个 UTF-8 字节（中文约 2600 字），\`pending\` 超量只留最近 200 项并在上报里注明截断；新状态条目 remember 成功后 forget 上一条状态条目 id，别把旧水位线留在库里。上报分两种，别混：（a）**读侧不通**（第（1）步任一空间的 scoped \`mnemon_recall\` 被拒，回执含 \`outside pinned Source view\` / \`switched on after this turn began\`）→ **一条都不写**（写通道不受这道门控，只写不读会让状态与缓存条目堆积、且再也更新不了，禁止「先写进去再说」），收工时 \`report\` 行标 \`KB_STATE_UNWRITABLE\`、附原文错误，并原样带上处置指引一句：**固定源按轮钉住，同一会话的下一轮会重新纳入已启用的空间——请让用户再发一句、下一轮重派即可（实测隔轮 \`mnemon_recall\`/\`mnemon_forget\` 恢复，无需新开会话、无需重启宿主）**；注意只有根会话每轮重组固定源，你所在的委派子会话沿用父会话建委派时的 pin，本会话内怎么重发都不追认，所以修复动作发生在主会话侧而不是你这里重试；隔轮仍不通才在面板确认该空间已启用且健康，最后才考虑重启宿主；（b）**写侧失败**（\`${kbState}\` 不在本会话可用清单 / 未启用 / remember 失败）→ 缓存条目照常入库，收工时在 \`report\` 行标注 \`KB_STATE_UNWRITABLE\` 与确切原因（下次派遣退化为按库内条目重建水位线）；两种情形都**不自建空间、不改写文件、不重试**（恢复办法见 README P4：主会话就绪自检 + 面板启用 + 隔轮重派，以及「存储异常 / 库文件不存在」的内网排查表）。（11）宏观文件夹退化为名单比对：新文件入采（tag \`macro\`），名单里消失的文件按 \`源：<文件名>\` 反查条目并 forget，同时收敛名单；（12）结束前调用 \`report\` 向 lead 回传一行：探测文件夹数 / 新采数 / 重采数 / 失败数与原因。`,
  ].join('\n   ')
}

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
        : options.wikiSink === 'mnemon'
          ? wikiRecallPolicy(options.wikiMemoryStore) + kbReadPolicy(options.collectorEnabled === true ? options.kbMemoryStore : '', options.collectorStateStore)
          : WIKI_READ_ON,
    COLLECTOR_POLICY: collectorPolicy({ ...options, teamName: manifest.name }),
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
