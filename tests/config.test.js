import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { liveCollectorEnabled, resolveConfig } from '../src/config.js'

describe('resolveConfig', () => {
  it('applies documented defaults', () => {
    const resolved = resolveConfig({})
    assert.equal(resolved.providerName, 'dsh-experts')
    assert.equal(resolved.dshHome, undefined)
  })

  it('wiki keys default as documented', () => {
    const resolved = resolveConfig({})
    assert.equal(resolved.wikiEnabled, true)
    assert.equal(resolved.wikiPath, 'wiki.md')
    assert.equal(resolved.wikiModel, 'follow')
    assert.equal(resolved.wikiTriggerScope, 'skill-load')
    assert.equal(resolved.wikiReadEnabled, true)
  })

  // 2026-12-23 内网报障「简单问题不走流程 → 记忆空间从不写入」的定版：
  // 默认档改为 skill-load（本轮装载过团队技能即算专家交互），
  // expert-label 保留为严格档，行为与旧默认逐字一致。
  it('wikiTriggerScope accepts every gate and rejects anything else', () => {
    assert.equal(resolveConfig({ wikiTriggerScope: 'skill-load' }).wikiTriggerScope, 'skill-load')
    assert.equal(resolveConfig({ wikiTriggerScope: 'expert-label' }).wikiTriggerScope, 'expert-label')
    assert.equal(resolveConfig({ wikiTriggerScope: 'expert-load' }).wikiTriggerScope, 'expert-load')
    assert.equal(resolveConfig({ wikiTriggerScope: 'any-subagent' }).wikiTriggerScope, 'any-subagent')
    for (const bad of ['always', '', 'SKILL-LOAD', null, 1]) {
      assert.throws(
        () => resolveConfig({ wikiTriggerScope: bad }),
        (e) => e.code === 'INVALID_CONFIG' && e.message.includes('wikiTriggerScope'),
        `wikiTriggerScope=${String(bad)} 必须 fail loud`,
      )
    }
  })

  it('wikiReadEnabled rejects wrong types and null', () => {
    assert.throws(() => resolveConfig({ wikiReadEnabled: 'yes' }), (e) => e.code === 'INVALID_CONFIG')
    assert.throws(() => resolveConfig({ wikiReadEnabled: null }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('wikiReadEnabled'))
  })

  it('rejects non-object config', () => {
    for (const bad of [null, 'x', 42, []]) {
      assert.throws(() => resolveConfig(bad), (error) => error.code === 'INVALID_CONFIG')
    }
  })

  it('rejects unknown keys with the allowed list in the message (typo protection)', () => {
    assert.throws(
      () => resolveConfig({ mentionEnbled: true }),
      (error) => error.code === 'INVALID_CONFIG' && error.message.includes('mentionEnbled') && error.message.includes('mentionEnabled'),
    )
  })

  it('removed custom-team keys fail loud as unknown keys (2026-12-17 decision)', () => {
    for (const removed of ['includeDefaultRoots', 'teamDirs', 'includeBundledTeams']) {
      assert.throws(
        () => resolveConfig({ [removed]: true }),
        (error) => error.code === 'INVALID_CONFIG' && error.message.includes(removed),
      )
    }
  })

  it('rejects wrong types per key', () => {
    assert.throws(() => resolveConfig({ providerName: '' }), (e) => e.code === 'INVALID_CONFIG')
    assert.throws(() => resolveConfig({ providerName: 7 }), (e) => e.code === 'INVALID_CONFIG')
    assert.throws(() => resolveConfig({ dshHome: '  ' }), (e) => e.code === 'INVALID_CONFIG')
  })

  it('null values fail loud instead of silently defaulting (YAML `key:` produces null)', () => {
    for (const key of ['providerName', 'dshHome']) {
      assert.throws(() => resolveConfig({ [key]: null }), (error) => error.code === 'INVALID_CONFIG' && error.message.includes(key))
    }
  })
})

describe('resolveConfig: M5-1 team watch keys', () => {
  it('defaults to an enabled watcher with documented intervals', () => {
    const resolved = resolveConfig({})
    assert.equal(resolved.teamWatchEnabled, true)
    assert.equal(resolved.teamWatchDebounceMs, 300)
    assert.equal(resolved.teamWatchPollIntervalMs, 5000)
    assert.equal(resolved.teamWatchMaxWatchers, 256)
  })

  it('accepts overrides and rejects bad types', () => {
    const resolved = resolveConfig({ teamWatchEnabled: false, teamWatchDebounceMs: 50, teamWatchPollIntervalMs: 1000, teamWatchMaxWatchers: 8 })
    assert.equal(resolved.teamWatchEnabled, false)
    assert.equal(resolved.teamWatchDebounceMs, 50)
    assert.equal(resolved.teamWatchPollIntervalMs, 1000)
    assert.equal(resolved.teamWatchMaxWatchers, 8)
    assert.throws(() => resolveConfig({ teamWatchEnabled: 'yes' }), (e) => e.code === 'INVALID_CONFIG')
    assert.throws(() => resolveConfig({ teamWatchDebounceMs: 0 }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('teamWatchDebounceMs'))
    assert.throws(() => resolveConfig({ teamWatchMaxWatchers: -1 }), (e) => e.code === 'INVALID_CONFIG')
    assert.throws(() => resolveConfig({ teamWatchPollIntervalMs: null }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('teamWatchPollIntervalMs'))
  })
})

describe('resolveConfig: M5-3 mentionArbitration', () => {
  it('defaults to ask and accepts nearest', () => {
    assert.equal(resolveConfig({}).mentionArbitration, 'ask')
    assert.equal(resolveConfig({ mentionArbitration: 'nearest' }).mentionArbitration, 'nearest')
    assert.throws(() => resolveConfig({ mentionArbitration: 'rank' }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('nearest'))
    assert.throws(() => resolveConfig({ mentionArbitration: null }), (e) => e.code === 'INVALID_CONFIG')
  })
})

describe('resolveConfig: M6 knowledge channel keys', () => {
  it('egressMcpAllowServers defaults to undefined (no MCP gating)', () => {
    assert.equal(resolveConfig({}).egressMcpAllowServers, undefined)
  })

  it('accepts MCP server names and freezes the list', () => {
    const resolved = resolveConfig({ egressMcpAllowServers: ['njcb-kb', 'second-server'] })
    assert.deepEqual(resolved.egressMcpAllowServers, ['njcb-kb', 'second-server'])
    assert.ok(Object.isFrozen(resolved.egressMcpAllowServers))
  })

  it('rejects non-arrays, non-strings, and invalid server names', () => {
    assert.throws(() => resolveConfig({ egressMcpAllowServers: 'njcb-kb' }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('array of MCP server names'))
    assert.throws(() => resolveConfig({ egressMcpAllowServers: [42] }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('array of MCP server names'))
    assert.throws(() => resolveConfig({ egressMcpAllowServers: ['bad name'] }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('MCP server name'))
    assert.throws(() => resolveConfig({ egressMcpAllowServers: [''] }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('MCP server name'))
    assert.throws(() => resolveConfig({ egressMcpAllowServers: null }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('egressMcpAllowServers'))
  })
})

describe('resolveConfig: P1 mnemon sink keys', () => {
  it('defaults to the file sink and the mnemon bin', () => {
    const resolved = resolveConfig({})
    assert.equal(resolved.wikiSink, 'file')
    assert.equal(resolved.wikiMemoryStore, undefined)
    assert.equal(resolved.wikiMemoryDataDir, undefined)
    assert.equal(resolved.wikiMemoryBin, 'mnemon')
  })

  it('wikiSink enum and the cross-field store requirement fail loud', () => {
    assert.equal(resolveConfig({ wikiSink: 'mnemon', wikiMemoryStore: 'default' }).wikiSink, 'mnemon')
    assert.throws(() => resolveConfig({ wikiSink: 'csv' }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('wikiSink'))
    assert.throws(() => resolveConfig({ wikiSink: 'mnemon' }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('wikiMemoryStore'))
  })

  it('wikiMemory* strings reject null/empty/non-string and accept values', () => {
    for (const field of ['wikiMemoryStore', 'wikiMemoryDataDir', 'wikiMemoryBin']) {
      assert.throws(() => resolveConfig({ [field]: null }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes(field))
      assert.throws(() => resolveConfig({ [field]: '' }), (e) => e.code === 'INVALID_CONFIG')
      assert.throws(() => resolveConfig({ [field]: 42 }), (e) => e.code === 'INVALID_CONFIG')
    }
    assert.equal(resolveConfig({ wikiMemoryDataDir: '/base' }).wikiMemoryDataDir, '/base')
    assert.equal(resolveConfig({ wikiMemoryBin: '/opt/homebrew/bin/mnemon' }).wikiMemoryBin, '/opt/homebrew/bin/mnemon')
  })
})

describe('resolveConfig: M10 collector keys', () => {
  it('defaults: off, experts-kb, 6h throttle, 4-week recollect window', () => {
    const resolved = resolveConfig({})
    assert.equal(resolved.collectorEnabled, false)
    assert.equal(resolved.kbMemoryStore, 'experts-kb')
    assert.equal(resolved.collectorMinProbeHours, 6)
    assert.equal(resolved.collectorRecollectWeeks, 4)
    // 2026-12-22 二次拍板（内网取证，docs/seams.md §20 S18）：状态不是文件——落
    // <dshHome> 采集子会话写不进（workspace-write 沙箱恒 EPERM），落工作区又把
    // 水位线绑死在单个项目目录上（换目录=重新全量）。默认是专用空间 experts-kb-state
    // 里的一条全局记忆，与会话工作目录无关。
    assert.equal(resolved.collectorStateStore, 'experts-kb-state')
  })

  it('strict boolean and positive ints', () => {
    assert.throws(() => resolveConfig({ collectorEnabled: 'yes' }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('collectorEnabled'))
    assert.throws(() => resolveConfig({ collectorEnabled: null }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('collectorEnabled'))
    assert.throws(() => resolveConfig({ wikiSink: 'mnemon', wikiMemoryStore: 's', collectorMinProbeHours: 0 }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('collectorMinProbeHours'))
    assert.throws(() => resolveConfig({ wikiSink: 'mnemon', wikiMemoryStore: 's', collectorRecollectWeeks: -1 }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('collectorRecollectWeeks'))
    assert.throws(() => resolveConfig({ wikiSink: 'mnemon', wikiMemoryStore: 's', kbMemoryStore: '  ' }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('kbMemoryStore'))
  })

  it('collectorEnabled requires wikiSink=mnemon (fail loud, no dead policy)', () => {
    assert.throws(
      () => resolveConfig({ collectorEnabled: true }),
      (e) => e.code === 'INVALID_CONFIG' && e.message.includes('collectorEnabled requires wikiSink'),
    )
    assert.throws(
      () => resolveConfig({ wikiSink: 'file', collectorEnabled: true }),
      (e) => e.code === 'INVALID_CONFIG' && e.message.includes('collectorEnabled requires wikiSink'),
    )
    assert.equal(resolveConfig({ wikiSink: 'mnemon', wikiMemoryStore: 'experts-wiki', collectorEnabled: true }).collectorEnabled, true)
  })

  it('accepts a volatile live ref at apply time and keeps the raw handle (M12)', () => {
    const ref = { get: () => true }
    const resolved = resolveConfig({ wikiSink: 'mnemon', wikiMemoryStore: 'experts-wiki', collectorEnabled: ref })
    assert.equal(resolved.collectorEnabled, true)
    assert.equal(resolved.collectorEnabledLive, ref)
    assert.throws(() => resolveConfig({ collectorEnabled: { get: () => 'yes' } }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('collectorEnabled'))
  })

  it('wikiModel 是活键：live ref 解包、默认 follow、空白值 fail loud', () => {
    assert.equal(resolveConfig({ wikiModel: { get: () => 'njcb/qwen3.6-plus' } }).wikiModel, 'njcb/qwen3.6-plus')
    assert.equal(resolveConfig({}).wikiModel, 'follow')
    assert.throws(() => resolveConfig({ wikiModel: { get: () => '   ' } }), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('wikiModel'))
  })

  it('liveCollectorEnabled: refs, non-boolean loud, sink re-check on late flips', () => {
    assert.equal(liveCollectorEnabled({}, 'mnemon'), false)
    assert.equal(liveCollectorEnabled({ collectorEnabled: undefined }, 'file'), false)
    assert.equal(liveCollectorEnabled({ collectorEnabled: { get: () => true } }, 'mnemon'), true)
    // panel flip after startup: sink was fixed at apply, a late enable must not pass
    assert.throws(
      () => liveCollectorEnabled({ collectorEnabled: true }, 'file'),
      (e) => e.code === 'INVALID_CONFIG' && e.message.includes('collectorEnabled was switched on but wikiSink is "file"'),
    )
    assert.throws(() => liveCollectorEnabled({ collectorEnabled: 'yes' }, 'mnemon'), (e) => e.code === 'INVALID_CONFIG' && e.message.includes('must be a boolean'))
    // wikiSink falls back to the raw config value when not passed
    assert.equal(liveCollectorEnabled({ collectorEnabled: true, wikiSink: { get: () => 'mnemon' } }), true)
  })

  it('collectorStateStore is a trimmed non-empty string', () => {
    assert.equal(resolveConfig({ collectorStateStore: ' kb-global ' }).collectorStateStore, 'kb-global')
    for (const bad of ['', '   ', null]) {
      assert.throws(
        () => resolveConfig({ collectorStateStore: bad }),
        (e) => e.code === 'INVALID_CONFIG' && e.message.includes('collectorStateStore'),
        `must reject ${JSON.stringify(bad)}`,
      )
    }
  })

  it('retired collectorStatePath fails loud naming its replacement', () => {
    // 同日退役的键不能静默落到 unknown-key 泛化报错里：用户手改过该键的部署，
    // 报错必须一次说清「文件态已退役、改配 collectorStateStore」。
    assert.throws(
      () => resolveConfig({ collectorStatePath: '/tmp/kb-state.json' }),
      (e) => e.code === 'INVALID_CONFIG'
        && e.message.includes('collectorStatePath')
        && e.message.includes('was removed')
        && e.message.includes('collectorStateStore'),
    )
  })
})
