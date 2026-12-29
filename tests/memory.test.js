import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { EventEmitter } from 'node:events'
import { join as pjoin, delimiter as pdelim } from 'node:path'
import {
  buildRememberArgs,
  parseRememberReceipt,
  createMnemonAppender,
  chunkContent,
  receiptInsightId,
  utf8ByteLength,
  mnemonBinCandidates,
  mnemonNpmLauncher,
  resolveMnemonBin,
  MNEMON_MAX_CONTENT_BYTES,
} from '../src/memory.js'

const RECEIPT = JSON.stringify({ action: 'added', id: 'ins-1', importance: 3, category: 'context' })

/** 桩：跳过真实文件系统发现，让 appender 用例与机器上装没装 mnemon 无关。 */
function stubResolve(command = 'mnemon') {
  return () => ({ command, argsPrefix: [], env: undefined, resolvedPath: command, launcher: false })
}

function fakeSpawnFactory(scripts) {
  const calls = []
  const spawnImpl = (bin, args, opts) => {
    const script = scripts[Math.min(calls.length, scripts.length - 1)] ?? {}
    calls.push({ bin, args, opts })
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = (signal) => {
      child.killed = signal
    }
    queueMicrotask(() => {
      if (script.spawnError !== undefined) {
        const error = new Error(script.spawnError)
        error.code = script.spawnErrorCode ?? 'ENOENT'
        child.emit('error', error)
        return
      }
      if (script.stdout !== undefined) child.stdout.emit('data', script.stdout)
      if (script.stderr !== undefined) child.stderr.emit('data', script.stderr)
      child.emit('close', script.exit ?? 0)
    })
    return child
  }
  return { spawnImpl, calls }
}

describe('buildRememberArgs', () => {
  it('content positional + store/cat/imp/source; --data-dir only when provided', () => {
    const args = buildRememberArgs({ content: '一条纪要', store: 'default', dataDir: '/base' })
    assert.equal(args[0], 'remember')
    assert.equal(args[1], '一条纪要')
    assert.deepEqual(
      args.slice(2),
      ['--store', 'default', '--cat', 'context', '--imp', '3', '--source', 'agent', '--data-dir', '/base'],
    )
    assert.ok(!buildRememberArgs({ content: 'x', store: 's' }).includes('--data-dir'))
  })

  it('empty content / missing store fail loud INVALID_CONFIG', () => {
    assert.throws(() => buildRememberArgs({ content: '', store: 's' }), (e) => e.code === 'INVALID_CONFIG')
    assert.throws(() => buildRememberArgs({ content: 'x', store: '' }), (e) => e.code === 'INVALID_CONFIG')
  })

  // 2026-12-29 拍板：留痕条目必须可按档别筛（origin/trigger/team），CLI 的 --tags 逗号分隔
  // 是实测可用形状（台账「mnemon CLI 写入限额与检索」行），所以逗号内嵌要在本地就拦掉。
  it('tags: --tags a,b appended, deduped, and never when empty', () => {
    const args = buildRememberArgs({ content: 'x', store: 's', tags: ['dsh-experts:wiki', 'origin:team', 'origin:team'] })
    const at = args.indexOf('--tags')
    assert.ok(at > 0, '--tags 应出现在参数里')
    assert.equal(args[at + 1], 'dsh-experts:wiki,origin:team')
    assert.ok(!buildRememberArgs({ content: 'x', store: 's', tags: [] }).includes('--tags'))
    assert.ok(!buildRememberArgs({ content: 'x', store: 's' }).includes('--tags'))
  })

  it('tags: 坏形状（含逗号、中文、前导分隔符、非数组）fail loud INVALID_CONFIG', () => {
    for (const bad of [['a,b'], ['中文标签'], [':lead'], [''], [null], [undefined, 1]]) {
      assert.throws(
        () => buildRememberArgs({ content: 'x', store: 's', tags: bad }),
        (e) => e.code === 'INVALID_CONFIG',
        `应拒绝 tags=${JSON.stringify(bad)}`,
      )
    }
    assert.throws(
      () => buildRememberArgs({ content: 'x', store: 's', tags: 'origin:team' }),
      (e) => e.code === 'INVALID_CONFIG',
    )
  })

  // 2026-12-21 本机实测：CLI 的 "max 8000" 计的是 UTF-8 字节（8100 汉字报成
  // content too long (24300 chars)），所以这里必须按字节拦。
  it('refuses an over-cap payload measured in bytes, not characters', () => {
    assert.throws(
      () => buildRememberArgs({ content: '超'.repeat(8100), store: 's' }),
      (e) => e.code === 'MNEMON_CONTENT_OVERFLOW' && e.message.includes('24300'),
    )
  })
})

describe('parseRememberReceipt', () => {
  it('accepts added (with id) and skipped receipts', () => {
    assert.equal(parseRememberReceipt(RECEIPT, 't').id, 'ins-1')
    assert.equal(parseRememberReceipt(JSON.stringify({ action: 'skipped' }), 't').action, 'skipped')
  })

  it('non-JSON / wrong shape / unknown action / added without id fail loud', () => {
    const bad = ['not json', 'null', '"x"', JSON.stringify({ action: 'merged' }), JSON.stringify({ action: 'added', id: '' })]
    for (const output of bad) {
      assert.throws(() => parseRememberReceipt(output, 'ctx'), (e) => e.code === 'MNEMON_WRITE_FAILED', `should reject: ${output}`)
    }
  })
})

describe('createMnemonAppender', () => {
  it('spawns the configured bin, resolves with the receipt, keeps FIFO order', async () => {
    const fake = fakeSpawnFactory([{ stdout: RECEIPT }, { stdout: JSON.stringify({ action: 'skipped' }) }])
    const appender = createMnemonAppender({ bin: 'mnemon', store: 'default', timeoutMs: 5000, spawnImpl: fake.spawnImpl, resolveBinImpl: stubResolve() })
    const results = await Promise.all([appender.append('甲'), appender.append('乙')])
    assert.equal(results[0].id, 'ins-1')
    assert.equal(results[1].action, 'skipped')
    assert.equal(fake.calls.length, 2)
    assert.equal(fake.calls[0].bin, 'mnemon')
    assert.ok(fake.calls[0].args.includes('default'))
    assert.equal(fake.calls[0].args[1], '甲')
    assert.equal(fake.calls[1].args[1], '乙') // 串行队列：第二个写在第一个完成后
  })

  it('non-zero exit fails loud with exit code and stderr in the message', async () => {
    const fake = fakeSpawnFactory([{ exit: 1, stderr: 'boom: store locked' }])
    const appender = createMnemonAppender({ store: 'default', spawnImpl: fake.spawnImpl, resolveBinImpl: stubResolve() })
    await assert.rejects(
      appender.append('x'),
      (e) => e.code === 'MNEMON_WRITE_FAILED' && e.message.includes('exit 1') && e.message.includes('store locked'),
    )
  })

  it('spawn ENOENT fails loud naming bin and store', async () => {
    const fake = fakeSpawnFactory([{ spawnError: 'spawn /nope/mnemon ENOENT' }])
    const appender = createMnemonAppender({ store: 'default', spawnImpl: fake.spawnImpl, resolveBinImpl: stubResolve('/nope/mnemon') })
    await assert.rejects(
      appender.append('x'),
      (e) => e.code === 'MNEMON_WRITE_FAILED' && e.message.includes('/nope/mnemon') && e.message.includes('default'),
    )
  })

  // 内网实况（2026-12-22 报障）：GUI 宿主进程的 PATH 里没有 mnemon。缺 CLI 必须在
  // spawn 之前就用可定位的错误说清「试了哪些路径、拧哪个旋钮」。
  it('an unlocatable CLI fails loud with the candidate list and never spawns', async () => {
    const fake = fakeSpawnFactory([{ stdout: RECEIPT }])
    const appender = createMnemonAppender({
      bin: 'mnemon',
      store: 'experts-wiki',
      spawnImpl: fake.spawnImpl,
      env: { PATH: '/usr/bin' },
      resolveBinImpl: (options) => resolveMnemonBin({ ...options, platform: 'linux', home: '/home/u', isExecutable: () => false }),
    })
    await assert.rejects(
      appender.append('x'),
      (e) =>
        e.code === 'MNEMON_CLI_NOT_FOUND' &&
        // 候选清单由 node:path 现拼（win32 runner 上是反斜杠），断言同源拼法，
        // 否则消息里明明列全了候选，只因为分隔符写法不同判红。
        e.message.includes(pjoin('/usr/bin', 'mnemon')) &&
        e.message.includes(pjoin('/home/u', '.local/bin', 'mnemon')) &&
        e.message.includes('wikiMemoryBin'),
    )
    assert.equal(fake.calls.length, 0, '定位失败不得先 spawn')
  })

  it('append(content, {tags})：标签随每次 remember 传下去，分片的每一片都带', async () => {
    const fake = fakeSpawnFactory([{ stdout: RECEIPT }, { stdout: RECEIPT }])
    const appender = createMnemonAppender({ store: 'experts-wiki', spawnImpl: fake.spawnImpl, resolveBinImpl: stubResolve() })
    const tags = ['dsh-experts:wiki', 'origin:single-expert', 'trigger:model', 'team:njcb-digital-banking']
    await appender.append('短纪要', { tags })
    assert.deepEqual(fake.calls[0].args.slice(-2), ['--tags', tags.join(',')])
    // 超限分片：两片都要带（否则第二片变成无标签条目，复用侧筛不出来）
    const fake2 = fakeSpawnFactory([{ stdout: RECEIPT }, { stdout: RECEIPT }])
    const appender2 = createMnemonAppender({ store: 'experts-wiki', spawnImpl: fake2.spawnImpl, resolveBinImpl: stubResolve() })
    await appender2.append('超'.repeat(MNEMON_MAX_CONTENT_BYTES), { tags })
    assert.ok(fake2.calls.length >= 2, '应发生分片')
    for (const call of fake2.calls) assert.deepEqual(call.args.slice(-2), ['--tags', tags.join(',')])
    // 不带 meta 的旧调用形状保持原样（file sink 与既有调用不受影响）
    const fake3 = fakeSpawnFactory([{ stdout: RECEIPT }])
    const appender3 = createMnemonAppender({ store: 'experts-wiki', spawnImpl: fake3.spawnImpl, resolveBinImpl: stubResolve() })
    await appender3.append('短纪要')
    assert.ok(!fake3.calls[0].args.includes('--tags'))
  })

  it('timeout kills the child and fails loud', async () => {
    const spawnImpl = () => {
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => child.emit('close', null)
      return child
    }
    const appender = createMnemonAppender({ store: 'default', timeoutMs: 20, spawnImpl, resolveBinImpl: stubResolve() })
    await assert.rejects(appender.append('x'), (e) => e.code === 'MNEMON_WRITE_FAILED' && e.message.includes('timed out'))
  })

  it('exit 0 with non-JSON stdout fails loud instead of passing silently', async () => {
    const fake = fakeSpawnFactory([{ stdout: 'warning: not a receipt\n' }])
    const appender = createMnemonAppender({ store: 'default', spawnImpl: fake.spawnImpl, resolveBinImpl: stubResolve() })
    await assert.rejects(appender.append('x'), (e) => e.code === 'MNEMON_WRITE_FAILED' && e.message.includes('non-JSON'))
  })

  it('chunks an over-cap summary, keeps every piece under the byte cap, tags continuations', async () => {
    const receipt = (id) => JSON.stringify({ action: 'added', id })
    const fake = fakeSpawnFactory([{ stdout: receipt('ins-1') }, { stdout: receipt('ins-2') }, { stdout: receipt('ins-3') }])
    const appender = createMnemonAppender({ store: 'default', spawnImpl: fake.spawnImpl, resolveBinImpl: stubResolve() })
    const content = Array.from({ length: 300 }, (_, i) => `小节 ${i}：这是一段用来撑破上限的中文纪要文本。`).join('\n') + '\n'
    assert.ok(utf8ByteLength(content) > MNEMON_MAX_CONTENT_BYTES, '构造用例本身必须超限')
    const out = await appender.append(content)
    assert.ok(fake.calls.length >= 2, '超限内容应分片写入')
    for (const call of fake.calls) assert.ok(utf8ByteLength(call.args[1]) <= MNEMON_MAX_CONTENT_BYTES)
    assert.ok(fake.calls[1].args[1].startsWith('[续 2/'), '续片要带标记')
    assert.ok(!fake.calls[0].args[1].startsWith('[续'), '首片不带标记')
    const stripped = fake.calls.map((call) => call.args[1].replace(/^\[续 \d+\/\d+\]\n/, ''))
    assert.equal(stripped.join(''), content, '分片必须无损')
    assert.equal(out.action, 'added')
    assert.equal(out.chunks, fake.calls.length)
    assert.equal(out.ids.length, fake.calls.length)
    assert.equal(out.id, 'ins-1')
  })

  it('safety valve: an absurd summary fails loud before any spawn', async () => {
    const fake = fakeSpawnFactory([{ stdout: RECEIPT }])
    const appender = createMnemonAppender({ store: 'default', spawnImpl: fake.spawnImpl, resolveBinImpl: stubResolve() })
    await assert.rejects(
      appender.append('字'.repeat(30000)), // 90000 字节 → 12 片，超 8 片安全阀
      (e) => e.code === 'MNEMON_CONTENT_OVERFLOW' && e.message.includes('safety valve'),
    )
    assert.equal(fake.calls.length, 0)
  })
})

describe('mnemonBinCandidates', () => {
  // PATH 分隔符与路径拼接都取运行平台现值：实现走的是 node:path 的 join/delimiter
  // （Windows 上 `;` 与反斜杠才是对的），用例若写死 POSIX 字面量，
  // 在 win32 runner 上会把正确实现判成失败。
  const env = { PATH: ['/a/bin', '/b/bin'].join(pdelim) }

  it('an explicit path is used verbatim and nothing else is tried', () => {
    assert.deepEqual(mnemonBinCandidates({ bin: '/srv/tools/mnemon', env, home: '/h' }), ['/srv/tools/mnemon'])
  })

  it('order = MNEMON_CLI_PATH → PATH → ~/.local/bin → common dirs', () => {
    const list = mnemonBinCandidates({ bin: 'mnemon', env: { ...env, MNEMON_CLI_PATH: '/opt/mnemon' }, home: '/h', platform: 'darwin' })
    assert.equal(list[0], '/opt/mnemon')
    assert.deepEqual(list.slice(1, 3), [pjoin('/a/bin', 'mnemon'), pjoin('/b/bin', 'mnemon')])
    assert.equal(list[3], pjoin('/h', '.local/bin', 'mnemon'))
    assert.deepEqual(list.slice(4), ['opt/homebrew/bin', 'usr/local/bin', 'usr/bin'].map((d) => pjoin('/', d, 'mnemon')))
  })

  it('a custom bin name is carried through the whole order', () => {
    const list = mnemonBinCandidates({ bin: 'mnemon-0.2.15', env, home: '/h', platform: 'linux' })
    const name = 'mnemon-0.2.15'
    assert.deepEqual(list, [
      pjoin('/a/bin', name), pjoin('/b/bin', name), pjoin('/h', '.local/bin', name),
      pjoin('/opt/homebrew/bin', name), pjoin('/usr/local/bin', name), pjoin('/usr/bin', name),
    ])
  })

  it('win32 skips the unix dirs and probes .exe first', () => {
    const list = mnemonBinCandidates({ bin: 'mnemon', env: { Path: 'C:\\tools' }, home: 'C:\\Users\\u', platform: 'win32' })
    assert.ok(list.some((p) => p.endsWith('mnemon.exe')))
    assert.ok(!list.some((p) => p.includes('/opt/homebrew')))
  })
})

describe('resolveMnemonBin', () => {
  it('takes the first executable candidate and spawns it directly', () => {
    const hitPath = pjoin('/a/bin', 'mnemon')
    const hit = resolveMnemonBin({
      bin: 'mnemon',
      env: { PATH: '/a/bin' },
      home: '/h',
      platform: 'linux',
      isExecutable: (p) => p === hitPath,
    })
    assert.deepEqual(hit, { command: hitPath, argsPrefix: [], env: undefined, resolvedPath: hitPath, launcher: false })
  })

  it('runs a JS launcher through execPath with ELECTRON_RUN_AS_NODE pinned (host parity)', () => {
    const launcher = '/usr/local/lib/node_modules/@mnemon-dev/mnemon/bin/mnemon.js'
    const hit = resolveMnemonBin({
      bin: launcher,
      env: { PATH: '/a/bin', ELECTRON_RUN_AS_NODE: 'stale' },
      execPath: '/opt/dsh/deepseek',
      isExecutable: () => true,
    })
    assert.equal(hit.command, '/opt/dsh/deepseek')
    assert.deepEqual(hit.argsPrefix, [launcher])
    assert.equal(hit.env.ELECTRON_RUN_AS_NODE, '1')
    assert.equal(hit.launcher, true)
  })

  it('a configured path that is not executable fails loud, and says it was configured', () => {
    assert.throws(
      () => resolveMnemonBin({ bin: '/srv/mnemon', env: {}, isExecutable: () => false }),
      (e) => e.code === 'MNEMON_CLI_NOT_FOUND' && e.message.includes('/srv/mnemon') && e.message.includes('DSH_EXPERTS_WIKI_MEMORY_BIN'),
    )
  })

  // 内网实况（2026-12-22）：PATH 里的 mnemon 是指向 bin/mnemon.js 的软链，shebang
  // `#!/usr/bin/env node`。按文件名扩展名判不出来（入口没有 .js 后缀），必须 realpath
  // 后认包——否则 spawn 出去报 exit 127 `env: node: No such file or directory`。
  it('a symlinked npm entry (no .js extension) is run through execPath, not via PATH node', () => {
    const real = '/opt/homebrew/lib/node_modules/@mnemon-dev/mnemon/bin/mnemon.js'
    const hit = resolveMnemonBin({
      bin: '/opt/homebrew/bin/mnemon',
      env: { PATH: '/usr/bin' },
      execPath: '/Applications/DSH.app/Contents/MacOS/DSH',
      isExecutable: () => true,
      realpathImpl: () => real,
      manifest: () => ({ name: '@mnemon-dev/mnemon', bin: { mnemon: 'bin/mnemon.js' } }),
    })
    assert.equal(hit.command, '/Applications/DSH.app/Contents/MacOS/DSH')
    assert.deepEqual(hit.argsPrefix, [real])
    assert.equal(hit.npmLauncher, true)
    assert.equal(hit.env.ELECTRON_RUN_AS_NODE, '1')
  })

  it('rejects a bin/mnemon.js that does not belong to the mnemon npm package', () => {
    const lookalike = '/srv/other-pkg/bin/mnemon.js'
    assert.equal(mnemonNpmLauncher(lookalike, { realpathImpl: () => lookalike, manifest: () => ({ name: 'other' }) }), null)
    assert.equal(mnemonNpmLauncher(lookalike, { realpathImpl: () => lookalike, manifest: () => undefined }), null)
    assert.equal(mnemonNpmLauncher('/usr/bin/mnemon', { realpathImpl: () => '/usr/bin/mnemon', manifest: () => ({}) }), null)
  })
})

describe('chunkContent', () => {
  it('returns the content untouched at or below the cap', () => {
    assert.deepEqual(chunkContent('短一条'), ['短一条'])
    const atCap = 'a'.repeat(MNEMON_MAX_CONTENT_BYTES)
    assert.equal(utf8ByteLength(atCap), MNEMON_MAX_CONTENT_BYTES)
    assert.deepEqual(chunkContent(atCap), [atCap])
  })

  it('packs whole lines losslessly, every piece within the cap', () => {
    const content = Array.from({ length: 200 }, (_, i) => `第 ${i} 行：中文纪要占位文本`).join('\n') + '\n'
    const chunks = chunkContent(content, 1000)
    assert.ok(chunks.length > 3)
    assert.equal(chunks.join(''), content)
    for (const chunk of chunks) assert.ok(utf8ByteLength(chunk) <= 1000)
  })

  it('hard-splits one over-long line at code-point boundaries', () => {
    const content = '纪'.repeat(1000) // 3000 字节，整行无换行
    const chunks = chunkContent(content, 800)
    assert.ok(chunks.length >= 4)
    assert.equal(chunks.join(''), content)
    for (const chunk of chunks) assert.ok(utf8ByteLength(chunk) <= 800)
  })

  it('never cuts a surrogate pair when hard-splitting', () => {
    const content = '🙂'.repeat(500) // 每码点 4 字节
    const chunks = chunkContent(content, 300)
    assert.equal(chunks.join(''), content)
    assert.ok(chunks.length >= 6)
    for (const chunk of chunks) {
      assert.ok(utf8ByteLength(chunk) <= 300)
      const lone = chunk.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')
      assert.ok(!/[\uD800-\uDFFF]/.test(lone), '分片处不得残留孤立代理')
    }
  })
})

describe('receiptInsightId', () => {
  it('added → id; skipped → replaced_id（幽灵 id 绝不外流）; chunked → 首个可解析 id', () => {
    assert.equal(receiptInsightId({ action: 'added', id: 'ins-1' }), 'ins-1')
    assert.equal(receiptInsightId({ action: 'skipped', id: 'ghost-9', replaced_id: 'ins-1' }), 'ins-1')
    assert.equal(receiptInsightId({ action: 'skipped', id: 'ghost-9' }), undefined)
    assert.equal(receiptInsightId({ action: 'partial', ids: ['a', 'b'], id: 'a' }), 'a')
    assert.equal(receiptInsightId(undefined), undefined)
    assert.equal(receiptInsightId(null), undefined)
  })
})
