// Packs a published cut folder into the release archive of `happy-maps fetch` and prints
// its catalog entry for tiles/catalog.json. Usage:
//   bun scripts/pack-tiles.ts <region> <cut folder> [--out dir]     (default out .cache/tiles-release)
// Then: a GitHub release tagged tiles-<region>-<cut> with the archive as its asset, and the
// entry in tiles/catalog.json. See tiles/README.md.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { CatalogCut } from '../pipeline/fetch'

const run = promisify(execFile)
const REPO = 'Icety/happy-maps'

const [region, folder, flag, outArg] = Bun.argv.slice(2)
if (!region || !folder || (flag !== undefined && (flag !== '--out' || !outArg))) {
  console.error('usage: bun scripts/pack-tiles.ts <region> <cut folder> [--out dir]')
  process.exit(1)
}
const dir = resolve(folder)
const cut = basename(dir)
const out = resolve(outArg ?? '.cache/tiles-release')
const index = JSON.parse(await readFile(join(dir, 'index.json'), 'utf8')) as { cut: string, year: number }
if (index.cut !== cut) throw new Error(`${dir}/index.json is cut ${index.cut}, the folder is named ${cut}`)

const files = (await readdir(dir)).filter(f => !f.startsWith('.')).sort()
const tiles = files.filter(f => f.endsWith('.owt')).length
const name = `happy-maps-tiles-${region}-${cut}.tar.gz`
const archive = join(out, name)
await mkdir(out, { recursive: true })

// Plain ustar with no owner names, xattrs or macOS metadata, so any tar unpacks it quietly.
const bsd = (await run('tar', ['--version'])).stdout.includes('bsdtar')
const flags = bsd
  ? ['--format', 'ustar', '--no-xattrs', '--no-mac-metadata', '--uid', '0', '--gid', '0', '--uname', '', '--gname', '']
  : ['--format', 'ustar', '--owner', '0', '--group', '0', '--numeric-owner']
// ./ before each name: a tile west of RD x = 0 is named -1_70.owt, which tar would read as an option
await run('tar', ['-czf', archive, ...flags, '-C', dir, ...files.map(f => `./${f}`)], { env: { ...process.env, COPYFILE_DISABLE: '1' } })

const bytes = await readFile(archive)
const entry: CatalogCut = {
  id: cut,
  year: index.year,
  url: `https://github.com/${REPO}/releases/download/tiles-${region}-${cut}/${name}`,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  bytes: (await stat(archive)).size,
  tiles,
  licence: 'ODbL-1.0',
  credit: `© OpenStreetMap contributors, OpenMapTiles. Parcels ${index.year}: RVO, PDOK.`
}
console.log(`${archive}: ${files.length} files, ${(entry.bytes / 1e6).toFixed(1)} MB\n`)
console.log(JSON.stringify(entry, null, 2))
