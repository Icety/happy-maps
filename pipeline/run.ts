import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { encodeTile } from '../src/geo.js'
import { BRP_YEAR, brpFields } from './brp'
import { cutTiles } from './cut'
import { createClient, defaultCacheDir } from './http'
import type { Client } from './http'
import { marks, thin } from './marks'
import type { RawMark } from './marks'
import { openFreeMapTemplate, osmFeatures, placesOnly } from './osm'
import type { OsmFeatures } from './osm'
import { blocksOf, boundsOf, provinces, tilesFor } from './plan'
import type { Bbox, Province } from './plan'
import { checkCutId, exists, publish, summaryLines } from './publish'
import type { Limits, Summary } from './publish'
import type { Field, Hub, Mark, Place } from './types'

// The phases of a cut: provinces and the tile set, the country-wide places and thinning,
// then per 50 km block the download and the cut, and last the checks and the publish to
// <out>/<cut>/. Sources are injected, so tests run without network.
// Work and resume live in <cache>/cuts/<cut>/: state.json, thin.json and tiles/<key>.owt.

export type Sources = {
  provinces: () => Promise<Province[]>
  template: () => Promise<string>
  places: (box: Bbox, template: string) => Promise<Place[]>
  marks: (box: Bbox) => Promise<RawMark[]>
  fields: (box: Bbox, year: number) => Promise<Field[]>
  osm: (box: Bbox, template: string) => Promise<OsmFeatures>
  stats: () => { requests: number, bytes: number }
}

export type BlockInfo = { index: number, total: number, id: string, tiles: number, bytes: number, requests: number, minutes: number }

export type RunOptions = {
  region: string
  margin?: number // metres of land around the region, default 0
  cut?: string
  out: string
  cacheDir: string
  sources: Sources
  year?: number
  limits?: Partial<Limits>
  now?: () => number
  log?: (line: string) => void
  onBlock?: (info: BlockInfo) => void | Promise<void>
}

type BlockDone = { tiles: number, bytes: number, fields: number }

type State = {
  cut: string
  region: string
  margin?: number // absent in a cut started before margins: 0
  year: number
  template: string
  created: string
  blocks: Record<string, BlockDone>
  requests: number
  bytes: number
  ms: number
  published: boolean
}

type Thinned = { places: Place[], hubs: Hub[], marks: Mark[] }

const sameRegion = (a: string, b: string): boolean => a.trim().toLowerCase().replace(/\s+/g, '') === b.trim().toLowerCase().replace(/\s+/g, '')
const minutes = (ms: number): number => Math.round(ms / 6000) / 10

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

async function writeAtomic(path: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, data)
  await rename(tmp, path)
}

// Without --cut: the unfinished cut of the same region, else brp<year>-<yyyymmdd>, -2, -3 when taken.
async function pickCut(o: RunOptions, year: number, now: number): Promise<string> {
  const cuts = join(o.cacheDir, 'cuts')
  const names = await readdir(cuts).catch(() => [] as string[])
  for (const name of names.sort()) {
    const s = await readJson<State>(join(cuts, name, 'state.json'))
    if (s && !s.published && sameRegion(s.region, o.region) && (s.margin ?? 0) === (o.margin ?? 0)) return s.cut
  }
  const base = `brp${year}-${new Date(now).toISOString().slice(0, 10).replace(/-/g, '')}`
  for (let n = 1; ; n++) {
    const cut = n === 1 ? base : `${base}-${n}`
    if (!names.includes(cut) && !await exists(join(o.out, cut))) return cut
  }
}

export async function runTiles(o: RunOptions): Promise<Summary> {
  const now = o.now ?? Date.now
  const log = o.log ?? ((line: string) => console.log(line))
  const year = o.year ?? BRP_YEAR
  const margin = o.margin ?? 0
  const cut = o.cut ?? await pickCut(o, year, now())
  checkCutId(cut)
  const work = join(o.cacheDir, 'cuts', cut)
  const stateFile = join(work, 'state.json')
  const target = join(o.out, cut)
  let state = await readJson<State>(stateFile)
  if (await exists(target)) {
    // The publish is one rename: a session that stopped right after it left the state unpublished.
    const manifest = state && !state.published ? await readJson<{ cut: string, summary: Summary }>(join(target, 'manifest.json')) : null
    if (!state || manifest?.cut !== cut || (state.margin ?? 0) !== (o.margin ?? 0)) throw new Error(`Cut ${cut} is already published in ${o.out}; published files never change, pass a new --cut`)
    state.published = true
    await writeAtomic(stateFile, JSON.stringify(state))
    await rm(join(work, 'tiles'), { recursive: true, force: true })
    log(`cut ${cut} was published by an earlier session`)
    return manifest.summary
  }
  if (state?.published) throw new Error(`Cut ${cut} was already published from this cache; pass a new --cut`)

  // Network and time add up over every session of the cut, the TileJSON included.
  let last = { ...o.sources.stats(), t: now() }
  // A resumed cut keeps its own snapshot: its tiles of that template are already in the cache.
  const template = state ? state.template : await o.sources.template()
  if (state) {
    if (!sameRegion(state.region, o.region)) throw new Error(`Cut ${cut} is a run of ${state.region}, not ${o.region}; pass a new --cut`)
    if (state.year !== year) throw new Error(`Cut ${cut} reads BRP ${state.year}, this run ${year}; pass a new --cut`)
    if ((state.margin ?? 0) !== margin) throw new Error(`Cut ${cut} has a margin of ${state.margin ?? 0} m, this run ${margin} m; pass a new --cut`)
    log(`resume cut ${cut}: ${Object.keys(state.blocks).length} blocks done`)
  } else {
    state = { cut, region: o.region, margin, year, template, created: new Date(now()).toISOString(), blocks: {}, requests: 0, bytes: 0, ms: 0, published: false }
    await writeAtomic(stateFile, JSON.stringify(state))
    log(`cut ${cut}: ${o.region}, margin ${margin / 1000} km, BRP ${year}, ${template}`)
  }
  const s: State = state
  const checkpoint = (): void => {
    const cur = { ...o.sources.stats(), t: now() }
    s.requests += cur.requests - last.requests
    s.bytes += cur.bytes - last.bytes
    s.ms += cur.t - last.t
    last = cur
  }

  const list = await o.sources.provinces()
  const keys = tilesFor(o.region, list, margin)
  if (!keys.length) throw new Error(`Region ${o.region} has no tiles`)
  const blocks = blocksOf(keys)
  log(`${keys.length} tiles in ${blocks.length} blocks`)

  // Places and marks always over the whole country, so a regional cut thins as nl does.
  const thinFile = join(work, 'thin.json')
  let thinned = await readJson<Thinned>(thinFile)
  if (!thinned) {
    const nlBlocks = blocksOf(sameRegion(o.region, 'nl') ? keys : tilesFor('nl', list, margin))
    const places = new Map<string, Place>()
    for (const [i, b] of nlBlocks.entries()) {
      for (const p of await o.sources.places(boundsOf(b.keys), template)) {
        const k = `${p.n}|${Math.round(p.x / 500)}|${Math.round(p.y / 500)}`
        if (!places.has(k)) places.set(k, p)
      }
      log(`places ${i + 1}/${nlBlocks.length}: ${places.size} so far`)
    }
    // Overpass per 50 km block: a province box (Gelderland is 90 x 90 km) times out on every host.
    const raw: RawMark[] = []
    for (const [i, b] of nlBlocks.entries()) {
      raw.push(...await o.sources.marks(boundsOf(b.keys)))
      log(`marks ${i + 1}/${nlBlocks.length}: ${raw.length} so far`)
    }
    const { marks: m, hubs } = thin([...places.values()], raw)
    thinned = { places: [...places.values()], hubs, marks: m }
    await writeAtomic(thinFile, JSON.stringify(thinned))
    checkpoint()
    await writeAtomic(stateFile, JSON.stringify(s))
    log(`thinned: ${thinned.places.length} places, ${m.filter(v => v.c === 0).length} churches, ${m.filter(v => v.c === 1).length} mills, from ${raw.length} raw`)
  }
  const t: Thinned = thinned

  for (const [i, b] of blocks.entries()) {
    if (s.blocks[b.id]) continue
    const before = o.sources.stats().requests
    const box = boundsOf(b.keys)
    // By id, so the order of PDOK pages or of the asked box never changes a tile's bytes.
    const fields = (await o.sources.fields(box, year)).sort((x, y) => x.id < y.id ? -1 : x.id > y.id ? 1 : 0)
    const osm = await o.sources.osm(box, template)
    const tiles = cutTiles({ fields, polys: osm.polys, lines: osm.lines, places: t.places, hubs: t.hubs, marks: t.marks }, b.keys)
    let bytes = 0
    for (const [key, tile] of tiles) {
      const gz = gzipSync(encodeTile(tile) as Uint8Array, { level: 9 })
      bytes += gz.length
      await writeAtomic(join(work, 'tiles', `${key}.owt`), gz)
    }
    checkpoint()
    s.blocks[b.id] = { tiles: tiles.size, bytes, fields: fields.length }
    await writeAtomic(stateFile, JSON.stringify(s))
    const info: BlockInfo = { index: i + 1, total: blocks.length, id: b.id, tiles: tiles.size, bytes, requests: o.sources.stats().requests - before, minutes: minutes(s.ms) }
    log(`block ${info.index}/${info.total} ${info.id}: ${info.tiles} tiles, ${(bytes / 1024).toFixed(0)} KB, ${info.requests} requests, ${info.minutes} min`)
    await o.onBlock?.(info)
  }

  checkpoint()
  const done = Object.values(s.blocks)
  const summary = await publish({
    out: o.out,
    cut,
    region: o.region,
    year,
    work: join(work, 'tiles'),
    keys,
    template,
    counts: { fields: done.reduce((n, d) => n + d.fields, 0), places: t.places.length, hubs: t.hubs.length, churches: t.marks.filter(m => m.c === 0).length, mills: t.marks.filter(m => m.c === 1).length },
    stats: { requests: s.requests, bytes: s.bytes, minutes: minutes(s.ms) },
    limits: o.limits,
    created: s.created
  })
  s.published = true
  await writeAtomic(stateFile, JSON.stringify(s))
  await rm(join(work, 'tiles'), { recursive: true, force: true })
  for (const line of summaryLines(summary)) log(line)
  return summary
}

// The real sources. `fresh` has a throwaway cache: the TileJSON is asked anew for every new cut,
// so a new cut reads today's OpenFreeMap snapshot; a resume keeps the template in its state.json.
export function realSources(client: Client, fresh: Client, cacheDir: string): Sources {
  return {
    provinces: () => provinces(client),
    template: () => openFreeMapTemplate(fresh),
    places: (box, template) => placesOnly(client, box, template),
    marks: box => marks(client, box, { cacheDir }),
    fields: (box, year) => brpFields(client, box, year),
    osm: (box, template) => osmFeatures(client, box, template),
    stats: () => {
      const a = client.stats(), b = fresh.stats()
      return { requests: a.requests + b.requests, bytes: a.bytes + b.bytes }
    }
  }
}

export type CutOptions = {
  region: string
  margin?: number
  out: string
  cut?: string
  cacheDir?: string
  log?: (line: string) => void
}

// A cut with the real sources and the disk cache: what `happy-maps cut` runs.
export async function cutRegion(o: CutOptions): Promise<Summary> {
  const cacheDir = o.cacheDir ?? defaultCacheDir()
  const fresh = await mkdtemp(join(tmpdir(), 'happy-maps-tilejson-'))
  try {
    const sources = realSources(createClient({ cacheDir }), createClient({ cacheDir: fresh }), cacheDir)
    return await runTiles({ region: o.region, margin: o.margin, cut: o.cut, out: o.out, cacheDir, sources, log: o.log })
  } finally {
    await rm(fresh, { recursive: true, force: true })
  }
}
