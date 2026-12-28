#!/usr/bin/env node
// 模拟知识库 njcb-kb-mock 的对齐自测（不依赖宿主，可直接 node 跑）。
// 覆盖：MCP stdio 通路（initialize / tools/list / tools/call）、12 个 kb_* 工具逐个可调用、
// 未启用与缺公钥两条 fail-loud 路径、写侧四件套在临时状态目录里的往返、宿主侧 lib/index.js 的导出面与路由面。
// 全程只读仓库数据目录：状态一律写到 os.tmpdir()，跑完即删。
//
// 旧版 server.mjs 的冒烟见 smoke.mjs（保留给 Node-only 分支对照）。

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.join(HERE, 'payload', 'kb_mcp_server.py')
const PYTHON = process.env.KB_PYTHON || 'python3'
const TOOLS = [
  'kb_health', 'kb_list_spaces', 'kb_ask', 'kb_search', 'kb_query_knowledge', 'kb_find_files',
  'kb_upload_files', 'kb_import_docs', 'kb_import_result', 'kb_delete_docs', 'kb_delete_result', 'kb_preview_url',
]

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'njcb-mock-smoke-'))
let passed = 0
const failures = []

function check(label, ok, detail) {
  if (ok) {
    passed += 1
    console.log('  ✓', label)
  } else {
    failures.push(label)
    console.log('  ✗', label, detail ? '→ ' + String(detail).slice(0, 160) : '')
  }
}

function jsonRpc(child, id, method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
}

async function main() {
  console.log('== 1. MCP stdio 通路 ==')
  check('桥接脚本存在', fs.existsSync(SCRIPT), SCRIPT)

  const child = spawn(PYTHON, [SCRIPT], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, KB_ENABLED: 'true', KB_APP_CODE: 'njcb', KB_LOGIN_NAME: 'mock-user', KB_MOCK_STATE_DIR: stateDir },
  })
  let buf = ''
  const responses = new Map()
  child.stdout.on('data', (chunk) => {
    buf += chunk
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      try {
        const msg = JSON.parse(line)
        if (msg.id !== undefined) responses.set(msg.id, msg)
      } catch {}
    }
  })
  const waitFor = async (id, ms = 8000) => {
    const until = Date.now() + ms
    while (Date.now() < until) {
      if (responses.has(id)) return responses.get(id)
      await new Promise((r) => setTimeout(r, 50))
    }
    return null
  }

  jsonRpc(child, 1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } })
  const init = await waitFor(1)
  check('initialize 回显协议版本', init?.result?.protocolVersion === '2025-06-18', JSON.stringify(init))
  check('serverInfo 标注为模拟件', init?.result?.serverInfo?.name === 'spark-kbms-mock', JSON.stringify(init?.result?.serverInfo))

  jsonRpc(child, 2, 'tools/list', {})
  const list = await waitFor(2)
  const names = (list?.result?.tools || []).map((t) => t.name)
  check('tools/list 恰好 12 个 kb_*', names.length === 12 && TOOLS.every((t) => names.includes(t)), names.join(','))
  check('工具描述齐备', (list?.result?.tools || []).every((t) => typeof t.description === 'string' && t.description.length > 0))
  check('inputSchema 为 object', (list?.result?.tools || []).every((t) => t.inputSchema?.type === 'object'))

  jsonRpc(child, 3, 'tools/call', { name: 'kb_health', arguments: {} })
  const health = await waitFor(3)
  const htext = health?.result?.content?.[0]?.text || ''
  let hjson = {}
  try { hjson = JSON.parse(htext) } catch {}
  check('kb_health 返回 UP', hjson.status === 'UP', htext)
  check('kb_health 带 mock 统计（篇数/分段）', Number(hjson.mock?.docs) > 0 && Number(hjson.mock?.parts) > 0, htext)

  jsonRpc(child, 4, 'tools/call', { name: 'kb_nope', arguments: {} })
  const nope = await waitFor(4)
  check('未知工具 isError + 原文提示', nope?.result?.isError === true && /未知工具/.test(nope?.result?.content?.[0]?.text || ''), JSON.stringify(nope?.result))

  child.stdin.end()
  child.kill()

  console.log('== 2. CLI 通路：未启用 / 缺公钥 ==')
  const cli = (tool, args, env) => new Promise((resolve) => {
    const c = spawn(PYTHON, [SCRIPT, '--cli', tool, '--json', JSON.stringify(args || {})], {
      env: { ...process.env, KB_MOCK_STATE_DIR: stateDir, ...(env || {}) },
    })
    let out = ''
    c.stdout.on('data', (d) => { out += d })
    c.on('close', (code) => resolve({ code, out }))
  })

  const off = await cli('kb_health', {}, { KB_ENABLED: 'false' })
  const offJson = JSON.parse(off.out || '{}')
  check('未启用 → code:DISABLED 且 exit 3', offJson.code === 'DISABLED' && off.code === 3, off.out)
  check('未启用提示去「设置 → 知识库配置（模拟）」', /设置 → 知识库配置（模拟）/.test(offJson.error || ''), offJson.error)

  const noKey = await cli('kb_find_files', { keyword: '数据' }, { KB_ENABLED: 'true', KB_APP_CODE: 'njcb', KB_LOGIN_NAME: 'mock-user', KB_PUBLIC_KEY: '', KB_PUBLIC_KEY_FILE: '' })
  const noKeyJson = JSON.parse(noKey.out || '{}')
  check('缺公钥 → fail loud 点名 KB_PUBLIC_KEY', noKeyJson.ok === false && /KB_PUBLIC_KEY/.test(noKeyJson.error || ''), noKeyJson.error)

  console.log('== 3. 写侧四件套往返（临时状态目录） ==')
  const cfg = { KB_ENABLED: 'true', KB_APP_CODE: 'njcb', KB_LOGIN_NAME: 'mock-user', KB_PUBLIC_KEY: '-----BEGIN PUBLIC KEY-----\nSMOKEKEY' + 'A'.repeat(120) + '\n-----END PUBLIC KEY-----' }
  const tmpMd = path.join(stateDir, '冒烟文档.md')
  fs.writeFileSync(tmpMd, '# 冒烟文档\n\n模拟正文，仅用于验证上传与导入链路。\n', 'utf8')

  // 入参名严格取自真实桥接源码（不是 README 散文）：upload→filePath、import→spaceId+files、
  // preview_url→knowledgeId、delete_docs→sourceFileIds。
  const noSpace = JSON.parse((await cli('kb_import_docs', { files: ['mock-upload/x/冒烟文档.md'] }, cfg)).out || '{}')
  check('import 缺空间 → 原样报「需要 spaceId 或 spaceName」', noSpace.ok === false && noSpace.error === '需要 spaceId 或 spaceName', JSON.stringify(noSpace))

  const spaces = JSON.parse((await cli('kb_list_spaces', {}, cfg)).out || '{}')
  const space = spaces.data?.[0]
  const spaceId = space?.spaceId || space?.id
  check('list_spaces 返回 spaceId + docqaId + categoryTree', !!spaceId && !!space?.docqaId && Array.isArray(space?.categoryTree), JSON.stringify(spaces.data)?.slice(0, 120))

  const up = JSON.parse((await cli('kb_upload_files', { files: [tmpMd] }, cfg)).out || '{}')
  const filePath = up.data?.[0]?.filePath
  check('upload → data[].filePath 为暂存相对路径', typeof filePath === 'string' && filePath.startsWith('mock-upload/') && filePath.endsWith('冒烟文档.md'), JSON.stringify(up.data))
  check('upload → 带 fileName/size/sha1', up.data?.[0]?.fileName === '冒烟文档.md' && Number(up.data?.[0]?.size) > 0 && /^[0-9a-f]{40}$/.test(up.data?.[0]?.sha1 || ''), JSON.stringify(up.data?.[0]))

  const imp = JSON.parse((await cli('kb_import_docs', { files: [filePath], spaceId }, cfg)).out || '{}')
  const docImportId = imp.data?.docImportId
  check('import → 返回 docImportId + 轮询 hint', !!docImportId && /kb_import_result/.test(imp.data?.hint || ''), JSON.stringify(imp.data))

  let poll = JSON.parse((await cli('kb_import_result', { docImportId }, cfg)).out || '{}')
  check('import_result 首轮 status:"0" 解析中', String(poll.data?.[0]?.status) === '0', JSON.stringify(poll.data))
  await new Promise((r) => setTimeout(r, 3400))
  poll = JSON.parse((await cli('kb_import_result', { docImportId }, cfg)).out || '{}')
  const knowledgeId = poll.data?.[0]?.docId
  check('import_result 终态 status:"1" 且 docId 即 knowledgeId', String(poll.data?.[0]?.status) === '1' && !!knowledgeId, JSON.stringify(poll.data))

  const found = JSON.parse((await cli('kb_find_files', { keyword: '冒烟文档' }, cfg)).out || '{}')
  check('find_files 载荷形如 {keyword,total,count,list}', typeof found.data?.keyword === 'string' && Number.isInteger(found.data?.total) && Array.isArray(found.data?.list), JSON.stringify(found.data)?.slice(0, 120))
  check('导入后可按文件名检索到', (found.data?.list || []).some((i) => i.title === '冒烟文档'), JSON.stringify(found.data?.list))

  const prev = JSON.parse((await cli('kb_preview_url', { knowledgeId }, cfg)).out || '{}')
  check('preview_url → {previewUrl} 指向模拟主机', /^http:\/\/127\.0\.0\.1:8082\/mock-preview\//.test(prev.data?.previewUrl || ''), JSON.stringify(prev.data))

  const del = JSON.parse((await cli('kb_delete_docs', { sourceFileIds: [knowledgeId] }, cfg)).out || '{}')
  const batchId = del.data?.batchId
  check('delete → 返回 batchId + 轮询 hint', !!batchId && /kb_delete_result/.test(del.data?.hint || ''), JSON.stringify(del.data))
  await new Promise((r) => setTimeout(r, 1400))
  const delRes = JSON.parse((await cli('kb_delete_result', { batchId }, cfg)).out || '{}')
  check('delete_result 终态 status:1 已删除', Number(delRes.data?.[0]?.status) === 1, JSON.stringify(delRes.data))
  const gone = JSON.parse((await cli('kb_find_files', { keyword: '冒烟文档' }, cfg)).out || '{}')
  check('删除后检索不再返回该篇', !(gone.data?.list || []).some((i) => i.title === '冒烟文档'), JSON.stringify(gone.data?.list))
  check('状态写侧不污染仓库数据目录', !fs.existsSync(path.join(HERE, 'data', 'njcb-kb', '.mock-state')), stateDir)

  console.log('== 4. 宿主侧 lib/index.js 契约面 ==')
  const mod = await import(path.join(HERE, 'lib', 'index.js'))
  check('导出 name = njcb-kb-mock', mod.name === 'njcb-kb-mock', mod.name)
  check('inject = ["webServer"]', Array.isArray(mod.inject) && mod.inject.length === 1 && mod.inject[0] === 'webServer', JSON.stringify(mod.inject))
  check('apply 为函数', typeof mod.apply === 'function')
  const routes = new Map()
  mod.apply({ effect: (fn) => fn(), webServer: { register: (r) => routes.set(r.path, r) } })
  const paths = ['/njcb-kb-mock/api/settings', '/njcb-kb-mock/api/test', '/njcb-kb-mock/api/files/search']
  check('注册三条同构路由', paths.every((p) => routes.has(p)), [...routes.keys()].join(','))
  check('路由 kind = exact', paths.every((p) => routes.get(p)?.kind === 'exact'))
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  check('落盘目录为 kb-mcp-mock（与真实 kb-mcp 不撞）', fs.existsSync(path.join(home, 'kb-mcp-mock', 'kb_mcp_server.py')), home)
  check('桥接脚本与包内 payload 逐字节一致', (() => {
    const a = fs.readFileSync(SCRIPT); const b = fs.readFileSync(path.join(home, 'kb-mcp-mock', 'kb_mcp_server.py'))
    return a.length === b.length && a.equals(b)
  })())

  console.log('== 5. 读侧取内容口径（collector 手册依赖） ==')
  const listed = JSON.parse((await cli('kb_find_files', { keyword: '零售' }, cfg)).out || '{}')
  const target = (listed.data?.list || []).find((i) => String(i.title).startsWith('2026-11'))
  check('find_files 定位到某期部门月报条目', !!target?.id, JSON.stringify(listed.data?.list)?.slice(0, 120))
  const single = JSON.parse((await cli('kb_search', { keyword: '数据', docId: target?.id, pageSize: 3 }, cfg)).out || '{}')
  const page = single.data?.docPartItemIPage
  check('search 回执为 docPartItemIPage.records[]（切片）', Array.isArray(page?.records) && (page.records.length || 0) > 0
    && page.records.every((r) => r.docId === target?.id && typeof r.content === 'string'), JSON.stringify(page)?.slice(0, 160))
  const bare = JSON.parse((await cli('kb_search', { keyword: '数据', docId: [target?.id], pageSize: 3 }, cfg)).out || '{}')
  check('search 的 docId 单值与数组等效命中（_as_list 宽容）', Number(bare.data?.docPartItemIPage?.total) === Number(page?.total), `${bare.data?.docPartItemIPage?.total} vs ${page?.total}`)
  const noScopeArg = JSON.parse((await cli('kb_ask', { docIds: [target?.id], content: '零售数据研发部 2026-11 的关键指标' }, cfg)).out || '{}')
  check('ask 缺 userId/model → fail loud 点名的配置键', noScopeArg.ok === false && /KB_USER_ID|KB_MODEL/.test(noScopeArg.error || ''), noScopeArg.error)
  const asked = JSON.parse((await cli('kb_ask', { docIds: [target?.id], content: '零售数据研发部 2026-11 的关键指标、进展与风险', userId: 'smoke', model: 'mock-rag' }, cfg)).out || '{}')
  check('ask 带主题词 + userId/model → 据库内条目作答', asked.ok === true && !!asked.data?.content
    && !/未检索到/.test(asked.data.content) && /零售数据研发部/.test(asked.data.content), JSON.stringify(asked)?.slice(0, 160))
  const vague = JSON.parse((await cli('kb_ask', { docIds: [target?.id], content: '总结本份月报的关键数字、结论与风险', userId: 'smoke', model: 'mock-rag' }, cfg)).out || '{}')
  check('ask 空泛提问（无部门名/期次）→ 如实回「未检索到」', vague.ok === true && /未检索到/.test(vague.data?.content || ''), JSON.stringify(vague.data)?.slice(0, 120))
  const multi = JSON.parse((await cli('kb_find_files', { keyword: '2026-11 零售' }, cfg)).out || '{}')
  check('find_files 多关键词不表「且」（实测 total:0，故手册要求单关键词）', multi.ok === true && Number(multi.data?.total) === 0, JSON.stringify(multi.data)?.slice(0, 120))

  console.log('== 6. 参数校验（模拟件对真实 kb-config 1.7.2 的有意加强）==')
  const wrongName = JSON.parse((await cli('kb_search', { keyword: '数据', docIds: [target?.id] }, cfg)).out || '{}')
  check('search 误写 docIds（真名 docId）→ 报错点名最接近参数，不再静默退回全库',
    wrongName.ok === false && /不接受参数/.test(wrongName.error || '') && /docId/.test(wrongName.error || ''), wrongName.error)
  const healthExtra = JSON.parse((await cli('kb_health', { count: 1 }, cfg)).out || '{}')
  check('无参工具传参数也报错（真实版静默忽略）', healthExtra.ok === false && /不接受参数/.test(healthExtra.error || ''), healthExtra.error)
  const askCfg = { ...cfg, KB_USER_ID: 'smoke', KB_MODEL: 'mock-rag' }
  const falseStr = JSON.parse((await cli('kb_ask',
    { docIds: [target?.id], content: '零售数据研发部 2026-11 的关键指标、进展与风险', extract: 'false' }, askCfg)).out || '{}')
  check('ask extract:"false" 按字面量归假 → 返回原始帧（真实版 bool("false") 判真）',
    falseStr.ok === true && Array.isArray(falseStr.data?.frames) && falseStr.data?.content === undefined,
    JSON.stringify(falseStr.data)?.slice(0, 120) || falseStr.error)
  const nullArg = JSON.parse((await cli('kb_ask', { content: null, model: null }, askCfg)).out || '{}')
  check('必填参数显式 null 视作未传 → 点名 content（真实版 null 会把 extract 一类判假）',
    nullArg.ok === false && /缺少必填参数 content/.test(nullArg.error || ''), nullArg.error)
  const upperOp = JSON.parse((await cli('kb_search', { keyword: '数据', keywordOperator: 'AND' }, cfg)).out || '{}')
  check('keywordOperator:"AND" 大小写宽容（与真实版 .lower() 一致）', upperOp.ok === true, upperOp.error)
  const numStr = JSON.parse((await cli('kb_search', { keyword: '数据', pageSize: '3', startTime: '1700000000000' }, cfg)).out || '{}')
  check('数字串参数按声明归一（pageSize/startTime 不再是字符串）', numStr.ok === true, numStr.error)
  const badType = JSON.parse((await cli('kb_search', { keyword: '数据', startTime: '上个月' }, cfg)).out || '{}')
  check('非数字的时间戳 → 报错而不是原样透传', badType.ok === false && /startTime/.test(badType.error || ''), badType.error)
  const slash = JSON.parse((await cli('kb_preview_url', { knowledgeId: 'k-1/../getImportResult' }, cfg)).out || '{}')
  check('preview knowledgeId 段值转义（../ 不能改写 URL 指向）', slash.ok === true
    && !/\.\.\//.test(slash.data?.previewUrl || '') && /%2F/.test(slash.data?.previewUrl || ''), JSON.stringify(slash.data))

  console.log('')
  console.log(`通过 ${passed} 项，失败 ${failures.length} 项`)
  if (failures.length) {
    console.log('失败清单：')
    for (const f of failures) console.log('  -', f)
  }
  process.exitCode = failures.length ? 1 : 0
}

main().catch((err) => {
  console.error('冒烟脚本自身异常：', err)
  process.exitCode = 1
}).finally(() => {
  fs.rmSync(stateDir, { recursive: true, force: true })
})
