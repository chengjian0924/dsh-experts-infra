/**
 * M3 wiki sink `mnemon` — write expert-turn summaries into a dsh-mnemon
 * memory space through the external `mnemon` CLI instead of the wiki file.
 *
 * 接点契约（CLAUDE.md 接点台账「mnemon CLI 写入」行，v0.2.15 实机验证）：
 *   mnemon remember <content> --store <id> [--data-dir <base>]
 *     --cat context --imp 3 --source agent
 * - stdout is ONE JSON receipt; `action` is "added" (with `id`) or "skipped"
 *   (semantic duplicate) — anything else fails loud;
 * - `--data-dir` takes the BASE directory (the CLI appends `data/` itself);
 * - a store id that has no database yet is auto-created by the CLI;
 * - non-zero exit, timeout, spawn error, or malformed receipt all throw
 *   MNEMON_WRITE_FAILED carrying bin/store/stderr; the caller's isolation
 *   layer (runSummary) turns that into a warn + session record.
 * - the "max 8000" is UTF-8 BYTES, not characters (2026-12-21 本机实测：
 *   7983B 通过 / 8103B 被拒；8100 个汉字报成 `content too long (24300 chars,
 *   max 8000)`) → 中文真实容量 ≈2600 字，超限内容先 chunkContent 分片再逐片写；
 * - a `skipped` receipt's `id` is a PHANTOM (that insight does not exist in the
 *   store); the resolvable one is `replaced_id`. Callers must go through
 *   receiptInsightId() instead of reading `.id` raw.
 *
 * CLI 定位（2026-12-22 内网故障驱动）：宿主 GUI 进程的 PATH 经常不含 CLI 安装目录，
 * 裸 `mnemon` 会 ENOENT。`resolveMnemonBin` 复刻 dsh-mnemon 的发现序（见 CLAUDE.md
 * 台账「mnemon CLI 发现序」行），失败时报出**试过的全部候选**与处置旋钮。
 *
 * Hard rules (mirror createWikiAppender):
 * - serialization: writes run through one in-process queue (no interleave);
 * - no chunk is ever handed to the CLI above the byte cap;
 * - no local file is ever written by this sink.
 */

import { spawn } from 'node:child_process'
import { accessSync, constants as fsConstants, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { pluginError } from './errors.js'

// Defaults for buildRememberArgs (2026-12-21 dead-code audit: zero importers
// outside this file, so these stay module-private).
const MNEMON_CATEGORY = 'context' // 会话纪要：历史事实类
const MNEMON_IMPORTANCE = 3
const MNEMON_SOURCE = 'agent'

/**
 * Tag shape accepted by `mnemon remember --tags a,b` (verified flag, 2026-12-19). The CLI
 * splits on commas, so a comma inside a tag would silently create two tags — hence the
 * hard charset and the fail-loud check. Our own namespace prefixes (`dsh-experts:wiki`,
 * `origin:team`, `team:njcb-digital-banking`) stay inside it.
 */
const TAG_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/

/** @returns {string[]} deduped, validated tags (empty array when none given) */
export function normalizeTags(tags) {
  if (tags === undefined || tags === null) return []
  if (!Array.isArray(tags)) {
    throw pluginError('dsh-experts: mnemon tags must be an array of strings', 'INVALID_CONFIG')
  }
  const out = []
  for (const tag of tags) {
    if (typeof tag !== 'string' || !TAG_RE.test(tag)) {
      throw pluginError(
        `dsh-experts: invalid mnemon tag ${JSON.stringify(tag)} (must match ${TAG_RE}, no comma, no leading separator)`,
        'INVALID_CONFIG',
      )
    }
    if (!out.includes(tag)) out.push(tag)
  }
  return out
}

const OUTPUT_CAP = 1024 * 1024
const CLIP = 400

// CLI 单条硬上限（实测单位 = UTF-8 字节）。导出给测试与文档引用。
export const MNEMON_MAX_CONTENT_BYTES = 8000
// 分片安全阀：8 片 × 8000B = 64KB。再多说明 wikiMaxTokens 被调到失控，
// 与其往空间里灌十几条碎片，不如 fail loud 让人回去调配置。
const MNEMON_MAX_CHUNKS = 8
// 续片标记 `[续 i/n]\n` 的字节预留，保证加完标记仍在上限内。
const MARKER_RESERVE_BYTES = 32

/**
 * 宿主在 PATH 之外还会试的常见安装目录（内网/ GUI 启动的典型形态：PATH 里没有，
 * 文件其实在）。出处：dsh-mnemon-source-memory-spaces/lib/native-cli.js:120-125
 * `UNIX_COMMON_CLI_PATHS`（本机装机版实码，2026-12-22 逐行核对）。宿主把这些
 * 目录硬编码成 `mnemon`；本插件按同一顺序，但沿用 `wikiMemoryBin` 配的名字。
 */
export const MNEMON_COMMON_BIN_DIRS = Object.freeze(['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'])

/** 与宿主同判据：能 X_OK 且是普通文件（native-cli.js:138-146 `isMnemonExecutable`）。 */
function isExecutableFile(candidate) {
  try {
    accessSync(candidate, fsConstants.X_OK)
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

/**
 * 候选清单（纯函数，可注入 env/home/platform）——顺序即宿主顺序：
 * ① 显式路径（含分隔符就直接采用，宿主 native-cli.js:231-233 连可执行校验都不做）
 * ② `$MNEMON_CLI_PATH`（:219、:262-266；与 dsh-mnemon 共用这一个旋钮）
 * ③ PATH 逐目录（:218、:236-245）
 * ④ `~/.local/bin` + 三个常见系统目录（:120-125）
 */
export function mnemonBinCandidates({ bin = 'mnemon', env = process.env, home = homedir(), platform = process.platform } = {}) {
  const configured = typeof bin === 'string' ? bin.trim() : ''
  if (configured.includes('/') || configured.includes('\\')) return [configured]
  const basename = configured === '' ? 'mnemon' : configured
  const names = platform === 'win32' ? [`${basename}.exe`, basename] : [basename]
  const out = []
  const push = (value) => {
    const item = typeof value === 'string' ? value.trim() : ''
    if (item !== '' && !out.includes(item)) out.push(item)
  }
  push(env.MNEMON_CLI_PATH ?? env.MnemonCliPath)
  const pathVar = env.PATH ?? env.Path ?? ''
  for (const dir of pathVar.split(delimiter)) {
    if (dir === '') continue
    for (const name of names) push(join(dir, name))
  }
  if (platform !== 'win32') {
    push(join(home ?? homedir(), '.local/bin', basename))
    for (const dir of MNEMON_COMMON_BIN_DIRS) push(join(dir, basename))
  }
  return out
}

/**
 * 定位可执行的 mnemon CLI，返回可直接交给 spawn 的调用形状。
 * JS launcher（npm 包里的 `bin/mnemon.js`）改由自己进程当 node 跑并钉
 * `ELECTRON_RUN_AS_NODE=1` —— 宿主同源做法（native-cli.js:33-38、:103-119）；
 * 直接 execve 一个 `.js` 依赖子 PATH 里有 node，GUI 启动时正好不成立。
 * @throws MNEMON_CLI_NOT_FOUND 带完整候选清单与处置旋钮。
 */
const MNEMON_NPM_PACKAGE = '@mnemon-dev/mnemon'

function readJsonManifest(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * npm 装的 mnemon，其 PATH 入口是指向 `bin/mnemon.js` 的软链，shebang 为
 * `#!/usr/bin/env node`——直接 spawn 它等于把成败押在宿主进程的 PATH 上有 node
 * （内网 2026-12-22 实测 exit 127：`env: node: No such file or directory`）。
 * 判定复刻宿主 `verifiedLauncher`/`mnemonNpmLauncher`（native-cli.js:22-30、67-79）：
 * realpath 后必须落在 `<包根>/bin/mnemon.js`，且 package.json 的 name 是该 npm 包、
 * bin 指向 `bin/mnemon.js`。命中就走宿主同款调用形态 `execPath [launcher, ...args]`
 * + `ELECTRON_RUN_AS_NODE='1'`（native-cli.js:33-38、103-110），不再依赖 PATH。
 * 宿主另有 npmNativeBinary 直取平台原生二进制的捷径（:86-99），这里不复刻：
 * 插件侧 execPath 恒可得，少一条判据就少一处与宿主漂移的可能。
 */
export function mnemonNpmLauncher(candidate, { realpathImpl = realpathSync, manifest = readJsonManifest } = {}) {
  const text = typeof candidate === 'string' ? candidate.trim() : ''
  if (text === '') return null
  let real = text
  try {
    real = realpathImpl(text)
  } catch {
    // 软链读不动（权限/断链）：按原路径判，判据本身仍能识别直接写成的 .js 路径
  }
  if (!/[\\/]bin[\\/]mnemon\.js$/.test(real)) return null
  const pkg = manifest(real.replace(/[\\/]bin[\\/]mnemon\.js$/, '/package.json'))
  if (!pkg || pkg.name !== MNEMON_NPM_PACKAGE) return null
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg?.bin?.mnemon
  if (pkg.bin !== undefined && (typeof bin !== 'string' || bin.replace(/^\.\//, '') !== 'bin/mnemon.js')) return null
  return real
}

export function resolveMnemonBin(options = {}) {
  const {
    bin = 'mnemon',
    env = process.env,
    home = homedir(),
    platform = process.platform,
    execPath = process.execPath,
    isExecutable = isExecutableFile,
    realpathImpl = realpathSync,
    manifest = readJsonManifest,
  } = options
  const candidates = mnemonBinCandidates({ bin, env, home, platform })
  const found = candidates.find((candidate) => isExecutable(candidate))
  if (found === undefined) {
    const configured = typeof bin === 'string' ? bin.trim() : ''
    throw pluginError(
      `dsh-experts: 找不到可执行的 mnemon CLI（wikiMemoryBin=${JSON.stringify(configured === '' ? 'mnemon' : configured)}）。` +
        `依次试过：${candidates.length > 0 ? candidates.join(' | ') : '(无候选)'}。` +
        '处置：把 `wikiMemoryBin` 配成绝对路径（或环境变量 DSH_EXPERTS_WIKI_MEMORY_BIN），' +
        '或给宿主进程设 MNEMON_CLI_PATH（dsh-mnemon 与本插件同认这一个）；' +
        '在宿主终端跑 node scripts/diagnose-mnemon-store.mjs 看完整体检。',
      'MNEMON_CLI_NOT_FOUND',
    )
  }
  const npmLauncher = mnemonNpmLauncher(found, { realpathImpl, manifest })
  const launcher = npmLauncher ?? (/\.(js|mjs|cjs)$/i.test(found) ? found : null)
  if (launcher === null) return { command: found, argsPrefix: [], env: undefined, resolvedPath: found, launcher: false }
  // 复刻宿主 nodeLauncherEnvironment：剔除继承值再钉 '1'（native-cli.js:33-38）。
  const childEnv = { ...env }
  delete childEnv.ELECTRON_RUN_AS_NODE
  childEnv.ELECTRON_RUN_AS_NODE = '1'
  return {
    command: execPath,
    argsPrefix: [launcher],
    env: childEnv,
    resolvedPath: found,
    launcher: true,
    npmLauncher: npmLauncher !== null,
  }
}

/** UTF-8 字节数——CLI 的计数口径，不是 String.length。 */
export function utf8ByteLength(text) {
  return Buffer.byteLength(text, 'utf8')
}

function clip(text) {
  return text.length <= CLIP ? text : `${text.slice(0, CLIP)}…`
}

/** Build the argv for one `mnemon remember` call (pure; test-visible). */
export function buildRememberArgs({ content, store, dataDir, category = MNEMON_CATEGORY, importance = MNEMON_IMPORTANCE, source = MNEMON_SOURCE, tags }) {
  if (typeof store !== 'string' || store.trim() === '') {
    throw pluginError('dsh-experts: the mnemon sink requires a non-empty wikiMemoryStore', 'INVALID_CONFIG')
  }
  if (typeof content !== 'string' || content.trim() === '') {
    throw pluginError('dsh-experts: mnemon remember content must be a non-empty string', 'INVALID_CONFIG')
  }
  if (utf8ByteLength(content) > MNEMON_MAX_CONTENT_BYTES) {
    throw pluginError(
      `dsh-experts: mnemon remember content exceeds the CLI byte limit (${utf8ByteLength(content)} > ${MNEMON_MAX_CONTENT_BYTES} bytes); chunkContent must run before buildRememberArgs`,
      'MNEMON_CONTENT_OVERFLOW',
    )
  }
  const args = ['remember', content, '--store', store, '--cat', category, '--imp', String(importance), '--source', source]
  // 标签让复用侧按档别筛条目（`origin:team` / `origin:single-expert` / `trigger:user|model`），
  // 不必靠肉眼读署名行；标签本身进 CLI 参数，所以字节数也要算进上限。
  const tagList = normalizeTags(tags)
  if (tagList.length > 0) args.push('--tags', tagList.join(','))
  if (dataDir !== undefined) args.push('--data-dir', dataDir)
  return args
}

/**
 * Validate the JSON receipt printed by `mnemon remember`.
 * @returns the parsed receipt (`{action, id?, ...}`).
 * @throws MNEMON_WRITE_FAILED on non-JSON output or an unexpected action.
 */
export function parseRememberReceipt(stdout, context) {
  let receipt
  try {
    receipt = JSON.parse(stdout)
  } catch (cause) {
    throw pluginError(`dsh-experts: mnemon remember printed non-JSON output (${context}): ${clip(String(stdout))}`, 'MNEMON_WRITE_FAILED', { cause })
  }
  if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) {
    throw pluginError(`dsh-experts: mnemon remember receipt is not an object (${context}): ${clip(String(stdout))}`, 'MNEMON_WRITE_FAILED')
  }
  if (receipt.action !== 'added' && receipt.action !== 'skipped') {
    throw pluginError(`dsh-experts: mnemon remember receipt has unexpected action ${JSON.stringify(receipt.action)} (${context})`, 'MNEMON_WRITE_FAILED')
  }
  if (receipt.action === 'added' && (typeof receipt.id !== 'string' || receipt.id === '')) {
    throw pluginError(`dsh-experts: mnemon remember receipt action "added" carries no insight id (${context})`, 'MNEMON_WRITE_FAILED')
  }
  return receipt
}

/**
 * The insight id that actually exists in the store for one receipt.
 * `added` → `id`; `skipped` → `replaced_id` (the raw `id` is a phantom);
 * a chunked write → the first resolvable chunk id.
 */
export function receiptInsightId(receipt) {
  if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) return undefined
  if (Array.isArray(receipt.ids) && receipt.ids.length > 0) return receipt.ids[0]
  if (receipt.action === 'skipped') {
    return typeof receipt.replaced_id === 'string' && receipt.replaced_id !== '' ? receipt.replaced_id : undefined
  }
  return typeof receipt.id === 'string' && receipt.id !== '' ? receipt.id : undefined
}

/**
 * Split content into CLI-safe pieces, each ≤ maxBytes UTF-8. Pure and lossless:
 * `chunks.join('') === content`. Whole lines are packed greedily; a single line
 * longer than the cap is hard-split at code-point boundaries (never inside a
 * surrogate pair). (pure; test-visible)
 */
export function chunkContent(content, maxBytes = MNEMON_MAX_CONTENT_BYTES) {
  if (utf8ByteLength(content) <= maxBytes) return [content]
  const chunks = []
  let current = ''
  let currentBytes = 0
  const flush = () => {
    if (current !== '') {
      chunks.push(current)
      current = ''
      currentBytes = 0
    }
  }
  for (const line of content.split(/(?<=\n)/)) {
    let piece = line
    while (utf8ByteLength(piece) > maxBytes) {
      flush()
      let head = ''
      let headBytes = 0
      for (const char of piece) {
        const charBytes = utf8ByteLength(char)
        if (headBytes + charBytes > maxBytes) break
        head += char
        headBytes += charBytes
      }
      if (head === '') head = [...piece][0] // 单码点即超限：硬切一格，防死循环
      chunks.push(head)
      piece = piece.slice(head.length)
    }
    const pieceBytes = utf8ByteLength(piece)
    if (currentBytes + pieceBytes > maxBytes) flush()
    current += piece
    currentBytes += pieceBytes
  }
  flush()
  return chunks
}

/** Tag continuation pieces so a reader of the space knows they are one summary. */
function markChunks(chunks) {
  if (chunks.length < 2) return chunks
  return chunks.map((chunk, index) => (index === 0 ? chunk : `[续 ${index + 1}/${chunks.length}]\n${chunk}`))
}

/** Fold per-chunk receipts into one report for the caller's session record. */
function combineReceipts(receipts) {
  const ids = receipts.map(receiptInsightId).filter((id) => typeof id === 'string' && id !== '')
  const actions = new Set(receipts.map((receipt) => receipt.action))
  return {
    action: actions.size === 1 ? receipts[0].action : 'partial',
    ids,
    id: ids[0],
    chunks: receipts.length,
  }
}

/**
 * Create the serialized writer for one mnemon memory space. Same queue
 * discipline as createWikiAppender; `spawnImpl` is injectable for tests.
 * `append(content)` resolves with the CLI receipt — or, for content above the
 * byte cap, with `{action, ids, id, chunks}` from the chunked writes (file
 * appender resolves undefined — the tracker records memoryAction/memoryId only
 * for mnemon).
 */
export function createMnemonAppender(options = {}) {
  const {
    bin = 'mnemon',
    store,
    dataDir,
    timeoutMs = 30000,
    spawnImpl = spawn,
    env = process.env,
    resolveBinImpl = resolveMnemonBin,
  } = options
  let queue = Promise.resolve()
  // 成功即钉住（一次扫描），失败则下次写入重试——用户中途装好 CLI 不必重启宿主。
  let resolvedBin
  function task(fn) {
    const run = queue.then(fn, fn)
    queue = run.catch(() => undefined)
    return run
  }
  function runRemember(content, tags) {
    const args = buildRememberArgs({ content, store, dataDir, tags })
    let invocation
    try {
      resolvedBin ??= resolveBinImpl({ bin, env })
      invocation = resolvedBin
    } catch (error) {
      return Promise.reject(error)
    }
    const context = `bin=${invocation.resolvedPath}, store=${store}`
    return new Promise((resolve, reject) => {
      let child
      try {
        child = spawnImpl(invocation.command, [...invocation.argsPrefix, ...args], {
          stdio: ['ignore', 'pipe', 'pipe'],
          ...(invocation.env === undefined ? {} : { env: invocation.env }),
        })
      } catch (cause) {
        reject(pluginError(`dsh-experts: failed to spawn the mnemon CLI (${context}): ${String(cause)}`, 'MNEMON_WRITE_FAILED', { cause }))
        return
      }
      let stdout = ''
      let stderr = ''
      let timedOut = false
      let settled = false
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            child.kill('SIGKILL')
          }, timeoutMs)
        : undefined
      const fail = (error) => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        reject(error)
      }
      const succeed = (receipt) => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        resolve(receipt)
      }
      child.stdout?.setEncoding?.('utf8')
      child.stderr?.setEncoding?.('utf8')
      child.stdout?.on('data', (chunk) => {
        stdout += chunk
        if (stdout.length > OUTPUT_CAP) child.kill('SIGKILL')
      })
      child.stderr?.on('data', (chunk) => {
        stderr += chunk
      })
      child.on('error', (cause) => {
        fail(pluginError(`dsh-experts: mnemon CLI unavailable (${context}): ${cause?.message ?? String(cause)}`, 'MNEMON_WRITE_FAILED', { cause }))
      })
      child.on('close', (code) => {
        if (timedOut) {
          fail(pluginError(`dsh-experts: mnemon remember timed out after ${timeoutMs}ms (${context})`, 'MNEMON_WRITE_FAILED'))
          return
        }
        if (stdout.length > OUTPUT_CAP) {
          fail(pluginError(`dsh-experts: mnemon remember output exceeded ${OUTPUT_CAP} bytes (${context})`, 'MNEMON_WRITE_FAILED'))
          return
        }
        if (code !== 0) {
          fail(pluginError(`dsh-experts: mnemon remember failed with exit ${code} (${context}): ${clip(stderr)}`, 'MNEMON_WRITE_FAILED'))
          return
        }
        try {
          succeed(parseRememberReceipt(stdout, context))
        } catch (error) {
          fail(error)
        }
      })
    })
  }
  return {
    get queue() {
      return queue
    },
    async append(content, meta = {}) {
      return task(async () => {
        const overLimit = utf8ByteLength(content) > MNEMON_MAX_CONTENT_BYTES
        const pieces = chunkContent(content, overLimit ? MNEMON_MAX_CONTENT_BYTES - MARKER_RESERVE_BYTES : MNEMON_MAX_CONTENT_BYTES)
        if (pieces.length > MNEMON_MAX_CHUNKS) {
          throw pluginError(
            `dsh-experts: mnemon content needs ${pieces.length} chunks (${utf8ByteLength(content)} bytes), above the ${MNEMON_MAX_CHUNKS}-chunk safety valve — lower wikiMaxTokens (bin=${bin}, store=${store})`,
            'MNEMON_CONTENT_OVERFLOW',
          )
        }
        const chunks = markChunks(pieces)
        if (chunks.length === 1) return runRemember(chunks[0], meta?.tags)
        const receipts = []
        for (const chunk of chunks) receipts.push(await runRemember(chunk, meta?.tags))
        return combineReceipts(receipts)
      })
    },
  }
}
