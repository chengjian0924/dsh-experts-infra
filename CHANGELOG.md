# Changelog

## Unreleased

- 变更：三个记忆空间统一加插件前缀 —— `chat-digest` → `experts-wiki`、`kb-digest` → `experts-kb`、
  `kb-state` → `experts-kb-state`（`src/config.js` 三常量、`cordis.patch.yml` 默认值、`client.js`、
  `tests/*`、README/HANDOVER/TEAM.md/director.md 同步）。旧名是通用词，内网记忆面板里人人可见，撞名即误认领别人的库。
  旧库数据的迁移办法写在 README P4（`mnemon store export` → 建新空间 → `import`）；`CHANGELOG.md`、
  `docs/seams.md`、`njcb-expert-docs/` 属历史现场，保留旧名不改。
- 变更：**空间从"部署期人工预建"改为"运行期·主会话首用自建"**（取代同日早先的部署期方案，起因是内网实况：
  预建后部署人仍反复踩"面板里找不到/子会话报不在可用清单"）。技能文本在采集步骤之前插入 `空间就绪自检`：
  `mnemon_memory_bodies` 按 name 查（该工具不受固定源限制，是唯一身份权威）→ 命中即复用其真实 id、`active:false`
  就补 `mnemon_memory_body_update(..., active:true)` → 目录里没有才 `mnemon_memory_body_create`（provider 取回执
  `persistenceStrategy` 钉定者）→ **创建回执不等于可用**，再写一条 `空间就绪：<name>：<ISO>` 哨兵验库，写不进上报
  `KB_SPACE_PROVISION_FAILED` 并本轮终止。根因：工具建的库目录名是 UUID、CLI 建的是 slug，两套库互不可见，
  让部署人猜哪条通道只会批量制造残废空间。`scripts/provision-mnemon-space.mjs` 降级为离线兜底与体检（`--check`）。
- 修复/更正：**固定源（Memory View）是按轮钉住，不是按会话**（同日早先台账记成"本会话内启用永不生效"，系把
  委派子会话的行为误外推，已撤回）。探针取证：同轮 create+remember 成功、同轮 recall/forget 被拒
  （`outside pinned Source view`），**同会话再发一句**即 recall 命中 + forget `forgotten`（无需新开会话或重启宿主）；
  而委派子会话沿用父会话建委派时的 pin，同会话连推 3 轮仍拒 ⇒ 新增文本约束 `本轮新建即本轮不采`。collector 手册
  第（10）步的处置指引随之从"新开一个会话"改为"主会话隔轮重派即可（修复发生在主会话侧）"，手册里"禁止在子会话
  新建空间"的理由改写为门控本身（此前给的是错误的会话级解释）。
- 新增：面板运维行提示、README P4 症状表补两条内网实况判据 —— 面板「存储异常」徽标 = 探针 `mnemon status` 失败
  （`dsh-mnemon-source-memory-spaces` 词典 `overview.storageUnhealthy`），且宿主发现逻辑跳过没有 `mnemon.db` 的目录
  （`existsSync(join(storeDir, "mnemon.db"))`）⇒「有目录无库文件」不是中间态；内网嵌入模型常不可用（`remember`
  回执带 `unembedded`）⇒ 手册全部 `mnemon_recall` 加 `mode:"keyword"` 兜底。
- 新增：面板专家提示词覆盖**可见且可逆**（2026-12-22 用户报障：改过卡片后再编辑 `experts/*.md` 文件，面板与派遣仍永远是面板版且无任何提示）。
  遮蔽本身是有意设计（随包文件升级会冲掉定制，teamEdits 是唯一定制通道），坏在①无恢复入口②静默。现在
  `src/overlay.js` 把被覆盖的专家记入生效清单 `overriddenExperts`，经 `src/teams.js` 的 expertRoster 与
  `src/web.js` 载荷逐条透传 `overridden: true`；面板在被覆盖专家的网格行、详情卡与弹窗头各挂「提示词已覆盖」chip，
  弹窗内加遮蔽说明并在页脚左挂「恢复文件卡」按钮。恢复走新纯函数 `removeExpertEdit`：只删该专家的 card 条目，
  同团队的 whenToUse 等其余覆盖与 peers 条目原样保留；条目删到只剩 `{team}` 时整体移除（否则载荷 `edited`
  旗标被空条目永久点亮）。恢复即写 `teamEdits`，经 fiber.resolveConfig 热生效，无需重启。
- 修复：collector 在子会话里「写得进、读不到、删不掉」的残废态（2026-12-22 内网报障的第二层根因，本机端到端取证）。
  文件通道那条（子会话沙箱写不了 `~/.dsh`/`~/.mnemon`，danger-full-access 不转交记忆工具）已由同日早先提交改为
  部署期 `scripts/provision-mnemon-space.mjs` 预建（**同日再推翻**：改为运行期·主会话首用自建，见上面「变更」条）；
  本轮探测新空间 `kb-state` 时暴露出**第二道门**：宿主的 Memory View 钉住读侧。当日先误记为"在根会话开席时钉死、
  本会话内启用永不生效"，同日三次取证更正为**按轮**：根会话每轮 `beginTurn` 重组（隔轮即追认），委派子会话每轮
  `pinTurn(delegation.viewId)` 继承父建委派时的 pin（跨轮恒不追认）——子会话继承父 pin 那半从一开始就是对的
  （`dsh-mnemon/lib/index.js:16813/16822/16831/7781`，
  `installChild`→`delegatedMemoryFor`→`pinTurn(delegation.viewId)`；只有 `:7440 beginTurn` 重组），故子会话自己
  `mnemon_memory_body_update(active:true)` 即使回执 `committed` 也**对本会话及其全部子会话永不生效**——实测跨
  3 个真新轮、5 次调用同错 `Recall requested a Memory Space outside pinned Source view:5c96b26b…`，且根会话与
  子会话看到同一个 hash。更关键的是这道门**只拦读删不拦写**：同轮 `mnemon_remember` 当场 `added`；
  `mnemon_forget` 那句 `…was switched on after this turn began…` 出自 `dsh-mnemon-source-memory-spaces/lib/index.js:3825-3834`
  `outsideView()` 的**排除法兜底分支**（不是诊断，本例启用时刻早于会话创建）。落地：`src/compose.js` 手册第（1）步
  把 scoped `mnemon_recall` 兼作**读侧探活**（状态空间 + 缓存空间各一次），任一不通即整轮**一条都不写**并上报
  `KB_STATE_UNWRITABLE` 附处置指引「面板启用 → 新开一个会话（新派子会话无用）→ 再派遣，必要时重启宿主」；
  第（10）步把上报拆成 (a) 读侧不通（不写）与 (b) 写侧失败（缓存照常入库）两种语义。同口径改写文档与提示：
  CLAUDE.md 台账行新增「第二道门」并**修正**先前记述（原写「同轮新建/新启用的空间该轮不可写、下一轮重发即
  `forgotten`」——仅对根会话成立，对子会话为假）、README「mnemon 记忆空间接入的实测边界」+ 配置表 + 已知问题、
  docs/HANDOVER.md 部署清单第 5/6 步（明确顺序不能反）、`scripts/provision-mnemon-space.mjs` 尾部第三步、
  docs/seams.md 新增 §20b（含被推翻的两条外延与探针残骸的 CLI 清理记录）。回归防线：`tests/compose.test.js`
  补 5 条断言（探活文案、`一条都不写`、处置指引、禁止「下一轮重发」话术）。探针条目已清（`status:"deleted"`，
  `search` 空）。全套 409 例绿。**未取证**：新开的根会话是否即通（按 `beginTurn` 代码读来应通）、UUID 空间是否
  同受门控（每轮 recall 预算 2 次，探针未及）——随内网复采收口。

- 修复：面板采集开关「可点但无反应」的三层遗留根因（2026-12-22 本机逐层取证；门控读错源
  那层已另行提交）。①探针 `await remote.pluginInventory.list()` 无超时无 catch——挂起即
  静默卡死（连 finally 都不执行、开关永久 disabled），现加 3s 超时与 catch，且所有拒绝分支
  带 `诊断：<原因>` 后缀上屏（m02367 教训：只说「无法核验」仍是半静默）；②client 模块
  `inject` 只声明顶层 `'remote'`，宿主严格代理读 `ctx.remote.pluginInventory` 抛
  `cannot get property "remote.pluginInventory" without inject`（m02412 命中原文），补
  `'remote.pluginInventory'` 完整路径声明（宿主插件管理页 bundle 同形声明）；③`list()`
  实际返回 **ConnectionRpcResult 信封** `{ok:true,value}|{ok:false,error:{code,message,details}}`，
  探针按裸 `{entries}` 解析恒「回执缺 entries」（m02475 命中原文），改为解包判 `ok`，
  ok:false 把 `[code] message` 原文透传弹框。假形同步改信封形并补两条防回归用例
  （ok:false 带码文、裸快照旧形必须拒判）；strictCtx 代理升级为按 `remote.<ns>` 路径放行。
  接点台账 S15 两处错误记述修正（上轮「list() 返回快照本体」即本次事故源头）。
  用户实测开/关正常，`collectorEnabled: true` 已落 cordis.patch.yml。全套 408 例绿。
- 变更：collector 采集状态从**文件**改为 `kb-state` 空间里的**一条全局记忆**（2026-12-22 同日二次拍板；
  用户否掉上一条里刚落地的「工作区相对路径」方案：那样水位线随项目走，「用户换了工作目录，又要重来
  一轮」）。配置面：新增 `collectorStateStore`（默认 `kb-state`，常量 `src/config.js:31`），
  `collectorStatePath` **退役**——残留该键在 unknown-key 泛化报错之前单独 fail loud 报迁移键名；
  `src/paths.js` 删 `DEFAULT_COLLECTOR_STATE_PATH`，随之无调用者的 `inlineSafePath` 一并删除。
  手册面（`src/compose.js` collectorPolicy）：（1）自限流与（10）状态回写改成 `mnemon_recall` 按关键词
  `state:kb-collector` 读、`mnemon_remember` 写、写完 forget 旧状态条目（记忆工具不过文件沙箱，正是
  上一条取证里那条通道的正面用法）；（6）缓存条目正文首行强制 `源：<源文件名>`，（7）更新闭环改为
  按该身份从库内反查 id——状态因此不再存「文件→id」映射，体积压进单条 8000 字节上限，且状态与库内
  不一致时以库内为准（自愈，旧文件态一旦错位即永久丢账）。`KB_STATE_UNWRITABLE` 语义从「写不进文件」
  改为「状态通道不可用」，上报仍不静默。读侧 `kbReadPolicy()` 新增一段：状态空间**不是知识源**，
  召回命中即忽略、不得向用户转述（它与业务缓存同样被钉进 Memory View）。写状态的仍是 collector 子会话，
  引擎只渲染文本——宪法红线 4「引擎只读」未松动。`scripts/provision-mnemon-space.mjs` 不带参数即预建
  默认三空间（chat-digest / kb-digest / kb-state）。全套 409 例绿（config 用例改写并拆出「退役键」用例、compose 断言改写加读侧豁免断言）。
  本机已实跑部署步骤并验证状态载体：`node scripts/provision-mnemon-space.mjs` 建出 chat-digest / kb-digest /
  kb-state 三库；`mnemon remember --store kb-state --tags state:kb-collector` → `action:"added"`，
  `mnemon search --store kb-state` 命中（score 1），`mnemon forget --store kb-state` → `status:"deleted"`
  且检索立即排除（探针 id `9fb931a1-…`，已清理，库里不留假水位线）。顺带取到一条 CLI 寻址坑：
  **不带 `--store` 的 `mnemon forget` 按活动空间解析**，跨空间 id 假报 `not found or already deleted`
  ——手册（7）已要求工具侧 forget 显式带 `memoryBodyId`，CLAUDE.md 台账同步。**仍未验证**：kb-state 经
  面板启用后 collector 子会话用 `mnemon_*` 工具读写该空间的完整一轮（需面板开关 + 新开会话，见 README P4）。
- 修复：内网部署 collector 报「记忆空间新建目录权限问题」（2026-12-22 内网报障 + 本机取证）。
  根因两条，都出在把「写宿主文件」当成子会话能做的事：①旧采集手册在 mnemon 工具缺席时回退
  「bash 跑 `mnemon` CLI」，而子会话文件工具受 DSH file policy（默认 workspace-write）约束，
  写 `~/.mnemon`、`~/.dsh` 恒 `Operation not permitted`（本机同型复现：
  `mnemon store create zz-sbx-probe` → `create data dir: mkdir …: operation not permitted`）；
  ②状态文件默认路径 `<dshHome>/experts/collector/kb-state.json` 同样在沙箱外，水位线与自限流失效。
  对照实验证明记忆工具**不受**该沙箱约束（subagent 内 `mnemon_memory_body_create` → created、
  `mnemon_remember` → added），但它走的是宿主插件进程的 CLI 委派，且 `dsh-mnemon/lib/index.js:13652`
  的 `coordinator.write()` 恒 `delegate()` 起自己的写子代理——单次申请的 danger-full-access
  既不转交记忆工具、也不转交它的子代理。落地：空间**预建移出运行期**
  （新 `scripts/provision-mnemon-space.mjs`，终端执行，`--check/--dry-run/--json`，ASCII slug 硬校验）；
  `collectorPolicy()` 手册改工具专用并显式禁建空间/禁 bash 写 HOME，缺失上报 `KB_SPACE_MISSING`，
  写不进上报 `KB_STATE_UNWRITABLE`（附完整 JSON）；`collectorStatePath` 默认改工作区相对路径
  `.dsh/experts/collector/kb-state.json`（`src/paths.js:47`）。另取证一条部署硬约束：同轮新建/新启用的
  空间在开席那一轮不可写（`mnemon_forget` 原文 `…was switched on after this turn began, so this
  turn's View does not read it`）→ 预建启用后必须**新开会话**再触发采集。
  文档：CLAUDE.md 接点台账新增「会话文件沙箱 × mnemon 记忆工具」、docs/seams.md §20 S18、
  README 新小节与两条运维码、COLLECTOR-DESIGN 拍板补行。全套 406 例绿（compose +1 例、config 断言改写）。
- 修复：`wikiSink=mnemon` 两处静默缺陷（2026-12-21 本地端到端实测取证，mnemon v0.2.15）。
  ①**字节上限**：`mnemon remember` 的 "max 8000" 实测计的是 **UTF-8 字节**不是字符
  （边界 7983B 通过 / 8103B 被拒；8100 个汉字报 `content too long (24300 chars, max 8000)`），
  中文真实容量 ≈2600 字，而引擎此前零预检——`wikiMaxTokens` 一调高，整条纪要就被 CLI 拒收，
  只落 `MNEMON_WRITE_FAILED`，知识静默丢失。现 `src/memory.js` 新增 `chunkContent()`（整行贪心
  装箱、超长行按码点硬切、`chunks.join('') === content` 无损、绝不切代理对）+ 续片前缀
  `[续 i/n]` + `buildRememberArgs` 字节 pre-flight；分片超 8 片在 spawn 前 fail loud 新码
  `MNEMON_CONTENT_OVERFLOW`（提示调低 `wikiMaxTokens`），多片回执折叠为 `{action, ids, id, chunks}`。
  真机验证：18267 字节纪要 → 3 片全部入库，`mnemon search` 三条命中且续片标记可见。
  ②**幽灵 id**：逐字重复的 `skipped` 回执带的 `id` 在库内查不到（可解析的是 `replaced_id`），
  而 `src/wiki.js` 原先无条件记 `receipt.id`，会话事件里的 id 有相当概率指向不存在的条目。
  新增 `receiptInsightId()` 统一取值（added→`id` / skipped→`replaced_id` / 分片→`ids[0]`），
  记录另带 `memoryChunks`。
  回归：memory +11 例（分片无损、代理对、安全阀零 spawn、字节口径）、wiki +2 例（幽灵 id、
  超限分片端到端）；`tests/guard.test.js` 的 `CODE_SHAPE` 认 `*_OVERFLOW`。README 新增
  「mnemon 记忆空间接入的实测边界」小节（首次写入自动建库、dataDir 必须对齐、新空间不自动
  激活且当前会话 View 开席钉死、8000 字节口径与分片行为、无向量按词法检索规划）。全套 405 例绿。
- 修复：面板 kb-digest 采集开关在真实宿主上恒灰（M12.1 门控读错源，2026-12-21 用户
  「这个开关一直都是灰色的，无法开启」）。根因是宿主 settings 快照的 `value` 经
  `volatileForm` + `projectForm` 双投影（dsh-settings asar 实码，JSDoc 原文 "Project
  only schema-declared fields, excluding ordinary configuration"）——**只有 volatile 键
  会进快照**，静态的 `wikiSink` 永远不在 `snapshot.value` 里，而 OpsBar 的
  `sinkReady` 恰好用 `snapshot?.value?.wikiSink === 'mnemon'` 门控，故恒 false。测试
  之所以全绿：panelform 假形直接把 wikiSink 塞进快照值，构造了宿主从不发送的形状。
  修复走「服务端回显有效配置」：`src/web.js` serializeTeams 顶层新增
  `wikiSink: resolved.wikiSink`（引擎 resolved 是唯一权威，config.js liveCollectorEnabled
  侧复检不变），client.js 改 `sinkReady: data.wikiSink === 'mnemon'`——载荷缺键按未
  就绪处理（fail-closed，旧服务端不误开）。`collectorOn` 仍读快照（collectorEnabled 是
  volatile 活键，写回反馈通道本来就对）。回归防线双向前移：basePayload 携
  wikiSink=mnemon、假形快照恢复宿主形状（仅四 volatile 键），新增「M12 sink gate reads
  the payload, never the snapshot」——宿主形快照+载荷 mnemon 必须可写，快照谎报而
  载荷缺键必须仍置灰。台账/文档同步：CLAUDE.md S13 行 + docs/seams.md §16 新小节 +
  README 运维行措辞。web 路由载荷形状是插件自家契约（client 与 tests 同仓），加键
  无兼容负担；mention-menu 载荷不动。
- CI 新增 `package` job 产离线包（2026-12-21 用户「能用 github 构建 npm 包么」）：零依赖插件的「构建」即
  `npm pack`，故 `needs: test` 后跑 smoke + pack，产 `dsh-experts-<ver>.tgz` + `.sha256`——每次 master push
  挂 Actions artifact（`bundle`，保留 90 天），打 `v*` tag 额外挂到 GitHub Release 资产（`gh release
  upload --clobber`，幂等重跑安全），并硬校 tag 名 == `package.json version`（不一致直接红，防发错版）。
  `on.push` 补 `tags: ['v*']`（原先只有 branches，tag 推送根本不触发 CI）。包内容清单写进 step summary，
  内网侧拷包后 `sha256sum -c` 验完整性。npm 发布（npmjs / GPR）**未做**：内网不可达公共 registry，需先确认
  是否有私服镜像，再决定是否立项。
- 主面板宽屏留白修复（2026-12-21 内网实拍 m00080「左侧栏打开，界面左右两侧有空隙」）：`SHELL`
  原为 `maxWidth:920` 居中列（content-box，实际内容宽 920），1920 屏 + 侧栏展开时主区约 1645px，
  两侧各空 360px。改流式铺满 `{width:'100%', maxWidth:1680, margin:'0 auto', padding:'0 24px 40px',
  boxSizing:'border-box'}`——主区不足 1680 时零留白，超宽屏仍保留可读上限。配套：`TEAM_GRID` 由
  固定 `repeat(2,…)` 改 `repeat(auto-fill, minmax(min(420px,100%),1fr))`，920 内容宽下仍是两列
  （2026-12-18「一行两列」拍板不变），宽屏自动到三列；专家卡 `GRID` 的 `auto-fill minmax(290px,1fr)`
  在 1597 内容宽下由 3 列增至 5 列。宿主插件页自身是 960 居中（`dsh-client-ui-plugin-manager`
  `.w6M7KW_page>*{max-width:960px}`），本页是卡片工作台不是表单页，铺满更贴用途。
- 视觉 spike `docs/spikes/panel-preview.html` 追平 M12 客户端：ctx 桩补 `get(name)`（面板现用
  `ctx.get('inputTriggers')` / `ctx.get('pluginNavigation')` 惰性探测，桩缺失时 `apply()` 直接抛
  TypeError、预览面静默留白），并把 `boot()` 改为 `.catch` 写错误进预览面（宪法 2 fail loud）。
- `scripts/smoke.mjs` 修 Windows 加载崩溃（CI #45/#46 的 windows-latest 三步全红根因）：模块路径用 `join(root, spec)` 拼成裸绝对路径直接喂 `import()`，Windows 下 Node 默认 ESM loader 把它当 URL 解析出协议 `d:` → `ERR_UNSUPPORTED_ESM_URL_SCHEME: On Windows, absolute paths must be valid file:// URLs`。改走 `pathToFileURL(...).href`（新增 `mod(spec)` 收口两处调用点）。ubuntu 三个 Node 档一直绿，故该缺陷只在双 OS 矩阵里暴露；tests/ 内三处 `import(url)` 早已用 `MODULE_PATH.href`（见其注释里的双倍盘符教训），无同类隐患。
- 面板详情弹窗改用宿主 Modal 的 `headless` 形态承载自定义标题行（图标 + 团队名 + 角色徽标），不再向 `title: string` 契约传 JSX（aria-label 会被字符串化成 "[object Object]"）；关闭钮接管 headless 下隐藏的原生关闭位，Escape/外点关闭仍归原语（tests/panelform.test.js 断 headless 契约，S14 收口）。
- S17 会话记录通道事故修复：wiki 追踪器旧代码以裸 `session.append` 写 `plugin:dsh-experts/wiki` 事件——存储契约的事件词汇表是**封闭**的，未知类型且信封无 `ignorable:true` 会让整条会话对严格读取方永久拒载（用户症状：会话「历史加载失败」/「没有可显示的消息」）。新增 `src/record.js`（`createRecordChannel`：宿主 `appendPluginRecord` 通道 + `services.recordSink` 测试缝 + 通道不可用时单次如实 warn + microtask 延迟避开发布期重入守卫），wiki / egress / modelhint 三个模块的记录统一走它；`plugin:dsh-experts` 字面量与裸 `session.append` 由 guard 锁死在 record.js；新增 `scripts/smoke.mjs` 全模块加载冒烟并入 CI（此前 `src/` 新文件在 node --test 之外无人 import，e2e 的 recordSink seam 恰好掩盖过模块缺失）。
- 新增 `scripts/repair-plugin-records.mjs` 存量装修 CLI（默认 dry-run，`--apply` 写入，`--force` 越 live 守卫）：给历史会话日志中未标记的 `plugin:dsh-experts/*` 记录补 `ignorable:true`（JSON 级改写信封，不动正文/seq；120s 内被写过的文件视为 app 正持有而跳过）。注意会话日志是**多帧拼接 zstd**，必须用 zstd CLI 解压——Node `zlib.zstdDecompressSync` 只解第一帧，会把 900+ 行日志读成 2 行。

- collector 门控弹框「前往插件管理」跳转入口（M12.2，2026-12-21 用户拍板**跳转式**：不在本插件
  复刻安装，复用插件管理自己的安装/启用流程）：missing / disabled / unknown 三种门控弹框的
  footer 各加一个主按钮，点击关闭弹框并 `pluginNavigation.openBundle('dsh-mnemon')` 跳到插件
  管理的 bundle 页（已装直达详情=启用开关所在，未装宿主回落安装列表，其 Discover 页即插件市场
  安装入口——市场的 install 走的就是管理页的 installBundle 全家桶：检查/进度/构建审批/装后同步，
  本插件零安装调用）。`pluginNavigation` 是插件管理页 `ctx.reflect.provide` 的**客户端服务**
  （接点 S16），本模块用 `ctx.get('pluginNavigation')` 惰性探测、**不进 inject 声明**——旧宿主
  没有该服务时按钮整段缺席（如实降级，绝不渲染点了没反应的死控件）。回归：tests/panelform.test.js
  新增 2 例（点击=openBundle('dsh-mnemon')+关弹框+零写入；无服务=无 footer）。
- collectorEnabled 面板开启门控（M12.1，2026-12-21 用户「运维行的缓存采集开关，要开启需要
  wikiSink=mnemon；还要检测 dsh-mnemon 插件——没有安装就弹框提示先安装」）：面板 OpsBar 打开采集开关前，
  经 `remote.pluginInventory.list()` 实查 Loader 插件清单（接点 S15，与插件管理页同源）——
  `dsh-mnemon` 条目缺失 → 弹框「需要 dsh-mnemon 插件」提示先到插件管理安装；已装未启用 → 提示启用；
  清单不可查（无 remote/无命名空间/list 抛错）→ 如实弹「无法确认」，三种拒绝路径都**不写入任何配置**
  （fail loud 红线 2：面板绝不伪装检测通过）。关闭方向不依赖插件，直写不探测。探测在途开关置灰
  （probing），防连点。package.json `dsh.client.inject` 新增 `@deepseek-ai/dsh-api-remotes`；
  模块 inject 声明 `'remote'`（顶层服务），pluginInventory 子命名空间保持**惰性读**——旧宿主无该
  gateway 时面板照常渲染，只是开启会被「无法确认」挡下，不会整个面板失联。回归：
  tests/panelform.test.js「M12.1 collector-on plugin gate」6 例（ready 放行 / 未装 / 停用 /
  无命名空间 / list 抛错 / 关闭直写 / 在途置灰 / 路径安装）。README 运维行段同步。
- 宿主兼容窗口（用户目标 2026-12-21：兼容 dsh 0.2.2-rc.5 与 0.2.3-alpha 线）：GitHub 源码对比
  tag `dsh-v0.2.2-rc.5` / `dsh-v0.2.3-alpha.4` 证实 `@deepseek-ai/dsh-client-ui-primitives` 的
  **`./client` 浏览器模块仅 0.2.3+ 暴露**（rc5 无 `dsh.client`、exports 无此入口，工厂 require 抛
  `no registered package factory`；引擎 cordis resolver 虽支持 `pkg/子路径` 但客户端 ModuleLoader
  注册表仅收 `dsh.client` 声明的包——`dsh-market` 的 `client: undefined` 正是「0.2.2 时代无浏览器
  模块」的旁证），`IconAgentsOutlineMedium` 更是仅 0.3.0 有（0.2.3 同语义图标为
  `IconAgentPresetOutlineMedium`）。client.js 收口三层：①顶层裸 require 包 try/catch → `HOST_UI`
  布尔（Menu+Modal 同真才置真）；②团队人形图标走 `TeamIcon` 版本阶梯（0.3.0 名 → 0.2.3 名 →
  内联 `TeamGlyphInline` SVG，三处调用点收敛）；③`HOST_UI` 为假时 main 槽渲染 `DegradedPanel`
  提示页（升级即自动恢复），composer 专家按钮整段不注入——**不渲染点了没反应的死控件**（fail
  loud 红线在 UI 侧的形态）。@ 提及源与侧栏入口纯走宿主自绘下拉/内联 svg，不受门控，旧宿主照常
  可用。接点台账 S12 行与 docs/seams.md §15 同步固化版本窗口。回归：tests/composerbutton.test.js
  新增 2 例（hostPrimitives=false 模拟 0.2.2 装载：chip 缺席 + 降级页 + Menu 原语零接触；静态防线
  锁 try 内 require、禁裸解构、禁裸 `h(IconAgentsOutlineMedium` 复发）。npm test 393/393。

- collectorEnabled 随包默认关闭（2026-12-21 用户「collectorEnabled 随包默认关闭」）：`cordis.patch.yml`
  由 `process.env.DSH_EXPERTS_COLLECTOR !== '0'`（随包默认开、`=0` 回滚）改为 `=== '1'`——随包默认关，
  与 schema 默认 `false` 对齐；开启通道为环境变量 `DSH_EXPERTS_COLLECTOR=1` 或面板运维行活键（M12）。
  装机 `~/.dsh/profiles/desktop/cordis.patch.yml` 的 dsh-experts 段实测从未写过该键（行为一直是默认关，
  本次仅是随包示例与装机现状对齐，无需重启）。README 配置表同步；上文 M10 条目（2026-12-18「collector
  默认启用」）为历史记述不改写，以本条为准。

- 遮蔽排雷（2026-12-19 用户「为什么专家卡片中还是负责人」）：desktop profile
  `~/.dsh/profiles/desktop/cordis.patch.yml` 的 `teamEdits` 里存有一条改名前保存的
  director 旧人设卡 overlay，面板 payload 以 overlay 优先，遮蔽了仓库 `director.md`
  的「总经理」改名。已删除该 experts 卡块（保留同条目的 whenToUse 编辑），改前备份
  `cordis.patch.yml.bak-m12`；需重启 dsh 生效（settings 服务内存快照可能回写旧值）。
  教训：**面板保存过人设卡的团队，仓库 md 改名不会传导到 overlay**——后续改名需同步
  检查 settings 覆盖层。

- M11 面板卡片与编辑弹窗改版（2026-12-18 用户三连要求）：专家团卡片加高
  （`TEAM_ROW_MIN_HEIGHT=138`，描述恢复全文两行 clamp + hover 兜底，底栏 `marginTop:auto`
  对齐等高行）；「编辑团队」弹窗删除逐专家人设卡 textarea 组，改为团队成员分点列表
  （每人一行：标题 + `oneSentence` 简述），团队级只写 description/whenToUse；
  专家卡底栏「查看团队」改「编辑专家」（只读态保留查看团队），新 `renderExpertEditModal`
  上半为简介（团队/角色/modelHint/停用 chips + 人设正文节选），下半只放该专家的人设卡编辑；
  新增 `upsertExpertEdit()`——按团队条目内 experts 数组按 id 合并写回 `teamEdits`，
  修复旧整组覆盖会丢同队其他专家已存编辑的隐患。词典 zh/en 各 +5 键。
  测试 `tests/panelform.test.js`：专家弹窗 2 例（分区/单人范围/不变保存零写入/合并保留同侪），
  校验门（cardFence/cardBytes）迁至专家弹窗路径，全量 368 绿。
  同日 follow-up（用户截图圈红）：专家弹窗删「该专家配置」标题与
  `edit.expertCardHint` 技术提示行（词典 zh/en 各 −2 键），重排版为彩色头像 hero
  （46px 圆盘复用 `ExpertGlyph` 同款配色底盘，lead 1.5px 实边）+ 名字/chips 同行、
  简介段、分隔线、色点人设卡标签、textarea 10→12 行；校验错误显示保留原位。
  同日二次 follow-up（用户截图圈红，「编辑团队」弹窗改版）：弹窗标题改用中文团队名
  （`teamLabel`，英文 id 不再出现）；删除团队描述输入——弹窗只写 whenToUse，
  存量 description 叠加仍生效并继续在详情弹窗展示；成员名单上移到弹窗顶部，
  渲染为两列图标卡（`EDIT_ROSTER_GRID`/`EDIT_ROSTER_CELL`，复用专家卡同款
  `ExpertGlyph` + `AVATAR_BASE` 彩色底盘，lead 加粗描边并挂「负责人」chip，
  每人一句 `oneSentence` 简介）；适用场景输入移到名单下方，标签去掉英文字段名。
  词典 zh/en 各 −1 +1 键（删 `edit.description`，增 `edit.rosterHint`）。
  `tests/panelform.test.js` 编辑弹窗用例同步为单输入 + 图标底盘断言，全量 368 绿。
  同日三次 follow-up（用户要求改段落次序并打通弹窗联动）：「编辑团队」弹窗顶部
  新增只读**团队简介**（description，空则提示未填写；面板仍不提供编辑），
  「适用场景」输入移到简介下方，成员名单退居最底；成员图标卡改为**按钮**，
  点击直接打开该专家的人设卡弹窗（团队草稿在底层保持不丢，保存/取消后回到编辑弹窗），
  `openExpertEdit` 的草稿构造抽为 `buildExpertDraft` 供两路复用。
  词典 zh/en 增 `edit.intro`/`edit.introEmpty`、改写 `edit.rosterHint`。
  `tests/panelform.test.js` 新增弹窗联动用例（层叠/合并写回/取消保底）+ 顺序断言，
  全量 369 绿。
  同日四次 follow-up（用户截图圈红侧栏卡片徽章）：会话框「专家」下拉的专家团行图标
  与左侧栏团队卡统一——`composerTeamRow` 弃用三色 `TeamGlyph` svg，改渲染共享
  `TeamBadgeMark`（蓝青渐变圆角底盘 + 宿主 `IconAgentsOutlineMedium`，行内 20px）；
  `renderTeamBadge` 收敛为该组件的 46px 调用，`TeamGlyph` 删除。
  `tests/panelform.test.js` 两处徽章断言改为按组件名匹配（shim 不展开函数组件），
  `tests/composerbutton.test.js` 团队行新增徽章 + 尺寸断言，全量 369 绿。
  同一提交 `4133684` 实际并入了另一会话的「编辑团队」弹窗团队简介改版（用户要求
  「团队简介也加上图标，跟专家团图标一致，重新排版美观一点」）：`EDIT_INTRO_PANEL`
  描边面板内嵌共享 `TeamBadgeMark`（40px，与侧栏卡片同款渐变徽章）+ 「团队简介」
  标题与只读描述列，简介不再裸标题排印；`tests/panelform.test.js` 增徽章组件与
  段落顺序断言。此处补记说明——并提醒：两个会话不要共用同一工作区改同一批文件，
  未提交改动会被卷进对方的提交。
  同日五次 follow-up（用户：卡片底部改为「查看团队」）：团队卡**主体不再可点**
  （整行 open 按钮与 hover 边框退场，`card.open` 词典键删除）；底栏按钮由
  「编辑团队」改为「查看团队」（`team.view`，zh/en 新增，不受 writable 门控——
  看详情是读操作，只读态同样可用），点击打开团队详情弹窗；编辑入口只保留在详情
  弹窗 footer（原有 writable 门控的「编辑团队」按钮）。
  `tests/panelform.test.js` 新增 `openTeamDetail` 辅助并迁移 14 处点卡流程，
  只读降级用例断言 view 按钮保留，布局用例断言行内无 open 按钮，全量 369 绿。
  同日六次 follow-up（用户截图圈红详情弹窗）：团队详情弹窗**删除「重置本团队编辑」
  按钮及其确认弹窗**——`renderConfirmReset`、`confirmReset` 状态、`resetEdits`/
  `removeTeamEdit` 与 `detail.resetEdits`/`confirm.reset*` 词典键（zh/en 各 −5）
  整体退场，叠加修改今后只在设置项 `teamEdits` 里手工清理（面板不再提供重置入口）；
  弹窗顶部新增**徽章引导的介绍面板**——复用编辑弹窗同款 `INTRO_PANEL`（原
  `EDIT_INTRO_PANEL` 更名共享），`TeamBadgeMark` 44px + 团队描述全文 + 斜体
  适用场景行，Modal 裸 `description` prop 退场。
  `tests/panelform.test.js`：reset 流程用例删除，详情用例改为断言 footer 仅
  edit+close、hero 徽章与描述位置，全量 368 绿。
  同日七次 follow-up（用户截图圈红，推翻上条的 hero 面板方案）：详情弹窗红框内
  容一律不动——描述段、chips 行、斜体适用场景、专家计数行恢复原有顺序与样式
  （描述从 Modal `description` prop 改为正文首段，以便其上方还能放东西），
  唯一新增是正文最上方一枚 44px `TeamBadgeMark` 图标行；`INTRO_PANEL`
  样式常量退回编辑弹窗专用。测试断言同步（徽章行居首、chips 行无第二枚徽章、
  描述段紧随其后），全量 368 绿。
  同日八次 follow-up（用户截图 m03659）：详情弹窗头部改为一行式——44px 团队徽章
  与团队名同行（宿主 Modal `title` 收 JSX 节点），「N 位专家 · 主持: …」小字行
  挪进标题正下方，两行文字块高度钉为 44px 与图标对齐；正文删独立图标行与计数段，
  描述/chips/斜体适用场景顺序样式不变。测试断言徽章与计数行位于 title 节点、
  正文无徽章无重复计数，全量 368 绿。
- M10 知识库采集（方案 B 落地，2026-12-18 用户拍板「选B方案…每周五统一上传，不含C」）：
  `src/config.js` 新增 5 键（`collectorEnabled` 默认 false 且要求 `wikiSink=mnemon` 否则 fail loud、
  `kbMemoryStore` 默认 `kb-digest`、`collectorStatePath` 默认 `<dshHome>/experts/collector/kb-state.json`
  并走 inlineSafePath 单行防注入门、`collectorMinProbeHours` 6、`collectorRecollectWeeks` 4）；
  `src/compose.js` 新增 `collectorPolicy()`（{{COLLECTOR_POLICY}} 槽：lead 派遣纪律 +〈采集作业手册〉12 条
  ——自限流/ISO 周号水位线/最近 2 周保护窗/重采窗/≤300 字脱敏总结/tags/forget-remember 闭环（skipped 幽灵 id
  不入状态）/mnemon 工具优先 CLI 兜底/批量预算 15+pending/状态 JSON schema/宏观名单比对/单行上报）与
  `kbReadPolicy()`（kb 空间只读两段式 + 时效规则直查源库 + 派遣 tag 过滤；collector 关闭时返回空串保持 P2 行为）；
  `templates/{advice,review}.md` 阶段 2 各插一个 {{COLLECTOR_POLICY}} 槽；`src/teams.js` 透传 5 键。
  `cordis.patch.yml`：collector 默认启用（回滚 `DSH_EXPERTS_COLLECTOR=0`），`wikiMemoryStore` 默认
  `default`→`chat-digest`（kb/chat 语义对称命名，mnemon CLI 拒中文 store id 实测所致；旧空间不迁移）。
  njcb 卡片：12 经理卡知识边界补宏观文件夹可读 + 周五上传时效纪律；director 卡与 TEAM.md 同步缓存分层。
  egress 零改动（collector 由 lead 派遣自动继承血缘门控；`collector` label 不匹配 LEAD_LABEL，M3 不会
  给采集会话误生成纪要）。测试：compose 4 例 + config 4 例新增，全量 367 绿。设计文档
  `njcb-expert-docs/COLLECTOR-DESIGN.md` 定稿（§6/§7 拍板记录，schedule_create 全文零残留）。

- 专家团卡片放大并固定一行两列（2026-12-18 用户「专家团卡片放大一点，一行两列就行」）：新增
  `client.js:378` `TEAM_GRID`（`repeat(2, minmax(0,1fr))`，gap 16），`renderTeamRow` 容器由共享 `GRID`
  切到 `TEAM_GRID`（`client.js:1591`）；`TEAM_ROW` 内边距 `12px 14px`→`18px 20px`、圆角 10→12、gap 12→14；
  `renderTeamBadge` 徽标 34→46px、图标 18→24；团队标题字号 15→17；描述补 `fontSize:13.5`/`lineHeight:1.6`、
  专家计数 12→13。专家 tab 仍用原 `GRID`（未动）。`minmax(0,1fr)` 防窄窗溢出。全量 359 绿 + panelform 31 绿。

- 卡片一句话再收紧（2026-12-18 用户反馈「只用一句话描述该专家，字数不超过 50 字，卡片大小
  要放得下完整一句话」）：`oneSentence` 上限 96→50 字；专家卡与团队行描述段去掉 line-clamp
  （自然换行完整显示，不再被截成一行）；clamp1/2/3 死样式类随之清除。真实 13 张卡实测
  31–48 字全部完整可见。回归断言 tests/panelform.test.js「cards show a one-sentence gist
  only」（无 clamp 类 + 超长首句 50 字截断加省略号）。
- director 专家头衔改名（2026-12-18 用户「数字银行管理部负责人统一改成数字银行管理部总经理」）：
  仅替换精确专家名串 `数字银行管理部负责人` → `数字银行管理部总经理`。人设卡标题是权威源，改
  `teams/njcb-digital-banking/experts/director.md:1` 后运行时全链自动生效（面板展示名、`@` 下拉候选
  name、mention 词元、组装技能体花名册/人设卡块）；同步 `src/mention.js`（两处 CARD_TITLE 示例注释）、
  `README.md`、`docs/spikes/panel-preview.html`、`tests/mention.test.js`（合成夹具 12 处随之更新）。
  **刻意保留**描述协调者职能的词——「专家团负责人」「负责人（coordinator）」「本团队的负责人」——它们
  指代团队 lead 角色而非职务名，非专家名称；历史证据记录（`docs/seams.md` R1、`tests/fixtures/e2e/
  m1-mention-bundle.json` 2026-12-15 快照，无测试加载）原样不动。全量 359 绿 + guard 13 绿。

- 承接上条（2026-12-18 用户「也改一下」）：把职务散文里的 `部门负责人` 一并改为 `总经理`，覆盖
  `teams/njcb-digital-banking/experts/director.md:5`（人设正文）、`team.json:4-5`（description/whenToUse）、
  `TEAM.md:3`（结构行 `director（总经理）为负责人（coordinator）`）、`docs/spikes/panel-preview.html`（4 处）。
  与技能 catalog 实际生效一致（catalog 描述已显示「总经理（专家团负责人）统筹评审与派遣」）。
  **仍保留**协调职能词 `负责人（coordinator）`、`专家团负责人`、TEAM.md 中作角色简写的裸 `负责人`；
  `CHANGELOG.md:307` 记录既往发布状态的历史行不改写。team.json 仍为合法 JSON、单行无管道符。全量 359 绿 + guard 13 绿。

- `@` 选团队后输入框插入**中文显示名**而非 kebab id（2026-12-18 用户反馈「@专家团的时候，
  会话框中出现的是英文id，改成中文」）：composer 团队行 settle 值、下拉面包屑、右侧面板
  composer 按钮三处统一插 `@<displayName> `（无 displayName 的团队回退 kebab id）；下降路径
  同步为 `@<displayName>/`，client 候选/面包屑与引擎 findMenuTeam 对 kebab id 与中文显示名
  双向解析。引擎侧配套（需重启插件生效）：src/mention.js `extractTeamDefinition` 摘取
  `metadata.displayName`，`buildLexicon` 把显示名注册为整团队词元——`@数字银行管理部专家团`
  与 `@njcb-digital-banking` 同样命中，中文插入不再破坏 mention 识别；旧格式 value 的
  settle 回退路径保留（回归用例断言 `@demo-team ` 仍成立）。
- 卡片文案降噪（2026-12-18 用户反馈「每个专家卡片只用一句话概括，不用写用户什么时候使用啥的」）：
  client.js 新增 `oneSentence()`（按中英文句号/叹问/省略号切第一句，小数点与编号不误切，
  整段括号剥壳，无标点兜底 96 字截断）；专家卡正文由人设节选 3 行改为一句话 1 行
  （clamp1，完整节选移入 hover title）；团队行描述同样一句话，whenToUse 行从卡片移除
  （详情弹层保留全量描述与使用时机，编辑表单不受影响）。回归防线
  tests/panelform.test.js「cards show a one-sentence gist only」。
- 团队详情/编辑弹层加宽（2026-12-18 用户反馈「展示框太小了，看起来不舒服」）：宿主 Modal 卡片壳
  默认 min(380px,100%)（S14 实证），现经 Modal 的 className 通道加 `.dsh-experts-modal`
  （width:min(920px,100%);max-height:100%，封顶走宿主钦定的 100% 惯用法），滚动区
  `.dsh-experts-modal-body` 由 70vh 提到 74vh 并补 min-height:0；详情与编辑两个弹层同改，
  确认弹窗保持默认窄壳。接点台账与 docs/seams.md §17 S14 同步落账。
- 专家团图标彩色化（2026-12-18 用户要求「换个好看的图标，最好是彩色的」）：面板团队行 TeamGlyph
  由「灰卡+品牌色中卡」改为三个彩色人像——琥珀 lead 居前偏高、蓝/紫专家分列两侧（字面 hex，
  与 EXPERT_ICONS 调色同族，暗/亮主题均清晰）；icon.svg（插件管理页）同步为同族设计。
  SidebarIcon 维持主题 token 单色（宿主侧栏惯例）。无测试断言这两个 glyph，全量测试不受影响。
- `@` 输入下拉改**按 Tab 就地展开**（2026-12-18 用户 m04537 否决上一版「输入团队身份名下钻」：
  「应该是按 tab 键就能展开」）：实证宿主 input-trigger 菜单原生支持 `drill` 目录下降语义
  （CLAUDE.md 台账「浏览器输入触发源」+ docs/seams.md §13 S10b），据此重做。
  默认列表只列专家团行（每条 `drill:true` → 宿主渲染 chevron + `Tab` 提示），Tab/点 chevron
  即展开该团花名册（不再撑满列表的 13 人铺开消失），花名册上方出 `[专家团 › 团队名]` 面包屑，
  点根面包屑回团队列表。候选 listing 改由 query 路径驱动：无 `/` 列团队、`<id>/<tail>` 列该团
  专家（tail 过标题）；`value` JSON 编码下钻态（opaque pick payload）。onPick 按 action 分流：
  drill→`{text,continue:true}`（菜单留开、就地细化 query），settling→团队插 `@<id> `（整团派遣）、
  专家插 `@<title> `（单人），与 pre-step 认领键一致。行为差异（有意）：折叠后团队级不再跨团队
  按成员名浮专家——找人须先 Tab 进其团再敲标题（目录下降模型，宿主 reference 同此性质）。
  测试：tests/client-mention.test.js 重写为折叠/下钻/面包屑/onPick 分流四组（取代旧输入下钻断言）。
  全量 355 + guard 13 绿。
- 停用专家展示层中文化 + 面板状态筛选下拉（2026-12-18 用户拍板「展示层只用中文专家名」的补全）。
  停用后卡片退化成 id 的根因：overlay 把停用专家从 effective.experts 移除时 disabledRoster 条目只带
  {id, role}，persona 卡片丢失。现 disabledRoster 条目随带 `card`（overlay 编辑后文本优先），
  payload 契约 `disabledExperts?:[{id, role, modelHint?, card}]` 同步；面板专家卡片与详情停用区改渲染
  随带卡片的标题/摘要（详情停用区保留 cardTitle→role→id 回退），旧无卡 payload 行为不变。
  搜索框右侧新增状态筛选下拉（宿主 Menu 原语，
  portal 浮层）：全部专家/已启用/已停用；「停用」判定与卡片变暗语义一致（行停用或所属团队停用）。
  测试：overlay disabledRoster 携卡断言、面板停用卡中文名/角色回退/筛选三态用例。全量 353 绿。
- `@` 输入下拉（inputTriggers 源）改为「专家团 / 专家」两段分组，与 composer 双 Tab 呼应。
  此前只列整团派遣行，现改为：专家团段一行整团（`name` 取 displayName→coordinator persona→kebab
  id，`value` 仍为团队 kebab id，选中插入 `@<团队id> ` 走团队级 pre-step 认领）；专家段按团队列出
  persona 标题行（`name`=`value`=cardTitle，选中插入 `@<persona 标题> ` 走专家级认领，与 buildLexicon
  的 `add(expert.cardTitle,{expertId})` 对齐，绝不插 id），并以团队中文名作 `description` 右对齐小字体现
  包含关系。用宿主 `InputTriggerCandidate.section`（相邻同段只插一次表头、任一行带 section 即隐藏源标题行，
  见 input-trigger types.ts:64-72 + MenuView 段逻辑）实现，段标题复用 locale `panel.tabTeams`/`panel.tabExperts`。
  仅 `expert.label`（cardTitle）存在才出专家行（无标题即跳过，避免泄漏内部 id）；`description` 仅 displayName
  存在才出。过滤：团队段按 `entry.search`，专家行按其所属团队命中或自身标题命中保留。onPick 不变。
  测试：tests/client-mention.test.js 候选断言改为两段，新增跨团队分组防回归（输入某团队专家标题只 surfacing
  该团队行+其花名册、他团队整段掉出）。全量 350 + guard 13 绿。
- 修复：每次重启宿主专家面板必现只读（无法停用团队/专家）。根因是
  schema.js 用 `require(schemastery/lib/index.cjs)` 探测宿主 schema 工厂，
  CJS 构建内部 require 纯 ESM 的 `@deepseek-ai/cosmokit` 走 Node require(esm)
  桥，宿主启动 ESM 图并发时硬抛 `ERR_REQUIRE_ASYNC_MODULE`（诊断透传 cf42ef3
  取证）。probe 改为顶层 await 的 ESM import，候选 `lib/index.mjs` 先行、
  `.cjs` 仅兜底；ESM 加载器等待在途依赖，无桥竞态（详见 docs/seams.md §16、
  接点台账同步）。
- 专家召唤下拉框（composer 专家按钮）重构为「专家 / 专家团」双 Tab（取代此前两段
  平铺 + `maxVisibleRows` 方案）：宿主 primitives Menu 只作外壳（portal、CSS-anchor
  定位、外点 / Escape 关闭），其内置「搜索在上、items 在下」无法表达图要求的 Tab 条，
  故整块浮层改由 Menu `children` 自定义渲染，顺序为 分段 Tab「专家｜专家团」→ 搜索框 →
  固定高度可滚动列表（组件自带 `overflowY:auto`，不再传 `maxVisibleRows`，移除
  `composerItem`/`composerRows`/`onSelect`/`footer`）。专家 Tab 按团队分组、只列专家
  （含 coordinator，去掉了与专家行重复的整团派遣行），行内彩色 glyph + persona 标题、
  coordinator 挂「主持人」chip；专家团 Tab 只列整团派遣行（团队 glyph + displayName +
  `N 位专家` 计数 chip）。搜索按当前 Tab 过滤，仅匹配 persona 标题与团队 search 命中串，
  专家 id 始终隐藏。选中经 `inputActions` span-CAS 插入纯文本（团队→`@name `；专家→
  `@persona 标题 `），冲突保留浮层并置顶重试。修复同名函数回归：composer 的
  `renderTeamRow`/`renderExpertRow` 与面板 `:1113` 的 `renderTeamRow` 在工厂作用域内冲突，
  后声明覆盖前声明导致面板团队行误用 composer 实现——重命名为 `composerTeamRow`/
  `composerExpertRow`。locale 删 `composer.wholeTeam`/`composer.empty`，加
  `composer.emptyExperts`/`composer.emptyTeams`。测试：tests/composerbutton.test.js 全量
  重写为驱动双 Tab（13 例）。全量 349 + guard 13 绿。
- 面板新增可选 `displayName`（团队中文显示名）：manifest 顶层新增可选结构化字段
  `displayName`（非空单行、无竖线、≤100 字符，沿用 assertSafeInlineText 注入防护，
  缺省即不出现），经 teams.js candidateMetadata / loadTeam metadata、web.js
  serializeTeams 透传进 teams 负载。客户端 `teamLabel()` 在专家卡团队 chip、
  专家团卡标题、详情弹层标题、卡片 aria-label 四处优先显示 displayName、回退
  kebab id；@提及 token 与所有 key/定位符仍用 id（不变）。内置 njcb-digital-banking
  团队声明 `displayName: "数字银行管理部"`，面板即不再露出 `njcb-digital-banking`。
  测试：tests/manifest.test.js 新增 5 例（接受+trim、缺省、空/非串、注入、超长）；
  tests/web.test.js 断言 displayName 透传与缺省省略；tests/panelform.test.js
  专家卡 chip 显示中文名且不漏 id（9 处 aria-label 定位符随可见标签同步为中文）。
  全量 350 测试 + guard 13 绿。
- 面板只读模式可自解释（活配置诊断面）：teams 接口负载新增顶层
  `liveConfig: { available, probe }`（probe 为 schema.js 运行时探测宿主
  schemastery 的报告：dshHome、逐候选路径与 outcome）。面板降级只读且
  `available === false` 时，只读通知条追加一行 locale 中性诊断明细
  （`schemastery: dshHome=…；<候选路径> → <outcome>`），直接指出哪个候选
  加载失败/无 volatile 支持，不再让用户面对一句无因的「当前部署未开放
  插件配置写入」。测试：tests/panelform.test.js 新增 2 例（不可用时
  probe 明细渲染、可用时无明细行），tests/web.test.js 断言
  liveConfig.available 布尔与 outcome 词汇表封闭。全量 344 测试绿。
  运维提示：若面板长期只读，先看该诊断行；宿主侧可用
  `cordis_inspect Config.listConfigs` 核对 `include:dsh-experts` 条目
  status（absent = 宿主进程 ESM 缓存内是旧模块，plugin_manager 禁用→
  启用触发 HMR 重组重导入即可换新，无需重启 App——2026-12-18 实证）。
- 面板改版 M9（用户 2026-12-18 参考图拍板）：专家团队页改为「标题卡 + 专家/专家团
  双标签卡（含总数与已启用计数）+ 搜索/刷新条 + 卡片网格」四段布局——默认落在
  专家标签，跨团队平铺每位专家一张卡（头像、中文名、负责人/专员 chip、模型提示、
  人设摘要、所属团队 chip、查看所属团队按钮直达详情弹层），单卡开关即停用/启用
  该专家（coordinator 与停用团队成员保持锁定，停用条目卡带「已停用」chip 并可
  就地重新启用）；专家团标签沿用 M8 团队卡渲染为同网格。去除粘顶工具条与
  外部徽标/反馈链接（参考图中的 GitHub 元素按用户要求不实现）。写通道、
  快照语义与只读降级完全复用 M8 的 configForms 接缝，无新增 harness 接点。
  测试：tests/panelform.test.js readyPanel 增加 tab 参数（默认 teams，旧 18 例
  零改动）+ 新增 6 例（标签计数文本、专家卡开关矩阵、停用写 qualified key、
  viewTeam 开弹层、专家搜索过滤与 noMatchExperts、标签往返保留查询词）。
  全量 342 测试绿。
- 修复：客户端模块 `inject` 缺 `configForms` 声明导致插件管理页「本页面的插件
  未能完成同步」（`cannot get property "configForms" without inject`）。cordis
  客户端运行时对未在模块 `inject` 列表声明的服务属性直接抛错而非返回
  undefined，客户端入口整体启动失败。修复：client.js 模块 inject 补
  `configForms`；tests/panelform.test.js 的 loadPanel harness 改用 strictCtx
  Proxy 复现 cordis 抛错语义（全部面板用例隐性守护该契约）+ 新增静态扫描
  回归测试（client.js 源内所有 `ctx.<prop>` 字面访问必须 ⊆ 模块 inject 列表）；
  tests/client-mention.test.js、tests/composerbutton.test.js 的 inject 断言同步
  更新。接点契约已固化至 CLAUDE.md 台账与 docs/seams.md §16。
- 面板活配置：停用团队/专家 + 团队卡片编辑（M8，复刻 dsh-agency-agents 交互）：
  三个 volatile 活配置键 `disabledTeams`/`disabledExperts`/`teamEdits` 经宿主
  settings 表单通道写入（client `ctx.inject(['settings'])` → `form.set()` →
  configEditor.edit → fiber.resolveConfig 热重解析，写后无需重启插件；schema
  由 schema.js 运行时探测宿主 schemastery（候选实测 `.volatile` 支持，本机
  profiles 层 3.18.2 无 volatile 跳过、desktop 3.20.0 可用；探测不到时面板
  降级只读并标记不可写，绝不伪装写入成功）。引擎侧 readTeamState() 每次重
  校验三键形状（坏形状 fail loud `INVALID_CONFIG`）、applyTeamOverlay() 把
  状态叠加到已校验 manifest（停用专家连带剪除其升级矩阵行；coordinator 不可
  停用；卡片覆盖与文件卡片同源校验 MAX_CARD_BYTES/CARD_FENCE_PATTERN）；
  discoverTeams 候选 metadata 携带 disabled/edited/disabledRoster 供面板渲染
  停用区，loadTeam 对停用团队返回 undefined（面板保留行、技能不再装载）；
  `@` 词典与输入菜单同步剔除停用团队/专家。热失效三通道：web 路由每次请求
  比对活状态指纹变化即 invalidateAll()（惰性守卫）、面板写后主动 ping
  `POST /api/dsh-experts/refresh`（405/400/500 分层 fail loud）、mention 注入
  器 2s TTL 快照兜底。面板 UI 复刻参考仓库侧栏交互（团队卡列表 + 详情弹层
  + 编辑对话框 + 停用开关 + coordinator 锁 + 重置编辑，见 client.js 与
  tests/panelform.test.js）。接点出处记 docs/seams.md §16 S13 与 CLAUDE.md
  台账「settings 活配置写通道」行。测试：新增 tests/overlay.test.js 21 例
  （readTeamState 校验/冻结/volatile 解包、overlay 过滤与升级矩阵剪除、发现
  metadata 旗标、停用团队不装载、未知引用 fail loud、陈旧 disabledTeams 键
  惰性）+ tests/panelform.test.js（fork 交付）。

- 团队重构为 12 内设部门经理 + 每专家 lucide 彩色图标（用户 2026-12-18 拍板）：
  njcb-digital-banking 花名册由 1 负责人 + 8 经理改为 1 负责人 + 12 内设部门
  经理（对应部门「3 中心 12 内设部门」真实架构）：general-admin（综合管理）、
  platform-rd（平台研发）、data-arch（数据架构）、retail-data（零售数据研发）、
  corp-data（对公数据研发）、public-data（公共数据研发）、ai-innovation（人工
  智能创新）、data-product（数据产品服务）、data-analytics（数据智能分析）、
  data-governance（数据治理）、data-asset（数据资产管理）、data-model（数据
  模型管理）。经理人设待定（卡内注明占位，等部门材料定稿后补），MAX_EXPERTS
  由 12 提到 13（README schema 表同步、manifest 超限测试改 14 位 fail loud）；
  旧 5 条升级路由清空（人设未定先不设路由，空态由协调者直接统筹）。知识库
  边界写入数据：经理仅可读 njcb-kb 中本部门周报（先检索后作答、跨域交负责
  人），负责人可读全部文件并按问题自主圈定派遣名单（director 卡新增「知识
  边界」节、TEAM.md 新增知识库边界约定）。UI：每位专家一枚彩色 lucide 图标
  （lucide-static v1.94.0 ISC 路径数据内联 client.js，按内部 id 映射——
  director 皇冠金、综合管理剪贴板靛、平台研发层叠蓝、数据架构网络青、零售
  门店粉、对公楼宇深蓝、公共地球绿、AI 创新脑电路紫、数据产品包裹橙、数据
  分析柱图绿、数据治理盾牌红、数据资产数据库黄、数据模型方块紫；未知团队
  回退中性 user 图标）；会话框菜单专家行、面板花名册行、团队卡头像堆全部换
  图标（花名册/头像堆配同色系浅底色徽章）。全量 297 例 + guard 全绿，真实
  团队冒烟：词表 2 团队词 + 13 中文名词条，@数据治理部经理 命中
  data-governance。

- 专家名称全面中文化、id 隐藏（用户 2026-12-18 拍板）：插件所有用户可见
  展示位只出现人设卡中文名，专家 id（`industry`、`model-factory` 等）退为
  内部协议。具体：① 会话框专家菜单行——人设卡中文名即行名（原 id 代码
  样式删除），头像取中文名前两字，行搜索只按中文名过滤；② 菜单选中插入
  的提及码由 `@<团队>/<专家 id>` 改为 `@<中文名>`（中文名本就是 M1 词
  典的 cardTitle 词条，expert 级命中不变，`@产业金融数据经理` 实测命中
  industry）；③ `'@'` 建议下拉与 mention 菜单载荷——buildLexicon 不再收
  专家 id 词条（id 不可再被 `@` 命中，限定式 `@team/id` 语法不受影响），
  web.js 菜单 search 干草堆同步去掉 id；④ 面板——花名册行、团队卡头
  像堆 tooltip、命中徽章、负责人行、升级路由矩阵 from/to 全部渲染中文
  名（TeamDetail 内以花名册 id→中文名映射解析）。引擎协议不动：subagent
  派遣 `expert:<id>`、人设卡标题行、manifest/限定式语法仍用 id。测试同
  步改口（mention/composerbutton/mentionmenu 断言中文词条与 id 缺席），
  全量 297 例 + guard 13 例全绿。

- 内置团队 `njcb-digital-banking` 扩编为专家团（用户 2026-12-18 拍板）：director
  升为专家团负责人（coordinator 职责不变：统筹定位、评分派遣、数据门控汇总），
  新增 8 位子部门经理 specialist——`industry`（产业金融数据）、`settlement`（结算
  经营）、`payroll`（代发经营）、`data-space`（数据要素与数据空间）、
  `model-factory`（模型工厂）、`agent-platform`（超级智能体）、`org-talent`（数智
  治理与人才）、`security`（AI 安全与合规），人设卡按 2027 务虚会材料五条业务线
  + 两条支撑线编写；新增 5 条升级路由（结算→产业、代发→智能体平台、数据空间→
  安全 P1、智能体平台→治理人才、模型工厂→智能体平台）。花名册上限随之从 8 提到
  12（`MAX_EXPERTS`，README schema 表同步），manifest 测试 +1 例（13 位专家
  fail loud）。TEAM.md 团队约定改多专家派遣纪律；面板/提及按 9 位专家生效。
  全量 297 例 + guard 13 例全绿。

- 会话框专家菜单折叠单 coordinator 团队的专家行：花名册只有 coordinator
  （如内置 njcb-digital-banking，负责人即 lead 本人、不参与评分派遣）时，
  菜单只保留团队行——单独的 coordinator 行与团队选择无派遣差别，徒增
  「两个专家」的误解；有 specialist 的团队行为不变（点名 lead 与整团仍是
  真实区别）。团队行同时去掉 `@<团队名>` 提及码预览，只显示团队名
  （提及文本在选中时才插入）。规则落在 client.js composerRows/composerItem
  （呈现层决策，引擎载荷不动），测试 +1 例（折叠 + 按 coordinator id 搜索
  仍出团队行），全量 296 例 + guard 13 例全绿。

- M7-2b 专家按钮下拉迁移到宿主 Menu 原语（S12）：`client.js` 的
  ExpertsComposerButton 不再手写 fixed 定位/document portal/键盘接管/外点
  mousedown 监听（约 200 行浮层代码删除），下拉整体换成宿主
  `@deepseek-ai/dsh-client-ui-primitives` 的 `Menu`——组件只持有 open 状态、
  行数据（团队行+专家行/coordinator 徽章/首字母头像/加载、空、错误标签行）
  与行为：`onSelect`（span-CAS 插入失败时把「重试插入」钉进 Menu `footer`）、
  `onClose`、受控 `search`（owner 分词过滤）。浮层职责（portal 进 body + CSS
  anchor positioning、键盘走查、外点/Escape 关闭、焦点管理）全部由原语负责，
  与宿主其余菜单行为一致。`package.json` 新增
  `dsh.client.external = ['@deepseek-ai/dsh-client-ui-primitives/client']`，按钮
  图标换宿主 sprite 图标（`IconAgentsOutlineMedium`/`IconChevronDownOutlineRegular`
  ，随主题 currentColor）。测试重写：tests/composerbutton.test.js 以 Menu 桥
  接桩驱动真实组件（注册形状/开合/行数据/footer 冲突重试/受控搜索/加载失败
  重试/无 experts 降级/external 声明与 require 双向锁定，13 例），不再重测
  原语内部键盘/外点行为；tests/client-mention.test.js 的 ModuleLoader 桩补
  primitives 出口。全量 295 例 + guard 13 例全绿；接点核查记入 docs/seams.md
  §15 S12（CLAUDE.md 台账同步）。

- M7-2a 会话框「专家」按钮（S11）：`client.js` 在 `conversation.input.left` 槽位注册
  紧凑按钮（宿主 session 槽自动注入 `inputActions`/`useDocumentPortal` 标准属性，
  GUI 无输入栏时静默缺席），点击弹出经宿主 DocumentPortal 挂到 body 的固定定位菜单
  ——团队行 + 其下专家行（coordinator 徽章、人设头衔 label、首行高亮），搜索分词
  过滤、↑/↓/Enter/Esc 键盘导航（焦点在菜单内才接管方向键与回车，Escape 恒关闭）、
  菜单外点击关闭、加载/错误（可重试重载）/空态；数据复用 mention-menu 路由与
  10s TTL 缓存。选中经 `inputActions.insertText(text, captureInsertion())` 插入
  `@<团队> ` 或 `@<团队>/<专家> ` 纯文本（VoiceInput 同款 span-CAS 惯用法；插入
  失败显示冲突提示可重试）。路由载荷 `teams[]` 新增
  `experts:[{id, coordinator?, label?}]`（coordinator 恒首位，'@' 下拉不消费）。
  测试 +13 例（tests/composerbutton.test.js 迷你 React shim 渲染真实组件：注册
  形状/开合/行序/团队与专家挑选/冲突重试/过滤/键盘/失败重试/外点关闭，+
  mentionmenu 乱序拍首用例），全量 294 例全绿；接点核查记入 docs/seams.md §14 S11
  （含 asar 读取方法修正）。
- M7-2 `@` 提及菜单（P3）：输入框键入 `@` 时宿主下拉框追加「dsh-experts」分组——
  新增 `GET /api/dsh-experts/mention-menu` 路由（与面板共用 `registerApiRoute` 骨架，
  载荷 `{teams:[{name,label,description,search}],lexicon}` 由 src/mention.js 同源纯函数
  生成，菜单词条与 M1 pre-step 词典必然一致）；`client.js` 在 `inputTriggers` 服务注册
  `trigger:'@'` source（候选分词过滤、10s TTL 单飞缓存、`warm` 预取、
  `subscribeLexicon` 词条装饰、`onPick` 插入纯文本 `@<团队名> `），`dsh.client.inject`
  追加 `@deepseek-ai/dsh-client-ui-input-trigger`。M1 认领语义不变：菜单只负责把
  正确词条放进输入框。客户端 fetch 失败当次菜单静默为空（面板负责同路由 fail loud），
  是唯一故意静默的失败面。测试 +20 例（tests/mentionmenu.test.js 载荷形状/别名镜像/
  lexicon 一致性 + tests/client-mention.test.js Node 驱动浏览器模块——ModuleLoader 桩 +
  fetch 桩 + 假宿主 ctx，覆盖注册形状/分词过滤/TTL 单飞/静默失败恢复/坏载荷防御/
  aborted 短路/onPick 文本/lexicon 生命周期/订阅通知/warm 预取 + plugin.test.js 断言
  两条路由，全量 281 例）；接点核查记入 docs/seams.md §13 S10。
- M7-1b 面板重设计：`client.js` 组件结构从单页花名册改为「团队卡片网格 → 团队详情页」
  两级视图——网格卡片含来源徽片（bundled）与工作流徽片（advice/review），搜索框按
  团队名/描述/专家 id 命中过滤并在卡片上以徽片显示命中词（`/` 聚焦、`Esc` 逐级返回
  详情→清搜索→失焦）；详情页展示花名册（主持/专家徽章、modelHint 徽片、人设卡摘要
  与全文展开）、升级矩阵表（P0/P1/P2 按风险分色）、知识通道 MCP server、团队约定
  原文与报告语言徽片。数据桥与 locale/slots/theme 接点不变（docs/seams.md §10 S8）。
  新增 `docs/spikes/panel-preview.html` 本地视觉走查页（迷你 React shim + fetch 桩 +
  合成演示团队 + njcb 手工快照，加载真实 client.js，非发布物）。全量测试 259 例全绿。
- Plugin Manager 展示元数据：新增 `locale/zh.json` 与 `locale/en.json`（`meta.title`/
  `meta.description`，详情文档回落包 README）与原创图标 `icon.svg`（36×36 三张人设卡：
  中间较高的深蓝卡＋琥珀色头标＝lead/coordinator，两侧灰蓝卡＝specialist）；
  `package.json` 新增 `./locale/*.json` 与 `./icon` 导出并加入 `files`。全量测试 257 例全绿。
- P2 读端切换 mnemon（FR5 记忆召回）：`wikiSink=mnemon` 时技能 body 的 WIKI_READ_POLICY
  注入记忆召回纪律——lead 综合与派遣前调 `mnemon_recall`（`limit 3–6`，合法 store id 时
  `memoryBodyIds` 传 `["<store>"]`）检索 llmwiki 空间，命中条目按历史参考处理
  （`createdAt` 较新优先、冲突双列并注明日期），lead 蒸馏后注入 specialist prompt、
  specialist 不自调记忆工具，通道不可用上报 blockers；旧 `wiki.md` 两种 sink 下都按
  历史参考对待。`wikiReadEnabled=false` 硬闸门同步迁移——M4 egress 在 mnemon sink 下
  改拦 `mnemon_recall`/`mnemon_related`/`mnemon_memory_bodies`/`mnemon_view_route`/
  `mnemon_view_action` 五个召回工具（写侧 `mnemon_remember` 放行；file sink 维持文件
  读门不变）。读策略仅 advice 模板（review 模板无读策略占位符）。测试 +7 例；
  接点核查记入 docs/seams.md §12。
- 移除用户自定义团队通道（2026-12-17 拍板）：团队发现只保留随包 `teams/` 一个固定层
  （rank 600，`source: 'bundled'`）；项目 `.dsh/experts`、用户 `<dshHome>/experts`、
  `teamDirs` 三条通道与配置键 `includeDefaultRoots`/`teamDirs`/`includeBundledTeams`
  全部删除（残留配置 fail loud 报未知键）。随包目录内出现两个同名团队从「跨层遮蔽」
  改为 `INVALID_TEAM` fail loud（给出两个冲突路径）；`scripts/new-team.mjs` 脚手架删除，
   `scripts/validate-team.mjs` 保留；M5-1 watcher 固定只盯随包根；面板路由
  `GET /api/dsh-experts/teams` 不再接受 `?cwd=`（带参请求 400）；`dshHome` 键保留
  （M3 wiki 落盘锚点）。`findGitRoot`/`sessionCwd`/`workingDirectory` 注入一并移除。
- P1 M3 写入端切换 mnemon（记忆空间）：新增配置 `wikiSink`（`file` 默认 / `mnemon`）与
  `wikiMemoryStore`（mnemon 汇点必填的 store id，fail loud）、`wikiMemoryBin`、`wikiMemoryDataDir`；
  新增 `src/memory.js`——`mnemon` 汇点经外部 CLI 单条 `remember` 写入 dsh-mnemon 记忆空间
  （`--cat context --imp 3 --source agent`，JSON 回执校验 `action`/`id`，spawn 异常/非零退出/超时/
  非法回执统一 `MNEMON_WRITE_FAILED`，主回合不受影响，绝不静默回退文件写入）；
  脱敏检查仍在 CLI 调用之前；`written` 会话事件对 mnemon 汇点携带 `memoryAction`/`memoryId`。
  接点契约记入 CLAUDE.md 台账（v0.2.15 实机验证）；本部署 `cordis.patch.yml` 默认切至
  `mnemon`（store `default`，即 GUI 创建的 llmwiki 空间，回滚设 `DSH_EXPERTS_WIKI_SINK=file`）。
  宪法红线 4 增补该例外。测试 +14 例。
- M7-1 只读专家面板：新增 `src/web.js`（可选 `webServer` 服务上注册 `GET /api/dsh-experts/teams`，`WebResourceRoute` 形态；每请求重跑发现，与 M5-1 热更新联动；支持 `?cwd=` 项目层透传；headless profile 服务缺席自动跳过）+ `client.js`（浏览器模块，`dsh.client` 清单段 + 内联 zh/en 词典）：侧栏图标 + `main` 槽面板——花名册卡片（主持/专家/modelHint 徽章、人设卡摘要与展开）、来源/工作流徽片、显式错误态重试、扫描中断 incomplete 横幅；样式只用 `--dsw-alias-*` 主题 token，暗色自动跟随。接口契约：非 GET/HEAD 答 405 带 `Allow`、团队数据非法答 500 透出引擎错误码与路径、请求中断透出 incomplete 观察值（宪法红线 2 的 web 端对应）。接点实证与 v1 上限（客户端不传 `cwd`、摘要纯文本切分）见 docs/seams.md §10 S8。测试 +10 例（tests/web.test.js 9 + tests/plugin.test.js 1，两个既有 fake ctx 补 `inject` 桩）。
- M6 专家知识通道（MCP）：`team.json` 新增可选 `knowledge.mcp.server`（未知键/非法服务器名 fail loud，服务器名规则 `[A-Za-z0-9_-]{1,32}` 与 harness dsh-mcp-client 同源，接点见 docs/seams.md §11）；advice/review 模板阶段 2 注入单行知识纪律（工具名 `mcp__<server>__<tool>`、先检索后作答、材料优先于知识库、人设卡职责高于知识库、通道不可用上报 blockers）；未声明团队写明「本团队未声明知识库通道」。M4 外发门控新增 `egressMcpAllowServers` 放行名单（配置后专家树内仅放行名单内 MCP 服务器，其余 `mcp__*` deny，不配置不拦）。`egressBlockedTools` 支持 `web_*` 式通配。新增 `src/mcp.js`；测试 +25 例。
- M5-2②③ 模型偏差审计：新增 `src/modelhint.js`，监听子会话自身的 `subagent/descriptor` 事件，对标签为 `<团队> expert:<id>` 且花名册声明了 modelHint 的派遣做事后一致性校验——不一致输出单条警告（仅团队名/expert id/模型名，无会话内容）；one-shot 无模型字段跳过，收不到事件静默，内部异常 fail-open；新增配置 `modelHintAuditEnabled`（默认 true，env `DSH_EXPERTS_MODEL_HINT_AUDIT=0` 关闭）。硬强制受 host `modelSelection` 上限不可达（docs/seams.md S6）。单测 7 例。
- M5-2① 前置：`loadTeam`/`discoverTeams` 的 `metadata.expertRoster` 增量携带可选 `modelHint` 字段（声明才出现，旧消费端不受影响），作为模型偏差审计器的对照数据源。
- M5-3 `@专家` 冲突仲裁（`src/mention.js`）：新增限定语法 `@团队名/专家id`（仅在 `@` 处于行首/空白后时识别，邮箱与 `finance@alpha/report.md` 不误判）；同名词条命中多团队时按 `mentionArbitration` 仲裁——`ask`（默认）注入反问并列出可复制的限定写法、本轮不加载任何正文，`nearest` 按发现层级 rank 确定性收敛（同分按技能名定序）；团队不存在→列出可用团队并禁止模型自选，专家 id 不在花名册→提示不得臆造成员。修复真实缺陷：团队名等于自家专家 id 时同名词条自我碰撞被误判歧义（词典按技能名去重）。`loadTeam` 增量返回 `rank`。新增配置 `mentionArbitration` + 环境变量，README/CHANGELOG 同步，测试 +16 例。
- M5-1 团队热更新（`src/watch.js`）：`registerProvider` 的 `control.invalidate()` + `node:fs` 分层非递归 watch（root / teamDir / teamDir/experts），变更后 debounce 失效技能目录缓存与 `@` 词典缓存，新增/修改团队不再需要重启会话；watch 不可用或报错时自动退化为 mtime+size 指纹轮询（CI Node18/20/22 × ubuntu/windows 可移植）。新增配置 `teamWatchEnabled`/`teamWatchDebounceMs`/`teamWatchPollIntervalMs`/`teamWatchMaxWatchers`（+ 4 个环境变量）；守护测试新增「配置键三处同步」规则（config.js / cordis.patch.yml / README 表）。单测 13 例 + 接线 e2e 3 例 + 真实 fs 冒烟，`npm test` 169/169。
- 内置团队改为 `njcb-digital-banking`（数字银行管理部，匿名单专家「部门负责人（一把手）」，`advice` 工作流）；删除示例团队 `web-review`。
- M2 `advice` 工作流模板：只读咨询、结构化建议报告（结论/依据/风险/待办）、合规立场与脱敏红线；`src/compose.js` 按 `manifest.workflow` 选择 schema。
- M1 `@专家` 文本检测（`src/mention.js`）：`agent/pre-step` 扫描本轮用户消息，命中花名册词条（技能名/团队名/专家 id/人设头衔括注/别名）注入等价 invocation + 技能全文；exact/prefix 匹配、最长优先、歧义反问、回合幂等、失败隔离。端到端已在真实 headless 会话验证（`tests/fixtures/e2e/`）。
- Wiki 增长治理：消费端冲突约定（advice 模板：同话题以较新条目为准，冲突必须双列报告）+ 离线归档脚本 `scripts/wiki-archive.mjs`（旧节移入 wiki-archive.md，活动文件留 LLM 压缩索引，自动备份、幂等、--dry-run）。
- M3 会话总结 → LLM Wiki（`src/wiki.js`）：专家派遣回合完成后，用 `ctx.llm.stream` 生成结构化总结，硬规则脱敏自检（身份证/手机号/银行卡/凭据赋值 + 自定义正则）通过后追加到 `<dshHome>/experts/wiki.md`；串行写队列、turn 幂等、失败只 warn 不影响主回合。端到端已在真实 headless 会话验证（@mention 注入 → lead 派遣 → wiki 落盘）。
- M4 外发门控（`src/egress.js`）：`tools/pre-execute` 按 `subagent/catalog` 血缘构建专家会话树，树内 deny `egressBlockedTools`（默认 web_search/web_fetch），主会话不受影响；deny 以模型可读中文说明返回并落 `plugin:dsh-experts/egress` 会话事件；`wikiReadEnabled=false` 时同一门控硬拦截专家子会话对 wiki 文件的 read/grep/glob/bash 访问；自身异常 fail-open 不卡工具管线。真实 headless e2e 已验证（tests/fixtures/e2e/m4-egress-e2e.json）。
- wiki 增长治理与消费端约定：`scripts/wiki-archive.mjs` 归档 CLI（时间阈值逐字节搬移旧章节 + LLM 蒸馏索引 + 备份/幂等）；advice 模板新增 wiki 冲突处理条款（较新条目优先、冲突显式列两版）；新增 `wikiReadEnabled` 读取端开关（false 时工作流指示忽略 wiki 材料，写端不受影响）。
- 工作流改为 lead-first：当前会话启动真实 lead subagent，由 lead 根据任务按需启动 specialist，并通过 `report` 返回最终报告。
- 修正工作流对 dsh `subagent` 工具的调用约定：人设与发现结构作为 prompt 协议传入，不再声称每次调用可动态传入不存在的 `persona`/`outputSchema` 参数。

## 0.1.0 (2026-08-16)

首个可交付版本。

- 引擎：`ctx.skills` provider 注册；团队发现四层根（项目 `.dsh/experts` > 自定义 `teamDirs` > 用户 `<dshHome>/experts` > 随包 `teams/`），同名按 rank 就近覆盖。
- 校验：`team.json` 严格 schema（未知键拒绝、路径逃逸拒绝、恰好一位 coordinator、升级引用闭合、fail-loud 错误消息）；`scripts/validate-team.mjs` 离线校验 CLI。
- 组装：技能 body = review 工作流模板 + 花名册 + 人设卡内联（四反引号围栏）+ 升级矩阵 + TEAM.md 约定；发现结果 JSON Schema（保守子集）供 subagent `outputSchema` 使用。
- 示例团队：`web-review`（tech-lead 协调者 + 前端/后端/测试/安全，5 条升级路由）。
- 脚手架：`scripts/new-team.mjs --name <team> [--from <team|路径>] [--root <dir>]`。
- 测试：单元 + 宪法守护（`npm test` / `npm run guard`）。
- 对抗审查修复（issue #5）：拒绝 Windows 盘符前缀与 NUL 的卡片路径（跨盘逃逸，P0）；TEAM.md 超限改为 fail-loud（原先被静默吞掉）；自由文本字段（description/whenToUse/modelHint/escalations.when）强制单行无管道符（防 markdown 注入）；卡片禁止 4+ 反引号围栏行；config 的 null 不再静默落默认值；symlink 团队目录可被发现；同名团队先去重后校验（有效低 rank 遮蔽坏团队）；错误码收敛为 `ERROR_CODES` 单一事实源并由守护双向同步。
