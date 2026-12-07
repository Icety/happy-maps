// Shared by the build script and the page: Dutch grid (RD) maths, the tile grid and the tile format.
export const TILE = 5000 // metres, one tile is 5 x 5 km on the RD grid
export const Q = 4 // tile coordinates are whole steps of 4 metres

const X0 = 155000, Y0 = 463000, F0 = 52.1551744, L0 = 5.38720621
const R = [[0, 1, 190094.945], [1, 1, -11832.228], [2, 1, -114.221], [0, 3, -32.391], [1, 0, -.705], [3, 1, -2.34], [1, 3, -.608], [0, 2, -.008], [2, 3, .148]]
const S = [[1, 0, 309056.544], [0, 2, 3638.893], [2, 0, 73.077], [1, 2, -157.984], [3, 0, 59.788], [0, 1, .433], [2, 2, -6.439], [1, 1, -.032], [0, 4, .092], [1, 4, -.054]]
const KP = [[0, 1, 3235.65389], [2, 0, -32.58297], [0, 2, -.2475], [2, 1, -.84978], [0, 3, -.0655], [2, 2, -.01709], [1, 0, -.00738], [4, 0, .0053], [2, 3, -.00039], [4, 1, .00033], [1, 1, -.00012]]
const LP = [[1, 0, 5260.52916], [1, 1, 105.94684], [1, 2, 2.45656], [3, 0, -.81885], [1, 3, .05594], [3, 1, -.05607], [0, 1, .01199], [3, 2, -.00256], [1, 4, .00128], [0, 2, .00022], [2, 0, -.00022], [5, 0, .00026]]
const sum = (t, a, b) => { let v = 0; for (const [p, q, k] of t) v += k * a ** p * b ** q; return v }
// WGS84 to RD and back (Schreutelkamp and Strang van Hees, good to about a metre inside the Netherlands)
export const toRD = (lat, lng) => { const a = .36 * (lat - F0), b = .36 * (lng - L0); return [X0 + sum(R, a, b), Y0 + sum(S, a, b)] }
export const fromRD = (x, y) => { const a = (x - X0) * 1e-5, b = (y - Y0) * 1e-5; return [F0 + sum(KP, a, b) / 3600, L0 + sum(LP, a, b) / 3600] }

export const tileKey = (tx, ty) => `${tx}_${ty}`
export const tileOf = (x, y) => [Math.floor(x / TILE), Math.floor(y / TILE)]

// crop groups of the fields (BRP 2025) and the classes of the other layers
export const CROPS = ['grass', 'maize', 'potato', 'grain', 'beet', 'vegetable', 'flower', 'fruit', 'nature', 'fallow', 'arable', 'ditch', 'trees']
export const COVER = ['wood', 'sand', 'heath', 'wetland', 'park']
export const BUILT = ['residential', 'industrial']
export const WAYS = ['river', 'canal']
export const ROADS = ['motorway', 'primary', 'secondary', 'tertiary', 'rail']
export const PLACES = ['city', 'town', 'village', 'suburb']
export const REACH = [3800, 1500, 650, 900] // metres: how far a place makes its surroundings a town
export const MARKS = ['church', 'mill']
export const LAYERS = ['cover', 'built', 'fields', 'water', 'ways', 'roads']
const LINES = { ways: 1, roads: 1 }

// ---- tile format: 'OW2', then per layer a count and features (class byte, rings or one line, zigzag varint deltas),
// then places (with name), hubs (place centres that reach into this tile, for the density of towns) and marks (churches, mills)
export function encodeTile(t) {
  const o = [79, 87, 50]
  const vi = (n) => { n = n < 0 ? -n * 2 - 1 : n * 2; while (n > 127) { o.push(n & 127 | 128); n = Math.floor(n / 128) } o.push(n) }
  const uv = (n) => { while (n > 127) { o.push(n & 127 | 128); n = Math.floor(n / 128) } o.push(n) }
  for (const name of LAYERS) {
    const list = t[name] || []; uv(list.length)
    for (const f of list) {
      o.push(f.c); let px = 0, py = 0
      const rings = LINES[name] ? [f.p] : f.r
      if (!LINES[name]) uv(rings.length)
      for (const r of rings) { uv(r.length / 2); for (let i = 0; i < r.length; i += 2) { vi(r[i] - px); vi(r[i + 1] - py); px = r[i]; py = r[i + 1] } }
    }
  }
  const places = t.places || [], enc = new TextEncoder(); uv(places.length)
  for (const p of places) { o.push(p.c); vi(p.x); vi(p.y); const b = enc.encode(p.n); uv(b.length); for (const v of b) o.push(v) }
  for (const name of ['hubs', 'marks']) { const list = t[name] || []; uv(list.length); for (const p of list) { o.push(p.c); vi(p.x); vi(p.y) } }
  return new Uint8Array(o)
}

export function decodeTile(buf) {
  const b = new Uint8Array(buf); let i = 3
  if (b[0] !== 79 || b[1] !== 87 || b[2] !== 50) throw new Error('not an OW2 tile')
  const uv = () => { let n = 0, m = 1, v; do { v = b[i++]; n += (v & 127) * m; m *= 128 } while (v > 127); return n }
  const vi = () => { const n = uv(); return n % 2 ? -(n + 1) / 2 : n / 2 }
  const t = {}
  for (const name of LAYERS) {
    const n = uv(), list = t[name] = new Array(n)
    for (let k = 0; k < n; k++) {
      const c = b[i++], nr = LINES[name] ? 1 : uv(), rings = []; let px = 0, py = 0
      for (let r = 0; r < nr; r++) { const m = uv(), a = new Int16Array(m * 2); for (let j = 0; j < m * 2; j += 2) { px += vi(); py += vi(); a[j] = px; a[j + 1] = py } rings.push(a) }
      list[k] = LINES[name] ? { c, p: rings[0] } : { c, r: rings }
    }
  }
  const n = uv(), dec = new TextDecoder(); t.places = []
  for (let k = 0; k < n; k++) { const c = b[i++], x = vi(), y = vi(), l = uv(); t.places.push({ c, x, y, n: dec.decode(b.subarray(i, i + l)) }); i += l }
  for (const name of ['hubs', 'marks']) { const m = uv(), list = t[name] = []; for (let k = 0; k < m; k++) { const c = b[i++]; list.push({ c, x: vi(), y: vi() }) } }
  return t
}
