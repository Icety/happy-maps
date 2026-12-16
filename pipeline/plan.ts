import { TILE, tileKey } from '../src/geo.js'
import type { Client } from './http'
import type { Ring } from './types'

// Which tiles exist: every 5 km square of the RD grid that intersects a Dutch province
// polygon (PDOK BRK Bestuurlijke Gebieden, used only to choose tiles, never drawn), for a
// region `nl`, a province name or an RD bbox `x0,y0,x1,y1`, plus every square within a
// margin of those, so the land around the region is drawn too. The runner works in
// blocks of 50 x 50 km.

export type Bbox = [number, number, number, number]

// Every ring of a province, outer rings and holes alike: inside is decided even-odd.
export type Province = { name: string, rings: Ring[] }

export type Block = { id: string, bbox: Bbox, keys: string[] }

const PROVINCES_URL = 'https://api.pdok.nl/kadaster/brk-bestuurlijke-gebieden/ogc/v1/collections/provinciegebied/items?f=json&limit=50&crs=http://www.opengis.net/def/crs/EPSG/0/28992'
const BLOCK_TILES = 10 // 50 km

type Position = number[]
type Geometry = { type: 'Polygon', coordinates: Position[][] } | { type: 'MultiPolygon', coordinates: Position[][][] }
type Feature = { properties: { naam?: string }, geometry: Geometry } // naam: the name field as PDOK sends it

// GeoJSON repeats the first point at the end; a Ring does not.
function toRing(positions: Position[]): Ring {
  const r: Ring = []
  for (const [x = 0, y = 0] of positions) r.push(x, y)
  const n = r.length
  if (n >= 4 && r[0] === r[n - 2] && r[1] === r[n - 1]) r.length = n - 2
  return r
}

export async function provinces(client: Client): Promise<Province[]> {
  const body = JSON.parse(new TextDecoder().decode(await client.get(PROVINCES_URL))) as { features?: Feature[] }
  const features = body.features ?? []
  if (!features.length) throw new Error(`PDOK gave no province polygons: ${PROVINCES_URL}`)
  return features.map((f) => {
    const name = f.properties.naam
    if (!name) throw new Error('PDOK gave a province without a name (field naam)')
    const polygons = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates
    return { name, rings: polygons.flat().map(toRing).filter(r => r.length >= 6) }
  })
}

// Case, spaces, dashes and accents folded: "noord holland" finds "Noord-Holland", "Fryslan" "Fryslân".
const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[\s-]+/g, '-').trim()

const keyOf = (key: string): [number, number] => {
  const [tx = 0, ty = 0] = key.split('_').map(Number)
  return [tx, ty]
}

const byTile = (a: string, b: string): number => {
  const [ax, ay] = keyOf(a), [bx, by] = keyOf(b)
  return ax - bx || ay - by
}

// Does the segment a-b pass through the open square (x0, x1) x (y0, y1)? Liang-Barsky with
// strict bounds, so an edge that only runs along a tile border does not claim that tile.
function crossesSquare(ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number): boolean {
  const dx = bx - ax, dy = by - ay
  let t0 = 0, t1 = 1
  for (const [p, q] of [[-dx, ax - x0], [dx, x1 - ax], [-dy, ay - y0], [dy, y1 - ay]] as const) {
    if (p === 0) {
      if (q <= 0) return false
      continue
    }
    const t = q / p
    if (p < 0) t0 = Math.max(t0, t)
    else t1 = Math.min(t1, t)
  }
  return t0 < t1
}

// The tiles whose open square overlaps the inside of the rings, limited to tx in [tx0, tx1], ty in [ty0, ty1].
// A tile with an edge through it overlaps; a tile without one is wholly inside or wholly outside,
// and its centre decides (even-odd over every ring, one scan line per tile row).
function tilesOfRings(rings: Ring[], tx0: number, ty0: number, tx1: number, ty1: number, out: Set<string>): void {
  const hit = new Set<string>()
  for (const r of rings) {
    const n = r.length
    for (let i = 0; i < n; i += 2) {
      const j = (i + 2) % n
      const ax = r[i] ?? 0, ay = r[i + 1] ?? 0, bx = r[j] ?? 0, by = r[j + 1] ?? 0
      const fx = Math.max(tx0, Math.floor(Math.min(ax, bx) / TILE)), lx = Math.min(tx1, Math.floor(Math.max(ax, bx) / TILE))
      const fy = Math.max(ty0, Math.floor(Math.min(ay, by) / TILE)), ly = Math.min(ty1, Math.floor(Math.max(ay, by) / TILE))
      for (let tx = fx; tx <= lx; tx++) {
        for (let ty = fy; ty <= ly; ty++) {
          if (crossesSquare(ax, ay, bx, by, tx * TILE, ty * TILE, (tx + 1) * TILE, (ty + 1) * TILE)) hit.add(tileKey(tx, ty))
        }
      }
    }
  }
  for (const k of hit) out.add(k)
  for (let ty = ty0; ty <= ty1; ty++) {
    const y = (ty + 0.5) * TILE
    const xs: number[] = []
    for (const r of rings) {
      const n = r.length
      for (let i = 0; i < n; i += 2) {
        const j = (i + 2) % n
        const ax = r[i] ?? 0, ay = r[i + 1] ?? 0, bx = r[j] ?? 0, by = r[j + 1] ?? 0
        if ((ay > y) !== (by > y)) xs.push(ax + (y - ay) * (bx - ax) / (by - ay))
      }
    }
    xs.sort((a, b) => a - b)
    let k = 0
    for (let tx = tx0; tx <= tx1; tx++) {
      const x = (tx + 0.5) * TILE
      while (k < xs.length && (xs[k] ?? 0) < x) k++
      if (k % 2 === 1 && !hit.has(tileKey(tx, ty))) out.add(tileKey(tx, ty))
    }
  }
}

function ringsBounds(rings: Ring[]): Bbox {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const r of rings) {
    for (let i = 0; i < r.length; i += 2) {
      const x = r[i] ?? 0, y = r[i + 1] ?? 0
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  return [x0, y0, x1, y1]
}

// Is the region an RD bbox rather than nl or a province name? Throws on a bbox with x1 <= x0 or y1 <= y0.
export const isBbox = (region: string): boolean => parseBbox(region) !== null

function parseBbox(region: string): Bbox | null {
  const parts = region.split(',').map(s => s.trim())
  if (parts.length !== 4 || parts.some(s => s === '' || !Number.isFinite(Number(s)))) return null
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = parts.map(Number)
  if (x1 <= x0 || y1 <= y0) throw new Error(`Region "${region}" is not an RD bbox x0,y0,x1,y1 with x0 < x1 and y0 < y1`)
  return [x0, y0, x1, y1]
}

// The tiles within `margin` metres of a tile of the set, square to square, the set included.
function grow(keys: Set<string>, margin: number): Set<string> {
  if (margin <= 0) return keys
  const reach = Math.ceil(margin / TILE)
  const out = new Set(keys)
  for (const key of keys) {
    const [tx, ty] = keyOf(key)
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dy = -reach; dy <= reach; dy++) {
        const gx = Math.max(0, Math.abs(dx) - 1) * TILE, gy = Math.max(0, Math.abs(dy) - 1) * TILE
        if (gx * gx + gy * gy < margin * margin) out.add(tileKey(tx + dx, ty + dy))
      }
    }
  }
  return out
}

// Sorted tile keys (by tx, then ty) for the region `nl`, a province name or an RD bbox,
// with the tiles within `margin` metres around them.
export function tilesFor(region: string, list: Province[], margin = 0): string[] {
  const box = parseBbox(region)
  let chosen = list
  if (!box && fold(region) !== 'nl') {
    const match = list.filter(p => fold(p.name) === fold(region))
    if (!match.length) throw new Error(`Unknown province "${region}"; known: ${list.map(p => p.name).join(', ')}`)
    chosen = match
  }
  const out = new Set<string>()
  for (const p of chosen) {
    let [x0, y0, x1, y1] = ringsBounds(p.rings)
    if (box) {
      x0 = Math.max(x0, box[0]); y0 = Math.max(y0, box[1]); x1 = Math.min(x1, box[2]); y1 = Math.min(y1, box[3])
      if (x0 >= x1 || y0 >= y1) continue
    }
    // A bbox edge on a tile border does not take in the tile beyond it.
    const last = (v: number): number => box ? Math.ceil(v / TILE) - 1 : Math.floor(v / TILE)
    tilesOfRings(p.rings, Math.floor(x0 / TILE), Math.floor(y0 / TILE), last(x1), last(y1), out)
  }
  return [...grow(out, margin)].sort(byTile)
}

// The tiles grouped into 50 x 50 km blocks, the unit of work and resume of the runner.
export function blocksOf(keys: string[]): Block[] {
  const blocks = new Map<string, Block>()
  for (const key of [...keys].sort(byTile)) {
    const [tx, ty] = keyOf(key)
    const bx = Math.floor(tx / BLOCK_TILES), by = Math.floor(ty / BLOCK_TILES)
    const id = `${bx}_${by}`
    const size = BLOCK_TILES * TILE
    const block = blocks.get(id) ?? { id, bbox: [bx * size, by * size, (bx + 1) * size, (by + 1) * size], keys: [] }
    block.keys.push(key)
    blocks.set(id, block)
  }
  return [...blocks.values()].sort((a, b) => byTile(a.id, b.id))
}

// The RD bbox of a set of tiles, for the Overpass query of a province.
export function boundsOf(keys: string[]): Bbox {
  if (!keys.length) throw new Error('boundsOf needs at least one tile')
  const xs = keys.map(k => keyOf(k)[0]), ys = keys.map(k => keyOf(k)[1])
  return [Math.min(...xs) * TILE, Math.min(...ys) * TILE, (Math.max(...xs) + 1) * TILE, (Math.max(...ys) + 1) * TILE]
}
