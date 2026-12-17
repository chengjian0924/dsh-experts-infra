# NJCB 专家插件 · 开发文档

- 日期：2026-12-15
- 复核更新：2026-12-16（M1–M5 全部完成且 M5-2 headless 终裁闭环；剩 M6 业务阵容与开放问题）
- 配套文档：[REQUIREMENTS.md](REQUIREMENTS.md)（需求定稿 v1）
- 代码位置：fork 仓库 `<repo-checkout>`（远程 `chengjian0924/dsh-experts-infra`，master `d064d05`）
- 硬约束：**njcb-harness 主仓零改动**，全部功能落在插件仓库；插件是外部 Cordis bundle，通过 `dsh plugin install` 装载。

## 1. 上游基座现状（fork 已有能力）

| 模块 | 文件 | 职责 |
|---|---|---|
| 插件入口 | `src/manifest.js`（`apply(ctx, config)`） | `inject: ['skills']`，调 `ctx.skills.registerProvider(create)` 注册团队技能 |
| 团队发现 | `src/teams.js` | 仅内置 `teams/` 一个固定发现层（rank 600；自定义通道 2026-12-17 移除，层内同名团队 fail loud）；`loadTeam` 组装技能体 |
| 团队校验 | `src/manifest.js`（team.json 校验部分） | 封闭字段集、未知键拒绝、卡片路径防逃逸（symlink/绝对路径/盘符）、大小上限、fail loud |
| 技能合成 | `src/compose.js` | 工作流模板 + 花名册 + 内联人设卡 + 升级矩阵 + `FINDINGS_SCHEMA`（结构化输出 schema 已存在） |
| 配置 | `src/config.js` | 白名单 27 键（上游 5 键 + M1/M3/M4/M5 逐项追加，见 README 配置表）；守护测试校验 config.js / cordis.patch.yml / README 三处同步 |
| 路径 | `src/paths.js` | `dshHome()`（$DSH_HOME 或 ~/.dsh，M3 wiki 锚点）、包内目录定位 |
| 数据 | `teams/njcb-digital-banking/`、`templates/review.md` + `templates/advice.md` | 上游示例团队 `web-review` 已删除（`304ff0a`）；内置团队换成 NJCB 数字银行管理部（匿名单专家 director，advice 工作流）；两种工作流模板 |
| 脚本 | `scripts/validate-team.mjs`、`wiki-archive.mjs`、`wiki-compact.mjs` | 独立校验 / wiki 归档收缩（M3 增长治理） |
| 测试 | `tests/*.test.js`（node:test）+ CI 双 OS × Node 18/20/22 | 14 个测试文件、198 例（本地全绿，2026-12-16） |

## 2. 开发模块与落地状态

### M1 `@专家名` 文本检测（P0）✅ 已完成（`2811d75` + M5-3 `b4bc8d7`）
- **位置**：新增 `src/mention.js`；入口 `apply` 里追加 `ctx.effect` 注册。
- **机制**：监听 `agent/pre-step`（用户消息进入 agent loop 前），用花名册名字表正则扫描消息文本；命中则把对应 `experts-<team>` 技能指令以系统提示/上下文注入的方式注入本回合，复刻 `/name` gesture 的确定性。
- **名字表来源**：复用 `discoverTeams` 结果 + 各 team.json 的 `experts[].role`；启动时构建，团队目录变化时随 `invalidate` 重建。
- **匹配规则**：`@` + 专家 role/id + 可选后缀"专家"；最长匹配优先；不命中 → 保持普通文本零副作用。
- **新增 Config**（实际键名，全表见 README）：`mentionEnabled`（默认 true）、`mentionMatchMode`（exact|prefix）、`mentionAliases`、`mentionExtraTerms`、`mentionRenderBody`，M5-3 追加 `mentionArbitration`（ask|nearest）。早期设想的 `mention.enabled` / `mention.includeTeamNames` 未采用。
- **风险**：harness 是否有稳定的 pre-step 文本注入点需在实现首日验证（接点台账制：每个 harness seam 记录验证 commit）；若无注入点，降级为"检测后仅提示用户改用 /experts-*"。

### M2 `advice` 工作流模板（P0）✅ 已完成
- **位置**：新增 `templates/advice.md`；`compose.js` 的模板枚举加 `advice`。
- **内容**：输入=材料清单+咨询问题；流程=lead 拆解 → 派 specialist（附材料引用）→ 汇总；输出沿用 `FINDINGS_SCHEMA`（scores/findings/blockers），并在模板中要求"建议"字段面向业务而非代码审查措辞。
- **team.json 变更**：`workflow: "advice"` 即可切换，无 schema 改动。
- **测试**：compose 快照测试（advice 模板渲染、中文 reportLanguage）。

### M3 LLM Wiki 引擎（P0，全新）✅ 已完成（`2811d75`）
- **位置**：新增 `src/wiki.js`；与 M4 共用 `src/index.js` 里的一条 `session/event` 派发，判定用 `subagent/start` + turn 关联（比 `turn/end` 更可靠，seams §8-S2）。
- **触发判定**：本回合存在专家派遣——`subagent` 调用的 `description` 命中 `<团队名> lead` / `<团队名> expert:<id>`（harness 冻结为 child label）才总结；普通回合跳过；`wikiTriggerScope=any-subagent` 时全部 subagent 一律入判（更保守）。
- **总结请求**：一次独立 `ctx.llm` 小调用，prompt 固定四段输出：问题 / 材料清单（路径引用）/ 结论建议 / 待办；带 token 预算上限。
- **写入**：`<dshHome>/experts/wiki.md`（`wikiPath`：裸相对名锚定到 `<dshHome>/experts/`，绝对或 `~` 前缀原样采用），按 `## YYYY-MM-DD · session <id> · turn <turnId>` 分节追加；内存级写队列串行化并发追加。
- **幂等**：以 turnId 为键，落盘前扫描/记录已写 turnId（旁挂 `.state.json` 索引），重试不重复。
- **脱敏双层**：① 总结 prompt 明确禁止客户姓名/账号/证件号原文；② 落盘前正则校验（身份证/银行卡/手机号模式），命中即拒绝写入并记录告警事件。
- **可观测**：写入成功/失败/拒绝均发 session 事件（满足 Model-visible ⟺ logged）。
- **失败隔离**：任何异常只记录事件，绝不 reject 主回合。
- **新增 Config**：`wikiEnabled` / `wikiPath` / `wikiModel` / `wikiMaxTokens` / `wikiRedactPatterns` / `wikiMaxTranscriptChars` / `wikiTimeoutMs` / `wikiTriggerScope`，读端另有 `wikiReadEnabled`。
- **计划外补件（增长治理）**：`scripts/wiki-archive.mjs` 离线归档（旧节移入 `wiki-archive.md`，原位留 LLM 蒸馏索引，自动备份/幂等/`--dry-run`）+ advice 模板的消费端冲突约定（同话题以较新条目为准、冲突必须双列）。

### M4 外发门控（P1）✅ 已完成
- **位置**：新增 `src/egress.js`；注册 `tools/pre-execute`。
- **逻辑**：当前会话为专家派遣的 child（或本回合激活了专家技能）时，web 搜索/抓取类工具调用直接拒绝，返回可读错误（银行合规：材料原文不出内网）。
- **新增 Config**：`egressEnabled`、`egressBlockedTools`（默认 `web_search,web_fetch`，逗号/分号分隔、大小写不敏感；可加 `bash` 粗封 shell 网络）。
- **已声明边界**：按工具名匹配，不覆盖 shell 内网络命令；门控树由插件加载后的 `subagent/catalog` 事件构建，加载前已存在的 child 不在树内；自身异常 fail-open。
- **测试**：guard 对抗用例——child 里调 web 工具必须被拒；主会话普通 web 使用不受影响。

### M5 引擎增强（P1）
- ✅ M5-1 团队 watcher（`src/watch.js`）：`SkillProviderControl.invalidate()` + `node:fs` 分层非递归监听，同时失效技能目录缓存与 @ 词典缓存；`fs.watch` 不可用时退化为 mtime 指纹轮询。开关 `teamWatchEnabled`。
- ✅ M5-3 @ 冲突仲裁（`src/mention.js`）：新增限定语法 `@团队名/专家id`（仅空白/行首边界识别，邮箱不误判）；同名词条命中多团队时 `mentionArbitration=ask`（默认，反问并给可复制限定写法）或 `nearest`（按 rank 确定性收敛）。歧义走注入反问而非抛 INVALID_TEAM——运行期歧义不是团队数据错误，抛错会中断用户回合。
- ✅ M5-2① `expertRoster` 补 `modelHint`：`src/teams.js` 两处映射（`toCandidate` / `loadTeam`）增量透传可选字段，旧消费端不受影响；已交付（`3505d2d`，`tests/teams.test.js` 锁定「只在花名册声明时才有该键」）。
- ✅ M5-2②③ 派遣模型偏差审计器（`src/modelhint.js`，v2 按装机 0.3.0-rc.1 修订）：**descriptor 不再携带模型字段**（0.2.2-rc.5 快照会写 agentProvider/agentModel，0.3.0-rc.1 起只写 version/mode/provider/label——manager.ts startLocalNamed 实码 + 真实 child 日志双证）；身份靠 `subagent/descriptor` 的 label（`<团队> expert:<id>`，compose 注入），实际派遣模型取 child 会话自身的 `request/context` 事件（data.model/data.provider，首个即审、多轮不重复），descriptor 带 agentModel 的旧形态保留立即审路径（版本前向兼容）。仅审花名册声明 modelHint 的派遣；不一致每会话一条警告 + 每会话掩码记录（observed + outcome:drift/consistent/no-hint，仅协议枚举，无会话内容），记录走宿主 `appendPluginRecord` 通道（`plugin:` 类型必须带 ignorable 标记提交，且在 `session/event` 监听器内同步提交会被重入守卫拒绝 → `queueMicrotask` 延迟落盘）；lead/无 hint/无关 label 跳过、收不到事件静默、内部异常 fail-open；`src/index.js` 共享 `session/event` 分发器接入，`modelHintAuditEnabled`（默认 true，env `DSH_EXPERTS_MODEL_HINT_AUDIT=0`）三处配置同步；单测 12 例 + fixture 回放 3 例。
  **headless 终裁已闭环（2026-12-16，四跑实证，证据 `tests/fixtures/e2e/m5-2-modelhint-e2e.json` + 两份 child 日志切片 + `tests/modelhint-fixture.test.js` 回放）**：真实嵌套派遣链 main→lead→risk（maxDepth=2 patch）下，depth-1/depth-2 child 的 descriptor 与 request/context 事件均到达根插件监听器；risk 派遣 qwen3.6-plus vs 花名册 hint deepseek-v4-pro → drift 记录与警告按设计落地（observed→drift 两条，ignorable:true，数据脱敏）。同时钉死三条产品级 seam（详见 docs/seams.md §10 S6 终裁段）：(1) 外部插件裸 import 宿主包不可解析（symlink realpath 链）→ 审计持久记录仅在宿主暴露包链/实体安装时可用，否则降级仅日志（run3/run4 差分实证）；(2) 宿主 `subagent.maxDepth` 默认 1，lead→specialist 嵌套需要 ≥2（默认配置下 lead 会直接拒绝派遣，run2 实证）；(3) headless 无 console logger exporter，插件 warn 不进 stderr（cordis 内建 logger 只写内存环形缓冲），审计以 plugin: 记录为持久输出。
  seam 上限不变（docs/seams.md §10 S6）：`subagent` 的 provider/model 仅在 host `modelSelection: true`（默认 false）时进入 schema，`PreToolDecision` 契约明文排除入参改写，所以插件只能「模板要求显式传参 + 事后审计告警」，不能硬强制。
  one-shot descriptor 无模型字段只能跳过不能报偏差（形态随版本分叉，读端已按双路径兼容）。

### M6 NJCB 阵容数据（P0，已按业务决策收窄）
- **位置**：fork 仓库 `teams/njcb-<领域>/`（内置发现层唯一入口；项目 `.dsh/experts` 交付形态已随 2026-12-17 移除自定义团队通道一并删除）。
- **产出**：每个团队 `team.json` + `experts/*.md` 人设卡，workflow 选 `advice`；用 `scripts/validate-team.mjs` 门禁校验。
- **业务决策（2026-12-17，用户拍板）**：其他专家**暂不添加**，保持现有单 director 团队（`teams/njcb-digital-banking/`）交付；后续需要时再更新阵容——在包内 `teams/` 新增团队目录即可（随插件版本交付，开发期 M5-1 watcher 热失效目录缓存，无需重载插件）。开放问题 1 就此关闭（答案：当前只有 director，其余后续补充）。

### M7 Web 面板（P1）
- ✅ M7-1 只读专家面板（`src/web.js` + `client.js`，2026-12-17 交付）：Host 侧在可选 `webServer` 服务上注册 `GET /api/dsh-experts/teams`（`WebResourceRoute`，`ctx.inject(['webServer'])` 接线，headless profile 自动缺席）；每次请求重跑发现，与 M5-1 热更新天然联动，路由不接受任何查询参数（带参 400）。浏览器侧新增 `dsh.client` 清单段（`platform: web`、内联 zh/en 词典、零构建）注册侧栏图标 + `main` 槽面板：花名册卡片（主持/专家徽章、modelHint 徽片、人设卡摘要与展开）、来源/工作流徽片、错误态显式重试、扫描中断 incomplete 横幅。样式只用 `--dsw-alias-*` 主题 token，暗色自动跟随；文本全走 Client locale 服务。接口契约（含 405/500 fail-loud 与参数拒绝）与接点实证见 `docs/seams.md` §10 S8。已知上限：发现层仅随包 `teams/`（面板即全部阵容），人设卡摘要为纯文本切分非 markdown 渲染。

## 3. 开发顺序与依赖

```
P0: ~~M6 占位团队 ──► M2 advice 模板 ──► M1 @检测 ──► M3 wiki 引擎 ──► 端到端冒烟~~ 全部完成
P1: ~~M4 外发门控~~ ✅；~~M5-1/M5-2/M5-3~~ ✅ 全部完成；M6 业务阵容已按 2026-12-17 业务决策收窄交付；~~M7-1 只读专家面板~~ ✅（2026-12-17）
仍阻塞：M6 真实阵容清单（开放问题 1）
```

- M1 依赖 harness seam 验证（风险最高，最先做 spike）。
- M3 依赖 M2 产生的会话事件形态（判定"专家派遣"需要先有跑通的团队）。

## 4. harness 接点台账（需在 njcb-harness 实码逐一验证）

| 接点 | 用途 | 状态 |
|---|---|---|
| `ctx.skills.registerProvider(create, {signal, invalidate})` | 团队→技能 | 上游已验证 |
| `agent/pre-step`（或等价回合前钩子） | M1 @检测注入 | ✅ 已验证（seams §8-S1 + §6-R1 bundle 真实会话） |
| `turn/end` + subagent activation 事件 | M3 触发判定 | ✅ 已验证（seams §8-S2；判定改用 `subagent/start`） |
| `ctx.llm`（插件内发起独立小请求） | M3 总结 | ✅ 已验证（seams §8-S3，`ctx.llm.stream`） |
| `tools/pre-execute` | M4 门控 | ✅ 已验证（seams §8-S4 + §6-R4 真实 headless e2e） |
| `ctx.subagents` 派遣/continuable child | lead/specialist 编排 | ✅ 已验证（seams §6-R1：lead child 真实启动，`mode=continuable`） |
| `subagent/descriptor` + child 会话 `request/context` 模型信号 | M5-2② 审计 | ✅ 已实证（2026-12-16 headless 终裁：descriptor 仅 version/mode/provider/label，实际模型在 child 自身 `request/context` 的 data.model/provider；depth-1/depth-2 child 事件均到达根插件监听器，drift 记录落地；`plugin:` 记录通道与 maxDepth 两条 seam 见 seams §10 S6） |
| `webServer` 服务 `WebResourceRoute` + `ctx.inject(['webServer'])` 可选服务 | M7-1 面板数据桥 | ✅ 已验证（cordis_inspect Service(webServer) 方法契约 + dshmarket 路由先例，2026-12-17；seams §10 S8） |
| 浏览器 client 模块（`dsh.client` 清单 / `__ModuleLoader__` / slots / locale / theme token） | M7-1 面板 UI | ✅ 已验证（templates/decoration 模板 + dshmarket client 实码 + cordis_inspect Theme.listTokens/Slots，2026-12-17；seams §10 S8） |

每个接点验证后在本表补 harness commit/文件引用；harness 预稳定 API 漂移时以本表为回归清单。验证基线记在 `docs/seams.md` 抬头：njcb-harness `f6913dafc0`（v0.2.2-rc.5）+ 本机全局 dsh 0.3.0-rc.1 headless profile。
**版本策略缺口**：原计划「README 钉住已验证的 njcb-harness 版本范围」尚未落地——README 目前无任何 harness 版本声明，版本约束只存在于 seams.md。

## 5. 测试策略

- 延续 `node --test`；新模块单文件对应：`mention.test.js` / `wiki.test.js` / `egress.test.js` / `advice.test.js`。
- M3 关键用例：幂等（同 turnId 两次触发只写一节）、并发追加不交错、脱敏拒绝写入、总结失败不影响主流程标记。
- M1 关键用例：命中/不命中/歧义/拼写近似不误触发。
- 脱敏必须带对抗样本（含证件号/账号的对话记录）。
- CI 维持双 OS × Node 18/20/22（`ci.yml` 实际矩阵；早期文档口径 20/22/24 已按实码修正）。fork 的 Actions 自 2026-12-16 起恢复可用：run 49753172577 六条腿全绿（`windows-latest, 22` 用时 23 秒），DoD#6 由 CI 支撑，不再只是本地 `npm test`。此前该腿连续 9 次 cancelled 的真因（watch-wiring 用例泄漏未关闭的 watcher 句柄 + `timeout-minutes` 把挂死记成 cancelled）见 `docs/seams.md` §10 S7。win22 上目前只剩一条平台性 skip：`card path escaping via symlink rejected`（Windows 建符号链接需权限）。
- 无 harness 真实依赖的单测用 stub ctx。
- 端到端：本地 `pnpm dsh --profile headless`（njcb-harness 侧）+ 插件 bundle 安装跑一条真实 @专家→建议→wiki 落盘链路，手工验证后把 transcript 存 fork 仓库 `tests/fixtures/e2e/`。

## 6. 目录规划（fork 仓库）

```
src/
  index.js manifest.js teams.js compose.js config.js paths.js errors.js   # 上游
  mention.js      # M1 ✅（含 M5-3 冲突仲裁）
  wiki.js         # M3 ✅
  egress.js       # M4 ✅
  watch.js        # M5-1 ✅
  modelhint.js    # M5-2②③ ✅ descriptor 偏差审计（已接线）
teams/
  njcb-digital-banking/          # M6 占位团队（业务阵容确认后填充/新增）
templates/
  review.md       # 上游
  advice.md       # M2 ✅
scripts/
  validate-team.mjs wiki-archive.mjs wiki-compact.mjs   # 校验 + M3 归档
tests/
  *.test.js helpers.js fixtures/e2e/   # 14 文件 / 198 例
docs/
  seams.md        # 接点台账（§4 的仓库内副本，随代码演进更新）
```

## 7. 风险与决策记录

1. **不改 harness ⇒ @ 无 composer 补全**：v1 用文本检测方案，UI 体验降级已被用户接受；若 pre-step seam 不可用，回退为仅 `/experts-*` + 自然语言路由（M1 标记为不可交付并说明）。
2. **harness API 漂移**：预稳定期，接点台账 + 版本钉住缓解；每次 harness 升级跑 fork 全量测试。
3. **脱敏误放**：正则双层可能漏（如非标准证件号）；v1 接受"宁可拒绝写入"的保守策略，漏放风险在文档中声明，合规评审另行确认规则表。
4. **monorepo 迁移**：已决策不做——njcb-harness 保持零改动，插件以外部 bundle 交付。
