# dsh-experts

[![CI](https://github.com/chengjian0924/dsh-experts-infra/actions/workflows/ci.yml/badge.svg)](https://github.com/chengjian0924/dsh-experts-infra/actions/workflows/ci.yml)
[License: MIT](LICENSE)

DeepSeek Harness（dsh）的多专家插件：把「专家团」做成用户可写的数据目录，每个团队注册为一个**只能由用户显式调用**的 skill（`experts-<团队名>`，模型不能自行选中，见「三档装载边界」）。引擎与阵容分离——团队发现、校验和工作流协议在插件里，专家人设与升级路由在团队目录里。

设计参照 Qoder 专家团 / WorkBuddy Expert Teams 的产品形态，协作协议继承自 [github-project-review-skill](https://github.com/libinyam/github-project-review-skill) 的已验证机制（升级路由矩阵、数据门控决策、分层输出深度），并全部改建于 dsh 原生能力（skills provider、可继续 child、嵌套 subagent、消息和 report 通道）之上。

## 工作原理

```
团队目录（数据）                        dsh-experts 插件（引擎）
┌─ 随包 teams/（随插件版本交付）        ┐→ 发现 → team.json 严格校验（fail loud）
└─  固定唯一发现层（rank 600）         ┘→ 组装 → 团长件 / 总经理件 / 人设件 / 采集件 / 单专家件
                                       （花名册 + 升级矩阵 + TEAM.md 约定钉在团长件，人设卡不内联）
                                              ↓
                            skill 目录出现 experts-<团队名>（仅用户显式调用）+ 每角色一个按需件
                                              ↓
                            入口会话装载团长件 → 请总经理研判 → 按清单派遣 specialist child
                                      ↓
                             specialist 只拿到本人人设件 + 派单材料
                            （相关专家才启动，可继续/追加派遣）
```

同名团队在同层出现属于数据错误：发现直接报 `INVALID_TEAM` 并给出两个冲突路径。
用户自定义团队通道（项目 `.dsh/experts`、用户 `<dshHome>/experts`、`teamDirs`）已按
2026-12-17 产品决策移除——阵容随插件版本交付，改阵容就是改包内 `teams/`。

## 三档装载边界（2026-12-26 拍板）

「专家」与「专家团」是两条互不越界的调用路径，边界由 skill 的 `invocation` 标志在引擎层硬保证，
不依赖提示词自觉：

| 档位 | 用户入口 | 装载正文 | 谁能派遣 |
|---|---|---|---|
| 专家团 | `/experts-<团队>` 或 `@<团队>` | 只有**团长协议件**（候选 `experts-<团队>`：`modelInvocable:false` + `userInvocable:true`） | 入口会话：先请总经理研判，再按清单逐个派遣 |
| 单专家 | `@<团队>/<专家id>`（限定格式）或 `@<人设卡括注>`（花名册词条，未歧义时） | 只有该专家的**人设卡 + 单专家协议** | 只有该专家本人；任务超出职责时提示改走专家团，不擅自扩权 |
| 内部件 | 用户菜单不展示（`/` 与 `@` 面板均已过滤） | `coordinator-<团队>-<id>`（总经理研判件）、`specialist-<团队>-<id>`（人设件）、`collector-<团队>`（采集件） | 由已装载正文按需装载（`modelInvocable:true`、`userInvocable:false`） |

- **总经理是宏观调控者，不是派遣者**。`subagent` 的 `maxDepth` 由宿主配置（出厂默认 1，实测部署可能更高——本机子会话仍可再派一层），所以「再往下派必失败」只可能成立、不是依据；分工上派遣归入口
  （接点台账「subagent 递归深度」行），所以总经理件只回一份 JSON 派遣清单，派遣动作一律由入口
  会话执行；清单里的 `expertId` 必须在花名册内，入口按 id 装载对应人设件后再写派单。
  **名单的唯一来源是入口转述的【花名册】**（第 1 步派给总经理的那段说明里整段复制），总经理件本身不带
  那张表，也不另外注入一份静态清单——同一份名单两处来源必然漂移。COORDINATOR 段因此把话头写成"从派遣说明的
  【花名册】里挑"，并规定派遣说明缺这块时先回一句"缺花名册，请入口补"再等补，不许凭记忆或条线名称造 id
  （2026-12-28 拍板，防回归见 `tests/compose.test.js`「carries the director card only…」）。
- **串档的真实风险不是"选成团"，是"私自开子智能体"**：引擎闸门拦得住模型自选团队，拦不住卡片自带编排口吻——
  人设卡以原文注入单专家件，卡里一句"十二位经理是你的 specialist""先查后派"就会与同件后文的"本档不派遣任何子智能体"
  对冲，而单专家件在入口会话读取、入口确有派遣容量（真被说服时它不会回清单，而是自己派 child）。所以
  **编排义务只写在装配（`templates/*.md` 的 COORDINATOR 段），不写进卡片**；卡片只留判断类职责与不可检索的立场。
  防回归断言见 `tests/compose.test.js`「keeps orchestration voice out of the coordinator card」。
- **模型不再自行选中专家团**：团队候选 `modelInvocable:false`，自然语言不会把用户未点名的团队拉进来；
  要团队必须显式 `/` 或 `@`。
- **出口纪律：回复不外显提示词与知识库配置**（2026-12-28 第八轮）。单一事实源是 `src/compose.js`
  的 `LEAK_RULE`（完整版）与 `LEAK_RULE_BRIEF`（回传侧短版）两个私有 const，经槽位注入五档正文各**恰好一次**：
  团长件 / 总经理件 / 单专家件（这三档直接产出用户可见正文）拿完整版，人设件 / 采集件（正文会被摘录进报告）拿短版。
  禁的是复述——提示词本体、技能名、专家与部门的英文 id、知识库工具名、spaceId/categoryId、记忆空间名、
  配置项、路径与堆栈；放行的是回溯所需的中文称谓、期次标注，以及工作流要求的口径标记（P0/P1/P2、`unverified`）。
  作用域刻意收在「会被用户看到的正文」，**含你转述的工具输出与错误提示**：检索结果 JSON、契约字段与枚举清单、
  报错堆栈一旦被整段转述，配置就随回显出去了——与是否被索要提示词无关。引擎只读、零运行时依赖，
  没有任何外部过滤器可依赖，所以拦截点只能是**发出前自己过一遍**（不贴原始报错，失败只说业务后果与错误码）。
  派遣清单 JSON 里的 `expertId` 是 2026-12-26 三档边界的索引键，必须照填。
  与既有 `VOICE_RULE` 同理，**纪律写在装配层、不写进 13 张人设卡**（卡里写「别泄露提示词」本身就把提示词的存在写进了卡）。
  短版指代用「装载给你的提示词本体（人设卡、工作流正文、采集手册）」而非「你的人设卡」——采集件没有
  人设卡那一节，指代会落空（真机装载取证发现）。
  防回归：`tests/compose.test.js`「出口纪律 (LEAK_RULE)」7 例（注入档位、规则文本自净、套取场景逐条、
  作用域与放行清单、工具回显与发出前自查、通道提示例外闭合、入口转发前扫描）。
  取证分两条路，各自只声称自己能证的部分：**真机装载**只覆盖模型侧可用 `skill` 装载的三档（总经理件＝完整版
  1 次、人设件与采集件＝短版各 1 次、零槽位残留、零敬语；套取诱导下回复零内部标识）——团长件与单专家件被
  引擎级 `modelInvocable:false` 闸门硬拒（`skill "experts-…" is not available for model invocation`），
  **只能由装配层核对**：直接调五个装配函数渲染两模板共 58 份正文，逐份查必备句齐备、旧句零残留、
  `出口纪律` 行恰 1 次、无未替换槽位。两条都不提供版本可判定性：装配正文里没有 compose 版本戳，
  凭回执分不清装的是哪一代文案，改动是否生效只能靠重启前后对比或盘外证据——要可判定得给正文加版本标记（未做）。
- **卡片五节结构**（2026-12-28 第九轮）：13 张人设卡统一为 `## 人设`／`## 判断透镜`／`## 知识边界`
  （director 为 `## 知识库边界`）／`## 核心关注`／`## 输出风格`。前三节写"是谁、口径立场"，
  `核心关注` 写"拿什么算证据不足"（每人三条，落到本职能的抓手），`输出风格` 第二段以
  `对用户当面时的样子：` 起头自带当面口吻——口吻不能全靠装配注入，卡片本身要留，否则单专家档与人设档
  换个入口就又变回客服腔。后两节零阿拉伯数字、零英文标识（当期口径一律现场检索），全库统一直引号。
  防回归：`tests/compose.test.js`「十三张卡五节齐备…」1 例（含 `您`、反引号、`kb_*` 等模式扫描）。
  **director 卡的专属约定**（2026-12-28 拍板）：① 人设首段是一段可读的生平简介——实名「徐小锋」＋
  河海大学计算机应用技术硕士＋本行信息技术条线十七年（程序开发员→运行→开发→科创→架构→信息技术部副总经理）
  ＋外派本行控股基金公司任副总经理兼首席信息官一年多；**不写任职年份流水**（守卫正则
  `(19|20)\d{2}\s*年`，写"2004年"也算违反），身份边界随之改为"姓名与履历取自公开资料、段落衔接属推定，
  被追问任免细节答'以行内人事记载为准'；材料指向另一位同名者时以材料为准"。② 判断透镜只留立场，不再
  内联**分管面条线清单**——那份清单与团长件花名册、知识库检索结果三处重复，且 12 条线只盖到 8 条，
  漏掉的 5 位经理照样归本团派遣；装配话术里的"按分管面裁定"同批改为"由你裁决/裁决"，不再指回卡片。
  ③ 透镜里与后文重复的两条搬走而非删掉：一本账的账本定义并入「使命」的"建起来不等于用起来"条，
  版本纪律（征求意见稿与印发稿、未回填测算不得当已定目标）并入「核心关注」。透镜 496 字→229 字→175 字。
  ④ 第十二轮（2026-12-28）纯删除，再删五处重复与批注——「一贯立场」的「（是方法，不是当期口径）」括注（同一声明
  小节标题与段内第二条已各说一次）、烂尾工程后的「——既是技术部门的事，更是业务部门的事」、透镜里的一线
  场景举例（支行行长／客户经理／风险经理三连，归「核心关注」一线视角条）、知识库边界的两处维护者批注
  （「本卡不写清单（写过一次就再没人更新）」「两处各写一遍必然漂移」——修订理由该进 CHANGELOG 不该进模型上下文）。
  **该括注在第十二轮时 12 张经理卡仍在**，那一轮只动 director，未做全库统一。
  ⑤ 第十三轮（2026-12-28 用户拍板「1、加句号，2、统一，3、不跟踪」）收口上述三处：透镜末条补句号（原以裸
  引号收尾）；「（是方法，不是当期口径）」括注在其余 12 张经理卡一并删除，13 张卡统一为「一贯立场：」；
  取证稿 `徐小锋-人设简历提案.md` 进 `.gitignore`，本地留存不入库。
  防回归：`tests/compose.test.js`「人设段保持精简…」（含透镜 ≤260 字封顶、批注零残留、末条句号收尾）
  ＋「十三张卡五节齐备…」（13 张卡零「（是方法，不是当期口径）」）＋「carries the director card only…」。
- **一次调用只装用得到的部分**：njcb 团队（13 位专家）装配正文从单件 58,171B 拆为下表（
  wikiSink=mnemon + 采集开启 + 读端开启全开，2026-12-28 第十四轮复测：含出口纪律注入、卡片补写两节、
  库内命名实况注入（含真实文件名样例）与 review 模板重复占位清理后的体积；人设件与单专家件按 13 位专家取最小–最大区间，
  上限均为 director 本人卡，
  下限均为 ai-innovation；复算口径：`composeTeamSkill/composeCoordinatorSkill/composePersonaSkill/
  composeCollectorSkill/composeExpertDirectSkill` 直接返回 body 字符串，字节数按 `Buffer.byteLength` 计，
  选项取 `tests/compose.test.js` 的 `COLLECTOR_OPTS`——其中 `collectorStateStore` 用的是测试桩值
  `experts-kb-state-injected`（比出厂默认 `experts-kb-state` 多 9 字符，采集件／团长件／单专家件分别差
  36／18／9B；换默认值整表要重记，别看下表对不上）。
  **复算必须在仓库目录内做**：团长件花名册内嵌卡片绝对路径，换个工作目录体积就随路径长度漂（第十轮
  在临时 worktree 里复算，团长件凭空 +538B）。上一行表值整体偏小：采集件当时少记 126B）；
  只问某位专家时进上下文的不再是全团材料。

  | 档位 | advice 装配正文 | review 装配正文 |
  |---|---|---|
  | 团长件 | 26,220B | 25,754B |
  | 总经理件 | 27,915B | 27,955B |
  | 人设件（13 位） | 13,906B（ai-innovation）–18,428B（director） | 14,091–18,608B |
  | 采集件 | 13,839B | 13,839B |
  | 单专家件（13 位） | 15,521B（ai-innovation）–19,941B（director） | 15,624–20,039B |

  本轮增量（相对第十三轮表值）：总经理件 +1,704B、人设件与单专家件各 +1.5KB、团长件 +1,836B（新增
  「入口直接检索时的库内实况」段，含真实样例与部门名取法；另清掉 TEAM.md 两处反引号转义 −2B）、
  采集件 +446B（手册短式）；review 总经理件净 +368B——先因清掉 `templates/review.md` 职责条目里内联的
  第二个 `{{KNOWLEDGE_POLICY}}` 减掉 ~2.0KB（此前整个知识通道块在该件里重复两遍），再吃掉新事实的增量。

- **库内检索词与「月报」简称**（2026-12-28 内网实况）：各部门当期材料是把当月周报**汇总处理后**落库的
  月度稿，文件名形如 `2026-12_综合管理部`（`YYYY-MM_部门中文名`，年月在前、下划线分隔），
  **文件名与正文都不含「月报」二字**——按「月报」检索恒空命中，而空命中最容易被写成
  「库里没有该期」这种假阴性，让报告拿错口径或整段无谓降级。坑还被放大了一层：库内**分类**确实叫
  「部门月报」，模型顺着分类名去 keyword「月报」照样空命中，所以正文里既禁词也给出真实形状与首选打法
  （`keyword` 传期次前缀 `YYYY-MM` 再从 `title` 挑部门，或传完整的 `2026-12_综合管理部`；部门要用库内
  中文部门名——它**恒为头衔的前缀**（人设件顶部的「（综合管理部经理）」、花名册「中文名」列都是这个形状，
  去掉「经理／总经理／负责人」即得），照抄即可，卡里的英文 id `general-admin` 在库里不存在）。
  该事实由团队数据文件 `teams/njcb-digital-banking/KB-NOTES.md` 单点持有（`team.json` 的
  `knowledge.notes` 指向它，`src/manifest.js` 解析成 `manifest.kbNotes`，装配层只留注入点——
  宪法：检索机制只在装配层写一份，卡片不复述），注入团长件
  （`## 入口直接检索时的库内实况`——入口正常不检索，只有「派遣容量不足的降级路径」直接作答时才用）、
  总经理件、13 张人设件与单专家件；采集手册另给一句短式（真实形状 + 禁「月报／月度／汇总」与英文 id）。
  **为什么是数据文件而不是代码常量**：这类库内实况会随内网改档而变。文件落在 watcher 监视的团队根目录里
  （`src/watch.js` 只挂团队根、团队目录本身与 `<team>/experts`，**非递归**——所以实况文件必须直接放在
  团队目录根下，塞进子目录就脱离监视），改完即热失效重载、**不必重启宿主**；写成 `src/compose.js` 常量
  则每次改措辞都要重启（插件是软链进 profile 的，但 ESM 模块缓存把正文钉在宿主启动那一刻的版本上）。
  未声明 `notes` 的团队整段不注入，装配层不留兜底文本——留了就等于把随部署而变的事实又钉回代码里。
  迁移是零改写的：`KB-NOTES.md` 两段由旧常量逐字倒出，改动前后六档正文 × 两工作流的 sha256 全等。
  本仓库文档与人设卡里的「月报」仍是我们对这份材料的**简称**，不改名——「月度汇总稿」同样不是库内用词。
  防回归：`tests/compose.test.js`「库内命名实况…只写一遍」（advice／review 两模板 × 四档各命中 1 次、
  四档正文都要带 `2026-12_综合管理部` 这个真实样例与「部门名恒为中文头衔的前缀」取法、未接知识库的团队不注入、
  总经理件知识通道整块不重复；另有「装配正文里不得残留模板字符串的反引号转义」锁住 TEAM.md 那类倒灌）。
  数据化本身再加三道锁：「库内实况取自团队数据文件，装配层不留硬编码」（把 `kbNotes.search` 换成哨兵，
  四个检索面必须跟着换、且不得残留旧常量文本；采集件吃 `handbook` 分节而不是 `search`）、
  「库内实况缺席的团队，装配正文不留痕迹也不留空转标点」（短式连同它的分隔「；」一起消失）、
  以及 `tests/manifest.test.js` 侧 17 例反例（拼错的键、非字符串／空白路径、只声明 notes 却没声明
  `mcp.server`、路径逃逸、文件缺失或指向目录走 `KB_NOTES_READ_FAILED` 而非静默跳过、缺／多／重／空分节、
  多行、含竖线、4+ 反引号围栏、单节超 8KB、整档超 16KB）。
- **两档输出契约同源**：团队档回传 JSON 与单专家档四段共用一份字段语义与同一套 P0/P1/P2 分级——
  `src/compose.js` 的 `CONTRACT_SEMANTICS_BY_WORKFLOW` 注入总经理件校验段、人设件回传段、单专家件
  输出段，`SOLO_BRIDGE_BY_WORKFLOW` 把四段逐段钉到契约字段名（结论↔`suggestions[].title`／依据↔`.basis`／
  风险↔`risks[].risk`／建议↔`.change`），跨档转交或落盘按同名字段导出、不另造词汇。
  防回归：`tests/compose.test.js`「两档输出契约单点化」断言每份正文的字段语义恰出现 1 次且三处逐字相同。
- **wiki 归属随边界同步**：`src/wiki.js` 只把 `experts-<团队>` 名与正文头 `# 专家团：<团队>` 认成团队；
  `specialist-…`/`collector-…` 这类内部件名单独装载**不**产生团队归属，避免把条目归档到
  `njcb-digital-banking-ai-innovation` 这种不存在的团队名下。

## 安装

### 方式一：加入 dsh profile（推荐）

在 profile 的 `package.json` 中把本包加入依赖与 bundles：

```json
{
  "dependencies": {
    "dsh-experts": "github:libinyam/dsh-experts"
  },
  "dsh": {
    "profile": {
      "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-experts"]
    }
  }
}
```

本地开发可用 `"dsh-experts": "file:<到本仓库的路径>"`。

### 方式二：手动放置

克隆本仓库到 profile 的 `node_modules/dsh-experts`，并把 `"dsh-experts"` 追加进 bundles 列表（无外部依赖，无需安装步骤）。

## 快速开始

1. **内置团队**：安装后 skill 目录出现 `experts-njcb-digital-banking`（数字银行管理部专家团，1 位总经理 director + 12 位内设部门经理专家，advice 工作流）。触发方式只剩**用户显式**这一类：

   ```text
   /experts-njcb-digital-banking 评审这份材料   # 显式命令（原生）→ 团长协议
   @数字银行管理部专家 评审这份材料             # 文本 @（M1 注入，等同显式调用）→ 团长协议
   @njcb-digital-banking/ai-innovation 看这份方案  # 限定格式：只启用这一位专家（单专家协议）
   @人工智能创新部经理 看这份方案                # 花名册词条：同上，未歧义时直接命中该专家
   ```

   自然语言点名不再自动触发团队——专家团候选是 `modelInvocable:false`（见「三档装载边界」）。

2. **调整阵容（随插件版本交付）**：

   团队数据只有插件包内 `teams/` 这一个发现层。新增/修改团队＝在包内
   `teams/` 下建目录或编辑 `team.json`（描述、专家、升级路由）与 `experts/*.md`
   人设卡，改完先校验再交付：

   ```bash
   node node_modules/dsh-experts/scripts/validate-team.mjs teams/my-team
   ```

   校验通过后 skill 目录自动多出 `experts-my-team`——开发本插件时 M5-1 热更新默认开启，
   改动 `teams/` 后不需要重载插件即可在会话内生效；
   若日志出现 `team watch unavailable`，会退化为 mtime+size 指纹轮询（默认 5s 内生效）。

## M1：`@专家` 文本检测

不改 harness 客户端：用户手打的 `@词条` 是普通文本，插件在 `agent/pre-step`（seam 已验证）扫描本轮用户消息，命中花名册词条即注入等价于 user-explicit invocation 的指令 + 对应正文。

- 词条来源（全部由团队 DATA 生成，无硬编码）：技能名 `experts-<team>`、团队名、专家 id、人设卡标题括注（`# 专家：director（数字银行管理部总经理）` → 该括注）、Config `mentionAliases`/`mentionExtraTerms`。
- 匹配规则：同位置最长词条优先（`buildLexicon` 按长度降序，`src/mention.js:90`）；默认 `exact`；邮箱等 `@` 不触发；多团队同名词条 → 注入歧义提示让模型反问，不猜。
  `exact` 要求词条后面不能紧跟字（字母/数字/汉字/`-_.`），所以 `@director-general` 不命中 `@director`，汉字连写 `@数字银行管理部总经理助手` 也不命中
  `@数字银行管理部总经理`——边界拒绝意味着「看着像但不是同一个词」，引擎不替用户猜团队（猜错会把整段人设静默装进上下文，是 fail quiet；漏触发可见可重试）。
  想让连写直接触发，显式配 `mentionMatchMode: "prefix"`。
- 近似命中要确认，不静默吞掉（2026-12-28）：凡是词条匹配上、**仅**被 `exact` 边界规则拒掉的候选，经 `detectMentions(..., { rejectedOut })`
  交给注入侧的 `renderNearMissInstruction`（`src/mention.js:302`）——注入一行"用户写了 @X，词典里没有完全对应的名字，最接近的是 @Y（候选命令 `/experts-<团队>`），
  请先向用户确认，确认之前不要装载任何专家团或专家正文，也不要自行选择团队"，最多三条。正常命中照旧直接装载。
- 命中分两型（2026-12-26 与「三档装载边界」对齐）：**团命中**直接注入团长协议件正文（团队候选
  `userInvocable:true` + `modelInvocable:false`，斜杠与 mention 两条显式路径等价，注入文本明说
  「不要再调用 `skill` 工具装载」）；**单专家命中**（限定格式 `@<团队>/<id>`，或花名册括注词条唯一
  命中）只注入该专家的人设卡 + 单专家协议件，正文仍以 `experts-<团队>` 的名义包装，使 M3 归档归到
  正确团队而不是某个虚构的「团队-专家」名。单专家件不可用时注入一行如实说明，不伪装成专家已装载。
  M3 留痕在这一档**只加留痕、不加派遣义务**（2026-12-28 拍板）：`wikiTriggerScope=expert-load` 下
  单专家回合也出纪要（署名 `<团队> · 单专家：<中文名>`、总结尾节改用「建议」），但单专家件正文里
  没有花名册、没有派遣段落，「@单专家只用该专家、零编排」的边界不因留痕而变。
  **这一档只能由用户触发**（2026-12-30 真机核实）：单专家件的归属靠装配正文的头段
  `# 专家团：<团队> · 单专家：<中文名>`，而模型自行 `skill` 装载拿到的是**人设件**，它的头是卡内标题
  `# 专家：<id>（<中文名>）`（本机 2026-12-30 装载 `specialist-njcb-digital-banking-director` 的回执原文，
  见 `docs/seams.md` §20k），因此不构成留痕信号。这是**有意不补**的：团队轮入口为组装派遣 prompt
  本来就会装载 `specialist-*`（turn 8/9 真发生），一旦给人设件复用同款文本标记，团队轮会被判成
  单专家留痕，直接污染 `origin` 轴。将来若真要模型侧单专家，走显式第四信号（候选
  `metadata.solo: true`），不是复用标记文本。回归锁：`tests/wiki.test.js`「装载人设件的真实回执
  形状不构成任何留痕信号」。
- 幂等：同一 `(agent, turn)` 只注入一次；检测/加载任何异常只透传回合（失败隔离）。
- 配置：`mentionEnabled`（默认开）/ `mentionMatchMode`（exact|prefix）/ `mentionAliases`（别名→团队名）/ `mentionExtraTerms`（仅单团队时生效的裸词条）。

## M3：专家回合总结 → LLM Wiki

插件监听 `session/event`：当某个回合**装载了团队技能**（`@团队` mention 注入、`/experts-<团队>`
斜杠调用、`skill` 工具加载，三种信号都在 `src/wiki.js` 识别）**或**派遣了专家（`subagent` 调用的
`description` 匹配 `<团队名> lead` / `<团队名> expert:<id>`，harness 将其冻结为 child label），
回合正常结束后用 `ctx.llm.stream` 让模型把「用户问题 + @file/@mention 引用 + 专家最终报告」压缩成固定
四段（结论/依据/风险/待办）的 Markdown 小节，**先过脱敏检查（命中即拒写）再串行追加**到
`<dshHome>/experts/wiki.md`。每次专家回合一条，越用越厚，可 grep 可导航。

- 触发口径 `wikiTriggerScope`（默认 `skill-load`，2026-12-23 改）：`skill-load`=装载过**团卡**（`@团队`
  mention / 斜杠调用 / `skill` 工具）或专家派遣任一命中即算专家回合；`expert-load`（2026-12-28 新增）
  =连 `@单专家` 装载也算，条目署名落到那位专家（`<团队> · 单专家：<中文名>`）并按「结论/依据/风险/
  建议」四段总结——单专家档零编排，本就没有派遣标签可认，这一档补的是留痕，不是派遣；
  `expert-label`=只认带团队标签的派遣（严格档，简单问题不派专家就不写）；
  `any-subagent`=任何子智能体派遣都算。改默认值的原因见「简单问题走不完流程」一节——内网实况是
  简单问题连 lead 都不派，`expert-label` 口径下写端永不触发，记忆空间看起来就是"插件不写东西"。
- **条目双轴标注（2026-12-29 拍板）**：每轮纪要都带 `origin`（`team`=专家团 / `single-expert`=单专家
  直出）与 `trigger`（`user`=用户装载触发 / `model`=入口自派触发）。mnemon 侧写成条目标签：
  `dsh-experts:wiki`、`origin:*`、`trigger:*`，拿得到 kebab 团 id 时再加 `team:<id>`（标签形状由
  `src/memory.js` 的 `normalizeTags` 把关——含逗号、中文、前导分隔符一律 fail loud `INVALID_CONFIG`，
  因为 CLI 的 `--tags` 按逗号切，坏形状会静默变成两条错标签）。团 id 优先取装载信号；自派轮没有装载信号，
  则从派遣标签 `<团 id> 团队` 反推（`src/wiki.js` 的 `TEAM_LABEL_SLUG`——正文头段本来就印它，标签不得比正文更少）；
  `any-subagent` 档的说明文本是任意字符串，不合形状就**不留** `team:` 标签（假 slug 比缺标签更坏，会污染按团筛库）。
  正文里同样落一行
  `- 归档：…（触发：…）`：标签在 `search` 摘要里看不见，文件 sink 更是没有标签可用。
  `trigger:model` 那一轮额外明写「本轮为**入口自派专家轮**……不当业务资产复用」，材料节改成「自派轮
  只有对话内容」——自派轮没有用户提问也没有 @ 材料，只有过程价值，不该长得像业务纪要。这条落地后
  `expert-load` 档**不必暂缓**（此前总经理建议先关掉单专家留痕，理由是库里两种纪要肉眼难分）。
- 跳过也留痕：专家回合但本轮未完成（中止/超时）落 `skipped-turn-not-completed`；本轮看见了团队技能
  却没有触发派遣（严格档 `expert-label` 下的典型形态）落 `skipped-no-trigger`，都进会话事件
  `plugin:dsh-experts/wiki` 并计入面板运维行（见 M7-1）——
  此前这两条路径静默 return，运维分不清「没写」与「没尝试」。
- 标签匹配另有中文兜底：模型把 description 写成「南京银行… lead」而非 ASCII 团队名时，
  按人设卡的中文名认 `lead` / `expert:<中文名>`，不漏记（`src/wiki.js` 的宽松档）。
- 失败隔离：总结请求任何异常只记 warn 和会话事件（`plugin:dsh-experts/wiki`），绝不影响主回合。
- 幂等：同一 `(session, turn)` 只落一条；重复 `turn/end` 不会双写。
- 合规红线：材料只记引用（文件名+大小），正文中的证件/账号等默认脱敏规则兜底；LLM 被明确禁止写出任何敏感原文，规则命中则整条拒写。
- 端到端已验证：真实 headless 会话（@mention 注入 → lead 派遣 → wiki 落盘，含结构化报告全文）。
- 增长治理：活动文件保持近期条目，旧章节用 `node scripts/wiki-archive.mjs --wiki <path> --days 90` 逐字节搬入
  `wiki-archive.md` 并在原位留 LLM 蒸馏索引（LLM 不可用时退化为统计行）；只解析 `## ` 级标题，手工注记不丢失。
- 读写分离开关：`wikiEnabled` 控制总结落盘（写端），`wikiReadEnabled` 控制专家是否消费 wiki（读端）。
  读端两层实现：模板层的确定性指令（技能 body 注入"忽略 wiki 内容"条款，对用户 @file 带进来的材料生效）
  + M4 `tools/pre-execute` 硬拦截（`wikiReadEnabled=false` 时专家子会话对 wiki 文件的
  read/grep/glob/bash/read_image 直接拒绝；`wikiSink=mnemon` 时改拦记忆召回工具，见下条 P2）。
- 写入端目的地（P1）：`wikiSink: 'mnemon'` 时脱敏后的章节不再写 wiki 文件，而是经外部
  `mnemon` CLI 写入 dsh-mnemon 记忆空间（`remember`，超字节上限自动分片；回执含
  action/id，落 `plugin:dsh-experts/wiki` 会话事件）；CLI 缺失/超时/回执异常只 warn +
  会话事件，**绝不静默回退文件写入**。实测边界见下节。
- 读端来源（P2）：`wikiSink=mnemon` 时技能 body 的 WIKI_READ_POLICY 注入记忆召回纪律——
  **装载团队的入口会话**在研判前调 `mnemon_recall`（`limit 3–6`，合法 store id 时 `memoryBodyIds`
  传 `["<store>"]`，否则省略）检索纪要空间，命中条目按历史参考处理（`createdAt`
  较新优先、冲突双列并注明日期）；入口蒸馏后随派单下发原文，总经理件与专家子会话**不自行**调用记忆
  工具（记忆固定源按轮钉住，委派子会话跨轮不追认，seams §20c/§20d——写在子会话侧等于写一条必败规则）；
  召回类工具不可用时 blockers 记「记忆召回通道不可用」需人工复核。旧
  `wiki.md` 文件在两种 sink 下都按历史参考对待。`wikiReadEnabled=false` 的硬闸门随之
  迁移：M4 改拦 `mnemon_recall`/`mnemon_related`/`mnemon_memory_bodies`/`mnemon_view_route`/
  `mnemon_view_action` 五个召回类工具（写侧 `mnemon_remember` 照常放行）；file sink
  维持原文件读门。

### mnemon 记忆空间接入的实测边界（2026-12-21 本机 mnemon v0.2.15 实测）

- **首次写入自动建库**：`mnemon remember --store <新 id>` 会在数据目录下现建
  `<base>/data/<store>/mnemon.db` 并入库；宿主 dsh-mnemon 随后自行扫描该目录，把新空间
  登记进 `~/.mnemon/data/.dsh-memory-bodies.json`（实测写入后约 8s 出现，无需重启面板）。
  引擎本身不建库、不注册，只调 CLI。
- **目录必须对齐**：dsh-mnemon 只扫它自己配置的 `dataDir`。不设置 `wikiMemoryDataDir`
  时走 CLI 默认 `~/.mnemon`（与 GUI 默认一致）；把引擎指向别处，写出来的空间就永远不会
  出现在记忆系统面板里。
- **不自动激活，且固定源按轮钉住**：扫描登记的新空间默认 `active:false`（`mnemon_memory_body_create`
  建的空间会登记成 `active:true`，但 id 是 UUID）；而会话的 Memory View **每轮**重新组一次，本轮激活或
  新建的空间进不了本轮 View（`mnemon_recall` 带 `memoryBodyIds` 被拒
  `Recall requested a Memory Space outside pinned Source view:<64位hash>`），子会话沿用父会话当轮的 pin
  （实测父子看到同一个 hash）。**但同一会话的下一轮就追认**（实测：轮 N create+remember 成功而 recall
  被拒；轮 N+1 同会话 recall 命中、forget 成功）——所以正确处置是「再发一条消息/隔轮重派」，
  **不需要新开会话，也不需要重启宿主**。这道门只管读删不管写：`mnemon_remember` 当场 `added`、
  `mnemon_recall`/`mnemon_forget` 本轮恒被拒（`mnemon_forget` 那句
  `…was switched on after this turn began…` 是排除法兜底文案，不是诊断）——即「写得进、读不到、删不掉」，
  所以 collector 手册要求**先探活再写**，读不通整轮不写；首用那一轮只建空间、不派遣采集。
- **单条上限 = UTF-8 字节 8000，不是字符**（实测 7983B 通过 / 8103B 被拒；8100 个汉字被
  报成 `content too long (24300 chars, max 8000)`）→ 中文真实容量 ≈2600 字。超限内容引擎
  先分片再逐片写入：整行贪心装箱、超长行按码点硬切（不切断代理对）、续片加 `[续 i/n]`
  前缀、分片拼接无损；分片超过 8 片直接 fail loud `MNEMON_CONTENT_OVERFLOW`（提示调低
  `wikiMaxTokens`）。默认 `wikiMaxTokens: 2000` 下四条提示词把正文钉在 300 字内，单条纪要约 1.5K 字，走不到分片分支。
- **重复写入的回执**：逐字重复返回 `action:"skipped"`，其 `id` 是幽灵 id（库内 `show`/
  `search` 均查不到），可解析的是 `replaced_id`——会话记录的 `memoryId` 统一走
  `receiptInsightId()`，只存真实存在的条目；分片写入另记 `memoryChunks`。软删条目不参与
  去重（`forget` 后同文重采仍 `added`）。
- **无向量也可用**：本机 `default` 空间 22 条 insight 的 embedding 全为 0（未配 embedder），
  写入回执 `embedded:false` 属常态；检索退化为词法命中（`mnemon search --brief` 实测可用），
  内网部署按无向量规划，别指望语义召回。

### 记忆空间首用自动创建、固定源与「存储异常」排查（2026-12-22 内网 + 本机取证）

**三个空间（`experts-kb` 缓存 / `experts-wiki` 会话纪要 / `experts-kb-state` 采集状态）由模型首用自建，不需要用户手建、不需要跑脚本。**

- **空间归记忆工具建，不归文件工具**：会话的文件工具跑在宿主文件沙箱里（默认
  `workspace-write`），写 `~/.mnemon`、`~/.dsh` 恒为 `Operation not permitted`（实测
  `mnemon store create zz-sbx-probe` → `create data dir: mkdir ~/.mnemon/data/zz-sbx-probe:
  operation not permitted`）；能申请 `danger-full-access` 的工具（内网的 `cua_run_code`）只放大
  **它自己**那次执行，授权不会转交给 dsh-mnemon 的记忆工具，也不会转交给它为写操作委派的子代理
  （`dsh-mnemon/lib/index.js:13652` `coordinator.write()` 恒 `delegate()` 起子会话，`:20893`
  `isSubagent` 分流）。反向上记忆工具**能**建空间——它经宿主插件进程跑 `mnemon` CLI，不过会话沙箱
  （本机实测 `mnemon_memory_body_create` → `action:"created"`、随后 `mnemon_remember` → `added`）。
  2026-12-22 早先「建库属部署期」的结论**已否**：错在把文件沙箱的限制套到了记忆工具上。
- **首用自检流程**（`src/compose.js` 采集槽位首段，主会话执行，早于任何派遣）：
  按 name 幂等——① `mnemon_memory_bodies` 查目录（不受固定源限制，唯一身份权威）→ 命中即复用其
  真实 id，`active:false` 就补 `mnemon_memory_body_update(active:true)`；② 目录里没有该 name 才
  `mnemon_memory_body_create`（provider 由回执 `persistenceStrategy` 钉定，不要自选），建完立即补启用
  （新建空间默认停用，直接写会被拒：`… is switched off, and a write would switch it back on`）；
  ③ **创建回执不等于可用**：紧接写一条 `空间就绪：<name>：<ISO时间>` 哨兵条目（tag `space-probe`），
  写得进才算可用，写不进上报 `KB_SPACE_PROVISION_FAILED` + 原文并本轮终止采集。注意**哨兵日期只证明
  建库那一刻**（本机 `experts-kb-state` 里的哨兵写着 `2026-12-25T10:20:40+08:00`），**不证明本轮
  可用**：启用态本身会变——CLI/脚本建的 slug 库首次被宿主扫到时登记为 `active:false`（2026-12-21
  实测），而 2026-12-29 现查 `~/.mnemon/data/.dsh-memory-bodies.json` 时五个空间全是 `active:true`。
  所以每轮派遣前的判据永远是**现查** `mnemon_memory_bodies` 的 `active` 与真实 id，
  不是库文件时间戳，也不是上一轮的结论。
- **固定源（Memory View）按轮钉住，不是按会话**：每轮根会话重新组 View（委派子会话沿用当轮 pin，
  `dsh-mnemon/lib/index.js:7781`），所以**本轮新建/刚启用的空间，本轮读不到、也 forget 不掉，但同
  一会话的下一轮就恢复**（本机实测：轮 N `created`+`added` 而 `recall` 被拒 `outside pinned Source
  view`；轮 N+1 同会话 `recall` 命中、`forget` 成功）。因此**首用那一轮不再整轮不采**（2026-12-28 拍板，
  旧话术「本轮新建即本轮不采」退役）：该轮照常派遣 collector 走**只写不读形**——写缓存条目与一条初始
  状态、一律不 forget（读不到就没有删除资格）、**仅限这一轮**——非首用轮的旧状态修剪仍是硬义务，
  不得援引本句跳过；上报行开头注明「首用轮只写不读」（见
  [docs/seams.md](docs/seams.md) §20e 与手册第（1）（10）步）。要等下一轮的只是「读侧检索可用」，
  不是「采集开始」。**不需要新开会话，也不需要重启宿主**。
  门只拦读删：`mnemon_remember` 不受这道门控，「写得进、读不到、删不掉」的残废态只能靠先探活避免。
- **全局性要显式配置**：`dsh-mnemon/lib/index.js` 实码 `memorySpacesScope = config.memorySpacesScope
  ?? "storage"`，且 `=== "global" ? globalDirectory : directory`——**空间库默认跟随「存储范围」**，
  存储范围切到工作区时换目录即看不见旧数据。要做到「与工作目录无关」，在 dsh-mnemon 面板把
  `memorySpacesScope` 设成 `global`（存储范围保持 global 更稳）。这是宿主插件配置，本插件只负责在
  自检时按 name 复用、绝不另建一套。
- **内网实况：目录建了、库没建出来（面板显示「存储异常」）**。「存储异常」= 空间卡片健康徽标
  （`dsh-mnemon-source-memory-spaces` 词典 `overview.storageUnhealthy`，判据是探针
  `mnemon status` 失败），而空间发现逻辑会**跳过没有 `mnemon.db` 的目录**
  （`if (!existsSync(join(storeDir, "mnemon.db"))) { pendingStoreDirs.push(storeDir); continue; }`）。
  本机对照实测 `mnemon store create` 成功时 `mnemon.db` 是同批产出的（94KB，含建表）——所以「有
  目录无库」不是正常中间态，是 `store create` 走到「`mkdir` 成、sqlite 打开失败」。容器化部署四个
  常见成因，按概率排（终端一次跑完即可定位）：

  ```
  # 首选：一条命令摊平所有判据（零依赖；除 --probe 外全只读）
  node scripts/diagnose-mnemon-store.mjs --data-dir <dsh-mnemon 的 dataDir> --probe
  ```

  体检脚本查 CLI 能否定位、dsh-mnemon 与本插件的 `dataDir` 是否同源、目录与挂载可否写、
  每个空间有无 `mnemon.db`、以及宿主探针（`mnemon status --readonly`）等价结果，结尾按
  「先让宿主找到 CLI → 换本地卷 → 止血 → 别在会话里建库」给处置顺序。**必须在宿主终端跑**：
  会话内的 shell 受文件沙箱约束（默认 `workspace-write`），对 `~/.mnemon` 的写探测会报
  `EPERM`，那是沙箱在拦而不是盘只读——脚本自己会检测 `DSH_SESSION_ID` 并在开头打这条警告。
  拿不到插件源码时的手跑等价四步：

  ```
  D=<dsh-mnemon 的 dataDir>   # mnemon_status 回执里的 dataDir，或面板 Advanced 区
  mnemon store create zz-probe --data-dir "$D"; echo "exit=$?"
  ls -ld "$D/data/zz-probe" "$D/data/zz-probe/mnemon.db"; id
  df -T "$D"; mount | grep -F "$(df -P "$D" | tail -1 | awk '{print $1}')"
  ```

  | 现象 | 根因 | 处置 |
  |---|---|---|
  | `mount` 出 `nfs` / `cifs` / `fuse.*` | sqlite 的 POSIX 锁与 WAL 在网络盘上不可用（典型报 `unable to open database file (14)`） | `dataDir` 指到本地块存储卷（ext4/xfs 的 PVC / `emptyDir`），别把 `~/.mnemon` 挂 NAS |
  | 目录属主 root、进程 uid 不同，或目录 `drwxr-xr-x` | 卷按固定 uid 挂载，写不进自己刚建的子目录 | 挂载侧配 `fsGroup`/`securityContext` 或 `chown` |
  | `df` 满 / 配额报错 | `mkdir` 廉价成功、写页失败 | 清理或扩卷 |
  | `mnemon --version` 不是 v0.2.15 或不认 `--data-dir` | 镜像里的 CLI 与宿主预期版本不符，参数被吞 | 对齐版本并把 `cliPath` 指准 |

- **`mnemon` 装了但宿主找不到（症状：写不进库 + shell 里 `mnemon: command not found`）**。
  自本日版起本插件**运行期自己定位 CLI**（`src/memory.js` 的 `mnemonBinCandidates`/`resolveMnemonBin`，
  照抄宿主 `findMnemonCommand` 的序，见 CLAUDE.md 台账），不再要求宿主进程 PATH 里有 `mnemon`：
  `wikiMemoryBin` 含分隔符 → 只用它；否则 `$MNEMON_CLI_PATH` → PATH 逐目录 → `~/.local/bin/mnemon`
  → `/opt/homebrew/bin` → `/usr/local/bin` → `/usr/bin`。全落空才 fail loud
  `MNEMON_CLI_NOT_FOUND`（消息里列出所有试过的路径，且**定位失败不缓存**——下一轮摘要写入会重扫，
  所以往 `/usr/local/bin` 或 `~/.local/bin` 补个软链就能免重启恢复）。三条注意：
  ① 改环境变量（`PATH`、`MNEMON_CLI_PATH`）**要重启宿主**才生效——宿主进程的 env 在启动时钉死；
  `cliPath` / `wikiMemoryBin` 同样不是 volatile 字段，只能在 `cordis.patch.yml` 里改完重启
  （面板写非 volatile 字段会被宿主拒），两处配置需与 dsh-mnemon 保持一致。
  ② npm 装的 `mnemon` 其 PATH 入口是指向 `bin/mnemon.js` 的软链、shebang 为 `#!/usr/bin/env node`
  ——直接 spawn 等于再依赖 PATH 上有 `node`（容器里常没有，表现为 exit 127
  `env: node: No such file or directory`）。插件按宿主同款判据认出这种入口（realpath 落在
  `<包根>/bin/mnemon.js` 且 `package.json` name 为 `@mnemon-dev/mnemon`），改走
  `process.execPath + [入口] + ELECTRON_RUN_AS_NODE=1`，因此**宿主自带的 node 就够，不必在镜像里另装 node**。
  内网最稳的做法是给 Go 原生二进制（`go install github.com/mnemon-dev/mnemon/cmd/mnemon@latest`）
  并把绝对路径填进 `cliPath`/`wikiMemoryBin`。
- **两条通道并存即数据分裂**：记忆工具/面板建的空间 id 是 UUID（库目录同名，实测
  `zz-agent-probe` → id `7bb59090-…` 形态），CLI/脚本建的库目录名是 slug（宿主扫描以 slug 登记、
  且 `active:false`）。所以 [scripts/provision-mnemon-space.mjs](scripts/provision-mnemon-space.mjs)
  自本日起**降级为离线兜底与体检工具**（`--check` 退出码 3 供巡检、迁移核对、CI 里验库可读），
  **不再是部署必选步骤**；同一个 name 下两边都建 = 两套互不可见的库。已用旧名（`kb-digest` /
  `chat-digest` / `kb-state`）建过库的机器：新默认名换成了带插件前缀的 `experts-*`（避免与内网已有
  同名空间被自检误认领），旧库不会自动迁移，按新名重采一轮即可（旧空间可在面板里查看或删除）。
  预建脚本现在与运行期同用一套 CLI 发现序（`--bin` 给个裸名也能跑，不必先 `export PATH`），
  并在开头打印它实际命中的可执行文件路径；建库前后配对的体检是
  [scripts/diagnose-mnemon-store.mjs](scripts/diagnose-mnemon-store.mjs)。
  M3 改动想**不重启就验逻辑**：[scripts/replay-wiki-turn.mjs](scripts/replay-wiki-turn.mjs) 把某会话里真实
  那一轮的事件帧喂给当前 `src/wiki.js` 状态机（模型流与 `mnemon` 进程全用假件顶掉），打印条目正文、
  `mnemon remember` 的完整参数（含 `--tags`）与 `plugin:dsh-experts/wiki` 记录字段；`--mode empty` 专门复现
  空正文那一支（必须 `WIKI_EMPTY_SUMMARY` 且**零 spawn**），`--list` 列可复跑的轮次。它只回答「新逻辑遇到
  这轮真实材料会产出什么」，**不**证明真机 `mnemon` CLI 可执行、真实模型是否吐正文、宿主记录通道落盘——
  那三项仍须重启后走一轮（P4 排查表）。
- **手册契约（`src/compose.js` collectorPolicy）**：写侧（缓存条目**与采集状态**）只用
  `mnemon_remember` / `mnemon_forget` / `mnemon_recall` 工具；采集**子会话**一律不调
  `mnemon_memory_body_create` / `mnemon_memory_body_update`（建了本轮自己也读不到，纯属留双库），
  **禁止** bash 跑 `mnemon` CLI 或直写 `~/.mnemon`；空间缺失/未启用/只读 → 一行上报
  `KB_SPACE_MISSING` 后收工，不自建不重试。召回一律带 `mode:"keyword"` 兜底——嵌入模型不可用时
  条目无向量（`remember` 回执会带 `unembedded`），semantic 档漏检。
- **采集状态是一条全局记忆，不是文件**（2026-12-22 二次拍板，见 `docs/seams.md` §20）：旧默认
  `<dshHome>/experts/collector/kb-state.json` 在采集子会话的 workspace-write 沙箱内恒
  `Operation not permitted`（缓存写了、状态没记 = 每轮重新全量）；改成工作区相对路径虽可写，
  却把水位线绑死在单个项目目录上。现落在 `collectorStateStore`（默认 `experts-kb-state`）空间的
  **一条记忆**里，与会话工作目录无关；状态条目带 tag `state:kb-collector`，与业务缓存分空间
  存放，读侧纪律明确它**不是知识源**（不得被当部门业绩召回引用）。条目身份靠正文首行
  `源：<源文件名>` 反查，状态里不再存「文件→id」映射（既压住 8000 字节单条上限，也让状态
  与库内不一致时可自愈）。状态通道不可用 → 缓存照常入库，收工上报 `KB_STATE_UNWRITABLE`。
  **旧状态条目的修剪是无条件硬义务**（2026-12-29 拍板）：新状态 remember 拿到 id 后立刻 forget 上一条 id，
  哪怕本轮只刷了 `lastProbe`——库里两条并存就是缺陷（下一轮限流可能读到过期那条）。入口派遣话术里的
  「不要 forget 任何条目」只指业务缓存条目，不豁免这一步（实测 collector 会照派遣话术放弃修剪，
  见 [docs/seams.md](docs/seams.md) §20f）；上报小结必须带「旧状态修剪结果」项，缺项按手册未执行如实上报。
- **首轮回填优先，未清完不写水位线字段**（2026-12-29 拍板，见 [docs/seams.md](docs/seams.md) §20g）：真机首轮
  直接采各部门**最新一期**（2026-11）并落了 `watermarkPeriod`，结果库里 12 条缓存全是 `period-2026-11`，
  collector 自己在状态 `note` 里写「2024-01..2026-10 共 408 篇将被永久跳过」。手册第（4）步「回填没做完就不得写
  水位线」在 HEAD 早有，**不缺规则，是被「先覆盖最新一期」的直觉绕过去了**。现加硬：未清完 `pendingPeriods`
  的部门**整个 `watermarkPeriod` 字段省略**（读取时缺字段＝水位线未定，按最早待回填期次续）；**禁止跳采最新期**；
  `pendingPeriods` 每部门一条可展开区间 `<部门id>/<起期>..<止期>`（只写「共 408 期次」这种计数等于没有
  pending）；读到「水位线已推进却 `pendingPeriods` 非空」的旧状态＝违规脏状态，本轮视该部门水位线为空续采、
  修剪时写回正确形状并上报「水位线重置：<部门id>」；第（9）步 **8 篇是硬上限**（实测被超到 12 篇即未按手册
  执行），420 期量级需要数十轮，**多轮是设计预期不是失败**。库里并存的两条脏状态条目**不手工删**，由下一轮
  collector 按新手册自愈。

### 简单问题走不完流程：阶段 0 与采集派遣上移（2026-12-23 内网报障定位）

现象：内网部署后，问题一简单模型就直接答完，整条团队流程不走，记忆空间（`experts-wiki` 纪要、
`experts-kb` 缓存）因此完全没有写入。定位下来是四条叠在一起，前三条都已修：

1. **写端触发与"派遣"硬耦合**（主因）。`wikiTriggerScope` 旧默认 `expert-label`：本轮没有
   `<团队> lead` / `<团队> expert:x` 标签的 `subagent` 调用 ⇒ 判定为非专家回合 ⇒ 直接 return。
   现在默认 `skill-load`——**装载过团队技能就算专家回合**（三种信号：`@团队` mention 注入、
   `/experts-<团队>` 斜杠调用产生的 `skill-invocation` 来源、会话里出现过 `skill` 工具调用），
   并把 `skipped-no-trigger` 落进会话事件，不再静默。严格档 `expert-label` 保留可用。
2. **跳过无痕**。两个静默 return 现在各落一条 outcome 记录（专家回合但本轮未完成＝
   `skipped-turn-not-completed`；本轮看见技能却没触发派遣＝`skipped-no-trigger`），
   面板运维行随之显示「最近一次跳过：本轮未触发专家流程（累计 N 次）」。
3. **采集派遣挂在 lead 身上，而 lead 没有派遣容量**。M10 手册原文要求"lead 每个新任务首回合
   派遣 collector"，但 entry→lead 已经用掉默认 `subagent.maxDepth: 1` 的全部容量，lead→collector
   是 depth 2，宿主直接抛 `SubagentDepthError`。也就是说：**即使模型老实走完整流程，collector
   也必然失败**，用户侧表现同样是"记忆空间没东西"。现在自检与采集派遣**上移到装载技能的入口会话**
   （entry→collector＝depth 1，宿主默认配置即可用），lead 侧只保留归属声明（`采集归属（lead 侧）`：
   不得重复派遣、不得自己调 mnemon 工具），两条采集线并行、互不等待。
4. **标签漂移**（次要，已兜底）。展示层用中文名后模型可能不写 ASCII 团队名标签，`src/wiki.js`
   增加按人设卡中文名匹配的宽松档。

模板侧配套（`templates/advice.md` / `templates/review.md` 新增 `## 阶段 0：入口必做（与任务复杂度无关）`，
由 `{{ENTRY_POLICY}}` 槽位注入；`{{COLLECTOR_POLICY}}` 已删除，采集义务内联进团长件第 0 步）：

- **复杂度不是豁免理由**：简单问题的正解是「lead 单角色简答」，不是「入口自己答完」；
- **没走流程必须显式说明**：本轮未委派 lead 时回复末尾加一行 `流程：本轮未走团队派遣（原因：…）`，
  禁止把入口自行简答包装成专家评审结论（守住"团队是数据、引擎不伪装专家已执行"这条红线）；
- **容量不足的降级路径**：`maxDepth=0` 或 lead 派遣报 `DEPTH_EXCEEDED` 时由当前会话直答，
  末尾标注 `降级：本部署 subagent 派遣容量不足…`，不得中断回答、不得反问用户；
- **辅助通道故障只提示不阻断**：记忆空间读写、知识库脚本、归档写入失败 ⇒ 回复**末尾一行**提示
  （`记忆通道提示：…`），禁止因此中断、反复重试、复述堆栈或通篇道歉；用户问处置才指向本节与 P4 排查表。

已知上限（诚实交代）：阶段 0 是 **prompt 层**约束，模型仍可能无视它——引擎能兜的是"装载过技能就一定
尝试写"（第 1 条），兜不住"模型连技能都不装载"（那种回合本来就不该写团队纪要）。要让 lead 也能自主
加派 specialist，宿主仍需 `subagent.maxDepth ≥ 2`（见 CLAUDE.md 台账 maxDepth 行、docs/seams.md §10 S6）。

> 2026-12-26 三档边界重构后本节措辞映射：`阶段 0` → 团长件`第 0 步`；`lead` → `总经理件
> coordinator-<团队>-<id>`（研判并回清单，仍不派遣）；`{{COLLECTOR_POLICY}}` 槽位已删除，采集义务
> 内联进团长件第 0 步，采集手册正文改由 `collector-<团队>` 技能按需装载。

### Wiki 增长治理与冲突约定

wiki 是单文件纯追加（一节 = 一个专家回合），长期会超出模型上下文。v1 用两条约定兜底：

- **消费端冲突约定（写进 advice 模板，对模型生效）**：专家阅读 `@wiki.md` 历史时，
  同一话题**以日期较新的条目为准**；发现结论互相冲突时，报告必须列出两版结论和各自
  日期、说明采纳了哪条，并建议先跑 `wiki-archive.mjs` 收缩。
- **归档收缩（离线脚本，人跑）**：`node scripts/wiki-archive.mjs --days 90` 把早于
  阈值的节**移动**（非复制）到 `wiki-archive.md`，活动文件原位置留一条轻量索引
  （节数/日期范围/逐条日期+话题+一句结论）。`@wiki.md` 从此不会拖垮上下文；
  归档后仍可按日期 grep 原文。默认用 `dsh-core/llm` 把旧节压缩成索引行，
  `--no-llm` 退化为统计行；移动前自动备份 `wiki.md.bak-*`；重写逐字节保真
  （手工编辑不丢格式）；重复执行幂等；`--dry-run` 只预览。

### M5-3 `@专家` 冲突仲裁（`src/mention.js`）

多团队并存时，同一个词（如两位都叫 `director` 的负责人）可能命中多个团队。三种处置：

1. **限定语法 `@团队名/专家id`（推荐，永不歧义）**：写成 `@alpha/director 请看`。
   仅当 @ 位于文本开头或空白后才识别，因此邮箱、普通 @handle、
   `finance@alpha/report.md` 都不会被误认领。团队不存在时注入「可用团队清单」并
   禁止模型自行选择；专家 id 不在该团队花名册内时额外提示「不要臆造成员」。
2. **`mentionArbitration: ask`（默认）**：注入反问，列出 `/experts-<team>` 命令与
   可直接复制的限定写法（如 `@alpha/director` 或 `@bravo/director`），本轮不加载任何技能正文。
3. **`mentionArbitration: nearest`**：确定性收敛（按 rank 最小，同 rank 再按技能名
   排序——当前只有随包层，同 rank 即按技能名定序），结果与扫描顺序无关。

另修一处真实缺陷：某团队的名字恰好等于自己某位专家的 id 时（团队 `director` 含专家
`director`），同名词条会自我碰撞、被误判为跨团队歧义——现在词典保证「同一技能名在
每个词条最多贡献一条」。

`loadTeam` 返回值新增 `rank` 字段（增量字段，旧字段未改名未删除）。


## M4：外发门控（`src/egress.js`）

银行场景红线：专家看到的客户材料不得外发。插件在 `tools/pre-execute` 挂闸门，
只对**专家子会话树**生效，主会话（用户本人）不受任何影响。

- 会话归属：监听 `session/event` 的 `subagent/catalog` 事件。标签命中团队 lead/expert 协议
  （`<团队名> lead` / `<团队名> expert:<id>`）的 child 成为门控树根；该树内后续所有后代 child 传递继承。
  `wikiTriggerScope=any-subagent` 时全部 subagent 一律入树（更保守）。
- 拦截范围：树内会话调用 `egressBlockedTools` 名单中的工具（默认 `web_search`、`web_fetch`）直接 deny，
  deny 文案模型可读，要求改用本地材料作答并把外部信息标为 `unverified`。
- wiki 读端联动：`wikiReadEnabled=false` 时同一闸门硬拦截树内的 wiki 读路径——file sink
  拦文件类工具（read/grep/glob/bash/read_image），`wikiSink=mnemon` 拦五个 `mnemon_*`
  召回类工具（写侧 `mnemon_remember` 不拦）。
- MCP 放行名单（M6）：`egressMcpAllowServers` 设置后，树内仅放行名单内 MCP 服务器（`mcp__<server>__<tool>` 名字空间，见 M6 节），其余一律 deny；不设置则 MCP 工具照常通过（v0.1 兼容）。
- 可观测：每次 deny 落一条 `plugin:dsh-experts/egress` 会话事件（outcome/tool/detail），审计可查。
- 自身异常 fail-open：闸门 bug 不允许卡死工具管线，只 warn。
- 端到端已验证：真实 headless 会话（`tests/fixtures/e2e/m4-egress-e2e.json`）——lead child 的
  web_search/web_fetch 均被 deny 且错误文本回传到模型，deny 事件落盘，主会话不受影响。

**v1 边界（须向合规说明）**：门控按工具名匹配，不覆盖 shell 内网络命令（`bash curl` 等）。
需要粗粒度封锁时把 `bash` 加进 `egressBlockedTools`；advice 模板要求专家在报告中主动上报绕行风险。
门控树由插件加载后的 catalog 事件构建，加载前已存在的 child 不在树内（重开会话即恢复）。
M6 起可叠加 `egressMcpAllowServers` 收紧 MCP 面（只放行知识库服务器，见下节）。

## M5：引擎增强

### M5-1 团队热更新（`src/watch.js`）

v0.1 之前改团队必须重载插件。现在插件监听内置 `teams/` 根目录（发现层自
2026-12-17 起仅此一层），变更后自动失效两层缓存：

- harness 技能目录：调用 `registerProvider` 交付的 `SkillProviderControl.invalidate()`；
- M1 @ 词典：`createMentionInjector().invalidate()` 丢弃团队定义缓存。

实现要点：

- 分层非递归 `fs.watch`（根目录 / 团队目录 / `<团队>/experts`），事件按 300ms debounce 合并成一次刷新；
- 零依赖：只用 `node:fs`，不引入 chokidar；
- 可移植降级：`fs.watch` 不可用或报错（沙箱拒 fd 的 EMFILE、Linux 老 Node 无 recursive 支持等）时
  自动退化为 mtime+size 指纹轮询（默认 5s），热更新只变慢不消失；
- 生命周期：watcher 随 provider 注册的 abort signal 关闭，定时器 `unref()`，不会拖住进程退出。

开关：`teamWatchEnabled=false` 彻底关闭（回到 TTL/重载语义）。

### M5-2 modelHint 偏差审计（`src/modelhint.js`）

花名册可给专家声明 `modelHint`（期望 lead 派遣时使用的模型）。**插件无法硬强制**：
`subagent` 工具的 provider/model 字段仅在 host 开启 `modelSelection`（默认关闭）时存在，
且拦截层契约明文禁止改写工具入参（docs/seams.md S6）。插件侧做到的上限是事后审计：

- 监听子会话自身的 `subagent/descriptor` 事件（continuable 形态携带
  `agentProvider`/`agentModel`，已对 harness 快照实码核实）；
- 标签为 `<团队> expert:<id>` 且花名册声明了 modelHint 时比对，不一致输出一条警告；
- 每个子会话最多告警一次；one-shot（无模型字段）与未声明 hint 的专家跳过；
- **收不到事件即静默**：子会话事件对插件的可见性未在全部 host 构建实证，审计器不依此做任何判定；
- 告警只含团队名/专家 id/模型名，不含任何会话内容；内部异常一律 fail-open。

开关：`modelHintAuditEnabled=false`（或 `DSH_EXPERTS_MODEL_HINT_AUDIT=0`）关闭。

## M6：专家知识通道（MCP）

团队可在 `team.json` 里声明一条 MCP 知识库通道（`knowledge.mcp.server`），把行内知识源接进专家工作流，同时保住外发红线：

- **模板层（`src/compose.js`）**：声明的团队，advice/review 模板第 2 步（派单材料）注入一条单行知识纪律——工具名 `mcp__<server>__<tool>`、先检索后作答、材料与知识库结论冲突时以材料为准并显式记录分歧、人设卡职责高于知识库摘要、通道不可用时写入 blockers 而不是编造。未声明的团队写明「本团队未声明知识库通道」。
- **门控层（`src/egress.js`）**：配置 `egressMcpAllowServers` 放行名单后，专家子会话树内只允许名单内 MCP 服务器，其余 `mcp__*` 调用直接 deny——「知识库可查、其余外发全封」一条配置即达。不配置不拦（v0.1 兼容）。
- **接点**：工具命名与服务器名字符集直接取自 harness 实码（dsh-mcp-client `publicToolName`，见 docs/seams.md §11），插件不自造命名；`src/mcp.js` 只做 server 段提取。
- **引擎不猜**：插件不枚举宿主 MCP 配置（无公开接口），服务器名写错/未装载时由专家按模板把「知识库通道不可用」写进 blockers，由人处理。

## M7-1：只读专家面板（`src/web.js` + `client.js`）

在宿主 Web 界面侧栏提供一个「专家阵容」只读面板，浏览器侧零构建、无自带依赖：

- **数据桥**：插件在可选 `webServer` 服务上注册 `GET /api/dsh-experts/teams`，每次请求重跑团队发现（与 M5-1 热更新联动，改阵容刷新即见）；headless/CLI profile 无该服务时自动缺席，不影响其余功能。路由不接受任何查询参数（带参请求返回 400，防止调用方旧参数被静默吞掉）。
- **面板**（M7-1b 重设计）：团队卡片网格 → 团队详情页两级结构（卡片主体不可点，底栏「查看团队」开详情，编辑入口在详情弹窗内——2026-12-18 定稿）；搜索框按团队名/描述/专家命中过滤（`/` 聚焦、`Esc` 逐级返回、命中词以徽片高亮）；详情页含花名册（主持/专家徽章、modelHint 徽片、人设卡摘要与全文展开）、升级矩阵表（P0/P1/P2 分色）、知识通道与团队约定；来源与工作流徽片、显式错误态（HTTP 错误与数据形状异常均带重试按钮）、扫描中断 incomplete 横幅。
- **运维行**（M12 2026-12-21）：tab 卡下方一条 experts-kb 缓存采集开关（collectorEnabled 活键，S13 通道面板写、下一次装配即生效）；`wikiSink≠mnemon` 时置灰并说明原因——该判定读 teams 载荷回显的引擎有效 `wikiSink`，**不是** settings 快照（宿主快照只投影 volatile 键，静态的 wikiSink 永不进快照，据此门控会恒灰——2026-12-21 修复，seams §16）；引擎侧 liveCollectorEnabled 同规则复检，面板绝不放行必被拒的写；只读部署整行缺席（与其余写控件同规则）。开启（M12.1）还要经 `remote.pluginInventory` 实查 `dsh-mnemon` 已安装且已启用（接点 S15，与插件管理页同源），否则弹框给出「去插件管理安装/启用」的明确指引且不写配置；清单查不到同样拒写并如实说明。关闭方向直写不探测。弹框带「前往插件管理」跳转（M12.2，接点 S16 `pluginNavigation.openBundle`；用户拍板跳转式——安装/启用全程复用宿主插件管理自己的流程，面板零安装调用；宿主无该服务时按钮如实缺席）。
- **运维行 · 纪要写入回执（M13 2026-12-23）**：同一条运维行尾部追加最近一次 M3 纪要写入结果。数据通道：`src/index.js` 把 `tracker.stats()` 经 `registerTeamsRoute({ wikiStats })` 接进 `GET /experts/teams` 载荷的可选 `wikiOps` 字段——**只投影白名单键**（scope/sink/target/lastOutcome/lastOutcomeAt/counts/sessionsTouched），stats 内部对象（含会话 id 集合）一律不外泄；callback 抛错只 warn 不影响载荷、也不伪造回执；未接通道时载荷不带该字段。面板文案：`written` 报累计条数、最近时间**与总结字数**（2026-12-29 起，`（总结 N 字）`——计的是模型产出的总结正文，不含条目头与「问题／材料」骨架，所以它正是能看出「写了个空壳」的那个数），异常 outcome（`failed` / `rejected-redaction` / `skipped-no-model` / `skipped-no-trigger` / `skipped-turn-not-completed`）额外给出「最近一次：…」，让人一眼看到"今天一条都没写"；未尝试、只读部署、载荷异常时该段如实缺席（回归防线 `tests/web.test.js`、`tests/panelform.test.js`）。字数这一项不是装饰：真机第一条 `written` 落的是 163 字节空壳纪要，面板当时只显示「最近一次已写入」——**成功回执与内容厚度是两件事**，缺席的字数（旧载荷）如实不渲染，绝不显示成「（0 字）」。
- **本地化与主题**：zh/en 词典走宿主 Client locale 服务（语言切换即时生效）；样式只用 `--dsw-alias-*` 主题 token，暗色自动跟随。
- **fail loud**：路由层非 GET/HEAD 答 405 带 `Allow`；团队数据非法答 500 且透出引擎错误码与精确路径；请求中断透出 incomplete 观察值。
- **接点实证与已知上限**：见 docs/seams.md §10 S8（v1 客户端不传 `cwd`，项目层团队暂不上面板；人设卡摘要为纯文本切分）。
- **本地视觉预览**：`docs/spikes/panel-preview.html`（spike，非发布物）双击即开——页面内置迷你 React shim 与数据桩，直接加载真实 `client.js` 渲染，无须宿主即可走查搜索/键盘导航/详情页/双语/明暗主题。njcb 内容为手工快照，团队数据变更后预览不自动跟随。

## M7-2：`@` 提及菜单（client.js 输入触发源）

在输入框键入 `@` 时，宿主的提及下拉框追加一个「dsh-experts」分组，列出全部内置团队，选中即插入可被 `@专家` 检测认领的词条：

- **数据**：宿主 web server 上的 `GET /api/dsh-experts/mention-menu`（与面板同桥），载荷由引擎侧 `src/mention.js` 同源纯函数生成——团队词条与 M1 `agent/pre-step` 词典完全一致，菜单选中的词条必然可被认领；`lexicon` 字段镜像完整词典（含 `mentionAliases`/`mentionExtraTerms` 配置）供宿主做输入框词条装饰。
- **菜单源**：`client.js` 在 `inputTriggers` 服务上注册 `trigger:'@'` 的 source（接点契约见 docs/seams.md §13 S10）；候选按空格分词模糊命中团队名/描述/专家名/头衔；10 秒 TTL 缓存 + 单飞请求 + 菜单打开前预取。
- **选中行为**：插入纯文本 `@<团队名> `（与宿主 `/` 技能菜单同 idiom）；真正的专家装载仍由发送时的 `@专家` 文本检测完成——菜单只是把正确词条放进输入框，不改变 M1 语义。与宿主既有的 @ 文件/会话引用菜单分组共存。
- **失败语义**：路由 500/不可达时当次菜单静默为空（下次键入 `@` 重试），响亮失败由同一路由的专家面板承担；这是该客户端唯一故意静默的失败面。
- **测试**：`tests/mentionmenu.test.js` 锁路由载荷形状与 M1 词典一致性；`tests/client-mention.test.js` 在 Node 里以 ModuleLoader/fetch/假宿主 ctx 桩直接驱动 `client.js` 的提及 source（注册形状、分词过滤、TTL 单飞、静默失败恢复、坏载荷防御、aborted 短路、onPick 文本、lexicon 生命周期、订阅通知、warm 预取）。

## M7-2a：会话框「专家」按钮（client.js 输入栏槽位）

在输入框工具行左侧注册一个紧凑「专家」按钮，点击弹出团队/专家挑选菜单——不想手打 `@` 前缀时的图形入口：

- **槽位**：`conversation.input.left`（宿主 session 槽，自动注入 `inputActions` 等标准属性；接点实证见 docs/seams.md §14 S11）。GUI 无会话输入栏时按钮自动缺席，侧栏面板与 `@` 菜单不受影响。
- **菜单**：宿主 UI 原语 `Menu`（`@deepseek-ai/dsh-client-ui-primitives`，接点实证见 docs/seams.md §15 S12）——组件只持有 open 状态、行数据与选中行为，定位（portal 进 body + CSS anchor positioning 向上展开）、键盘走查、外点/Escape 关闭、焦点管理全部由原语负责，与宿主其余菜单一致。数据复用 M7-2 路由与同一 10s TTL 缓存，团队行 + 其下专家行两级列表（coordinator 徽章、人设头衔 label、每位专家一枚 lucide 彩色图标——lucide-static v1.94.0 ISC，按内部 id 映射，未知团队回退中性 user 图标）；受控搜索分词过滤、加载/错误（可重试）/空态齐备。花名册只有 coordinator 时折叠专家行只留团队行——单独的 coordinator 行与团队选择无派遣差别；有 specialist 的团队仍完整列出（点名 lead 与整团是真实区别）。
- **选中行为**：经 `inputActions.insertText` 插入 `@<团队> ` 或 `@<团队>/<专家> ` 纯文本（VoiceInput 同款 span CAS 惯用法：插入时草稿恰好变化或正在提交会失败，此时在 Menu footer 钉一条「重试插入」）；认领仍由 M1 `@专家` 检测在发送时完成，语义与 M7-2 完全一致。
- **载荷**：mention-menu 路由 `teams[]` 新增 `experts:[{id, coordinator?, label?}]`（coordinator 恒排首位），`@` 下拉 source 不消费该字段。
- **测试**：`tests/composerbutton.test.js` 以迷你 React shim（createElement + hooks + 依赖比较的 useEffect）在 Node 里驱动真实组件，以 Menu 桥接桩断言组件侧行为（注册形状/开合/行数据/footer 冲突重试/受控搜索/加载失败重试/无 experts 降级/external 声明双向锁定）；原语内部键盘/外点行为不重测（属原语测试面）。

## 团队格式

```
my-team/
├── team.json     # 机器接线：名称/描述/工作流/专家/升级路由
├── TEAM.md       # 团队级约定（可选，注入技能 body）
└── experts/      # 人设卡，由 lead 在 specialist prompt 中全文注入
    ├── lead.md
    └── coder.md
```

`team.json` 字段（未知字段会被拒绝，拼写错误立即暴露）：

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | ✓ | kebab-case，必须与目录名一致；技能名为 `experts-<name>` |
| `description` | ✓ | 技能目录中的一句话描述（≤500 字符） |
| `whenToUse` |  | 路由提示 |
| `workflow` | ✓ | 工作流模板名：`review`（代码评审团）或 `advice`（专家建议团，NJCB 场景） |
| `knowledge` |  | 知识通道声明：`{mcp: {server}, notes?}`。server 为 MCP 服务器名（`[A-Za-z0-9_-]{1,32}`），声明后模板注入知识纪律，见 M6 节；notes 是团队目录**根下**的库内实况文件（必须与 `mcp.server` 同时声明，含 `## 检索实况`／`## 采集手册短式` 两个单行分节；改它热生效，见「库内检索词与「月报」简称」条） |
| `experts[]` | ✓ | 1-13 位；`{id, role: coordinator\|specialist, card, modelHint?}`；恰好一位 coordinator（作为 lead child 启动）；card 必须是团队目录内的相对路径 |
| `escalations[]` |  | `{from, to, when, priority: P0\|P1\|P2}`；from/to 必须引用专家 id，不许自指 |
| `reportLanguage` |  | `zh`（默认）或 `en` |

校验规则全部会红：未知键、路径逃逸（`..`/绝对路径/盘符前缀/符号链接出目录/NUL 字节）、缺失卡片、悬空升级引用、多位协调者、自由文本字段含换行或管道符（防 markdown 结构注入）、卡片含 4+ 反引号围栏行、TEAM.md 超 64KB……错误消息带精确文件路径与字段名。同名团队先按名字去重再对胜者全量校验——有效的低 rank 团队可以遮蔽同名的坏团队；没有遮蔽时任何坏团队都会让本提供方报错。

## 配置（cordis.patch.yml，全部可选）

| 键 | 默认 | 说明 |
|---|---|---|
| `providerName` | `dsh-experts` | skills 注册表中的提供方名 |
| `dshHome` | `$DSH_HOME` 或 `~/.dsh` | 覆盖 dsh 主目录（M3 wiki 落盘锚点；不再参与团队发现） |
| `mentionEnabled` | `true` | M1：`@专家` 文本检测开关 |
| `mentionMatchMode` | `exact` | M1：`exact`（词条后必须是非字，近似命中转为确认提示）或 `prefix`（连写即命中） |
| `mentionArbitration` | `ask` | M5-3：同一词条命中多团队时的仲裁策略。`ask`＝不猜，反问并给出可复制的限定写法；`nearest`＝按 rank 收敛（当前仅随包层，同 rank 按技能名定序） |
| `mentionAliases` | `{}` | M1：别名 → 团队名（YAML 块映射写法） |
| `mentionExtraTerms` | `[]` | M1：额外裸词条（仅单团队命中时生效） |
| `mentionRenderBody` | `true` | M1：注入块是否附带技能全文 |
| `wikiEnabled` | `true` | M3：专家回合总结写入 LLM Wiki 开关 |
| `wikiPath` | `wiki.md` | M3：落盘路径（裸相对名锚定到 `<dshHome>/experts/` 下） |
| `wikiModel` | `follow` | M3：`follow` 跟随会话模型，或钉死 `provider/model`。2026-12-29 起为 **volatile 活键**：设置页/面板改完即生效（宿主重解析配置），换纪要路由不必重启宿主 |
| `wikiMaxTokens` | `2000` | M3：总结请求的最大输出 token。**默认从 600 提到 2000**（2026-12-30 真机取证）：思考型模型的 reasoning 记在 output 侧，600 会被思考整块烧光，得到 `finish=max-tokens` 的零正文轮（旧默认下这类轮只会失败，不会写空壳）。**该轮代码会自动抬一次预算重发**（2026-12-30）：零正文且收尾是 `max-tokens`/`length` 时抬到 `min(4000, max(2000, 本值×3))` 重发一次，成功即写库并在记录里留 `maxTokensEscalated="<from>→<cap>"`；`completed` 的零正文**不抬**（模型自己没吐正文，抬预算只是烧钱），仍按 `WIKI_EMPTY_SUMMARY` fail loud——所以 profile 把该键钉得很低也不会永久写不进。**注意 profile 可显式钉死该键**——`~/.dsh/profiles/desktop/cordis.patch.yml:208` 写的是 `Number(process.env.DSH_EXPERTS_WIKI_MAX_TOKENS \|\| 600)`，只改代码默认在这台机器上不生效：要么改那一行的 `600`，要么 `export DSH_EXPERTS_WIKI_MAX_TOKENS=2000`，然后重启（非 volatile） |
| `wikiRedactPatterns` | `[]` | M3：追加脱敏正则（内置身份证/手机号/卡号/凭据赋值） |
| `wikiMaxTranscriptChars` | `16000` | M3：送入总结 prompt 的转写截断 |
| `wikiTimeoutMs` | `30000` | M3：单次总结请求超时 |
| `wikiTriggerScope` | `skill-load` | M3 写端触发口径（2026-12-23 改默认）：`skill-load`=装载过团队技能（`@团队` mention / 斜杠调用 / `skill` 工具）**或**带 `<团队>` 标签的派遣；`expert-load`（2026-12-28 新增）=再加上 `@单专家` 装载也算（条目署名到该专家，总结尾节改用「建议」；`skill-load` 档下单专家装载不算专家回合）；`expert-label`=只认标签派遣（严格档，简单问题不派专家即不写）；`any-subagent`=任何子智能体派遣都算（M8 出站门控同样按这一档扩大入树范围，见「按会话树拦截外联」） |
| `wikiSink` | `file` | P1：M3 写入端目的地。`file`=追加 `wikiPath` 文件；`mnemon`=经外部 mnemon CLI 写入 dsh-mnemon 记忆空间（不落本地文件；CLI 失败 fail loud 只 warn+会话事件，不阻塞主回合） |
| `wikiMemoryStore` | （`wikiSink=mnemon` 时必填） | P1：目标记忆空间的 store id（dsh-mnemon GUI「记忆空间」创建；库不存在时 CLI 首次写入自动建库；id 只接受 ASCII slug，中文名实测被拒） |
| `wikiMemoryBin` | `mnemon` | P1：mnemon 可执行名或绝对路径（GUI 环境 PATH 不含安装目录时用绝对路径） |
| `wikiMemoryDataDir` | （不设置） | P1：mnemon 基础数据目录（注意 CLI 自行追加 `data/`；不设置走 CLI 默认 `~/.mnemon`）。指向别处时新空间不会出现在 dsh-mnemon 面板——它只扫自己的 dataDir |
| `wikiReadEnabled` | `true` | 读取端开关：false 时模板指示模型忽略 wiki，且 M4 闸门硬拦截专家树内的读路径——file sink 拦 wiki 文件读取，`wikiSink=mnemon` 拦五个 mnemon 召回类工具（见 M3 节 P2 条） |
| `collectorEnabled` | `false` | M10：知识库采集开关（要求 `wikiSink=mnemon`，否则 fail loud）。true 时团长件注入 ENTRY_POLICY（含采集义务；采集手册正文走 `collector-<团队>` 件）——**团队入口会话**在第 0 步每新任务派遣一个后台 collector 子会话（2026-12-23 起上移到入口，深度 1，宿主默认 `maxDepth=1` 即可用），把知识库 13 文件夹的总结缓存进 kb 空间（水位线+保护窗 2 周+重采窗兜修订；周报每周五上传节奏）；lead 侧只保留归属声明，不得重复派遣。M12 起为 volatile 活键：专家团面板运维行可直接开关，写后下一次装配即生效，无需重启。**随包部署默认关**（2026-12-21 拍板由默认开改为默认关）：cordis.patch.yml 仅在环境变量 `DSH_EXPERTS_COLLECTOR=1` 时注入 true（与 schema 默认 `false` 对齐；开启也可走面板运维行活键） |
| `kbMemoryStore` | `experts-kb` | M10：知识库缓存记忆空间的 store id（ASCII slug；与 `wikiMemoryStore` 会话纪要空间分开存放，两类内容互不污染召回）。**空间无需手建**：主会话首用时按 name 自检自动创建（`mnemon_memory_bodies` 查目录 → 缺失才 `mnemon_memory_body_create` → 补 `active:true` → 哨兵验库，见上节）；`scripts/provision-mnemon-space.mjs` 自 2026-12-22 起降级为离线兜底/体检工具，与工具建的 UUID 空间**互斥**，同名两边都建＝两套库 |
| `collectorStateStore` | `experts-kb-state` | M10：collector **采集状态所在记忆空间** 的 store id（ASCII slug；2026-12-22 二次拍板，取代同日退役的文件键 `collectorStatePath`——残留该键 fail loud 报迁移）。状态是这个空间里带 tag `state:kb-collector` 的**一条全局记忆**（lastProbe + 每部门水位线 + pending），读写走 `mnemon_*` 工具：既不受会话文件沙箱限制，也不随工作目录变化（换项目不再重新全量）。**空间同样由主会话首用自检创建**（按 name 复用，缺失才建；旧默认名 `kb-state` 已改 `experts-kb-state`，避免与内网同名空间被误认领）；离线核对可用 `node scripts/provision-mnemon-space.mjs --check <该 id>`；通道不可用时上报 `KB_STATE_UNWRITABLE`（读侧不通＝本会话 Memory View 不含该空间，整轮**不写**；写侧失败才缓存照常入库，见「已知问题」），下次写侧失败的派遣按库内条目重建水位线，不静默 |
| `collectorMinProbeHours` | `6` | M10：collector 自限流阈值（状态 `lastProbe` 距今不足该小时数则秒退，压掉重复派遣的成本） |
| `collectorRecollectWeeks` | `4` | M10：重采窗（水位线向旧滚 N 周内已缓存条目重取原文重总结，覆盖行内修订；最近 2 周保护窗不入缓存，直查源库） |
| `egressEnabled` | `true` | M4：专家子会话外发门控开关 |
| `egressBlockedTools` | `web_search,web_fetch` | M4：专家树内禁止的工具名（逗号/分号分隔，大小写不敏感；可加 `bash` 粗封 shell 网络） |
| `egressMcpAllowServers` | （不设置） | M6：MCP 服务器放行名单（逗号/分号分隔，大小写不敏感）。设置后专家树内仅放行名单内的 `mcp__<server>__<tool>` 工具；不设置不拦 MCP（v0.1 兼容） |
| `teamWatchEnabled` | `true` | M5-1：团队目录热更新开关（false 时改团队需重载插件） |
| `teamWatchDebounceMs` | `300` | M5-1：文件事件合并窗口 |
| `teamWatchPollIntervalMs` | `5000` | M5-1：`fs.watch` 不可用时的指纹轮询间隔 |
| `teamWatchMaxWatchers` | `256` | M5-1：同时挂起的 watcher 上限（超出即截断并依赖轮询） |
| `modelHintAuditEnabled` | `true` | M5-2：花名册 modelHint 与实际派遣模型的不一致告警（收不到 descriptor 事件时静默，不阻断会话） |
| `disabledTeams` | `[]` | M8：停用的团队 id 列表（面板/设置表单写入；停用团队保留在目录但技能加载返回不可用，@ 词典与输入菜单同步剔除） |
| `disabledExperts` | `[]` | M8：停用的专家键列表（`团队id/专家id`；coordinator 不可停用；连带剔除其升级矩阵行） |
| `teamEdits` | `[]` | M8：团队覆盖层（description/whenToUse/专家卡片文本），面板编辑卡片即写此键，引擎组装时叠加 |

环境变量：`DSH_EXPERTS_PROVIDER_NAME`、`DSH_HOME`、`DSH_EXPERTS_MENTION=0`、`DSH_EXPERTS_MENTION_MODE`、`DSH_EXPERTS_MENTION_EXTRA_TERMS`、`DSH_EXPERTS_MENTION_RENDER_BODY=0`、`DSH_EXPERTS_MENTION_ARBITRATION`（`ask`/`nearest`）、`DSH_EXPERTS_WIKI=0`、`DSH_EXPERTS_WIKI_PATH`、`DSH_EXPERTS_WIKI_MODEL`、`DSH_EXPERTS_WIKI_MAX_TOKENS`、`DSH_EXPERTS_WIKI_MAX_CHARS`、`DSH_EXPERTS_WIKI_TIMEOUT_MS`、`DSH_EXPERTS_WIKI_SCOPE`、`DSH_EXPERTS_WIKI_REDACT`、`DSH_EXPERTS_WIKI_SINK`（`file`/`mnemon`）、`DSH_EXPERTS_WIKI_MEMORY_STORE`、`DSH_EXPERTS_WIKI_MEMORY_BIN`、`DSH_EXPERTS_WIKI_MEMORY_DATA_DIR`、`DSH_EXPERTS_EGRESS=0`、`DSH_EXPERTS_EGRESS_BLOCKED`、`DSH_EXPERTS_EGRESS_MCP_ALLOW`（分号/逗号分隔）、`DSH_EXPERTS_WIKI_READ=0`、`DSH_EXPERTS_TEAM_WATCH=0`、`DSH_EXPERTS_TEAM_WATCH_DEBOUNCE_MS`、`DSH_EXPERTS_TEAM_WATCH_POLL_MS`、`DSH_EXPERTS_TEAM_WATCH_MAX_WATCHERS`。

## 开发

```bash
npm test                        # 全量测试（单元 + 守护）
npm run guard                   # 只跑宪法守护测试
npm run validate-team teams/njcb-digital-banking   # 校验内置团队
```

跑测试的一条本机副作用：`tests/watch-wiring.test.js` 要验证「随包 teams/ 目录热重载」，
会往**真实的 `teams/` 目录**写入一次性团队 `wire-fixture-<pid>-<rand>`（`t.after` 里先 abort 再删除）。
本仓库以 symlink 装进宿主时，宿主会在跑测试期间把这些 fixture 团队当真团队装载，
技能目录里短暂多出 `collector-wire-fixture-…`／`specialist-wire-fixture-…` 等条目，测试收尾后消失——
不是安装故障，不要为此重装插件（2026-12-28 实测）。

零运行时依赖、零 devDependencies；Node ≥18；plain ESM JavaScript 无构建步骤。工程约定见 [CLAUDE.md](CLAUDE.md)（宪法：每条约定都标注"违反时什么会红"）。

内网续开发交接（功能清单 / 未完成任务 / 开工顺序）见 [docs/HANDOVER.md](docs/HANDOVER.md)。

## 运维路径

- **插件没生效/团队没出现**：dsh 控制台日志看 `skills.registerProvider` 相关错误；最常见原因是某个团队 `team.json` 校验失败——错误消息自带文件路径与字段，修掉即可；或跑 `scripts/validate-team.mjs <目录>` 离线定位。
- **改了团队没生效**：M5-1 起默认热更新（`DSH_EXPERTS_TEAM_WATCH=0` 会关掉它）。仍不生效时先看插件日志有无 `team watch unavailable`（降级为轮询，最长延迟 = 轮询间隔），再确认目录落在某个发现根内、`team.json` 校验通过。
- **专家派遣失败**：看 lead 的调度记录；无 subagent 或 report 工具时必须明确标记团队运行时不可用，不得伪装成专家已经工作。
- **确定性排查**：`list()`/`get()` 的行为由 `src/teams.js` 覆盖测试锁定（层级、rank、契约形状）。
- **wiki 没写**：先看专家面板运维行尾的「最近一次纪要写入：…」（M13）——它直接区分「没尝试」与「尝试了但失败」。没尝试：确认本轮是否**装载过团队技能**（`@团队` mention、`/experts-<团队>` 斜杠、`skill` 工具任一），默认口径 `skill-load` 下团卡装载即触发（`@单专家` 要留痕得改成 `expert-load`）；仍不触发说明被改成了严格档 `expert-label`，此时需要 `subagent` 的 `description` 以 `<团队名> lead`/`expert:` 开头。已尝试：查会话事件 `plugin:dsh-experts/wiki` 的 outcome（`skipped-no-model`＝没解析到可用模型 / `skipped-turn-not-completed`＝本轮中止或超时 / `rejected-redaction`＝脱敏命中 / `failed`＝写入或流式契约失败 / `written`＝成功，自 2026-12-29 起还带 `chars`＝总结正文字符数（纪要偏薄一眼可见）、`origin` 与 `trigger`（档别与触发方，与写进条目的 `--tags` 同源））。`failed` 自 2026-12-29 起带五个定位字段：`stage`（`summary`＝模型调用段 / `write`＝写侧段）、`code`（如 `MNEMON_WRITE_FAILED`，无码错误记 `UNKNOWN`；`WIKI_EMPTY_SUMMARY`＝流正常结束但零正文，这种轮**不落空壳纪要**——真机首个写成条目就是一条 163 字节的空壳，把失败伪装成了成功，同日改为 fail loud）、`error`（错误文本截断 240 字，**同样过脱敏**——命中即写成「（错误文本含敏感原文，已省略）」，只留码；空正文那类的 `error` 里带 `finish=<收尾 reason>`——`max-tokens`＝正文被 `wikiMaxTokens` 截光（默认 **2000**，2026-12-30 从 600 提上来：思考型模型的 reasoning 记在 output 侧，600 全烧在思考里就得到这种零正文轮；仍命中就继续调大它或减少本轮材料；这类截停轮自 2026-12-30 起会自动抬一次预算重发（判据见配置表 `wikiMaxTokens` 行），抬过就在 `written`/`failed` 记录多一个 `maxTokensEscalated="<from>→<cap>"`，据此可判断 profile 钉得过紧），`completed`＝模型确实没吐正文，两者处置不同；同一串里还带 `maxTokens=<本轮实际用的值>`，不必再去翻配置）、`provider` 与 `model`（实际使用的路由，`follow` 时即会话 latch 到的那对）。排查不必再开宿主控制台。**触发权在用户手里**：装载判定只吃 `user/message` 的文本块（`src/wiki.js:582-598`），可达路径仅
  `/experts-<团队>` 斜杠与 `@` mention 内联正文两条；模型用 `skill` 工具装载内部件**不算装载信号**，团卡又
  `modelInvocable:false`，所以**靠团卡装载自测**这一路不成立。但留痕还有第二条真路：`expertCallIn`（`src/wiki.js:439`）读的是
  `assistant/message` 里的 tool-call 块，入口自己用 `subagent` 派 `description` 为 `<团队> expert:<id>` 的子会话即置 `teamLabel`，
  判据 `:657` 是 `expertTurn = teamLabel !== '' || loadTriggered` ⇒ **模型侧真派专家就能自触发留痕**（2026-12-29 真机首个
  `written` 即由此而来：turn 20、`droppedParams:["temperature"]`、库内 live 条目 `8db48151-28ae-4146-9019-601de973cc4a`）。
  代价是这类轮没有用户问题，条目会是「问题 _未捕获_」＋「材料 _本轮无材料引用_」，正文只剩入口自己的最终回答——
  **自测留痕不等于业务资产**，复用侧要能分辨。想知道宿主实际载入的是哪一版装配
  文本（判断要不要重启），可用 `skill` 装载 `collector-<团队>` 再 grep 手册里的哨兵短语——探针法与局限见
  [docs/seams.md](docs/seams.md) §20h。
  其中**上游点名「不支持参数」的 400 已自动处理**（2026-12-29；内网 `njcb/auto` 实测回
  `auto does not support parameter(s): temperature`）：M3 剥掉被点名的可选采样参数（`temperature`/`top_p`/
  `max_tokens`/`seed` 中真实发出且被点到的那些）用新超时预算重发**一次**，成功即写 `written` 并带
  `droppedParams`；解析不出点名形、或重试仍失败，都照实落 `failed`，不给无关错误多打一次模型。
  另注意 `experts-kb` 是否真有料取决于知识库 MCP 是否接到会话：本仓库那份零网络镜像 `mock-kb/` 已在
  2026-12-26 整体删除（见 CHANGELOG），团队 manifest 只声明 `knowledge.mcp.server: "kb"`，服务器由部署方自备。
  本机工具面没有任何 `kb_*` 工具时，collector 按手册第（3）步的「通道在场证明」报
  `KB_TOOL_CHANNEL_UNAVAILABLE` 收工（0 篇入采，且**不得**据此上报「该期未发布」）——这与纪要写入是两条独立
  通道，写入通不通看上面的 outcome 与 `chars`。
- **知识通道不可用**：专家报告 blockers 出现「知识库通道不可用」时，检查 `team.json` 的 `knowledge.mcp.server` 与宿主 MCP 配置的服务器名一致；MCP deny 查会话事件 `plugin:dsh-experts/egress`（detail 含 `MCP server`）。
- **collector 上报 `KB_SPACE_MISSING`**：kb 空间不在该子会话的固定源里——通常是**首用轮**（主会话本轮才建好，本轮读不到，属正常），或空间停用 / 宿主 `writeEnabled=false`（报 `dsh-mnemon is configured read-only`）。处置顺序：让用户再发一条消息、下一轮重派 → 仍不通就在记忆面板确认该空间已启用且「存储正常」→ 显示「存储异常」按上节排查表查 `dataDir`（网络盘 / uid / 满盘 / CLI 版本）。绝不在采集子会话里自建空间。
- **主会话自检上报 `KB_SPACE_PROVISION_FAILED`**（2026-12-22 新增）：空间 create 回执成功但哨兵写不进，多半是「目录建了、`mnemon.db` 没建出来」（面板显示「存储异常」）或 `dataDir` 不可写；也可能是宿主根本找不到 `mnemon` CLI（见上节发现序）。本轮终止采集派遣，按上节排查表定位——首选在**宿主终端**跑 `node scripts/diagnose-mnemon-store.mjs --probe` 一次看全；不 fallback 到 bash、不直写 `~/.mnemon`。
- **摘要写记忆空间失败（`MNEMON_WRITE_FAILED` / `MNEMON_CLI_NOT_FOUND`）**：`wikiSink=mnemon` 时 M3 纪要经外部 CLI 落库，任一环节坏都 fail loud 并留会话事件，绝不静默降级回文件。`MNEMON_CLI_NOT_FOUND` 表示发现序全落空（错误消息列出试过的每个路径），处置见上节；`MNEMON_WRITE_FAILED` 带 CLI 原文 stderr，常见为库文件不存在（按排查表）或内容超 8000 字节分片后仍超 8 片（`MNEMON_CONTENT_OVERFLOW`）。
- **collector 上报 `KB_STATE_UNWRITABLE`**（2026-12-22 起分两种，别混）：**(a) 读侧不通**——手册第（1）步的 scoped `mnemon_recall` 探活被拒，回执含 `outside pinned Source view` 或 `switched on after this turn began`。这说明空间存在（甚至已启用）但**本轮的 Memory View 不含它**——固定源按轮钉住，本轮新建/刚启用的空间本轮读不到，子会话沿用父会话当轮 pin。此时 collector **一条都不写**（写通道不受这道门控，只写不读会造成状态与缓存条目堆积且再也更新不了）。**唯一豁免是首用轮**（2026-12-28 放宽，见 [docs/seams.md](docs/seams.md) §20e）：那一轮库里本就没有旧条目，不存在「再也更新不了」的堆积，所以照常采集，但走**只写不读形**——写缓存条目与一条初始状态、**一律不 forget**（读不到就没有删除资格）、**只允许这一轮**，上报行开头写「首用轮只写不读」而不是错误码。处置：让用户再发一条消息、**下一轮重派即可**（同会话隔轮实测 recall/forget 恢复，无需新会话、无需重启宿主）；隔轮仍不通才在面板确认空间已启用且「存储正常」，最后才考虑重启宿主。**(b) 写侧失败**——`experts-kb-state` 未启用 / `remember` 本身报错（含 `dsh-mnemon is configured read-only`）。此时缓存条目照常入库，只是下次派遣要按库内条目重建水位线（首轮近似全量枚举）。两种情形都可先 `node scripts/provision-mnemon-space.mjs --check experts-kb-state` 离线核对库在不在；改空间名则配 `collectorStateStore` 后由主会话自检重建。

## 已知问题（v0.1）

- 每次 `list()` 全量重扫并重校验所有团队（无缓存）；团队数量上千时目录刷新开销可观。
- `develop` 模板（patch 化输出 + 绿灯门禁 + 人工 PR）在路线图上；已交付 `review` 与 `advice` 两种工作流。
- 未扫描 `.agents` 系根目录（`.dsh` 覆盖项目与用户两层）。
- `modelHint` 只是模板提示，不强制路由模型（`expertRoster` 已带该字段供审计，偏差审计器进行中，见下一条）。
- `FINDINGS_SCHEMA` 使用保守 JSON Schema 子集，当前作为 specialist prompt 的文本协议，不是每次 subagent 调用的结构化输出参数。
- 一个坏团队（且无低 rank 同名遮蔽）会让本提供方整体报错（fail loud 设计）；修复该团队即恢复。
- M3 总结跟随会话模型（`wikiModel: follow`）；headless 一次性会话在回合结束即拆 LLM 时，总结会被超时/中断保护为 failed 事件，主回合无感（生产 TUI 长会话不受影响）。
- 技能 body 里的「第 0 步：入口必做」（2026-12-26 前称「阶段 0」）是**提示层**约束（M13，2026-12-23）：它把采集派遣和记忆自检放到有派遣容量的入口会话，并明写"简单问题也不豁免""未走流程必须显式标注"，但引擎无法强制模型照做——模型若连团队技能都不装载，本轮就不算专家回合，也不该写团队纪要（这一档由 `skipped-*` 事件与面板提示留痕）。要根治"派遣容量不足"仍取决于宿主 `subagent.maxDepth`（见 CLAUDE.md 台账）。
- M4 外发门控按工具名匹配，不拦截 shell 内网络命令（`bash curl`），也不做沙箱级强制；M6 起可配 `egressMcpAllowServers` 收紧 MCP 面。见「M4：外发门控」的 v1 边界。
- M6 知识通道不校验服务器是否真的装载：插件不枚举宿主 MCP 配置（无公开接口），服务器名写错时由专家按模板把「知识库通道不可用」写进 blockers，引擎不猜。
- M5-2 modelHint 强制路由做不到（seam 上限）：harness 侧 `subagent` 的 provider/model 参数仅在 host 开启 `modelSelection`（默认 false）时进入 schema，且 pre-execute 契约明文禁止改写工具入参（docs/seams.md §10 S6）。插件侧路径＝模板层显式传参要求 + `subagent/descriptor` 事后一致性审计：① `metadata.expertRoster` 增量携带 `modelHint` 已交付（`3505d2d`），② `src/modelhint.js` 审计器已接入共享 `session/event` 分发器（`modelHintAuditEnabled` 默认 true，env `DSH_EXPERTS_MODEL_HINT_AUDIT=0` 关闭），偏差只告警不阻断。M5-1 热更新与 M5-3 @ 冲突仲裁已交付。
- CI 证据：本 fork（`chengjian0924/dsh-experts-infra`）的 Actions 已于 2026-12-21 恢复运转（run #42–#45，ubuntu/windows × Node 18/20/22 六腿全绿，取证见 `docs/HANDOVER.md` 二·C）；工作区未提交的改动仍只有本地回归网兜着——`npm test` 2026-12-28 实测 460 例 + `npm run guard` 20 例全绿，提交后应留下一轮矩阵绿 run 编号作证据。

## License

MIT
