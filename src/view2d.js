// The flat map. Same tiles, same colours, same houses and trees as the 3D land, seen straight from above.
// Plain canvas, no three.js. Every tile is painted once into two bitmaps (land, and what stands on it); dragging moves bitmaps.
import { TILE, Q } from './geo.js'
import { LOOK, jitter, clamp, ease, sizes, HOUSE, TREE, ROWMIN } from './look.js'
import { scatter, fieldDir, area } from './scatter.js'

const MIN = 3.5, MAX = 26 // metres per CSS pixel
const PAD = 320 // metres around a tile where its houses and trees may stick out
const shade = (hex, k) => { const n = parseInt(hex.slice(1), 16); return `rgb(${Math.min(255, (n >> 16) * k) | 0},${Math.min(255, (n >> 8 & 255) * k) | 0},${Math.min(255, (n & 255) * k) | 0})` }

export function create2d(el, ctx) {
  const canvas = document.createElement('canvas'); canvas.className = 'hm-canvas'; el.prepend(canvas)
  const g = canvas.getContext('2d', { alpha: false })
  const dpr = Math.min(devicePixelRatio || 1, 2)
  const v = { x: ctx.view?.x ?? ctx.start.x, y: ctx.view?.y ?? ctx.start.y, mpp: 12 }
  const bitmaps = new Map(), things = new Map(), GO = getComputedStyle(el).getPropertyValue('--hm-highlight').trim() || '#B9F27C'
  let w = 1, h = 1, raf = 0, tween = null, settle = 0, dead = false, frames = [], last = 0, painted = false, userT = 0

  function paint(key, data, mpp) {
    const [tx, ty] = key.split('_').map(Number), S = sizes(mpp)
    const px = Math.min(1200, Math.ceil(TILE / mpp * dpr)), s = px / (TILE / Q), m = px / TILE // pixels per step of 4 m, per metre
    const land = document.createElement('canvas'); land.width = land.height = px
    const x = land.getContext('2d', { alpha: false })
    x.fillStyle = LOOK.base; x.fillRect(0, 0, px, px)
    x.setTransform(s, 0, 0, -s, 0, px)
    const path = (f) => { x.beginPath(); for (const r of f.r) { x.moveTo(r[0], r[1]); for (let i = 2; i < r.length; i += 2) x.lineTo(r[i], r[i + 1]); x.closePath() } }
    for (const f of data.cover) { x.fillStyle = LOOK.cover[f.c]; path(f); x.fill('evenodd') }
    for (const f of data.built) { x.fillStyle = LOOK.built[f.c]; path(f); x.fill('evenodd') }
    for (const f of data.fields) {
      const c = f.c & 15, j = jitter(f.c)
      x.fillStyle = shade(LOOK.crop[c], j); path(f); x.fill('evenodd')
      if (!LOOK.rows[c] || S.rows / mpp < 2.6 || area(f.r[0]) < ROWMIN) continue
      // crop rows along the longest side of the field
      const r = f.r[0], a = fieldDir(r), ca = Math.cos(a), sa = Math.sin(a), d = S.rows / Q
      let lo = Infinity, hi = -Infinity, t0 = Infinity, t1 = -Infinity
      for (let i = 0; i < r.length; i += 2) { const n = -sa * r[i] + ca * r[i + 1], t = ca * r[i] + sa * r[i + 1]; lo = Math.min(lo, n); hi = Math.max(hi, n); t0 = Math.min(t0, t); t1 = Math.max(t1, t) }
      x.save(); x.clip('evenodd'); x.strokeStyle = shade(LOOK.crop[c], j * (1 - LOOK.rows[c])); x.lineWidth = d * .5; x.beginPath()
      for (let n = Math.ceil(lo / d) * d; n <= hi; n += d) { x.moveTo(ca * t0 - sa * n, sa * t0 + ca * n); x.lineTo(ca * t1 - sa * n, sa * t1 + ca * n) }
      x.stroke(); x.restore()
    }
    x.fillStyle = LOOK.water; for (const f of data.water) { path(f); x.fill('evenodd') }
    x.lineCap = x.lineJoin = 'round'
    const lines = (list, cols, widths, k) => { for (let c = widths.length - 1; c >= 0; c--) { x.strokeStyle = cols[c]; x.lineWidth = Math.max(widths[c] * k / Q, 1.1 / s); x.beginPath(); for (const l of list) if (l.c === c) { x.moveTo(l.p[0], l.p[1]); for (let i = 2; i < l.p.length; i += 2) x.lineTo(l.p[i], l.p[i + 1]) } x.stroke() } }
    lines(data.ways, LOOK.way, LOOK.wayW, 1); lines(data.roads, LOOK.road, LOOK.roadW, S.road)

    // what stands: houses, sheds, trees, churches and mills, as seen from above with a little light from the south-west
    let sc = things.get(key); if (!sc) { sc = scatter(data, tx, ty, ctx.avoid(tx, ty)); things.set(key, sc) }
    const pad = Math.ceil(PAD * m), top = document.createElement('canvas'); top.width = top.height = px + pad * 2
    const o = top.getContext('2d')
    o.setTransform(m, 0, 0, -m, pad, px + pad)
    const each = (a, fn) => { for (let i = 0; i < a.length; i += 6) { const k = a[i + 5] ? S.big : S.small; if (k > .04) fn(a[i], a[i + 1], a[i + 2] * k, a[i + 3], a[i + 4]) } }
    const sh = 'rgba(40,70,30,.2)'
    const house = (px0, py0, wd, dp, rot, roof, wall) => {
      o.save(); o.translate(px0, py0); o.rotate(rot)
      o.fillStyle = sh; o.fillRect(-wd / 2 + wd * .14, -dp / 2 + wd * .14, wd, dp)
      if (wall) { o.fillStyle = wall; o.fillRect(-wd / 2, -dp / 2 - wd * .12, wd, dp) }
      o.fillStyle = roof; o.fillRect(-wd / 2, -dp / 2, wd / 2, dp); o.fillStyle = shade(roof, .86); o.fillRect(0, -dp / 2, wd / 2, dp)
      o.restore()
    }
    each(sc.sheds, (sx0, sy0, k, rot) => house(sx0, sy0, HOUSE * 1.5 * k, HOUSE * 1.0 * k, rot, LOOK.shedRoof))
    each(sc.houses, (sx0, sy0, k, rot, kind) => house(sx0, sy0, HOUSE * k, HOUSE * 1.12 * k, rot, LOOK.roofs[kind % LOOK.roofs.length], LOOK.wall))
    each(sc.trees, (sx0, sy0, k, rot, kind) => {
      const r = TREE * k / 2, c = kind === 1 ? LOOK.pine : [LOOK.tree[1], LOOK.tree[kind ? 2 : 0]]
      o.fillStyle = sh; o.beginPath(); o.arc(sx0 + r * .3, sy0 + r * .3, r, 0, 7); o.fill()
      o.fillStyle = c[0]; o.beginPath(); o.arc(sx0, sy0, r, 0, 7); o.fill()
      o.fillStyle = c[1]; o.beginPath(); o.arc(sx0 - r * .22, sy0 - r * .22, r * .62, 0, 7); o.fill()
    })
    const av = ctx.avoid(tx, ty)
    for (const mk of data.marks) {
      if (av.some((a) => Math.hypot(a[0] - mk.x * Q, a[1] - mk.y * Q) < a[2] * 1.3)) continue // not on a marker's plate
      const sx0 = mk.x * Q, sy0 = mk.y * Q, k = S.big * 1.15
      if (mk.c === 0) { house(sx0, sy0, HOUSE * .9 * k, HOUSE * 1.9 * k, 1.5708, '#8E9AA3', LOOK.wall); o.fillStyle = sh; o.fillRect(sx0 - HOUSE * 1.25 * k + 10, sy0 - HOUSE * .3 * k + 10, HOUSE * .6 * k, HOUSE * .6 * k); o.fillStyle = '#6E7C86'; o.fillRect(sx0 - HOUSE * 1.25 * k, sy0 - HOUSE * .3 * k, HOUSE * .6 * k, HOUSE * .6 * k) }
      else { const r = HOUSE * .5 * k; o.fillStyle = '#8A6A48'; o.beginPath(); o.arc(sx0, sy0, r * .34, 0, 7); o.fill(); o.strokeStyle = '#FBF6EA'; o.lineWidth = r * .2; o.beginPath(); o.moveTo(sx0 - r, sy0 - r); o.lineTo(sx0 + r, sy0 + r); o.moveTo(sx0 - r, sy0 + r); o.lineTo(sx0 + r, sy0 - r); o.stroke() }
    }
    bitmaps.set(key, { land, top, pad: pad / m, mpp })
  }

  const sx = (x) => (x - v.x) / v.mpp + w / 2, sy = (y) => h / 2 - (y - v.y) / v.mpp
  let needKey = ''
  function ask() {
    const mx = w / 2 * v.mpp + 300, my = h / 2 * v.mpp + 300, list = []
    for (let tx = Math.floor((v.x - mx) / TILE); tx <= Math.floor((v.x + mx) / TILE); tx++) for (let ty = Math.floor((v.y - my) / TILE); ty <= Math.floor((v.y + my) / TILE); ty++) list.push([tx, ty, Math.hypot((tx + .5) * TILE - v.x, (ty + .5) * TILE - v.y)])
    list.sort((a, b) => a[2] - b[2])
    const key = list.map((t) => t[0] + '_' + t[1]).join(); if (key === needKey) return
    needKey = key; ctx.store.need(api, list, 5000)
  }

  function draw() {
    raf = 0; if (dead) return
    const now = performance.now()
    if (last) { frames.push(now - last); if (frames.length > 180) frames.shift() }
    let moving = false
    if (tween) { const k = clamp((now - tween.t0) / tween.dur, 0, 1), e = ease(k); v.x = tween.a.x + (tween.b.x - tween.a.x) * e; v.y = tween.a.y + (tween.b.y - tween.a.y) * e; v.mpp = tween.a.mpp * Math.pow(tween.b.mpp / tween.a.mpp, e); if (k >= 1) tween = null; moving = true }
    ask()
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.fillStyle = LOOK.far; g.fillRect(0, 0, w, h)
    let repaint = null, fresh = 0; const vis = []
    for (const [key, t] of ctx.store.tiles) {
      if (t.state !== 'ready') continue
      const [tx, ty] = key.split('_').map(Number), x0 = sx(tx * TILE), y0 = sy((ty + 1) * TILE), size = TILE / v.mpp, pad = PAD / v.mpp
      if (x0 - pad > w || y0 - pad > h || x0 + size + pad < 0 || y0 + size + pad < 0) continue
      let b = bitmaps.get(key)
      if (!b) { if (fresh++ > 1 && painted) { moving = true; continue } paint(key, t.data, v.mpp); b = bitmaps.get(key) }
      else if (!repaint && now > settle && !tween && !drag && Math.abs(Math.log(v.mpp / b.mpp)) > .16) repaint = [key, t.data]
      vis.push([b, x0, y0, size])
      g.drawImage(b.land, Math.round(x0), Math.round(y0), Math.ceil(size) + 1, Math.ceil(size) + 1)
    }
    for (const [b, x0, y0, size] of vis) { const p = b.pad / v.mpp; g.drawImage(b.top, x0 - p, y0 - p, size + p * 2, size + p * 2) }
    const F = sizes(v.mpp).farm / v.mpp * .56
    for (const f of ctx.markers) {
      const fx = sx(f.x), fy = sy(f.y); if (fx < -F || fy < -F || fx > w + F || fy > h + F) continue
      g.fillStyle = 'rgba(40,70,30,.18)'; g.beginPath(); g.arc(fx + 2, fy + 2, F, 0, 7); g.fill()
      g.fillStyle = LOOK.plate; g.beginPath(); g.arc(fx, fy, F, 0, 7); g.fill()
      if (f.highlight) { g.strokeStyle = GO; g.lineWidth = 3; g.stroke() }
      const woods = f.kind === 'food-forest' || f.kind === 'orchard', cols = f.kind === 'pick-your-own' ? ['#F08DB0', '#F3C94F', '#B58BD6'] : ['#5FA84E', '#8FCB6C', '#6FB356']
      if (woods) for (const [dx, dy, r] of [[.2, -.3, .24], [.4, .12, .2], [-.05, .15, .27], [-.42, .3, .2], [.25, .48, .2]]) { g.fillStyle = LOOK.tree[1]; g.beginPath(); g.arc(fx + dx * F, fy + dy * F, r * F, 0, 7); g.fill(); g.fillStyle = LOOK.tree[2]; g.beginPath(); g.arc(fx + (dx - .05) * F, fy + (dy - .05) * F, r * F * .6, 0, 7); g.fill() }
      else cols.forEach((c, i) => { g.fillStyle = c; g.fillRect(fx - F * (.7 - i * .1), fy + F * (-.08 + i * .3), F * (1.4 - i * .2), F * .18) })
      g.fillStyle = LOOK.wall; g.fillRect(fx - F * .62, fy - F * .62, F * .44, F * .44); g.fillStyle = LOOK.roofs[0]; g.fillRect(fx - F * .62, fy - F * .62, F * .22, F * .44); g.fillStyle = '#C96A4F'; g.fillRect(fx - F * .4, fy - F * .62, F * .22, F * .44)
    }
    if (repaint) { paint(repaint[0], repaint[1], v.mpp); moving = true }
    painted = painted || vis.length > 0
    last = moving || tween || drag ? now : 0
    ctx.onView(!!drag || userT > now)
    if (moving || tween) kick()
  }
  const kick = () => { if (!raf && !dead) raf = requestAnimationFrame(draw) }
  const fix = (o) => { const rx = w / 2 * o.mpp, ry = h / 2 * o.mpp; [o.x, o.y] = ctx.bounds(o.x, o.y, [rx, ry, rx, ry]) }
  const bound = () => { fix(v); userT = performance.now() + 400 }
  const zoomAt = (f, px = w / 2, py = h / 2) => { const m = clamp(v.mpp * f, MIN, MAX), wx = v.x + (px - w / 2) * v.mpp, wy = v.y - (py - h / 2) * v.mpp; v.x = wx - (px - w / 2) * m; v.y = wy + (py - h / 2) * m; v.mpp = m; bound(); settle = performance.now() + 220; kick(); setTimeout(kick, 240) }

  // ---------- input ----------
  let drag = null; const touches = new Map()
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] }
  const gap = () => { const [a, b] = [...touches.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]) }
  canvas.addEventListener('pointerdown', (e) => {
    if (ctx.compact()) return
    if (e.pointerType === 'touch') touches.set(e.pointerId, pos(e))
    drag = { x: e.clientX, y: e.clientY, moved: 0, pinch: touches.size > 1 ? gap() : 0 }; tween = null
    try { canvas.setPointerCapture(e.pointerId) } catch { /* fine */ } canvas.classList.add('is-drag')
  })
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return
    if (e.pointerType === 'touch') { if (!touches.has(e.pointerId)) return; touches.set(e.pointerId, pos(e)) }
    if (touches.size > 1) { const d = gap(); if (drag.pinch) zoomAt(drag.pinch / d); drag.pinch = d; drag.moved = 99; drag.x = e.clientX; drag.y = e.clientY; return }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY; drag.moved += Math.abs(dx) + Math.abs(dy)
    v.x -= dx * v.mpp; v.y += dy * v.mpp; bound(); kick()
  })
  const up = (e, cancel) => {
    touches.delete(e.pointerId)
    if (!drag) return
    if (drag.moved < 6 && !cancel) ctx.onPick(null) // markers are picked through their label or dot; a tap on land lets go
    if (!touches.size) { drag = null; canvas.classList.remove('is-drag'); kick() }
  }
  canvas.addEventListener('pointerup', (e) => up(e, false)); canvas.addEventListener('pointercancel', (e) => up(e, true))
  canvas.addEventListener('wheel', (e) => { if (ctx.compact()) return; e.preventDefault(); const [px, py] = pos(e); zoomAt(Math.exp(clamp(e.deltaY, -80, 80) * (e.ctrlKey ? .012 : .0035)), px, py) }, { passive: false })

  function resize() { const r = el.getBoundingClientRect(); w = Math.max(1, r.width); h = Math.max(1, r.height); canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); if (v.mpp) fix(tween ? tween.b : v); kick() }
  const ro = new ResizeObserver(resize); ro.observe(el); resize()
  const off = ctx.store.on((type, key) => { if (type === 'drop') { bitmaps.delete(key); things.delete(key) } kick() })
  v.mpp = clamp(ctx.view?.mpp || ctx.homeMpp(w, h), MIN, MAX)
  if (!ctx.view) Object.assign(v, ctx.homeXY(w, h, v.mpp))
  fix(v)

  const api = {
    kind: '2d', canvas, resize, size: () => [w, h], lift: () => sizes(v.mpp).farm / v.mpp * .56, markTop: () => 0, ready: () => painted, rise() {},
    project: (x, y) => [sx(x), sy(y)],
    view: () => ({ x: v.x, y: v.y, mpp: v.mpp }),
    goto(to, animate = true) { const b = { x: to.x, y: to.y, mpp: clamp(to.mpp || v.mpp, MIN, MAX) }; fix(b); if (!animate || ctx.reduced || Math.hypot(b.x - v.x, b.y - v.y) > 30000) { Object.assign(v, b); tween = null } else tween = { a: { ...v }, b, t0: performance.now(), dur: 700 }; kick() },
    select: kick, hover() {}, setMarkers: kick, setStart: kick,
    zoom: (f) => zoomAt(f), pan(dx, dy) { v.x += dx * v.mpp; v.y -= dy * v.mpp; bound(); kick() },
    stats: () => { const a = frames.slice().sort((p, q) => p - q); let px = 0; for (const b of bitmaps.values()) px += (b.land.width ** 2 + b.top.width ** 2) * 4; return { kind: '2d', bufMB: px / 1048576, frame: a.length ? a.reduce((p, q) => p + q, 0) / a.length : 0, p95: a.length ? a[Math.floor(a.length * .95)] : 0, bitmaps: bitmaps.size } },
    resetStats() { frames = [] },
    destroy() { dead = true; cancelAnimationFrame(raf); ro.disconnect(); off(); canvas.remove(); bitmaps.clear(); things.clear() },
  }
  return api
}
