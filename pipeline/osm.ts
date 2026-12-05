import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { PLACES, fromRD, toRD } from '../src/geo.js'
import type { Box } from './brp'
import { area, clipLine, clipRing } from './geometry'
import type { Client } from './http'
import type { LineLayer, OsmLine, OsmPoly, Place, PolyLayer, Ring } from './types'

// Water, woods, parks, built-up land, roads, rail and place names: OpenStreetMap through
// the OpenFreeMap vector tiles, zoom 12, OpenMapTiles schema. A cut reads every tile
// from one dated template, so a rerun of the same cut reads the same snapshot (and hits
// the client's disk cache).

export type { Box } from './brp'
export type OsmFeatures = { polys: OsmPoly[], lines: OsmLine[], places: Place[] }

export const OPENFREEMAP_TILEJSON = 'https://tiles.openfreemap.org/planet'

const Z = 12
const N = 2 ** Z

type Props = Record<string, number | string | boolean>
type Each = (name: string, fn: (p: Props, rings: Ring[], type: number, extent: number) => void) => void
// Tile units of one layer (extent E) to RD metres.
type ToRD = (E: number) => (r: Ring) => Ring

// geo.js is plain JavaScript; fromRD answers [lat, lng] and toRD [x, y].
const wgs = (x: number, y: number): [number, number] => fromRD(x, y) as [number, number]
const rdOf = (lat: number, lng: number): [number, number] => toRD(lat, lng) as [number, number]
const lng2x = (lng: number): number => (lng + 180) / 360 * N
const lat2y = (lat: number): number => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * N

// The dated tile URL of today's OpenFreeMap planet, e.g. .../planet/20261122_124456_pt/{z}/{x}/{y}.pbf.
export async function openFreeMapTemplate(client: Client): Promise<string> {
  const json = JSON.parse(new TextDecoder().decode(await client.get(OPENFREEMAP_TILEJSON))) as { tiles?: unknown }
  const template = Array.isArray(json.tiles) ? json.tiles[0] : undefined
  if (typeof template !== 'string' || !['{z}', '{x}', '{y}'].every((k) => template.includes(k))) {
    throw new Error(`OpenFreeMap TileJSON has no tile template: ${OPENFREEMAP_TILEJSON}`)
  }
  return template
}

// Reads every z12 tile over the box; empty bytes (a 204 or 404, open sea) are an empty tile.
async function readTiles(client: Client, box: Box, template: string, read: (each: Each, rd: ToRD) => void): Promise<void> {
  const [x0, y0, x1, y1] = box
  const c = [wgs(x0, y0), wgs(x1, y0), wgs(x0, y1), wgs(x1, y1)]
  const lat = c.map((v) => v[0])
  const lng = c.map((v) => v[1])
  const xa = Math.floor(lng2x(Math.min(...lng)))
  const xb = Math.floor(lng2x(Math.max(...lng)))
  const ya = Math.floor(lat2y(Math.max(...lat)))
  const yb = Math.floor(lat2y(Math.min(...lat)))
  for (let tx = xa; tx <= xb; tx++) {
    for (let ty = ya; ty <= yb; ty++) {
      const buf = await client.get(template.replace('{z}', String(Z)).replace('{x}', String(tx)).replace('{y}', String(ty)))
      if (!buf.length) continue
      const vt = new VectorTile(new PbfReader(buf))
      const rd: ToRD = (E) => (r) => {
        const o: Ring = []
        for (let i = 0; i < r.length; i += 2) {
          const lngP = (tx + r[i]! / E) / N * 360 - 180
          const latP = Math.atan(Math.sinh(Math.PI * (1 - 2 * (ty + r[i + 1]! / E) / N))) * 180 / Math.PI
          const p = rdOf(latP, lngP)
          o.push(p[0], p[1])
        }
        return o
      }
      const each: Each = (name, fn) => {
        const l = vt.layers[name]
        if (!l) return
        for (let i = 0; i < l.length; i++) {
          const f = l.feature(i)
          fn(f.properties, f.loadGeometry().map((r) => r.flatMap((p) => [p.x, p.y])), f.type, l.extent)
        }
      }
      read(each, rd)
    }
  }
}

const readPlaces = (each: Each, rd: ToRD, places: Map<string, Place>): void => {
  each('place', (p, r, _t, E) => {
    const k = PLACES.indexOf(String(p.class))
    const at = r[0]
    if (k < 0 || !p.name || !at || at[0]! < 0 || at[1]! < 0 || at[0]! >= E || at[1]! >= E) return
    const xy = rd(E)(at)
    const x = xy[0]!
    const y = xy[1]!
    places.set(`${p.name}|${Math.round(x / 500)}|${Math.round(y / 500)}`, { c: k, x, y, n: String(p.name) })
  })
}

// Every OSM feature over the box in RD metres, with the classes of src/geo.js
// (COVER, BUILT, WAYS, ROADS, PLACES). Each tile is clipped to its own extent first:
// the tile's buffer goes, so nothing is drawn twice.
export async function osmFeatures(client: Client, box: Box, template: string): Promise<OsmFeatures> {
  const polys: OsmPoly[] = []
  const lines: OsmLine[] = []
  const places = new Map<string, Place>()
  await readTiles(client, box, template, (each, rd) => {
    const poly = (layer: PolyLayer, cls: number, rings: Ring[], E: number): void => {
      let cur: Ring[] | null = null
      let sign = 0
      const flush = (): void => {
        if (cur?.length) polys.push({ layer, c: cls, r: cur.map(rd(E)) })
      }
      for (const raw of rings) {
        const ring = raw.slice(0, -2)
        const s = Math.sign(area(ring))
        if (!s) continue
        if (!sign) sign = s
        const cl = clipRing(ring, 0, 0, E, E)
        if (s === sign) {
          flush()
          cur = cl.length >= 6 ? [cl] : []
        } else if (cur?.length && cl.length >= 6) cur.push(cl)
      }
      flush()
    }
    const line = (layer: LineLayer, cls: number, rings: Ring[], E: number): void => {
      for (const r of rings) {
        for (const part of clipLine(r, 0, 0, E, E)) if (part.length >= 4) lines.push({ layer, c: cls, p: rd(E)(part) })
      }
    }
    each('water', (p, r, t, E) => {
      if (t === 3 && p.class !== 'swimming_pool' && p.brunnel !== 'tunnel') poly('water', 0, r, E)
    })
    each('landcover', (p, r, t, E) => {
      const k = p.class === 'wood' ? 0 : p.class === 'sand' ? 1 : p.subclass === 'heath' ? 2 : p.class === 'wetland' ? 3 : p.subclass === 'park' || p.subclass === 'garden' || p.subclass === 'cemetery' ? 4 : -1
      if (t === 3 && k >= 0) poly('cover', k, r, E)
    })
    each('landuse', (p, r, t, E) => {
      const k = p.class === 'residential' ? 0 : p.class === 'industrial' || p.class === 'commercial' || p.class === 'retail' ? 1 : -1
      if (t === 3 && k >= 0) poly('built', k, r, E)
    })
    each('waterway', (p, r, t, E) => {
      const k = p.class === 'river' ? 0 : p.class === 'canal' ? 1 : -1
      if (t === 2 && k >= 0 && p.brunnel !== 'tunnel') line('ways', k, r, E)
    })
    each('transportation', (p, r, t, E) => {
      const k = p.class === 'motorway' ? 0 : p.class === 'trunk' || p.class === 'primary' ? 1 : p.class === 'secondary' ? 2 : p.class === 'tertiary' ? 3 : p.class === 'rail' && p.subclass === 'rail' && !p.service ? 4 : -1
      if (t === 2 && k >= 0 && p.brunnel !== 'tunnel' && !p.ramp) line('roads', k, r, E)
    })
    readPlaces(each, rd, places)
  })
  return { polys, lines, places: [...places.values()] }
}

// Only the place layer, for thinning places over the whole country at once.
export async function placesOnly(client: Client, box: Box, template: string): Promise<Place[]> {
  const places = new Map<string, Place>()
  await readTiles(client, box, template, (each, rd) => readPlaces(each, rd, places))
  return [...places.values()]
}
