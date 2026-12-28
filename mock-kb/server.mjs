// 模拟 njcb-kb 知识库 MCP 服务器（stdio，零依赖，只用 Node 标准库）。
// 手写的 JSON-RPC 2.0 over stdio（换行分帧），实现 MCP 必需子集：
//   initialize / notifications/initialized / ping / tools/list / tools/call
// 供 dsh-mcp-client 以 transport: stdio 装载，模型侧工具名形如 mcp__njcb-kb__list_folders。
// 数据根目录：NJCB_KB_DIR 环境变量，缺省取本文件同级的 data/njcb-kb。
// 注意：dsh-mcp-client 装载前会先起一个临时探测进程（README「stdio negotiation starts a
// temporary probe process」），本服务器无状态、可重复启动， stdin 关闭即退出。

import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { join, dirname, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = process.env.NJCB_KB_DIR && process.env.NJCB_KB_DIR.trim() ? process.env.NJCB_KB_DIR.trim() : join(HERE, 'data', 'njcb-kb')
const SERVER_NAME = 'njcb-kb-mock'
const SERVER_VERSION = '0.1.0'
const MAX_READ_BYTES = 256 * 1024
const INSTRUCTIONS = [
  `模拟知识库 ${SERVER_NAME}（本地临时数据，非行内真实数据）。目录 ${ROOT}：12 个部门文件夹（月报，文件名形如 2026-12综合管理部.md）+ 1 个「宏观战略」文件夹。`,
  '工具：list_folders（列文件夹与文件数）、list_files（列某文件夹文件名，可按 YYYY-MM 月份区间过滤，并回显该批文件的上传时间窗口）、read_file（读单个文件全文）、search（关键词检索，返回命中片段）。',
  '数据为脚本确定性生成的模拟样本（每部门覆盖 2024-01…2026-12 共 36 个月，整库在同一批次补录上传），仅用于打通专家工作流；引用时必须标注「模拟数据」。',
].join('\n')

// ---------- 目录读取 ----------
function folders() {
  if (!existsSync(ROOT)) return []
  return readdirSync(ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort()
}
function filesIn(folder) {
  const dir = join(ROOT, folder)
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return []
  return readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.md'))
    .sort()
}
// 路径即边界：拒绝越界（.. / 绝对路径 / 分隔符 / NUL）
function safeJoin(folder, file) {
  const bad = (s) => typeof s !== 'string' || !s || s.includes('\0') || s.includes('..') || s.includes('/') || s.includes('\\') || /^[A-Za-z]:/.test(s)
  if (bad(folder) || (file !== undefined && bad(file))) return { error: '非法路径参数：只接受知识库内文件夹名与文件名，不接受路径分隔符或 ..' }
  const dir = join(ROOT, folder)
  if (!folders().includes(folder)) return { error: `文件夹不存在：${folder}（可用 list_folders 查看）` }
  if (file === undefined) return { dir }
  const p = join(dir, file)
  if (!existsSync(p) || !statSync(p).isFile()) return { error: `文件不存在：${folder}${sep}${file}（可用 list_files 查看）` }
  return { dir, path: p }
}
// 文件名即「YYYY-MM + 部门名称.md」，取前缀作期间标识（零填充，字典序＝时间序）
function periodOf(name) {
  const m = /^(\d{4}-\d{2})(?!\d)/.exec(name || '')
  return m ? m[1] : null
}
function fmtStamp(ms) {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
// 上传时间窗口：整库同一批次补录，故回显最早/最晚时刻与跨度分钟数，供「历史数据一次性补录」的时效判断
function uploadWindow(dir, list) {
  const ts = []
  for (const f of list) {
    try {
      ts.push(statSync(join(dir, f)).mtimeMs)
    } catch {
      /* 单文件 stat 失败不参与窗口计算 */
    }
  }
  if (!ts.length) return null
  const lo = Math.min(...ts)
  const hi = Math.max(...ts)
  return { earliest: fmtStamp(lo), latest: fmtStamp(hi), spanMinutes: Math.round((hi - lo) / 60000), count: ts.length }
}
function readText(path) {
  const st = statSync(path)
  if (st.size > MAX_READ_BYTES) return { text: readFileSync(path).subarray(0, MAX_READ_BYTES).toString('utf8') + '\n\n（已截断，文件超出单读上限）' }
  return { text: readFileSync(path, 'utf8') }
}

// ---------- 工具定义 ----------
const TOOLS = [
  {
    name: 'list_folders',
    description: '列出知识库全部文件夹及每个文件夹的文件数、最新文件名、月份覆盖区间（periodFrom…periodTo）。不返回正文。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_files',
    description: '列出某文件夹内的月报文件名（形如 2026-12综合管理部.md），附该批文件的上传时间窗口。可选按月份区间过滤，如 monthFrom="2026-10"、monthTo="2026-12"。',
    inputSchema: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: '文件夹名，须与 list_folders 返回的名称一致' },
        monthFrom: { type: 'string', description: '起始月份（含），形如 2026-10' },
        monthTo: { type: 'string', description: '结束月份（含），形如 2026-12' },
      },
      required: ['folder'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_file',
    description: '读取单个文件全文（Markdown）。',
    inputSchema: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: '文件夹名' },
        file: { type: 'string', description: '文件名，须带 .md 后缀' },
      },
      required: ['folder', 'file'],
      additionalProperties: false,
    },
  },
  {
    name: 'search',
    description: '按关键词检索知识库（空格分隔表「且」，大小写不敏感）。每个命中文件回一条（含期间、命中行数、首个命中行摘录），跨文件夹轮转取用，最多 limit 条。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词，如「可信数据空间」或「场景 调用」' },
        folder: { type: 'string', description: '可选，限定文件夹' },
        limit: { type: 'number', description: '最多返回条数，默认 12，上限 40' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
]

// ---------- 工具执行 ----------
function call(name, a = {}) {
  if (name === 'list_folders') {
    const rows = folders().map((f) => {
      const fs = filesIn(f)
      const ps = fs.map(periodOf).filter(Boolean)
      return { folder: f, fileCount: fs.length, latest: fs[fs.length - 1] || null, periodFrom: ps[0] || null, periodTo: ps[ps.length - 1] || null }
    })
    return { root: ROOT, folderCount: rows.length, folders: rows }
  }
  if (name === 'list_files') {
    const j = safeJoin(String(a.folder || ''))
    if (j.error) throw new Error(j.error)
    const MONTH_RE = /^\d{4}-\d{2}$/
    for (const k of ['monthFrom', 'monthTo']) {
      if (a[k] !== undefined && !MONTH_RE.test(String(a[k]))) throw new Error(`${k} 需形如 2026-12，收到 "${a[k]}"`)
    }
    let fs = filesIn(String(a.folder))
    const lo = a.monthFrom !== undefined ? String(a.monthFrom) : null
    const hi = a.monthTo !== undefined ? String(a.monthTo) : null
    if (lo && hi && lo > hi) throw new Error(`月份区间反向：monthFrom ${lo} 晚于 monthTo ${hi}`)
    if (lo !== null || hi !== null) {
      fs = fs.filter((f) => {
        const p = periodOf(f)
        if (p === null) return false
        if (lo !== null && p < lo) return false
        if (hi !== null && p > hi) return false
        return true
      })
    }
    const periods = fs.map(periodOf).filter(Boolean)
    return {
      folder: String(a.folder),
      fileCount: fs.length,
      files: fs,
      periodRange: periods.length ? `${periods[0]}…${periods[periods.length - 1]}` : null,
      undated: periods.length === 0 && fs.length > 0 ? true : undefined,
      uploadWindow: uploadWindow(j.dir, fs),
    }
  }
  if (name === 'read_file') {
    const j = safeJoin(String(a.folder || ''), String(a.file || ''))
    if (j.error) throw new Error(j.error)
    const { text } = readText(j.path)
    return { folder: String(a.folder), file: String(a.file), bytes: Buffer.byteLength(text, 'utf8'), content: text }
  }
  if (name === 'search') {
    const q = String(a.query || '').trim()
    if (!q) throw new Error('query 不能为空')
    const terms = q.split(/\s+/).map((t) => t.toLowerCase()).filter(Boolean)
    const limit = Math.min(Math.max(1, Number(a.limit) || 12), 40)
    const list = a.folder ? [String(a.folder)] : folders()
    // 每文件聚合成一条（命中行数 + 首个命中行），再按文件夹轮转取用：
    // 月报量级下（每部门 36 份）若按行返回，某个高频词会让一个部门吃满 limit，其他部门与「宏观战略」看不见。
    const buckets = []
    for (const f of list) {
      const j = safeJoin(f)
      if (j.error) throw new Error(j.error)
      const arr = []
      for (const file of filesIn(f)) {
        const { text } = readText(join(ROOT, f, file))
        const lines = text.split('\n')
        let first = null
        let hits = 0
        for (let i = 0; i < lines.length; i++) {
          const low = lines[i].toLowerCase()
          if (terms.every((t) => low.includes(t))) {
            hits++
            if (!first) first = { line: i + 1, excerpt: lines[i].trim().slice(0, 240) }
          }
        }
        if (first) arr.push({ folder: f, file, hits, line: first.line, excerpt: first.excerpt, period: periodOf(file) })
      }
      arr.sort((x, y) => (x.file < y.file ? -1 : 1))
      buckets.push(arr)
    }
    const total = buckets.reduce((n, b) => n + b.length, 0)
    const matches = []
    for (let round = 0; matches.length < limit; round++) {
      let moved = false
      for (const b of buckets) {
        if (b[round]) {
          matches.push(b[round])
          moved = true
          if (matches.length >= limit) break
        }
      }
      if (!moved) break
    }
    return { query: q, matchCount: matches.length, fileMatchTotal: total, truncated: total > matches.length, matches }
  }
  throw new Error(`未知工具：${name}`)
}

// ---------- JSON-RPC over stdio ----------
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let nl
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim()
    buffer = buffer.slice(nl + 1)
    if (!line) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      fail(null, -32700, 'Parse error')
      continue
    }
    handle(msg)
  }
})
process.stdin.on('end', () => process.exit(0))

function handle(msg) {
  const { id, method, params } = msg
  const isRequest = id !== undefined && id !== null
  if (method === 'initialize') {
    const pv = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18'
    return reply(id, {
      protocolVersion: pv,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      instructions: INSTRUCTIONS,
    })
  }
  if (method === 'ping') return reply(id, {})
  if (method === 'tools/list') return reply(id, { tools: TOOLS })
  if (method === 'tools/call') {
    const name = String(params?.name || '')
    try {
      const value = call(name, params?.arguments || {})
      return reply(id, { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], isError: false })
    } catch (err) {
      return reply(id, { content: [{ type: 'text', text: `工具执行失败：${err && err.message ? err.message : String(err)}` }], isError: true })
    }
  }
  if (method === 'resources/list') return reply(id, { resources: [] })
  if (method === 'prompts/list') return reply(id, { prompts: [] })
  if (!isRequest) return // 通知类（initialized / cancelled / progress）静默接受
  fail(id, -32601, `Method not found: ${method}`)
}
