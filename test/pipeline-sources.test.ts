import { PbfWriter } from 'pbf'
import { describe, expect, it } from 'vitest'
import { BUILT, COVER, CROPS, PLACES, ROADS, WAYS, toRD } from '../src/geo.js'
import { brpFields } from '../pipeline/brp'
import type { Client } from '../pipeline/http'
import { OPENFREEMAP_TILEJSON, openFreeMapTemplate, osmFeatures, placesOnly } from '../pipeline/osm'
import type { Box } from '../pipeline/osm'

// The two land sources of the tile pipeline: BRP parcels from PDOK and
// OpenStreetMap from OpenFreeMap z12 vector tiles, read into RD features with the
// classes of src/geo.js. The network is a fake client answering by URL;
// the vector tile is encoded here with pbf, so the real decoder reads real bytes.

type Answer = (url: string) => Uint8Array
type Fake = { client: Client, urls: string[] }

const bytes = (v: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(v))
const EMPTY = new Uint8Array()

function fakeClient(answer: Answer): Fake {
  const urls: string[] = []
  const get = async (url: string): Promise<Uint8Array> => {
    urls.push(url)
    return answer(url)
  }
  const post = async (): Promise<Uint8Array> => {
    throw new Error('no post expected')
  }
  return { client: { get, post, stats: () => ({ requests: urls.length, bytes: 0, cacheHits: 0 }) }, urls }
}

// ---------- BRP ----------

type BrpGeometry = { type: 'Polygon', coordinates: number[][][] } | { type: 'MultiPolygon', coordinates: number[][][][] }
const square = (x: number, y: number): number[][] => [[x + 0.4, y + 0.6], [x + 100.5, y], [x + 100, y + 100], [x, y + 100], [x + 0.4, y + 0.6]]
// a feature as the PDOK API sends it: its field names and values are the BRP's own Dutch
const parcel = (id: string, category: string, crop: string, geometry: BrpGeometry, year = 2025) =>
  ({ type: 'Feature', id, properties: { category, gewas: crop, gewascode: 1, jaar: year, status: 'Definitief' }, geometry })
const poly = (x: number, y: number): BrpGeometry => ({ type: 'Polygon', coordinates: [square(x, y)] })
const page = (features: unknown[], next?: string) =>
  bytes({ type: 'FeatureCollection', features, numberReturned: features.length, links: next ? [{ rel: 'self', href: 'self' }, { rel: 'next', href: next }] : [{ rel: 'self', href: 'self' }] })

const BLOCK: Box = [140000, 450000, 150000, 460000]
const NEXT = 'https://api.pdok.nl/rvo/gewaspercelen/ogc/v1/collections/brpgewas/items?cursor=page2'

describe('brpFields', () => {
  it('follows next links to the last page, returns each parcel once with its outer ring in whole RD metres', async () => {
    const multi: BrpGeometry = { type: 'MultiPolygon', coordinates: [[square(141000, 451000)], [square(142000, 452000)]] }
    const first = page([parcel('a', 'Grasland', 'Grasland, blijvend', poly(140000, 450000)), parcel('b', 'Grasland', 'Grasland, blijvend', multi)], NEXT)
    const second = page([parcel('a', 'Grasland', 'Grasland, blijvend', poly(140000, 450000)), parcel('c', 'Bouwland', 'Snijmaïs', poly(143000, 453000))])
    const { client, urls } = fakeClient((url) => (url === NEXT ? second : first))

    const fields = await brpFields(client, BLOCK)

    expect(urls).toHaveLength(2)
    expect(urls[0]).toContain(encodeURIComponent('http://www.opengis.net/def/crs/EPSG/0/28992'))
    expect(fields.map((f) => f.id)).toEqual(['a', 'b', 'b_1', 'c'])
    expect(fields[0]!.r).toEqual([140000, 450001, 140101, 450000, 140100, 450100, 140000, 450100])
    expect(fields[3]!.c).toBe(CROPS.indexOf('maize'))
  })

  it('fails naming both years when a parcel is from another year', async () => {
    const { client } = fakeClient(() => page([parcel('old', 'Grasland', 'Grasland, blijvend', poly(140000, 450000), 2024)]))
    await expect(brpFields(client, BLOCK)).rejects.toThrow(/2024.*2025|2025.*2024/)
  })

  it('maps BRP crops to the crop classes and leaves out ditches, water and non-wood landscape elements', async () => {
    const rows: [string, string, string | null][] = [
      ['Grasland', 'Grasland, blijvend', 'grass'],
      ['Bouwland', 'Snijmaïs', 'maize'],
      ['Bouwland', 'Aardappelen, consumptie', 'potato'],
      ['Bouwland', 'Wintertarwe', 'grain'],
      ['Bouwland', 'Suikerbieten', 'beet'],
      ['Bouwland', 'Tulpen, bollen', 'flower'],
      ['Bouwland', 'Appels', 'fruit'],
      ['Bouwland', 'Uien, zaai', 'vegetable'],
      ['Natuurterrein', 'Natuurterrein (met regulier beheer)', 'nature'],
      ['Braakland', 'Braak, zwarte', 'fallow'],
      ['Bouwland', 'Luzerne', 'arable'],
      ['Landschapselement', 'Houtwal en houtsingel', 'trees'],
      ['Landschapselement', 'Sloot', null],
      ['Landschapselement', 'Poel en klein historisch water', null],
      ['Landschapselement', 'Natuurvriendelijke oever', null],
      ['Bouwland', 'Water', null]
    ]
    const { client } = fakeClient(() => page(rows.map(([cat, g], i) => parcel(`p${i}`, cat, g, poly(140000 + i * 200, 450000)))))

    const fields = await brpFields(client, BLOCK)

    const got = Object.fromEntries(fields.map((f) => [f.id, CROPS[f.c]]))
    const want = Object.fromEntries(rows.flatMap(([, , name], i) => (name ? [[`p${i}`, name]] : [])))
    expect(got).toEqual(want)
  })

  it('asks the 10 km blocks of the national grid a box touches, so a province box asks only what the nl box asked', async () => {
    const asked = async (box: Box): Promise<string[]> => {
      const { client, urls } = fakeClient(() => page([]))
      await brpFields(client, box)
      return urls.sort()
    }
    const cell = async (x: number, y: number): Promise<string> => (await asked([x, y, x + 10_000, y + 10_000]))[0]!

    // A province's tile bounds start on odd 5 km tiles, the nl block's tiles elsewhere.
    const province = await asked([135000, 445000, 150000, 455000])
    const nl = await asked([130000, 435000, 180000, 485000])

    const grid = await Promise.all([[130000, 440000], [130000, 450000], [140000, 440000], [140000, 450000]].map(([x, y]) => cell(x!, y!)))
    expect(province).toEqual(grid.sort())
    expect(province.filter((u) => !nl.includes(u))).toEqual([])
  })
})

// ---------- OpenFreeMap ----------

type Props = Record<string, string | number>
type Spec = { layer: string, type: 1 | 2 | 3, props: Props, rings: [number, number][][] }

const zigzag = (n: number): number => (n << 1) ^ (n >> 31)

function geometry(type: 1 | 2 | 3, rings: [number, number][][]): number[] {
  const out: number[] = []
  let cx = 0
  let cy = 0
  for (const ring of rings) {
    ring.forEach(([x, y], i) => {
      if (i === 0) out.push(1 | (1 << 3))
      if (i === 1) out.push(2 | ((ring.length - 1) << 3))
      out.push(zigzag(x - cx), zigzag(y - cy))
      cx = x
      cy = y
    })
    if (type === 3) out.push(7 | (1 << 3))
  }
  return out
}

// A Mapbox Vector Tile 2.1 with string or integer values, extent 4096.
function vectorTile(specs: Spec[]): Uint8Array {
  const pbf = new PbfWriter()
  const names = [...new Set(specs.map((s) => s.layer))]
  for (const name of names) {
    pbf.writeMessage(3, (_: null, w: PbfWriter) => {
      w.writeVarintField(15, 2)
      w.writeStringField(1, name)
      const keys: string[] = []
      const values: (string | number)[] = []
      const index = <T>(list: T[], v: T): number => (list.includes(v) ? list.indexOf(v) : list.push(v) - 1)
      for (const s of specs.filter((f) => f.layer === name)) {
        const tags = Object.entries(s.props).flatMap(([k, v]) => [index(keys, k), index(values, v)])
        w.writeMessage(2, (_f: null, fw: PbfWriter) => {
          fw.writePackedVarint(2, tags)
          fw.writeVarintField(3, s.type)
          fw.writePackedVarint(4, geometry(s.type, s.rings))
        }, null)
      }
      for (const k of keys) w.writeStringField(3, k)
      for (const v of values) {
        w.writeMessage(4, (_v: null, vw: PbfWriter) => {
          if (typeof v === 'string') vw.writeStringField(1, v)
          else vw.writeVarintField(5, v)
        }, null)
      }
      w.writeVarintField(5, 4096)
    }, null)
  }
  return pbf.finish()
}

const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
const hole = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x0, y1], [x1, y1], [x1, y0], [x0, y0]]
const area = (layer: string, props: Props, ring = rect(100, 100, 300, 300)): Spec => ({ layer, type: 3, props, rings: [ring] })
const path = (layer: string, props: Props, y = 1000): Spec => ({ layer, type: 2, props, rings: [[[100, y], [3000, y]]] })
const point = (props: Props, x = 2048, y = 2048): Spec => ({ layer: 'place', type: 1, props, rings: [[[x, y]]] })

// z12 tile 2107/1350 lies over Zeist; its centre in WGS84 by the slippy-map formula.
const TX = 2107
const TY = 1350
const centreLng = (TX + 0.5) / 4096 * 360 - 180
const centreLat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (TY + 0.5) / 4096))) * 180 / Math.PI
const [CX, CY] = toRD(centreLat, centreLng) as [number, number]
const NEAR_CENTRE: Box = [CX - 100, CY - 100, CX + 100, CY + 100]
const TEMPLATE = 'https://tiles.example/planet/20261122_snapshot/{z}/{x}/{y}.pbf'
const tileUrl = (x: number, y: number): string => `https://tiles.example/planet/20261122_snapshot/12/${x}/${y}.pbf`

const ZEIST = vectorTile([
  { layer: 'water', type: 3, props: { class: 'lake' }, rings: [rect(100, 100, 900, 900), hole(300, 300, 500, 500)] },
  area('water', { class: 'swimming_pool' }),
  area('water', { class: 'lake', brunnel: 'tunnel' }),
  area('landcover', { class: 'wood', subclass: 'forest' }),
  area('landcover', { class: 'sand', subclass: 'beach' }),
  area('landcover', { class: 'grass', subclass: 'heath' }),
  area('landcover', { class: 'wetland', subclass: 'marsh' }),
  area('landcover', { class: 'grass', subclass: 'park' }),
  area('landcover', { class: 'grass', subclass: 'scrub' }),
  area('landuse', { class: 'residential' }),
  area('landuse', { class: 'commercial' }),
  area('landuse', { class: 'farmland' }),
  path('waterway', { class: 'river' }),
  path('waterway', { class: 'canal' }),
  path('waterway', { class: 'stream' }),
  path('waterway', { class: 'river', brunnel: 'tunnel' }),
  { layer: 'transportation', type: 2, props: { class: 'motorway' }, rings: [[[-200, 2000], [4296, 2000]]] },
  { layer: 'transportation', type: 2, props: { class: 'motorway' }, rings: [[[0, 2100], [4096, 2100]]] },
  path('transportation', { class: 'primary' }),
  path('transportation', { class: 'secondary' }),
  path('transportation', { class: 'tertiary' }),
  path('transportation', { class: 'rail', subclass: 'rail' }),
  path('transportation', { class: 'rail', subclass: 'rail', service: 'yard' }),
  path('transportation', { class: 'motorway', ramp: 1 }),
  path('transportation', { class: 'primary', brunnel: 'tunnel' }),
  path('transportation', { class: 'minor' }),
  point({ class: 'town', name: 'Zeist' }),
  point({ class: 'hamlet', name: 'Bosch en Duin' }, 1000, 1000),
  point({ class: 'village' }, 1200, 1200),
  point({ class: 'city', name: 'Utrecht' }, -50, 2048)
])

const length = (p: number[]): number => {
  let d = 0
  for (let i = 2; i < p.length; i += 2) d += Math.hypot(p[i]! - p[i - 2]!, p[i + 1]! - p[i - 1]!)
  return d
}

describe('osmFeatures', () => {
  it('returns water, landcover, landuse, waterways, roads and places in RD with their classes and exclusions', async () => {
    const { client } = fakeClient((url) => (url === tileUrl(TX, TY) ? ZEIST : EMPTY))

    const osm = await osmFeatures(client, NEAR_CENTRE, TEMPLATE)

    const names = { cover: COVER, built: BUILT, water: ['water'], ways: WAYS, roads: ROADS }
    const got = [...osm.polys.map((p) => `${p.layer}:${names[p.layer][p.c]}`), ...osm.lines.map((l) => `${l.layer}:${names[l.layer][l.c]}`)].sort()
    expect(got).toEqual([
      'built:industrial', 'built:residential',
      'cover:heath', 'cover:park', 'cover:sand', 'cover:wetland', 'cover:wood',
      'roads:motorway', 'roads:motorway', 'roads:primary', 'roads:rail', 'roads:secondary', 'roads:tertiary',
      'water:water',
      'ways:canal', 'ways:river'
    ].sort())
    expect(osm.polys.find((p) => p.layer === 'water')!.r).toHaveLength(2)
    const [buffered, inside] = osm.lines.filter((l) => l.layer === 'roads' && l.c === 0).map((l) => length(l.p))
    expect(Math.abs(buffered! - inside!)).toBeLessThan(1)

    expect(osm.places).toHaveLength(1)
    const zeist = osm.places[0]!
    expect([zeist.n, PLACES[zeist.c]]).toEqual(['Zeist', 'town'])
    expect(Math.hypot(zeist.x - CX, zeist.y - CY)).toBeLessThan(1)
    expect(await placesOnly(client, NEAR_CENTRE, TEMPLATE)).toEqual(osm.places)
  })

  it('treats a tile OpenFreeMap answered with 204 or 404 (empty bytes) as empty and goes on to the next', async () => {
    const { client, urls } = fakeClient((url) => (url === tileUrl(TX, TY) ? ZEIST : EMPTY))
    const corner = toRD(Math.atan(Math.sinh(Math.PI * (1 - 2 * TY / 4096))) * 180 / Math.PI, TX / 4096 * 360 - 180) as [number, number]
    const across: Box = [corner[0] - 100, corner[1] - 100, corner[0] + 100, corner[1] + 100]

    const osm = await osmFeatures(client, across, TEMPLATE)

    expect(urls).toHaveLength(4)
    expect(osm.places.map((p) => p.n)).toEqual(['Zeist'])
  })

  it('fetches tiles only from the given dated template, never from the TileJSON', async () => {
    const tilejson = { tilejson: '3.0.0', tiles: [TEMPLATE], minzoom: 0, maxzoom: 14 }
    const { client: json } = fakeClient((url) => (url === OPENFREEMAP_TILEJSON ? bytes(tilejson) : EMPTY))
    expect(await openFreeMapTemplate(json)).toBe(TEMPLATE)

    const { client, urls } = fakeClient((url) => (url === tileUrl(TX, TY) ? ZEIST : EMPTY))
    await osmFeatures(client, NEAR_CENTRE, TEMPLATE)
    await placesOnly(client, NEAR_CENTRE, TEMPLATE)

    expect(urls).toEqual([tileUrl(TX, TY), tileUrl(TX, TY)])
  })
})
