import { Q } from '../src/geo.js'
import type { Ring } from './types'

// The geometry helpers of the tile cutter.
// Rings are flat [x, y, ...] lists; index reads stay inside the list, hence the `!`.

// Signed area (shoelace); positive for a counter-clockwise ring.
export const area = (r: Ring): number => {
  let a = 0
  for (let i = 0, n = r.length; i < n; i += 2) {
    const j = (i + 2) % n
    a += r[i]! * r[j + 1]! - r[j]! * r[i + 1]!
  }
  return a / 2
}

// [minX, minY, maxX, maxY]
export const bbox = (r: Ring): [number, number, number, number] => {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity
  for (let i = 0; i < r.length; i += 2) {
    const x = r[i]!, y = r[i + 1]!
    if (x < a) a = x
    if (x > c) c = x
    if (y < b) b = y
    if (y > d) d = y
  }
  return [a, b, c, d]
}

// Douglas-Peucker on an open line.
export function dp(p: Ring, tol: number): Ring {
  const n = p.length / 2
  if (n < 3) return p.slice()
  const keep = new Uint8Array(n)
  keep[0] = keep[n - 1] = 1
  const stack: [number, number][] = [[0, n - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    const ax = p[a * 2]!, ay = p[a * 2 + 1]!, dx = p[b * 2]! - ax, dy = p[b * 2 + 1]! - ay, L = Math.hypot(dx, dy)
    let m = 0, k = -1
    for (let i = a + 1; i < b; i++) {
      const px = p[i * 2]! - ax, py = p[i * 2 + 1]! - ay
      const d = L ? Math.abs(dy * px - dx * py) / L : Math.hypot(px, py)
      if (d > m) {
        m = d
        k = i
      }
    }
    if (m > tol && k > 0) {
      keep[k] = 1
      stack.push([a, k], [k, b])
    }
  }
  const o: Ring = []
  for (let i = 0; i < n; i++) if (keep[i]) o.push(p[i * 2]!, p[i * 2 + 1]!)
  return o
}

// A closed ring without the repeated last point, simplified as two open halves.
export function simplifyRing(r: Ring, tol: number): Ring {
  const n = r.length / 2
  if (n < 5) return r
  const m = Math.floor(n / 2) * 2
  const a = dp(r.slice(0, m + 2), tol), b = dp([...r.slice(m), r[0]!, r[1]!], tol)
  return [...a.slice(0, -2), ...b.slice(0, -2)]
}

// Sutherland-Hodgman against the box x0..x1, y0..y1; an empty ring when nothing is inside.
export function clipRing(r: Ring, x0: number, y0: number, x1: number, y1: number): Ring {
  let p = r
  for (let e = 0; e < 4 && p.length; e++) {
    const o: Ring = [], n = p.length
    const inside = (x: number, y: number): boolean => e === 0 ? x >= x0 : e === 1 ? x <= x1 : e === 2 ? y >= y0 : y <= y1
    for (let i = 0; i < n; i += 2) {
      const ax = p[i]!, ay = p[i + 1]!, bx = p[(i + 2) % n]!, by = p[(i + 3) % n]!
      const ia = inside(ax, ay), ib = inside(bx, by)
      if (ia !== ib) {
        if (e < 2) {
          const x = e === 0 ? x0 : x1
          o.push(x, ay + (by - ay) * (x - ax) / (bx - ax))
        } else {
          const y = e === 2 ? y0 : y1
          o.push(ax + (bx - ax) * (y - ay) / (by - ay), y)
        }
      }
      if (ib) o.push(bx, by)
    }
    p = o
  }
  return p
}

// Liang-Barsky per segment; a line that leaves the box and comes back gives two parts.
export function clipLine(p: Ring, x0: number, y0: number, x1: number, y1: number): Ring[] {
  const out: Ring[] = []
  let cur: Ring | null = null
  for (let i = 0; i + 3 < p.length; i += 2) {
    const ax = p[i]!, ay = p[i + 1]!, dx = p[i + 2]! - ax, dy = p[i + 3]! - ay
    let t0 = 0, t1 = 1, ok = true
    for (const [pp, q] of [[-dx, ax - x0], [dx, x1 - ax], [-dy, ay - y0], [dy, y1 - ay]] as const) {
      if (pp === 0) {
        if (q < 0) {
          ok = false
          break
        }
        continue
      }
      const t = q / pp
      if (pp < 0) {
        if (t > t1) {
          ok = false
          break
        }
        if (t > t0) t0 = t
      } else {
        if (t < t0) {
          ok = false
          break
        }
        if (t < t1) t1 = t
      }
    }
    if (!ok) {
      cur = null
      continue
    }
    const sx = ax + dx * t0, sy = ay + dy * t0, ex = ax + dx * t1, ey = ay + dy * t1
    if (!cur || t0 > 0) {
      cur = [sx, sy]
      out.push(cur)
    }
    cur.push(ex, ey)
    if (t1 < 1) cur = null
  }
  return out
}

// To whole Q-metre steps from (ox, oy), without repeated points; a closed ring also
// loses a last point equal to its first.
export const quant = (r: Ring, ox: number, oy: number, closed: boolean): Ring => {
  const o: Ring = []
  for (let i = 0; i < r.length; i += 2) {
    const x = Math.round((r[i]! - ox) / Q), y = Math.round((r[i + 1]! - oy) / Q)
    if (!o.length || x !== o[o.length - 2] || y !== o[o.length - 1]) o.push(x, y)
  }
  if (closed && o.length > 2 && o[0] === o[o.length - 2] && o[1] === o[o.length - 1]) o.length -= 2
  return o
}

// FNV-1a, 32 bit: the field colour jitter comes from the parcel id.
export const hash = (s: string): number => {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}
