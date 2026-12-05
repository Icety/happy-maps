// Bundles the demo into dist/ as a static site: index.html, the module, the lazy 3D chunk, the stylesheet and the tiles.
// Every path in the output is relative, so dist/ works at the root of a host and under /happy-maps/ on GitHub Pages.
import { cp, rm } from 'node:fs/promises'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..')
const OUT = join(ROOT, 'dist')
const CUT = 'brp2025-20261205'

export const build = async (): Promise<void> => {
  await rm(OUT, { recursive: true, force: true })
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, 'index.html')],
    outdir: OUT,
    target: 'browser',
    splitting: true,
    minify: true,
    sourcemap: 'linked'
  })
  if (!result.success) {
    for (const log of result.logs) console.error(log)
    throw new Error('demo: the build failed')
  }
  await cp(join(import.meta.dir, 'tiles', CUT), join(OUT, 'tiles', CUT), { recursive: true })
  await Bun.write(join(OUT, '.nojekyll'), '')
  console.log(`demo: built ${result.outputs.length} files and the ${CUT} tiles into dist/`)
}

if (import.meta.main) await build()
