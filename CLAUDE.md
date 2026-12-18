# dsh-experts 宪法

本文件是这个项目的最高工程约定。每次会话动手前先读本文件；宪法与代码冲突时，要么改代码，要么显式修订宪法并说明理由——不许静默偏离。

## 业务红线（违反即回滚，没有例外）

1. **不猜 harness API**。与 DeepSeek Harness 的每一个接点（服务名、方法签名、能力 flag、rank 语义）必须有 deepseek-harness 源码出处。本文件末尾的「接点台账」记录已验证接点及其出处；新接点先验证、记台账、再使用。查不到出处的能力：降级到已验证路径，或阻塞并告知用户，绝不臆测字段名。
2. **Fail loud，不静默降级**。任何无效输入（坏 team.json、丢失卡片、非法路径）必须抛出带 `code` 的错误，消息包含精确文件路径和原因。禁止：吞错后跳过、把无效团队静默从目录里消失、把「未采集」记成零分。用户修一个坏团队时，报错必须能一次定位到字段。
3. **团队是数据，不是代码**。引擎永不执行团队目录里的任何可执行内容；团队配置只允许结构化字段（见 manifest.js 的 schema）。不向团队开放自定义脚本/工作流代码——这条不因功能需求而放松，除非单独立项修订。
4. **引擎只读**。src/ 下的发现、校验、组装逻辑对文件系统只做读操作；例外有二：scripts/ 下用户显式执行的 CLI（validate-team 校验、wiki 归档/压缩）；`wikiSink=mnemon` 时 M3 总结经外部 `mnemon` CLI 写入 dsh-mnemon 记忆空间（spawn 外部进程、零 npm 依赖、不写本地 wiki 文件；CLI 失败 fail loud 落 `MNEMON_WRITE_FAILED` + 会话事件，绝不静默降级回文件写入）。引擎自身不做网络访问。
5. **路径即边界**。团队清单里所有文件引用（card 等）必须在团队目录内解析。逃逸（`..`、绝对路径、符号链接出目录）一律拒绝。违反它的测试必须存在且保持红敏感。

## 技术硬约定

| 约定 | 违反时什么会红 |
|---|---|
| 零运行时依赖、零 devDependencies；只用 Node 标准库 | guard: package.json 的 dependencies/devDependencies 非空即 fail |
| Plain ESM JavaScript，无构建步骤，无 TypeScript | guard: src/ 出现 .ts 文件或 tsconfig.json 即 fail；import 语法错误由 import 冒烟测试红 |
| Node >= 18 可运行（开发机 v24） | engines 字段 + CI 的 node 矩阵 |
| 所有抛错走 errors.js 的 `pluginError(msg, code, details)`，code 为稳定大写蛇值 | 代码评审清单 + guard: src/ 内 `throw new Error(` 直接出现即 fail |
| 错误码词汇表是 errors.js 导出的 `ERROR_CODES`（单一事实源） | guard: 双向同步扫描——用了未声明的码、声明了未用的码都红 |
| manifest 校验拒绝未知字段（拼写保护）、拒绝路径逃逸（含 Windows 盘符前缀与 NUL）、强制恰好一个 coordinator；内联进技能 body 的自由文本字段必须单行且不含管道符；卡片不得含 4+ 反引号围栏行 | tests/manifest.test.js 对应反例必须红 |
| 发现仅一个固定层：随包 teams/（rank 600）；用户自定义团队通道（项目/用户/teamDirs）已于 2026-12-17 拍板移除，残留配置键 fail loud 报未知键；层内同名团队 fail loud `INVALID_TEAM` 给出两个冲突路径（不再有跨层遮蔽语义） | tests/config.test.js 已删键防回归 + tests/teams.test.js dedupeBundledTeams 用例 |
| 组装出的技能 body 必须含：花名册表、每专家人设卡围栏块、升级矩阵表、工作流模板、团队约定五节 | tests/compose.test.js 断言各节存在 |
| 专家发现协议只用保守 JSON Schema 子集（type/properties/items/required/additionalProperties/enum），作为 prompt 文本协议传给 specialist | 模板内 schema 由 tests/compose.test.js 解析断言子集 |
| src/ 禁 console.log（CLI 脚本除外） | guard: grep src/ 中 console. 即 fail |
| 文本文件 LF、UTF-8、两空格缩进 | .editorconfig + .gitattributes；guard 冒烟检查 BOM |

## 产品路线（已拍板）

- v0.1（本版）：advice/review 工作流模板 + 内置 njcb-digital-banking 团队（单 director）+ 团队校验 CLI + bundle 注册。
- 明确不做（写入已知问题，防止顺手做出）：develop 工作流模板、用户自定义团队通道（项目 `.dsh/experts`、用户 `$DSH_HOME/experts`、`teamDirs`、new-team 脚手架——2026-12-17 拍板移除，不回潮）、`.agents` 系根目录、按专家强制模型路由（v0.1 仅模板提示）、团队市场/远程安装。
- 专家团运行时依赖 dsh 原生 `subagent`、`list_agents`、`send_message` 和 child-scoped `report`；lead 是真实 child，specialist 由 lead 按需启动。部署未装载这些能力时必须标记团队运行时不可用，禁止伪装成专家已执行。

## 接点台账（已验证的 harness 接点及出处）

| 接点 | 事实 | 出处（deepseek-harness@master, 2026-08-16） |
|---|---|---|
| 插件形态 | `export const name` / `inject` / `apply(ctx, config)`，cordis patch `insert:` 条目注册，config 即插件配置 | docs/user/develop/basic/index.zh.md；dsh-vision-provider 实例 |
| skills 服务 | 服务名 `'skills'`，`inject = ['skills']` | packages/skill/skill/src/index.ts `SkillRegistry extends Service`，`super(ctx, 'skills')` |
| provider 注册 | `ctx.skills.registerProvider(create)`，create 收 `{signal, invalidate}` 返回 provider，效应域自动清理，层内重名抛错 | 同上文件 `registerProvider`（L391 起） |
| SkillProvider 契约 | `{name, list(options) -> candidates\|observation, get(candidate, options) -> definition\|undefined}` | 同上 + docs/subsystems/skills.zh.md |
| SkillCandidate 字段 | name(kebab)/description/whenToUse?/invocation/source/provider/resourceBase?/rank/locator/path?/metadata? | packages/skill/skill/src/index.ts 类型定义 |
| rank 语义 | 层内重名低 rank 胜；既有惯例 100/200/300/400/500/600 | skill-filesystem/src/index.ts 常量；BUNDLED_SKILL_RANK=600 |
| dshHome 解析 | `$DSH_HOME` 或 `~/.dsh` | skill-filesystem 引用 dsh-home-paths resolveDshHome |
| subagent 工具 | `subagent` 支持 `description`/`prompt`/`run_in_background`；可继续模式返回持久 child id；子 agent 可嵌套委派 | packages/subagent/tool-subagent/src/index.ts；packages/subagent/subagent/README.zh.md |
| subagent 控制 | `list_agents` 枚举可继续 child，`send_message` 继续同一 child，child-scoped `report` 以 wakeup 消息回传父级 | packages/subagent/tool-subagent-control/src/list-agents.ts；packages/subagent/tool-subagent-control/src/index.ts；packages/subagent/tool-subagent-report/src/index.ts |
| MCP 工具命名 | 模型可见 MCP 工具名 `mcp__<serverName>__<rawName>`；serverName 须匹配 `[A-Za-z0-9_-]{1,32}`；全名超 64 字符或含非法字符时截断并附 12 位 hash 后缀（server 段恒为原文，前缀提取安全） | 装机版 `@deepseek-ai/dsh-mcp-client@0.3.0-rc.2`（app.asar 内）src/tools.ts `publicToolName` L155-161、src/index.ts:67/107；2026-12-17 实码验证 |
| webServer 路由（可选服务） | `ctx.inject(['webServer'], (hostCtx) => {...})` 接线，服务缺席自动跳过；路由形态 `WebResourceRoute`（`kind:'exact'` + `path` + `resource(request) -> Response`），同 `(kind,path)` 重复注册抛错 | cordis_inspect Service(webServer) 方法契约 + dshmarket `lib/index.js:206` inject 范式与 `lib/routes.js` 路由先例；2026-12-17 实证，详见 docs/seams.md §10 S8 |
| 浏览器 client 模块 | package.json `dsh.client = {platform:'web', immediately, inject}` + exports `./client`；`window.__ModuleLoader__.load({id, factory(require)})`，`require('react')` 取宿主 React；词典内联 + `ctx.locale.register/bind`；`ctx.slots.inject('sidebar.panellist', ...)` / `ctx.slots.register({name:'main', key, locale}, ...)`；样式只用 `--dsw-alias-*` 主题 token | templates/decoration client 模板 + dshmarket client 实码 + cordis_inspect Theme.listTokens/Slots/Service(locale)；2026-12-17 实证，详见 docs/seams.md §10 S8；main slot 滚动契约：宿主 `.centerCol` overflow:hidden、`.mainPanel` 无 overflow——面板根节点必须自持 `height:100% + overflowY:auto`，顶栏 48px 避让由宿主 `.mainPanel[data-global-panel]` 负责（AppFrame.module.css asar 实码，2026-12-18 M9 实证） |
| mnemon CLI 写入 | `mnemon remember <content> --store <id> [--data-dir <基础目录>] --cat context --imp 3 --source agent`；stdout 为单个 JSON 回执（`action` 须为 `added`(带 `id`) 或 `skipped`，其他值视为失败）；`--data-dir` 收基础目录（CLI 自拼 `data/`）；store 库不存在时自动创建；非零退出/超时/spawn 异常/非 JSON 均 fail loud | @mnemon-dev/mnemon v0.2.15 实机验证（2026-12-17：隔离 data-dir 冒烟 + llmwiki 空间 import 5 条 + remember 回执形状确认）；驱动同源用法 dsh-mnemon-provider-mnemon-native/lib/index.js:289-306；`mnemon remember --help` |
| 浏览器输入触发源 | client 模块 `ctx.get('inputTriggers')` 后 `registerSource(src)`（返回 disposer，同 trigger 内重名抛错）；source 形态 `{trigger:'@'|'/', name, order?, candidates(session, req{query,signal,...})→Promise<candidate[]>, onPick(pick)→{text:'@'+name+' '}（纯文本插入，经宿主 'slash/input-insert-text' 替换 trigger token）, warm?, lexicon?(), subscribeLexicon?(session, listener)→退订}`；order 语义：分组按 order 升序排列、小者靠上、默认 0（宿主自带 '@' source：reference=0、plugin=1，负值可置顶）；candidate 字段 name/label?/description?；candidates 抛错会炸宿主菜单 → 接点契约要求 catch 后返回 [] | @deepseek-ai/dsh-client-ui-input-trigger src/client/contract.ts:12-25 与 src/types.ts:160-242（order 语义 service.ts:103 升序排序 + types.ts:164-165「lower = higher in the list; default 0」；宿主 source order 实值：dsh-client-ui-reference src/client/index.ts:94-97 无 order（=0）、dsh-client-ui-plugin-manager src/client/plugin-reference.ts:47-49 order:1）；PickOutcome 出 dsh-client-ui-conversation src/client/contract/input.ts:58-63（'slash/input-insert-text' input.ts:85-89/165）；注册范式 dsh-client-ui-skill src/client/index.ts:80-262（onPick idiom 223-232）；宿主装载实证 plugin_manager include:ui-input-trigger（2026-12-17，详见 docs/seams.md §13 S10） |
| 会话输入栏槽位 | `ctx.slots.inject('conversation.input.left')` 注册列表元（registerOptions `{id, order, label}`；session 槽自动注入标准属性 `sessionId`/`useConversation`/`useInput`/`inputActions`/`useDocumentPortal`，GUI 无输入栏时槽不挂载、按钮静默缺席）；`InputActions.captureInsertion():TokenSpan` + `insertText(text,span):boolean`（span CAS 失败返回 false 不抛错）；`useDocumentPortal()` 返回挂到 document.body 的 portal FC（onKeyDown 为 document 级监听，焦点在浮层外也收到）；槽契约要求 fixed 浮层必须经该 portal | dsh-cordis-client-runner src/client/slot-catalog.ts:1898-1962；dsh-client-ui-conversation src/client/contract/slots.ts:409-425、src/client/contract/input.ts:277-306；dsh-client-ui-renderer src/client/document-portal.tsx；dsh-experimental-client-ui-voice-input VoiceInput.tsx:151/162/196 插入惯用法；2026-12-17 实证（ELECTRON_RUN_AS_NODE 读 asar 内实码），详见 docs/seams.md §14 S11 |
| 宿主 UI 原语 Menu | `@deepseek-ai/dsh-client-ui-primitives` exports `'./client'`（lib/client.js 编译产物）；`dsh.client.external` 声明后工厂 `require('@deepseek-ai/dsh-client-ui-primitives/client')` 取宿主单例；已验证导出 `Menu`/`IconAgentsOutlineMedium`/`IconChevronDownOutlineRegular`。Menu props：`open`/`anchor`（触发元素，aria-haspopup 包裹）/`items`（数据行 `{id,icon?,label}` 节点 + 标签行 `{type:'label',id,text}`）/`footer`（钉底 readonly MenuEntry[]）/`search`（受控 `{label,value,onChange}`，owner 过滤 items）/`onSelect(id)`/`onClose`（外点/Escape/他弹层激活/iframe blur）/`side`/`align`/`portal`（true=挂 document.body + CSS anchor positioning）。键盘走查（Tab 定居、Escape 焦点还 anchor）与外点关闭属原语职责。图标 = productIcon(glyph,weight) 引用文档 sprite、继承 currentColor，IconProps `{size?,className?}` | @deepseek-ai/dsh-client-ui-primitives@0.3.0-rc.2（app.asar 内）package.json exports + lib/client.js 导出验证 + src/client/menu/Menu.tsx JSDoc 契约 + src/client/icons/props.ts；2026-12-17 实证（ELECTRON_RUN_AS_NODE 读 asar 内实码），详见 docs/seams.md §15 S12 |
| settings 活配置写通道 | client 侧：package.json `dsh.client.inject` 加 `@deepseek-ai/dsh-client-ui-settings`（服务名 `configForms`），工厂 `ctx.configForms.get('dsh-experts')` → ConfigFormController `{getSnapshot(){status,value,revision,writable}, subscribe, set(field,value)→mutate([{op:'set',path:[field],value}])→remote.settings.mutate(ns,ops,revision), unset(field)}`（远端异常 RemoteError）；插件进程内：`ctx.inject(['settings'])` + `svc.describe()` 取 `namespace==='dsh-experts'` 的 `value`（settings-mirror 惯用法）。写路径只放行 schema 标记 `volatile()` 的字段（未标 volatile 的写抛 `Config field ... is not volatile`）；写完成即 `fiber.resolveConfig(next)`（fiber ACTIVE 时对运行中插件原重解析配置，不重启）。本机 schemastery 双层：profiles 3.18.2 无 `.volatile`、profiles/desktop 3.20.0 有 → 加载候选须实测 `factory.object({}).volatile` 为函数，无 volatile 的候选跳过（不支持时面板降级只读，不伪装可写）。**宿主 schemastery 必须经 ESM import 加载**（schema.js 顶层 await probe，候选 `<层>/lib/index.mjs` 先行、`.cjs` 仅兜底）：CJS 构建内部 `require('@deepseek-ai/cosmokit')`（纯 ESM 包）走 Node require(esm) 桥，宿主启动 ESM 图并发时该桥硬抛 `ERR_REQUIRE_ASYNC_MODULE`（"not yet fully loaded … race condition"）→ 每次重启面板只读（2026-12-18 事故，真实错误文本经诊断透传取证）；ESM import 与宿主共享模块图，加载器等待在途依赖，无桥竞态。**客户端 inject 声明契约**：client 模块导出的 `inject` 数组必须声明 apply 里读的每一个 `ctx.<服务名>`，cordis 客户端运行时对未声明属性抛 `cannot get property "X" without inject`（非 undefined）；`dsh.client.inject`（物化哪些包）与模块导出 `inject`（可读哪些服务）是两层独立声明（2026-12-18 插件管理页「未能完成同步」事故固化，回归防线 tests/panelform.test.js strictCtx Proxy + 静态扫描测试） | @deepseek-ai/dsh-client-ui-settings（client 侧 ConfigForms 服务，lib/client.js `ConfigForms extends Service(ctx,'configForms')` + get(namespace) 惯用法、SettingsForms.write）、dsh-api-settings-controller（SettingsController/RemoteError/remote.settings.mutate）、dsh-config-editor（edit→replaceConfig→fiber.resolveConfig，@cordisjs/core FiberState.ACTIVE 语义）、@deepseek-ai/schemastery 3.20.0 vs 3.18.2 volatile 实测、dsh-settings（ctx.inject(['settings']) 服务名）+ settings-mirror describe() 惯用法；2026-12-18 实证（ELECTRON_RUN_AS_NODE 读 asar 内实码），详见 docs/seams.md §16 S13 |

台账行新增时必须附出处；发现源头变更（harness 破坏性更新）时，先更新台账再改代码。
