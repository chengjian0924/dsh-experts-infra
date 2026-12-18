# NJCB 专家插件 · 需求与开发整理总览

- 整理日期：2026-12-15 · 复核更新：2026-12-17（对齐 `6465dec`：bundled-only 单层发现、M6 知识通道、llmwiki→dsh-mnemon P0–P2 全链路）
- 来源：`REQUIREMENTS.md`（需求定稿 v1）+ `DEVELOPMENT.md`（开发计划）
- 基座：dsh-experts fork（远程 `chengjian0924/dsh-experts-infra`），宿主 njcb-harness **零改动**
- 交付形态：外部 plugin bundle，团队数据纯数据目录，`dsh plugin install github:chengjian0924/dsh-experts-infra`

## 一、一句话目标

用户提交业务材料 → `@专家` / `/experts-<团队>` 触发专家团队（lead + specialist）给出结构化建议 →
回合结束自动把总结（脱敏后）追加写入个人 LLM Wiki（纯 Markdown）→ 后续会话 `@wiki.md` 复用。

## 二、三条核心诉求 → 模块映射

| 诉求 | 需求条目 | 开发模块 | 状态 |
|---|---|---|---|
| 材料 → 专业建议 | FR1 团队定义 / FR3 工作流 | M2 advice 模板、M6 NJCB 阵容 | ✅ 已完成（内置单专家团队 + advice 模板） |
| 交互总结入 wiki | FR4 | M3 wiki 引擎 | ✅ 已完成（含真实 headless 端到端验证） |
| `@XX专家` 调用 | FR2 | M1 mention 检测 | ✅ 已完成（headless 端到端验证，见 tests/fixtures/e2e/） |
| （合规）材料不外发 | FR3/M4 | M4 外发门控 | ✅ 已完成（含 e2e 证据 tests/fixtures/e2e/m4-egress-e2e.json） |
| 知识复用 | FR5 | M6 知识通道（MCP 服务器声明 + 模板纪律 + egress 放行名单）+ P2 记忆召回（`wikiSink=mnemon` 时 lead 用 `mnemon_recall` 检索 llmwiki 空间，M4 同步拦召回工具） | ✅ 已完成（引擎侧；MCP 服务器本体由宿主配置） |
| 安装管理 | FR6 | 无（bundle 机制已有） | 已可用 |

## 三、开发模块速查

| 模块 | 优先级 | 新增文件 | 关键 Config | 核心要点 |
|---|---|---|---|---|
| M1 @专家文本检测 | P0 ✅ | `src/mention.js` | `mentionEnabled` / `mentionMatchMode` / `mentionAliases` / `mentionExtraTerms` / `mentionRenderBody`（+M5-3 `mentionArbitration`） | `agent/pre-step` 扫 user text，命中花名册注入 skill 指令；最长匹配优先；拼写不命中不触发；同名跨团队按仲裁策略处置。（`requireMentionLineStart` 只是 `detectMentions` 的内部参数，未暴露为配置） |
| M2 advice 模板 | P0 ✅ | `templates/advice.md`、compose 分支 | 无 | 输出 schema：材料摘要/建议（可执行、含依据）/风险提示/待办；不引入 office_render（留待开放问题 2） |
| M3 wiki 引擎 | P0 ✅ | `src/wiki.js` | `wikiEnabled` / `wikiPath` / `wikiModel` / `wikiMaxTokens` / `wikiRedactPatterns` / `wikiMaxTranscriptChars` / `wikiTimeoutMs` / `wikiTriggerScope` / `wikiReadEnabled` | 触发=本回合有专家派遣（child label 匹配 `<团队> lead`/`expert:<id>`，不依赖 @mention）；`(session,turn)` 幂等；单 writer 队列串行追加；prompt+正则双层脱敏，命中整条拒写；失败不阻塞主回合；落盘 `<dshHome>/experts/wiki.md` |
| M4 外发门控 | P1 ✅ | `src/egress.js` | `egressEnabled`/`egressBlockedTools` | `tools/pre-execute` 按 catalog 血缘拒绝专家树内名单工具；主会话不受影响；真实 headless e2e 已验证 |
| M5 引擎增强 | P1 ✅ | `src/watch.js`、`src/mention.js`、`src/modelhint.js` | `teamWatchEnabled` / `mentionArbitration` / `modelHintAuditEnabled` | M5-1 热更新、M5-3 @ 冲突仲裁已完成；M5-2 受 seam 上限约束拆两步：① `metadata.expertRoster` 增量携带 `modelHint` 已交付（`3505d2d`），②③ `src/modelhint.js` descriptor 偏差审计器已接线（共享 `session/event` 分发器，只告警不阻断）+ 单测 7 例完成；**遗留**：真实 headless 下 child descriptor 是否到达插件未实证，审计器按「收不到即静默」设计 |
| M6 知识通道（引擎，2026-12-17 交付；njcb 计划表的 M6 阵容是业务数据交付，编号体系不同） | P1 ✅ | `src/mcp.js`、manifest/compose/egress/config/team.json/模板改动 | `egressMcpAllowServers` | team.json 可选 `knowledge.mcp.server`；模板阶段 2 注入单行知识纪律（`mcp__<server>__<tool>`、材料优先、不可用报 blockers）；M4 按 server 名放行（不配置不拦）。命名/字符集接点已对装机 dsh-mcp-client 实码验证（seams §11） |
| M6 NJCB 阵容 | P0 | `teams/njcb-<领域>/` | 无 | team.json + 人设卡；validate-team 门禁；**阻塞：业务阵容未确认，先用占位团队** |
| M10 知识库采集（2026-12-18 拍板方案 B，不含 C） | P1 ✅ | 无新文件（compose/config/模板/卡片） | `collectorEnabled` / `kbMemoryStore` / `collectorStatePath` / `collectorMinProbeHours` / `collectorRecollectWeeks` | lead 每个新任务首回合惰性派遣 `subagent(run_in_background)` collector 子会话：自限流 6h→枚举 13 文件夹→周次水位线（保护窗 2 周，周报每周五上传）→重采窗 4 周→≤300 字脱敏总结 forget/remember 进 `kb-digest` 空间→状态文件 `<dshHome>/experts/collector/kb-state.json`。读侧两段式：kb 空间只读+「截至第 N 周」口径、时效规则直查源库、派遣按 tag 过滤（本部门+macro）。会话纪要空间更名 `chat-digest`（patch.yml，旧 default 空间不迁移）。方案全文与拍板记录见 `COLLECTOR-DESIGN.md` |

## 四、实施顺序

```
P0: ~~M6 占位团队 → M2 advice 模板 → M1 @检测 → M3 wiki 引擎~~ 已全部完成并通过端到端冒烟；下一步 P1
P1: ~~M4 外发门控~~、~~M5-1 热更新~~、~~M5-3 @ 冲突仲裁~~、~~M5-2① expertRoster 补 modelHint~~、~~M5-2②③ descriptor 偏差审计~~（已交付并经 headless 四跑终裁闭环，`a94aaf9`）
    —— 插件侧上限已用满，真强制仍需 host 开 `modelSelection`
仍未收口：DoD#6 的 CI 绿灯证据缺失（见 §六）；M6 阵容已按 2026-12-17 业务决策收窄为单 director 团队，开放问题 1 关闭
```

- M1 依赖 harness seam 验证，风险最高，最先做 spike；失败则回退仅 `/experts-*` + 自然语言。
- M3 依赖 M2 产生的会话事件形态，排其后。
- 每个 spike 先在 `docs/seams.md` 登记证据再写实现。

## 五、harness 接点台账（v1 关键不确定项汇总）

| 接点 | 用途 | 状态 |
|---|---|---|
| `ctx.skills.registerProvider` | 团队→技能 | 上游已验证 |
| `agent/pre-step` 可改 prompt | M1 | ✅ 已验证（seams §8-S1 vitest 实测 + §6-R1 bundle 真实会话） |
| turn 事件含 subagent activation | M3 | ✅ 已验证（seams §8-S2；判定改用 `subagent/start`，比 turn/end 更优） |
| `ctx.llm` 独立小请求 | M3 | ✅ 已验证（seams §8-S3；生产先例 dsh-auto-review） |
| `tools/pre-execute` 拒绝 web 工具 | M4 | ✅ 已验证（spike + 真实 headless e2e：deny 文本到达模型、`plugin:dsh-experts/egress` 事件落盘） |
| `ctx.subagents` continuable child | lead/specialist | ✅ 已验证（seams §6-R1：descriptor `label=njcb-digital-banking lead`、`mode=continuable`） |

验证基线：njcb-harness `f6913dafc0`（v0.2.2-rc.5），逐条断言见 `docs/seams.md` §8；bundle 装载层的残余风险已由 R1/R4 真实 headless 会话闭环。

## 六、验收标准（v1 DoD）

1. `/experts-<njcb团队>` 可对材料输出结构化建议。
2. `@花名册专家名` 确定性触发；拼写不命中不误触发。
3. 专家回合后 wiki 新增一节（问题/材料/结论/待办）；同 turn 重复触发不重复写。
4. 含证件号/账号的对抗对话落盘无原文。
5. 专家子会话 web 工具被拒。
6. CI 双 OS × Node 18/20/22 全绿（`.github/workflows/ci.yml` 的实际矩阵是 18/20/22，文档早期口径 20/22/24 已按实码修正）。
   **已达成（2026-12-17）**：fork Actions run #20（`1df36b2`，六腿 ubuntu/windows × Node 18/20/22 全绿，30 秒完成，[run 链接](https://github.com/chengjian0924/dsh-experts-infra/actions/runs/49991984354)）；同日本地 `npm test` 257/257 实测。
   历史注记：12-17 晨 `6465dec` 曾六腿全红（run #18/#19）——ci.yml 残留对已删除 `scripts/new-team.mjs` 的「Scaffold round-trip」调用（ENOENT）；`1df36b2` 按脚手架「不回潮」约定删步骤修复。此前 Actions 停摆期（2026-08-16 至 12-16）的 run #17 已恢复为绿。

## 七、测试与合规硬约束

- 测试：`node --test` 单文件对应（mention/wiki/egress/advice.test.js）；stub ctx 单测 + headless 端到端冒烟，transcript 存 `tests/fixtures/e2e/`。
- 幂等：同 turnId 两次触发只写一节，必须验证。
- 脱敏：客户姓名/账号/证件号禁止原文落盘；漏放采用"宁可拒绝写入"保守策略。
- 可观测：Model-visible ⟺ logged，wiki 写入/失败/拒绝均落 session 事件。
- 兼容：wiki 文件格式与 mention 文本协议自 v1 起向后兼容（对齐项目兼容性规则：字段不删不改名）。

## 八、未决事项

**开放问题（业务方确认）**
1. NJCB 专家阵容清单（阻塞 M6 真实数据）。
2. Office/PDF 是否进 v1（决定 M2 是否接 office_render）。
3. Wiki 粒度：一人一份 / 每专家一份 / 按主题目录。
4. 总结触发范围：仅专家回合是否够用。
5. 不同专家是否绑定不同模型（上游 modelHint 仅提示）。

**风险与决策**
1. 不改 harness ⇒ @ 无补全/chip，文本检测方案已被接受；seam 不可用则 M1 降级。
2. harness API 漂移 ⇒ 接点台账 + README 钉版本 + 升级跑全量测试。
3. 脱敏误放 ⇒ 保守拒写，规则表由合规评审另行确认。
4. monorepo 迁移 ⇒ 已决策不做。
