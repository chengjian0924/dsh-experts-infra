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

- [x] **R1 已闭环（M1 端到端冒烟）**：外部 bundle 装载路径（`dsh plugin add link:<repo-checkout>` + bundles 列表，全局 dsh 0.3.0-rc.1 headless profile）实测 `apply(ctx)` 拿到完整 runtime context：`ctx.on('agent/pre-step')` 挂载生效——会话日志出现 `source.kind=agent-inject` 注入消息（system-reminder 指令 + 8.4KB 技能全文），模型 reasoning 原样引用注入文本并真实启动 `subagent/descriptor label=njcb-digital-banking lead`（mode=continuable）。词典两条触发路径各验证一次：人设卡括注头衔（@数字银行管理部负责人）与 mentionAliases 词条（@数字银行管理部专家）。证据：`tests/fixtures/e2e/m1-mention-bundle.json`。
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
