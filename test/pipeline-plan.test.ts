import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '../pipeline/http'
import type { Client } from '../pipeline/http'
import { marks, thin } from '../pipeline/marks'
import type { RawMark } from '../pipeline/marks'
import { blocksOf, provinces, tilesFor } from '../pipeline/plan'
import type { Place } from '../pipeline/types'

// Which 5 km tiles exist (province polygons from PDOK), the churches
// and windmills from Overpass with host fallback, and the country-wide thinning of
// marks and hubs.

const encode = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value))

type Answer = Uint8Array | Error

function fakeClient(answer: (host: string, body: string) => Answer): { client: Client, posts: string[] } {
  const posts: string[] = []
  const reply = async (url: string, body = ''): Promise<Uint8Array> => {
    const host = new URL(url).host
    posts.push(host)
    const a = answer(host, body)
    if (a instanceof Error) throw a
    return a
  }
  const client: Client = { get: url => reply(url), post: reply, stats: () => ({ requests: posts.length, bytes: 0, cacheHits: 0 }) }
  return { client, posts }
}

// GeoJSON as PDOK serves it with crs=EPSG:28992: rings closed, x before y.
const closed = (pts: number[][]): number[][] => [...pts, pts[0] ?? []]
const square = (x0: number, y0: number, x1: number, y1: number): number[][] => closed([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])

const pdok = {
  type: 'FeatureCollection',
  numberReturned: 2,
  features: [
    {
      type: 'Feature',
      properties: { naam: 'Noord-Holland' },
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          // 20 x 20 km with a 7 x 7 km hole that swallows tile 21_91 whole
          [square(100000, 450000, 120000, 470000), square(104000, 454000, 111000, 461000).reverse()],
          // a thin strip with no vertex in tile 25_90, only an edge crossing it
          [square(124000, 450400, 131000, 450600)]
        ]
      }
    },
    {
      type: 'Feature',
      properties: { naam: 'Fryslân' },
      // a small square inside tile 23_93, which Noord-Holland already covers
      geometry: { type: 'MultiPolygon', coordinates: [[square(116000, 466000, 117000, 467000)]] }
    }
  ]
}

const ring = (from: [number, number], to: [number, number]): string[] => {
  const keys: string[] = []
  for (let tx = from[0]; tx <= to[0]; tx++) for (let ty = from[1]; ty <= to[1]; ty++) keys.push(`${tx}_${ty}`)
  return keys
}

describe('tile plan', () => {
  it('returns exactly the 5 km tiles that intersect a province inside nl, a province or an RD bbox, plus those within a margin, and refuses an unknown province', async () => {
    const { client } = fakeClient(() => encode(pdok))
    const list = await provinces(client)

    const noordHolland = ring([20, 90], [23, 93]).filter(k => k !== '21_91')
    const strip = ['24_90', '25_90', '26_90']
    const byTxTy = (a: string, b: string): number => {
      const [ax = 0, ay = 0] = a.split('_').map(Number)
      const [bx = 0, by = 0] = b.split('_').map(Number)
      return ax - bx || ay - by
    }

    expect(tilesFor('nl', list)).toEqual([...noordHolland, ...strip].sort(byTxTy))
    expect(tilesFor('noord holland', list)).toEqual([...noordHolland, ...strip].sort(byTxTy))
    expect(tilesFor('Fryslan', list)).toEqual(['23_93'])
    expect(tilesFor('100000,450000,110000,460000', list)).toEqual(['20_90', '20_91', '21_90'])
    expect(tilesFor('132000,480000,150000,490000', list)).toEqual([])
    expect(() => tilesFor('Brabant', list)).toThrow(/Brabant/)

    // A margin adds every tile that comes within that distance of a tile of the region, measured
    // square to square: 5 km is the ring of eight around the one tile of Fryslan, 6 km the 5 x 5
    // block without its corners, which lie 7.1 km off.
    expect(tilesFor('Fryslan', list, 5000)).toEqual(ring([22, 92], [24, 94]))
    expect(tilesFor('Fryslan', list, 6000)).toEqual(ring([21, 91], [25, 95]).filter(k => !['21_91', '21_95', '25_91', '25_95'].includes(k)))
    expect(tilesFor('100000,450000,110000,460000', list, 5000)).toEqual(ring([19, 89], [22, 92]).filter(k => k !== '22_92'))

    const blocks = blocksOf(tilesFor('nl', list))
    expect(blocks.map(b => b.id)).toEqual(['2_9'])
    expect(blocks[0]?.bbox).toEqual([100000, 450000, 150000, 500000])
  })
})

describe('marks from Overpass', () => {
  let cacheDir = ''
  beforeEach(async () => { cacheDir = await mkdtemp(join(tmpdir(), 'tiles-plan-')) })
  afterEach(async () => { await rm(cacheDir, { recursive: true, force: true }) })

  const elements = {
    elements: [
      { type: 'node', id: 1, lat: 52.09, lon: 5.12, tags: { building: 'church' } },
      { type: 'way', id: 2, center: { lat: 52.1, lon: 5.13 }, tags: { man_made: 'windmill' } }
    ]
  }
  const bbox: [number, number, number, number] = [130000, 450000, 140000, 460000]

  it('tries the next Overpass host on 502, 429 or a timeout, and names every host when all fail', async () => {
    const first = fakeClient((host) => {
      if (host === 'overpass-api.de') return new Error('POST failed after 5 tries, last: 502')
      if (host === 'overpass.kumi.systems') return encode({ remark: 'runtime error: Query timed out in "query" at line 1 after 91 seconds.', elements: [] })
      return encode(elements)
    })
    const got = await marks(first.client, bbox, { cacheDir })
    expect(got.map(m => m.id)).toEqual(['node/1', 'way/2'])
    expect(first.posts).toEqual(['overpass-api.de', 'overpass.kumi.systems', 'overpass.private.coffee'])

    // A rerun from the warm cache asks no host, also not the one that failed the first time.
    const rerun = fakeClient(() => new Error('POST failed after 5 tries, last: 429'))
    expect(await marks(rerun.client, bbox, { cacheDir })).toEqual(got)
    expect(rerun.posts).toEqual([])

    const down = fakeClient(() => new Error('POST failed after 5 tries, last: timeout'))
    const other: [number, number, number, number] = [140000, 450000, 150000, 460000]
    const failure = marks(down.client, other, { cacheDir })
    await expect(failure).rejects.toThrow(/overpass-api\.de.*overpass\.kumi\.systems.*overpass\.private\.coffee/s)
  })

  it('a 200 that is not Overpass JSON (an HTML error page, a runtime-error remark) fails that host and is asked again on the next run', async () => {
    const html = '<html><body><p>open64: 0 Success /osm3s_osm_base Dispatcher_Client::1</p></body></html>'
    const remark = JSON.stringify({ remark: 'runtime error: Query timed out in "query" at line 1 after 91 seconds.', elements: [] })
    const run = async (privateCoffee: string): Promise<{ result: Promise<RawMark[]>, asked: string[] }> => {
      const asked: string[] = []
      vi.stubGlobal('fetch', async (input: string | URL | Request): Promise<Response> => {
        const host = new URL(input instanceof Request ? input.url : input).host
        asked.push(host)
        if (host === 'overpass-api.de') return new Response('at capacity', { status: 502 })
        if (host === 'overpass.kumi.systems') return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } })
        return new Response(privateCoffee, { status: 200 })
      })
      const client = createClient({ cacheDir, tries: 1, sleep: async () => {} })
      const result = marks(client, bbox, { cacheDir })
      await result.catch(() => {})
      return { result, asked }
    }
    try {
      const first = await run(remark)
      await expect(first.result).rejects.toThrow(/overpass\.kumi\.systems.*overpass\.private\.coffee/s)

      const second = await run(JSON.stringify(elements))
      expect((await second.result).map(m => m.id)).toEqual(['node/1', 'way/2'])
      expect(second.asked).toEqual(['overpass-api.de', 'overpass.kumi.systems', 'overpass.private.coffee'])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('country-wide thinning', () => {
  const church = (id: string, x: number, y: number, tags: Record<string, string> = {}): RawMark => ({ id, x, y, tags: { building: 'church', ...tags } })
  const mill = (id: string, x: number, y: number, tags: Record<string, string> = {}): RawMark => ({ id, x, y, tags: { man_made: 'windmill', ...tags } })
  const byPlace = <T extends { x: number, y: number }>(list: T[]): T[] => [...list].sort((a, b) => a.x - b.x || a.y - b.y)

  it('leaves out ruined, disused and pumping mills and keeps one church per 2400 m, one mill per 700 m, 300 m apart, nearest a centre first', () => {
    const places: Place[] = [{ c: 2, x: 150000, y: 450000, n: 'Village' }]
    const raw: RawMark[] = [
      church('far', 151500, 450000), // 1400 m from 'near': kept only if the input order wins
      church('near', 150100, 450000),
      church('next', 152600, 450000), // 2500 m from 'near'
      mill('m1', 150000, 452000),
      mill('m2', 150600, 452000), // 600 m from m1
      mill('m3', 150800, 452000), // 800 m from m1
      mill('m4', 152800, 450000), // 200 m from church 'next'
      mill('ruin', 160000, 450000, { ruins: 'yes' }),
      mill('disused', 162000, 450000, { disused: 'yes' }),
      mill('pump', 164000, 450000, { 'windmill:type': 'windpump' })
    ]

    expect(byPlace(thin(places, raw).marks)).toEqual([
      { c: 1, x: 150000, y: 452000 },
      { c: 0, x: 150100, y: 450000 },
      { c: 1, x: 150800, y: 452000 },
      { c: 0, x: 152600, y: 450000 }
    ])
  })

  it('puts the hub of a city, town or village on a church within min(0.6 x reach, 900 m) of its centre', () => {
    const places: Place[] = [
      { c: 0, x: 200000, y: 500000, n: 'City' }, // limit 900
      { c: 1, x: 220000, y: 500000, n: 'Town' }, // limit 900
      { c: 2, x: 240000, y: 500000, n: 'Village' }, // limit 390
      { c: 2, x: 260000, y: 500000, n: 'Hamlet' },
      { c: 3, x: 280000, y: 500000, n: 'Suburb' }, // suburbs keep their centre
      { c: 2, x: 300000, y: 500000, n: 'Millbrook' } // a mill is no heart
    ]
    const raw: RawMark[] = [
      church('city', 200850, 500000),
      church('town', 220950, 500000),
      church('village', 240380, 500000),
      church('hamlet', 260400, 500000),
      church('suburb', 280100, 500000),
      mill('mill', 300050, 500000)
    ]

    expect(byPlace(thin(places, raw).hubs)).toEqual([
      { c: 0, x: 200850, y: 500000 },
      { c: 1, x: 220000, y: 500000 },
      { c: 2, x: 240380, y: 500000 },
      { c: 2, x: 260000, y: 500000 },
      { c: 3, x: 280000, y: 500000 },
      { c: 2, x: 300000, y: 500000 }
    ])
  })

  it('gives the same marks and hubs for the country as one region and as two overlapping halves', () => {
    const places: Place[] = [
      { c: 0, x: 200000, y: 500000, n: 'City' },
      { c: 2, x: 240100, y: 500000, n: 'Village' }, // the same place twice, 100 m apart: one of them goes
      { c: 2, x: 240000, y: 500000, n: 'Village' },
      { c: 3, x: 240000, y: 500000, n: 'Village' }, // and once more as a suburb on the same spot
      { c: 2, x: 300000, y: 500000, n: 'Between' }
    ]
    const raw: RawMark[] = [
      church('city', 200300, 500000),
      mill('mill', 239000, 500000),
      church('north', 300000, 501000), // as near to 'Between' as 'south', 2000 m apart: one of them goes
      church('south', 300000, 499000)
    ]
    const west = (p: { x: number }): boolean => p.x <= 260000
    const east = (p: { x: number }): boolean => p.x >= 230000

    const whole = thin(places, raw)
    const halves = thin([...places.filter(east).reverse(), ...places.filter(west)], [...raw.filter(east).reverse(), ...raw.filter(west)])

    expect(halves).toEqual(whole)
    expect(whole.marks).toHaveLength(3)
    expect(whole.hubs).toHaveLength(3)
  })
})
