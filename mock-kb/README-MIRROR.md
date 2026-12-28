# README-MIRROR —— kb-config 1.7.2「宿主半」机械镜像说明

本目录下的 `lib/client.js`、`bin/patch.mjs`、`patch/rows-config.yml`、`patch/rows-mcp.yml` 是内网真实插件
`kb-config@1.7.2` 对应文件的**机械镜像**：除下面逐条列出的字面量替换与三处有意差异外，其余内容逐字照抄
（含文案、校验、样式、注释、执行顺序）。`lib/index.js`（宿主路由半）不在本次镜像范围，由 lead 另行编写。

缩进：真实 `client.js` 用 tab，本镜像按仓库宪法改为两空格（`patch.mjs` 与两条 YAML 行原本就是两空格，未动）。
除此之外 `client.js` 的空白与真实文件逐行一致。

## 1. 贯穿全部文件的改名（机械替换）

| 类别 | 真实值 | 镜像值 |
|---|---|---|
| 包名 / 插件模块名 | `kb-config` | `@local/njcb-kb-mock`（YAML 行 `name:`、`window.__ModuleLoader__.load({id})`） |
| 插件内 cordis service / `export const name` | `kb-config` | `njcb-kb-mock-config`（体现在 YAML 行 `id:`；本镜像不含 index.js，故该字符串出现在 `patch/rows-config.yml`） |
| webServer 路由前缀 | `/kb-config/api/` | `/njcb-kb-mock/api/`（`client.js` 内 4 处调用：`/settings` GET+POST、`/test`、`/files/search`；请求体、响应体字段一律未动） |
| 设置节 id | `kb-config-settings` | `njcb-kb-mock-settings` |
| 设置节显示名 | `知识库配置` | `知识库配置（模拟）`（`label`、头部注释、`rows-mcp.yml` 两处文案、`patch.mjs` 收尾提示） |
| 磁盘目录 | `kb-mcp` | `kb-mcp-mock`（`settingsPath` / `KB_SETTINGS_FILE` / `KB_PUBLIC_KEY_FILE` / `args` 的 `dshHomePath(...)`、`patch.mjs` 的 `kbHome`、所有注释与提示文案） |
| bin 命令名 | `kb-config-patch` | `njcb-kb-mock-patch`（`patch.mjs` 头部标题与 5 条用法示例） |
| 上游变体名（仅注释） | `kb-config-plugin` / `-key` / `-scope` | **未改，保留原样**，只在前面加「真实包变体」限定并补一句「模拟件不分变体」——这三个名字是上游交付事实，不是本插件身份 |
| 路径写法 | 真实包混用 `<DSH_HOME>\kb-mcp\`、`%DSH_HOME%\kb-mcp\`、`$DSH_HOME\kb-mcp\` | 面向用户的文案统一为 `$DSH_HOME/kb-mcp-mock/…`，并在每处注明「Windows 下为反斜杠路径」 |

## 2. 三处有意差异（超出改名的唯一内容改动）

a) **`lib/client.js` 的 `DEFAULT_VALUES`**——保留真实包的三个预填槽位，值换成模拟值，并追加三项身份，使 `kb_ask` 开箱可用：

- `KB_BASE_URL: "http://127.0.0.1:8082"`（真实：内网适配服务地址）
- `KB_APP_CODE: "njcb-dbh-adptr-01"`（真实：`deepseek-harness`）
- `KB_PUBLIC_KEY: "MIIBIjAN…IDAQAB"`（真实那串 MIG 开头公钥**原样保留**作占位）
- 追加 `KB_LOGIN_NAME: "mock-user"`、`KB_USER_ID: "mock-0001"`、`KB_MODEL: "mock-rag-1"`

  每处上方各加一行注释「模拟专有：真实包不预填」。其余字段（`KB_SPACE_ID`、`KB_LIB_IDS`、`KB_CATEGORY_IDS`、
  `KB_DOC_IDS`、`KB_PAGE_SIZE`、`KB_EMBEDDING_TOP`、`KB_ES_TOP`、`KB_THRESHOLD_SCORE`、`KB_KEYWORD_OPERATOR`）
  仍留空，与真实包一致。

b) **设置节描述**（`KbConfigTab` 里 `styles.desc` 段落）末尾追加一句：
  「模拟库：数据来自本地 md 目录，不访问任何内网服务；工具面与真实 kb-config 1.7.2 一致，用于内网接入前的流程排练。」

c) **Python 解释器发现序**（`bin/patch.mjs` + `patch/rows-mcp.yml` 的 `command:`）：

- `patch.mjs` 新增只读探测函数 `discoverPython(dshHome, env, platform)`，发现序：
  `KB_PYTHON` → `$DSH_HOME/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3`
  （win32 为 `.../bin/python.exe`，并接着试 `.../python.exe`）→ PATH 上的 `python3` / `python`。
  `main()` 打印命中的解释器；全部落空时回显依次探测过的路径并提示导出 `KB_PYTHON`；`KB_PYTHON` 设了却不在位时单独告警。
  真实包没有这段逻辑（只有 `existsSync` 的原语探测），除新增该函数、`node:path` 多导入 `delimiter`、以及三条打印外，
  `patch.mjs` 其余流程逐字未动。
- `rows-mcp.yml` 的 `command:` 保持真实包的 `!!js "process.env.KB_PYTHON || dshHomePath(...)"` 形状，
  把原来 Windows 专用的 `'python.exe'` 末级改成按平台的三元式（win32 → `bin/python.exe`，否则 → `bin/python3`）。
  注意：`!!js` 单行内做不了存在性探测，所以补丁行只覆盖发现序第 2 级的平台正解；
  第 3 级（`.../python/python.exe`）与第 4 级（PATH）由 `patch.mjs` 的探测负责，不满意时导出 `KB_PYTHON` 即可覆盖本行。
- `args:` 仍保留真实包的 `process.env.KB_MCP_SCRIPT ||` 前缀，缺省改指 `dshHomePath('kb-mcp-mock', 'kb_mcp_server.py')`。
- `env:` 新增两项模拟专有（**默认注释掉**，同名环境变量优先）：
  `KB_MOCK_DATA_DIR`、`KB_MOCK_STATE_DIR`。不在补丁里写死的原因是语料目录由配置插件导入时写的
  `$DSH_HOME/kb-mcp-mock/mock.json` 侧车决定（link 安装即仓库 `mock-kb/data/njcb-kb`，1.7MB 不复制进 DSH_HOME），
  而桥接取值序是 `env/settings > 侧车 > 包内默认`——这里写死会把侧车盖掉、指到一个不存在的目录。
  需要换位置时取消注释即可（注释里保留原来的 `dshHomePath(...)` 写法）。
- `toolCallTimeoutMs: 180000`、`failOnStartupError: false`、`reconnect`（enabled/initialDelayMs 500/maxDelayMs 30000/maxAttempts 10）
  以及 `KB_TOKEN_CACHE_MINUTES: '20'`、`KB_HTTP_TIMEOUT: '120'` 全部照抄真实包。

## 3. 明确未改（本次对齐的核心）

`serverName: kb`、`mcp__kb__<tool>` 前缀写法、`kb_ask`/`kb_health` 等工具名引用、settings.json 的全部键名、
表单字段/分组/校验/提示语义、`TEXT_FIELDS`/`LIST_FIELDS`/`NUMBER_FIELDS`/`BOOL_FIELDS` 与 env→字段映射表、
「测试连接」与「文件范围检索」的交互流程、React 取自 `require('react')`、`window.__ModuleLoader__.load`、
`ctx.slots.inject('settings.section', …)`、`inject: ["slots"]` 声明、`order: 30`、零依赖。
`client.js` 未新增任何 `ctx.<服务名>` 读取，因此 `inject` 数组与真实包完全一致。

## 4. 自检

- `node --check`：`lib/client.js` → OK；`bin/patch.mjs` → OK（两者均复制到 `/tmp/*.mjs` 后检查；`client.js` 引用 `window`，只作语法检查）。
- `node bin/patch.mjs --dry-run --profile … --dsh-home …` → 退出 0，正确提取两条补丁块并打印 Python 探测结果。
- 目录内 grep：无残留 `kb-config`（本文件的对照表除外）、无残留 `/kb-config/api`、无残留裸 `kb-mcp/` 或 `kb-mcp\`（均为 `kb-mcp-mock`）。
- 全部新文件：UTF-8、LF、无 BOM、无 CR；两空格缩进；未修改任何已存在的文件。

## 5. 总台账

对齐度实测、12 工具面入参名口径、全部有意差异（D1–D15）、既有文件收敛清单（C1–C6）与
「真实包原样保留的缺陷」清单，统一在 [`docs/KB-CONFIG-MIRROR.md`](../docs/KB-CONFIG-MIRROR.md)。
自测入口：`node mock-kb/smoke-mirror.mjs`（48 项断言）。
