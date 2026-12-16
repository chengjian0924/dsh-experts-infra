# NJCB 专家插件 · 开发文档

- 日期：2026-12-15
- 配套文档：[REQUIREMENTS.md](REQUIREMENTS.md)（需求定稿 v1）
- 代码位置：fork 仓库 `<repo-checkout>`（远程 `chengjian0924/dsh-experts-infra`，master `9a486b0`）
- 硬约束：**njcb-harness 主仓零改动**，全部功能落在插件仓库；插件是外部 Cordis bundle，通过 `dsh plugin install` 装载。

## 1. 上游基座现状（fork 已有能力）

| 模块 | 文件 | 职责 |
|---|---|---|
| 插件入口 | `src/manifest.js`（`apply(ctx, config)`） | `inject: ['skills']`，调 `ctx.skills.registerProvider(create)` 注册团队技能 |
| 团队发现 | `src/teams.js` | 四层优先级扫描：项目 `.dsh/experts` > `teamDirs` > `$DSH_HOME/experts` > 内置 `teams/`；`loadTeam` 组装技能体 |
| 团队校验 | `src/manifest.js`（team.json 校验部分） | 封闭字段集、未知键拒绝、卡片路径防逃逸（symlink/绝对路径/盘符）、大小上限、fail loud |
| 技能合成 | `src/compose.js` | 工作流模板 + 花名册 + 内联人设卡 + 升级矩阵 + `FINDINGS_SCHEMA`（结构化输出 schema 已存在） |
| 配置 | `src/config.js` | 白名单 5 键：`providerName` / `includeDefaultRoots` / `dshHome` / `teamDirs` / `includeBundledTeams` |
| 路径 | `src/paths.js` | `dshHome()`（$DSH_HOME 或 ~/.dsh）、`findGitRoot()`、包内目录定位 |
| 数据 | `teams/web-review/`、`templates/review.md` | 唯一示例团队、唯一 `review` 工作流模板 |
| 脚本 | `scripts/new-team.mjs`、`validate-team.mjs` | 团队脚手架 / 独立校验 |
| 测试 | `tests/*.test.js`（node:test）+ CI 双 OS × Node 20/22/24 | 已有 7 个测试文件 |

## 2. 待开发模块

### M1 `@专家名` 文本检测（P0）
- **位置**：新增 `src/mention.js`；入口 `apply` 里追加 `ctx.effect` 注册。
- **机制**：监听 `agent/pre-step`（用户消息进入 agent loop 前），用花名册名字表正则扫描消息文本；命中则把对应 `experts-<team>` 技能指令以系统提示/上下文注入的方式注入本回合，复刻 `/name` gesture 的确定性。
- **名字表来源**：复用 `discoverTeams` 结果 + 各 team.json 的 `experts[].role`；启动时构建，团队目录变化时随 `invalidate` 重建。
- **匹配规则**：`@` + 专家 role/id + 可选后缀"专家"；最长匹配优先；不命中 → 保持普通文本零副作用。
- **新增 Config**：`mention.enabled`（默认 true）、`mention.includeTeamNames`。
- **风险**：harness 是否有稳定的 pre-step 文本注入点需在实现首日验证（接点台账制：每个 harness seam 记录验证 commit）；若无注入点，降级为"检测后仅提示用户改用 /experts-*"。

### M2 `advice` 工作流模板（P0）
- **位置**：新增 `templates/advice.md`；`compose.js` 的模板枚举加 `advice`。
- **内容**：输入=材料清单+咨询问题；流程=lead 拆解 → 派 specialist（附材料引用）→ 汇总；输出沿用 `FINDINGS_SCHEMA`（scores/findings/blockers），并在模板中要求"建议"字段面向业务而非代码审查措辞。
- **team.json 变更**：`workflow: "advice"` 即可切换，无 schema 改动。
- **测试**：compose 快照测试（advice 模板渲染、中文 reportLanguage）。

### M3 LLM Wiki 引擎（P0，全新）
- **位置**：新增 `src/wiki.js` + 入口注册 `turn/end` 监听。
- **触发判定**：本回合 session 事件流中存在专家派遣（subagent activation 事件，leader 标签匹配 `experts-*` 技能派生的 child）才总结；普通回合跳过。
- **总结请求**：一次独立 `ctx.llm` 小调用，prompt 固定四段输出：问题 / 材料清单（路径引用）/ 结论建议 / 待办；带 token 预算上限。
- **写入**：`<dshHome>/wiki/llmwiki.md`（可配），按 `## YYYY-MM-DD · session <id> · turn <turnId>` 分节追加；内存级写队列串行化并发追加。
- **幂等**：以 turnId 为键，落盘前扫描/记录已写 turnId（旁挂 `.state.json` 索引），重试不重复。
- **脱敏双层**：① 总结 prompt 明确禁止客户姓名/账号/证件号原文；② 落盘前正则校验（身份证/银行卡/手机号模式），命中即拒绝写入并记录告警事件。
- **可观测**：写入成功/失败/拒绝均发 session 事件（满足 Model-visible ⟺ logged）。
- **失败隔离**：任何异常只记录事件，绝不 reject 主回合。
- **新增 Config**：`wiki.enabled` / `wiki.path` / `wiki.model` / `wiki.maxTokens` / `wiki.redactPatterns`（追加自定义脱敏正则）。

### M4 外发门控（P1）
- **位置**：新增 `src/egress.js`；注册 `tools/pre-execute`。
- **逻辑**：当前会话为专家派遣的 child（或本回合激活了专家技能）时，web 搜索/抓取类工具调用直接拒绝，返回可读错误（银行合规：材料原文不出内网）。
- **新增 Config**：`egress.enabled`、`egress.blockedTools`（工具名/组名单）。
- **测试**：guard 对抗用例——child 里调 web 工具必须被拒；主会话普通 web 使用不受影响。

### M5 引擎增强（P1）
- ✅ M5-1 团队 watcher（`src/watch.js`）：`SkillProviderControl.invalidate()` + `node:fs` 分层非递归监听，同时失效技能目录缓存与 @ 词典缓存；`fs.watch` 不可用时退化为 mtime 指纹轮询。开关 `teamWatchEnabled`。
- ✅ M5-3 @ 冲突仲裁（`src/mention.js`）：新增限定语法 `@团队名/专家id`（仅空白/行首边界识别，邮箱不误判）；同名词条命中多团队时 `mentionArbitration=ask`（默认，反问并给可复制限定写法）或 `nearest`（按 rank 确定性收敛）。歧义走注入反问而非抛 INVALID_TEAM——运行期歧义不是团队数据错误，抛错会中断用户回合。
- ⬜ M5-2 `modelHint` 强制化：**受 seam 上限约束**（docs/seams.md §10 S6，含 M5-2 实现前补充核查）。`subagent` 工具的 provider/model 仅在 host `modelSelection: true`（默认 false）时进入 schema；`PreToolDecision` 契约明文排除入参改写。插件侧上限＝模板要求 lead 显式传参 + `subagent/descriptor` 事后一致性审计。核查已完成（2026-12-16，静态实码）：审计可靠 descriptor.label 定位专家；one-shot descriptor 无模型字段需跳过；child 事件可见性未实证，审计器需 fail-open 并在实现时跑一次真实 headless 验证；前置代码变更：`expertRoster` 需补 `modelHint` 字段。待开发。

### M6 NJCB 阵容数据（P0，等业务输入）
- **位置**：fork 仓库 `teams/njcb-<领域>/`（内置）+ 交付形态支持项目 `.dsh/experts`。
- **产出**：每个团队 `team.json` + `experts/*.md` 人设卡，workflow 选 `advice`；用 `scripts/validate-team.mjs` 门禁校验。
- **阻塞项**：开放问题 1（阵容清单）——业务方未确认前只能先用占位团队跑通链路。

## 3. 开发顺序与依赖

```
P0: M6 占位团队 ──► M2 advice 模板 ──► M1 @检测 ──► M3 wiki 引擎 ──► 端到端冒烟
P1: M4 外发门控、M5 增强（P0 全部落地后）
```

- M1 依赖 harness seam 验证（风险最高，最先做 spike）。
- M3 依赖 M2 产生的会话事件形态（判定"专家派遣"需要先有跑通的团队）。

## 4. harness 接点台账（需在 njcb-harness 实码逐一验证）

| 接点 | 用途 | 状态 |
|---|---|---|
| `ctx.skills.registerProvider(create, {signal, invalidate})` | 团队→技能 | 上游已验证 |
| `agent/pre-step`（或等价回合前钩子） | M1 @检测注入 | **待验证** |
| `turn/end` + subagent activation 事件 | M3 触发判定 | **待验证** |
| `ctx.llm`（插件内发起独立小请求） | M3 总结 | **待验证** |
| `tools/pre-execute` | M4 门控 | **待验证** |
| `ctx.subagents` 派遣/continuable child | lead/specialist 编排 | 上游 skill 正文驱动，部分已验证 |

每个接点验证后在本表补 harness commit/文件引用；harness 预稳定 API 漂移时以本表为回归清单。版本策略：fork 仓库 README 钉住已验证的 njcb-harness 版本范围。

## 5. 测试策略

- 延续 `node --test`；新模块单文件对应：`mention.test.js` / `wiki.test.js` / `egress.test.js` / `advice.test.js`。
- M3 关键用例：幂等（同 turnId 两次触发只写一节）、并发追加不交错、脱敏拒绝写入、总结失败不影响主流程标记。
- M1 关键用例：命中/不命中/歧义/拼写近似不误触发。
- 脱敏必须带对抗样本（含证件号/账号的对话记录）。
- CI 维持双 OS × Node 20/22/24；无 harness 真实依赖的单测用 stub ctx。
- 端到端：本地 `pnpm dsh --profile headless`（njcb-harness 侧）+ 插件 bundle 安装跑一条真实 @专家→建议→wiki 落盘链路，手工验证后把 transcript 存 fork 仓库 `tests/fixtures/e2e/`。

## 6. 目录规划（fork 仓库）

```
src/
  index.js manifest.js teams.js compose.js config.js paths.js errors.js   # 上游
  mention.js      # M1
  wiki.js         # M3
  egress.js       # M4
teams/
  web-review/     # 上游示例
  njcb-<领域>/    # M6（业务确认后填充）
templates/
  review.md       # 上游
  advice.md       # M2
scripts/
  new-team.mjs validate-team.mjs   # 上游
tests/
  *.test.js helpers.js
docs/
  seams.md        # 接点台账（§4 的仓库内副本，随代码演进更新）
```

## 7. 风险与决策记录

1. **不改 harness ⇒ @ 无 composer 补全**：v1 用文本检测方案，UI 体验降级已被用户接受；若 pre-step seam 不可用，回退为仅 `/experts-*` + 自然语言路由（M1 标记为不可交付并说明）。
2. **harness API 漂移**：预稳定期，接点台账 + 版本钉住缓解；每次 harness 升级跑 fork 全量测试。
3. **脱敏误放**：正则双层可能漏（如非标准证件号）；v1 接受"宁可拒绝写入"的保守策略，漏放风险在文档中声明，合规评审另行确认规则表。
4. **monorepo 迁移**：已决策不做——njcb-harness 保持零改动，插件以外部 bundle 交付。
