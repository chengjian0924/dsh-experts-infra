# harness 接点台账

- 验证对象：njcb-harness `f6913dafc0`（v0.2.2-rc.5），路径 `<harness-checkout>`
- 验证日期：2026-12-15
- 验证方式：**静态实码检查**（文档 + 类型 + 实现三方对照）+ **vitest 运行时实测**（S1–S4 全部通过，见 §8）

## 1. 结论速览

| # | 接点 | 台账原判 | 本次结论 |
|---|---|---|---|
| S1 | `agent/pre-step` 改写本轮 prompt | 待验证 | **存在，可行（有约束）** |
| S2 | `turn/end` + subagent activation 事件 | 待验证 | **turn/end 存在；判定改用 `subagent/start`（更优）** |
| S3 | `ctx.llm` 插件内独立小请求 | 待验证 | **可行，先例：dsh-auto-review** |
| S4 | `tools/pre-execute` 拒绝 web 工具 | 待验证 | **可行，先例：官方权限门禁 cookbook** |
| S5 | bundle apply 的 ctx 能力面 | （新增） | **唯一真实运行时风险** |

## 2. S1 `agent/pre-step`（M1 @检测）

- 类型：`packages/core/agent/src/runtime-types.ts:351`
  payload `{ agent, messages: UserMessage[], turn, step, signal, modelSelection }`，waterfall 返回 `PreStepDecision`。
- 决策类型（同文件 :139）：`{ kind:'enter', messages }` 或 `{ kind:'reject' }`。
  **注入方式 = 返回 `enter` 且把追加的 UserMessage 并入 messages**。
- 实现证据：`packages/core/agent-loop/src/agent.ts:303` `dispatch.waterfall('agent/pre-step', …)`，
  默认 downstream 渲染 context sections 追加进 messages——证明"追加消息"是内建模式。
- 生产先例：`packages/experimental/hooks-claude-code/src/index.ts:224` 读 `messages[].content`、可 reject——监听+读取已验证；
  `packages/compaction/*` 在 serial `agent/pre-step` 改写上下文。
- 约束：每 step 都会触发（step 0 = 本轮输入，后续 step 携带工具结果）。M1 检测须限定
  `turn/step` 位置或先过滤 `UserMessage` 来源，避免重复注入。

## 3. S2 回合结束 + 专家派遣判定（M3）

- `turn/end` session 事件：`packages/core/session/src/types.ts:303`
  `{ turn: number; reason: TurnEndReason }`，`SessionEventMap` 标准事件，客户端侧 `ctx.on('session/updated', …)` 消费（先例：claude-code-mods:463、auto-review:323）。
- **判定"该回合有专家派遣"不依赖消息扫描**：subagent 包向 session log 追加
  `subagent/start` / `subagent/end` 事件（`packages/subagent/subagent/src/catalog.ts`，
  `declare module '@deepseek-ai/dsh-session/types'`），载荷 `SubagentRunInfo`
  （`types.ts`：`runId / provider / parentSessionId / id / local`），成对可按 `runId` 关联。
  `turn` 序号在事件 envelope（`SessionEvent`，types.ts:506）上可得。
- 幂等键：`(sessionId, turn)` 组合唯一——满足 M3"同 turn 不重复写"。
- 限制：`SubagentRunInfo` **无 description 字段**，"派遣的是哪个专家"只能从父会话
  `subagent/start` 工具调用记录（`tool-call/started` 的 args/label）关联，M1 的"本回合激活过专家技能"标记可作为等价信号。
- 架构注意：`turn/end` 属 session 事件、`subagent/start` 属 Cordis 作用域事件，M3 需把两者按 turn 关联——运行时冒烟确认关联可行性。

## 4. S3 `ctx.llm` 独立请求（M3 总结生成）

- 接口：`LlmRuntime.stream(options: GenerateOptions): AsyncIterable<StreamChunk>`（`packages/llm/llm/src/index.ts:206`）。
- **生产先例**：`packages/experimental/auto-review/src/index.ts:680-692`——
  注释明确"This review prompt is sent only through `ctx.llm.stream` and never enters a Session log"，
  即插件发起独立小请求、不污染会话，与 M3 需求完全同构。
- 运行时仅剩：provider/model 选择（沿用当前会话模型或 `wiki.model` 配置）。

## 5. S4 `tools/pre-execute` 门控（M4 外发拦截）

- 决策类型：`PreToolDecision = allow | deny(reason) | cancel | ask`（`packages/core/tools/src/contracts.ts:375`）。
- **官方 cookbook 即权限门禁示例**：`docs/cookbook/extension-cookbook.zh.md:26`
  `ctx.on('tools/pre-execute', async (exec, next) => ({ kind:'deny', reason }))`。
- 判定输入：`ToolExecution { name, arguments, agent?, rootCallId, token, signal }`（contracts.ts:175-240）——
  工具名可匹配黑名单；child 判定可用 `exec.agent` + subagent 树归属。
- 加固选项：`ctx.tools.guard()` 单调拒绝，后续监听者无法翻案。
- **黑名单实名**（本 fork）：`web_search`（`packages/web/tool-web/src/search.ts:366`）、
  `web_fetch`（`fetch.ts:459`）；`egress.blockedTools` 默认值应含这两个（另有 provider 包 `web-search-deepseek` 提供后端，注册名以这两个为准）。

## 6. 运行时冒烟清单（R1–R4 全部闭环，2026-12-15）

- [x] **R1 已闭环（M1 端到端冒烟）**：外部 bundle 装载路径（`dsh plugin add link:<repo-checkout>` + bundles 列表，全局 dsh 0.3.0-rc.1 headless profile）实测 `apply(ctx)` 拿到完整 runtime context：`ctx.on('agent/pre-step')` 挂载生效——会话日志出现 `source.kind=agent-inject` 注入消息（system-reminder 指令 + 8.4KB 技能全文），模型 reasoning 原样引用注入文本并真实启动 `subagent/descriptor label=njcb-digital-banking lead`（mode=continuable）。词典两条触发路径各验证一次：人设卡括注头衔（@数字银行管理部负责人，2026-12-18 已随 director 改名更新为「数字银行管理部总经理」，见 CHANGELOG）与 mentionAliases 词条（@数字银行管理部专家）。证据：`tests/fixtures/e2e/m1-mention-bundle.json`。
- [x] R2：pre-step 注入进入 `user/message` 事件（§8-S1）+ 模型按注入实际行动（R1 端到端）。
- [x] R3：`subagent/start` 可达 `ctx.on`、`session/event` 流含带 turn 的 `turn/end`（§8-S2）；turn 对齐逻辑在 M3 实现内自验。
- [x] **R4 已闭环（M4 端到端冒烟，2026-12-16）**：m4smoke profile（dsh-base + dsh-tool-web + dsh-headless + 本地 symlink dsh-experts）真实会话：主会话派遣 lead（catalog label 命中协议）→ child 调 `web_search`/`web_fetch` 均被 `tools/pre-execute` deny，错误文本以模型可见形式返回并被如实转述；child 会话日志落 2 条 `plugin:dsh-experts/egress {outcome:denied}`；child 自报告 bash curl 出网成功（印证工具名门控不覆盖 shell 网络的已声明边界）。证据：`tests/fixtures/e2e/m4-egress-e2e.json`。
- [x] R4：pre-execute deny → isError + model-facing reason（§8-S4）；"仅 child 拒绝、主会话不受影响"的判别逻辑（exec.agent 归属）在 M4 实现内自验。

## 7. 证据文件索引

| 断言 | 文件:行 |
|---|---|
| pre-step payload/类型 | packages/core/agent/src/runtime-types.ts:351, :139 |
| pre-step waterfall 调度 | packages/core/agent-loop/src/agent.ts:303 |
| 监听读消息先例 | packages/experimental/hooks-claude-code/src/index.ts:224 |
| turn/end 定义 | packages/core/session/src/types.ts:303 |
| SessionEvent envelope | packages/core/session/src/types.ts:506 |
| subagent 事件追加/类型 | packages/subagent/subagent/src/catalog.ts:46-52, types.ts(SubagentRunInfo), index.ts:158 |
| ctx.llm 独立请求先例 | packages/experimental/auto-review/src/index.ts:680,692 |
| PreToolDecision | packages/core/tools/src/contracts.ts:375 |
| 门禁示例 | docs/cookbook/extension-cookbook.zh.md:26 |
| web 工具实名 | packages/web/tool-web/src/search.ts:366, fetch.ts:459 |

## 8. 运行时实测记录（2026-12-15，全部通过）

方法：把 spike 用例注入 njcb-harness 工作区 `packages/core/agent-loop/tests/`，借用其现有测试设施（MockAdapter + 完整 runtime harness，同 interception.spec.ts 模式）跑 `vitest run --project thread-safe`。spike 文件用后即删，harness 工作区零残留（已核实）。

| # | 断言 | 结果 |
|---|---|---|
| S1 | `agent/pre-step` 监听收到 `{messages, turn, step}`；返回 `enter(messages 尾部追加)` 后 `user/message` 事件记录改写内容 | ✅ 通过 |
| S2 | `subagent/start` 到达 `ctx.on`；`session/event` 流可按 turn 关联 `turn/end{turn,reason}` 与 `subagent/catalog` 追加记录 | ✅ 通过 |
| S3 | 插件在 pre-step 内 `await` 消费 `ctx.llm.stream({provider:'mock'})` 拿到独立 completion；会话日志保持干净（无 summary 文本） | ✅ 通过 |
| S4 | `tools/pre-execute` 返回 deny 后，`tool/result` 为 isError 且 model-facing 文本为 deny reason；后续 listener 收到被拒调用可再放行（waterfall 顺序语义确认） | ✅ 通过 |

结果：2 failed → 修断言 → 4 passed。两条失败均为 spike 自身的 mock 适配问题（非 seam 缺陷），已记入台账附注：

1. MockAdapter 脚本按全局调用序消耗 → 回合内插 summary 请求后原脚本错位。修法是改用 `(options) => StreamChunk[]` 函数式脚本按 `options.system` 判别。真实 adapter 无此问题。
2. `tool-call` 块的 `arguments` 是 JSON 字符串而非对象 → S4 断言需 `JSON.parse`。

附注：spike 在 agent-loop 测试装配下运行；bundle 插件（cordis patch 路径）的 ctx 事件面同源（`ctx.on` + 相同事件类型），残余风险仅剩打包层，M1 首个实现 PR 在 bundle 装载下顺带回归。

## 9. 结论

**四个接点全部验证可用，M1/M3/M4 无硬性阻塞，可以进入功能开发。**

## 10. M5 接点核查（S5/S6/S7，静态实码检查 + 本机实测）

| # | 接点 | 结论 |
|---|---|---|
| S5 | registerProvider 的 control = {signal, invalidate} 可驱动技能目录热更新 | **可行（M5-1 已实现）** |
| S6 | 派遣 subagent 时强制绑定 provider/model（modelHint 强制化） | **上限：插件侧无法硬强制**，只能要求显式传参 + 事后审计；**审计链路已实证（M5-2 终裁，见 §S6）** |
| S7 | fs.watch 在本机/沙箱的可用性 | **不可假设可用**：必须降级轮询（已实现） |

### S5 provider 失效通道

- SkillRegistry.registerProvider(create: (control: SkillProviderControl) => SkillProvider)，
  SkillProviderControl = { signal: AbortSignal; invalidate: () => void }
  （<harness-checkout>/packages/skill/skill 的 types/index.d.ts；实现里 invalidate -> invalidateCache()，
  仅当该注册仍处于活跃层时生效）。
- create 在 apply 期同步调用；disposer 绑定当前 cordis 层，fiber 卸载即注销并 abort control.signal。
  插件以该 abort 作为 watcher 的唯一拆链边（不依赖未经核实的 ctx.effect / ctx.scope）。
- 官方先例：harness 自带 skill-filesystem provider 即 chokidar 变更 -> control.invalidate()。
  本插件零依赖，改用 node:fs 分层非递归 watch + mtime 指纹轮询降级（src/watch.js）。

### S6 modelHint 强制上限（M5-2 前置结论）

- subagent 工具的 provider / model / reasoning_effort 字段是条件化的：仅当 host 配置
  modelSelection: true（默认 z.boolean().default(false)）且该 provider 声明 capabilities.agentOptions
  时才进入工具 schema（<harness-checkout>/packages/subagent/tool-subagent/src/index.ts）。
- 拦截层无法补位：PreToolDecision 只有 allow | deny | cancel | ask，契约明文排除入参改写
  （"Input rewriting is excluded"，packages/core/tools/lib/types/contracts.d.ts）。
- 结论：插件侧可做的是 (a) 模板要求 lead 显式传 provider/model；(b) 事后审计实际派遣模型做事后一致性审计与偏差告警。真强制需 host 开 modelSelection，属 seam 上限。
- 未发现可枚举工具 schema 的公开接口（ToolsService 无 list/definitions），故无法先验探测 modelSelection
  是否开启，只能由实际派遣观测反推。

补充核查（M5-2 实现前最终确认，均经 harness 实码核实；2026-12-16 按装机版修订）：

- **descriptor 字段形态随 harness 版本分叉**（此前"continuable descriptor 携带
  agentProvider/agentModel"的结论出自旧快照，对当前装机版为假）：
  - 0.2.2-rc.5 快照（njcb-harness 检出 f6913dafc0，2026-12-15）：manager.ts:344 在
    agentOptions 有值时把 agentProvider/agentModel/agentReasoningEffort 写入 descriptor；
  - 装机 0.3.0-rc.1（`@deepseek-ai/dsh-subagent`）：manager.ts `startLocalNamed` 只传
    `{mode:'continuable', provider: spec.provider, label: spec.label}`——agentOptions 仍经
    resolveChildAgentOptions 解析为 initialModel（requireInitialModel），但不进 descriptor。
    真实 child 会话日志佐证：descriptor data 仅 `{version, mode, provider:"spawn", label}`。
    读端 `agentModel` 仍在（descriptor.ts 解析路径、model-selection resume 逻辑），属前向兼容字段。
  - 审计器实现为双路径：descriptor 带 agentModel 立即审（兼容旧版/未来版）；不带则等该 child
    会话自己的 `request/context` 事件（data.model / data.provider），首个即审、多轮不重复。
- **实际模型信号源 = child 会话自身的 `request/context` 事件**：事件类型与字段
  （contextWindow/model/provider/systemPromptUpdate）经真实会话日志核实——child 3d7a3f59 的
  该事件携带 `model:"deepseek-flash", provider:"deepseek-official"`，与 descriptor 同在
  child 日志内且晚于 descriptor 追加。
- descriptor.label 自含身份（"<team> lead" / "<team> expert:<id>" 由 compose 注入），
  审计无需依赖 catalog 血缘即可定位专家。
- child 会话事件可见性——**已实证（2026-12-16，M5-2 headless 终裁）**：depth-1 与 depth-2
  child 的 `subagent/descriptor` 和 `request/context` 事件均到达根挂载插件的 `session/event`
  监听器（m5-feed-probe 插件逐事件记录 /tmp/m5feed/feed.log；dsh-scope "events flow up"
  机制如预期）。此前 run2 child 日志 0 条 `plugin:` 记录的真因不是 feed 不可见，而是下一条
  seam（记录通道），与可见性无关。
- **plugin: 记录通道（appendPluginRecord）两条硬约束**（dsh-session-store lib/index.js
  publicationEntry / appendPluginRecord，800-866 行）：
  1. 重入守卫：`session/event` 监听器内同步 append 必被拒（"cannot reenter while another
     append is being published"，守卫按会话独立）。记录必须在 dispatch 边界关闭后提交——
     本插件以 queueMicrotask 延迟实现，run4 实测落地。
  2. 类型约束：`plugin:` 前缀类型不能走普通 session.append（会因非事件表键被拒），必须经
     `appendPluginRecord` 提交，事件带 `ignorable: true` 标记（"loss cannot affect
     reconstruction"）。
- **外部插件的 import 可解析性 seam**：profile node_modules 里的插件是 symlink，Node ESM
  realpath 后裸说明符从插件检出目录向上解析。检出目录无 node_modules（本仓库零依赖是
  刻意的），`import '@deepseek-ai/dsh-session-store'` 失败 → 记录通道降级（一次性 warn，
  审计结论只留在日志缓冲）。run3（无链，0 记录）与 run4（插件副本自带 node_modules
  symlink 指向宿主包，4 条记录全落地）的差分实证。**产品含义**：以 symlink 检出方式装载的
  dsh-experts，M5-2 审计无持久记录；宿主把包链暴露给插件时（或插件被实体安装）才落记录。
- **maxDepth seam（嵌套派遣的产品级前提）**：dsh-subagent `maxDepth` volatile 配置默认 1
  （"Default delegation depth for tools without an explicit limit"），模型可见工具 schema
  无 maxDepth 参数。lead→specialist 属 depth-2，默认配置下 lead 会直接拒绝派遣（run2 实测：
  lead 自述 "delegation depth is 1 with remaining levels 0"）。宿主需 subagent.maxDepth≥2
  （headless 可用 `--patch` overlay 改 `@deepseek-ai/dsh-subagent` config；run3 实测生效）。
  模型可见的 subagent 工具 per-call 深度参数需要 provider capabilities.depthLimit，路径未验证。
- headless 下插件 `ctx.logger.warn` 无控制台输出端：cordis 内建 LoggerService 的默认
  exporter 只写内存环形缓冲（bufferSize 1000，cordis lib/index.js LoggerService），stderr
  因此为空。审计的持久输出应依赖 plugin: 记录通道而非日志；logger.warn 只在挂了 console
  logger exporter 的宿主（GUI 等）可见。
- 终裁证据（真实派遣链 main→lead→risk，profile m5feed，njcb 网关 qwen3.6-plus，roster
  hint deepseek-v4-pro 制造真实偏差）归档于 `tests/fixtures/e2e/m5-2-modelhint-e2e.json`
  与两份 child 日志切片；risk child 的记录序列为 observed(seq4) → request/context(seq14)
  → drift(seq15)，lead child 只落 observed 记录（按设计跳过 lead 标签审计）。
- 插件侧前置缺口（已补）：metadata.expertRoster 的 modelHint 透传已交付（src/teams.js 两处映射，
  3505d2d）。

### S7 fs.watch 环境事实

- 本机（darwin / Node 26）对 fs.watch 存在 fd 限制：连续创建可命中
  EMFILE: too many open files, watch，首次 watch() 即可能失败；沙箱内同样观测到。
- 因此 src/watch.js 的契约是：watch 建不起来或中途报错 -> 自动退化 mtime+size 指纹轮询，
  失败模式是延迟而非静默。单测覆盖降级链，另有真实 fs 冒烟用例（watch/poll 两种模式都断言）。
- CI 矩阵 Node 18/20/22 + ubuntu/windows：非递归 watch 与轮询均可移植。
- **不要指望 `persistent: false` + `unref()` 能让进程退出**（src/watch.js:108/119/256）。
  实测证据：GitHub Actions `windows-latest` + Node 22 腿连续 9 次 cancelled，日志指纹都是
  `ok 31 - apply: M5-1 hot reload wiring` 之后静默 9m42s（run 49745831647、49748893218），
  后面的 tests/watch.test.js、tests/wiki.test.js 一行都没打印。泄漏源是测试里
  `apply()` 起的 watcher 没关闭，不是 real-fs 冒烟用例；修复见 4b98eab。
  同一条腿在 mac/Linux/win18/win20 全绿，本机 darwin + Node 26 用
  `process.getActiveResourcesInfo()` 也复现不出来 -> 这类退出问题只能在 win22 CI 上验证。
- **测试 teardown 的硬顺序**：先 abort（触发 close() 关 fs.watch 与轮询句柄），
  再删临时目录。Windows 上被 open watcher 钉住的目录 `rm` 不掉。
  teardown 允许用 `t.after`（nodejs.org: `context.after` added v18.13.0；
  CI 的 `node: 18` 经 setup-node 解析到 18.20.x）。此前记的「测试不使用 t.after，
  统一 try/finally」随 4b98eab 作废；若为守住 engines 下限 Node 18.0 需要回退，
  回退成 try/finally 可以，但 finally 里同样必须「先 abort 再删目录」。
- `--test-force-exit` 不是兜底：多文件模式每个 test 文件跑在子进程，父 runner 的
  force-exit 要等所有子进程退出才生效，对卡在退出的子进程无效；而且它在
  `process.allowedNodeEnvironmentFlags` 里为 false，走 NODE_OPTIONS 会报 bad option。
- CI 的 `timeout-minutes: 10`（9a3630a 加的）会把挂死的腿记成 **cancelled 而非 failure**，
  这就是「CI 一直取消」看起来不像红测试的原因。挂起类问题要查 annotation 的
  `The job has exceeded the maximum execution time`，与人工取消的
  `The run was canceled forcefully by @user` 是两种指纹。

## 11. M6 接点核查（S8，装机版实码验证 2026-12-17）

| # | 接点 | 结论 |
|---|---|---|
| S8 | MCP 工具名形如 `mcp__<server>__<tool>`，可按 server 段做 egress 放行 | **可行（装机版实码验证）** |

- 验证对象：运行中的 Desktop 安装（asar 内 `@deepseek-ai/dsh-mcp-client@0.3.0-rc.2`），
  非 njcb-harness 快照——M4 MCP 门控跑在用户装机版上，以装机版为准（asar 内检索用
  `ELECTRON_RUN_AS_NODE=1` 走 Electron 运行时的 asar-aware fs）。
- `publicToolName(serverName, rawName)`（src/tools.ts:155-161）：clean case 返回
  `mcp__${serverName}__${rawName}` 原文；全名含非法字符或超 64 字符时对全名做 `_`
  替换/截断并附 12 位 SHA-256 短 hash。**server 段永远原文**（注册时已按
  `[A-Za-z0-9_-]{1,32}` 校验，src/index.ts:67/107），因此按前缀提取 server 做放行
  判定精确，不受 hash 后缀影响。
- 插件侧 `MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/`（src/manifest.js）与 harness 校验
  同字符集；`src/mcp.js` 的 `mcpServerOfToolName` 只切第一段，`mcp__x`（无工具段）
  返回 undefined 不误判。
- egress 复用 S4 已验证的 `tools/pre-execute` 通道，无新拦截接点。

### S8 M7-1 Web 面板（webServer 路由 + 浏览器 client 模块，2026-12-17 实证）

**Host 侧（数据桥，src/web.js）**

- `webServer` 为可选服务：用 `ctx.inject(['webServer'], (hostCtx) => {...})` 接入（dshmarket `lib/index.js:206` 同款范式）；服务缺席的 headless/CLI profile 自动跳过注册，插件其余功能不受影响。
- 路由用 `WebResourceRoute` 形态：`{kind:'exact', path:'/api/dsh-experts/teams', resource: (request) => Promise<Response>}`。`resource` 收 fetch 标准 `Request`（`method/url/searchParams/signal` 均可用），返回 `Response`（本实现 JSON + `cache-control: no-store`，与 webServer 拒答缓存语义一致）。同 `(kind,path)` 重复注册会抛错（cordis_inspect Service(webServer) 方法契约，2026-12-17）。
- 鉴权事实：路由不带 `auth` 字段即走默认策略，同源已登录的浏览器页直接可访问（dshmarket `lib/routes.js` 全部 API 路由同样省略 auth 字段的先例）。
- 发现按请求重跑（无二级缓存）：M5-1 watcher 的 `invalidate` + 面板刷新即可看到阵容编辑。
- 宪法红线 4 边界说明：该桥只应答 profile 自带 web server 已准入的入站请求，引擎侧无任何出站网络访问、无 fs 写。路由不接受查询参数（带参请求 400）：发现层自 2026-12-17 起只有随包 `teams/`，`?cwd=` 项目层透传已随自定义团队通道一并移除。

**Client 侧（浏览器模块，client.js）**

- 清单接线：package.json `dsh.client = {platform:'web', immediately:true, inject:['@deepseek-ai/dsh-client-locale']}` + exports `"./client"`。浏览器模块表按包名 `dsh-experts` 加载 `window.__ModuleLoader__.load({id, factory(require)})`，`require('react')` 取宿主 React（模板 templates/decoration 实证；禁止自带 React/CDN/UMD）。
- 词典内联：浏览器模块表无 JSON 加载器，且仓库无构建步骤（宪法硬约定），故 zh/en 字典以平面点键内联在 client.js；`ctx.effect(() => ctx.locale.register(NS, {zh, en}))` + `const t = ctx.locale.bind(NS)`（dshmarket client 同款）。
- 槽注册：`ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({name:'sidebar.panellist', id:'dsh-experts', order:40, label:()=>t('panel.title'), locale:NS}, SidebarIcon))`；主面板 `ctx.slots.register({name:'main', key:'dsh-experts', locale:NS, inject:()=>({t})}, ExpertsPanel)`——侧栏 id 与 main key 同名即选中寻址约定；`locale: NS` 让 label/注入属性在语言切换时刷新（dshmarket client 18756-18860 行同款形态）。ownerProps 实测形如 `{size, active}`（图标收参）。
- **main slot 滚动契约（2026-12-18 实证，M9 教训）**：宿主中列容器 `.centerCol` 为 `overflow: hidden`（AppFrame.module.css，ELECTRON_RUN_AS_NODE 读 app.asar 实码），`.mainPanel` 只有 `flex:1; min-width:0; min-height:0` 不带滚动——**滚动容器必须由 main slot 占用者的根节点自持**（`height:'100%' + overflowY:'auto' + overscrollBehavior:'contain'`），否则内容超屏部分被静默裁切。顶栏避让（`.mainPanel[data-global-panel]` padding-top 48px 扣 `--dsh-frame-top-clearance`）由宿主负责，面板不要重复加。
- 样式只引主题 token：`--dsw-alias-bg-base / bg-layer-1 / bg-layer-2 / border-l1 / border-l2 / brand-primary / label-primary / label-secondary / state-error-primary / state-warn-primary`（cordis_inspect Theme.listTokens，2026-12-17，全部 requiresLightAndDark，暗色自动跟随）。
- 面板数据流：`fetch('/api/dsh-experts/teams')`（同源，无凭据配置）；HTTP 错误与 `teams` 形状异常都进显式错误态 + 重试按钮（宪法红线 2 的 UI 端对应）；AbortController 随组件卸载取消。
- M7-1b 重设计（2026-12-17）未新增任何接点：数据流、locale、slots、theme token 全沿用上列实证；变化仅在组件组合层（卡片网格 → 详情页、搜索过滤、`/` 聚焦与 `Esc` 返回的 window keydown、模型侧状态机）。搜索/键盘交互属纯浏览器能力，无宿主接点可引。本地走查页 `docs/spikes/panel-preview.html`：`window.__ModuleLoader__` 桩捕获真实 client.js + 迷你 React shim + fetch 桩，非生产代码、不进 npm 包。

**已知上限（v1 面板）**

- 固定目录：发现层只有随包 `teams/`，面板即全部阵容（用户自定义通道已于 2026-12-17 移除）。
- 人设卡摘要用纯字符串切分（首个 `## ` 小节的第一个非标题段），非 markdown 渲染；展开后原文 `pre-wrap` 显示。
- `immediately: true` 让模块随 web 启动即载（侧栏常驻图标需要）；不加 `engines.dsh`（版本声明格式未验证，避免装机被卡——后续单独决策）。

## 12. P2 读端接点核查（S9，mnemon 召回路径 2026-12-17）

**结论：读端迁移成立。专家 lead 在子会话内可直接调 `mnemon_recall`；M4 闸门按工具名
硬拦五个召回工具；模板纪律由 compose 注入。**

- `mnemon_*` 工具面（dsh-mnemon v0.5.69，`~/.dsh/.profiles/desktop/node_modules`）：全部
  `mnemon_*` 工具经 `ctx.tools.register` 应用级注册，无 `mcp__` 前缀；对任意会话 scope
  可见（含 subagent child 会话）；child 会话继承父会话的 pinned 记忆图。⇒ 专家 lead 调
  `mnemon_recall` 无需宿主额外接线；同时也意味着召回路径必须纳入 egress 门。
- `mnemon_recall` 契约：省略 `memoryBodyIds` 时搜索全部 pinned 活跃空间；结果条目含
  `createdAt`/tags/entities/memoryBodyName（本机实测命中 llmwiki 空间）。技能 body 的召回
  纪律按「合法 store id（`/^[A-Za-z0-9][A-Za-z0-9_-]*$/`）→ `memoryBodyIds:["<store>"]`，
  否则省略」给出确定性参数指引。
- 读写闸门边界：读门拦 `mnemon_recall`/`mnemon_related`/`mnemon_memory_bodies`/
  `mnemon_view_route`/`mnemon_view_action`（按工具名匹配）；`mnemon_remember` 是写路径
  永不入读门——M3 的 mnemon 写端本身走外部 CLI spawn（不经过工具管线），工具形态的
  `mnemon_remember` 也只受写侧约束。
- 已知上限：`wikiReadEnabled=true` 时「specialist 不自调记忆工具」是模板层纪律（prompt
  约定），非硬闸门——召回工具对树内所有会话技术可达；需要硬隔离时用
  `wikiReadEnabled=false` 或 `egressBlockedTools` 叠加。召回质量取决于 mnemon 语义排序，
  无确定性保证（模板纪律已要求按历史参考处理并注明日期）。

## 13. P3 接点核查（S10，`@` 提及菜单 2026-12-17 实证）

**结论：客户端输入触发源接点成立。菜单选中插入纯文本词条，M1 `agent/pre-step`
文本检测仍是唯一认领方——菜单只负责把正确的词条放进输入框。**

**Host 侧（mention-menu 路由，src/web.js）**

- 复用 S8 的 webServer 桥新增第二条 exact 路由 `GET /api/dsh-experts/mention-menu`
  （`registerApiRoute` 共用骨架：405 带 `Allow`、带查询串 400、每请求重跑发现、
  500 透出引擎错误码；同源已登录页面可访问）。载荷 `{provider, teams, lexicon}`：
  `teams[].name` 即 team id（pick payload，也是 M1 词典必然存在的词条）；
  `label` 是 coordinator 人设卡标题（与词典同源 `CARD_TITLE` 提取）；
  `search` 是预拼接小写 haystack（skillName/team/description/whenToUse/expert id/
  cardTitle）。`lexicon` 与 pre-step `buildLexicon` 同源镜像（含
  `mentionAliases`/`mentionExtraTerms` 配置），草案装饰与引擎实际认领的词条不会漂移。
- 序列化复用 src/mention.js 的纯函数（`buildLexicon`/`toLexiconAliases`），
  服务端与 pre-step 是同一份词典实现，非第二实现。

**Client 侧（client.js mention source）**

- 服务接点：`ctx.get('inputTriggers')`（`@deepseek-ai/dsh-client-ui-input-trigger`，
  宿主 GUI profile 已装载 `include:ui-input-trigger`，plugin_manager 实查；本插件
  `dsh.client.inject` 追加该包名，`ctx.effect` 内 `registerSource` 注册、返回 disposer）。
- `InputTriggerServiceContract`（dsh-client-ui-input-trigger `src/client/contract.ts:12-25`）：
  `registerSource(src) -> () => void`，同 trigger 内重名 source 抛错。
- `InputTriggerSource`（同包 `src/types.ts:160-242`）：`trigger:'@'`、`name:'dsh-experts'`
  （菜单分组名，与宿主既有 @ 引用菜单共存按分组追加）、`order:-1`、
  `candidates(session, req{query,signal,...}) -> Promise<InputTriggerCandidate[]>`
  （candidate 字段 name/label?/description?，types.ts:49-73）、`onPick(pick) -> PickOutcome`、
  可选 `warm`/`lexicon`/`subscribeLexicon`。
- order 语义（2026-12-17 实证追加，应用户要求置顶分组）：宿主 `src/client/service.ts:103`
  按 `(a.order ?? 0) - (b.order ?? 0)` 升序排序，`src/types.ts:164-165` 注释明示
  「Menu group display order (lower = higher in the list; default 0)」；宿主自带 '@'
  source 实值：reference 无 order（=0，dsh-client-ui-reference `src/client/index.ts:94-97`）、
  plugin `order:1`（dsh-client-ui-plugin-manager `src/client/plugin-reference.ts:47-49`）。
  本插件取 `-1` 使 dsh-experts 分组排在两者之上、位于下拉最上方。
- `PickOutcome`（dsh-client-ui-conversation `src/client/contract/input.ts:58-63`）：
  `{text: string}` 纯文本插入，经 scoped 事件 `'slash/input-insert-text'`
  （input.ts:85-89/165）替换 trigger token span——选中后落在输入框的是
  `@<team-id> ` 文本，发送时由 pre-step 认领。
- 注册范式照 ui-skill（dsh-client-ui-skill `src/client/index.ts:80-262`）：
  `ctx.effect(() => { const un = inputTriggers.registerSource(src); return () => { un(); … } }, 'label')`；
  `onPick` 返回 `{'/' + name + ' '}` 同款 idiom（index.ts:223-232）。
- 候选数据不走 ui-skill 的 `ctx.remote.skills.list` 范式而走自家 mention-menu 路由：
  载荷只含菜单字段且带配置别名镜像的 lexicon，客户端保持「哑缓存 + 过滤」
  （10s TTL 单飞缓存、`warm()` 预取、`req.signal.aborted` 短路、查询按空格分词
  全 token 命中 `search`）。
- 菜单行报 `{name: 中文人设卡标题, value: team id}`、不报 label/description
  （2026-12-17 应用户要求「只显示中文名称，不要小字 id」）：宿主 MenuView.tsx:186-190
  渲染 `label ?? name` 主行，且**仅在 label 存在且 ≠name 时**追加 12px 灰阶
  `itemAlias` 小签——label 缺席时行内就只有 name 本身。因此中文名称直接放
  `name`、label 恒不报；team id 放 `value`（InputTriggerCandidate
  「Opaque source-owned pick payload」，InputTriggerCrumb 文档明示管道把 value
  「hands it straight back on pick」，controller.ts:219/586-590 实证 candidate
  原样透传），onPick 插 `@<value> `，插入词条仍是 pre-step 认领键。无 label 的
  团队回退 `name=id`。查询过滤走服务端 `search` haystack（含 id 与中文），
  打 `@njcb` 仍能命中中文名称行。`label`/`description` 留在服务端载荷供面板
  与输入栏专家按钮消费，不因菜单瘦身而丢信息。
- 失败语义（本插件唯一故意静默的失败面）：fetch/形状校验失败 → `candidates`
  返回 `[]`（当次按键菜单空、下次 `@` 重试；`warm` 同样吞错）。依据：宿主契约上
  `candidates` 抛错会炸掉宿主菜单组件，该 catch 是接点契约要求而非违反红线 2；
  同一路由的 fail loud 已由面板覆盖（500 显式错误态 + 重试）。

**已知上限（v1 菜单）**

- 选中词条是纯文本插入，不是 reference chip（`PickOutcome.insert` 是
  `ReferenceInsert` 文件/会话引用专用；ui-skill 同样用纯文本 idiom）。
- 未实现 `matchSpace`/`matchEnter`/`matchClaim`/`openReference`/`codec`
  （均为可选钩子，v1 不需要）；`lexicon()`/`subscribeLexicon` 已接（菜单数据
  到位后通知宿主重扫草案做词条装饰）。
- 与 M5-1 热更新的联动经 10s TTL 自然生效（watcher 失效不通知 client 缓存，
  最多 10s 陈旧窗口；`plugin-manager/changed` 级失效事件未接，记为后续项）。

### S10b `@` 菜单 Tab-drill（团队就地展开，2026-12-18 实证）

**结论：宿主 input-trigger 菜单原生支持「按 Tab 就地展开」的目录下降语义，
本插件据此把 `@` 菜单改为「默认只列专家团行、Tab/点 chevron 展开该团花名册」，
取代早先自造的「输入团队身份名下钻」方案（用户 m04537 否决：「应该是按 tab 键就能展开」）。**

- 取证：`@electron/asar` 未打包、`ELECTRON_RUN_AS_NODE` require('fs') 取不到
  asar → 手撕 header 解析器（offset4=uint32 headerPickleSize、jsonStart=首个
  '{' 花括号配平、baseOffset=8+headerPickleSize，walk files 树按 size+offset 抽
  字节）抽 `@deepseek-ai/dsh-client-ui-input-trigger` 的
  `src/types.ts`/`src/client/controller.ts`/`src/client/MenuView.tsx` +
  `dsh-client-ui-reference/src/client/index.ts` 实码核对。
- 契约（详见 CLAUDE.md 台账「浏览器输入触发源」行）：候选加 `drill?:boolean`
  （types.ts:40-73 JSDoc：「Tab or the row's chevron refines the query in place
  (directory descent) instead of resolving the candidate」）。controller.ts
  `arbitrate` 的 `tab` 分支（:298-312）命中 `item.drill===true` →
  `pick(src,index,'drill')` 返 'consumed'（菜单留开）；`settle`（:585-616）末
  `this.drilled = action==='drill'`，故候选/crumb 的 drill 态跨 typing 存活、
  关菜单即清。MenuView.tsx:192-213 对 `drill===true` 行尾渲染 chevron +
  `<kbd>Tab</kbd>` 提示，chevron mousedown 同走 drill 路径。`header?(session,
  {query,quoted,drilled})`（types.ts:83-115/171-335）出面包屑，`pickCrumb`
  （controller.ts:234-242）把 crumb 点选也路由到 action:'drill'；crumb 形态
  `{label,value:string,current?:boolean}`，current:true 渲染为不可点末位。
- drill 的 PickOutcome 返 `{text:'@<path>/', continue:true}`：`continue:true`
  是经 `'slash/input-insert-text'` 透传（input.ts:85-89/165）的「保持菜单开 +
  就地细化 query」信号（区别于 settling 的无 continue 关菜单）。参考宿主
  `dsh-client-ui-reference` 目录下降同源惯用法：directory 候选 name 加尾 `/`、
  `value:JSON.stringify({kind:'file',fileKind,mention})`、`drill:true`，onPick
  drill 分支返 `{text:value.mention, continue:true}`，crumbsFor 判
  `drilled && query.lastIndexOf('/')>=0`。
- 本插件落地（client.js mention source）：listing 改由 **query 路径**驱动——
  无 `/` → 折叠的团队行（每条 `drill:true`，`value={k:'t',team,mention:'@<id>/'}`，
  name=中文 displayName）；`<teamKey>/<tail>` → 该团花名册（按 tail token 过 title，
  `value={k:'e',team,title}`，无 section/description，靠面包屑表态包含）。onPick 按
  `action` 分流：drill→`{text:mention,continue:true}`（root crumb mention='@' 回团队
  列表、团队 mention='@<id>/' 下钻）；settling→团队插 `@<id> `（整团派遣）、专家插
  `@<title> `（单人），与 pre-step 认领键一致。`header()` 在 drilled 且 query 含 `/`
  时出 `[根(可点), 团队(current)]` 面包屑。
- 行为差异（有意）：折叠后**团队级列表不再按成员名跨团队浮专家**——找某人须先 Tab
  进其团队再敲标题（目录下降模型，宿主 reference 同此性质）。`value` 是 opaque pick
  payload，改 JSON 编码不破 onPick（candidate 原样透传回 onPick，S10 已证）。

## 14. M7-2a 接点核查（S11，会话输入栏专家按钮 2026-12-17 实证）

**结论：session 槽位标准属性 + DocumentPortal + InputActions 插入惯用法成立。按钮把
选中的团队/专家词条以纯文本放进输入框，M1 pre-step 仍是唯一认领方。**

**Host 侧（mention-menu 路由，src/web.js）**

- `serializeMentionMenu` 的 `teams[]` 新增 `experts:[{id, coordinator?, label?}]`：
  coordinator 恒排首位（与 manifest 声明顺序无关），`label` 复用同源 CARD_TITLE
  提取；`'@'` 下拉 source 不消费该字段，两个客户端消费同一载荷，不会漂移。

**Client 侧（client.js ExpertsComposerButton）**

- 槽位接点：`ctx.slots.inject('conversation.input.left', …)` +
  `ctx.slots.register({name, id, order, label, locale}, Component)`——
  dsh-cordis-client-runner `src/client/slot-catalog.ts:1898-1962`（kind list、
  scope session、registerOptions `{id, order, label}`；槽 summary 明示 fixed
  浮层必须 portal 到 document body）。
- 标准注入属性（dsh-client-ui-conversation `src/client/contract/slots.ts:409-425`
  SessionStandardProps）：本组件只消费 `inputActions` 与 `useDocumentPortal`
  （`sessionId`/`useConversation`/`useInput` 未用）。宿主无会话输入栏时不挂载该槽，
  按钮静默缺席——是缺席不是失败，侧栏面板与 `@` 菜单不受影响。
- InputActions（dsh-client-ui-conversation `src/client/contract/input.ts:277-306`）：
  `captureInsertion(): TokenSpan` + `insertText(text, span): boolean`。span CAS
  失败（草稿变化/提交锁）返回 false 而非抛错——组件保留待插入文本并给出
  「重试插入」提示（dsh-experimental-client-ui-voice-input `VoiceInput.tsx:151/162/196`
  同款惯用法）。
- 下拉浮层实现（2026-12-17 M7-2b 起）：手写 fixed 定位/portal/键盘接管全部移除，
  改用宿主 UI 原语 `Menu`（见 §15 S12）——组件只持有 open 状态、行数据与
  onSelect/onClose 行为，定位、层级、键盘走查、外点/Escape 关闭全部由原语负责。

**已知上限（v1 按钮）**

- 插入是纯文本 span-CAS 插入，不是 reference chip（InputActions 不暴露引用插入；
  那是 SessionInput 会话服务路径，另立项）。
- 光标落在词中间时 M1 词边界判定可能不认领该词条（与 VoiceInput 相同语义）。
- 菜单数据沿用 10s TTL 缓存（与面板、'@' 菜单一致的热更新窗口）。
- 浮层层级/裁切/键盘语义由宿主 Menu 原语负责（portal 进 document.body +
  CSS anchor positioning）；若与宿主其他浮层打架，调整交给原语层，本组件不再
  自管 z-index。

**核查方法修正（asar）**：宿主 app 为单文件 asar 包，宿主进程外的普通
grep/find 对包内路径静默落空（本仓库早前对 asar 内源码的个别「无结果」结论
源于此）。宿主内路径经 Electron 透明 fs 读取——
`ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' -e '<fs 脚本>' <包内路径>`
可在 Node 语义下打印源码行号；本节引用行号均以此法复核。

## 15. M7-2b 接点核查（S12，宿主 UI 原语 Menu/图标 2026-12-17 实证）

**结论：宿主 `@deepseek-ai/dsh-client-ui-primitives` 的 `./client` 出口可用作
`dsh.client.external`；其 `Menu` 原语承接专家按钮下拉的全部浮层职责。组件不再
手写定位/portal/键盘，浮层行为与宿主其余菜单一致。**

**包与出口（装机版 `@deepseek-ai/dsh-client-ui-primitives@0.3.0-rc.2`，app.asar 内）**

- `package.json` exports：`'./client' = {types: './lib/types/client/index.d.ts',
  default: './lib/client.js'}`；`lib/client.js` 为编译产物（~1.65MB），已验证
  导出 `Menu`、`IconAgentsOutlineMedium`、`IconChevronDownOutlineRegular`。
- 客户端接线：本包 `package.json` 的
  `dsh.client.external = ['@deepseek-ai/dsh-client-ui-primitives/client']`，
  工厂 `require('@deepseek-ai/dsh-client-ui-primitives/client')` 取宿主单例
  （与 `require('react')` 同机制，零重复安装）。

**版本窗口（2026-12-21 GitHub 源码对比 tag `dsh-v0.2.2-rc.5` /
`dsh-v0.2.3-alpha.4` 实证，兼容目标 0.2.2+）**

- `./client` 浏览器模块**仅 0.2.3+ 暴露**：rc5 的包 `package.json` 无 `dsh.client`
  字段、exports 无 `'./client'` 入口，客户端 ModuleLoader 只注册 `dsh.client` 声明的
  包，插件工厂 require 会抛 `no registered package factory`。装载必须 try/catch，
  失败时 `HOST_UI=false`：main 槽降级为提示页、composer 按钮不注入，@ 提及源与
  侧栏入口（宿主自绘下拉 + 内联 svg，零 primitives 依赖）不受影响。
- `IconAgentsOutlineMedium` 仅 0.3.0 存在；0.2.3/rc5 同语义图标是
  `IconAgentPresetOutlineMedium`。人形徽标统一走 `TeamIcon` 阶梯
  （0.3.0 名 → 0.2.3 名 → 内联 `TeamGlyphInline`），禁止再裸用任一图标名。

**Menu 契约（`src/client/menu/Menu.tsx` JSDoc + 实现）**

- 浮层职责（原语侧）：Tab 在列表内定居焦点行；Escape/Shift+Tab 关闭并把焦点
  还给 anchor 首个 button（选中行同样）；`onClose` 触发 = 外点、激活其他
  aria-haspopup 弹层、Escape、焦点移入 iframe 的 window blur。
- `portal: true`：列表渲染进 document.body，CSS anchor positioning 跟随缩放
  （可能超视觉视口）；用于祖先 overflow 会裁切内联列表的场合——本组件
  传 `side:'top', portal:true, align:'start'`（输入栏上方展开）。
- `items`：数据行 `{id, icon?, label}`（icon/label 为 React 节点）与
  `{type:'label', id, text}` 静态标签行；`footer` 为钉在滚动区下方的 readonly
  `MenuEntry[]`（hairline 分隔，滚动保持可见）——span-CAS 冲突的「重试插入」
  钉在这里。
- `search`：受控字段 `{label, value, onChange}`——owner 负责过滤 items，原语
  负责 open 时聚焦、Enter 激活首个可用结果、清除钮。
- `anchor`：触发元素（原语包一层 anchor wrapper 原位渲染）；本组件传
  chip button，`aria-haspopup='menu'` + `aria-expanded` 反映 open。

**图标（`src/client/icons/`）**

- `productIcon(glyph, weight)` 返回 `({size = 默认, className}) => <svg …
  data-icon={symbolId} aria-hidden><use href="#dsw-icon-<glyph>-<weight>"/></svg>`；
  引用 ui-theme 维护的文档级 sprite，继承 currentColor（跟随主题明暗）。
- `IconAgentsOutlineMedium`（按钮首图标）、`IconChevronDownOutlineRegular`
  （按钮尾箭头）均已验证存在；IconProps = `{size?, className?}`。

**测试策略**：tests/composerbutton.test.js 不重测原语内部的键盘/外点行为（那是
原语的职责与它自己的测试面），只驱动本组件与 Menu 的桥——anchor chip、items
数据（行序/coordinator 徽章/首字母头像）、footer 冲突重试、受控 search、
onSelect/onClose 行为、side/portal/align 常量；原语以 marker 桩替换（真原语
是编译产物，Node 侧不可渲染）。`package.json` external 声明与工厂 require 的
一致性由测试双向锁定（漏声明 → require 名漂移即红）。

## 16. M8 接点核查（S13，settings 活配置写通道 2026-12-18 实证）

**结论：客户端可以经宿主 settings 服务写本插件的 volatile 配置键；写后宿主对
运行中插件原重解析配置（不重启），引擎在发现/装配/路由各层惰性重读活状态并
自行失效缓存。三个活键（disabledTeams/disabledExperts/teamEdits）由此获得
「面板写 → 下一次发现即生效」的闭环，无需重启会话。**

M12（2026-12-21）沿用同一通道补了第四个活键：`collectorEnabled` 标量
（`z.boolean().default(false).volatile()`），面板运维行开关写它，引擎在每次
装配（teams.js loadTeam 经 index.js collectorState）惰性重读，并在
liveCollectorEnabled 里复检 wikiSink=mnemon 前置——启动后晚开也 fail loud，
不经重启。

**settings 服务（client 侧，`@deepseek-ai/dsh-client-ui-settings`）**

- package.json：`dsh.client.inject` 追加 `@deepseek-ai/dsh-client-ui-settings`；
  client 工厂内消费其 `configForms` 服务（`ConfigForms extends
  Service(ctx, 'configForms')`）。
- `ctx.configForms.get('dsh-experts')` → `ConfigFormController`：
  `getSnapshot()`（`{status, value, revision, writable}`）、`subscribe`、
  `set(field, value)`（内部 `mutate([{op:'set', path:[field], value}])` →
  `remote.settings.mutate(ns, ops, revision)`，带 revision 乐观并发）、
  `unset(field)`；`SettingsForms.write()` → `configEditor.edit()` 落盘并热
  重解析（见下）。
- 远端异常统一 `RemoteError`（`dsh-api-settings-controller` 分类），客户端
  按 message 呈现为通知，不静默吞（红线 2 的客户端面）。
- 表单渲染走宿主 config-form（schemastery schema 即表单定义），本插件在
  schema.js 内以运行时探测的宿主 schemastery 工厂构造 Config。
- 与插件进程内 `ctx.inject(['settings'])` 的 `svc.describe()`（settings-mirror
  惯用法）是同一 settings 后端的两张面：client 写、引擎读。

**volatile 语义（`@deepseek-ai/schemastery` + fiber，装机实码）**

- 只有 schema 标记 `volatile()` 的字段可经 settings 表单写；未标记的字段写
  路径抛 `Config field ... is not volatile`。本插件三个数组活键标记
  `z.array(...).default([]).volatile()`，M12 起的 collectorEnabled 标记
  `z.boolean().default(false).volatile()`。
- 写完成路径：configEditor.edit() → replaceConfig() 中
  `if (fiber?.state === FiberState.ACTIVE) fiber.resolveConfig(next)` —— 对
  运行中插件原重解析配置，fiber 状态非 ACTIVE 时退化为下次加载生效。
- 候选探测：本机存在两层 schemastery（`profiles/node_modules` 3.18.2 无
  `.volatile`，`profiles/desktop/node_modules` 3.20.0 有）。schema.js 的
  loadHostSchemastery() 对每个候选实测 `factory.object({}).volatile` 是否为
  函数，无 volatile 的候选跳过，保证只有支持活键的宿主才启用表单通道
  （不支持时 hasLiveConfig()=false，面板降级为只读，不伪装可写）。
- **加载通道必须走 ESM import（2026-12-18 只读事故根因）**：旧实现用
  `createRequire(...)(<层>/lib/index.cjs)`，而 CJS 构建内部
  `require('@deepseek-ai/cosmokit')`（纯 ESM 包）依赖 Node require(esm) 桥；
  宿主启动期 ESM 图并发加载 cosmokit 时该桥硬抛
  `ERR_REQUIRE_ASYNC_MODULE`（"Cannot require() ES Module … because it is not
  yet fully loaded … race condition"），每次重启 dsh 面板必现只读。修复：
  probe 改 async（schema.js 顶层 await），候选 `<层>/lib/index.mjs` 先行
  （exports `"."` 条件 import=./lib/index.mjs，default 导出即工厂，
  ELECTRON_RUN_AS_NODE 实机验证）、`.cjs` 仅对无 mjs 构建的宿主兜底；
  ESM import 与宿主共享模块图，加载器等待在途依赖完成，无桥竞态。

**快照 value 只是 volatile 投影（2026-12-21 采集开关恒灰事故根因）**

- describe() 的 `value = projectForm(volatileForm(schema), plainConfig(effectiveConfig))`
  （dsh-settings/lib/index.js asar 实码）。`volatileForm` 递归只保留最近祖先带
  `.volatile()` 的字段；`projectForm` JSDoc 原文 "Project only schema-declared
  fields, excluding ordinary configuration"。**结论：settings 表单快照里永远只会
  出现 volatile 键**——静态配置键（如 `wikiSink`）不可能出现在
  `snapshot.value`，拿快照门控静态键在真实宿主上恒为 false。M12 首版
  `sinkReady: snapshot?.value?.wikiSink === 'mnemon'` 因此让运维行开关恒灰
  （测试假形把 wikiSink 塞进快照值，掩盖了缺陷——假形必须按宿主投影语义构造）。
- 面板若要门控静态配置：由插件自己的 web 路由载荷回显引擎有效值。本插件
  `serializeTeams` 顶层新增 `wikiSink: resolved.wikiSink`（src/web.js），面板
  `sinkReady: data.wikiSink === 'mnemon'`（client.js），载荷缺键按未就绪处理
  （fail-closed）。回归防线：tests/panelform.test.js「M12 sink gate reads the
  payload, never the snapshot」——宿主形快照（仅四 volatile 键）+ 载荷 mnemon
  必须可写；快照谎报 wikiSink 而载荷缺键必须仍置灰。

**引擎侧活状态读取（红线 1 的「不猜 API」边界）**

- 插件进程内 `ctx.inject(['settings'])`（宿主 settings 服务，服务名已验证）
  → `svc.describe()` 返回命名空间列表，取 `namespace === 'dsh-experts'` 的
  `value` 即当前活配置（settings-mirror 惯用法）。
- readTeamState() 每次 unwrap volatile 引用（`{get()}`）并重校验三键形状，
  坏形状 fail loud `INVALID_CONFIG`（不静默降级为零值）。
- 失效策略：provider 的 catalog 与 `@` 词典缓存按「读写不对称」处理——
  web 路由每次请求比对活状态指纹（stateKey），变化即调 invalidateAll()
  失效技能目录与词典缓存；mention 注入器自身 2s TTL 快照兜底。（M8 曾注册
  `POST /api/dsh-experts/refresh` 供面板写后 ping——2026-12-21 死代码审计
  证实 client 从未发送过该请求（fetch 仅两处 GET），路由已删除；指纹比对
  本就覆盖同一失效路径。）

**风险与边界**

- **客户端模块的 inject 声明契约（2026-12-18 事故固化）**：client 模块导出的
  `inject` 服务名数组是硬边界——`apply(ctx)` 里每读一个 `ctx.<服务名>`，
  该名字必须先声明在模块自己的 `inject` 数组里；cordis 客户端运行时对未
  声明的服务属性**直接抛错** `cannot get property "X" without inject`（不是
  返回 undefined）。M8 首版在 `ctx.configForms` 处漏声明，客户端入口整体
  启动失败，插件管理页报「本页面的插件未能完成同步」。`dsh.client.inject`
  （package.json，声明模块图里物化哪些客户端包）与模块导出的 `inject`
  （声明 apply 可读哪些服务）是两层不同声明，两个都要写全。回归防线：
  tests/panelform.test.js 的 strictCtx Proxy（按 cordis 语义抛错）+
  静态扫描测试（client.js 源里所有 `ctx.<prop>` 字面访问 ⊆ 模块 inject 列表）。
- settings 服务缺席（禁用相关 bundle）时面板只读，标记「不可写」而不是隐藏
  （部署一致性：能力缺失必须可见，禁止伪装成已写入）。
- teamEdits 的卡片文本走 config.js 的 manifest 同源校验
  （MAX_CARD_BYTES/CARD_FENCE_PATTERN 自 manifest.js 导出，单一事实源），
  编辑后的卡片与文件卡片遵循完全相同的规则。

## 17. M9b 接点核查（S14，宿主 Modal 原语弹层尺寸 2026-12-18 实证）

- 接点：`@deepseek-ai/dsh-client-ui-primitives` 的 `Modal`（`dsh.client.external`
  单例，S12 同源）。用户报告团队详情弹层「展示框太小」——根因是宿主卡片壳默认
  `width:min(380px,100%)`（Modal.module.css `.dialog`），正文列宽=壳宽−48px 侧衬
  （CSS 注释「Description and body share the 332px content column」）。
- `ModalBaseProps`（Modal.tsx 实码）：`{open, onClose, title, closeLabel, description?,
  children?, footer?, className?, contentClassName?, headless?, backdropBlur?, tone?,
  shortcutModal?, onKeyDownCapture?}`。两条尺寸通道：
  - `className` → `clsx(css.dialog, !headless && tone==='warning' && css.warning, className)`
    落卡片壳。我们用它加宽：`.dsh-experts-modal{width:min(920px,100%);max-height:100%}`。
    `max-height:100%` 是 CSS 注释钦定的封顶惯用法（"consumers cap growth with
    max-height: 100%, never their own viewport calc"）——`.root` padding box 已含
    `max(24px, --dsh-frame-overlay-top) 24px` 避让，勿自算 vh。
  - `contentClassName` → 落 `.content`（`clsx(css.content, contentClassName)`）。注意
    `.content` 包住 header+description+body 整体，滚动时标题一并滚出——宿主即此设计
    （JSDoc："optional class for a scrollable content region"）。我们在此层加
    `max-height:74vh;overflow:auto;min-height:0`。
- headless 模式（children 直接进卡片、无默认头/体）与本面板无关，仅记录存在。
- 用法落点：client.js renderDetailModal / renderEditModal 传 `className: 'dsh-experts-modal'`；
  确认弹窗（短文本）保持宿主 380px 默认宽不动。
- 取证方式：ELECTRON_RUN_AS_NODE 读 app.asar 内
  `dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.tsx` +
  `Modal.module.css`（注意包在 `app.asar/dsh/node_modules` 下，非 app.asar 顶层）。

## 18. M10 采集接点核查（无新 seam，2026-12-18 拍板记录）

- 方案 B（惰性 collector 子会话）复用全部既有接点：`subagent`（run_in_background）、
  child-scoped `report`、`mcp__njcb-kb__*`（M6）、`mnemon` CLI / mnemon 记忆工具（P1）——
  台账 §11/§12 与 CLAUDE.md「mnemon CLI 变更/删除」行覆盖，无新增接点。
- 实证约束：mnemon CLI 拒中文 store id（`Error: open database: invalid store name`，
  2026-12-18 本机），compose 侧 `MEMORY_STORE_ID` slug 门同形——`kbMemoryStore` 在
  `collectorPolicy()` 里 slug 不过即 INVALID_CONFIG fail loud，防伪造 markdown 结构。
- 部署实况发现：本部署 M3 会话纪要实际写 store id `default`（GUI 显示名 llmwiki，
  cordis.patch.yml 原文），并非 `llmwiki`。更名 `chat-digest` 属 patch.yml 默认值变更，
  旧 default 空间条目不迁移（召回固定 memoryBodyIds 后自然沉底）。
- egress 零改动论证（src/egress.js:72-112, wiki.js:240）：collector 由 lead 派遣，
  `parentOf` 血缘自动继承门控（lead ∈ roots → 子树全 gated）；`bash` 不在默认拦名单；
  `mnemon_remember/forget` 不在 `MEMORY_RECALL_TOOLS`（只拦五个召回类）；collector 的
  description `<团队> collector` 刻意不匹配 `LEAD_LABEL`（`^(...)\s+(?:lead|expert:\S+)$`），
  故 M3 触发层不会给采集会话生成会话纪要——设计使然，勿"顺手"把 collector 加进该正则。
- 部署注意：若启用 `egressMcpAllowServers`，名单必须含 `njcb-kb`（KNOWLEDGE_POLICY 与
  collector 同一依赖，缺失时采集会话在手册第 3 步 fail 上报，不静默）。

## 19. S17 接点核查（会话 plugin 记录通道，2026-12-21 事故取证）

**接点**：`@deepseek-ai/dsh-session-store` 导出 `appendPluginRecord(session, type, data)`，
以 `plugin:<package>/<record>` 类型 + 信封 `ignorable: true` 提交插件自有审计记录。

**为什么必须走它（存储契约，全部 asar 实码取证）**：

1. `@deepseek-ai/dsh-session-persistence/src/storage-contract.ts` `validateStoredEvents`：
   已存日志逐事件校验，`KNOWN_SESSION_EVENT_TYPES` 是**封闭 Set（无任何 plugin:\* 条目）**；
   未知类型且信封无 `ignorable: true` → 抛
   `session "…" contains event type "…" (seq N) unknown to this harness and not marked ignorable;
   refusing to interpret the log — it was likely written by a newer harness`。
   设计注释自述 fail-closed：静默跳过未知必选事件会重建出错误会话。
2. 活 `Session.append()` **无法**设置 ignorable 标记 → 裸 append 自定义类型 = 把整条会话
   对严格读取方永久变成「历史加载失败」（observe/重开都拒）。
3. 宿主开发文档原文：不要给会话追加新 type 事件；`appendPluginRecord()` 写 ignorable
   `plugin:` 记录，但它保留给 DSH 实验包（格式迁移对这类记录只尽力保留）——
   本插件用它承载**可丢的审计记录**（丢了不影响会话状态重建，语义正合）。
   宿主自有 `plugin:timeline/*`、`plugin:worktree/*` 即此通道先例（原始日志实证带 ignorable）。
4. 重入约束：`appendPluginRecord` 在「某次 append 发布期间」被再次调用会被拒
   （publicationEntry 重入守卫）→ 所有记录必须延迟到事件派发边界之后提交
   （src/record.js 用 queueMicrotask，实证注释沿用 modelhint 原实现）。

**事故（触发取证的用户可见症状）**：wiki 追踪器 `src/wiki.js` 旧代码 `session.append('plugin:dsh-experts/wiki', …)`
裸写事件。本机受影响记录 4 条（其余 plugin:dsh-experts/modelhint 3 条早已走通道带标记）：
`session-31a8e6a8-0e44-4e54-b86b-e6af457e3c12` seq 2414/2620/2846、
`session-dc635065-2025-4bbe-a1f3-f28f02dc84b1` seq 53。egress 的裸 append 写法同款但本机
0 条落盘（历史 denial 早于该功能或被 fail-open 吞掉）。

**修复**：
- `src/record.js` `createRecordChannel(services, logger, reasonLabel)`：共享通道
  （seam 注入 `services.recordSink`；动态 import 宿主包；解析失败单条 warn 后静默跳过记录；
  写失败 warn 不抛）。wiki/egress/modelhint 三个模块的记录全部改走它；
  `plugin:dsh-experts` 字面量被 guard 锁死在 record.js（tests/guard.test.js S17 防线，
  同时禁 src/ 直接 `session…append(`）。
- 存量数据：`scripts/repair-plugin-records.mjs`（默认 dry-run，`--apply` 写入；
  120s 内被写过的文件视为 live 跳过，`--force` 强过；只给未标记记录补 `ignorable:true`，
  不删行不动 seq）。注意会话日志是**多帧拼接的 zstd 文件**，Node `zlib.zstdDecompressSync`
  只解第一帧，必须用 zstd CLI。
- 本会话自身的 seq 53 无法在自己运行时装修：关应用后跑一次 `--apply`。

## 20. S18 接点核查（会话文件沙箱 × dsh-mnemon 记忆工具，2026-12-22 内网事故取证）

**接点**：技能文本可以指挥子会话调用 dsh-mnemon 的记忆写入工具；**不能**依赖子会话的文件工具
（`bash` / `write` / `edit`）去写宿主 HOME——建 mnemon 库目录、写 `<dshHome>` 下的状态文件都属此类。

**本机实证（dev-box，DSH file policy = workspace-write）**：

1. 沙箱可写根只有会话工作区 + 平台临时区。`printf x > ~/.dsh/.probe2`、
   `~/.dsh/experts/.probe`、`~/.mnemon/probe3` 三者均 `Operation not permitted`；
   `$TMPDIR/probe.json` 与工作区 `./.probe` 可写。
2. 沙箱内的 CLI 同样受限：会话里 `mnemon store create zz-sbx-probe` →
   `Error: create store: create data dir: mkdir /Users/kong/.mnemon/data/zz-sbx-probe: operation not permitted`
   （exit 0 的 shell 包装下真实错误在 stderr，脚本须读 stderr）。
3. 记忆工具**不受**该沙箱约束（对照实验）：subagent 会话内
   `mnemon_memory_body_create(name:"zz-agent-probe")` → `action:"created",
   memoryBodyId:"8cc96585-e436-4d95-b60b-6d0f379c02e7"`；随后 `mnemon_remember` →
   `action:"added"`。落盘目录 `~/.mnemon/data/8cc96585-…/`，`.dsh-memory-bodies.json` 里
   该条目 `active:true`——与「磁盘扫描登记默认 `active:false`」（面板三道门）是两条不同路径。
   **工具/面板建的空间 id 与目录名都是 UUID；CLI/脚本建的库目录名是 slug（宿主扫描后以 slug
   为 id 登记）。两条通道互不可见，配置里的 store slug 只对应 CLI 那条。**

**源码形状（装机版实码，2026-12-22 读）**：

- `dsh-mnemon/lib/index.js:20893` 一带：五个记忆写工具的 execute 同形按
  `isSubagent(exec.agent)`（`:13020`，判据 `agent?.session.header?.origin === "subagent"`）分流——
  子会话走 `sourceAction(exec, "memory-spaces", "manage-spaces", …)`（View action，需要 ReadGrant），
  非子会话走 `coordinator.write(requireAgent(exec), "create-memory-body", …)`。
- `coordinator.write`（`dsh-mnemon/lib/index.js:13652`）**恒** `delegate()` 起一个 Mnemon 写子代理
  （工具名单 `EXPLICIT_WRITE_TOOLS` / `AUTONOMOUS_WRITE_TOOLS`，`:12900-12918`；终态工具映射
  `WRITE_OPERATION_RESULT_TOOL`）。即任何空间写最终都落在某个子会话里执行——「主会话调就行」不成立。
- `dsh-mnemon-source-memory-spaces/lib/index.js:4383` `mutate`：先查 `service.config.writeEnabled`
  （否则 `Memory Spaces is configured read-only`），再要求 `request.grant`
  （否则 `Memory Spaces action has no View ReadGrant`）；`manage-spaces` 只在
  `providerReady` 时进 offered actions（`:4239`）。

**内网实况（用户 2026-12-22 报障）**：容器化 + `~/.dsh` 只读挂载的部署里，`mnemon_memory_body_create`
的子代理按 dsh sandbox 策略运行，**不继承** `cua_run_code` 单次申请到的 `danger-full-access`，
建目录被拒 → 面板报「权限问题」。旧手册（2026-12-18 起）的「无工具则 bash 跑 `mnemon` CLI」回退
在同一沙箱下必然同样失败，是这次报错的直接来源。

**插件侧结论（已落地，2026-12-22）**：空间预建移出运行期——`scripts/provision-mnemon-space.mjs`
（终端执行，属宪法允许的 `scripts/` 显式 CLI 例外；引擎仍不建库不注册）；
`collectorPolicy()` 手册改为只用 `mnemon_remember`/`mnemon_forget` 工具、显式禁止建空间与 bash CLI，
缺失/未启用/只读上报 `KB_SPACE_MISSING` 收工。同一处设计缺陷的第二个落点（状态文件默认路径）
同日拍板落地：`DEFAULT_COLLECTOR_STATE_PATH = '.dsh/experts/collector/kb-state.json'`
（出 `src/paths.js:47`，`src/config.js:227` 取默认、`src/compose.js:258` 渲染进手册）——
**工作区相对**，DSH 文件工具按子会话工作目录解析相对路径，故天然落在 workspace-write 可写区内。
代价如实记录：水位线随项目走（换工作目录 = 重新全量初始化），跨项目共享要显式配一个子会话可写的
绝对路径；只读挂载等工作区也不可写的部署仍走 `KB_STATE_UNWRITABLE` 上报（附完整 JSON，不静默）。
回归防线：`tests/compose.test.js` 断言手册不含 bash CLI 回退、含两个新错误码、缺配置时渲染相对默认值；
`tests/config.test.js` 断言默认值不带 `/` 或 `~` 前缀（防回潮）。

**同轮钉死 View 的写侧后果（2026-12-22 顺带取证）**：清理探测空间时 `mnemon_forget` 返回
`action:"failed"`，summary 原文 `Forget not executed: the target Memory Space "zz-agent-probe"
was switched on after this turn began, so this turn's View does not read it … re-dispatching
this same forget in a fresh run/turn should succeed`——印证 README「不自动激活、也不进当前会话」
那条对**写**同样成立：新建/新启用的空间在开席那一轮之外才可达。部署含义：预建 + 启用后，
必须**新开一个会话**再触发采集，否则 collector 的 `mnemon_remember` 会被同一个 pinned-Source 拒绝。
下一轮重发同一条 `mnemon_forget` → `action:"forgotten"`，summary `Soft-deleted insight 2f1d5032-…
…（Mnemon Native, forget=true, already active）；provider receipt reports status deleted / committed`
——证明上一轮的拒绝确实是**轮次钉死**，不是空间损坏或权限缺失。
（本段的两条概括——「下一轮重发即可达」与「`mnemon_remember` 同样被拒」——当天稍后被更宽的取证推翻，
修正见下文「第二道门」，先读下文再用本段。）

**同日二次拍板：采集状态从文件搬进 `kb-state` 空间（2026-12-22）**

上一段「状态文件默认改工作区相对路径」的落地当天被推翻。用户原话（m00336）：「a这种方式也不是很好，
最好是全局记忆，不然用户换了工作目录，又要重来一轮」。这条批评成立——**沙箱可写≠语义正确**：采集
水位线记的是「某部门已采至第 N 周」，是跨项目的事实，把它存在某个仓库的 `.dsh/` 下等于每换一个
工作目录就重新全量一次。

最终形态：状态是 `collectorStateStore`（默认 `kb-state`）空间里带 tag `state:kb-collector` 的**一条
全局记忆**，读写全走 `mnemon_recall` / `mnemon_remember` / `mnemon_forget`——正是本节第 3 条
「记忆工具不过会话沙箱」的正面用法。`collectorStatePath` 同日退役，残留该键在泛化 unknown-key 报错
之前单独 fail loud 给出迁移键名（红线 2）。`KB_STATE_UNWRITABLE` 保留，语义改为「状态通道不可用」
（空间未预建 / 未启用 / 开席轮未钉住），处置仍是不重试、不静默、缓存照常入库。

当初否掉方案 b 的两条理由，被现在的设计各自解掉一半：

- **读-改-写要过 search/forget 与去重语义** → 缓存条目正文首行强制 `源：<源文件名>`，旧条目 id 一律
  按该身份从库内反查；状态因此**不存**「文件→id」映射，只剩 lastProbe + 每部门水位线 + pending，
  体积从 O(文件数×id) 降到 O(部门数)，稳在单条 8000 UTF-8 字节上限内（pending 超量截 200 项并在
  上报注明，不冒险分片）。附带收益：旧文件态一旦与库内错位就是永久丢账，现在状态丢了只是重建一次。
- **运维可见性变差** → 如实接受：状态不再能 `cat`，只能 `mnemon search --store kb-state` 或面板查看；
  用户拍板**不留工作区镜像、单一真相**（m00340 选项「不留，单一真相」）。

副作用一条已在读侧堵上：`kb-state` 与业务缓存同样被钉进每个会话的 Memory View，一行水位线可能被
`mnemon_recall` 当成部门业绩捞出来——`kbReadPolicy()` 因此新增一段，声明状态空间**不是知识源**，
命中即忽略、不得向用户转述。合规面不变：写状态的仍是 collector 子会话用记忆工具，引擎只渲染文本，
`src/` 零写操作（红线 4）。

**载体本身已在实机上跑通（2026-12-22 本机部署实跑）**：
`node scripts/provision-mnemon-space.mjs`（不带参数）建出 `chat-digest` / `kb-digest` / `kb-state` 三库，
脚本退出码 0；随后对 `kb-state` 做一次写读删：`mnemon remember … --store kb-state --tags
state:kb-collector` → `action:"added"`（id `9fb931a1-…`）、`mnemon search "lastProbe 通道验证" --store
kb-state --brief` → 命中且 score 1、`mnemon forget <id> --store kb-state` → `status:"deleted"` 且再检索
为空。探针已删，库里不留假水位线。

**顺手取到一条会误导排障的 CLI 寻址坑**：裸 `mnemon forget <id>`（不带 `--store`）**按活动空间解析**，
跨空间的真实 id 报的是与软删完全同形的 `Error: forget: insight <id> not found or already deleted`——
即「not found」不等于「已删/不存在」，可能只是寻址错了。这与本节上方「store id 与 CLI `--store` 是两个
命名空间」是同一条坑的另一半。落地：手册第（7）步已要求工具侧 `mnemon_forget` 一律显式带
`memoryBodyId`，`CLAUDE.md` 台账「mnemon CLI 变更/删除」行补记该现象与出处。

**仍未验证**：`kb-state` 在面板启用后、collector 子会话经 `mnemon_*` 工具（非 CLI）读写该空间的完整
一轮——需要面板开关 + 新开会话钉住清单，属部署期动作（README P4）。

**删库后宿主 registry 里的幽灵条目（2026-12-22 清理时取证）**：`mnemon store remove
8cc96585-e436-4d95-b60b-6d0f379c02e7 --data-dir /Users/kong/.mnemon` → stdout
`Removed store "8cc96585-…"`、exit 0，`~/.mnemon/data/` 下该目录**已消失**，但
`~/.mnemon/data/.dsh-memory-bodies.json` 在随后 15s 内仍列着
`('8cc96585-…','zz-agent-probe','active=True')`——CLI 剪的是它自己的注册表，
`.dsh-memory-bodies.json` 是宿主镜像，等宿主下次 rescan 才收敛（面板里可能短暂显示一个
打不开的空空间；勿手改该文件，那是宿主所有物）。运维含义：删库后要么等 rescan/重启宿主，
要么先在面板停用再删。

## 20b. S18 追加：第二道门是 Memory View，不是文件沙箱（2026-12-22 二次取证）

carrier-probe（子会话 agent-2）与判别探针（agent-3）合起来把 §20 里「轮次钉死」那条推断钉成了机制，
并推翻了它的两个外延。

**实测链（同一天，本机 workspace-write 默认策略）**：

1. 子会话文件工具写 `~/.dsh/experts/collector-state.json` → `bash: …: Operation not permitted`
   + `[sandbox: file access denied under workspace-write mode]`（对照组，确认旧状态文件路径在子会话内不可用）。
2. 子会话 `mnemon_memory_bodies` → kb-state 在册但 `active:false`（6 spaces / active 2）；
   `mnemon_memory_body_update(kb-state, active:true)` → `action:"updated"`、`memoryReceipt.committed`
   （`committedAt 2026-12-22T02:40:22.228Z`）——**子会话确实有权启用空间**，`mnemon_status` 随后 active 2→3。
3. 同轮 `mnemon_remember`（显式 `memoryBodyId:"kb-state"`）→ `action:"added"`，
   id `f50a15b0-7763-438d-98ad-18a592616239`。
4. 同轮及其后 **3 个真新轮**（lead 回话推进轮次）里，`mnemon_recall(memoryBodyIds:["kb-state"])`
   与 `mnemon_forget(同一 id, memoryBodyId:"kb-state")` **全部被拒**：
   `Error: Recall requested a Memory Space outside pinned Source view:5c96b26b4dc95ecf35bdf7bf1965b0fe22537286020a3a1ceb1b108ed5b61368`
   / `Error: Memory Space "kb-state" (kb-state) was switched on after this turn began, so this turn's View does not read it yet; a forget there works from the next turn`。
   同一子会话同一轮对 `default`（llmwiki）的 scoped recall **成功命中** → 通道本身通，被排除的只有 kb-state。
5. lead 根会话（早于启用开席）scoped recall 同参数 → **同一个 hash、同一错误**；
   启用之后**新建的子会话**（agent-3）也是同一个 hash → View 不按会话重算，子会话继承父 pin。
6. 探针条目最终由终端 `mnemon forget <id> --store kb-state` 清掉（`status:"deleted"`，`search` 空）
   ——CLI 通道不过 View，这也是唯一不留残骸的清理方式。

**机制（装机版实码逐行复核，2026-12-22，包根 `~/.dsh/profiles/desktop/node_modules/`）**：

- 拒绝抛出点：`dsh-mnemon-strategy-default-three-tier/lib/index.js:43`
  `if (!authority.memoryBodyIdSet.has(trimmed)) throw new Error("Recall requested a Memory Space outside pinned Source " + authority.viewId)`
  ——文案直接拼 `authority.viewId`，所以那串 64 位 hex 是 View 的身份，可跨会话比对（本次判据就靠它）。
- 子会话不自己组 View：`dsh-mnemon/lib/index.js:16813 installChild` → `:16822 delegatedMemoryFor` →
  父 turn 在表则 `parentMemory.delegate()`，否则 `:16831` `...parentPin === void 0 ? {} : { viewId: parentPin.view.id }`。
- 且逐轮复用继承来的 View：`dsh-mnemon/lib/index.js:7781`
  `context = delegation?.viewId === void 0 ? await manager.beginTurn(…) : manager.pinTurn(turnId, scope, delegation.viewId)`
  ——委派侧永远走 `pinTurn` 分支；只有 `:7440 beginTurn`（scenario 默认 `agent.root-turn`）会重组 View。
- 误导性文案的来源：`dsh-mnemon-source-memory-spaces/lib/index.js:3825-3834 outsideView()`
  依次排除「不存在 / `active:false` / provider 关闭 / service 未配置」后，**末行是兜底分支**，
  对任何「不在本 View」都印 `was switched on after this turn began…works from the next turn`。
  本例启用（10:40）早于会话创建（10:43），时间与文案相反 → 该句是排除法兜底，不是诊断。

**与 §20 上一条的差异（修正记录）**：

- 「下一轮重发即 `forgotten`」仅对**根会话**成立（每轮 `beginTurn` 重组）；对**委派子会话恒假**。
- 「collector 的 `mnemon_remember` 也会被同一 pinned-Source 拒」**为错**：`remember` 不受这道门控。
  真实形状是**只写不读**的残废态——写得进、读不到旧状态、删不掉旧条目，水位线永不推进而条目无限堆积。
  这比全线失败更危险，因为它看起来像成功。

**插件侧结论（已落地）**：可达性判定前移为**读侧探活**——collector 手册第（1）步对状态空间与缓存空间
各做一次 scoped `mnemon_recall`，回执含上述两种文案即整轮**一条都不写**，上报 `KB_STATE_UNWRITABLE`
并附处置指引「面板启用 → 新开一个**会话**（新派子会话无用）→ 再派遣，必要时重启宿主」；写侧失败
（不在清单 / 未启用 / remember 报错）才允许「缓存照常入库 + 标注」。回归防线 `tests/compose.test.js`
（探活文案、`一条都不写`、处置指引三组断言 + 禁止出现「下一轮重发」话术）。部署文档同口径改写：
README「mnemon 记忆空间接入的实测边界」+ 收尾三步、`scripts/provision-mnemon-space.mjs` 尾部提示、
docs/HANDOVER.md 部署清单第 5/6 步。
**↑ 本段当天三次取证后再修正**：「新开一个会话」只对委派链是必然的，对根会话不必要——同会话隔轮即可
（见下文 §20c）；手册与 README 的处置话术已改为「隔轮重派」，`tests/compose.test.js` 的防回潮断言
同时反转（现在禁止出现「新开一个会话再派遣」）。

**仍未取证（诚实记下）**：①内网/重启宿主后**新开的根会话**能否读写 `kb-state`（按 `beginTurn` 代码读来应通）；
②UUID 空间（工具/面板建的）是否同样受这道门控——agent-3 因每轮 recall 预算只有 2 次未测出。
这两条由内网复采验证收口（timeline `deploy-verify`）。
② 当天即由 §20c 的根会话探针收口（受同一道门控，隔轮追认）；① 仍待内网实况。

## 20c. S18 第三次取证：门是**按轮**不是按会话；空间首用改由模型自建（2026-12-22 当日收口）

**探针（根会话，工具建的 UUID 空间，非 CLI 建的 slug 空间）**：

1. 轮 N：`mnemon_memory_body_create(name:"zz-view-rearm-probe")` → `action:"created"`，
   id `7bb59090-de77-461b-b7ea-a2c62edcbe56`（**UUID，库目录同名**）；同轮 `mnemon_remember` 首次被拒
   `… is switched off, and a write would switch it back on … switch it on first with
   mnemon_memory_body_update (active: true)` → 补 `mnemon_memory_body_update(active:true)`（同轮
   `updated`）后 `mnemon_remember` → `action:"added"`，id `5dfcaf1d-8923-4fd9-8c78-b04cc7746bb6`。
   同轮 scoped `mnemon_recall(memoryBodyIds:[该 UUID])` → 仍拒 `outside pinned Source view:23e5882a…`。
2. 轮 N+1（**同一根会话，用户再发一句**）：同参数 `mnemon_recall` → **命中该条目**；
   `mnemon_forget(该 id, memoryBodyId:该 UUID)` → `action:"forgotten"`。空间本身仍在（记忆工具面无
   删除空间的动作，只留一个空壳，可 `mnemon store remove` 或面板删除）。
3. 结论修正：那道门是**每轮**的（根会话每轮 `beginTurn` 重组 View ⇒ 隔轮自动追认已启用空间），
   §20b 里「会话内启用永不生效、必须新开会话/重启宿主」是把**委派子会话**（每轮 `pinTurn(delegation.viewId)`，
   恒不重组，实测连推 3 个新轮仍拒）的行为误外推到了根会话。`mnemon_memory_bodies` 与
   `mnemon_status` **不过这道门**（本轮就能列出新建空间与其 `active` 态），故它是首用自检的唯一身份权威。

**部署侧新事实（回答「面板显示存储异常 / 数据库不存在」）**：

- 「存储异常」是空间卡片健康徽标（`dsh-mnemon-source-memory-spaces` 词典
  `overview.storageUnhealthy`，同族 `storageHealthy`/`storageChecking`），判据来自探针
  `dsh-mnemon-provider-mnemon-native/lib/index.js` 的 `status(body)` → `runJson(["status"], {store: body.id})`
  抛错即 `healthy:false`。
- 空间发现**跳过没有库的目录**：`dsh-mnemon-source-memory-spaces/lib/index.js`
  `if (!existsSync(join(storeDir, "mnemon.db"))) { pendingStoreDirs.push(storeDir); continue; }`。
- 本机对照：`mnemon store create zz-dbprobe --data-dir "$B"`（v0.2.15，隔离目录）→ `Created store`，
  **`$B/data/zz-dbprobe/mnemon.db` 同批产出 94208 字节**（含建表）。⇒ 内网「目录在、库不在」不是
  中间态，是 `mkdir` 成而 sqlite 打开失败（网络盘锁语义 / 卷 uid / 满盘 / CLI 版本吞参数，见 README 排查表）。
  插件侧因此把「可用」定义成**哨兵条目写得进**，不看 create 回执。

**命名拍板（用户 2026-12-22）**：三个默认空间加插件前缀，避免与内网既有同名空间被首用自检误认领：
`kb-digest`→`experts-kb`、`chat-digest`→`experts-wiki`、`kb-state`→`experts-kb-state`（旧文档与
CHANGELOG 保留旧名作为历史记录）。全局性另需宿主 dsh-mnemon 配 `memorySpacesScope:"global"`——
实码 `memorySpacesScope = config.memorySpacesScope ?? "storage"`、
`… === "global" ? globalDirectory : directory`（默认跟随存储范围，切到工作区即随目录走）。

## 20d. S18 后续（2026-12-23）：采集与自检的**派遣权必须落在有容量的一层**

内网报障「问题简单 ⇒ 不走流程 ⇒ 记忆空间什么都不写」定位到三条叠加原因，其中第三条是纯接点问题，
记在这里（前两条属引擎行为，见 CHANGELOG 同日条目与 README「简单问题走不完流程」一节）：

- **事实**：宿主 `subagent` 的深度上限是配置键 `maxDepth`（zod 整数 ≥0、**default 1**、`.volatile()`），
  root=0、child 深度 = `delegationDepth + 1`；超限即抛 `SubagentDepthError: subagent depth N exceeds
  maxDepth M`（code `DEPTH_EXCEEDED`）。出处沿用台账既有取证，未重复读码：
  `@deepseek-ai/dsh-subagent/lib/types/index.js:80/127-135`、`lib/depth.js`（`delegationDepthOf`）、
  `lib/index.js:249`（错误文本）、`dsh-tool-subagent/lib/index.js:316/483-484`（2026-12-19 实证）。
- **推论（本次事故形态）**：M10 把 collector 派遣写在 lead 侧 ⇒ entry→lead 用掉 depth 1、
  lead→collector 需要 depth 2 ⇒ **在默认配置下必然 `DEPTH_EXCEEDED`**。同理，M10 的「空间就绪自检」
  虽不派遣、但整段文本挂在 lead 的规则里，模型不派 lead 就连自检一起跳过。症状与 §20c 的
  「固定源按轮钉住」叠加后，用户侧观察完全一样：`experts-*` 空间空的。
- **落地**：`src/compose.js` 把采集文本拆成 `{{ENTRY_POLICY}}`（入口会话阶段 0：三空间幂等自检 +
  本轮新建不采 + 直派 collector，entry→collector＝**depth 1**，默认配置即可用）与
  `{{COLLECTOR_POLICY}}`（lead 侧只留归属声明 + 作业手册全文）。lead→specialist 仍需 depth ≥2，
  容量不足时按红线降级为单角色评审并显式标注（不伪造专家已执行）。
- **可观测性收口**：`src/wiki.js` 的 `skipped-*` 事件经 `src/web.js` 的 `wikiOps` 白名单投影
  进面板运维行——内网再出同样症状，面板一眼可辨「没尝试」与「尝试了但失败/被拒」，
  不必再靠读码定位。

## 20e. S18 第四次修订（2026-12-28）：首用轮不再「本轮新建即本轮不采」，改走只写不读形

- **动因（用户追问引出的混谈）**：用户 2026-12-28 问「空间是本轮新建的，那本轮对话还会入库么」。核实结果是
  两条通道被旧话术混在了一起：**M3 会话纪要**写侧经 `src/memory.js` spawn `mnemon` CLI，不预检库存在、
  库不存在时**首写自动建库**（本机 `experts-wiki` 就是这个形态），完全不受 Memory View 按轮 pin 影响；
  受门控的只有 **collector 的 KB 采集**（宿主 `mnemon_*` 工具：同轮 `remember` 通、`recall`/`forget` 被拒）。
  旧规把「读侧不通」当成了「整轮不采」，首用轮的素材白白丢掉。
- **为什么只写不读在首用轮是安全的**：§20b/§20c 的「写得进、读不到、删不掉＝残废态」结论只对**库里已有旧条目**
  的稳态成立——读不到就修剪不掉，只写会让状态与缓存堆积再也更新不了。首用轮库里本就没有旧条目，唯一产出是
  **新增**，不存在需要修剪的旧状态；该轮写的缓存条目与初始状态，下一轮追认后即可正常检索与更新。
- **落地**：`src/compose.js` 的 `freshOnly` 片段标题改「**首用轮只写不读（不再整轮跳过采集）**」，
  并要求入口在派遣 prompt 里明写「首用轮：读侧未通，走只写不读形」（手册靠这句话判形，不靠模型自述）；
  手册第（1）步读侧探活段分叉为「非首用轮 → 整轮不写」／「**只写不读形（仅限首用轮这一次）**」，
  四条护栏＝（i）一律不 forget（读不到就没有删除资格）（ii）只写缓存条目与一条初始状态
  （`lastProbe` 记本轮、水位线按本轮实际覆盖期次、未回填的进 `pending`）（iii）上报行开头写「首用轮只写不读」
  （iv）**不做第二轮**——下一轮仍读不通即故障，按 `KB_STATE_UNWRITABLE` 收工；第（10）步（a）同步。
- **防线**：`tests/compose.test.js` 除正向断言外加了防回潮 `assert.ok(!team.includes('本轮新建即本轮不采'))`。
- **仍未收口**：§20d 的①（内网首次建空间的真实时序）没变；只写不读形能否让内网首轮就落进缓存条目，
  需一次内网实况取证——本机只能证明规则形状与装配文本正确。

## 20f. S18 第五次取证（2026-12-29）：漏修剪的真因是**入口话术**，不是门控

- **现象**：`experts-kb-state` 库里同时留着**两条** `state:kb-collector` 状态条目——
  `e0a8e171-…`（lastProbe `2026-12-28T00:31:30+08:00`）与 `c471c371-…`（lastProbe
  `2026-12-29T10:29:34+08:00`），`deleted_at` 均为 NULL。下一轮限流判定可能读到过期那条，
  把「两小时已采」误算到新条目上，或按旧水位线重复采集。
- **取证通道（会话文件沙箱内可用，写才拦）**：
  `sqlite3 "file:$HOME/.mnemon/data/57d84d0d-c040-4b4f-894a-da3d40fa9755/mnemon.db?immutable=1" "select substr(id,1,8),ifnull(deleted_at,'ACTIVE'),created_at,tags,substr(content,1,90) from insights order by created_at desc"`
  → 3 行（两条状态 + 一条 `space-probe` 哨兵）。**目录名是 UUID 而非 name**：`experts-kb`＝
  `54b6acf8-…`、`experts-kb-state`＝`57d84d0d-…`，而 `experts-wiki` 是 slug 目录——拿 name 当目录名
  报 `unable to open database file`，这条坑已写进台账行。
- **排除三种误判**：① 不是**按轮门控**——子会话 `43087985-3099-45c1-8f27-7d8c4558e16c` 的 seq31
  scoped `mnemon_recall` 正常命中旧条目（说明空间在它的 pin 内、寻址也对）；② 不是**寻址错**；
  ③ 不是**写侧失败**——seq52 `mnemon_remember` 成功落库。全程 `zstd -dc` 后逐 `tool/call` 数过：
  **`mnemon_forget` 调用数为 0**。
- **真因（逐字取证）**：入口派遣 prompt（父会话 `session-23b55184-76dc-4448-a7bf-c0659773bb28`）
  写了全局的「不要为凑数改写已有条目，**也不要 forget 任何条目**」，把手册第（10）步的状态修剪整步豁免了。
  子会话 seq56 正文自述：「Now, per manual (10): "新状态条目 remember 成功后 forget 上一条状态条目 id".
  Per dispatch instruction: "不要 forget 任何条目". **I decided to obey the dispatch (more specific,
  current) and disclose.**」——模型按「更新更具体的指令优先」选边，行为完全可预测；**规则写宽了是我们的错**。
  这正是 §20d 那条工程结论的又一形态：装配层/入口给的话术与手册冲突时，模型服从话术，手册义务归零。
- **落地**（`src/compose.js`）：（1）手册第（10）步「修剪」升级为**无条件硬义务**——哪怕本轮只刷了
  `lastProbe` 也要 forget 上一条状态 id，并写明「派遣 prompt 里的保守 forget 禁令只指业务缓存条目
  （`experts-kb` 侧），不豁免状态修剪；唯一豁免是首用轮只写不读形」；首用轮那句「一律不 forget」补上
  「这句只管首用轮这一次」，堵住被泛化援引的口子。（2）`dispatch` 片段明令入口**别写全局
  「不要 forget 任何条目」**，保守话术只能限定「本轮不删业务缓存条目」。（3）第（12）步上报小结新增
  必填项**「旧状态修剪结果」**（`<旧 id> 已 forget`｜`库内无旧条目`｜`未修剪：<原因>`），
  缺项即按手册未执行如实上报——把「有没有做」从不可见变成可见（红线 2）。
- **本轮同时撤回两处无出处的自证**（教训记在这里）：`README.md` 曾写「重启宿主后登记常回潮成
  `active:false`（本机 2026-12-29 10:02 重启后由入口重新确认启用）」——现查 registry 五空间全
  `active:true`，当日人类消息只有 10:32 与 14:02 两条，**10:02 那次重启没有痕迹**，该句已删，
  改为有据形（slug 库首扫 `active:false` 出 2026-12-21 实测）；哨兵 `2026-12-25T10:20:40+08:00`
  实际落在 `experts-kb-state`（原写成 `experts-kb`），已改。根因是历史压缩摘要把推断写成了事实，
  我未回原始出处复核就沿用——**凡进台账/README 的取证句必须回到会话日志或 sqlite 逐字验一遍**。
- **仍待收口**：库里那两条并存条目属**历史脏数据**，本轮只堵话术源头，**清理方式待用户定**
  （用户偏好面板/`mnemon_forget` 工具通道，不接受直接改 sqlite）；下一轮 collector 按新手册应自行
  修剪掉旧的那条（第（1）步「命中多条取 lastProbe 最新者为权威、其余 forget 掉」本就是自愈路径）。

## 20g. S18 第六次取证（2026-12-29）：**水位线陷阱已真机发生**，规则不缺、被直觉绕过

- **现象**（`sqlite3 …?immutable=1` 直读 `experts-kb-state`＝UUID 目录 `57d84d0d-…`）：两条 ACTIVE 状态条目
  `e0a8e171`（lastProbe `2026-12-28T00:31:30`）与 `c471c371`（lastProbe `2026-12-29T10:29:34`）都把
  **12 个部门 `watermarkPeriod` 全写成 `2026-11`**；而 `experts-kb`（`54b6acf8-…`）里 `period-*` 标签统计
  **只有 12 条 `period-2026-11`**。即首轮跳过了 2024-01..2026-10，采的是最新一期。
- **子会话自己承认后果**：状态 `note` 原文「水位线语义告警：本轮 watermarkPeriod=2026-11 指本轮采集期次，
  非连续回填终点。按手册（4）『期次 ≤ 水位线跳过』，**2024-01..2026-10 共 408 篇将被永久跳过**」；
  `pendingPeriods` 写成「12 部门 × 2024-01..2026-10 **共 408 期次待回填**（沿用上一轮汇总记法，未逐条枚举；
  清完前不得推进水位线）」——**非空却照样推进了水位线，自相矛盾**；`c471c371.round_2026_12_29` 还记了
  `newEntries:0`、`watermarkAdvanced:false`、`collectChannel:知识库检索通道未注册`（本机内网 KB 通道不在册，
  所以本轮实际什么都没采，那 12 条是 2026-12-25 那轮的产物）。
- **不是缺规则**：`git log -S '回填没做完就不得写水位线' -- src/compose.js` → 自 `a4f386a`
  （2026-12-28 09:45）就在 HEAD。失效原因是三条叠在一起：① 第（4）步只说「不得写水位线」，没说**写成什么**
  （`null`？省略？），模型于是拿它当「本轮采集期次」；② 第（9）步预算 8 篇 vs 现实 12 部门 × 35 期＝420 篇，
  首轮不可能按 oldest 连续回填到 C−1，模型选择「每部门采最新一期共 12 篇」（同时**超预算 4 篇**）来
  「覆盖全部部门」；③ 首用轮的只写不读形原文写「水位线按本轮**实际覆盖到**的期次写」——这句话本身就是
  跳采最新期的授权，是我 2026-12-28 自己写进去的。
- **拍板（用户 2026-12-29 15:00）＝①回填优先**，落地（`src/compose.js` collectorPolicy.handbook）：
  （a）第（4）步改为「回填没做完**就不得写该部门的 `watermarkPeriod`**——整个字段省略，缺字段＝水位线未定，
  按 `pendingPeriods` 最早期次续」；（b）明写**禁止为「先覆盖最新一期」跳采**并附本次实测证据；
  （c）`pendingPeriods` 定为**每部门一条可展开区间** `<部门id>/<起期>..<止期>`，禁止跨部门合并、禁止只写计数
  （只写计数的 pending 机器无法消费），并说明 12 部门约 340 字节远在 8000 字节上限内、别用逐月枚举撞上限；
  （d）新增**违规脏状态自愈**：读到 `watermarkPeriod` 已推进却 `pendingPeriods` 非空＝旧格式违规，本轮视该部门
  水位线为空续采，修剪时写回省略该字段的形状，上报「水位线重置：<部门id>」；（e）第（1）步首用轮那句
  「水位线按本轮实际覆盖到的期次写」删除，改为「首轮回填没做完就不要写任何 `watermarkPeriod`」；
  （f）第（9）步补「**8 篇是硬上限，超采即按未按手册执行**，预算在部门间轮流分配，宁可某部门本轮 0 篇；
  420 期量级需要数十轮，多轮是设计预期不是失败」；（g）第（10）（12）步的形状与上报项同步。
- **脏数据处置（同日拍板）**：库里并存的两条状态条目**不由我动手删**——下一轮 collector 按新手册自愈
  （第（1）步「命中多条取 `lastProbe` 最新者为权威、其余 forget 掉」+ 第（10）步无条件修剪硬义务）。
  清理通道偏好在用户侧（面板 / `mnemon_forget` 工具，不接受直接改 sqlite）。
- **方法论**（承 §20f）：本轮再次出现「压缩摘要把推断写成事实」——曾据此写下 README 的「10:02 重启后
  active 回潮」与「wiki-demo 路径」两句假取证，均已撤回。凡进 README/台账的取证句，必须回会话日志或
  sqlite 逐字复核后才落笔。

## 20h. S18 第七次取证（2026-12-29）：**M3 触发点在结构上只吃用户侧装载**，另附「不重启的版本探针」

- **为什么我（模型侧）跑不出一轮留痕测试**：`src/wiki.js:582-598` 的装载判定只消费 **`user/message` 事件里
  `type:'text'` 的块**，可达路径只有两条——① `data.source.kind === 'skill-invocation'` 且技能名以 `experts-`
  开头（`/experts-<团队>` 斜杠装载，出 `dsh-tool-skill/src/index.ts:235-236`）；② 正文含 `# 专家团：<team>`
  头（`@团队`／`@单专家` mention 由输入触发源把装配正文内联进用户消息）。模型侧 `skill` 工具装载内部件
  （`coordinator-*`／`specialist-*`／`collector-*`）**两条都不满足**：既不是 `user/message`，名字也没有
  `experts-` 前缀；而团卡自身 `modelInvocable:false`（`src/teams.js:253`），`skill` 工具会直接抛
  `SKILL_NOT_MODEL_INVOCABLE`；单专家件更是「**不注册技能**」（`src/compose.js:12`），只由输入触发源内联。
  ⇒ 2026-12-26 三档边界「专家团只能显式调用」的另一面：**M3 两档留痕的触发权在用户手里，模型自测不可能**。
  此前两轮能测，都是因为你在输入栏做了 mention。
- **顺带堵一个诱惑**：既然判定只看正文有没有那个头，理论上我在 root 会话写一段带 `# 专家团：… · 单专家：…`
  的文本就能骗过触发器。不做——那会往 `experts-wiki` 写进一条本轮没真发生过的纪要，属于伪造证据。
- **不重启的版本探针**（`skill` 装载 `collector-<团队>` 是 `modelInvocable:true`，零副作用、不落库）：装载后
  在回显正文里 grep 哨兵短语——含「回填没做完就不得写该部门的」⇒ `dd7aaf3` 已载入；含「不得援引本句跳过」
  ⇒ `905e9a9` 已载入；两者皆无而仍是「水位线按本轮**实际覆盖到**的期次写」⇒ 载入的是 `f708204`～`dae3a45`
  区间。**局限**：哨兵只覆盖 `src/compose.js` 的装配文本；`src/wiki.js` 的行为改动（`532ac33` 剥参数重发）
  没有装配哨兵，只能靠会话记录里的 `outcome`/`stage` 判。
- **本机 15:05 实测**：探针回显全是旧措辞 ⇒ 宿主停在 `dae3a45`（12-29 10:54）一带，未含 `532ac33`
  （14:11）／`905e9a9`（14:32）／`dd7aaf3`（15:03）——与「14:02 那次重启早于 14:11」吻合。但 `dae3a45`
  已含 expert-load 档与 failed 五字段 ⇒ **重启前也能验半程**：用户现在 `@单专家` 发一句，本轮 turn/end
  应落 `outcome:failed, stage:summary` 且带 `provider`/`model`（卡在模型调用段的 temperature 400），
  这就同时证到档识别与工作字段；`outcome:written` 仍需重启载入 `532ac33`。

## 20i. S18 第八次取证（2026-12-29）：真机 mention 载荷**同时带两个装载标记**，`expert-load` 档被短路吃掉

- **取证通道**（不需用户配合、不写任何库）：`find ~/.dsh/sessions -name session.v4.jsonl.zstd` → `zstd -dc`
  → 只挑含 `"type":"user/message"` 的行，`JSON.parse` 后取 `data.content[]` 中 `type:'text'` 的块拼接，直接喂给
  `src/wiki.js` 导出的 `loadMarkerDetails()` 复算。**37 处命中**，其中 3 处是真实 `@单专家` mention：
  `session-23b55184`／`session-b364f333`／`session-e49f02cf`（各 `seq 13`）。
- **生产形状**（逐字摘）：`…t name="experts-njcb-digital-banking">\n<skill_instructions>\n# 专家团：njcb-digital-banking · 单专家：数字银行管理部总经理\n\n**本轮只启用一位专家**（用户显式点名 …）`。
  单专家件由输入触发源挂在**团技能名**下发布（`src/index.js:122`），所以 `<skill_content name="experts-…">`
  外壳与 `· 单专家：` 头不是「或」的关系，而是**必然同现**。
- **缺陷**：`loadMarkerDetails` 旧实现在 `skill_content` 分支 `return { team, solo: '' }` 提前退出，头行从没被看到。
  用户侧表现＝「`@单专家` 确实留痕了，但条目归到团、总结尾节是「待办」」——档识别在合成载荷上成立、在生产载荷上失效。
  修法＝标记不再短路：技能名给的团身份仍是权威 `team`，但无条件对头行再跑一次 `SOLO_LOAD_MARKER`。
- **教训（写死）**：**凡装配／触发判据的用例载荷必须取自真机会话日志原文**，不许手写裸头行。此前 46 例全绿的
  `soloBody` 正是裸头，恰好绕过了外壳——合成载荷不自证。修完把外壳补进端到端用例，判别用例按原形加两例
  （两标记同现须分出单专家档／团卡 mention 不带尾段）。
- **同轮重启基线**：五空间全 `active:true`；`experts-wiki` 库 `select count(*), sum(deleted_at is null)` ＝ `2|0`
  （两条软删＝12-28 自检 `fce1c06e` ＋ 12-29 探针 `c9b20607`）⇒ 此后任何 live 条目只能来自真实链路。
  注意 `insights` 的正文字段叫 **`content`**（不是 `body`）；`.schema insights` 实证列集为
  `id/content/category/importance/tags/entities/source/access_count/stored_at/created_at/updated_at/deleted_at/last_accessed_at/embedding/effective_importance`。

## 20k. S18 第十次取证（2026-12-30）：bundle 装删吃掉整轮 × 版本门热修 × 12-29 拍板首次真机自证

- **事件形状（本会话日志 `session-ab4d03f7-29eb-4208-ab99-2d3476748886` 全量解帧实测）**：`turn/start` 恒为该
  turn 首帧；**`user/message` 不带 `data.turn`**（keys 仅 `content/id/role/source`，179 条全一致）；
  `assistant/message` 与 `tool/call` 逐轮计数相等 ⇒ 工具调用块**嵌套在 `assistant/message` 内**（`expertCallIn`
  读的正是它）。用途：本轮 `turn/start` 缺失时，只有 `assistant/message` 可以安全地 best-effort 重建 record。
- **事故形态**：10:12–10:13 换装 `dsh-mnemon` 触发组合重解析并重建 tracker，turn 30（`subagent` 的
  `description:"njcb-digital-banking lead"` 合法、`turn/end reason.kind=completed`）**无任何
  `plugin:dsh-experts/*` 记录**；10:20 的 turn 31 未受重载影响，正常出记录 ⇒ 记录通道的断裂是**按轮**的，
  光看面板计数会把「本轮被吃掉」误读成「用户没触发」。修在 `src/wiki.js`（见 `df62a6e` 提交说明）。
- **turn × 形状全映射（同日志重扫，判据＝`assistant/message` 的 `data.message.content[]` 里
  `type:"tool-call"` 块，`arguments` 是 JSON 字符串）**：turn 31 = `load:specialist-njcb-digital-banking-director`
  ＋ `dispatch:"njcb-digital-banking expert:director"` ⇒ 出 `written`（**这就是「装载人设件 + `expert:<id>` 派遣」
  两轴的真机正例**，此前误记成 lead 轮——turn 30 才是 lead）；turn 29／32 = **只有 collector 派遣** ⇒ 库里
  **无记录**（合 §18 的「采集轮不出纪要」）；turn 15／16 = 只装载 collector 件 ⇒ 也无记录（内部件不构成团队信号）；
  turn 8／11／20／26 的产出见下条。**取证坑**：存储日志里另有一套 `tool/call` 事件（keys
  `turn/step/callId/name/arguments`），那是持久化投影，**活流给插件的是嵌在 `assistant/message` 里的块**——
  按前者扫会得到「零派遣」的假结论（本次差点把 turn 31 判成无触发轮）。
- **首条带正文的 `written`**：`{"outcome":"written","turn":31,"origin":"team","trigger":"model",
  "memoryAction":"added","memoryId":"82c50a33-b02c-46a8-8a4a-afe90e7e39ac","chars":313,
  "droppedParams":["temperature"],"maxTokensEscalated":"600→2000"}`。`chars` 自此有真值；
  `maxTokensEscalated` 证明自动抬档**热载入生效**（`src/` 改动随组合重解析被重新 import，不必整机重启）。
  库内正文 560 字，tags ＝ `["dsh-experts:wiki","origin:team","trigger:model","team:njcb-digital-banking"]`。
- **读侧另一处实况**：`mnemon_recall` smart 档对 `experts-wiki` 回 `results:[]`＋`unavailable:"experts-kb:
  sparse_results"`（该 profile `embedding.enabled:false` ⇒ 条目无向量），`mode:"keyword"` 命中旧条目 `ab8be45b…`
  但**没召回**刚写的 `82c50a33…` ⇒ 写侧是否入库**只能以 sqlite 直读为准**，别拿召回空当「没写进去」。
- **`dsh-mnemon` 工具面为空的真因＝版本门**（不是沙箱、不是寻址、也不是 `fiberPhase:"failed"`）：
  `list_bundles` 行带 `error.code:"incompatible-version"`，1.0.8 的 `engines.dsh` 上界到 `0.4.0-rc.1`，而
  `Runtime.getVersion`＝`0.4.0-rc.2` ⇒ `rows:[]` ⇒ `Config.listConfigs('dsh-mnemon')` 为 `{"entries":[],"total":0}`、
  会话工具面无任何 `mnemon_*`（连 `mnemon_status` 都没有）。注册表现查只有 **1.0.10** 的范围加了 `|| 0.4.0-rc.2`
  （1.0.9 也没有）；`install_bundle dsh-mnemon@1.0.10` 首试报 `already-installed`——**换版本必须先 `remove_bundle`**，
  两步后 `application:"applied"`、`needsRestart:false`，同轮 `listConfigs` 1 条、5 空间全 `active:true`。
  副作用如实记：安装器往 `pnpm-workspace.yaml` 追加 `minimumReleaseAgeExclude` 两条（`dsh-mnemon@1.0.10`、
  `dsh-mnemon-strategy-default-three-tier@0.5.23`）；改前备份 `$TMPDIR/dsh-profile-package.json.bak-1010`、
  `$TMPDIR/dsh-cordis-patch.yml.bak-1010`。工具坑：**`list_bundles` 的 `target` 不按名字过滤**（传包名回的是第一项）。
- **12-29 两条拍板真机自证（collector 第 3 轮，10:29）**：`experts-kb-state` 里 `state:kb-collector`
  ACTIVE **恰 1**＝新写的 `b6aac0d5-737f-41b0-a89f-c34b9bc3fc1c`（无 `watermarkPeriod`、`pendingPeriods`
  12 条每部门区间、正文 896B），上一条 `cd97ad63…` deleted_at `2026-12-30T02:29:57Z`；再早两条
  （`e0a8e171…`、`c471c371…`）deleted_at 均为 `2026-12-29T07:29Z`/`07:30Z`＝12-29 **15:29 +08:00**，
  即入口 prompt 里「现在库里两条并存」是**过时前提**（我 10:02 查完当天下午那轮已修好），collector 靠库内现查
  推翻它才没做错动作。⇒ 装配／派遣话术应只给纪律与上下文，**库内实况一律以子会话现查为准**。
  `experts-kb` ACTIVE 16 条＝12 部门（全 `period-2026-11`）＋3 宏观＋1 哨兵。
- **合法形态澄清**：`pendingPeriods` 上界是 2026-10，而缓存里已存在 12 条 `period-2026-11`（12-29 跳采留下的）——
  水位线未定与「库里已有最新一期」并存**不矛盾**：下一轮按最旧待回填期次推进，不会重烧 2026-11；
  回填清零后才允许落 `watermarkPeriod`（手册第（4）步）。

## 21. S17 追加：会话日志的**物理帧契约**（2026-12-28 事故取证）

修完 `repair-session-tail.mjs` 的会话（session-2185e5b3）重启后**从列表里整个消失**——没有报错、
没有红条，就是看不见了。同批消失的还有 2026-12-21 被 `repair-plugin-records.mjs` 写过的
session-31a8e6a8 与 session-dc635065（隐身 7 天，本轮才发现）。三次同因：

- **列表契约（装机版 0.3.0-rc.5 `@deepseek-ai/dsh-session-persistence-jsonl`）**：
  `src/index.ts:91-95` `assertZstdHeaderFrame()` 要求 `plaintext.indexOf(0x0A) === plaintext.length - 1`
  ——**首帧必须只含 header 一行且以 \n 结尾**；`readFirstZstdLine()`（`:1635`）只取
  `scanZstdFrames(content, 1).frames[0]` 解这一帧；任何异常在 `:1293-1306` 被吞成
  「**a corrupt log is not a listed Session**」。会话不在列表 ⇒ `dsh-workspace` 的
  `listStoredHeaders()` 拿不到它 ⇒ `bootstrap()`（`src/index.ts:804-859`，只在 `start()` 跑）
  无从并集回来，`replaceHeaderIndex`/`candidateMatches` 也不放行 ⇒ 显示层彻底没有这条会话。
  第二条契约在 `src/generation.ts:342`：`assertCompleteFramesEndOnRecord()` 拒绝
  「complete frame contains a torn JSONL record」——**每个完整帧必须落在整行边界**。
- **实测对照（同一会话的两个版本）**：app 自己写的原件 `zstd -l` = **806 帧**，node zlib 解首帧
  = **216B / 恰好 1 行**（可列出）；我上轮 CLI 重压出的修复件 = **1 帧 / 4,579,763B**（整库塞进
  首帧）⇒ 判为 corrupt ⇒ 不可列出。内容本身没坏：同一份解码文本过严格 V4 读取器 PASS。
- **node zlib 的多帧解码不可信**：对拼接帧直接 `zstdDecompressSync(整buf)` 会**只返回中间某帧**
  （实测报「first frame holds 12 line(s)」——12 行正是第二个 64KiB 帧），甚至挂住；宿主从不这么用，
  它先 `scanZstdFrames` 拿帧范围再逐帧解。⇒ 自己的读写都要**先扫帧再切片**。
- **落地**：`scripts/session-frames.mjs`＝帧契约单一事实源（逐字移植 `scanZstdFrames`，含
  RLE 块 payload=1B、checksum +4B、reserved bit / block type 拒绝；`compressLogFrames()` 首帧
  **只装 header 行**、其余按 ≤64KiB 整行分帧、写后自检「解码回原文逐字节相同 + 首帧单行」，
  不过就整体放弃重写；`decompressLog()` 遇 torn 帧抛 `SESSION_LOG_TORN_FRAME` 不静默丢数据；
  node zlib 优先、`zstd` CLI 仅作 node < 23.8 兜底）。`scripts/repair-session-tail.mjs` 与
  `scripts/repair-plugin-records.mjs` 的写出改走它。新工具 `scripts/reframe-session-log.mjs`
  **只动帧边界、不动内容**（默认 dry-run，120s 内活跃文件按 LIVE 跳过，留
  `.bak-reframe-<utc>`）——`--all` 即全库体检：本机 428 个日志里命中 4 个违规（3 个已修，
  1 个见下）。守门测试 `tests/session-frames.test.js` 6 例（首帧独占 header、帧不切记录、
  往返字节一致、单帧 blob 被判违规、非 header 首行拒写、不可回读拒写）。
- **修后取证**：三个件重帧后 `firstFrameViolation` 全 null、解码内容与重帧前**逐字节相同**、
  严格 V4 读取器分别 PASS（1639 / 4364 / 906 events）。恢复可见需**重启宿主**（bootstrap 只在
  `start()` 跑，`workspace.json` 只并集不删除）。
- **遗留（未动，等用户拍板）**：`--Users-kong-Documents-personal~0020notes-~4E2A~4EBA~7B14~8BB0--/
  session-0f7e7df0-9152-4ea0-8e73-729dffbeea95` 同为单帧（19 行，mtime **Dec 16 17:09**）——时间对不上
  本机任何一次修复脚本，来源是宿主旧版本或别处拷贝，不在 dsh-experts 工作区，故只报告不擅自改。

## 22. S19 接点核查（技能热重载的**可见性半径** × 插件自身代码的**加载 skew**，2026-12-28 实测）

本轮验证「专家功能是否正常」时撞上的两条 harness 侧事实，都影响怎么测、怎么发版，不改代码只记证据：

- **invalidate() 的半径包含正在运行的会话**。`src/watch.js` 的 teams/ 轮询命中后经
  `SkillProviderControl.invalidate()` 重建 provider，宿主 `ctx.skills.list()` 在**下一轮**即返回新候选——
  本机实证：跑 `tests/watch-wiring.test.js` 期间（它往真实 `teams/` 写一次性团队
  `wire-fixture-<pid>-<rand>`，见该文件 :46/:49），本会话的技能目录里真的出现了
  `collector-wire-fixture-86637-hqp8zn`／`specialist-wire-fixture-86637-hqp8zn-director` 等条目，
  `t.after` 删除后随即消失。⇒ 结论有两条：① 热重载**不需要重启宿主**即可被会话观察到（与"模板现读盘"一致）；
  ② 测试期会污染真实 GUI 目录，所以 fixture 名必须带 pid+随机、清理顺序必须**先 abort watcher 再 rm**
  （win22 上打开的 watcher 钉住目录，反向顺序会让 CI 挂到超时，runs 49745831647/49748893218 取证）。
  台账出处：registerProvider/invalidate 契约（`@deepseek-ai/dsh-skill/src/index.ts` L391 起）+ 本机 2026-12-28 观察。
- **模板每次现读盘，JS 驻留内存 ⇒ 工作区半改态 = 半升级态**。装机是 symlink 直指仓库时，
  `compose.js` 的 `readWorkflowTemplate()` 现读 `templates/*.md`，而 `src/*.js` 已在宿主 ESM 模块图里。
  只改模板不改渲染器（或反之）会让**装载当场失败**：真机报
  `TEMPLATE_MISSING: template advice:EXPERT.md references unknown placeholders: COORDINATOR_TITLE`
  （`git show HEAD:templates/advice.md` 与 `git show HEAD:src/compose.js` 各自自洽，错配纯由 skew 造成）。
  ⇒ 纪律：模板与 `compose.js` 的占位符改动必须**同批**落地；验证装配产物一律走离线组装
  （`node` 直接 import `src/compose.js` 的五件 compose 函数，本轮 29 份正文 `placeholderLeaks=0`）；
  真机复测 persona/solo 装载前**必须重启宿主**，本会话不自行重启。
- **不做**：不为绕开 skew 引入模板/渲染器版本协商（多一层状态、违背"团队是数据不是代码"的简单性）；
  也不给测试加 `teams/` 副本发现路径（宪法只留随包单一发现层）。

## 23. S20 根会话的「当前模型」来源 × 宿主打包模块的可解析性（2026-12-28 M3 零写入收口）

- **背景**：`wikiSink=mnemon` 上线后记忆空间一条纪要都没有，会话日志里连 `plugin:dsh-experts/wiki`
  记录也一条不见（12-22 起全静默）。两条独立的断点，必须分别取证。
- **接点 A：`request/context` 才是根会话上唯一稳定的模型来源**。
  装机版实码 `@deepseek-ai/dsh-agent-loop/lib/index.js:1099-1106`：
  `requestContext = { provider: config.provider, model: config.model, ...contextWindow, ...systemPromptUpdate }`，
  四元组任一变化即 `session.append("request/context", requestContext)`（每会话首帧必发）；
  而 `model/selection` 由 `@deepseek-ai/dsh-agent/lib/index.js:200` **仅在用户改选时** append，
  子会话那条来自 `@deepseek-ai/dsh-subagent/lib/index.js:2067` 的 `create.initialModel`。
  本机全量普查（`~/.dsh/sessions` 逐会话解帧，脚本 `${TMPDIR}/turn-scan.mjs`，走
  `scripts/session-frames.mjs`）：**57 个根会话里 `model/selection` 命中 0、`request/context` 命中 54**；
  含子会话的 314 个里 261 个有 `model/selection`，形如
  `{"provider":"njcb","model":"auto","reasoningEffort":"high"}`（子会话 seq=1 即带）。
  消费侧旁证：`@deepseek-ai/dsh-api-session-controller/lib/types/client/sessions/session.js:878`
  把 `request/context` 与 `turn/end` 并列当轮次边界事件用。
  ⇒ 落地 `src/wiki.js` `latchModel(sessionId, data, source)`：`selection` 优先、`context` 兜底，
  非字符串或空 `provider`/`model` 一律不采；子会话被 `onEvent` 的 main-session 闸门挡在门外，
  所以子会话的 request/context 不会冒充入口会话的模型。
  `wikiModel` 写成裸 model 名（无 `/`）时，`splitModel` 的 fallbackProvider 现在也取得到值。
- **接点 B：外部插件解析不到宿主的 `@deepseek-ai/*` 裸 specifier，只能按 asar 绝对 URL 兜底**。
  取证链：活动 profile 的 `~/.dsh/profiles/desktop/node_modules/@deepseek-ai/` 只有
  `cosmokit`、`dsh-client-ui-sidechat`、`schemastery`；仓库无 `node_modules/@deepseek-ai`；
  从 `src/record.js` 逐级向上（work 目录、`/Users/kong`、`/Users`、`/`）也无该作用域目录
  ⇒ `import('@deepseek-ai/dsh-session-store')` 恒失败，`createRecordChannel` 只 warn 一次然后丢记录。
  兜底实测（`ELECTRON_RUN_AS_NODE=1` 起宿主二进制）：
  `import('file:///Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-session-store/lib/index.js')`
  → `LOADED ok, appendPluginRecord: function`（该包 `lib/index.js:844` 定义、`:1237` 导出；
  `package.json` type=module、exports "." → `./lib/index.js`）。绝对 file URL 不经 exports 图，
  直接落 `lib/index.js` 即可。plain node（含 `node --test`）下 `process.resourcesPath` 为 undefined
  ⇒ 候选表为空，测试与 CLI 不会碰到宿主实体（hermetic 保持）。
  两个坑：① 候选必须拼成**绝对** URL——`join('app.asar/…')` 漏掉 `resourcesPath` 前缀时
  `pathToFileURL` 会按 cwd 补出一个永不存在的 `file:///…/dsh-experts/app.asar/…`，且只表现为
  照旧的「unavailable」warn（首版就踩了，`tests/record.test.js` 现锁全串）；② 带空格的应用名
  要留 `%20` 编码，别手拼字符串。
  ⇒ 落地 `src/record.js` `hostSessionStoreUrls()` + 候选回退序（裸 specifier → asar 候选 →
  一次性 warn），文案与「只响一次」由 `tests/record.test.js` 与既有 `tests/modelhint.test.js:135-149` 共同锁住。
  离线可达性自证（2026-12-28，`ELECTRON_RUN_AS_NODE` 内 import 本仓库 `src/record.js` 喂假 session）：
  候选解析成功，唯一剩余错误是 `dsh-experts: wiki record rejected: TypeError: Receiver must be an
  instance of class Session`——说明已经调到真 `appendPluginRecord`，宿主内 receiver 本就是 Session。
- **仍未定**：12-28 探针轮（本会话 turn 2，description=`dsh-experts-selftest expert:probe`，
  `turn/end reason.kind=completed`）究竟落在 `skipped-no-model` 还是 `failed`——两条分支都会
  先经过接点 B 的丢记录路径，故历史无法回溯。接点 B 修好后重跑一次真实团队调用即可判定；
  面板 `wikiOps` 计数（`src/wiki.js` `stats()`）在通道断时仍在工作，是第一眼可读的降级面。
- **不做**：不为此引入任何 npm 依赖（宪法零依赖），也不把宿主模块路径写死进配置——
  候选表由 `process.resourcesPath` 派生，缺席即静默跳过并如实 warn。
