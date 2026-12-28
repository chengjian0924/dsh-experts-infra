# 交接文档：功能清单与内网续开发计划

> 快照时间：2026-12-21 · HEAD `0db6594` · `npm test` 391/391 绿（本地实测；`scripts/smoke.mjs` 全模块加载冒烟已入 CI）
> 用途：本机开发暂停，后续在**内网 dsh** 中按本文档继续。与本文冲突时，以 CLAUDE.md（宪法）、
> CHANGELOG.md（逐条变更记录）、docs/seams.md（接点台账）为准；本文是索引，不是事实源。

---

## 一、已开发完成的功能（按里程碑）

所有接点均有源码出处（CLAUDE.md 台账 / docs/seams.md 各节），运行时冒烟 R1–R4 已闭环（seams §6/§8）。

### 引擎核心（M1–M6）

| 里程碑 | 交付 | 关键文件 | 验证状态 |
|---|---|---|---|
| M1 `@专家`文本检测 | `agent/pre-step` 扫描用户消息命中花名册词条，注入等价 invocation + 技能全文；exact/prefix、最长优先、歧义反问、回合幂等 | `src/mention.js` | headless 端到端已验证（`tests/fixtures/e2e/`） |
| M2 `advice` 工作流模板 | 只读咨询、结构化建议报告（结论/依据/风险/待办）、合规与脱敏红线 | `src/compose.js` | 单测 + 组装断言 |
| M3 会话总结 → LLM Wiki | 专家回合后 `ctx.llm.stream` 生成结构化总结，硬规则脱敏自检；双 sink：`wikiSink=file`（`<dshHome>/experts/wiki.md`）/ `mnemon`（经 `mnemon` CLI 写记忆空间）。触发口径 `wikiTriggerScope` 默认 `skill-load`（装载过团队技能**或**派遣过专家；`expert-load` 档连 `@单专家` 装载也留痕，条目署名到该专家、总结尾节改用「建议」），跳过路径落 `skipped-*` 事件并在面板运维行回显 | `src/wiki.js`、`src/memory.js`、`scripts/wiki-{archive,compact}.mjs` | headless 端到端已验证；2026-12-23 修「简单问题不触发写入」 |
| M4 外发门控 | `tools/pre-execute` 按 `subagent/catalog` 血缘在专家树内 deny `egressBlockedTools`（默认 `web_*` 通配）；wiki 读硬拦截；自身异常 fail-open | `src/egress.js` | headless e2e（`m4-egress-e2e.json`） |
| M5-1 团队热更新 | 分层非递归 fs.watch + debounce 失效技能目录/词典缓存；watch 不可用自动退化 mtime+size 轮询（Node18/20/22 × ubuntu/windows 可移植） | `src/watch.js` | 单测 13 + 接线 e2e 3 + 真实 fs 冒烟 |
| M5-2 modelHint 审计 | `subagent/descriptor` 事后一致性校验，偏差单条告警（无会话内容）；`modelHintAuditEnabled` 默认 true。**硬强制不可达**（seams S6），只审不拦 | `src/modelhint.js` | 单测 7 |
| M5-3 `@` 冲突仲裁 | 限定语法 `@团队名/专家id`；`mentionArbitration=ask`（默认）/`nearest`；修复自家 id 自我碰撞误判 | `src/mention.js` | 测试 +16 |
| M6 知识通道（MCP） | `team.json` 可选 `knowledge.mcp.server`（名字规则 `[A-Za-z0-9_-]{1,32}` 与 harness 同源）；模板注入知识纪律；`egressMcpAllowServers` 放行名单。2026-12-28 第十五轮补 `knowledge.notes`：指向团队目录根下的库内实况文件（`KB-NOTES.md`，两个单行分节 `检索实况`／`采集手册短式`），由 `src/manifest.js` 解析成 `manifest.kbNotes`、装配层注入——**改措辞走 watcher 热生效，不必重启宿主** | `src/mcp.js`、`src/manifest.js` | 测试 +25（notes 侧另 +16） |

### 面板与交互（M7–M9、M11–M12）

| 里程碑 | 交付 | 关键文件 |
|---|---|---|
| M7-1/1b 只读专家面板 | 可选 `webServer` 路由 `GET /api/dsh-experts/teams`（每请求重扫，与 M5-1 联动）+ 浏览器模块：侧栏图标 + `main` 槽面板，卡片网格 → 团队详情；主题 token 全跟随 | `src/web.js`、`client.js` |
| M7-2 `@` 提及菜单 | 输入框 `@` 下拉追加专家团分组；后演化为「专家/专家团」双 Tab、Tab 就地展开（宿主原生 drill）、插入中文显示名 | `client.js`（seams S10） |
| M7-2a/2b 会话输入栏「专家」按钮 | `conversation.input.left` 槽按钮 + 宿主 Menu 原语下拉（固定高滚动、团队分组、搜索筛选） | `client.js`（seams S11/S12） |
| M8 活配置写通道 | 面板经 `configForms`/settings 写 volatile 键（写后即 `fiber.resolveConfig`，不重启）；schemastery 必须 ESM import 加载（require 桥有 `ERR_REQUIRE_ASYNC_MODULE` 竞态，已修） | `src/schema.js`、`client.js`（seams S13） |
| M9 面板容器契约 | 面板根自持 `height:100%+overflowY:auto`（宿主中列不滚）；Modal 尺寸契约（seams S14） | `client.js` |
| M11 面板中文化改版（8 轮 follow-up） | 卡片加高一行两列、团队/专家编辑弹窗全中文重排、逐专家编辑弹窗、详情弹窗徽章与标题同行（计数小字垫标题下） | `client.js`、`tests/panelform.test.js` |
| M12 collectorEnabled 活键 | 面板运维行可直接开关采集，写后下一次装配生效 | `src/schema.js`、`client.js` |

### 知识库采集（M10，方案 B）

- 惰性 collector：团队入口会话首回合后台派遣 collector 子会话，把知识库全部分类（12 部门月报 +
  宏观战略）的要点缓存进 `experts-kb` 记忆空间；水位线记 `YYYY-MM` + 保护窗＝当月不入采（月报次月上旬上传，
  涉最新/本月直查源库）+ 重采窗按 `deliverTime` 向旧滚 4 周兜修订。
- 双空间隔离：`experts-kb`（KB 缓存）/ `experts-wiki`（会话纪要），互不污染召回；store id 必须 ASCII slug
  （mnemon CLI 拒中文名）。
- 采集状态落在 `collectorStateStore`（默认 `experts-kb-state`）空间里的**一条全局记忆**（tag `state:kb-collector`；2026-12-22 二次拍板，文件形态 `collectorStatePath` 已退役——子会话文件工具受 workspace-write 沙箱限制，且工作区相对路径会把水位线绑死在单个项目上，见 docs/seams.md §20）；读写都在采集子会话的 mnemon 记忆工具里发生，引擎只渲染文本；
  自限流 `collectorMinProbeHours=6`。
- 单条 remember 上限 8000 字符，超限引擎侧分片（seams 台账）。
- **2026-12-21 拍板：随包默认关闭**（`collectorEnabled` 仅 `DSH_EXPERTS_COLLECTOR=1` 或面板活键开启）。

### 内置团队与交付协议（NJCB）

- `teams/njcb-digital-banking/`：1 总经理（director，coordinator）+ 12 部门经理，共 13 专家；
  `workflow: advice`；`displayName` 中文展示名，**展示层只用中文名，id 退为内部协议**（2026-12-18 拍板）。
- 装载边界（2026-12-26 拍板，规则见 README「三档装载边界」）：团队候选 `modelInvocable:false`
  （模型不能自选专家团，`skill` 工具会抛 `SKILL_NOT_MODEL_INVOCABLE`）；五类内部件
  `modelInvocable:true` + `userInvocable:false`（用户 `/`、面板列表不展示，由已装载正文按名装载）；
  单专家路径只注入该专家人设卡 + 单专家协议，超出职责提示改走专家团、不扩权。装配体积：
  团长件 18,793B（旧单件 58,171B）/ 总经理件 19,583B / 人设件 7,341B / 采集件 9,180B / 单专家件 6,785B。
- 双层交付协议：A 层 ≤500 字结构化回传体（report 通道，唯一默认回传）；B 层全文仅在用户追问现场展开或
  明确要求归档时落盘 `expert-reports/`（已入 .gitignore）；禁止 lead 用 skill 重读技能、免校验循环。
- 团队目录 `team.json` 已声明 `knowledge.mcp.server: "kb"`（2026-12-25 从 `njcb-kb` 改名对齐）——
  内网由真实 `kb-config` 提供该 server（装载状态见二·A）。本仓曾有的零网络镜像 `mock-kb/`
  （`@local/njcb-kb-mock`）连同假语料与生成脚本已于 2026-12-28 随内网部署一并删除；
  `serverName` 恒为 `kb`，同一 profile 只能装一个。

### 结构性拍板（防回潮）

- 用户自定义团队通道（项目 `.dsh/experts`、用户 `$DSH_HOME/experts`、`teamDirs`、new-team 脚手架）
  已于 2026-12-17 拍板**移除**：发现仅随包 `teams/` 一层（rank 600），同名冲突 fail loud；
  残留配置键报未知键。宪法与文档已同步（CLAUDE.md「发现仅一个固定层」行）。
- M13 死代码清算：删 refresh 死路由/死函数/死词典键，多余 export 转私有。
- S17 事故收口（`0db6594`）：插件会话记录**只允许**走 `src/record.js`（宿主 `appendPluginRecord`
  ignorable 通道）——裸 `session.append` 自定义类型会因存储契约的封闭词汇表把整条会话打成
  「历史加载失败」；guard 已锁死字面量与裸 append，存量坏日志用 `scripts/repair-plugin-records.mjs`
  补标记（关应用后 `--apply`）。**注意**：该脚本 2026-12-21 的产物是单帧 zstd，违反「首帧只含
  header 一行」的列表契约，会让会话从 GUI 静默消失（seams.md §21）；用
  `node scripts/reframe-session-log.mjs --all --apply` 复原（只改帧边界，不动内容）。

---

## 二、未完成 / 开放事项

### A. 知识库通道（MCP 服务器名 `kb`）部署配置（**用户明示 2026-12-21 暂无法确定**）

这是 **M10 采集缓存生效的前置条件**。插件侧（M6 声明、纪律注入、门控放行名单、M10 collector 策略）
已全部就绪，缺的是内网侧的基础设施决策。到内网后按以下顺序敲定，全部满足才可开启采集：

1. **`kb` MCP server 本体**：内网已提供 `kb-config-1.7.2.tgz`（`@deepseek-ai/dsh-kb-config`，stdio + Python 桥接
   内网适配服务，12 工具面 `kb_list_spaces`/`kb_query_knowledge`/`kb_find_files`/`kb_search`/`kb_ask`/…）——
   server 名恒为 `kb`，与 team.json 一致（`src/manifest.js:259` 要求 `[A-Za-z0-9_-]{1,32}`）。
   待确定的是**登录要素**：`KB_APP_CODE`/`KB_LOGIN_NAME`/`KB_PUBLIC_KEY`/`KB_BASE_URL` 由谁发、走面板还是
   `cordis.patch.yml` 的 `env`（后两者非 volatile，面板写会被拒，须改补丁后重启宿主）。装真实包前必须先停用/卸载
   本仓 `mock-kb` 镜像已删除（含 docs/KB-CONFIG-MIRROR.md 对照台账），不再存在重名互斥问题。
2. **在 dsh 宿主注册**：写入内网 profile 的 MCP 配置（`dsh-mcp-client` 侧），插件不枚举宿主配置、
   不校验服务器装载——名字错了由专家按模板上报 blockers（M6 设计边界）。
3. **门控放行**：`egressMcpAllowServers: ["kb"]`（否则 M4 会拦掉专家树内的 `mcp__*` 调用；默认空＝未启用门控）。
4. **派遣容量**：宿主 `subagent.maxDepth`（默认 1，GUI 设置卡「最大递归深度」，volatile）。
   **2026-12-26 三档边界后，默认 1 就能跑完整多专家流程**：入口会话（depth 0）直接派遣总经理子会话
   与每位 specialist 子会话（各＝depth 1），采集子会话同形；总经理只回研判清单、自身不再往下派
   （此前 entry→lead→specialist 需要 ≥2，实测 `SubagentDepthError: subagent depth 2 exceeds maxDepth 1`）。
   `maxDepth=0` 时任何子会话都起不来，团长件第 0 步的显式降级路径接管（当前会话直答 + 标注未经专家复核，
   禁止冒充专家人设）。见台账 maxDepth 行、docs/seams.md §20d。
5. **mnemon 依赖**：`wikiSink=mnemon` 且内网机器装有 `mnemon` CLI。**CLI 不再要求出现在宿主
   PATH 里**（2026-12-22 起插件运行期自寻：`wikiMemoryBin`（含分隔符即只用它）→ `$MNEMON_CLI_PATH`
   → PATH → `~/.local/bin` → `/opt/homebrew/bin` → `/usr/local/bin` → `/usr/bin`，与宿主
   `findMnemonCommand` 同序；npm 软链入口按宿主判据改走 `execPath + ELECTRON_RUN_AS_NODE=1`，
   所以镜像里没有 `node` 也能跑；全落空才 `MNEMON_CLI_NOT_FOUND`）。装在非标准目录时才配
   `wikiMemoryBin` 绝对路径（非 volatile，改 `cordis.patch.yml` 后要重启）。**三个空间不用手建**：装载团队技能的
   入口会话在阶段 0 按 name 自检（2026-12-23 起写在模板 `{{ENTRY_POLICY}}` 里，此前挂在 lead 侧导致深度不够、永远走不到）：
   `mnemon_memory_body_create` + 启用 + 哨兵验库（`experts-wiki` `experts-kb` `experts-kb-state`，
   2026-12-22 拍板由「部署期预建」改为此路径；`scripts/provision-mnemon-space.mjs` 降级为离线兜底/体检，
   与工具建的 UUID 空间互斥，同名两边都建＝两套库，见 docs/seams.md §20c）。
   两条真实约束：① **固定源按轮钉住**——根会话每轮重组 View，本轮新建/刚启用的空间本轮读不到、
   forget 不掉，**同会话再发一句即恢复**（不需要新会话或重启宿主）；委派子会话沿用父会话当轮的
   pin，跨轮恒不追认（实测连推 3 轮仍拒）。所以首用那一轮**照常派遣 collector，但走只写不读形**
   （写缓存条目 + 一条初始状态，一律不 forget，仅限一轮，见 docs/seams.md §20e）——读侧被钉住的
   那一轮库里本就没有旧条目，写侧不受该门控；
   ② **全局性要配宿主**——dsh-mnemon 的 `memorySpacesScope` 默认 `"storage"`（跟随存储范围），
   要做到「换工作目录仍可见」必须设成 `global`。
   症状对照：`recall`/`forget` 被拒而 `remember` 成功＝本轮固定源未含该空间（正常，隔轮即好）；
   面板显示「存储异常 / 数据库不存在」＝目录建了而 `mnemon.db` 没建出来（容器卷问题，README 排查表）。
6. 以上就绪后再开 `DSH_EXPERTS_COLLECTOR=1`（或面板运维行）。
   验收（在空间就绪后的**下一轮**做）：`mnemon_recall(memoryBodyIds:["experts-kb-state"])` 探活通了
   → 新建专家任务 → collector 子会话出现在 `list_agents` → `experts-kb` 有分片条目 →
   `experts-kb-state` 空间出现 tag `state:kb-collector` 的水位线条目（`mnemon search "lastProbe" --store experts-kb-state`）。
   collector 若上报 `KB_STATE_UNWRITABLE` 且回执含 `outside pinned Source view`，就是这一步的顺序错了，
   不是空间没建：手册规定此时整轮不写（防只写不读堆积）。

### B. GUI 实证确认（低风险，需目检）

- ~~详情弹窗 Modal `title` 收 JSX 未实机目检过~~ —— 已了结（`690ebd2`）：asar 复验证实
  `title: string` 是硬契约（aria-label 会被字符串化成 "[object Object]"），详情弹窗已改用
  `headless` 形态自定义标题行。剩余目检项收敛为一条：**headless 版详情弹窗 + M13 清算后的
  面板全量回归，GUI 目视一轮**（重载页面即载最新 client.js——装机 symlinks 直指仓库）。
- 修记录通道后需实测：此前报「历史加载失败」的会话（31a8e6a8 / dc635065）在跑过
  `node scripts/repair-plugin-records.mjs --apply`（关应用后执行）+ 重启应用后能正常打开。
- mention 两条语义需在 GUI 目检（2026-12-28 改，单测已锁但真实输入路径未走）：
  ① 输入 `@数字银行管理部总经理助手 是谁`——`exact` 边界拒绝，期望看到**一行确认提示**
  （"最接近的是 @数字银行管理部总经理…确认之前不要装载"），而不是静默无反应、也不是直接装载团队正文；
  ② 输入 `@数字银行管理部总经理 帮我看这份材料`（空格分隔）——应直接注入团长件。
  若内网用户普遍省略空格，把 `mentionMatchMode` 配成 `"prefix"`（连写即命中，代价是 `@director-general` 会命中 `@director`）。
- 采集手册与派遣/报告口径的改动全部落在**装配文本**里，装机为 symlink、正文每次现读盘，
  但 `src/*.js` 驻留内存——**须重启宿主**才能让 `compose.js` 的改动生效（2026-12-28 曾因半升级态报
  `TEMPLATE_MISSING: ... unknown placeholders: COORDINATOR_TITLE`）。重启后按新正文复测一轮 persona/solo 装载。

### C. CI 证据缺口

- 缺口已补上（2026-12-21）：fork Actions 恢复运转，run **#42/#43**（HEAD `e294911`，
  ubuntu/windows × Node 18/20/22 六腿）全绿取证；#44（`d4f9ef3`）已完成；#45（`0db6594`）
  推送即触发（含新 smoke 步骤）。内网迁移时把该 workflow 平移到内网 CI 即可；
  每轮续开发仍应留下一轮矩阵绿 run 编号作证据。

### D. 接点上限类（已按设计降级，不是待修 bug）

- modelHint 强制路由不可达（seams S6）→ 只做事后审计告警。
- M6 不校验 MCP 服务器装载 → 通道不可用时专家上报 blockers。
- M4 门控按工具名匹配，不拦 shell 内网络命令、非沙箱级强制（内网环境 2026-12-17 拍板可接受）。
- 逐字重复 `skipped` 回执的 id 是幽灵 id，不得写入采集状态（seams mnemon 台账行）。
- 会话记录通道宿主侧标注「保留给实验包」（seams S17）→ 我们仅用它承载**可丢的审计记录**，
  通道不可用时单次 warn 后静默跳过（会话状态重建不依赖这些记录）。

以上降级与 E 节不做项已固化为测试防线（`tests/guard.test.js`
'guard: settled product boundaries' 组 + S17 记录通道锁）：src/ 禁网络原语、egress 禁
child_process、禁 subagent 硬 `model:` 路由、LEAD_LABEL 边界、已删配置键防回潮、
`plugin:dsh-experts` 字面量与裸 `session.append` 仅限 `src/record.js`。新增不做项时补防线，
不要只写文档。

### E. 明确不做（宪法拍板，防止顺手做出）

`develop` 工作流模板、用户自定义团队通道、按专家强制模型路由、团队市场/远程安装、`.agents` 系根目录、
文件 watcher 之外的热更新机制。
（安装类动作恒在插件管理，本插件只做跳转入口——M12.2 拍板，见 CHANGELOG。）

---

## 三、内网续开发指南

### 迁移

- 外网 git 不可达时用 `git bundle create dsh-experts.bundle --all` 携带全史（remote:
  `chengjian0924/dsh-experts-infra`，upstream: `libinyam/dsh-experts`）。
- 零运行时依赖、零 devDependencies、无构建步骤：目标机只需 **Node ≥ 18**，clone/解包即可跑
  `npm test` 与引擎。
- 装插件：以 bundle 目录为目标，经宿主 `plugin_manager install_bundle`（或按 README「安装」章节
  手工放入 profile）；配置写 `cordis.patch.yml` 的 `dsh-experts` 段，全部键有 env 覆盖，含义见
  README「配置」表。

### 代码地图

| 位置 | 内容 |
|---|---|
| `src/index.js` | 插件入口：`apply(ctx, config)`，接线 provider / pre-step / pre-execute / 事件分发 |
| `src/manifest.js` `src/teams.js` `src/paths.js` | team.json 严格 schema、发现与校验、路径边界（红线 5 集中处） |
| `src/compose.js` | 五类正文组装（2026-12-26 三档边界）：团长件 `experts-<team>`（花名册/升级矩阵/模板/约定 + 第 0 步入口义务 `{{ENTRY_POLICY}}`，**不内联人设卡与作业手册**）、总经理件 `coordinator-<team>-<id>`（本人卡 + `{{KNOWLEDGE_POLICY}}`/`{{WIKI_READ_POLICY}}` + 清单形状 + 交付结构）、人设件 `specialist-<team>-<id>`、采集件 `collector-<team>`、单专家件；`{{COLLECTOR_POLICY}}` 槽位已删除 |
| `src/mention.js` `src/watch.js` `src/mcp.js` `src/wiki.js` `src/memory.js` `src/egress.js` `src/modelhint.js` | M1/M5-1/M6/M3/M4/M5-2 各引擎模块 |
| `src/record.js` | S17 共享会话记录通道（`appendPluginRecord` + ignorable；全仓唯一允许出现 `plugin:dsh-experts` 字面量的文件） |
| `src/web.js` `client.js` `src/schema.js` `src/overlay.js` | 面板路由、浏览器模块（@菜单/输入栏按钮/编辑弹窗全在此）、活配置 schema、teamEdits overlay |
| `src/config.js` `src/errors.js` | 配置键单一事实源（三处同步守护测试盯它）、`pluginError`/`ERROR_CODES` |
| `teams/njcb-digital-banking/` | 唯一内置团队（team.json + TEAM.md + experts/*.md 13 卡） |
| `tests/` 23 个 `*.test.js` + `tests/helpers.js` + `tests/fixtures/e2e/` | 449 例：单元 + 宪法守护（guard.test.js）+ 帧契约守护（session-frames.test.js）+ headless e2e 夹具 |
| `scripts/` | 用户显式执行的 CLI：validate-team、wiki 归档/压缩、`smoke.mjs`（CI 全模块加载冒烟）、`session-frames.mjs`（**会话日志 zstd 帧契约单一事实源**：移植宿主 `scanZstdFrames`、`compressLogFrames` 首帧独占 header + ≤64KiB 整行分帧 + 写后自检、`firstFrameViolation` 体检；node zlib 优先，`zstd` CLI 兜底）、`reframe-session-log.mjs`（把单帧日志重排成可列出的帧结构，**只动帧边界不动内容**，`--all` 兼全库体检，留 `.bak-reframe-<utc>`）、`repair-plugin-records.mjs`（S17 存量装修：补 `ignorable` 标记；写出已改走帧契约模块）、`diagnose-live-config.mjs`（生效配置/装载态离线诊断）、`diagnose-mnemon-store.mjs`（记忆空间库离线体检：CLI 定位、dataDir 同源、挂载可写、逐空间 db、探针等价、`--probe` 现建现删）、`repair-session-tail.mjs`（会话尾部空 tool call id 的断修：provider 返回空 id 工具调用被照写 → 严格读取器整库拒载「历史加载失败」，脚本截掉中止步尾行并留 `.bak`，默认 dry-run；写出同样走帧契约模块） |
| `docs/seams.md` | 全部 harness 接点的实证记录（S1–S17），新接点先记台账再写代码 |
| `CHANGELOG.md` | Unreleased 段按时间倒序记录全部拍板与细节（含历史条目不可改写的惯例） |

### 续开发规矩（摘要，全文见 CLAUDE.md）

1. 动手前读宪法；新 harness 接点必须有源码出处并先入台账（装机版 asar 可用
   `ELECTRON_RUN_AS_NODE` 读实码取证）。
2. Fail loud：无效输入抛 `pluginError(msg, ERROR_CODES.*, details)`，消息带精确路径与字段。
3. 团队是数据不是代码；引擎只读（scripts/ CLI 与 mnemon sink 除外）；路径不出团队目录。
4. 改配置键必须三处同步：`src/config.js`、`cordis.patch.yml`、README 配置表（guard 测试红）。
5. 提交前 `npm test` 全绿；文档惯例：CHANGELOG 记拍板与理由，seams 记接点证据。

### 内网开工顺序建议

1. 迁移仓库 + `npm test` 首跑（确认 Node 版本与换行不受影响）。
2. 装插件 + GUI 目检面板（二·B：headless 详情弹窗回归目检 + repair `--apply` 后坏会话可开验证）。
3. 敲定二·A 的 `kb` 通道部署配置（真实包已到手，第一个决策点变成登录要素的发放与注入通道）。
4. 把 fork Actions 的双 OS × Node 18/20/22 矩阵平移到内网 CI（外网取证见二·C，已恢复运转）。
