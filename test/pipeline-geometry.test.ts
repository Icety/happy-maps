import { describe, expect, it } from 'vitest'
import { decodeTile, encodeTile } from '../src/geo.js'
import { cutTiles } from '../pipeline/cut'
import { clipLine, clipRing, quant } from '../pipeline/geometry'
import type { CutInput, Field, Ring, Tile } from '../pipeline/types'

// The pure core of the whole-country cutter.
// A wrong clip here silently ruins every tile, so each rule gets a hand-computed case.
// Tiles 29_90 and 30_90 meet at x = 150000 (RD metres); both start at y = 450000.

const rect = (x0: number, y0: number, x1: number, y1: number): Ring => [x0, y0, x1, y0, x1, y1, x0, y1]

const vertices = (r: ArrayLike<number>): string[] => {
  const out: string[] = []
  for (let i = 0; i < r.length; i += 2) out.push(`${r[i]},${r[i + 1]}`)
  return out.sort()
}

const EMPTY: CutInput = { fields: [], polys: [], lines: [], places: [], hubs: [], marks: [] }

const plain = (v: unknown): unknown => {
  if (ArrayBuffer.isView(v)) return Array.from(v as Int16Array)
  if (Array.isArray(v)) return v.map(plain)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]))
  return v
}

describe('clipRing', () => {
  it('keeps only the part of a ring inside the tile, and nothing of a ring wholly outside', () => {
    const half = clipRing(rect(0, 0, 10, 10), 5, -100, 100, 100)
    expect(vertices(half)).toEqual(['10,0', '10,10', '5,0', '5,10'])
    expect(clipRing(rect(20, 20, 30, 30), 0, 0, 10, 10)).toEqual([])
  })
})

describe('clipLine', () => {
  it('splits a line that leaves the tile and comes back into two parts cut at the edge', () => {
    const parts = clipLine([2, 2, 8, 2, 8, 12, 2, 12, 2, 8], 0, 0, 10, 10)
    expect(parts).toEqual([[2, 2, 8, 2, 8, 10], [2, 10, 2, 8]])
  })
})

describe('quant', () => {
  it('rounds to whole 4 m steps from the south-west corner, drops repeats and the closing point of a ring', () => {
    const r = [1000, 2001.9, 1002.1, 2000, 1004, 2004, 1005.9, 2004.1, 1001, 2001]
    expect(quant(r, 1000, 2000, true)).toEqual([0, 0, 1, 0, 1, 1])
    expect(quant(r, 1000, 2000, false)).toEqual([0, 0, 1, 0, 1, 1, 0, 0])
  })
})

describe('cutTiles', () => {
  it('puts the clipped part of a border field in both tiles, and every tile decodes to what it was built from', () => {
    const input: CutInput = {
      fields: [
        { id: 'f1', c: 0, r: rect(149800, 450000, 150200, 450100) },
        { id: 'far', c: 0, r: rect(200100, 450100, 200300, 450300) }
      ],
      polys: [{ layer: 'water', c: 0, r: [rect(149500, 453000, 150500, 453500)] }],
      lines: [{ layer: 'roads', c: 1, p: [149000, 452000, 151000, 452000] }],
      places: [{ c: 2, x: 150500, y: 451000, n: 'Village' }],
      hubs: [{ c: 2, x: 150500, y: 451000 }],
      marks: [{ c: 1, x: 147000, y: 454000 }]
    }
    const tiles = cutTiles(input, ['29_90', '30_90'])
    expect([...tiles.keys()].sort()).toEqual(['29_90', '30_90'])

    const west = tiles.get('29_90') as Tile, east = tiles.get('30_90') as Tile
    expect(west.fields).toHaveLength(1)
    expect(east.fields).toHaveLength(1)
    expect(vertices(west.fields[0]?.r[0] ?? [])).toEqual(['1200,0', '1200,25', '1250,0', '1250,25'])
    expect(vertices(east.fields[0]?.r[0] ?? [])).toEqual(['0,0', '0,25', '50,0', '50,25'])
    expect(west.fields[0]?.c).toBe(east.fields[0]?.c)
    expect((east.fields[0]?.c ?? -1) & 15).toBe(0)
    expect(west.water).toHaveLength(1)
    expect(east.water).toHaveLength(1)
    expect(west.roads.map(l => l.p)).toEqual([[1000, 500, 1250, 500]])
    expect(east.roads.map(l => l.p)).toEqual([[0, 500, 250, 500]])
    expect(east.places).toEqual([{ c: 2, x: 125, y: 250, n: 'Village' }])
    expect(west.places).toEqual([])
    expect(west.hubs).toEqual([{ c: 2, x: 1375, y: 250 }])
    expect(east.hubs).toEqual([{ c: 2, x: 125, y: 250 }])
    expect(west.marks).toEqual([{ c: 1, x: 500, y: 1000 }])

    for (const tile of tiles.values()) {
      const decoded = plain(decodeTile(encodeTile(tile)))
      expect(decoded).toEqual(plain(tile))
    }
  })

  it('leaves out fields under 2000 m2 (1200 m2 for trees) and clipped parts under 1200 m2', () => {
    const TREES = 12
    const field = (c: number, r: Ring): Field => ({ id: 'f', c, r })
    const cases: { name: string, field: Field, west: number, east: number }[] = [
      { name: 'grass of 1900 m2', field: field(0, rect(151000, 451000, 151050, 451038)), west: 0, east: 0 },
      { name: 'grass of 2100 m2', field: field(0, rect(151000, 451000, 151050, 451042)), west: 0, east: 1 },
      { name: 'trees of 1100 m2', field: field(TREES, rect(151000, 451000, 151050, 451022)), west: 0, east: 0 },
      { name: 'trees of 1300 m2', field: field(TREES, rect(151000, 451000, 151050, 451026)), west: 0, east: 1 },
      { name: 'arable of 3000 m2 with 640 m2 over the border', field: field(10, rect(149980, 451000, 150080, 451030)), west: 0, east: 1 }
    ]
    for (const c of cases) {
      const tiles = cutTiles({ ...EMPTY, fields: [c.field] }, ['29_90', '30_90'])
      expect({ name: c.name, west: tiles.get('29_90')?.fields.length, east: tiles.get('30_90')?.fields.length })
        .toEqual({ name: c.name, west: c.west, east: c.east })
    }
  })
})
