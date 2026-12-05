// Where the houses and trees stand. Both maps use this, so the flat map and the 3D land show the same town.
// Nothing here is a real building: houses fill the built-up land of the map, trees fill the woods.
// Density falls from the middle of a place to its edge. Churches and mills are real and come from the tile.
import { TILE, Q, REACH } from './geo.js'

const N = 128, CELL = TILE / N
export const STEP = 205 // metres between two possible houses or trees; every other one in both directions is "big"
export const h2 = (a, b) => { let h = Math.imul(a, 374761393) + Math.imul(b, 668265263) | 0; h = Math.imul(h ^ h >>> 13, 1274126177); return (h ^ h >>> 16) >>> 0 }
const noise = (x, y, s) => { // smooth value noise, 0..1, with a lattice of s metres
  const fx = x / s, fy = y / s, ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v)
  const n = (i, j) => (h2(i, j) & 1023) / 1023
  return (n(ix, iy) * (1 - a) + n(ix + 1, iy) * a) * (1 - b) + (n(ix, iy + 1) * (1 - a) + n(ix + 1, iy + 1) * a) * b
}
export const area = (r) => { let a = 0; for (let i = 0, m = r.length; i < m; i += 2) a += r[i] * r[(i + 3) % m] - r[(i + 2) % m] * r[i + 1]; return Math.abs(a) / 2 * Q * Q }
export const fieldDir = (r) => { let best = 0, a = 0; for (let i = 0, n = r.length; i < n; i += 2) { const dx = r[(i + 2) % n] - r[i], dy = r[(i + 3) % n] - r[i + 1], l = dx * dx + dy * dy; if (l > best) { best = l; a = Math.atan2(dy, dx) } } return a }

// scan lines through a set of rings: fn(xa, xb, y, row) for every filled stretch, rows on one grid for the whole country
function scan(rings, step, gy, fn, xs) {
  let lo = Infinity, hi = -Infinity
  for (const r of rings) for (let i = 1; i < r.length; i += 2) { if (r[i] < lo) lo = r[i]; if (r[i] > hi) hi = r[i] }
  for (let row = Math.ceil((gy + lo * Q) / step); row * step - gy <= hi * Q; row++) {
    const y = row * step - gy, yq = y / Q + .013; xs.length = 0
    for (const r of rings) for (let i = 0, m = r.length; i < m; i += 2) { const ay = r[i + 1], by = r[(i + 3) % m]; if ((ay <= yq) !== (by <= yq)) xs.push((r[i] + (yq - ay) / (by - ay) * (r[(i + 2) % m] - r[i])) * Q) }
    xs.sort((a, b) => a - b)
    for (let k = 0; k + 1 < xs.length; k += 2) fn(xs[k], xs[k + 1], y, row)
  }
}

// returns { houses, trees, sheds }: flat arrays of [x, y, size, turn, kind, big] in metres from the tile's south-west corner
export function scatter(data, tx, ty, avoid = []) {
  const gx = tx * TILE, gy = ty * TILE, xs = []
  const mask = new Uint8Array(N * N) // 1 = water or road, 2 = field
  const mark = (bit) => (xa, xb, y) => { const r = Math.floor(y / CELL); if (r < 0 || r >= N) return; for (let c = Math.max(0, Math.floor(xa / CELL)); c <= Math.min(N - 1, Math.floor(xb / CELL)); c++) mask[r * N + c] |= bit }
  for (const f of data.water) scan(f.r, CELL, gy, mark(1), xs)
  for (const f of data.fields) if ((f.c & 15) !== 12) scan(f.r, CELL, gy, mark(2), xs)
  for (const f of data.built) scan(f.r, CELL, gy, mark(4), xs)
  for (const f of data.cover) if (f.c === 0) scan(f.r, CELL, gy, mark(4), xs)
  for (const list of [data.ways, data.roads]) for (const l of list) for (let i = 0; i + 3 < l.p.length; i += 2) {
    const ax = l.p[i] * Q, ay = l.p[i + 1] * Q, dx = l.p[i + 2] * Q - ax, dy = l.p[i + 3] * Q - ay, m = Math.ceil(Math.hypot(dx, dy) / 25)
    for (let k = 0; k <= m; k++) { const c = Math.floor((ax + dx * k / m) / CELL), r = Math.floor((ay + dy * k / m) / CELL); if (c >= 0 && r >= 0 && c < N && r < N) mask[r * N + c] |= 1 }
  }
  // a house or tree is wider than one cell: look at the cells around it too
  const blocked = (x, y, bits, pad) => { for (let dy = -pad; dy <= pad; dy += pad || 1) for (let dx = -pad; dx <= pad; dx += pad || 1) { const c = Math.floor((x + dx) / CELL), r = Math.floor((y + dy) / CELL); if (c >= 0 && r >= 0 && c < N && r < N && (mask[r * N + c] & bits)) return true } return false }
  // around a farm nothing stands, and further out on its south side: that is in front of it on the screen
  const near = (x, y) => avoid.some((a) => Math.hypot(a[0] - x, a[1] > y ? (a[1] - y) / 2 : a[1] - y) < a[2]) || data.marks.some((m) => Math.hypot(m.x * Q - x, m.y * Q - y) < 170)
  const town = (x, y) => { let t = 9; for (const h of data.hubs) { const d = Math.hypot(h.x * Q - x, h.y * Q - y) / REACH[h.c]; if (d < t) t = d } return t }
  const houses = [], trees = [], sheds = []
  const grid = (rings, step, fn) => scan(rings, step, gy, (xa, xb, y, row) => {
    for (let c = Math.ceil((gx + xa) / step); c * step - gx <= xb; c++) {
      const hh = h2(c, row), x = c * step - gx + ((hh & 255) / 255 - .5) * step * .7, yy = y + ((hh >>> 8 & 255) / 255 - .5) * step * .7
      if (x < 0 || yy < 0 || x >= TILE || yy >= TILE) continue
      fn(x, yy, hh, (c & 1) === 0 && (row & 1) === 0 ? 1 : 0, (hh >>> 16 & 1023) / 1023, (c + row) & 1)
    }
  }, xs)
  for (const f of data.built) {
    if (f.c === 1) { grid(f.r, STEP * 1.6, (x, y, hh, big, rnd) => { if (rnd < .7 && !blocked(x, y, 3, 40) && !near(x, y)) sheds.push(x, y, .9 + (hh >>> 26) / 63 * .5, (hh >>> 4 & 3) * 1.5708, 0, big) }); continue }
    grid(f.r, STEP, (x, y, hh, big, rnd, odd) => {
      if (blocked(x, y, 3, 45) || near(x, y)) return
      const t = town(x, y), dense = 1 - Math.min(1, Math.max(0, (t - .15) / .95)) // 1 in the middle of a place, 0 at and past its edge
      if (dense > .72 || dense > .4 && !odd) big = 1 // the heart of a place stands closer together, so it reads as a town from far
      if (rnd < .26 + dense * .7) houses.push(x, y, (1 - dense * .24) * (.9 + (hh >>> 26) / 63 * .22), (hh >>> 4 & 3) * 1.5708 + ((hh >>> 6 & 7) - 3.5) * .06, hh >>> 9 & 7, big)
      else if (rnd > .62 && !blocked(x, y, 1, 30)) trees.push(x, y, .7 + (hh >>> 26) / 63 * .3, 0, (hh >>> 9 & 1) * 2, big) // green between the houses, more of it towards the edge
    })
  }
  for (const f of data.cover) {
    if (f.c !== 0 && f.c !== 4) continue
    let n = 0
    grid(f.r, STEP, (x, y, hh, big, rnd) => {
      if (blocked(x, y, 3, 0) || near(x, y)) return
      // woods are masses of touching crowns with open ground between them, not a grid of single trees
      if (f.c === 4 ? rnd > .45 : noise(gx + x, gy + y, 640) < .45) return
      n++; trees.push(x, y, f.c === 4 ? .85 : [1.45, 1.75, 2.05][hh >>> 26 & 3] || 1.75, 0, noise(gx + x + 9000, gy + y, 1600) > .56 ? 1 : (hh >>> 9 & 1) * 2, big)
    })
    if (!n && f.c === 0) clump(f.r)
  }
  // small woods and the tree rows of the fields are too small for the grid: they get one tree, so the land keeps its clumps
  function clump(rings) {
    const r = rings[0]; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, a = 0
    for (let i = 0, m = r.length; i < m; i += 2) { x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]); y0 = Math.min(y0, r[i + 1]); y1 = Math.max(y1, r[i + 1]); a += r[i] * r[(i + 3) % m] - r[(i + 2) % m] * r[i + 1] }
    a = Math.abs(a) / 2 * Q * Q
    if (a < 5000) return
    const x = (x0 + x1) / 2 * Q, y = (y0 + y1) / 2 * Q, hh = h2(Math.round(gx + x), Math.round(gy + y))
    if (x < 0 || y < 0 || x >= TILE || y >= TILE || blocked(x, y, 1, 0) || near(x, y)) return
    trees.push(x, y, .75 + Math.min(.45, a / 60000), 0, (hh & 1) * 2, a > 14000 ? 1 : 0)
  }
  for (const f of data.fields) if ((f.c & 15) === 12) clump(f.r)
  // rows of trees along one in five of the local roads and streams, outside towns and woods
  for (const [list, cls, side] of [[data.roads, 3, 48], [data.ways, 1, 44]]) for (const l of list) {
    if (l.c !== cls || h2(l.p[0] + gx / Q, l.p[1] + gy / Q) % 5) continue
    let left = 150, k = 0
    for (let i = 0; i + 3 < l.p.length; i += 2) {
      const ax = l.p[i] * Q, ay = l.p[i + 1] * Q, dx = l.p[i + 2] * Q - ax, dy = l.p[i + 3] * Q - ay, L = Math.hypot(dx, dy) || 1
      for (; left < L; left += 235, k++) { const x = ax + dx * left / L - dy / L * side, y = ay + dy * left / L + dx / L * side; if (x > 0 && y > 0 && x < TILE && y < TILE && !blocked(x, y, 4, 0) && !near(x, y)) trees.push(x, y, .5, 0, 0, 1) }
      left -= L
    }
  }
  return { houses, trees, sheds }
}
