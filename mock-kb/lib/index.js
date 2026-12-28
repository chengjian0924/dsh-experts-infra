/**
 * njcb-kb 模拟知识库配置插件（宿主半侧）—— 镜像 kb-config 1.7.2 版本 D。
 *
 * 与真实包的 lib/index.js 逐段对齐：同一份 FIELDS 白名单、同样的
 * BOOL/LIST/NUMBER 分类校验、同样的原子写 settings.json、同样的三条路由。
 * 唯一的结构性差异是「宿主不再自己上网」：
 *
 *   真实版  testConnection / searchFiles 用 fetch 打 KB_BASE_URL 的
 *           /compatibility/health、/robot-njyh-xunfei/getToken、
 *           getPersonalSpaceAndCategory、queryByPage。
 *   模拟版  这两个函数改为 spawn 本地桥接脚本的 --cli 通道
 *           （kb_mcp_server.py --cli health|find_files --json '{...}'）。
 *
 * 这样做的理由有三条：
 *   1. 仓库宪法要求「引擎自身不做网络访问」，模拟件也遵守同一条边界；
 *   2. 凭据校验、分页、空间遍历这些逻辑只保留在桥接脚本一处，宿主与
 *      模型看到的行为必然一致（否则会出现面板能搜到、工具搜不到的分裂）；
 *   3. 离线可用：没有本地模拟服务常驻也能把面板三个按钮跑通。
 *
 * 路由（与真实版同构，前缀换成 /njcb-kb-mock/api）：
 *   GET  /njcb-kb-mock/api/settings        读取 <DSH_HOME>/kb-mcp-mock/settings.json
 *   POST /njcb-kb-mock/api/settings        校验并原子写入 settings.json
 *   POST /njcb-kb-mock/api/test            探活 + 走一遍桥接调用链
 *   POST /njcb-kb-mock/api/files/search    按文件名模糊检索，返回 id 供“文件范围”勾选
 *
 * settings.json 的键名与桥接脚本的环境变量同名，桥接脚本每次调用前重新读取，
 * 保存后无需重启 DSH。KB_DOC_IDS 是“默认文件范围”：模型没显式传 docIds/docId 时，
 * 桥接脚本会把这里保存的文件 id 作为问答/检索的范围。
 *
 * 插件配置（cordis.patch.yml 的 config）：
 *   settingsPath: 绝对路径；缺省为 <DSH_HOME>/kb-mcp-mock/settings.json
 */

import { promises as fsp } from 'node:fs'
import * as fsSync from 'node:fs'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

export const name = 'njcb-kb-mock'
export const inject = ['webServer']

/** 允许通过表单写盘的字段（与 kb_mcp_server.py 的环境变量同名）。 */
const FIELDS = [
  'KB_ENABLED',
  'KB_BASE_URL',
  'KB_APP_CODE',
  'KB_LOGIN_NAME',
  'KB_USER_ID',
  'KB_MODEL',
  'KB_PUBLIC_KEY',
  'KB_LIB_IDS',
  'KB_CATEGORY_IDS',
  'KB_DOC_IDS',
  'KB_SPACE_ID',
  'KB_PAGE_SIZE',
  'KB_EMBEDDING_TOP',
  'KB_ES_TOP',
  'KB_THRESHOLD_SCORE',
  'KB_KEYWORD_OPERATOR',
  // 模拟件专属：语料与写侧状态目录。真实版没有这两个键（它对接行内服务）。
  'KB_MOCK_DATA_DIR',
  'KB_MOCK_STATE_DIR'
]

/** 以“布尔”形式保存的字段。 */
const BOOL_FIELDS = new Set(['KB_ENABLED'])

/** 以“列表”形式保存的字段。 */
const LIST_FIELDS = new Set(['KB_LIB_IDS', 'KB_CATEGORY_IDS', 'KB_DOC_IDS'])

/**
 * 以“数字”形式保存的字段（1.6.1）。
 *
 * 前端留空表示“用脚本内置默认值”，此时不写这个键；填了就必须是范围内的数字。
 * 与 kb_mcp_server.py 的 RECALL_SPECS 一一对应，改范围时两边一起改。
 */
const NUMBER_FIELDS = {
  KB_PAGE_SIZE: { min: 1, max: 100, integer: true, label: '每页显示检索结果的最大数量' },
  KB_EMBEDDING_TOP: { min: 1, max: 50, integer: true, label: '向量检索召回数量' },
  KB_ES_TOP: { min: 0, max: 50, integer: true, label: '关键词检索召回数量' },
  KB_THRESHOLD_SCORE: { min: 0, max: 1, integer: false, label: '文档召回阈值' }
}

/** 多关键词逻辑的合法取值（接口文档 5.1）。 */
const KEYWORD_OPERATORS = new Set(['and', 'or'])

/** 列表字段上限：最多 50 个 ID，单个 ID 最长 128 字符。 */
const MAX_LIST_ITEMS = 50
const MAX_ID_LENGTH = 128

/** 请求体上限：短字符串 + 一段公钥 + 两个 ID 列表，64KB 足够。 */
const MAX_BODY = 64 * 1024

/** 安装目录：<DSH_HOME>/kb-mcp-mock（真实版是 kb-mcp，模拟件不复用同一份脚本）。 */
const INSTALL_DIRNAME = 'kb-mcp-mock'

/**
 * 模拟语料目录的包内缺省位置（../data/njcb-kb，即 mock-kb/data/njcb-kb）。
 * 装了包也成立：复制脚本时把它写进 mock.json 侧车，桥接脚本按侧车取路径。
 */
const BUNDLED_CORPUS = fileURLToPath(new URL('../data/njcb-kb', import.meta.url))

/** 默认 settings.json 路径：<DSH_HOME>/kb-mcp-mock/settings.json。 */
function resolveSettingsPath(config) {
  if (config && typeof config.settingsPath === 'string' && config.settingsPath) {
    return config.settingsPath
  }
  return path.join(dshHome(), INSTALL_DIRNAME, 'settings.json')
}

/** DSH_HOME 解析：与 harness 的 dsh-home-paths 同语义（$DSH_HOME 或 ~/.dsh）。 */
export function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

/** 包内自带的桥接脚本（market 安装后它在 node_modules/<包名>/payload/ 里）。 */
const BUNDLED_SERVER = fileURLToPath(new URL('../payload/kb_mcp_server.py', import.meta.url))

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

/**
 * 把包内桥接脚本同步到 <DSH_HOME>/kb-mcp-mock/kb_mcp_server.py，
 * 并同批写一份 mock.json 侧车（语料目录、状态目录、语料文件数）。
 *
 * 为什么需要：内网市场安装不会执行 bin/patch.mjs，而 MCP 行的 args 必须是一个
 * 稳定绝对路径（dshHomePath('kb-mcp-mock','kb_mcp_server.py')）。这里在模块导入时
 * 幂等复制一次：内容相同就不动，不同（升级了包）才原子替换，所以不需要用户
 * 手工拷文件。任何时候都不抛错——插件照常可用，只是桥接起不来时能在日志里看到原因。
 */
export function installBridgeScript(
  home = dshHome(),
  source = BUNDLED_SERVER,
) {
  const dir = path.join(home, INSTALL_DIRNAME)
  const target = path.join(dir, 'kb_mcp_server.py')
  let payload
  try {
    payload = readFileSync(source)
  } catch (error) {
    return { ok: false, reason: `包里没有 bridge 脚本：${String((error && error.message) || error)}` }
  }
  let current = null
  try { current = readFileSync(target) } catch { /* 第一次安装：目标还不存在 */ }
  if (current && current.length === payload.length && sha256(current) === sha256(payload)) {
    return { ok: true, changed: false, target }
  }
  try {
    mkdirSync(dir, { recursive: true })
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`
    writeFileSync(tmp, payload)
    try {
      renameSync(tmp, target)
    } catch {
      writeFileSync(target, payload)
      try { unlinkSync(tmp) } catch { /* 临时文件清不掉就算了 */ }
    }
    // 侧车只在脚本真正换过内容时重写，桥接脚本按它定位语料，免受安装方式影响。
    writeFileSync(path.join(dir, 'mock.json'), `${JSON.stringify(mockSidecar(dir), null, 2)}\n`, 'utf8')
    return { ok: true, changed: true, target }
  } catch (error) {
    return { ok: false, reason: `写不进 ${target}：${String((error && error.message) || error)}` }
  }
}

/** mock.json 侧车内容：桥接脚本据此找到语料与状态目录。 */
function mockSidecar(dir) {
  const value = { dataDir: BUNDLED_CORPUS, stateDir: path.join(dir, 'state') }
  try {
    value.dataFiles = countMarkdown(value.dataDir)
  } catch { /* 语料没生成也不影响脚本复制 */ }
  return value
}

function countMarkdown(root) {
  let total = 0
  const walk = (node) => {
    for (const entry of readdirSafe(node)) {
      const full = path.join(node, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) total++
    }
  }
  walk(root)
  return total
}

function readdirSafe(dir) {
  try {
    return fsSync.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

// 导入即同步：MCP 行在补丁里排在后面，此时脚本已经就位；重复导入或降级都不会破坏它。
try {
  const synced = installBridgeScript()
  if (!synced.ok) console.warn(`[njcb-kb-mock] 桥接脚本未就绪：${synced.reason}`)
  else if (synced.changed) console.log(`[njcb-kb-mock] 已同步桥接脚本 → ${synced.target}`)
} catch (error) {
  console.warn(`[njcb-kb-mock] 同步桥接脚本失败：${String((error && error.message) || error)}`)
}

/** 公钥规范化：去 BOM / 首尾空白，把字面 \n 还原成换行（与 Python 侧一致）。 */
export function normalizeKey(raw) {
  if (typeof raw !== 'string') return ''
  let text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim()
  if (text.includes('\\n') && !text.includes('\n')) text = text.replace(/\\n/g, '\n')
  return text.trim()
}

/**
 * 总开关规范化：接受布尔值、0/1，或 'true'/'false'/'yes'/'no'/'on'/'off'。
 * 无法识别的字符串抛错，避免拼错时被默默当成“关闭”。
 */
export function normalizeEnabled(raw) {
  if (typeof raw === 'boolean') return raw
  if (raw === 0 || raw === 1) return raw === 1
  if (typeof raw === 'string') {
    const text = raw.trim().toLowerCase()
    if (['true', '1', 'yes', 'on', 'enabled'].includes(text)) return true
    if (['false', '0', 'no', 'off', 'disabled', ''].includes(text)) return false
  }
  throw new Error('KB_ENABLED 只能是 true / false')
}

/**
 * ID 列表规范化：数组或“逗号/空白/中文标点分隔”的字符串 → 去空、去重、保序的数组。
 * 允许 0 个（返回 []），表示不限定检索范围。
 */
export function normalizeIds(raw) {
  let parts = []
  if (Array.isArray(raw)) parts = raw
  else if (typeof raw === 'string') parts = raw.split(/[\s,，;；、]+/)
  else return []
  const out = []
  for (const part of parts) {
    const value = String(part == null ? '' : part).trim()
    if (!value) continue
    if (value.length > MAX_ID_LENGTH) {
      throw new Error(`ID 过长（超过 ${MAX_ID_LENGTH} 个字符）：${value.slice(0, 24)}…`)
    }
    if (out.includes(value)) continue
    out.push(value)
  }
  if (out.length > MAX_LIST_ITEMS) {
    throw new Error(`ID 数量过多（最多 ${MAX_LIST_ITEMS} 个），请精简后再保存`)
  }
  return out
}

/** 统一的 JSON 响应。 */
function sendJson(res, status, value) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  })
  res.end(JSON.stringify(value))
}

/** 读取并解析请求体（空体视为 {}）。 */
async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  if (size === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/** 读取现有配置；文件不存在或损坏时返回 {}。 */
async function readSettings(file) {
  try {
    const raw = await fsp.readFile(file, 'utf8')
    const data = JSON.parse(raw)
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  } catch {
    return {}
  }
}

/** 只保留白名单字段并原子写入（tmp + rename），避免半写文件。 */
async function writeSettings(file, data) {
  const clean = {}
  for (const key of FIELDS) {
    if (BOOL_FIELDS.has(key)) {
      if (data[key] === undefined) continue
      // 总开关必须显式落盘，才能让桥接脚本立刻看到“关”。
      clean[key] = normalizeEnabled(data[key])
      continue
    }
    if (LIST_FIELDS.has(key)) {
      if (data[key] === undefined) continue
      if (!Array.isArray(data[key]) && typeof data[key] !== 'string') {
        throw new Error(`${key} 必须是 ID 数组或逗号分隔的字符串`)
      }
      // 空列表也要落盘：用户清空默认范围时需要能覆盖旧值。
      clean[key] = normalizeIds(data[key])
      continue
    }
    if (NUMBER_FIELDS[key]) {
      if (data[key] === undefined) continue
      // 留空 = 用脚本内置默认值：不写这个键，而不是写 0。
      if (data[key] === null || String(data[key]).trim() === '') continue
      const spec = NUMBER_FIELDS[key]
      const raw = data[key]
      const value = typeof raw === 'number' ? raw : Number(String(raw).trim())
      if (!Number.isFinite(value)) {
        throw new Error(`${spec.label}必须是数字（${key}）`)
      }
      if (spec.integer && !Number.isInteger(value)) {
        throw new Error(`${spec.label}必须是整数（${key}）`)
      }
      if (value < spec.min || value > spec.max) {
        throw new Error(`${spec.label}超出范围 ${spec.min}~${spec.max}（${key}）`)
      }
      clean[key] = value
      continue
    }
    if (key === 'KB_KEYWORD_OPERATOR') {
      if (data[key] === undefined) continue
      const value = String(data[key]).trim().toLowerCase()
      if (!value) continue
      if (!KEYWORD_OPERATORS.has(value)) {
        throw new Error('多关键词逻辑只能是 and 或 or（KB_KEYWORD_OPERATOR）')
      }
      clean[key] = value
      continue
    }
    if (typeof data[key] !== 'string') continue
    if (key === 'KB_PUBLIC_KEY') {
      const value = normalizeKey(data[key])
      if (!value) continue
      if (value.length < 64) {
        throw new Error('公钥内容过短（至少 64 个字符），请粘贴完整的 -----BEGIN PUBLIC KEY----- 内容')
      }
      if (value.length > 16 * 1024) {
        throw new Error('公钥内容过长（超过 16KB），请只粘贴公钥本身')
      }
      clean[key] = value
      continue
    }
    clean[key] = data[key].trim()
  }
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  await fsp.writeFile(tmp, `${JSON.stringify(clean, null, 2)}\n`, 'utf8')
  await fsp.rename(tmp, file)
  return clean
}

/* ------------------------------------------------------------------ *
 * 桥接调用（模拟件替换 fetch 的那一段）
 * ------------------------------------------------------------------ */

/**
 * 定位 Python 解释器。顺序与 bin/patch.mjs、真实 rows-mcp.yml 一致：
 * KB_PYTHON → DSH 自带运行时 → PATH 上的 python3 / python。
 * 模拟件跑在开发机与内网容器两处，硬编码 python.exe 会在一边失效。
 */
export function resolvePython() {
  const override = process.env.KB_PYTHON
  if (override) return override
  const runtime = path.join(
    dshHome(), 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python',
    process.platform === 'win32' ? 'python.exe' : 'bin/python3',
  )
  if (fsSync.existsSync(runtime)) return runtime
  return process.platform === 'win32' ? 'python' : 'python3'
}

/** 桥接脚本路径：安装副本优先，退回包内原件（开发态直接跑仓库）。 */
export function bridgeScript() {
  const installed = path.join(dshHome(), INSTALL_DIRNAME, 'kb_mcp_server.py')
  return fsSync.existsSync(installed) ? installed : BUNDLED_SERVER
}

/**
 * 以 --cli 通道调用桥接脚本，返回它打印的 JSON。
 *
 * 桥接脚本读参数的序是 settings.json > 环境变量，与真实版“入参覆盖已存配置”
 * 相反。所以这里不逐个塞 env，而是把合并后的表单值写成一次性 settings 文件，
 * 让 KB_SETTINGS_FILE 指过去——面板上改了没保存的值，试连接/试检索用的就是它。
 * 临时文件写不成（沙箱、只卷盘）才退回 env 下发，行为仍然可用只是未保存值不生效。
 */
export function runBridge(tool, args, settings, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const script = bridgeScript()
    if (!fsSync.existsSync(script)) {
      resolve({ ok: false, error: `找不到桥接脚本：${script}（点“保存配置”会自动同步）` })
      return
    }
    const env = { ...process.env, KB_MOCK_DATA_DIR: BUNDLED_CORPUS }
    const probe = writeProbeSettings(settings)
    if (probe) env.KB_SETTINGS_FILE = probe
    else {
      for (const [key, value] of Object.entries(settings || {})) {
        if (value === undefined || value === null || value === '') continue
        env[key] = typeof value === 'string' ? value : JSON.stringify(value)
      }
    }
    execFile(
      resolvePython(),
      [script, '--cli', tool, '--json', JSON.stringify(args ?? {}, null, 0)],
      { env, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (probe) { try { unlinkSync(probe) } catch { /* 临时文件清不掉就算了 */ } }
        const text = String(stdout || '').trim()
        let payload = null
        try { payload = JSON.parse(text) } catch { /* 非 JSON 走下面的错误分支 */ }
        if (payload && typeof payload === 'object') {
          resolve(payload)
          return
        }
        const reason = error && error.code === 'ETIMEDOUT'
          ? `桥接脚本响应超时（${Math.round(timeoutMs / 1000)} 秒）`
          : String((stderr || (error && error.message) || '')).trim().split('\n').slice(-1)[0] || '桥接脚本没有输出 JSON'
        resolve({ ok: false, error: `${reason}（脚本：${script}，Python：${resolvePython()}）` })
      },
    )
  })
}

/** 把本次表单值落成一次性 settings.json，返回路径；写不成返回 ''。 */
function writeProbeSettings(settings) {
  const entries = Object.entries(settings || {}).filter(([, value]) =>
    value !== undefined && value !== null && value !== '')
  if (!entries.length) return ''
  const file = path.join(os.tmpdir(), `njcb-kb-mock-settings-${process.pid}-${Date.now()}.json`)
  try {
    writeFileSync(file, `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`, 'utf8')
    return file
  } catch {
    return ''
  }
}

/** 去掉末尾斜杠，得到可拼接的基地址。 */
function normalizeBase(raw) {
  return String(raw == null ? '' : raw).trim().replace(/\/+$/, '')
}

/** 取表单/配置里的字符串值。 */
function pickText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 读取总开关的当前值（未填 = 未启用）。
 * 写盘走 normalizeEnabled 严格校验，读侧这里只放宽“没填”这一种情况，
 * 拼错的值仍然抛错——不能把手改坏的 settings.json 当成“关”静默过去。
 */
function enabledFlag(value) {
  if (value === undefined || value === null) return false
  return normalizeEnabled(value)
}

/**
 * 测试连接：真实版打 /compatibility/health 再验证 getToken；
 * 模拟版跑桥接的 health（语料与状态目录体检），三要素齐全时再走一次
 * list_spaces，把“取 token → 读空间”的链路也验一遍。
 */
export async function testConnection(body) {
  const settings = { ...body }
  const base = normalizeBase(settings.KB_BASE_URL) || '(模拟件内置地址)'
  if (!enabledFlag(settings.KB_ENABLED)) {
    return {
      ok: false,
      error: `知识库插件当前未启用，无法测试连接（服务地址 ${base}）。请先打开“启用知识库插件”开关并保存`,
    }
  }
  const health = await runBridge('health', {}, settings, 10000)
  if (!health.ok) {
    return { ok: false, error: `无法连接模拟服务：${health.error || health.message || '未知错误'}` }
  }
  const info = health.data || {}
  const stats = info.mock || info.stats || info
  const detail = [
    `模拟适配层在线（${info.server || 'spark-kbms-mock'} ${info.version || ''}）`.trim(),
    `语料 ${stats.docs || 0} 篇 / ${stats.parts || 0} 个分段`,
    `${stats.spaces || 0} 个空间、${stats.categories || 0} 个分类`,
  ].join('，')

  const appCode = pickText(settings.KB_APP_CODE)
  const loginName = pickText(settings.KB_LOGIN_NAME)
  const publicKey = normalizeKey(settings.KB_PUBLIC_KEY)
  if (!appCode || !loginName || !publicKey) {
    return {
      ok: true,
      status: health.status || 'UP',
      detail: `${detail}；填写 appCode、登录名和公钥后可进一步验证问答与检索`,
    }
  }
  const spaces = await runBridge('list_spaces', {}, settings, 15000)
  if (!spaces.ok) {
    return { ok: false, error: `模拟服务可达，但读取空间失败：${spaces.error || spaces.message || '未知错误'}` }
  }
  const list = Array.isArray(spaces.data) ? spaces.data : []
  if (!list.length) {
    return { ok: false, error: '模拟服务可达，但没有返回任何空间（语料目录为空？）' }
  }
  return {
    ok: true,
    status: health.status || info.status || 'AUTH_OK',
    detail: `${detail}；已按该配置读到 ${list.length} 个个人空间`,
  }
}

/** 文件名检索的规模上限：每个空间每页 20 条，最多 20 个空间，合并后最多 200 条。 */
const FIND_DEFAULT_PAGE_SIZE = 20
const FIND_MAX_LIMIT = 200
const FIND_MAX_SPACES = 20

/**
 * 按文件名模糊检索（真实版是 queryByPage 的 title 模糊查询）。
 *
 * 入参：{ keyword, spaceId?, categoryId?, format?, pageNum?, pageSize?,
 *         KB_BASE_URL?, KB_APP_CODE?, KB_LOGIN_NAME?, KB_PUBLIC_KEY? }
 * 返回：{ ok:true, keyword, spaceIds, total, count, list:[{id,title,format,spaceId}], truncated }
 * 空间选择顺序：入参 spaceId → 配置里的 KB_SPACE_ID → 全部个人空间（交给脚本逐个查、合并去重）。
 */
export async function searchFiles(params) {
  const body = params && typeof params === 'object' ? params : {}
  const keyword = pickText(body.keyword)
  if (!keyword) return { ok: false, error: '请输入要检索的文件名关键字（支持部分匹配）' }
  if (!enabledFlag(body.KB_ENABLED)) {
    return { ok: false, error: '知识库插件当前未启用，请先打开开关并保存' }
  }
  const args = { keyword, pageSize: FIND_DEFAULT_PAGE_SIZE, limit: FIND_MAX_LIMIT, spaces: FIND_MAX_SPACES }
  for (const key of ['pageNum', 'pageSize', 'categoryId', 'format', 'spaceId']) {
    if (body[key] !== undefined && body[key] !== null && String(body[key]).trim() !== '') args[key] = body[key]
  }
  const result = await runBridge('find_files', args, body, 20000)
  if (!result.ok) {
    return { ok: false, error: result.error || result.message || '检索失败（未识别的桥接回执）' }
  }
  const data = result.data || {}
  const list = Array.isArray(data.list) ? data.list : []
  const spaceIds = Array.isArray(data.spaceIds) ? data.spaceIds : []
  return {
    ok: true,
    keyword: data.keyword || keyword,
    spaceIds,
    perSpace: Array.isArray(data.perSpace) ? data.perSpace : [],
    total: Number.isFinite(data.total) ? data.total : list.length,
    count: list.length,
    truncated: list.length > FIND_MAX_LIMIT,
    list: list.slice(0, FIND_MAX_LIMIT),
    hint: data.hint,
  }
}

export function apply(ctx, config = {}) {
  const settingsFile = resolveSettingsPath(config)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/njcb-kb-mock/api/settings',
    handler: async (req, res) => {
      try {
        if (req.method === 'GET') {
          sendJson(res, 200, { ok: true, settings: await readSettings(settingsFile) })
          return
        }
        if (req.method === 'POST') {
          const body = await readBody(req)
          const saved = await writeSettings(settingsFile, body)
          const synced = installBridgeScript()
          sendJson(res, 200, { ok: true, settings: saved, bridge: synced })
          return
        }
        sendJson(res, 405, { ok: false, error: '仅支持 GET / POST' })
      } catch (error) {
        sendJson(res, 400, { ok: false, error: String((error && error.message) || error) })
      }
    }
  }), 'njcb-kb-mock: settings route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/njcb-kb-mock/api/test',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: '仅支持 POST' })
        return
      }
      try {
        const body = await readBody(req)
        // 已保存的配置打底，本次表单里改了但还没保存的值优先（空值不覆盖）
        const merged = { ...(await readSettings(settingsFile) || {}) }
        for (const [key, value] of Object.entries(body || {})) {
          if (value === '' || value == null) delete merged[key]
          else merged[key] = value
        }
        sendJson(res, 200, await testConnection(merged))
      } catch (error) {
        sendJson(res, 400, { ok: false, error: String((error && error.message) || error) })
      }
    }
  }), 'njcb-kb-mock: test route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/njcb-kb-mock/api/files/search',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: '仅支持 POST' })
        return
      }
      try {
        const body = await readBody(req)
        // 已保存的配置打底，本次表单里改了但还没保存的值优先（空值不覆盖）
        const merged = { ...(await readSettings(settingsFile) || {}) }
        for (const [key, value] of Object.entries(body || {})) {
          if (value === '' || value == null) delete merged[key]
          else merged[key] = value
        }
        sendJson(res, 200, await searchFiles(merged))
      } catch (error) {
        sendJson(res, 400, { ok: false, error: String((error && error.message) || error) })
      }
    }
  }), 'njcb-kb-mock: file search route')
}
