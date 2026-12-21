import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { EventEmitter } from 'node:events'
import {
  buildRememberArgs,
  parseRememberReceipt,
  createMnemonAppender,
  chunkContent,
  receiptInsightId,
  utf8ByteLength,
  MNEMON_MAX_CONTENT_BYTES,
} from '../src/memory.js'

const RECEIPT = JSON.stringify({ action: 'added', id: 'ins-1', importance: 3, category: 'context' })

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
    const appender = createMnemonAppender({ bin: 'mnemon', store: 'default', timeoutMs: 5000, spawnImpl: fake.spawnImpl })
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
    const appender = createMnemonAppender({ store: 'default', spawnImpl: fake.spawnImpl })
    await assert.rejects(
      appender.append('x'),
      (e) => e.code === 'MNEMON_WRITE_FAILED' && e.message.includes('exit 1') && e.message.includes('store locked'),
    )
  })

  it('spawn ENOENT fails loud naming bin and store', async () => {
    const fake = fakeSpawnFactory([{ spawnError: 'spawn /nope/mnemon ENOENT' }])
    const appender = createMnemonAppender({ bin: '/nope/mnemon', store: 'default', spawnImpl: fake.spawnImpl })
    await assert.rejects(
      appender.append('x'),
      (e) => e.code === 'MNEMON_WRITE_FAILED' && e.message.includes('/nope/mnemon') && e.message.includes('default'),
    )
  })

  it('timeout kills the child and fails loud', async () => {
    const spawnImpl = () => {
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => child.emit('close', null)
      return child
    }
    const appender = createMnemonAppender({ store: 'default', timeoutMs: 20, spawnImpl })
    await assert.rejects(appender.append('x'), (e) => e.code === 'MNEMON_WRITE_FAILED' && e.message.includes('timed out'))
  })

  it('exit 0 with non-JSON stdout fails loud instead of passing silently', async () => {
    const fake = fakeSpawnFactory([{ stdout: 'warning: not a receipt\n' }])
    const appender = createMnemonAppender({ store: 'default', spawnImpl: fake.spawnImpl })
    await assert.rejects(appender.append('x'), (e) => e.code === 'MNEMON_WRITE_FAILED' && e.message.includes('non-JSON'))
  })

  it('chunks an over-cap summary, keeps every piece under the byte cap, tags continuations', async () => {
    const receipt = (id) => JSON.stringify({ action: 'added', id })
    const fake = fakeSpawnFactory([{ stdout: receipt('ins-1') }, { stdout: receipt('ins-2') }, { stdout: receipt('ins-3') }])
    const appender = createMnemonAppender({ store: 'default', spawnImpl: fake.spawnImpl })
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
    const appender = createMnemonAppender({ store: 'default', spawnImpl: fake.spawnImpl })
    await assert.rejects(
      appender.append('字'.repeat(30000)), // 90000 字节 → 12 片，超 8 片安全阀
      (e) => e.code === 'MNEMON_CONTENT_OVERFLOW' && e.message.includes('safety valve'),
    )
    assert.equal(fake.calls.length, 0)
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
