# llmwiki 知识采集方案对比（2026-12-18）

> 状态：**已拍板（2026-12-18）**——选 B，不含 C。拍板记录见 §7；实施按 §5。
> **后续变更（2026-12-22，本文其余部分保留当时现场）**：三个空间统一加插件前缀 `experts-wiki` / `experts-kb` / `experts-kb-state`（旧名是通用词，内网面板易误认领同名空间）；空间不再要求部署人终端预建，改由**装载技能的主会话首用自检**查/建/启用并以哨兵条目验证，**本轮新建即本轮不采**（固定源按轮钉住：根会话隔轮追认，委派子会话跨轮恒不追认）；`scripts/provision-mnemon-space.mjs` 降级为离线兜底与体检（`--check`）。取证见 `docs/seams.md` §20c，操作说明见 `README.md` P4。**（2026-12-28 再变更：「本轮新建即本轮不采」退役，首用轮改走只写不读形——照常派遣 collector、写缓存与一条初始状态、一律不 forget、仅限一轮，见 `docs/seams.md` §20e。）**
> 前序结论来源：两轮方案评审 + mnemon v0.2.15 本机能力实测（见 CLAUDE.md 接点台账「mnemon CLI 变更/删除」行）。

## 0. 已定基线（三方案共同前提，不再讨论）

| 项 | 定稿内容 |
|---|---|
| 空间拆分 | `chat-digest`（会话纪要）+ `kb-digest`（知识库缓存）。两类内容不混存：召回污染、权限冲突、去重互扰、生命周期错配四条理由见评审记录。store id 必须 ASCII——mnemon CLI 实测拒中文名（`Error: open database: invalid store name`）；会话空间由 `wikiMemoryStore` 配置从 `llmwiki` 切到 `chat-digest`，属部署动作非代码迁移（历史数据留在旧空间自然沉底，或人工 import 搬迁） |
| 变更检测 | 文件名列表比对，拒绝"计数比较"（修订不增文件 → 漏检）。周报场景首选**周次水位线 + 重采窗**：状态记「每部门已采至第 N 周」，枚举后凡周次 > N 的采；每次顺带重采兜修订。**参数按周五上传节奏定稿：保护窗 2 周（上传当周+修订周不入缓存），重采窗 4 周（自水位线向旧滚 4 周内已缓存条目重采覆盖修订）**。宏观文件夹文件少，退化为名单比对 |
| 更新闭环 | `forget(旧id) → remember(新总结)`，状态文件记「源文件 → 条目 id」映射。实测保证：软删不参与去重（重采不变内容也安全）；二次 forget 报 `not found or already deleted` 须按非致命容忍；`skipped` 回执的 id 是幽灵 id 绝不入状态 |
| 缓存分层 | **最近 2 周周报不入缓存**（周报每周五统一上传，上传当周与随后修订周直查源库）；更早历史周报与宏观战略/年度重点是缓存对象（慢变高复用） |
| 读侧纪律 | 时效规则替代"回答不上再查"自评：涉「最新/本周/第 N 周/核实数据」→ 直查 njcb-kb 原始库；背景/口径类 → 先 recall `kb-digest`，引用一律带「截至第 N 周」来源标注；缓存时间窗覆盖不到问题 → 回退原始库 |
| 权限边界 | 经理只允许 recall 带**本部门 tag + 宏观 tag** 的 kb 条目；会话纪要召回维持现状（lead-only）。经理卡与 director 卡补「宏观文件夹可读」边界（已拍板） |
| 宪法约束 | 宪法 4：引擎不做网络访问、只读——**采集工作必须由模型会话执行**（调 `mcp__njcb-kb__*` + `mnemon` CLI）；状态文件由采集会话自带 read/write 工具维护，引擎代码不碰，无需修宪 |

**三方案唯一分歧轴：采集的「触发判定 × 执行载体」怎么放。**

## 1. 方案 A — lead 全包（纯纪律，最轻）〔未选〕

lead 收到任务后，在**自己的会话上下文里**先执行采集流程：读状态 → 列 13 个文件夹 → 水位线比对 → 有 delta 就拉取、总结、forget/remember、回写状态 → 然后开始主任务。引擎只新增模板纪律文本 + config 键。

**优点**
- 改动最小：compose.js 槽文本、config.js 键、卡片纪律；无新模块、无新接点；
- 无子会话开销，链路最短，出错好归因。

**缺点**
- **上下文硬伤**：13 个文件夹的文件名枚举（两年周报 ≈ 上千行）+ 每个 delta 文件的原文拉取 + 总结生成，全部灌进 lead 上下文——直接稀释总经理的统筹质量，主任务 token 预算被采集吃穿；
- 采集在关键路径上：拉取失败、重试都会阻塞或污染本次交互的回答；
- 「先做完一整套采集动作再干活」是对模型合规率要求最高的纪律形态，跳步概率高。

**适用**：只想要最小 MVP、接受采集粗糙时。

## 2. 方案 B — 惰性触发 + collector 子会话〔已选定〕

lead 开场用原生 `subagent`（`run_in_background`）派遣一个**专职 collector 子会话**，然后**不等结果直接进主任务**。collector 的 prompt 自带完整纪律：读状态 → 自限流（距上次探测 < N 小时则上报"跳过"即退）→ 列目录 → 水位线 diff → 无变化上报收工；有变化才拉 delta → 逐文件总结 → forget/remember → 回写状态 → 以 child-scoped report 回传一行结果（成功/失败+原因）。失败只影响缓存新鲜度，主交互无感；「最新」类问题本来就有基线时效规则直查源库，与采集解耦。

**优点**
- 主流程零阻塞、上下文隔离（上千行枚举和原文只活在子会话里）；
- 全部运行时接点已入台账（subagent/run_in_background、list_agents、send_message、report），无新 seam 风险；
- 失败面干净：collector 崩了不影响本次回答，状态文件里留下 error 记录，下次派遣自然重试；
- 纪律可测：compose 层对模板文本做断言（tests/compose.test.js 既有模式）。

**缺点**
- 每次 lead 被调用都多一个子会话启动（固定开销 + 一次目录枚举）——用自限流阈值（默认 6 小时）把多数触发压成"秒退"；
- 采集结果不服务本次交互（惰性语义如此，靠时效规则补齐本次的"最新"需求）；
- 纪律文本变长（lead 要正确派遣+不等待+不重复派遣），比 A 的"自己干"多一层编排约定——但"派遣"是单动作，合规率显著高于"在自己上下文跑完整流程"。

## 3. 方案 C — 定时专座巡检（schedule_create）〔未选，不含〕

> 拍板结论：**不含 C**。本节仅存档对比理由；实施中不得出现任何 schedule_create 相关模板文本或部署建议（防顺手做出）。

用宿主 `schedule_create` 建每周定时任务（采集专座会话跑与 B 完全相同的 collector 纪律，target=new_once）。触发与用户交互彻底解耦。

**未选理由**：插件不自带采集——调度靠部署时人工建任务，调度被删/漏建时插件无感知（弱 fail loud）；`schedule_create` 接点无内网装机实证；新鲜度绑定调度点，仍需 B 兜底，边际收益不抵引入成本。

## 4. 对比一览

| | A lead 全包 | **B 惰性+collector 子会话** | C 定时专座 |
|---|---|---|---|
| 引擎改动 | 最小 | 小（纯模板+config） | 最小（复用 B 文本） |
| 新接点需求 | 无 | 无（全部已入台账） | schedule_create（未验证） |
| 主交互延迟 | 高（串行采集） | ≈零（后台派遣） | 零 |
| lead 上下文污染 | **严重** | 无 | 无 |
| 采集失败影响面 | 本次交互 | 仅缓存新鲜度 | 至下个调度点 |
| 交付自洽性 | 插件自带 | 插件自带 | 依赖人工配置 |
| 纪律合规率 | 低（多步自驱） | 中（单动作派遣） | 高（外部调度） |

## 5. 改动清单（B 实施口径）

改动面（引擎侧，§2 汇总）：compose.js 新增采集纪律槽（仅 `wikiSink=mnemon && collectorEnabled` 渲染）；config.js 加 `collectorEnabled`（默认 false）、`kbMemoryStore`（默认 `kb-digest`）、`collectorStatePath`、`collectorMinProbeHours`（默认 6）、`collectorRecollectWeeks`（默认 4）；TEAM.md/卡片补经理宏观边界与时效规则；测试对应增量。**无新文件模块**（全部是模板/配置/数据），状态文件默认路径需要解析辅助函数则 paths.js 加一个小导出。

1. `src/config.js`：ALLOWED_KEYS + 5 键（见上），默认 `collectorEnabled:false`（未配置即完全现状）；
2. `src/compose.js`：新 `{{COLLECTOR_POLICY}}` 槽——lead 的派遣纪律 + collector 的完整作业纪律（水位线/保护窗 2 周/重采窗 4 周/forget-remember 协议/tag 规范/状态文件读写约定），仅 `wikiSink=mnemon && collectorEnabled` 渲染；WIKI_RECALL 槽按 §0 读侧纪律重写（时效规则、两空间分层、经理 tag 限制）；
3. `teams/njcb-digital-banking/`：13 张卡「知识边界」节——经理卡补宏观文件夹可读 + 禁跨部门召回；director 卡同步；TEAM.md 补采集与时效约定；
4. `src/egress.js` 复核：collector 会话的 `mnemon`/`mcp__njcb-kb__*` 放行路径确认（大概率现名单已覆盖，零改动）；
5. `tests/`：compose 断言新槽各节、config 新键反例、collector 纪律关键短语防回归；
6. `docs/seams.md` + `njcb-expert-docs/OVERVIEW.md` 同步；CHANGELOG。

**内网待验证后微调项**（不阻塞实施）：njcb-kb 列目录工具名与字段、周报命名规范——影响的只是水位线解析示例写法（模板文本里的一个正则），不影响架构。

## 6. 拍板问题 → 答案

1. 选 A / B / B+C？——**B，不含 C**。缓存新鲜度完全由惰性触发 + 自限流保障。
2. kb store 命名——见 §7：`kb-digest` + `chat-digest`（中文名被 CLI 硬拒，ASCII 语义对称对为唯一可行解）。
3. 数字调整——自限流 **6 小时**维持；重采窗从 3 上调为 **4**；保护窗定为 **2 周**（依据：周五统一上传 → 上传当周+修订周为快变期）。
4. 若含 C——不适用（不含）。

## 7. 拍板记录（2026-12-18）

| 项 | 定稿 | 依据 |
|---|---|---|
| 方案 | **B（惰性触发 + collector 子会话）**，不含 C | 用户 m00100 |
| 空间命名 | 知识库缓存 **`kb-digest`**；会话纪要 **`chat-digest`** | mnemon CLI 拒中文 store（本机实测 `Error: open database: invalid store name: "知识摘要"`）；compose.js `MEMORY_STORE_ID=/^[A-Za-z0-9][A-Za-z0-9_-]*$/` 同步约束。digest 语义（摘要缓存）+ 主体（kb/chat）最直白，且与既有 slug 校验零冲突 |
| 会话空间迁移 | 代码默认与部署文档改用 `chat-digest`；`wikiMemoryStore` 本就用户可配，旧 `llmwiki` 数据不强制迁移 | config.js 无硬编码默认 |
| 周报节奏 | 每周五统一上传（用户确认）→ 保护窗 2 周、重采窗 4 周、自限流 6h | 参数写进 collector 纪律默认值 |
| 不含 C | schedule_create 相关文本一律不进模板/文档（含"部署建议加定时"也不写） | 用户 m00100 |
| 写通道收敛（2026-12-22 内网取证） | collector 只用 `mnemon_remember`/`mnemon_forget` 工具；**建空间移出运行期**，改由 `scripts/provision-mnemon-space.mjs` 在终端预建；旧「bash 跑 mnemon CLI」回退删除；`collectorStatePath` 见下一行（同日先改相对路径、旋即退役）。 | 子会话文件工具在宿主沙箱（workspace-write）下写 `~/.mnemon`/`~/.dsh` 恒 `Operation not permitted`，danger-full-access 不转交记忆工具及其委派子代理；详见 docs/seams.md §20 S18 |
| 状态载体（2026-12-22 二次拍板） | 采集状态**不是文件**，是 `collectorStateStore`（默认 `kb-state`）空间里带 tag `state:kb-collector` 的一条全局记忆；缓存条目正文首行 `源：<源文件名>`，旧 id 按此从库内反查，状态不存映射；`collectorStatePath` 退役（残留键 fail loud 报迁移）；通道不可用上报 `KB_STATE_UNWRITABLE`，不留工作区镜像（用户 m00340 拍板「单一真相」） | 方案 a（工作区相对路径）当天被否：沙箱可写但水位线随项目走，换目录即重新全量（用户 m00336）。方案 b 旧 objections（读-改-写过去重语义、运维不可 `cat`）由「条目自带身份 + 以库内为准自愈」化解；方案 c（引擎侧持久化）仍触宪法红线 4，未采纳。详见 docs/seams.md §20 末段 |
