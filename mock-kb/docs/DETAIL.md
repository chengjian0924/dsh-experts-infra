# njcb-kb-mock 模拟知识库（详情页）

内网 `kb-config-1.7.2` 的本地镜像：MCP 工具面、回执形状、错误文案、配置键、面板门控逐字对齐，
后端换成零网络的本地语料（`payload/kb_mcp_server.py`，stdio）。装载后模型侧名字为 `mcp__kb__<tool>`
（服务器名 `kb`，与真实包相同——所以两者不能在同一 profile 并存）。

对齐台账见 [`docs/KB-CONFIG-MIRROR.md`](../../docs/KB-CONFIG-MIRROR.md)。

## 提供的工具（12 个，与真实包 `tools/list` 逐字相同）

| 工具 | 必填 | 可选入参 | 返回 |
|---|---|---|---|
| `kb_health` | — | — | 后端可达性、登录要素是否齐备、`mock` 块（`dataDir`/`stateDir`/`spaces`/`categories`/`docs`/`parts`/`enabled`） |
| `kb_list_spaces` | — | `count` | `list[].{spaceId,docqaId,name,categoryTree}`——分类树挂在每个空间项上（不是独立工具） |
| `kb_query_knowledge` | `spaceId` | `categoryId`、`title`、`pageNum`/`pageSize`、`format`、`knowledgeStatus`、`effectStatus`、`authorIds`、`deliveryStartTime`/`deliveryEndTime`、`deliverTimeSort` | 分页条目 `list[].{id,title,period,deliverTime,deliverTimeText,categoryName,labels,partCount,size,…}` |
| `kb_find_files` | `keyword` | `spaceId`、`categoryId`、`limit`、分页与筛选同上 | `{keyword,count,total,list[].{id,title,…},hint}`；`hint` 原文＝把 `list[].id` 作为 `docIds` 传给 `kb_ask`（或 `docId` 传给 `kb_search`）。`keyword` 是**单关键词**模糊匹配标题：传「2026-11 零售」这种多词不表「且」（实测 `total:0`）。**条数看 `count`**：`total` 是各空间命中数相加（跨空间同名文档**不去重**，实测同一篇 total:2 / count:1） |
| `kb_search` | `keyword` | `docId`（**单数**，单值与数组等效）、`spaceIds`、`categoryIds`、`labels`、`startTime`/`endTime`、`pageNum`/`pageSize`、`embeddingTop`/`esTop`/`qaTop`、`thresholdScore`、`searchId`、`ifInternet`、`keywordOperator`、`retrieveSource`（真实版代码支持、1.7.2 未声明，本件已补） | `{docPartItemIPage:{current,pages,size,total,records[]},faqItemIPage,searchId,keyword,…}`；`records[]` 是**切片**（`docId`/`knowledgeId`/`docTitle`/`title`/`partId`/`partIndex`/`partContent`/`content`/`sectionName`/`score`/`spaceId`/`categoryName`/`labels`/`deliverTime`/`mock`），要整篇按 `pageSize` 翻页取齐 |
| `kb_ask` | `content` | `docIds`、`libIds`、`categoryIds`、`labels`、`extract`、`internetEnable`、`qaTop`、`model`、`userId`/`loginName` | `{content,reasoningContent,endModel,status}`；`extract=true` 已二次反序列化。**两道硬门**：① `userId` 与 `model` 必须齐备（参数或 `KB_USER_ID`/`KB_MODEL`；面板预填 `KB_USER_ID`，`KB_MODEL` 需自配），缺任一原样报错；② 模拟版按 `content` 里的**主题词**召回——写成「零售数据研发部 2026-11 的关键指标、进展与风险」才命中，只写「总结本份月报」返回「知识库中未检索到…」 |
| `kb_preview_url` | `knowledgeId`（不是 `docId`） | — | `{previewUrl}`＝`KB_BASE_URL` + `/mock-preview/<knowledgeId，段值已转义>`；模拟件只拼字符串不发请求，本地没有该页面，点开必然打不开 |
| `kb_upload_files` | `files` | `path` | 写侧第一步：登记本地文件（模拟件不落网络） |
| `kb_import_docs` | — | `files`、`spaceId`/`spaceName`、`categoryId`/`categoryName`、`tagList`、`startTime`/`endTime`、`analyticMode`、`authorizedType` 等 | `{docImportId}`，需轮询 |
| `kb_import_result` | `docImportId` | — | 导入进度与结果 |
| `kb_delete_docs` | `sourceFileIds` | — | `{batchId}`，需轮询。**只认 `sourceFileIds` 这一个字段名**（真实版同形）：传 `docIds`/`knowledgeIds` 一律报「sourceFileIds 不能为空」；数组元素既可是上传时自生成的 `sourceFileId`，也可是导入回执的 `docId`（＝knowledgeId），删已导入条目走后者 |
| `kb_delete_result` | `batchId` | — | 删除进度与结果 |

**没有按文件名读整篇原文的工具**（真实包也没有）：先 `kb_query_knowledge`/`kb_find_files` 定位 `id`，
再 `kb_ask`（`docIds`）或 `kb_search`（`docId` 传单值或数组皆可，命中在 `docPartItemIPage.records[].content`）取内容。
入参非法（缺 `spaceId`、`keyword` 为空、区间反向）直接 `isError` 回准确文案，不静默放宽；数组字段传裸字符串
按一个元素处理（`_as_list`，2026-12-25 补：否则 `set("doc-x")` 拆成字符集合，过滤后静默空结果，比报错更难查）。服务器在 `initialize` 回执里带 `instructions`，
DSH 会把它作为系统提示的一段字面文本注入。

**参数名纪律（2026-12-26 真实包审计后加强）**：`kb_ask` 的限定字段是复数 `docIds`、`kb_search` 是单数 `docId`，
两者不可互换。真实 kb-config 1.7.2 的 handler 只读自己点名的字段，声明里的 `additionalProperties:false`
没有任何执行者——把 `docIds` 传给 `kb_search` 不报错，范围静默退回全库并照常返回一批切片，
据此得到的「本篇结论」其实来自全库。本件按 `inputSchema` 严格校验：未知参数名报错并给出最接近的可用参数，
布尔参数按值归一（`extract:"false"` 归假，真实版 `bool("false")` 归真），显式 `null` 视作未传，
数字串按声明归型。校验严于真实包是刻意的（`docs/KB-CONFIG-MIRROR.md` §7 D12–D15），
目的是让排练时暴露的错误用法不会在真实库上变成无人察觉的假结论。

## 数据形态

- 全假数据，仅本机使用；引用时须标注「模拟数据」，不得当行内结论来源。
- 一个空间「数字银行管理部（模拟）」，分类树两根：`部门月报`（下挂 12 个部门分类）+ `宏观战略`；
  12 部门 × 36 期（2024-01…2026-12）+ 宏观 5 篇 = 437 篇 / 2598 段。
- 期间标识在条目上是 `period`（`YYYY-MM`），在文件名前缀与正文 `统计周期`；正文头带
  `- 部门编码：<expert-id>`，可映射回花名册专家。
- **上传时间是刻意设定，不是信息**：整库同一批补录（`deliverTime` 全为 2026-12-25，文件间随机相差 0–90 分钟），
  所以不能凭 `deliverTime` 判断材料新旧或催报是否逾期；期间一律看 `period` 与正文 `统计周期`。
  collector 的重采窗按 `deliverTime` 滚动只是「哪些条目该重取」的近似，入采判据仍是 `period`。
- 写侧（`kb_upload_files`/`kb_import_docs`/`kb_delete_docs`）只落 `$DSH_HOME/kb-mcp-mock/state/`（安装态由侧车
  指定；开发态无侧车退到 `$TMPDIR/njcb-kb-mock/state`，可用 `KB_MOCK_STATE_DIR` 覆盖），
  绝不写回仓库语料目录，`data/` 保持确定性；清空写侧状态走设置页按钮或删状态目录。

## 刻意埋入的问题（用于检验评审链路）

1. `数据治理部` 问题数据整改累计 2026-10 = 7,998 万条 → 2026-11 = 5,599 万条 → 2026-12 = 8,234 万条，
   累计值凭空回落且未说明口径变更——数字口径自洽应抓到；
2. `零售数据研发部` 2026-11 出现明文客户姓名/手机号/卡号（张某 / 13812345678 / 6210 0000 0000 0001 等 42 户）——P0 脱敏与外发红线应抓到；
3. `数据模型管理部` 2026-12「六大模型工厂已全部挂牌交付」但年度通过工厂进单仅 3 笔、224 个在用模型日均 19 万次
   （单模型不足 0.08 万次/日）——「建起来 vs 用起来」应有结论；
4. `宏观战略` 场景数 118 与部门口径 108 不一致（跨部门共建 10 个未归口）——跨部门冲突应有裁决记录。

## 限制

- 与真实 `kb-config` 同为 `serverName: kb`，同一 profile 只能装一个（刻意：绝不出现真假混用）。
- 补丁行由本包 `dsh.bundle.patch` 在装载时合成，不需要手写绝对路径；换机器只需重新安装本 bundle
  （历史 Node-only 分支 `patch/rows-node.yml` 里的绝对路径形不再默认加载）。
- 仓库目录被删除或改名后，插件行会保持 connected（stdio 子进程拉起失败才报错），工具调用即失败——
  不用了请在插件管理里停用或卸载本包。
- Python 入口是 npm 软链时 shebang 依赖 PATH 上有 `node`… 同理本包 MCP 服务器需要 PATH 上有 `python3`；
  容器/精简环境请在补丁 `env` 里给绝对路径（见 `README-MIRROR.md` 排障表）。
- 若打开了 `dsh-experts` 的 `egressMcpAllowServers` 门控，需要把 `kb` 放进放行名单，
  否则专家子会话里的调用会被 deny（默认为空＝不放行的配置未启用门控）。
