// @vitest-environment happy-dom
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { covers, en, mountMap, nl } from '../src/index.js'
import type { HappyMap, MapOptions, MapStart, MapStrings, Marker, TileIndex } from '../src/index.js'
import { TILE, fromRD, toRD } from '../src/geo.js'
import national from '../demo/tiles/brp2025-20261205/index.json'

// The viewer against the real national cut of the demo: tile requests under tiles/nl/ answer with its files.
// happy-dom has no canvas, so drawing goes to a context that does nothing.

const index = national as TileIndex
const bedum = { lat: 53.3009, lng: 6.6017, label: 'Bedum' }

let fetched: string[] = []
const mounted: { map: HappyMap, box: HTMLElement }[] = []

const mount = async (opts: Partial<MapOptions> = {}): Promise<{ map: HappyMap, box: HTMLElement }> => {
  const box = document.createElement('div')
  document.body.append(box)
  const map = await mountMap(box, { tiles: { url: 'tiles/nl', index }, start: bedum, markers: [], mode: 'flat', ...opts })
  mounted.push({ map, box })
  return { map, box }
}

const CUT = join(import.meta.dirname, '../demo/tiles/brp2025-20261205')
const noop = (): void => {}
const nothing = new Proxy({}, { get: (_, key) => (key === 'measureText' ? () => ({ width: 0 }) : noop) })

// For the whole file: a destroyed map still drains its tile queue, and those late requests must not reach the network.
beforeAll(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    fetched.push(String(url))
    const key = /^tiles\/nl\/(\d+_\d+\.owt)$/.exec(String(url))?.[1]
    if (!key) return new Response(null, { status: 404 })
    try { return new Response(await readFile(join(CUT, key))) } catch { return new Response(null, { status: 404 }) }
  }))
})

beforeEach(() => {
  fetched = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => (kind === '2d' ? nothing : null)) as typeof HTMLCanvasElement.prototype.getContext)
})

afterEach(() => {
  for (const { map, box } of mounted.splice(0)) { map.destroy(); box.remove() }
  vi.restoreAllMocks()
})

describe('covers', () => {
  // The index holds every 5 km tile that touches a Dutch province. The sea point lies 60 km west of Egmond aan Zee.
  it('is true wherever the index has a tile and false at sea and abroad', () => {
    const rows: [string, number, number, boolean][] = [
      ['Amsterdam', 52.3728, 4.8936, true],
      ['Leeuwarden', 53.2012, 5.7999, true],
      ['Middelburg', 51.4988, 3.6136, true],
      ['Maastricht', 50.8514, 5.6910, true],
      ['Winterswijk', 51.9725, 6.7194, true],
      ['North Sea, 60 km off Egmond aan Zee', 52.6200, 3.7400, false],
      ['Dusseldorf', 51.2277, 6.7735, false]
    ]
    expect(rows.map(([name, lat, lng]) => [name, covers(index, lat, lng)])).toEqual(rows.map(([name, , , inside]) => [name, inside]))
  })
})

describe('panning', () => {
  // The camera may roam the RD box of the cut, but that box holds much land without tiles (Belgium south of
  // Zeeland, Germany east of Groningen). Panning stops at the last tile instead of drifting into blank land.
  it('keeps the centre over a tile of the cut when the keyboard pans from Maastricht far into Belgium', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1440, 900))
    const maastricht = { lat: 50.8514, lng: 5.6910, label: 'Maastricht' }
    const { map, box } = await mount({ start: maastricht })
    const root = box.querySelector<HTMLElement>('.hm-map')
    const from = map.view()?.view()

    for (let i = 0; i < 80; i++) root?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true }))

    const to = map.view()?.view()
    expect(to?.x).toBeLessThan(from?.x ?? 0)
    const [lat, lng] = fromRD(to?.x ?? 0, to?.y ?? 0)
    expect(covers(index, lat, lng)).toBe(true)
  })
})

describe('credit', () => {
  // The licences ask for OpenStreetMap contributors and OpenMapTiles; the year follows the parcels of the cut,
  // so a newer cut changes the line without an edit to the module.
  it('names the BRP year of the index with RVO, PDOK, OpenStreetMap contributors and OpenMapTiles', async () => {
    const rows: [string, Partial<MapStrings> | undefined, string][] = [
      ['English default', undefined, 'Map: © OpenStreetMap contributors, OpenMapTiles. Parcels 2031: RVO, PDOK.'],
      ['nl preset', nl, 'Kaart: © OpenStreetMap contributors, OpenMapTiles. Percelen 2031: RVO, PDOK.']
    ]
    const seen: [string, string | null | undefined][] = []
    for (const [name, strings] of rows) {
      const { box } = await mount({ tiles: { url: 'tiles/nl', index: { ...index, year: 2031 } }, strings })
      seen.push([name, box.querySelector('.hm-credit')?.textContent])
    }
    expect(seen).toEqual(rows.map(([name, , text]) => [name, text]))
  })
})

describe('strings', () => {
  // A new language starts as a copy of en.json: a key or placeholder lost in a copy would show up as an empty or broken text.
  it('gives every language the keys and placeholders of English', () => {
    const shape = (strings: MapStrings): [string, string[]][] => Object.entries(strings).map(([key, text]) => [key, text.match(/\{\w+\}/g) ?? []])
    expect(shape(nl)).toEqual(shape(en))
  })

  it('names a marker with its badge, without one, and with a key the page overrides', async () => {
    const markers = [
      { id: 'a', lat: 53.31, lng: 6.61, name: 'Example garden', kind: 'self-harvest', badge: '8 min' },
      { id: 'b', lat: 53.29, lng: 6.59, name: 'Example orchard', kind: 'orchard' }
    ]
    const rows: [string, Partial<MapStrings> | undefined, string[]][] = [
      ['English default', undefined, ['Example garden, 8 min', 'Example orchard']],
      ['nl with a page override', { ...nl, marker: '{name}, {badge} fietsen' }, ['Example garden, 8 min fietsen', 'Example orchard']]
    ]
    const seen: [string, (string | null)[]][] = []
    for (const [name, strings] of rows) {
      const { box } = await mount({ markers, strings })
      seen.push([name, [...box.querySelectorAll('.hm-marker')].map((m) => m.getAttribute('aria-label'))])
    }
    expect(seen).toEqual(rows.map(([name, , labels]) => [name, labels]))
  })
})

describe('tiles', () => {
  // Zandvoort lies on the coast: a wide view reaches over North Sea tiles the cut does not have, which must never be asked for.
  it('asks the configured url only for tiles the index has', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1440, 900))
    await mount({ start: { lat: 52.3713, lng: 4.5331, label: 'Zandvoort' } })

    expect(fetched.length).toBeGreaterThan(0)
    const outside = fetched.filter((url) => {
      const m = /^tiles\/nl\/(\d+)_(\d+)\.owt$/.exec(url)
      if (!m) return true
      const [lat, lng] = fromRD((+m[1] + .5) * TILE, (+m[2] + .5) * TILE)
      return !covers(index, lat, lng)
    })
    expect(outside).toEqual([])
  })
})

describe('start label', () => {
  // The start shows its place name, else the visitor cannot tell where the search started, but never at the cost of the label
  // of a marker that must be seen (in the phone strip: the nearest), which is the way to that farm. happy-dom lays nothing out,
  // so the map gets the size of a phone (the strip is 190 px high, the open map 824) and the controls and credit take no room.
  it('shows the place name where there is room, without taking the label of the nearest marker', async () => {
    const leeuwarden = { lat: 53.2012, lng: 5.7999, label: 'Leeuwarden' }
    const middelburg = { lat: 51.4988, lng: 3.6136, label: 'Middelburg' }
    // a marker east and north of the start, in km
    const at = (start: MapStart, east: number, north: number, highlight = false): Marker => ({
      id: `${east},${north}`, name: 'Example garden', kind: 'self-harvest', badge: `${Math.round(Math.hypot(east, north) * 4)} min`,
      rank: Math.hypot(east, north), highlight, lat: start.lat + north / 110.6, lng: start.lng + east / 110.6 / Math.cos(start.lat * Math.PI / 180)
    })
    const rows: [string, MapStart, Marker[], number, boolean, string, string[]][] = [
      ['strip, nearest marker 150 m away: the start takes a spot and the marker moves', leeuwarden, [at(leeuwarden, 0.13, 0.11)], 190, true, 'name', ['label']],
      ['strip, no spot for both: the nearest marker keeps its label, the start only its pin', middelburg, [at(middelburg, 1.1, 0.9), at(middelburg, 2.6, -1.8, true)], 190, true, 'pin', ['label', 'label']],
      ['open map, the start 11 px from the edge: the name stands beside the pin', leeuwarden, [at(leeuwarden, 2.6, -1.8)], 824, false, 'name', ['label']]
    ]
    let height = 0
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.closest('.hm-ui, .hm-credit') ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, 0, 358, height)
    })
    const seen: [string, string, string[]][] = []
    for (const [name, start, markers, h, compact] of rows) {
      height = h
      const { box } = await mount({ start, markers, compact, maxRank: 30 })
      const startLabel = box.querySelector<HTMLElement>('.hm-start')
      await vi.waitFor(() => expect(startLabel?.style.transform).toMatch(/^translate/))
      const kinds = [...box.querySelectorAll<HTMLElement>('.hm-marker')].map((m) => (m.hidden ? 'hidden' : m.classList.contains('is-label') ? 'label' : 'dot'))
      seen.push([name, startLabel?.classList.contains('is-pin') ? 'pin' : 'name', kinds])
    }
    expect(seen).toEqual(rows.map(([name, , , , , label, kinds]) => [name, label, kinds]))
  })
})

describe('first view', () => {
  // With its five nearest markers 7 km out the first wide view is zoomed far out. It must stay centred on the
  // start, also near the edge of the cut. happy-dom lays nothing out, so the box gets the size of a wide screen.
  it('centres the first wide view on the start in Bedum, near the north edge of the cut', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1440, 900))
    const markers = [0, 1, 2, 3, 4].map(i => ({
      id: `m${i}`, name: `Voorbeeldtuin ${i}`, kind: 'self-harvest',
      lat: bedum.lat + 0.063 * Math.cos(i * 1.2566), lng: bedum.lng + 0.105 * Math.sin(i * 1.2566)
    }))

    const { map } = await mount({ markers })

    const [x, y] = toRD(bedum.lat, bedum.lng)
    const view = map.view()?.view()
    expect(view?.mpp).toBeGreaterThan(15)
    expect(Math.abs((view?.x ?? 0) - x)).toBeLessThan(1)
    expect(Math.abs((view?.y ?? 0) - y)).toBeLessThan(1)
  })
})
