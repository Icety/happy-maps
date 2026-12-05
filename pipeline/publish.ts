import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { decodeTile, encodeTile } from '../src/geo.js'
import { BRP_URL } from './brp'

// The last phase of a cut: check every tile, stage the cut as <out>/.staging-<cut>/ (tiles,
// manifest.json, index.json, index.js), then rename it to <out>/<cut>/. Nothing appears
// under <out>/<cut>/ before every check has passed, and a published cut never changes.

export type Limits = { tileBytes: number, cutBytes: number, warnBytes: number }

export type Summary = {
  cut: string
  region: string
  year: number
  tiles: number
  totalBytes: number
  largest: { key: string, bytes: number }
  over: string[] // tiles over warnBytes (60 KB)
  requests: number
  downloadBytes: number
  minutes: number
}

// The contract shared with the viewer. extent is the tile range [tx0, ty0, tx1, ty1]; bits
// (base64) holds one bit per tile of it, row by row from ty0, bit tx - tx0 of a row, the
// lowest bit of a byte first.
export type TileIndex = { cut: string, year: number, extent: [number, number, number, number], bits: string }

export type PublishInput = {
  out: string // the cut is written to <out>/<cut>/
  cut: string
  region: string
  year: number
  work: string // folder with the new tiles, <key>.owt
  keys: string[]
  template: string // the OpenFreeMap snapshot
  counts: Record<string, number>
  stats: { requests: number, bytes: number, minutes: number }
  limits?: Partial<Limits>
  created?: string
}

export const LIMITS: Limits = { tileBytes: 150 * 1024, cutBytes: 30 * 1024 * 1024, warnBytes: 60 * 1024 }

const INT16_MIN = -32768
const INT16_MAX = 32767

const kb = (n: number): string => (n / 1024).toFixed(1)

const keyOf = (key: string): [number, number] => {
  const [tx = 0, ty = 0] = key.split('_').map(Number)
  return [tx, ty]
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw e
  }
}

export function checkCutId(cut: string): void {
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(cut)) throw new Error(`Cut id "${cut}" must be letters, digits and dashes`)
}

type Decoded = Record<string, { c: number, x: number, y: number }[]>

// Why a tile cannot be published, or null. decodeTile keeps ring points in an Int16Array, so a
// coordinate outside Int16 (or bytes after the tile) does not survive decode and encode again.
function problem(key: string, bytes: Uint8Array, limits: Limits): string | null {
  if (bytes.length > limits.tileBytes) return `${key}: ${kb(bytes.length)} KB gzip, over ${kb(limits.tileBytes)} KB`
  let raw: Uint8Array
  try {
    raw = new Uint8Array(gunzipSync(bytes))
  } catch {
    return `${key}: not gzip`
  }
  let tile: Decoded
  try {
    tile = decodeTile(raw) as unknown as Decoded
  } catch (e) {
    return `${key}: does not decode (${(e as Error).message})`
  }
  const again = encodeTile(tile) as Uint8Array
  if (again.length !== raw.length || again.some((v, i) => v !== raw[i])) return `${key}: a coordinate outside Int16 or bytes that are not a whole tile`
  for (const name of ['places', 'hubs', 'marks']) {
    for (const p of tile[name] ?? []) {
      if (p.x < INT16_MIN || p.x > INT16_MAX || p.y < INT16_MIN || p.y > INT16_MAX) return `${key}: ${name} coordinate outside Int16`
    }
  }
  return null
}

// One bit per tile over the extent: about 500 bytes for nl.
export function tileIndex(cut: string, year: number, keys: string[]): TileIndex {
  if (!keys.length) throw new Error('An index needs at least one tile')
  const xy = keys.map(keyOf)
  const tx0 = Math.min(...xy.map(v => v[0])), tx1 = Math.max(...xy.map(v => v[0]))
  const ty0 = Math.min(...xy.map(v => v[1])), ty1 = Math.max(...xy.map(v => v[1]))
  const w = tx1 - tx0 + 1
  const bits = new Uint8Array(Math.ceil(w * (ty1 - ty0 + 1) / 8))
  for (const [tx, ty] of xy) {
    const i = (ty - ty0) * w + tx - tx0
    bits[i >> 3] = (bits[i >> 3] ?? 0) | 1 << (i & 7)
  }
  return { cut, year, extent: [tx0, ty0, tx1, ty1], bits: Buffer.from(bits).toString('base64') }
}

export function summaryLines(s: Summary): string[] {
  return [
    `cut ${s.cut} (${s.region}, BRP ${s.year}): ${s.tiles} tiles, ${kb(s.totalBytes)} KB gzip`,
    `largest ${s.largest.key} ${kb(s.largest.bytes)} KB; ${s.over.length} over ${kb(LIMITS.warnBytes)} KB${s.over.length ? `: ${s.over.join(' ')}` : ''}`,
    `network ${s.requests} requests, ${(s.downloadBytes / 1024 / 1024).toFixed(1)} MB; ${s.minutes} min`
  ]
}

export async function publish(input: PublishInput): Promise<Summary> {
  const limits = { ...LIMITS, ...input.limits }
  checkCutId(input.cut)
  const target = join(input.out, input.cut)
  if (await exists(target)) throw new Error(`Cut ${input.cut} is already published in ${input.out}; published files never change, pass a new --cut`)

  const tiles = new Map<string, Uint8Array>()
  for (const key of input.keys) tiles.set(key, new Uint8Array(await readFile(join(input.work, `${key}.owt`))))

  const keys = [...tiles.keys()].sort()
  const problems = keys.map(k => problem(k, tiles.get(k) ?? new Uint8Array(), limits)).filter((p): p is string => p !== null)
  const totalBytes = keys.reduce((n, k) => n + (tiles.get(k)?.length ?? 0), 0)
  if (totalBytes > limits.cutBytes) problems.push(`cut ${input.cut}: ${kb(totalBytes)} KB gzip, over ${kb(limits.cutBytes)} KB`)
  if (problems.length) throw new Error(`Not published, ${problems.length} problem(s):\n${problems.join('\n')}`)

  let largest = { key: keys[0] ?? '', bytes: 0 }
  for (const k of keys) {
    const bytes = tiles.get(k)?.length ?? 0
    if (bytes > largest.bytes) largest = { key: k, bytes }
  }
  const summary: Summary = {
    cut: input.cut,
    region: input.region,
    year: input.year,
    tiles: keys.length,
    totalBytes,
    largest,
    over: keys.filter(k => (tiles.get(k)?.length ?? 0) > limits.warnBytes),
    requests: input.stats.requests,
    downloadBytes: input.stats.bytes,
    minutes: input.stats.minutes
  }
  const manifest = {
    cut: input.cut,
    region: input.region,
    created: input.created ?? new Date().toISOString(),
    year: input.year,
    sources: [
      { name: 'BRP Gewaspercelen', by: 'RVO, via PDOK', licence: 'CC0', year: input.year, url: BRP_URL },
      { name: 'OpenStreetMap, OpenMapTiles schema', by: 'OpenFreeMap', licence: 'ODbL', snapshot: input.template },
      { name: 'OpenStreetMap churches and windmills', by: 'Overpass API', licence: 'ODbL' },
      { name: 'BRK Bestuurlijke Gebieden, provinces', by: 'Kadaster, via PDOK', licence: 'CC BY 4.0', use: 'only to choose which tiles exist, never drawn' }
    ],
    licences: [`Percelen ${input.year}: RVO, PDOK`, '© OpenStreetMap contributors', 'OpenMapTiles'],
    counts: { ...input.counts, tiles: keys.length },
    summary
  }
  const index = JSON.stringify(tileIndex(input.cut, input.year, keys))

  // Staged beside the target (same file system), so one rename puts the whole cut in place.
  const staging = join(input.out, `.staging-${input.cut}`)
  await rm(staging, { recursive: true, force: true })
  try {
    await mkdir(staging, { recursive: true })
    for (const k of keys) await writeFile(join(staging, `${k}.owt`), tiles.get(k) ?? new Uint8Array())
    await writeFile(join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    await writeFile(join(staging, 'index.json'), `${index}\n`)
    await writeFile(join(staging, 'index.js'), `// Generated by happy-maps; do not edit.\nexport default ${index}\n`)
    await rename(staging, target)
  } catch (e) {
    await rm(staging, { recursive: true, force: true })
    throw e
  }
  return summary
}
