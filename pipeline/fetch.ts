import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import bundled from '../tiles/catalog.json'
import { USER_AGENT } from './http'
import { checkCutId } from './publish'

// happy-maps fetch: download a ready-made cut instead of cutting one. The catalog
// (tiles/catalog.json, read from GitHub so new cuts need no package release) lists per
// region the cuts, each one archive on a GitHub release with its sha256. The archive is
// checked before anything is unpacked, unpacked into <out>/.staging-<cut>-*/ and renamed
// to <out>/<cut>/, so <out>/<cut>/ is either the whole cut or absent.
// Runs under Bun, tested under Vitest on Node: no Bun globals here.

export type CatalogCut = {
  id: string
  year: number
  url: string
  sha256: string
  bytes: number
  tiles: number
  licence: string
  credit: string
}

export type CatalogRegion = { name: string, latest: string, cuts: CatalogCut[] }

export type Catalog = { version: 1, regions: Record<string, CatalogRegion> }

export type FetchOptions = {
  region: string
  out: string
  cut?: string
  catalog?: string // a URL or a file; the GitHub copy by default, with the packaged copy as fallback
  log?: (line: string) => void
}

export type Fetched = { region: string, cut: CatalogCut, dir: string, fresh: boolean }

export const CATALOG_URL = 'https://raw.githubusercontent.com/Icety/happy-maps/main/tiles/catalog.json'

const TIMEOUT_MS = 10 * 60_000
const run = promisify(execFile)

function asCatalog(value: unknown, source: string): Catalog {
  const regions = (value as Catalog | null)?.regions
  if (!regions || typeof regions !== 'object') throw new Error(`${source} is not a happy-maps tile catalog`)
  return value as Catalog
}

async function download(url: string, timeoutMs: number): Promise<Uint8Array> {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) {
    await res.body?.cancel()
    throw new Error(`GET ${url} failed: ${res.status}`)
  }
  return new Uint8Array(await res.arrayBuffer())
}

async function readCatalog(source: string): Promise<Catalog> {
  if (/^https?:\/\//.test(source)) return asCatalog(JSON.parse(new TextDecoder().decode(await download(source, 30_000))), source)
  return asCatalog(JSON.parse(await readFile(source, 'utf8')), source)
}

async function loadCatalog(source: string | undefined, log: (line: string) => void): Promise<{ catalog: Catalog, source: string }> {
  if (source) return { catalog: await readCatalog(source), source }
  try {
    return { catalog: await readCatalog(CATALOG_URL), source: CATALOG_URL }
  } catch (e) {
    log(`catalog: ${CATALOG_URL} is not reachable (${(e as Error).message}); using the copy in this package`)
    return { catalog: asCatalog(bundled, 'the packaged catalog'), source: 'the packaged catalog' }
  }
}

function pickCut(catalog: Catalog, region: string, cut: string | undefined, source: string): CatalogCut {
  const entry = catalog.regions[region]
  if (!entry) throw new Error(`no tiles for region "${region}" in ${source}; there are: ${Object.keys(catalog.regions).join(', ')}`)
  const id = cut ?? entry.latest
  const found = entry.cuts.find(c => c.id === id)
  if (!found) throw new Error(`no cut "${id}" for ${region} in ${source}; there are: ${entry.cuts.map(c => c.id === entry.latest ? `${c.id} (latest)` : c.id).join(', ')}`)
  // The id becomes a folder name under --out: a catalog must not steer files elsewhere.
  checkCutId(found.id)
  return found
}

const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false)

async function untar(archive: string, into: string): Promise<void> {
  try {
    await run('tar', ['-xzf', archive, '-C', into])
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('happy-maps fetch needs the tar command, which was not found')
    throw new Error(`unpacking ${archive} failed: ${(e as Error).message}`)
  }
}

export async function fetchTiles(options: FetchOptions): Promise<Fetched> {
  const log = options.log ?? ((line: string) => console.log(line))
  const { catalog, source } = await loadCatalog(options.catalog, log)
  const cut = pickCut(catalog, options.region, options.cut, source)
  const dir = join(options.out, cut.id)
  if (await exists(join(dir, 'index.json'))) {
    log(`${options.region} ${cut.id} is already in ${dir}`)
    return { region: options.region, cut, dir, fresh: false }
  }
  log(`${options.region} ${cut.id}: downloading ${(cut.bytes / 1e6).toFixed(1)} MB from ${cut.url}`)
  const bytes = await download(cut.url, TIMEOUT_MS)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (sha256 !== cut.sha256) {
    throw new Error(`checksum mismatch for ${cut.url}: expected sha256 ${cut.sha256}, got ${sha256}. Nothing was written. Try again; if it keeps happening, please open an issue.`)
  }
  await mkdir(options.out, { recursive: true })
  const staging = join(options.out, `.staging-${cut.id}-${randomBytes(4).toString('hex')}`)
  const archive = `${staging}.tar.gz`
  try {
    await mkdir(staging)
    await writeFile(archive, bytes)
    await untar(archive, staging)
    if (!await exists(join(staging, 'index.json'))) throw new Error(`${cut.url} has no index.json at its top level`)
    await rename(staging, dir)
  } finally {
    await rm(archive, { force: true })
    await rm(staging, { recursive: true, force: true })
  }
  return { region: options.region, cut, dir, fresh: true }
}

// What to put in the app: the import of the index, and the URL the folder is served at.
// Under a public/ folder (Vite, Nuxt, Next) that URL is the path below public/.
export function fetchHint(fetched: Fetched, cwd: string): string {
  const rel = relative(cwd, fetched.dir).split(sep).join('/')
  const parts = rel.split('/')
  const below = parts.lastIndexOf('public')
  const url = `/${(below >= 0 ? parts.slice(below + 1) : parts).join('/')}/`
  const { cut } = fetched
  return [
    `${fetched.region} ${cut.id}: ${cut.tiles.toLocaleString('en')} tiles in ${rel}/`,
    '',
    `  import index from './${rel}/index.json'`,
    `  const tiles = { url: '${url}', index }    // ${below >= 0 ? 'the folder is served at this URL' : 'change the URL to where you serve the folder'}`,
    '',
    `Licence: ${cut.licence}. The map shows this credit by itself; keep it visible: ${cut.credit}`
  ].join('\n')
}
