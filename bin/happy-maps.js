#!/usr/bin/env node
// The happy-maps command. The CLI is TypeScript for Bun: under Bun this runs it directly,
// under Node (npx) it hands over to Bun, and without Bun it says so instead of failing
// on the shebang.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const INSTALL = 'happy-maps fetch and happy-maps cut need Bun 1.4 or newer (https://bun.sh). Install it, then run: bunx happy-maps --help'

const tooOld = (version) => {
  const [major, minor] = version.split('.').map(Number)
  return major < 1 || (major === 1 && minor < 4)
}

if (globalThis.Bun) {
  if (tooOld(globalThis.Bun.version)) {
    console.error(`This is Bun ${globalThis.Bun.version}. ${INSTALL}`)
    process.exit(1)
  }
  await import('./happy-maps.ts')
} else {
  const result = spawnSync('bun', [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' })
  if (result.error) {
    console.error(result.error.code === 'ENOENT' ? INSTALL : result.error.message)
    process.exit(1)
  }
  process.exit(result.status ?? 1)
}
