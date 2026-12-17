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
