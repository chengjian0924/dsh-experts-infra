# mock-kb —— 本地模拟知识库插件（njcb-kb-mock）

内网 `kb-config-1.7.2.tgz` 的**本地镜像**：MCP 工具面、回执形状、错误文案、配置键、面板门控逐字对齐，
只把后端换成零网络的本地语料（Python stdio 服务器）。给 `dsh-experts` 的 njcb-digital-banking 团队
在没有真实知识库时跑通「知识纪律 + collector 采集 + 分域评审」。零 npm 依赖（Node 标准库 + Python 标准库）。

> 对齐台账（差异清单、验收方法、待收敛项）：[`docs/KB-CONFIG-MIRROR.md`](../docs/KB-CONFIG-MIRROR.md)
> 与 [`README-MIRROR.md`](README-MIRROR.md)（安装/排障速查）。本文件只讲数据形状与常用操作。

## 工具面（与真实包 `tools/list` 完全相同，服务器名 `kb`）

模型侧工具名为 `mcp__kb__<tool>`，12 个（名称、描述、必填项与真实包 `tools/list` 逐字相同；
参数声明另补齐 6 项「真实版代码支持但未声明」的字段，见 `docs/KB-CONFIG-MIRROR.md` §7）：

| 读侧 | 写侧 |
|---|---|
| `kb_health` · `kb_list_spaces` · `kb_query_knowledge` · `kb_find_files` · `kb_search` · `kb_ask` · `kb_preview_url` | `kb_upload_files` · `kb_import_docs` · `kb_import_result` · `kb_delete_docs` · `kb_delete_result` |

`kb_query_knowledge` 必填 `spaceId`；`kb_find_files`/`kb_search` 必填 `keyword`；`kb_ask` 必填 `content`。

**限定单篇时字段名不同**：`kb_ask` 用复数 `docIds`、`kb_search` 用单数 `docId`，写错在真实包上不报错——
它把不认识的参数当没传，检索范围静默退回全库，返回结果照常，于是「本篇结论」其实来自全库。本件已改为
直接报错并点名最接近的可用参数名（校验严于真实包，理由见 `docs/KB-CONFIG-MIRROR.md` §7）。
`kb_find_files` 的 `total` 是各空间命中数相加（跨空间同名文档不去重），判断「找到几篇」看 `count`。

**没有按文件名读整篇原文的工具**（真实包也没有）：定位用 `kb_query_knowledge` / `kb_find_files` 拿 `id`，
取内容用 `kb_search`（`docId` 传单值或数组皆可，命中在 `docPartItemIPage.records[].content`，翻页取齐）或 `kb_ask`
（`docIds`；需 `KB_USER_ID`+`KB_MODEL` 齐备，且 `content` 要带部门名/期次等主题词才召得中——空泛提问会返回「知识库中未检索到…」）。

## 文件

| 文件 | 作用 |
|---|---|
| `payload/kb_mcp_server.py` | **主分支**：stdio MCP 服务器（12 工具，镜像真实 `kb-config` 1.7.2 的工具面与错误文案） |
| `payload/adapters.py` · `payload/crypto.py` | 真实包原样拷入的两个文件（脱敏/分页/token 缓存、RSA 分块加密） |
| `lib/index.js` | 宿主插件：设置 namespace + 三条 `/njcb-kb-mock/api/*` 路由 + 导入即同步 + `mock.json` 侧车 |
| `lib/client.js` | 浏览器设置页（与真实面板同形：测试连接 / 导入知识库文件 / 清空写侧状态） |
| `bin/patch.mjs` · `patch/rows-*.yml` | profile 补丁器与补丁行（`mcp-kb` 行 `serverName: kb`） |
| `gen-data.mjs` | 语料生成器（确定性，重跑同结果） |
| `smoke-mirror.mjs` | 镜像面自测（48 项：12 工具 + 路由 + 门控 + 写侧往返 + 参数校验 8 项） |
| `server.mjs` · `smoke.mjs` · `patch/rows-node.yml` | **历史 Node-only 分支**（4 工具 `list_folders/list_files/read_file/search`），默认补丁不再引用，留作无 Python 环境的手工回退 |

## 数据形状

- 一个空间「数字银行管理部（模拟）」，分类树两根：`部门月报`（下挂 12 个部门分类）与 `宏观战略`。
- 每部门覆盖 2024-01…2026-12 共 36 期**月报**，文件名 `YYYY-MM部门名称.md`（例 `2026-12综合管理部.md`）；
  宏观战略 5 篇。合计 437 篇 / 2598 段。
- 正文头带 `- 部门编码：<expert-id>`（可映射回花名册专家）与 `- 统计周期：YYYY-MM（自然月）`。
- 上传节奏：整库同一批次补录（`- 上传时间：2026-12-25 10:57（全库同一批次补录，文件间随机相差 0–90 分钟）`），
  文件 mtime 同步落该时刻；条目 `deliverTime` / `deliverTimeText` 即该时刻，collector 的重采窗按它算。
- 语料里按红线埋入 4 组可检出的问题（口径冲突、同比基数缺失等），清单见 `docs/DETAIL.md`。

## 常用操作

```bash
# 重新生成语料（默认 2024-01..2026-12，--force 覆盖并清理旧文件）
node mock-kb/gen-data.mjs --force

# 只要近两年、上传集中在同一时刻
node mock-kb/gen-data.mjs --force --months 2025-01..2026-12 --upload-base 2026-12-20T10:00 --upload-window 0

# 镜像面自测（起 Python 子进程走一遍握手、12 工具、三条路由、门控与写侧往返）
cd mock-kb && DSH_HOME=/tmp/probe-home node smoke-mirror.mjs

# 不经宿主手工调工具
cd mock-kb && KB_ENABLED=true KB_APP_CODE=x KB_LOGIN_NAME=y KB_PUBLIC_KEY=$(python3 -c "print('0'*64)") \
  DSH_HOME=/tmp/probe-home python3 payload/kb_mcp_server.py --cli kb_list_spaces
```

## 接入 / 摘除

- 接入：把本目录作为 bundle 安装（插件管理 > Add plugin，或 `plugin_manager install_bundle`），
  运行 `node mock-kb/bin/patch.mjs` 写 profile 补丁行，重启宿主后新会话即可见 `mcp__kb__kb_*`；
  插件装载时会自动把语料同步进写侧状态目录（`mock.json` 里记着源目录）。详见 `README-MIRROR.md`。
- 换真实库：装真实 `kb-config` 前必须停用/卸载本包——两者 `serverName` 同为 `kb`，
  同一注册域重名的后一条会加载失败（刻意如此：绝不出现真假混用）。
- 摘除：插件管理里卸载 `@local/njcb-kb-mock`，再跑 `node mock-kb/bin/patch.mjs --undo`；
  写侧状态在 `$DSH_HOME/kb-mcp-mock/state/`，`data/` 不会被写、可直接删。
- 若设置了 `DSH_EXPERTS_EGRESS_MCP_ALLOW`（`egressMcpAllowServers`），名单里要有 `kb`。

## 与团队配置的对齐点

- `teams/njcb-digital-banking/team.json` 的 `knowledge.mcp.server = "kb"` ⇒ 工具名前缀 `mcp__kb__`
  （harness 实码 `publicToolName`，见 docs/seams.md §11）。
- collector 手册与 12 张专家卡已按**月报口径**改写：列清单走 `kb_query_knowledge`（分类树 12 部门 + 宏观战略），
  水位线记 `YYYY-MM`（入采窗＝上一个自然月），tag 用 `period-YYYY-MM`，重采窗按 `deliverTime` 向旧滚 N 周。
  2026-12-25 已收敛（原「按 ISO 周次判水位线会一条也命中不了」的已知不一致已消除）。
- 本包写侧（`kb_upload_files` / `kb_import_docs` / `kb_delete_docs` 及其 `*_result` 轮询）只落状态目录，不写回 `data/`，语料保持确定性。
