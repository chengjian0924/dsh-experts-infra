/**
 * Path helpers mirroring dsh conventions.
 *
 * - dshHome: `$DSH_HOME` or `~/.dsh` (same resolution rule dsh-home-paths
 *   applies for the skills filesystem provider).
 */

import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Resolve the DeepSeek Harness config root. */
export function dshHome(explicit) {
  if (typeof explicit === 'string' && explicit.trim() !== '') return explicit
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return join(homedir(), '.dsh')
}

/** Absolute path of this package root (src/..). */
export function packageRoot() {
  return dirname(dirname(fileURLToPath(import.meta.url)))
}

/** Absolute path of the bundled example teams directory. */
export function bundledTeamsDir() {
  return join(packageRoot(), 'teams')
}

/** Absolute path of the workflow templates directory. */
export function templatesDir() {
  return join(packageRoot(), 'templates')
}

/**
 * Default collector state file (M10), deliberately workspace-RELATIVE.
 *
 * A collector sub-session's file tools run under the DSH sandbox (file policy
 * workspace-write by default): an absolute path under dshHome (`~/.dsh/experts/
 * collector/kb-state.json`) was provably unwritable there — 2026-12-22 intranet
 * report, 本机复现见 docs/seams.md §20 S18. DSH file tools resolve relative
 * paths against the session working directory, so the default now lands inside
 * the sandbox-writable area; the watermark therefore travels with the project.
 * A deployment that needs one shared state file across projects sets
 * collectorStatePath to an absolute path the sub-session may actually write.
 */
export const DEFAULT_COLLECTOR_STATE_PATH = '.dsh/experts/collector/kb-state.json'
