import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { encodeTile } from '../src/geo.js'
import type { RawMark } from '../pipeline/marks'
import type { OsmFeatures } from '../pipeline/osm'
import type { Bbox, Province } from '../pipeline/plan'
import { publish, tileIndex } from '../pipeline/publish'
import type { TileIndex } from '../pipeline/publish'
import { runTiles } from '../pipeline/run'
import type { BlockInfo, Sources } from '../pipeline/run'
import type { Field, Place, Ring } from '../pipeline/types'

// A cut over a fake 2 x 2 block world (provinces West and East, 16 tiles of 5 km in four
// 50 km blocks), a temp folder for --out and the cache, no network.

const square = (x0: number, y0: number, x1: number, y1: number): Ring => [x0, y0, x1, y0, x1, y1, x0, y1]
const overlaps = (b: Bbox, x0: number, y0: number, x1: number, y1: number): boolean => x0 < b[2] && x1 > b[0] && y0 < b[3] && y1 > b[1]

type World = { sources: Sources, fieldBoxes: Bbox[], placeCalls: () => number }

// version changes the crops, so a second cut has other bytes than the first.
function world(version = 1): World {
  const fieldBoxes: Bbox[] = []
  let calls = 0, places = 0
  const provinceList: Province[] = [
    { name: 'West', rings: [square(40_000, 40_000, 50_000, 60_000)] },
    { name: 'East', rings: [square(50_000, 40_000, 60_000, 60_000)] }
  ]
  const placeList: Place[] = [{ c: 0, x: 47_000, y: 47_000, n: 'City' }, { c: 2, x: 53_000, y: 56_000, n: 'Village' }]
  const raw: RawMark[] = [
    { id: 'node/1', x: 47_100, y: 47_100, tags: { building: 'church' } },
    { id: 'node/2', x: 55_000, y: 45_000, tags: { man_made: 'windmill' } }
  ]
  const sources: Sources = {
    provinces: async () => provinceList,
    template: async () => 'https://tiles.test/planet/1/{z}/{x}/{y}.pbf',
    places: async (box) => {
      calls++; places++
      return placeList.filter(p => overlaps(box, p.x, p.y, p.x + 1, p.y + 1))
    },
    marks: async (box) => {
      calls++
      return raw.filter(m => overlaps(box, m.x, m.y, m.x + 1, m.y + 1))
    },
    fields: async (box) => {
      calls++
      fieldBoxes.push(box)
      const out: Field[] = []
      for (let x = box[0]; x < box[2]; x += 5000) {
        for (let y = box[1]; y < box[3]; y += 5000) out.push({ id: `p${x}_${y}`, c: (x / 5000 + y / 5000 + version) % 10, r: square(x + 500, y + 500, x + 3500, y + 3000) })
      }
      // one parcel across the border of the blocks 0_0 and 1_0
      if (overlaps(box, 48_000, 41_000, 52_000, 44_000)) out.push({ id: 'border', c: 3, r: square(48_000, 41_000, 52_000, 44_000) })
      return out
    },
    osm: async (box): Promise<OsmFeatures> => {
      calls++
      if (!overlaps(box, 40_000, 40_000, 60_000, 60_000)) return { polys: [], lines: [], places: [] }
      return {
        polys: [{ layer: 'water', c: 0, r: [square(42_000, 52_000, 58_000, 54_000)] }],
        lines: [{ layer: 'roads', c: 1, p: [40_000, 41_000, 60_000, 59_000] }],
        places: []
      }
    },
    stats: () => ({ requests: calls, bytes: calls * 1000 })
  }
  return { sources, fieldBoxes, placeCalls: () => places }
}

let dir = ''
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'pipeline-run-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const quiet = (): void => {}

async function files(folder: string): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>()
  for (const name of (await readdir(folder)).sort()) out.set(name, await readFile(join(folder, name)))
  return out
}

const owt = (m: Map<string, Buffer>): Map<string, Buffer> => new Map([...m].filter(([k]) => k.endsWith('.owt')))

// The tiles an index lists, decoded by its documented layout, not by the code that wrote it.
function listed(index: TileIndex): string[] {
  const [tx0, ty0, tx1, ty1] = index.extent
  const bytes = Buffer.from(index.bits, 'base64')
  const w = tx1 - tx0 + 1
  const out: string[] = []
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const i = (ty - ty0) * w + tx - tx0
      if (((bytes[i >> 3] ?? 0) >> (i & 7)) & 1) out.push(`${tx}_${ty}`)
    }
  }
  return out.sort()
}

describe('runTiles', () => {
  it('a run stopped after a block skips the finished blocks on restart and publishes the same bytes', async () => {
    const a = join(dir, 'a'), b = join(dir, 'b')
    await runTiles({ region: 'nl', cut: 'c1', out: a, cacheDir: join(a, 'cache'), sources: world().sources, log: quiet })

    const stopped = world()
    const stop = async (info: BlockInfo): Promise<void> => {
      if (info.index === 1) throw new Error('stopped')
    }
    await expect(runTiles({ region: 'nl', cut: 'c1', out: b, cacheDir: join(b, 'cache'), sources: stopped.sources, log: quiet, onBlock: stop })).rejects.toThrow('stopped')
    const firstBox = stopped.fieldBoxes[0]

    const resumed = world()
    await runTiles({ region: 'nl', cut: 'c1', out: b, cacheDir: join(b, 'cache'), sources: resumed.sources, log: quiet })
    expect(resumed.fieldBoxes).toHaveLength(3)
    expect(resumed.fieldBoxes).not.toContainEqual(firstBox)
    expect(resumed.placeCalls()).toBe(0)

    const want = owt(await files(join(a, 'c1')))
    expect(want.size).toBe(16)
    expect(owt(await files(join(b, 'c1')))).toEqual(want)
  })

  it('a resumed cut keeps the tile template it started with and does not ask the TileJSON again', async () => {
    const out = join(dir, 'out'), cacheDir = join(dir, 'cache')
    const stop = async (info: BlockInfo): Promise<void> => {
      if (info.index === 1) throw new Error('stopped')
    }
    await expect(runTiles({ region: 'nl', cut: 'c1', out, cacheDir, sources: world().sources, log: quiet, onBlock: stop })).rejects.toThrow('stopped')

    // OpenFreeMap published a newer snapshot while the cut was stopped.
    const base = world().sources
    let asked = 0
    const used: string[] = []
    const moved: Sources = {
      ...base,
      template: async () => {
        asked++
        return 'https://tiles.test/planet/2/{z}/{x}/{y}.pbf'
      },
      osm: async (box, template) => {
        used.push(template)
        return base.osm(box, template)
      }
    }
    await runTiles({ region: 'nl', cut: 'c1', out, cacheDir, sources: moved, log: quiet })
    expect(asked).toBe(0)
    expect(used).toHaveLength(3)
    expect(new Set(used)).toEqual(new Set(['https://tiles.test/planet/1/{z}/{x}/{y}.pbf']))
  })

  it('refuses a cut id that is already in --out, also with an empty cache, and leaves it alone', async () => {
    const out = join(dir, 'out')
    await runTiles({ region: 'nl', cut: 'first', out, cacheDir: join(dir, 'cache1'), sources: world(1).sources, log: quiet })
    const before = await files(join(out, 'first'))

    await expect(runTiles({ region: 'west', cut: 'first', out, cacheDir: join(dir, 'cache2'), sources: world(2).sources, log: quiet })).rejects.toThrow('already published')
    expect(await readdir(out)).toEqual(['first'])
    expect(await files(join(out, 'first'))).toEqual(before)
  })

  it('writes index.json and index.js with the same { cut, year, extent, bits }, the bits listing exactly the tile files', async () => {
    const out = join(dir, 'out')
    await runTiles({ region: 'west', cut: 'c3', out, cacheDir: join(dir, 'cache'), sources: world().sources, log: quiet })
    const keys = [...owt(await files(join(out, 'c3'))).keys()].map(k => k.replace('.owt', '')).sort()

    const json = JSON.parse(await readFile(join(out, 'c3', 'index.json'), 'utf8')) as TileIndex
    const mod = await import(pathToFileURL(join(out, 'c3', 'index.js')).href) as { default: TileIndex }
    expect(Object.keys(json).sort()).toEqual(['bits', 'cut', 'extent', 'year'])
    expect(json).toMatchObject({ cut: 'c3', year: 2025, extent: [8, 8, 9, 11] })
    expect(mod.default).toEqual(json)
    expect(keys).toHaveLength(8)
    expect(listed(json)).toEqual(keys)

    // An L shape fixes the layout: row-major from ty0 and lowest bit first give 0b10110.
    expect(tileIndex('x', 2025, ['9_8', '8_9', '8_10'])).toEqual({ cut: 'x', year: 2025, extent: [8, 8, 9, 10], bits: 'Fg==' })
  })

  it('prints a summary of tiles, sizes, tiles over 60 KB, requests, bytes and minutes and writes it to the manifest', async () => {
    const out = join(dir, 'out')
    const lines: string[] = []
    let t = 0
    const now = (): number => (t += 30_000)
    const w = world()
    const summary = await runTiles({ region: 'nl', cut: 'c5', out, cacheDir: join(dir, 'cache'), sources: w.sources, log: l => lines.push(l), now, limits: { warnBytes: 100 } })

    const sizes = [...owt(await files(join(out, 'c5')))].map(([name, b]) => ({ key: name.replace('.owt', ''), bytes: b.length }))
    const largest = Math.max(...sizes.map(s => s.bytes))
    expect(summary).toMatchObject({
      cut: 'c5',
      tiles: 16,
      totalBytes: sizes.reduce((n, s) => n + s.bytes, 0),
      largest: { bytes: largest },
      over: sizes.filter(s => s.bytes > 100).map(s => s.key).sort(),
      requests: w.sources.stats().requests,
      downloadBytes: w.sources.stats().bytes
    })
    expect(summary.minutes).toBeGreaterThan(0)
    const manifest = JSON.parse(await readFile(join(out, 'c5', 'manifest.json'), 'utf8')) as { summary: unknown, licences: string[] }
    expect(manifest.summary).toEqual(summary)
    expect(manifest.licences.join(' ')).toContain('OpenStreetMap')
    expect(lines.join('\n')).toContain('16 tiles')
  })
})

describe('publish', () => {
  // A tile whose ring leaves Int16: 40000 is stored as -25536 by decodeTile.
  const wide = (): Uint8Array => gzipSync(encodeTile({ fields: [{ c: 0, r: [[0, 0, 40_000, 0, 40_000, 10]] }] }))

  it.each([
    { name: 'a tile that does not decode', bytes: (): Uint8Array => gzipSync(Buffer.from('not a tile')), limits: {}, error: /9_9: does not decode/ },
    { name: 'a coordinate outside Int16', bytes: wide, limits: {}, error: /9_9: a coordinate outside Int16/ },
    { name: 'a tile over the tile limit', bytes: (): Uint8Array => gzipSync(encodeTile({})), limits: { tileBytes: 10 }, error: /9_9: [\d.]+ KB gzip, over/ },
    { name: 'a cut over the cut limit', bytes: (): Uint8Array => gzipSync(encodeTile({})), limits: { cutBytes: 10 }, error: /cut bad: [\d.]+ KB gzip, over/ }
  ])('$name fails the publish, names the tiles and writes nothing to --out', async ({ bytes, limits, error }) => {
    const out = join(dir, 'out')
    const work = join(dir, 'work')
    await mkdir(work, { recursive: true })
    await writeFile(join(work, '9_9.owt'), bytes())
    const input = { out, cut: 'bad', region: '40000,45000,45000,50000', year: 2025, work, keys: ['9_9'], template: 'x', counts: {}, stats: { requests: 0, bytes: 0, minutes: 0 }, limits }
    await expect(publish(input)).rejects.toThrow(error)

    expect(await readdir(out).catch(() => [])).toEqual([])
  })
})
