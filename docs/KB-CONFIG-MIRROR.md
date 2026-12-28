# njcb-kb-mock ↔ kb-config 1.7.2 镜像对照台账

> 目标（m00001）：把仓库里的 `mock-kb/` 模拟知识库插件改成尽量贴合内网真实插件
> `kb-config-1.7.2.tgz` 的形态——**协议面、配置面、UI 面同构，只有「本地模拟」这一层实现不同**。
>
> 真实包解包位置：`.tmp/kb172/package/`（tarball 内容，只读取证，不改动）。
> 本轮按 m00169 拍板**只新增文件**，既有文件（`package.json`、`cordis.patch.yml`、
> `server.mjs`、`smoke.mjs`、`team.json`、`src/compose.js`、`tests/`）一律未动，
> 改动清单见 §5，等确认后再落盘。

## 1. 对齐度（已实测）

| 面 | 取证方法 | 结果 |
|---|---|---|
| MCP `tools/list` | 两个包各自的桥接脚本并排跑 stdio，逐条 JSON 比对 | **12 个工具全量字节一致**（名称、顺序、description、properties、required 全部相同），见 §2；2026-12-26 起 `kb_search`/`kb_import_docs` 补齐 6 项参数声明、其余逐字一致（§7 D13） |
| MCP `initialize` | 同上 | 协议版本 `2025-06-18` 与 `capabilities.tools.listChanged:false` 一致；仅 `serverInfo` 有意标注模拟（D6） |
| 未知工具 | `tools/call kb_nope` | 同样 `isError:true` + 「未知工具：kb_nope」 |
| 桥接错误语义 | 逐条 `--cli` 对照 | 未启用 `code:DISABLED`/exit 3、缺公钥点名 `KB_PUBLIC_KEY`、缺空间「需要 spaceId 或 spaceName」等**原文一致** |
| 宿主侧 `lib/index.js` | 逐行对照（含注释） | 与真实 599 行同构，多出 34 行全是模拟专有（`mock.json` 侧车、`enabledFlag`、`resolvePython`）；日志前缀 `[njcb-kb-mock]` |
| 设置页 `lib/client.js` | sed 归一化后 diff | 731→739 行；除 D2/D3 外逐行相同（含全部 placeholder、按钮文案、状态徽标、样式类名） |
| `bin/patch.mjs` | 逐段对照 | 198→252 行；新增只读 `discoverPython()`（D4），其余同构 |
| profile 补丁 | `patch/rows-*.yml` → 拼进 `cordis.patch.yml` | 与真实 77 行同构（89 行，多出的是模拟专有注释块），`serverName: kb`、`toolCallTimeoutMs:180000`、`failOnStartupError:false`、`reconnect` 全照抄 |
| 配置键集合 | FIELDS 对照 | 真实 16 键一字不差；模拟追加 2 键（D1），面板上不出现 |

自检入口：`node mock-kb/smoke-mirror.mjs` → 48 项断言（stdio 通路、12 工具面、fail-loud、写侧四件套往返、宿主侧导出面与三条路由、参数校验 8 项）。路由层测试件在 `.tmp/route-test.mjs`（假 ctx + 假 res，验证 GET/POST/405/请求体过大/字段归一化/拒绝用例）。

## 2. 12 个工具（真实 ↔ 模拟，逐条同声明）

工具名/描述/必填项逐字对齐；参数声明的 6 项补齐与校验层差异见 §7（2026-12-26 审计后加强，D12–D15）。

`kb_health` · `kb_list_spaces` · `kb_ask` · `kb_search` · `kb_query_knowledge` · `kb_find_files` ·
`kb_upload_files` · `kb_import_docs` · `kb_import_result` · `kb_delete_docs` · `kb_delete_result` · `kb_preview_url`

入参名以**真实桥接源码为准**（README 散文与源码不一致，已踩过一次坑）：

- `kb_upload_files` 入 `{files:[本地路径]}` → 出 `data[] = {fileName, filePath, size, sha1}`；模拟件把暂存写到状态目录下的 `mock-upload/<12hex>/<文件名>`（真实是网关返回 `tmp/…`，D5）。
- `kb_import_docs` 入 `{files:[filePath], spaceId|spaceName, categoryId?, tagList?…}`，也接受整段 `docInfo` 透传与 `bathId`（真实接口字段拼写如此）→ 出 `{docImportId, hint}`。
- `kb_import_result` 入 `{docImportId}` → `data[]` 每项 `status` 字符串 `"0"|"1"|"-1"`，成功后 `docId` 即 `knowledgeId`。
- `kb_delete_docs` 入 **`sourceFileIds`**（不是 docIds）→ 出 `{batchId, hint}`；`kb_delete_result` 入 `{batchId}` → `status` 数字 `0 处理中 / 1 已删除 / -1 失败`，未知标识幂等报错。
- `kb_preview_url` 入 **`knowledgeId`**（不是 docId）→ 出 `{previewUrl}`。
- `kb_find_files` 出 `{keyword, spaceIds, perSpace, total, count, list, hint}`，`list[].id` 回喂 `kb_ask.docIds` / `kb_search.docId`。
- **读侧口径（2026-12-25 实测，已写进 collector 手册）**：`kb_search` 命中在 `docPartItemIPage.records[]`（切片，非整篇）；
  `kb_ask` 要 `userId`+`model` 齐备（面板预填 `KB_USER_ID`，`KB_MODEL` 需自配），且模拟版按 `content` 里的主题词召回——
  「总结本份月报」这种空泛指令返回「知识库中未检索到…」，必须写成「\`<部门名> <YYYY-MM> 的关键指标、进展与风险」；
  `kb_find_files` 的 `keyword` 是单关键词模糊匹配标题，多词不表「且」（实测 `total:0`）。三条都有 smoke 断言兜着。
- **真实包的丢参是静默的（2026-12-26 假上游实测）**：`kb_search{docIds:[…]}`（真名 `docId`）→ 上游请求体里没有该字段、
  返回全库切片、`isError:false`；`kb_ask{spaceId}`、`kb_ask{topK}` 同理被吃掉。模拟件不再复刻这一点（§7 D12）。

## 3. 文件映射

| 真实 kb-config-1.7.2 | 模拟 njcb-kb-mock | 状态 |
|---|---|---|
| `package.json` 47L | `mock-kb/package.json` 56L | 已补装载声明（§5-C1 完成） |
| `lib/index.js` 599L | `mock-kb/lib/index.js` 633L | 新增（本轮） |
| `lib/client.js` 731L | `mock-kb/lib/client.js` 739L | 新增（本轮） |
| `bin/patch.mjs` 198L | `mock-kb/bin/patch.mjs` 252L | 新增（本轮） |
| `payload/kb_mcp_server.py` 1059L | `mock-kb/payload/kb_mcp_server.py` 1698L | 新增（上一轮）；多出的行数=本地目录语料引擎+侧车+状态目录 |
| `cordis.patch.yml` 77L | —（临时拼装件 `cordis.patch.kb.yml` 已删） | §5-C2 完成：交付物改为 `patch/rows-*.yml` + `bin/patch.mjs`，整份补丁由工具拼出；仓库旧 `mock-kb/cordis.patch.yml`（77L，Node-only 直连分支）按 §5-C5 保留并标注历史 |
| `patch/rows-mcp.yml` 58L / `rows-config.yml` 5L | `mock-kb/patch/rows-{mcp,config}.yml` 70L/5L | 新增（本轮）；另有模拟专有 `rows-node.yml` 19L（旧 Node 直连形，只读不装） |
| `README.md` 120L（真实包唯一文档） | `mock-kb/README.md` 82L | 已重写（§5-C4：月报口径 + 12 工具真名 + 接入/摘除/互斥） |
| —（真实包无 `docs/`） | `mock-kb/docs/DETAIL.md` 65L | **模拟件自加**：逐工具入参/回执形状，按实测校正 |
| — | `mock-kb/smoke-mirror.mjs` 218L | 新增（对齐自测，40 项，含 §2 读侧口径 7 项） |
| — | `mock-kb/README-MIRROR.md` 72L | 新增（本轮，字面量改动清单） |
| `LICENSE` | — | 模拟件 private 包，不带 |

## 4. 有意差异（每条都是刻意的，不是漏改）

- **D1 命名空间**：包名 `@local/njcb-kb-mock`、导出 `name='njcb-kb-mock'`、路由前缀 `/njcb-kb-mock/api/*`、日志前缀 `[njcb-kb-mock]`、`bin` 键 `njcb-kb-mock-patch`、补丁 `id: njcb-kb-mock-config`。**但 MCP `serverName` 保持 `kb`**——模型侧工具名与真实完全相同（`mcp__kb__kb_ask`），这样才能测出团队卡/技能文本对新工具面的真实反应。代价：同一 profile 里不能与真实 `kb-config` 并存（且 `mcp-kb` 行 id 同名，二选一）。
- **D2 落盘目录 `kb-mcp` → `kb-mcp-mock`**：`settingsPath`、桥接脚本副本、`mock.json` 侧车、`state/`、`public_key.pem` 全在 `$DSH_HOME/kb-mcp-mock/`，与真实安装互不覆盖，可同机排练。
- **D3 表单预填换成模拟值**：`DEFAULT_VALUES.KB_APP_CODE` 真实为 `"deepseek-harness"`，模拟换 `njcb-dbh-adptr-01`，并追加 `KB_LOGIN_NAME:'mock-user'`/`KB_USER_ID:'mock-0001'`/`KB_MODEL:'mock-rag-1'`；`styles.desc` 末尾追加一句「本插件为本地模拟库…」。真实那串 MIG 公钥占位原样保留。
- **D4 Python 解释器发现补齐**：真实 `command` 兜底只有 Windows 的 `…/dependencies/python/python.exe`（mac/linux 必起不来）。模拟改为四级：`KB_PYTHON` → `$DSH_HOME/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/{python3|python.exe}` → 同目录 `python.exe` → `PATH`。YAML 单行 `!!js` 只能做平台三元，带存在性探测的完整序在 `bin/patch.mjs` 的只读 `discoverPython()` 里，`--dry-run`/安装时打印命中项并对「KB_PYTHON 设了不在位」「全部落空」告警。真实台账里宿主自己的 `findMnemonCommand` 式 npm 软链坑（shebang 依赖 PATH 上有 node）同样规避：探测要求 `isFile()`。
- **D5 桥接后端**：真实走 HTTP 到内网适配服务（`KB_BASE_URL`，RSA token 换 25 分钟缓存）；模拟零网络，直读 `mock-kb/data/njcb-kb/` 的 437 篇/2598 段本地语料，公钥只做存在性校验，token 用假值。`KB_MOCK_DATA_DIR`/`KB_MOCK_STATE_DIR` 为模拟专有键（不进设置页表单，只在 `FIELDS` 归一化与补丁注释里）。写侧（上传/导入/删除）落**状态目录**，绝不写回仓库语料目录，避免污染确定性语料。
- **D6 `serverInfo` 标注**：`spark-kbms-mock` / `1.1.0-mock`，一眼可辨不是真服务；`kb_health` 载荷带 `mock:{dataDir,stateDir,spaces,categories,docs,parts,enabled}` 供面板显示语料规模。
- **D7 数据目录不进 DSH_HOME**：1.7MB/437 篇不复制；`installBridgeScript()` 复制脚本时同批写 `mock.json` 侧车记下语料真实位置（link 安装即仓库路径），桥接按 `env/settings > 侧车 > 包内默认` 取。因此 `rows-mcp.yml` 里 `KB_MOCK_DATA_DIR` 默认**注释掉**——写死会盖掉侧车指向不存在的目录。
- **D9 数组字段单值宽容**：`scope_docs` 七个过滤集走 `_as_list()` 归一，`docId:"doc-x"` 与 `docId:["doc-x"]` 等效。真实网关把值交上游按 ID 过滤，单值同样命中；模拟若直接 `set("doc-x")` 会拆成字符集合、过滤后**静默返回空结果**，比报错更难查——归一是贴合行为，不是放宽契约（smoke 有等效性断言）。
- **D11 页面文案落在 locale**：真实包只有 `package.json.description`（一句「DeepSeek Harness 插件：星火知识库接入…12 个 MCP 工具」），**无 `locale/`、无 `docs/`**；模拟件按本仓 dsh-experts 的约定自加 `locale/{zh,en}.json` 的 `meta.title/description`，DSH 插件页卡片读它（不是读 `package.json`），并把 `meta.detail` 指向 `docs/DETAIL.md`。踩过的坑（2026-12-25 用户发现）：整轮对齐改了 README/DETAIL/团队文本，**没改 locale** → 页面仍显示上一代「13 个文件夹 + list_folders/list_files/read_file/search」。改文案要 zh/en 两处同步，且 locale 随包装载读入，需重载（插件管理停用→启用，或重启宿主）才见效果。
- **D10 `kb_ask` 召回是关键词驱动**：真实版把问题交给内网 RAG（向量+ES），怎么问都能召回；模拟没有向量，`content` 里的主题词就是命中依据。刻意不做「无条件返回全文」的兜底——那会让 collector 误以为读到了原文；回执文案「知识库中未检索到…建议改用 kb_search 放宽 keyword」即模拟侧自查提示（与 D6 同源）。
- **D8 交付变体名保留原样**：`rows-mcp.yml` 注释里的 `kb-config-plugin`/`-key`/`-scope` 不改名——那是真实包的三个交付变体（公钥文件版 / 公钥可填版 / 检索范围版），属上游事实；只加「真实包变体」限定并注明模拟件只有一个交付形态（公钥可填版），不分变体。

## 5. 收敛清单（需要改既有文件，等确认后执行）

**C1 `mock-kb/package.json`** —— 当前缺装载声明，`lib/client.js` 不会被宿主装载：

```jsonc
{
  "main": "lib/index.js",                                  // + 新增
  "exports": {
    ".": "./lib/index.js",                                 // + 新增
    "./client": "./lib/client.js",                         // + 新增
    "./package.json": "./package.json",                    // + 新增
    "./locale/*.json": "./locale/*.json",                  // 保留（真实包无）
    "./icon": "./icon.svg"                                 // 保留（真实包无）
  },
  "bin": { "njcb-kb-mock-patch": "./bin/patch.mjs" },       // + 新增
  "files": [ /* 换成 */ "lib/", "bin/", "payload/", "patch/",
             "cordis.patch.yml", "data", "docs", "icon.svg", "locale/", "README.md" ],
  "engines": { "node": ">=22", "dsh": "^0.3.0-rc.3" },      // 真实是 >=22；本机 v24/v26，仓库其余仍 >=18 → 建议跟真实
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" }, "client": { "platform": "web" } } // + client
}
```

**C2 `mock-kb/cordis.patch.yml`（已完成 2026-12-25）** —— 用 `patch/rows-mcp.yml` + `patch/rows-config.yml` 拼装的新形覆盖（96 行：新头注释 + `- insert:` 两行 `njcb-kb-mock-config` / `mcp-kb`，尾部保留真实包同款悬挂注释）；旧 Node-only 形没留 `.bak`，而是收进 **`patch/rows-node.yml`**（头注释明示不被加载，可手工回退），临时文件 `cordis.patch.kb.yml` 已删。profile 侧无需清理：本机 `~/.dsh/profiles/desktop/cordis.patch.yml` 从未有 `njcb-kb` 行，补丁由 bundle 的 `dsh.bundle.patch` 装载时合成，改完重载 bundle 即生效。

**C3 团队侧收敛（已完成 2026-12-25）** —— `teams/njcb-digital-banking/team.json:9` `"server": "njcb-kb"` → `"kb"`（`src/manifest.js:259` 只校验 `[A-Za-z0-9_-]{1,32}`，短名合法；`src/config.js` 的 `mcpAllowServers` 默认为空＝不放行，改名无需动配置默认值）。`src/compose.js` collector 手册不再硬编码 `mcp__njcb-kb__*`：`collectorParts()` 新增 `server`/`toolPrefix`（值由 `composeTeamSkill` 透传的 `mcpServer: manifest.knowledge?.mcp?.server` 得出，无 knowledge 通道时降级为中性短语，绝不渲染 `undefined`）。手册步骤按镜像工具面重写：（2）判「当前自然月 C」；（3）`kb_list_spaces` 取 `spaceId`/`docqaId`/`categoryTree` → 逐部门 `kb_query_knowledge` 翻页取 `list[].{id,title,period,deliverTime}`，只有文件名片段时 `kb_find_files`；（4）水位线记 `YYYY-MM`，入采窗＝`水位线 < 期次 ≤ 上一个自然月（C−1）`；（5）重采窗按 `deliverTime` 向旧滚 N 周；（6）取要点走 `kb_ask`（`docIds` 数组、回执 `content`）或 `kb_search`（`docId`），并写明**没有整篇取原文的工具**；tag `week-W<NN>` → `period-<YYYY-MM>`；（10）状态 JSON `watermarkWeek` → `watermarkPeriod`；（11）宏观名单走「宏观战略」`categoryId`；（12）汇报口径「探测部门数」。kb 读侧分层与 lead 侧声明的「周次」同步改「期次」。13 份专家卡 + `TEAM.md` 同步（含「次月上旬统一上传」「截至 YYYY-MM 期」口径），`teams/` 内 `周报`/`周次`/`njcb-kb`/`文件夹` 已零残留。测试同步：`tests/compose.test.js`（`≤ W−2` → `上一个自然月（C−1）`，新增 `kb_list_spaces`/`没有整篇取原文的工具`/`` `mcp__kb__*` `` 断言 + 禁 `mcp__njcb-kb__` 残留）、`tests/advice.test.js`（`mcp__kb__`）。`npm test` 440 项全绿，`node scripts/validate-team.mjs teams/njcb-digital-banking` ok。
> 宪法提醒：MCP 工具命名规则要求 `mcp__<serverName>__<rawName>`，`serverName` 段是原文——`kb` 合法且更短，全名最长 `mcp__kb__kb_query_knowledge`（26 字符）不会触发截断加 hash。

**C4 文档（已完成 2026-12-25）** —— `mock-kb/README.md` 与 `mock-kb/docs/DETAIL.md` 重写为 12 工具面（真实工具名，含 `kb_upload_files`/`kb_import_docs`/`kb_import_result`/`kb_delete_docs`/`kb_delete_result`/`kb_preview_url` 写侧族）+ 月报数据映射 + 指向本台账与 `README-MIRROR.md` 的链接；旧的「与团队侧口径已知不一致」段落改成「已对齐」说明。`docs/HANDOVER.md` 的二·A 部署清单同步换名 `kb` 与月报口径。

**C5 旧 Node 分支去留（已按第二方案处理 2026-12-25）** —— `gen-data.mjs` 保留（437 篇月报语料的唯一生成器）；`server.mjs` + `smoke.mjs` + `patch/rows-node.yml` 原样留名不删（无 Python 环境时的手工回退），在 `mock-kb/README.md` 文件表里标注「历史 Node-only 分支，默认补丁不再引用」。改名会牵动 `rows-node.yml` 与本仓库 git 历史，收益不抵成本。

**C6 2026-12-26 真实包工具面审计 → 模拟件加强（已完成）** —— 用假上游 stdio 驱动真实包跑 38 + 18 场景（取证件 `.tmp/kb-audit-172/probe.py`、`probe2.py`），确认「声明 ↔ 实读 ↔ 下发」三处不一致，落地为 §7 的 D12–D15：`kb_mcp_server.py` 新增 `validate_arguments()`（必填、类型、enum、数值范围、未知键 + difflib 近似建议、显式 `null` 视未传、布尔按值归一、数字串归型、数组单值包装），并在 `list_tools()` 内按工具 `deepcopy` 后补齐 6 项声明、给 `keywordOperator` 加 `enum`；`kb_preview_url` 段值转义。同步文档：本台账 §1/§2/§7、`mock-kb/README.md`（工具面口径、字段名纪律、48 项）、`mock-kb/README-MIRROR.md`（48 项）、`mock-kb/docs/DETAIL.md`（`total` 语义、`docId` 单数、转义、参数名纪律段）。团队侧：`src/compose.js` collector 手册第（6）步加「字段名纪律」（`docIds` 复数 vs `docId` 单数，写错在真实包上静默退全库），`tests/compose.test.js` 加对应断言。`node mock-kb/smoke-mirror.mjs` 48 项全绿，`npm test` 441 项全绿。真实包未改（行内资产）。

## 6. 真实包里原样保留的缺陷（镜像未修，避免掩盖行内行为）
1. 头注释称前端加载 `/plugins/kb-config/client.js`，但真实 `lib/index.js` 只注册 3 条 `/kb-config/api/*` 路由，没有该路径。
2. placeholder 残留内网实物：「请联系张鹏获取」×2、`http://132.1.83.56:7550`、「F12 抓 save /ckb/spark 接口 payload」；`KB_MODEL` 候选（DeepSeek-V4/Qwen3.5-35B/27B）与模拟预填 `mock-rag-1` 不一致。
3. `DEFAULT_VALUES` 上方注释「内网知识库地址…是固定的」与模拟值矛盾。
4. `bin/patch.mjs --help` 的注释提取有缺陷（串首是 shebang，`^\/\*\*?` 不命中，会原样打印 `#!/usr/bin/env node` 与 `/**`）。
5. `rows-mcp.yml` 末行注释「── 2. 前端配置表单」编号与 `cordis.patch.yml` 实际顺序（config 行在前）错乱。
6. 页面 `h3`「知识库接入配置」与设置节名「知识库配置」不一致；`styles.ver` 硬编码「版本 D（1.7.2）· 适配 DSH 0.3.0-rc.3 及以上」。
7. `command` 兜底只有 Windows `python.exe`（mac/linux 必挂）——**唯一被 D4 修掉的一条**，因为模拟件要在本机跑起来。

## 7. 2026-12-26 真实包工具面审计 → 模拟件加强（D12–D15）

取证方式：假适配服务（记请求体、回固定形状）+ stdio 驱动**真实包** `payload/kb_mcp_server.py`，38 + 18 场景逐条对照
「模型可见声明 ↔ handler 实际读取 ↔ 发往上游的字段」。测试件 `.tmp/kb-audit-172/probe.py`、`probe2.py`（可重跑）。
真实包保持原样（行内资产，本仓无权改）；下面四条只落在模拟件。**偏离目的不是让模拟件更漂亮，而是让排练时暴露的错误
用法不会在真实库上变成无人察觉的假结论**——真实包这一类失败是静默的，正是宪法红线 2 禁止的形态。

| 编号 | 真实 kb-config 1.7.2 行为（实测） | 模拟件（已落地） | 为什么必须偏离 |
|---|---|---|---|
| D12 未知参数名 | handler 只读点名字段，声明里的 `additionalProperties:false` 没有任何执行者（`validateArguments()` 定义在 `:594`、全模块零调用）：`kb_search{docIds:[…]}`（真名 `docId`）被静默丢弃 → 范围退回全库、`isError:false` 照常返回切片 | `validate_arguments()` 按该工具 `inputSchema` 拒绝未声明键，报错文案用 difflib 给出最接近的可用参数名 | 「拼错字段名 → 拿到一批看似正常的错误范围结果」是最坏失败模式：模型据此写出的部门结论其实来自全库 |
| D13 参数声明补齐 | 代码支持但 `tools/list` 不声明：`kb_search.retrieveSource`(`:918`)、`kb_import_docs` 的 `separatorCustom`/`customMenu`/`isDefaultEditConf`/`downTime`/`extend`(`:1194-1195`) | 6 项全部补进声明，描述里注明「真实版代码支持但 1.7.2 未声明」 | D12 的严格校验会误伤这些真实包合法字段；补齐同时消掉「能用但看不见」的暗门 |
| D14 值归一 | 布尔走 Python 真值：`:820 extract=args.get("extract",True)` → `:867 if not extract:`，故 `extract:"false"`/`"0"` 判**真**、显式 `null` 判**假**；`type:""` 原样下发；`esTop:0` 与未传等效（`:842`）；字符串数字/裸单值数组原样透传 | 布尔按值认（`true/false/1/0/yes/no/是/否`，认不了报错）且显式 `null`＝未传；`integer`/`number` 宽容数字串、拒绝非数字；数组单值→`[值]`；`keywordOperator` 大小写折叠后校验 enum | 布尔与范围类参数猜错不留痕迹，只会让结论静默变向（返回聚合正文 vs 原始帧、检索条数被改） |
| D15 preview 拼接口 | `knowledgeId` 未转义直接拼进 URL（实测 `k-1/../getImportResult` 原样发出，可改写指向别的路径） | `quote(knowledgeId, safe="")` 段值转义 | 路径注入形态不该进教学件；真实包侧建议上游修 |

**未复刻、保持镜像的上游文档/UI 不实**（改动权在行内，模拟件只镜像不修）：
- `README.md:68` 称「总开关关闭后知识库工具从工具列表移除」——不实：`tools/list` 恒返回 12 个工具，`KB_ENABLED=false`
  只让 `tools/call` 回未启用文案。团队手册与排障说明不得依赖「关掉就看不见」。
- `kb_ask` 描述称 `loginName`/`userId`/`model` 默认取服务端配置——配置项缺失时原样报错上抛，**没有登录名兜底**；
  面板 `KB_MODEL` 的 placeholder「默认 DeepSeek-V4」同样是谎（无默认值）。
- 必填缺失（`content`/`keyword`/`spaceId`）的报错、分页钳制、写侧四件套往返与声明一致，这部分无需偏离。

**真实包的 P0（须上游修，模拟件已修）**：`command` 兜底只有 Windows 绝对路径 `python.exe`，且 `failOnStartupError:false`
⇒ 在 mac/linux 上该服务**静默**出现在列表里却永远没有任何工具。这条在 §6 第 7 项记为「唯一被 D4 修掉的一条」；
排障时凡遇「知识库工具一个都没有」，先查启动失败（`kb_health` 不通 + `listChanged:false`  ⇒ 重载后仍空即启动期失败）。
