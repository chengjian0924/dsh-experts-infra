#!/usr/bin/env node
/**
 * diagnose-live-config.mjs — why is the experts panel read-only?
 *
 * The panel loses its write controls when the engine cannot declare a live
 * (volatile) config schema, i.e. when src/schema.js fails to load the host's
 * @deepseek-ai/schemastery build. That failure is environment-shaped (install
 * layout, DSH_HOME, host version), so this CLI reproduces the probe outside the
 * host and prints everything needed to name the cause in one read.
 *
 * Usage:
 *   node scripts/diagnose-live-config.mjs [path/to/dsh-experts]
 *   DSH_HOME=/srv/.dsh node scripts/diagnose-live-config.mjs
 *
 * Exit codes: 0 = live config available (panel writable), 1 = unavailable
 * (panel read-only, causes listed), 2 = plugin package dir not found.
 *
 * Zero dependencies, Node >= 18, read-only against the filesystem.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'

const NS = 'dsh-experts'
const argDir = process.argv[2]

const line = (label, value) => console.log(`${String(label).padEnd(22)} ${value}`)
const head = (text) => console.log(`\n== ${text} ==`)

/** Candidate roots that could hold the installed plugin package. */
function pluginRoots() {
  if (argDir) return [resolve(argDir)]
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  const roots = [join(dshHome, 'profiles', 'node_modules', NS)]
  const profilesRoot = join(dshHome, 'profiles')
  try {
    for (const entry of readdirSync(profilesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      if (entry.name.startsWith('.')) continue
      roots.push(join(profilesRoot, entry.name, 'node_modules', NS))
    }
  } catch {
    // no profiles directory
  }
  // A checkout cloned next to nothing (dev path install) and a plain npm install
  // in the current directory are both plausible.
  roots.push(resolve('.'), resolve('node_modules', NS))
  return roots
}

/** Every @deepseek-ai/schemastery copy reachable from the plugin's location. */
function schemasteryCopies(pluginDir) {
  const found = new Map()
  const record = (pkgDir) => {
    if (!pkgDir || found.has(pkgDir)) return
    const manifest = join(pkgDir, 'package.json')
    if (!existsSync(manifest)) return
    let version = '?'
    try {
      version = JSON.parse(readFileSync(manifest, 'utf8')).version ?? '?'
    } catch {
      // unreadable manifest: keep the path, version stays unknown
    }
    let volatile = false
    let error = null
    const esm = join(pkgDir, 'lib', 'index.mjs')
    const cjs = join(pkgDir, 'lib', 'index.cjs')
    const probePath = existsSync(esm) ? esm : existsSync(cjs) ? cjs : null
    if (probePath === null) {
      error = 'no lib/index.mjs or lib/index.cjs'
    } else {
      try {
        const required = createRequire(import.meta.url)
        // Only CommonJS copies can be checked synchronously; ESM copies are
        // reported by the engine probe below instead.
        if (probePath.endsWith('.cjs')) {
          const mod = required(probePath)
          const factory = typeof mod === 'function' ? mod : mod?.default
          volatile = typeof factory?.object?.({}).volatile === 'function'
        } else {
          error = 'esm copy (checked by the engine probe)'
        }
      } catch (err) {
        error = `${err?.name ?? 'Error'}: ${String(err?.message ?? err).slice(0, 120)}`
      }
    }
    found.set(pkgDir, { version, volatile, probePath, error })
  }
  let dir = pluginDir
  for (let depth = 0; depth < 12; depth += 1) {
    record(join(dir, 'node_modules', '@deepseek-ai', 'schemastery'))
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  record(join(dshHome, 'profiles', 'node_modules', '@deepseek-ai', 'schemastery'))
  try {
    for (const entry of readdirSync(join(dshHome, 'profiles'), { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      if (entry.name.startsWith('.')) continue
      record(join(dshHome, 'profiles', entry.name, 'node_modules', '@deepseek-ai', 'schemastery'))
    }
  } catch {
    // no profiles directory
  }
  return found
}

async function main() {
  head('environment')
  line('node', process.version)
  line('DSH_HOME', process.env.DSH_HOME?.trim() || '(unset)')
  line('HOME', process.env.HOME ?? '(unset)')
  line('cwd', process.cwd())
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  line('dshHome in use', dshHome)
  line('profiles dir', existsSync(join(dshHome, 'profiles')) ? 'present' : 'MISSING')

  const roots = pluginRoots()
  const pluginDir = roots.find((dir) => existsSync(join(dir, 'src', 'schema.js')))
  if (pluginDir === undefined) {
    console.error(`\n未找到 ${NS} 包目录（须含 src/schema.js）。已尝试：`)
    for (const dir of roots) console.error(`  - ${dir}`)
    return 2
  }
  head('plugin')
  line('package dir', pluginDir)
  let version = '?'
  try {
    version = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8')).version ?? '?'
  } catch {
    // missing manifest: the version line stays unknown
  }
  line('version', version)
  line('install kind', existsSync(join(pluginDir, '.git')) ? 'git clone' : 'packaged (npm/tarball)')

  head('schemastery copies on disk')
  const copies = schemasteryCopies(pluginDir)
  if (copies.size === 0) console.log('  (未发现任何 @deepseek-ai/schemastery 副本)');
  for (const [pkgDir, info] of copies) {
    const flag = info.error !== null ? info.error : info.volatile ? 'volatile OK' : 'NO volatile support'
    console.log(`  ${info.version.padEnd(9)} ${flag.padEnd(28)} ${pkgDir}`)
  }

  head('engine probe (the file the host loads)')
  const mod = await import(pathToFileURL(join(pluginDir, 'src', 'schema.js')).href)
  const report = mod.schemasteryProbe()
  line('Config export', mod.Config === undefined ? 'undefined → 面板只读' : 'defined → 活配置可用')
  line('hasLiveConfig()', String(mod.hasLiveConfig()))
  line('probe dshHome', report.dshHome)
  line('probe loaded', report.loaded ?? '(null)')
  for (const c of report.candidates) {
    const detail = c.error === undefined ? '' : ` — ${c.error}`
    console.log(`  ${String(c.outcome).padEnd(20)} ${c.path}${detail}`)
  }

  console.log('')
  if (mod.hasLiveConfig()) {
    console.log('结论：探测通过。若面板仍显示只读，问题在浏览器侧快照（configForms 未 ready / 不可写）')
    console.log('或在宿主进程里 Config 解析为 undefined——用 cordis_inspect Config.listConfigs')
    console.log('核对 include:' + NS + ' 条目的 status（absent = 宿主 ESM 缓存里是旧模块，')
    console.log('plugin_manager 禁用→启用即可重载）。')
    return 0
  }
  console.log('结论：探测失败 → 面板按设计降级为只读（不伪装可写）。逐条核对上面 outcome：')
  console.log('  missing            宿主依赖树与插件安装树不同根（容器/独立 npm root 常见）')
  console.log('  no-volatile-support 该 schemastery 版本过旧（需支持 node.meta.volatile，实测 3.20.x 可用、3.18.2 不可用）')
  console.log('  load-failed        模块加载报错（看括号内原文：缺 cosmokit 依赖、require(esm) 桥竞态等）')
  return 1
}

main().then((code) => { process.exitCode = code }, (error) => {
  console.error(`诊断脚本自身异常：${error?.stack ?? error}`)
  process.exitCode = 1
})
