# NJCB 专家插件 · 需求文档

- 日期：2026-12-15
- 状态：需求定稿（v1 范围），待排期开发
- 基座项目：dsh-experts（fork 自 libinyam/dsh-experts，本地副本 `<repo-checkout>`，远程 `chengjian0924/dsh-experts-infra`）
- 宿主：njcb-harness（DeepSeek Harness 私有分支，**保持零改动**）

## 1. 背景与目标

为 NJCB 场景提供一个"专家插件"：用户提交业务材料后，由对应领域的专家团队（lead + specialist 编排）给出结构化建议；每次专家交互自动总结并沉淀到个人 LLM Wiki（纯 Markdown 文件），供后续会话复用。

三条核心诉求：

1. 根据用户提交的材料给出专业建议；
2. 每次专家交互后，会话总结写入个人 llmwiki（简单 md 文件即可）；
3. 会话中可通过 `@XX专家` 方式调用专家。

## 2. 术语

| 术语 | 含义 |
|---|---|
| 团队（team） | 一组专家 + 工作流 + 升级路由，由 `team.json` + 人设卡目录定义，注册为 skill `experts-<团队名>` |
| 人设卡 | `experts/<id>.md`，专家的领域定位、审查视角、输出要求 |
| lead / specialist | 团队编排：lead 负责任务拆解与汇总，specialist 负责单项审查 |
| LLM Wiki | 个人 Markdown 知识库文件，记录每次专家交互的总结 |
| 材料 | 用户提交给专家评审的文件（@file 引用、图片附件、Office/PDF 文档） |

## 3. 用户故事

1. **材料咨询**：用户 `@风控专家` 并附上材料，专家读取后输出结构化建议，结果回到主会话。
2. **连续追问**：用户对同一专家追问，复用同一 lead 上下文（continuable child）。
3. **自动沉淀**：专家交互回合结束后，系统自动生成总结追加到个人 wiki，主会话不阻塞。
4. **知识复用**：后续会话 `@wiki.md`（现有 @file 机制）把历史总结带回上下文。
5. **阵容管理**：管理员用数据目录（team.json + 人设卡）增改专家阵容，不改代码；插件以 bundle 形式安装/启停。

## 4. 功能需求

### FR1 专家团队定义与注册（复用上游）
- 团队 = 数据目录：`team.json`（花名册/升级路由/工作流/汇报语言）+ `experts/*.md` + 可选 `TEAM.md`。
- 发现范围：仅插件内置 `teams/` 一个固定层（2026-12-17 移除用户自定义团队通道——项目/用户/`teamDirs` 三路全删，残留配置 fail loud）。
- 校验 fail loud；每个团队注册为 skill `experts-<团队名>`。
- 配套脚本：`validate-team` 校验器（脚手架已随自定义通道一并删除）。

### FR2 专家调用（三个入口）
| 入口 | 机制 | 确定性 | 状态 |
|---|---|---|---|
| `/experts-<团队名>` | harness 原生 user-explicit skill invocation | 完全确定 | 已可用 |
| 自然语言 | 模型按 `whenToUse` 路由 | 概率性 | 已可用 |
| `@专家名` / `@团队名` | **待开发**：插件在 `agent/pre-step` 扫描用户消息文本，命中花名册即注入对应团队 skill 指令（复刻 `/name` gesture 机制） | 确定 | v1 开发项 M1 |

非目标（v1 明确放弃，因不改 harness client）：composer `@` 补全菜单、原子 mention chip、`dsh-expert:` URI、专家徽标渲染。

### FR3 材料输入与建议工作流
- 材料形态：`@file` 工作区引用、图片 attachment、粘贴文本；Office/PDF 复用 harness document 组（`office_render`）——是否进 v1 待定（见开放问题）。
- **待开发 M2**：新增 `advice` 工作流模板（上游仅有 `review`）：输入=材料清单+问题，输出=结构化建议（评分/发现/建议/阻塞项 schema）。
- 材料随派遣请求注入 lead/specialist prompt；读取受 harness 现有 fs 授权与 sandbox 约束。
- **待开发 M4**：外发门控——插件注册 `tools/pre-execute`，专家子会话禁止 web 类外发工具触达材料原文（银行合规）。

### FR4 会话总结 → 个人 LLM Wiki
**待开发 M3**，全新模块，要求：

- 触发：`turn/end` 且该回合存在专家派遣（以 subagent activation session 事件为判定依据，可靠且不依赖 @mention 结构化）。
- 内容：问题、材料清单（引用路径而非拷贝原文）、结论/建议、待办；由一次独立 `ctx.llm` 小请求生成。
- 写入：追加 Markdown，按日期/会话分节；以 turn id 作幂等键，重试不重复；并发追加串行化。
- 脱敏（硬约束）：落盘前校验，禁止客户姓名/账号/证件号原文，仅保留脱敏统计字段；违规拒绝写入并告警。
- 可观测：wiki 写入落 session 事件（Model-visible ⟺ logged 约束）。
- 失败不阻塞主回合：总结失败记录事件、可重试，不影响建议交付。

### FR5 Wiki 复用
- v1：`@wiki.md` 手动引用（走 harness 现有 @file 通道，零开发）。
- 后续演进：自动注入相关历史条目（记忆式，待 v1 验证后立项）。

### FR6 交付与安装
- 以外部 bundle 交付：`dsh plugin install github:chengjian0924/dsh-experts-infra`（或内网 git/路径）。
- 所有可变项走插件 Config：wiki 路径/开关/触发范围/总结模型/token 预算/外发门控名单等。

## 5. 非功能需求

- **隐私合规**：材料与总结不外发第三方；脱敏规则进总结 prompt 与落盘校验双层。
- **性能**：总结为异步附加调用，设 token 预算与失败上限；主回合延迟不受影响。
- **配置**：无硬编码 tunables，全部 Config 字段，fail loud。
- **测试**：延续 fork 仓库 node:test 套件 + GitHub Actions 双 OS × 3 Node 版本矩阵；新模块逐个配套测试；脱敏校验必须有对抗用例。
- **兼容**：预稳定期自主定稿；wiki 文件格式与 mention 文本协议自 v1 起保持向后兼容。

## 6. 验收标准（v1 DoD）

1. 安装插件后，`/experts-<njcb团队>` 能启动 lead/specialist 编排并对材料输出结构化建议。
2. 消息中出现 `@<花名册专家名>` 时确定性触发对应团队（含拼写不命中时保持普通文本、不误触发）。
3. 专家回合结束后 wiki 文件新增一节，内容含问题/材料/结论/待办；重复触发同一 turn 不重复写入。
4. 构造含证件号/账号的对话，落盘内容无原文（对抗测试通过）。
5. 专家子会话调用 web 类工具被拒。
6. fork 仓库 CI（双 OS × Node 20/22/24）全绿。（2026-12-16 核对：实码 `.github/workflows/ci.yml` 矩阵为双 OS × Node 18/20/22，本条口径按实码为准；且 fork 的 Actions 自 2026-08-16 起无新 run，此 DoD 目前只有本地 `npm test` 支撑。）

## 7. 开放问题（开发前需业务方确认）

1. NJCB 专家阵容清单：团队数量、各领域专家角色与职责（M6 数据编写的输入）。**已关闭（2026-12-17）**：用户拍板其他专家暂不添加，保持单 director 团队交付，后续需要时再更新阵容（包内 `teams/` 新增团队目录，随插件版本交付，M5-1 watcher 开发期热失效）。
2. 材料类型范围：Office/PDF 是否进 v1（决定 M2 是否接 office_render）。
3. Wiki 粒度：一人一份 / 每专家一份 / 按主题目录。
4. 总结触发范围确认：仅专家交互回合（当前设计）是否够用。
5. 不同专家是否需要绑定不同模型（上游 `modelHint` 仅提示不强制）。
