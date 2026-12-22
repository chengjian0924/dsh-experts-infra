# dsh-experts

[![CI](https://github.com/chengjian0924/dsh-experts-infra/actions/workflows/ci.yml/badge.svg)](https://github.com/chengjian0924/dsh-experts-infra/actions/workflows/ci.yml)
[License: MIT](LICENSE)

DeepSeek Harness（dsh）的多专家插件：把「专家团」做成用户可写的数据目录，每个团队自动注册为模型可路由的 skill（`experts-<团队名>`）。引擎与阵容分离——团队发现、校验和工作流协议在插件里，专家人设与升级路由在团队目录里。

设计参照 Qoder 专家团 / WorkBuddy Expert Teams 的产品形态，协作协议继承自 [github-project-review-skill](https://github.com/libinyam/github-project-review-skill) 的已验证机制（升级路由矩阵、数据门控决策、分层输出深度），并全部改建于 dsh 原生能力（skills provider、可继续 child、嵌套 subagent、消息和 report 通道）之上。

## 工作原理

```
团队目录（数据）                        dsh-experts 插件（引擎）
┌─ 随包 teams/（随插件版本交付）        ┐→ 发现 → team.json 严格校验（fail loud）
└─  固定唯一发现层（rank 600）         ┘→ 组装 → 工作流模板 + 花名册 + 人设卡
                                                 + 升级矩阵 + TEAM.md 约定
                                              ↓
                            skill 目录出现 experts-<团队名>，模型按 whenToUse 路由
                                              ↓
                            当前会话启动真实 lead child
                                      ↓
                            lead 按任务动态启动 specialist child
                            （相关专家才启动，可继续/追加派遣）
```

同名团队在同层出现属于数据错误：发现直接报 `INVALID_TEAM` 并给出两个冲突路径。
用户自定义团队通道（项目 `.dsh/experts`、用户 `<dshHome>/experts`、`teamDirs`）已按
2026-12-17 产品决策移除——阵容随插件版本交付，改阵容就是改包内 `teams/`。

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

1. **内置团队**：安装后 skill 目录出现 `experts-njcb-digital-banking`（数字银行管理部专家团，1 位负责人 director + 8 位子部门经理 specialist，advice 工作流）。三种触发方式：

   ```text
   /experts-njcb-digital-banking 评审这份材料        # 显式命令（原生）
   @数字银行管理部专家 评审这份材料                  # 文本 @（M1 注入，等同显式调用）
   用数字银行管理部专家看看这份方案                   # 自然语言（模型按 whenToUse 路由）
   ```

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

不改 harness 客户端：用户手打的 `@词条` 是普通文本，插件在 `agent/pre-step`（seam 已验证）扫描本轮用户消息，命中花名册词条即注入等价于 user-explicit invocation 的指令 + 技能全文。

- 词条来源（全部由团队 DATA 生成，无硬编码）：技能名 `experts-<team>`、团队名、专家 id、人设卡标题括注（`# 专家：director（数字银行管理部总经理）` → 该括注）、Config `mentionAliases`/`mentionExtraTerms`。
- 匹配规则：同位置最长词条优先；默认 `exact`（`@director-general` 不命中 `@director`）；邮箱等 `@` 不触发；多团队同名词条 → 注入歧义提示让模型反问，不猜。
- 幂等：同一 `(agent, turn)` 只注入一次；检测/加载任何异常只透传回合（失败隔离）。
- 配置：`mentionEnabled`（默认开）/ `mentionMatchMode`（exact|prefix）/ `mentionAliases`（别名→团队名）/ `mentionExtraTerms`（仅单团队时生效的裸词条）。

## M3：专家回合总结 → LLM Wiki

插件监听 `session/event`：当某个回合派遣了专家（`subagent` 调用的 `description` 匹配
`<团队名> lead` / `<团队名> expert:<id>`，harness 将其冻结为 child label），回合正常结束后
用 `ctx.llm.stream` 让模型把「用户问题 + @file/@mention 引用 + 专家最终报告」压缩成固定
四段（结论/依据/风险/待办）的 Markdown 小节，**先过脱敏检查（命中即拒写）再串行追加**到
`<dshHome>/experts/wiki.md`。每次派遣一个专家回合一条，越用越厚，可 grep 可导航。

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
  lead 在综合与派遣前调 `mnemon_recall`（`limit 3–6`，合法 store id 时 `memoryBodyIds`
  传 `["<store>"]`，否则省略）检索 llmwiki 空间，命中条目按历史参考处理（`createdAt`
  较新优先、冲突双列并注明日期）；lead 蒸馏后注入 specialist prompt，specialist 不自行
  调用记忆工具；召回类工具不可用时 blockers 记「记忆召回通道不可用」需人工复核。旧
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
  `wikiMaxTokens`）。默认 `wikiMaxTokens: 600` 下单条纪要约 1.5K 字，走不到分片分支。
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
  写得进才算可用，写不进上报 `KB_SPACE_PROVISION_FAILED` + 原文并本轮终止采集。
- **固定源（Memory View）按轮钉住，不是按会话**：每轮根会话重新组 View（委派子会话沿用当轮 pin，
  `dsh-mnemon/lib/index.js:7781`），所以**本轮新建/刚启用的空间，本轮读不到、也 forget 不掉，但同
  一会话的下一轮就恢复**（本机实测：轮 N `created`+`added` 而 `recall` 被拒 `outside pinned Source
  view`；轮 N+1 同会话 `recall` 命中、`forget` 成功）。因此首用那一轮只建不采、回一句提示用户再发
  一条消息即可，**不需要新开会话，也不需要重启宿主**（README 与手册旧版这条写错了，已改）。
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

- **两条通道并存即数据分裂**：记忆工具/面板建的空间 id 是 UUID（库目录同名，实测
  `zz-agent-probe` → id `7bb59090-…` 形态），CLI/脚本建的库目录名是 slug（宿主扫描以 slug 登记、
  且 `active:false`）。所以 [scripts/provision-mnemon-space.mjs](scripts/provision-mnemon-space.mjs)
  自本日起**降级为离线兜底与体检工具**（`--check` 退出码 3 供巡检、迁移核对、CI 里验库可读），
  **不再是部署必选步骤**；同一个 name 下两边都建 = 两套互不可见的库。已用旧名（`kb-digest` /
  `chat-digest` / `kb-state`）建过库的机器：新默认名换成了带插件前缀的 `experts-*`（避免与内网已有
  同名空间被自检误认领），旧库不会自动迁移，按新名重采一轮即可（旧空间可在面板里查看或删除）。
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

- **模板层（`src/compose.js`）**：声明的团队，advice/review 模板阶段 2 注入一条单行知识纪律——工具名 `mcp__<server>__<tool>`、先检索后作答、材料与知识库结论冲突时以材料为准并显式记录分歧、人设卡职责高于知识库摘要、通道不可用时写入 blockers 而不是编造。未声明的团队写明「本团队未声明知识库通道」。
- **门控层（`src/egress.js`）**：配置 `egressMcpAllowServers` 放行名单后，专家子会话树内只允许名单内 MCP 服务器，其余 `mcp__*` 调用直接 deny——「知识库可查、其余外发全封」一条配置即达。不配置不拦（v0.1 兼容）。
- **接点**：工具命名与服务器名字符集直接取自 harness 实码（dsh-mcp-client `publicToolName`，见 docs/seams.md §11），插件不自造命名；`src/mcp.js` 只做 server 段提取。
- **引擎不猜**：插件不枚举宿主 MCP 配置（无公开接口），服务器名写错/未装载时由专家按模板把「知识库通道不可用」写进 blockers，由人处理。

## M7-1：只读专家面板（`src/web.js` + `client.js`）

在宿主 Web 界面侧栏提供一个「专家阵容」只读面板，浏览器侧零构建、无自带依赖：

- **数据桥**：插件在可选 `webServer` 服务上注册 `GET /api/dsh-experts/teams`，每次请求重跑团队发现（与 M5-1 热更新联动，改阵容刷新即见）；headless/CLI profile 无该服务时自动缺席，不影响其余功能。路由不接受任何查询参数（带参请求返回 400，防止调用方旧参数被静默吞掉）。
- **面板**（M7-1b 重设计）：团队卡片网格 → 团队详情页两级结构（卡片主体不可点，底栏「查看团队」开详情，编辑入口在详情弹窗内——2026-12-18 定稿）；搜索框按团队名/描述/专家命中过滤（`/` 聚焦、`Esc` 逐级返回、命中词以徽片高亮）；详情页含花名册（主持/专家徽章、modelHint 徽片、人设卡摘要与全文展开）、升级矩阵表（P0/P1/P2 分色）、知识通道与团队约定；来源与工作流徽片、显式错误态（HTTP 错误与数据形状异常均带重试按钮）、扫描中断 incomplete 横幅。
- **运维行**（M12 2026-12-21）：tab 卡下方一条 experts-kb 缓存采集开关（collectorEnabled 活键，S13 通道面板写、下一次装配即生效）；`wikiSink≠mnemon` 时置灰并说明原因——该判定读 teams 载荷回显的引擎有效 `wikiSink`，**不是** settings 快照（宿主快照只投影 volatile 键，静态的 wikiSink 永不进快照，据此门控会恒灰——2026-12-21 修复，seams §16）；引擎侧 liveCollectorEnabled 同规则复检，面板绝不放行必被拒的写；只读部署整行缺席（与其余写控件同规则）。开启（M12.1）还要经 `remote.pluginInventory` 实查 `dsh-mnemon` 已安装且已启用（接点 S15，与插件管理页同源），否则弹框给出「去插件管理安装/启用」的明确指引且不写配置；清单查不到同样拒写并如实说明。关闭方向直写不探测。弹框带「前往插件管理」跳转（M12.2，接点 S16 `pluginNavigation.openBundle`；用户拍板跳转式——安装/启用全程复用宿主插件管理自己的流程，面板零安装调用；宿主无该服务时按钮如实缺席）。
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
| `knowledge` |  | 知识通道声明：`{mcp: {server}}`，server 为 MCP 服务器名（`[A-Za-z0-9_-]{1,32}`）；声明后模板注入知识纪律，见 M6 节 |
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
| `mentionMatchMode` | `exact` | M1：`exact`（边界匹配）或 `prefix` |
| `mentionArbitration` | `ask` | M5-3：同一词条命中多团队时的仲裁策略。`ask`＝不猜，反问并给出可复制的限定写法；`nearest`＝按 rank 收敛（当前仅随包层，同 rank 按技能名定序） |
| `mentionAliases` | `{}` | M1：别名 → 团队名（YAML 块映射写法） |
| `mentionExtraTerms` | `[]` | M1：额外裸词条（仅单团队命中时生效） |
| `mentionRenderBody` | `true` | M1：注入块是否附带技能全文 |
| `wikiEnabled` | `true` | M3：专家回合总结写入 LLM Wiki 开关 |
| `wikiPath` | `wiki.md` | M3：落盘路径（裸相对名锚定到 `<dshHome>/experts/` 下） |
| `wikiModel` | `follow` | M3：`follow` 跟随会话模型，或钉死 `provider/model` |
| `wikiMaxTokens` | `600` | M3：总结请求的最大输出 token |
| `wikiRedactPatterns` | `[]` | M3：追加脱敏正则（内置身份证/手机号/卡号/凭据赋值） |
| `wikiMaxTranscriptChars` | `16000` | M3：送入总结 prompt 的转写截断 |
| `wikiTimeoutMs` | `30000` | M3：单次总结请求超时 |
| `wikiTriggerScope` | `expert-label` | M3：`expert-label`（仅专家派遣回合）或 `any-subagent` |
| `wikiSink` | `file` | P1：M3 写入端目的地。`file`=追加 `wikiPath` 文件；`mnemon`=经外部 mnemon CLI 写入 dsh-mnemon 记忆空间（不落本地文件；CLI 失败 fail loud 只 warn+会话事件，不阻塞主回合） |
| `wikiMemoryStore` | （`wikiSink=mnemon` 时必填） | P1：目标记忆空间的 store id（dsh-mnemon GUI「记忆空间」创建；库不存在时 CLI 首次写入自动建库；id 只接受 ASCII slug，中文名实测被拒） |
| `wikiMemoryBin` | `mnemon` | P1：mnemon 可执行名或绝对路径（GUI 环境 PATH 不含安装目录时用绝对路径） |
| `wikiMemoryDataDir` | （不设置） | P1：mnemon 基础数据目录（注意 CLI 自行追加 `data/`；不设置走 CLI 默认 `~/.mnemon`）。指向别处时新空间不会出现在 dsh-mnemon 面板——它只扫自己的 dataDir |
| `wikiReadEnabled` | `true` | 读取端开关：false 时模板指示模型忽略 wiki，且 M4 闸门硬拦截专家树内的读路径——file sink 拦 wiki 文件读取，`wikiSink=mnemon` 拦五个 mnemon 召回类工具（见 M3 节 P2 条） |
| `collectorEnabled` | `false` | M10：知识库采集开关（要求 `wikiSink=mnemon`，否则 fail loud）。true 时技能 body 注入 COLLECTOR_POLICY——lead 每个新任务首回合惰性派遣一个后台 collector 子会话，把知识库 13 文件夹的总结缓存进 kb 空间（水位线+保护窗 2 周+重采窗兜修订；周报每周五上传节奏）。M12 起为 volatile 活键：专家团面板运维行可直接开关，写后下一次装配即生效，无需重启。**随包部署默认关**（2026-12-21 拍板由默认开改为默认关）：cordis.patch.yml 仅在环境变量 `DSH_EXPERTS_COLLECTOR=1` 时注入 true（与 schema 默认 `false` 对齐；开启也可走面板运维行活键） |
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

零运行时依赖、零 devDependencies；Node ≥18；plain ESM JavaScript 无构建步骤。工程约定见 [CLAUDE.md](CLAUDE.md)（宪法：每条约定都标注"违反时什么会红"）。

内网续开发交接（功能清单 / 未完成任务 / 开工顺序）见 [docs/HANDOVER.md](docs/HANDOVER.md)。

## 运维路径

- **插件没生效/团队没出现**：dsh 控制台日志看 `skills.registerProvider` 相关错误；最常见原因是某个团队 `team.json` 校验失败——错误消息自带文件路径与字段，修掉即可；或跑 `scripts/validate-team.mjs <目录>` 离线定位。
- **改了团队没生效**：M5-1 起默认热更新（`DSH_EXPERTS_TEAM_WATCH=0` 会关掉它）。仍不生效时先看插件日志有无 `team watch unavailable`（降级为轮询，最长延迟 = 轮询间隔），再确认目录落在某个发现根内、`team.json` 校验通过。
- **专家派遣失败**：看 lead 的调度记录；无 subagent 或 report 工具时必须明确标记团队运行时不可用，不得伪装成专家已经工作。
- **确定性排查**：`list()`/`get()` 的行为由 `src/teams.js` 覆盖测试锁定（层级、rank、契约形状）。
- **wiki 没写**：确认该回合确实派遣了专家（`subagent` 的 `description` 以 `<团队名> lead`/`expert:` 开头）；再查会话事件 `plugin:dsh-experts/wiki` 的 outcome（`skipped-no-model` / `rejected-redaction` / `failed` / `written`）。
- **知识通道不可用**：专家报告 blockers 出现「知识库通道不可用」时，检查 `team.json` 的 `knowledge.mcp.server` 与宿主 MCP 配置的服务器名一致；MCP deny 查会话事件 `plugin:dsh-experts/egress`（detail 含 `MCP server`）。
- **collector 上报 `KB_SPACE_MISSING`**：kb 空间不在该子会话的固定源里——通常是**首用轮**（主会话本轮才建好，本轮读不到，属正常），或空间停用 / 宿主 `writeEnabled=false`（报 `dsh-mnemon is configured read-only`）。处置顺序：让用户再发一条消息、下一轮重派 → 仍不通就在记忆面板确认该空间已启用且「存储正常」→ 显示「存储异常」按上节排查表查 `dataDir`（网络盘 / uid / 满盘 / CLI 版本）。绝不在采集子会话里自建空间。
- **主会话自检上报 `KB_SPACE_PROVISION_FAILED`**（2026-12-22 新增）：空间 create 回执成功但哨兵写不进，多半是「目录建了、`mnemon.db` 没建出来」（面板显示「存储异常」）或 `dataDir` 不可写。本轮终止采集派遣，按上节排查表定位；不 fallback 到 bash、不直写 `~/.mnemon`。
- **collector 上报 `KB_STATE_UNWRITABLE`**（2026-12-22 起分两种，别混）：**(a) 读侧不通**——手册第（1）步的 scoped `mnemon_recall` 探活被拒，回执含 `outside pinned Source view` 或 `switched on after this turn began`。这说明空间存在（甚至已启用）但**本轮的 Memory View 不含它**——固定源按轮钉住，本轮新建/刚启用的空间本轮读不到，子会话沿用父会话当轮 pin。此时 collector **一条都不写**（写通道不受这道门控，只写不读会造成状态与缓存条目堆积且再也更新不了）。处置：让用户再发一条消息、**下一轮重派即可**（同会话隔轮实测 recall/forget 恢复，无需新会话、无需重启宿主）；隔轮仍不通才在面板确认空间已启用且「存储正常」，最后才考虑重启宿主。**(b) 写侧失败**——`experts-kb-state` 未启用 / `remember` 本身报错（含 `dsh-mnemon is configured read-only`）。此时缓存条目照常入库，只是下次派遣要按库内条目重建水位线（首轮近似全量枚举）。两种情形都可先 `node scripts/provision-mnemon-space.mjs --check experts-kb-state` 离线核对库在不在；改空间名则配 `collectorStateStore` 后由主会话自检重建。

## 已知问题（v0.1）

- 每次 `list()` 全量重扫并重校验所有团队（无缓存）；团队数量上千时目录刷新开销可观。
- `develop` 模板（patch 化输出 + 绿灯门禁 + 人工 PR）在路线图上；已交付 `review` 与 `advice` 两种工作流。
- 未扫描 `.agents` 系根目录（`.dsh` 覆盖项目与用户两层）。
- `modelHint` 只是模板提示，不强制路由模型（`expertRoster` 已带该字段供审计，偏差审计器进行中，见下一条）。
- `FINDINGS_SCHEMA` 使用保守 JSON Schema 子集，当前作为 specialist prompt 的文本协议，不是每次 subagent 调用的结构化输出参数。
- 一个坏团队（且无低 rank 同名遮蔽）会让本提供方整体报错（fail loud 设计）；修复该团队即恢复。
- M3 总结跟随会话模型（`wikiModel: follow`）；headless 一次性会话在回合结束即拆 LLM 时，总结会被超时/中断保护为 failed 事件，主回合无感（生产 TUI 长会话不受影响）。
- M4 外发门控按工具名匹配，不拦截 shell 内网络命令（`bash curl`），也不做沙箱级强制；M6 起可配 `egressMcpAllowServers` 收紧 MCP 面。见「M4：外发门控」的 v1 边界。
- M6 知识通道不校验服务器是否真的装载：插件不枚举宿主 MCP 配置（无公开接口），服务器名写错时由专家按模板把「知识库通道不可用」写进 blockers，引擎不猜。
- M5-2 modelHint 强制路由做不到（seam 上限）：harness 侧 `subagent` 的 provider/model 参数仅在 host 开启 `modelSelection`（默认 false）时进入 schema，且 pre-execute 契约明文禁止改写工具入参（docs/seams.md §10 S6）。插件侧路径＝模板层显式传参要求 + `subagent/descriptor` 事后一致性审计：① `metadata.expertRoster` 增量携带 `modelHint` 已交付（`3505d2d`），② `src/modelhint.js` 审计器已接入共享 `session/event` 分发器（`modelHintAuditEnabled` 默认 true，env `DSH_EXPERTS_MODEL_HINT_AUDIT=0` 关闭），偏差只告警不阻断。M5-1 热更新与 M5-3 @ 冲突仲裁已交付。
- CI 证据缺口：本 fork（`chengjian0924/dsh-experts-infra`）最近一次 Actions run 停在 2026-08-16，近期提交无对应 run（矩阵为双 OS × Node 18/20/22）。当前回归网只有本地 `npm test`（2026-12-16 实测 198 例全绿）。

## License

MIT
