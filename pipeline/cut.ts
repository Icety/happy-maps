import { CROPS, Q, REACH, TILE, tileKey } from '../src/geo.js'
import { area, bbox, clipLine, clipRing, dp, hash, quant, simplifyRing } from './geometry'
import type { CutInput, Ring, Tile } from './types'

// The cut loop without downloading, thinning or writing:
// features in RD metres in, OW2 tile objects for the requested keys out. Features may
// reach outside the requested keys; those parts are dropped.

const TREES = CROPS.indexOf('trees')
const DITCH = CROPS.indexOf('ditch')
const MIN_PART = 1200 // m2: the least of a field that is drawn in one tile

const emptyTile = (): Tile => ({ cover: [], built: [], fields: [], water: [], ways: [], roads: [], places: [], hubs: [], marks: [] })

const tileAt = (tiles: Map<string, Tile>, x: number, y: number): Tile | undefined =>
  tiles.get(tileKey(Math.floor(x / TILE), Math.floor(y / TILE)))

export function cutTiles(input: CutInput, keys: string[]): Map<string, Tile> {
  const tiles = new Map<string, Tile>(keys.map(k => [k, emptyTile()]))
  const over = (b: readonly number[], fn: (t: Tile, ox: number, oy: number) => void): void => {
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = b
    for (let tx = Math.floor(x0 / TILE); tx <= Math.floor(x1 / TILE); tx++) {
      for (let ty = Math.floor(y0 / TILE); ty <= Math.floor(y1 / TILE); ty++) {
        const t = tiles.get(tileKey(tx, ty))
        if (t) fn(t, tx * TILE, ty * TILE)
      }
    }
  }

  for (const f of input.fields) {
    const thin = f.c === DITCH || f.c === TREES
    if (Math.abs(area(f.r)) < (thin ? 1200 : 2000)) continue
    const r = simplifyRing(f.r, thin ? 6 : 10), jit = hash(f.id) % 16
    over(bbox(r), (t, ox, oy) => {
      const q = quant(clipRing(r, ox, oy, ox + TILE, oy + TILE), ox, oy, true)
      if (q.length >= 6 && Math.abs(area(q)) * Q * Q >= MIN_PART) t.fields.push({ c: f.c | jit << 4, r: [q] })
    })
  }

  for (const p of input.polys) {
    const min = p.layer === 'water' ? 2500 : 4000
    const rings = p.r.map((r, i) => Math.abs(area(r)) < (i ? min * 2 : min) ? [] : simplifyRing(r, 6))
    const outer = rings[0] ?? []
    if (outer.length < 6) continue
    over(bbox(outer), (t, ox, oy) => {
      const clip = (r: Ring): Ring => quant(clipRing(r, ox, oy, ox + TILE, oy + TILE), ox, oy, true)
      const out = rings.map(r => r.length ? clip(r) : []).filter((r, i) => r.length >= 6 && Math.abs(area(r)) * Q * Q >= (i ? min * 2 : min / 2))
      const first = clip(outer)
      // the outer ring must survive, else a hole would be drawn as land
      if (first.length >= 6 && out[0]?.length === first.length && out[0].every((v, i) => v === first[i])) t[p.layer].push({ c: p.c, r: out })
    })
  }

  for (const l of input.lines) {
    const p = dp(l.p, 5)
    over(bbox(p), (t, ox, oy) => {
      for (const part of clipLine(p, ox, oy, ox + TILE, oy + TILE)) {
        const q = quant(part, ox, oy, false)
        if (q.length >= 4) t[l.layer].push({ c: l.c, p: q })
      }
    })
  }

  for (const p of input.places) {
    if (p.c >= 3) continue // suburbs only make hubs
    tileAt(tiles, p.x, p.y)?.places.push({ c: p.c, x: Math.round((p.x % TILE) / Q), y: Math.round((p.y % TILE) / Q), n: p.n })
  }

  for (const h of input.hubs) {
    const R = (REACH[h.c] ?? 0) * 1.5
    over([h.x - R, h.y - R, h.x + R, h.y + R], (t, ox, oy) => t.hubs.push({ c: h.c, x: Math.round((h.x - ox) / Q), y: Math.round((h.y - oy) / Q) }))
  }

  for (const m of input.marks) {
    tileAt(tiles, m.x, m.y)?.marks.push({ c: m.c, x: Math.round((m.x % TILE) / Q), y: Math.round((m.y % TILE) / Q) })
  }

  return tiles
}
