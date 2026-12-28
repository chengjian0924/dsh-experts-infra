// 协议自测客户端（不依赖宿主）：spawn server.mjs，走 initialize → tools/list → tools/call，
// 校验 MCP 必需子集与返回形状。用法：node mock-kb/smoke.mjs [--keep]
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const child = spawn(process.execPath, [join(HERE, 'server.mjs')], { stdio: ['pipe', 'pipe', 'pipe'] })

let buf = ''
const pending = new Map()
child.stdout.setEncoding('utf8')
child.stdout.on('data', (c) => {
  buf += c
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    if (!line) continue
    const msg = JSON.parse(line)
    const p = pending.get(msg.id)
    if (p) {
      pending.delete(msg.id)
      p(msg)
    }
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`))

let seq = 0
function rpc(method, params) {
  const id = ++seq
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  return new Promise((res, rej) => {
    pending.set(id, res)
    setTimeout(() => rej(new Error(`超时：${method}`)), 8000).unref?.()
  })
}
const notify = (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')

const results = []
const check = (label, ok, detail) => {
  results.push({ label, ok, detail })
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}\n`)
}

const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } })
check('initialize 回 protocolVersion/serverInfo', !!init.result?.protocolVersion && init.result?.serverInfo?.name === 'njcb-kb-mock', JSON.stringify(init.result?.serverInfo))
check('capabilities.tools 存在', !!init.result?.capabilities?.tools)
check('instructions 非空（会进系统提示）', typeof init.result?.instructions === 'string' && init.result.instructions.length > 0, `${init.result?.instructions?.length} 字符`)
notify('notifications/initialized')

const ping = await rpc('ping', {})
check('ping 可用', !!ping.result)

const list = await rpc('tools/list', {})
const names = (list.result?.tools || []).map((t) => t.name)
check('tools/list 四工具', names.join(',') === 'list_folders,list_files,read_file,search', names.join(','))
check('每个工具都有 inputSchema', (list.result.tools || []).every((t) => t.inputSchema?.type === 'object' && t.description))

async function tool(name, args) {
  const r = await rpc('tools/call', { name, arguments: args })
  if (r.error) return { rpcError: r.error.message, isError: true, text: r.error.message, json: null }
  const text = r.result?.content?.[0]?.text || ''
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* 错误回执是纯文本，无 json */
  }
  return { isError: r.result?.isError, text, json }
}

const f = await tool('list_folders', {})
check('list_folders = 13 个文件夹', f.json?.folderCount === 13, `folderCount=${f.json?.folderCount}`)
const deptFolder = f.json?.folders?.find((x) => x.fileCount >= 12)
check('部门文件夹含 36 份月报', !!deptFolder && deptFolder.fileCount === 36, `${deptFolder?.folder} fileCount=${deptFolder?.fileCount}`)
check('list_folders 回显月份区间', deptFolder?.periodFrom === '2024-01' && deptFolder?.periodTo === '2026-12', `${deptFolder?.periodFrom}…${deptFolder?.periodTo}`)
check('宏观战略文件夹存在', f.json?.folders?.some((x) => x.folder === '宏观战略'))

const NAME_RE = /^\d{4}-\d{2}数据治理部\.md$/
const lf = await tool('list_files', { folder: '数据治理部', monthFrom: '2026-10', monthTo: '2026-12' })
check('list_files 月份过滤', lf.json?.fileCount === 3, (lf.json?.files || []).join(' '))
check('文件名格式 YYYY-MM部门名称', (lf.json?.files || []).every((n) => NAME_RE.test(n)), (lf.json?.files || [])[0])
check('list_files 回显 periodRange', lf.json?.periodRange === '2026-10…2026-12', lf.json?.periodRange)

const lfAll = await tool('list_files', { folder: '综合管理部' })
check('未过滤时列出全部 36 个月', lfAll.json?.fileCount === 36, `fileCount=${lfAll.json?.fileCount}`)
const uw = lfAll.json?.uploadWindow
check('上传时间同一批次（窗口 ≤ 90 分钟）', !!uw && uw.spanMinutes <= 90, uw ? `${uw.earliest} ~ ${uw.latest}（${uw.spanMinutes} 分钟 / ${uw.count} 文件）` : 'uploadWindow 缺失')

const badMonth = await tool('list_files', { folder: '综合管理部', monthFrom: '2026-1' })
check('非法 monthFrom 报准确文案', badMonth.isError === true && /monthFrom 需形如/.test(badMonth.text), badMonth.text.slice(0, 60))

const revMonth = await tool('list_files', { folder: '综合管理部', monthFrom: '2026-12', monthTo: '2026-01' })
check('月份区间反向被拒', revMonth.isError === true && /区间反向/.test(revMonth.text), revMonth.text.slice(0, 60))

const rf = await tool('read_file', { folder: '数据治理部', file: '2026-12数据治理部.md' })
check('read_file 返回正文', typeof rf.json?.content === 'string' && rf.json.content.includes('问题数据整改累计'), `${rf.json?.bytes} 字节`)
check('正文含统计周期与上传时间', typeof rf.json?.content === 'string' && rf.json.content.includes('统计周期：2026-12') && /上传时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(rf.json.content))

const sc = await tool('search', { query: '可信数据空间' })
check('search 命中宏观材料', sc.json?.matchCount > 0 && sc.json.matches.some((m) => m.folder === '宏观战略'), `matchCount=${sc.json?.matchCount} fileMatchTotal=${sc.json?.fileMatchTotal}`)
check('search 按文件聚合且跨文件夹轮转', !!sc.json?.matches?.length && sc.json.matches.every((m) => m.hits >= 1 && (m.period === null || /^\d{4}-\d{2}$/.test(m.period))) && new Set(sc.json.matches.map((m) => m.folder)).size >= 2, `文件夹数=${new Set((sc.json?.matches || []).map((m) => m.folder)).size}`)

const macro = await tool('list_files', { folder: '宏观战略' })
check('宏观战略（无月份前缀）periodRange 为 null', macro.json?.periodRange === null && macro.json?.undated === true, `${macro.json?.periodRange} undated=${macro.json?.undated}`)

const esc = await tool('read_file', { folder: '../../etc', file: 'passwd' })
check('路径逃逸被拒（isError + 明确文案）', esc.isError === true && /非法路径/.test(esc.text), esc.text.slice(0, 60))

const miss = await tool('read_file', { folder: '宏观战略', file: '不存在的文件.md' })
check('文件不存在报准确名', miss.isError === true && /文件不存在/.test(miss.text), miss.text.slice(0, 60))

const badTool = await tool('no_such_tool', {})
check('未知工具返回 isError', badTool.isError === true)

const unknown = await rpc('resources/templates/list', {})
check('未知方法回 -32601（不崩）', unknown.error?.code === -32601, JSON.stringify(unknown.error))

child.stdin.end()
const failed = results.filter((r) => r.ok === false)
process.stdout.write(`\n合计 ${results.length} 项，失败 ${failed.length} 项\n`)
process.exit(failed.length ? 1 : 0)
