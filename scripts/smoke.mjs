/**
 * Import smoke: every engine module plus the browser entry must load cleanly
 * under plain `node` — no host runtime, no network. Catches syntax/ESM graph
 * breaks that `node --test` would only surface through a passing suite (the
 * panel client is loaded by the host, never by the test runner).
 *
 * Run: node scripts/smoke.mjs
 */
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

for (const spec of [
  'src/index.js',
  'src/config.js',
  'src/record.js',
  'src/modelhint.js',
  'src/egress.js',
  'src/wiki.js',
]) {
  await import(join(root, spec))
  process.stdout.write(`ok ${spec}\n`)
}

// The browser entry runs against `window` at module scope (it self-registers
// with the host ModuleLoader). Stub just enough to prove the ESM graph loads
// and registration happens; factory behaviour is exercised by
// tests/panelform.test.js, which stubs react itself.
globalThis.window = {
  __ModuleLoader__: {
    load(entry) {
      if (typeof entry?.id !== 'string' || typeof entry?.factory !== 'function') throw new Error('bad ModuleLoader entry')
    },
  },
}
await import(join(root, 'client.js'))
process.stdout.write('ok client.js (registration shape)\n')
process.stdout.write('smoke: all modules load\n')
