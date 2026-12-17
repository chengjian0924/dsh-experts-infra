import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { EventEmitter } from 'node:events'
import { buildRememberArgs, parseRememberReceipt, createMnemonAppender } from '../src/memory.js'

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
})
