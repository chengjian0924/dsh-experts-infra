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

  it('stage 5 mandates the lazy two-tier delivery (A 层回传、B 层按需落盘 expert-reports/)', async () => {
    for (const workflow of ['advice', 'review']) {
      const manifest = await bundledNjcbTeamManifest()
      const body = composeTeamSkill(manifest, await readWorkflowTemplate(workflow))
      assert.ok(body.includes('**惰性双层交付**'), `${workflow}: 惰性双层交付条款缺失`)
      assert.ok(body.includes('expert-reports/'), `${workflow}: B 层落盘路径约定缺失`)
      assert.ok(body.includes('自包含的 A 层'), `${workflow}: report 回传 A 层规则缺失`)
      assert.ok(body.includes('展开指引'), `${workflow}: A 层展开指引缺失`)
      assert.ok(!body.includes('把自包含的最终报告交回'), `${workflow}: 旧单层通读条款残留`)
      assert.ok(!body.includes('**双层报告**'), `${workflow}: 旧预写全文双层条款残留`)
    }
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

describe('M10 collector policy ({{COLLECTOR_POLICY}} + kb read layering)', () => {
  const collectorOpts = {
    wikiReadEnabled: true,
    wikiSink: 'mnemon',
    wikiMemoryStore: 'experts-wiki',
    collectorEnabled: true,
    kbMemoryStore: 'experts-kb',
    collectorStateStore: 'experts-kb-state-injected',
    collectorMinProbeHours: 6,
    collectorRecollectWeeks: 4,
  }

  it('renders the dispatch discipline and the 12-step handbook when enabled', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const template = await readWorkflowTemplate('advice')
    const body = composeTeamSkill(manifest, template, collectorOpts)
    assert.match(body, /知识库采集（M10 collector）/)
    assert.match(body, /`run_in_background`：`true`/)
    assert.match(body, /不等结果、不向用户转述/)
    assert.match(body, /〈采集作业手册（collector 子会话专用，不做业务分析）〉/)
    assert.match(body, /（12）/)
    assert.match(body, /≤ W−2/) // 2-week protected window baked into the watermark rule
    assert.match(body, /滚 4 周/) // recollect window injected from config
    assert.match(body, /距今 < 6 小时/) // self-throttle injected from config
    // 2026-12-22 二次拍板：状态是全局记忆条目不是文件——空间名从配置注入，
    // 条目身份靠 tags 反查，正文里不得再出现任何状态文件路径。
    assert.match(body, /状态是专用记忆空间 `experts-kb-state-injected`/)
    assert.match(body, /`state:kb-collector`/)
    assert.match(body, /源：<源文件名>/) // 条目自带身份，状态不存 id 映射
    assert.match(body, /8000 个 UTF-8 字节/) // 单条上限写进手册，超限有言在先
    assert.ok(!/experts-kb-state\.json/.test(body), '状态文件文本必须绝迹')
    assert.ok(!/collectorStatePath/.test(body), '手册不得再指挥用户配已退役的文件键')
    assert.match(body, /skipped 时其 id 是幽灵 id/)
    assert.match(body, /最多处理 15 个文件/)
    // 通道契约（2026-12-22 内网 + 本机实测）：采集子会话只做工具写；文件工具在
    // 宿主沙箱（默认 workspace-write）下写 ~/.mnemon 恒 EPERM，旧的 bash CLI 兜底
    // 只能是失败。空间就绪归主会话的首用自检，子会话不建不改（建了本轮自己也读不到）。
    assert.match(body, /mnemon_remember` 显式带 `memoryBodyId/)
    assert.match(body, /采集子会话一律不建不改空间/)
    assert.match(body, /KB_SPACE_MISSING/)
    assert.match(body, /KB_STATE_UNWRITABLE/)
    // 首用自动建空间：按 name 幂等复用 → 缺失才 create → 立即启用 → 哨兵验库；
    // create 回执不足以判可用（内网实测出现「目录建了、mnemon.db 没建出来」＝面板存储异常）。
    assert.match(body, /空间就绪自检/)
    assert.match(body, /mnemon_memory_body_create/)
    assert.match(body, /mnemon_memory_body_update\(memoryBodyId=该 id, active:true\)/)
    assert.match(body, /创建回执不等于可用/)
    assert.match(body, /KB_SPACE_PROVISION_FAILED/)
    assert.match(body, /本轮新建即本轮不采/)
    // 固定源门控（本轮内）：remember 不受限、recall/forget 受——只写不读＝残废，
    // 所以先探活、读不通整轮不写。
    assert.match(body, /读侧探活/)
    assert.match(body, /outside pinned Source view/)
    assert.match(body, /switched on after this turn began/)
    assert.match(body, /一条都不写/)
    // 处置指引必须是「隔轮重派」：同会话下一轮 recall/forget 实测恢复，无需新会话或重启。
    // 旧的「面板启用后新开一个会话（新建子会话无用）、必要时重启宿主」结论已否，防回潮。
    assert.match(body, /下一轮重派/)
    assert.ok(!/新开一个会话再派遣/.test(body), '不得要求用户新开会话绕固定源')
    assert.ok(!/新建子会话无用/.test(body), '同上')
    // 嵌入模型不可用时条目无向量、semantic 档漏检 → 召回必须带 keyword 兜底。
    assert.match(body, /mode` 用 `keyword/)
    assert.ok(!/无则 bash 执行/.test(body), 'handbook must not route the collector to the CLI fallback')
    assert.ok(!body.includes('schedule_create')) // plan C must never leak into bodies
  })

  it('falls back to the experts-kb-state store and keeps it out of the read layering as a knowledge source', async () => {
    // 上一条用例用显式空间名证明配置注入；这里省略该键，验默认值与读侧豁免。
    const manifest = await bundledNjcbTeamManifest()
    const template = await readWorkflowTemplate('advice')
    const { collectorStateStore, ...withoutStore } = collectorOpts
    assert.equal(collectorStateStore, 'experts-kb-state-injected')
    const body = composeTeamSkill(manifest, template, withoutStore)
    assert.match(body, /状态是专用记忆空间 `experts-kb-state`/)
    assert.match(body, /KB_STATE_UNWRITABLE/)
    // 状态空间与业务缓存同被钉进 Memory View：读侧必须声明它不是知识源，
    // 否则一行水位线可能被当成部门业绩引用出去。
    assert.match(body, /采集状态空间（本部署名为 `experts-kb-state`[^）]*）是 collector 自己的水位线，\*\*不是知识源\*\*/)
    const off = composeTeamSkill(manifest, template, { ...withoutStore, collectorEnabled: false })
    assert.ok(!/采集状态空间/.test(off), 'collector 关闭时不得出现状态空间读侧文本')
  })

  it('appends the kb read layering only when enabled; off state keeps P2 wording', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const template = await readWorkflowTemplate('advice')
    const on = composeTeamSkill(manifest, template, collectorOpts)
    assert.match(on, /知识库缓存（kb 空间 `experts-kb`，由 collector 子会话维护，本会话只读）/)
    assert.match(on, /时效规则优先于缓存便利/)
    assert.match(on, /只注入带该部门 tag 或宏观 tag（macro）的条目/)
    const plain = composeTeamSkill(manifest, template, { wikiReadEnabled: true, wikiSink: 'mnemon', wikiMemoryStore: 'experts-wiki' })
    assert.doesNotMatch(plain, /kb 空间/)
    assert.match(plain, /未启用（collectorEnabled=false）/)
    // off state: no template-side layering paragraphs (card/TEAM.md prose may
    // still name experts-kb as the deployment's intended store — that is data,
    // the engine-side policy must stay silent)
    assert.doesNotMatch(plain, /时效规则优先于缓存便利/)
    assert.doesNotMatch(plain, /采集作业手册/)
  })

  it('rejects an unsafe kb store id instead of rendering forged markdown', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const template = await readWorkflowTemplate('advice')
    for (const kbMemoryStore of ['bad name!', '', undefined, 'a|b', 'x`y']) {
      assert.throws(
        () => composeTeamSkill(manifest, template, { ...collectorOpts, kbMemoryStore }),
        (error) => error.code === 'INVALID_CONFIG' && error.message.includes('kbMemoryStore'),
      )
    }
  })

  it('review template carries the same slot (numbered list intact)', async () => {
    const manifest = await bundledNjcbTeamManifest()
    const template = await readWorkflowTemplate('review')
    const body = composeTeamSkill(manifest, template, collectorOpts)
    assert.match(body, /知识库采集（M10 collector）/)
    // 槽位首段现在是主会话的空间就绪自检；编号必须由槽位的第一行携带（续行是缩进）。
    const line = body.split('\n').find((l) => l.includes('空间就绪自检'))
    assert.ok(line.startsWith('4. **空间就绪自检'), `槽位首行未携带列表编号：${line.slice(0, 40)}`)
  })
})
