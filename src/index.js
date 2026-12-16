// happy-maps: mountMap(el, opts). See index.d.ts for the contract.
// This bundle holds the flat map, the tile loading and the labels. three.js and the 3D land are a second
// bundle (view3d.js) that is fetched only when 3D is going to be shown. Nothing here runs before mountMap is called.
// The stylesheet is not imported here: the page imports happy-maps/style.css.
import { TILE, Q, toRD, fromRD, tileKey, decodeTile } from './geo.js'
import { clamp } from './look.js'
import { create2d } from './view2d.js'
import en from './locales/en.json' with { type: 'json' }
import nl from './locales/nl.json' with { type: 'json' }

// ---------- the tile index of a cut: one bit per tile of its extent, row by row from ty0, lowest bit first ----------
const decoded = new WeakMap()
const bitsOf = (index) => { let b = decoded.get(index); if (!b) { b = Uint8Array.from(atob(index.bits), (c) => c.charCodeAt(0)); decoded.set(index, b) } return b }
const hasTile = (index, tx, ty) => {
  const [x0, y0, x1, y1] = index.extent
  if (tx < x0 || tx > x1 || ty < y0 || ty > y1) return false
  const i = (ty - y0) * (x1 - x0 + 1) + tx - x0
  return ((bitsOf(index)[i >> 3] >> (i & 7)) & 1) === 1
}
// how many tiles of the cut lie in a box of tiles, -1 when the box leaves the extent: a summed-area table of the bits
const sums = new WeakMap()
const tilesIn = (index, tx0, ty0, tx1, ty1) => {
  const [x0, y0, x1, y1] = index.extent, cols = x1 - x0 + 1, rows = y1 - y0 + 1, at = (r, c) => r * (cols + 1) + c
  let s = sums.get(index)
  if (!s) {
    s = new Int32Array((cols + 1) * (rows + 1))
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) s[at(r + 1, c + 1)] = (hasTile(index, x0 + c, y0 + r) ? 1 : 0) + s[at(r, c + 1)] + s[at(r + 1, c)] - s[at(r, c)]
    sums.set(index, s)
  }
  const c0 = tx0 - x0, r0 = ty0 - y0, c1 = tx1 - x0 + 1, r1 = ty1 - y0 + 1
  if (c0 < 0 || r0 < 0 || c1 > cols || r1 > rows) return -1
  return s[at(r1, c1)] - s[at(r0, c1)] - s[at(r1, c0)] + s[at(r0, c0)]
}
// true when the map has land for this place. Outside it the page shows its own line and does not mount the map.
export const covers = (index, lat, lng) => { const [x, y] = toRD(lat, lng); return hasTile(index, Math.floor(x / TILE), Math.floor(y / TILE)) }

// ---------- strings: English by default, nl is the same in Dutch. One JSON file per language, {placeholders} in braces ----------
export { en, nl }
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (all, key) => (Object.hasOwn(values, key) ? String(values[key]) : all))

// ---------- tiles: nearest first, four at a time, far ones are thrown away ----------
function makeStore(perf, base, index) {
  const tiles = new Map(), subs = new Set(), asks = new Map()
  let queue = [], active = 0
  const exists = (tx, ty) => hasTile(index, tx, ty) // never ask for a tile the cut does not have
  const emit = (type, key) => { for (const f of subs) f(type, key) }
  async function load(key) {
    const t = { state: 'loading', ctl: new AbortController(), again: load.again.has(key) }; tiles.set(key, t); active++
    try {
      const res = await fetch(`${base}${key}.owt`, { signal: t.ctl.signal })
      if (!res.ok) throw new Error(String(res.status))
      const zipped = await res.arrayBuffer()
      const raw = await new Response(new Blob([zipped]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
      if (tiles.get(key) !== t) return
      t.data = decodeTile(raw); t.state = 'ready'
      perf.bytes += zipped.byteLength; perf.files++
      emit('add', key)
    } catch (e) { if (tiles.get(key) === t) { if (e.name === 'AbortError') tiles.delete(key); else if (!t.again) { tiles.delete(key); setTimeout(() => { if (!tiles.has(key)) { queue.push(key); load.again.add(key); pump() } }, 1500) } else { t.state = 'none'; emit('fail', key) } } }
    finally { active--; pump() }
  }
  load.again = new Set() // tiles that failed once; a second failure is told to the visitor
  function pump() { while (active < 4 && queue.length) { const key = queue.shift(); if (!tiles.has(key)) load(key) } }
  return {
    tiles, exists,
    on(f) { subs.add(f); return () => subs.delete(f) },
    // who: the view that asks. list: [tx, ty, distance] nearest first. While flat and 3D overlap, both lists count.
    need(who, list, slack = 6000) {
      if (list) asks.set(who, { list, slack }); else asks.delete(who)
      const want = new Map()
      for (const a of asks.values()) for (const t of a.list) { const k = tileKey(t[0], t[1]); if (!want.has(k) || want.get(k) > t[2]) want.set(k, t[2]) }
      for (const [key, t] of tiles) {
        if (want.has(key)) continue
        const [tx, ty] = key.split('_').map(Number)
        let keep = false
        for (const a of asks.values()) { const c = a.list[0]; if (c && t.state === 'ready' && Math.hypot((tx - c[0]) * TILE, (ty - c[1]) * TILE) < a.list[a.list.length - 1][2] + a.slack) keep = true }
        if (keep) continue
        t.ctl?.abort(); tiles.delete(key); if (t.state === 'ready') emit('drop', key)
      }
      queue = [...want].filter(([k]) => { const [tx, ty] = k.split('_').map(Number); return exists(tx, ty) && !tiles.has(k) }).sort((a, b) => a[1] - b[1]).map(([k]) => k)
      pump()
    },
    busy: () => active + queue.length,
  }
}

// ---------- which map ----------
const canGL = () => { try { return !!document.createElement('canvas').getContext('webgl2') } catch { return false } }
function whyFlat(say) {
  const c = navigator.connection
  if (!canGL()) return say.noWebGL
  if (c?.saveData) return say.saveData
  if (c && /(^|-)[23]g$/.test(c.effectiveType || '')) return say.slowNetwork
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return say.reducedMotion
  if ((navigator.deviceMemory || 8) <= 2 || (navigator.hardwareConcurrency || 8) <= 2) return say.lightDevice
  return ''
}

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e }
const MAX_LABELS = 7

export async function mountMap(box, opts) {
  const say = { ...en, ...opts.strings }, index = opts.tiles.index, url = opts.tiles.url.endsWith('/') ? opts.tiles.url : `${opts.tiles.url}/`
  // the camera stays inside the RD box of the index
  const AREA = [index.extent[0] * TILE, index.extent[1] * TILE, (index.extent[2] + 1) * TILE, (index.extent[3] + 1) * TILE]
  const areaOf = (x, y) => (x >= AREA[0] && x < AREA[2] && y >= AREA[1] && y < AREA[3] ? AREA : undefined)
  const perf = { t0: performance.now(), first: 0, bytes: 0, files: 0, three: 0 }
  const store = makeStore(perf, url, index)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const root = el('div', 'hm-map'); root.tabIndex = 0; root.setAttribute('role', 'application')
  root.setAttribute('aria-label', say.map)
  const over = el('div', 'hm-over'), ui = el('div', 'hm-ui'), credit = el('p', 'hm-credit')
  const setCredit = () => { credit.innerHTML = compact ? say.creditShort : fill(say.credit, { year: index.year }) } // the BRP year of the index
  const btn = (cls, label, html) => { const b = el('button', cls); b.type = 'button'; b.setAttribute('aria-label', label); b.innerHTML = html; ui.append(b); return b }
  const bIn = btn('hm-btn', say.zoomIn, '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>')
  const bOut = btn('hm-btn', say.zoomOut, '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>')
  const bHome = btn('hm-btn hm-home', say.home, '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.200"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/></svg>')
  bHome.hidden = true
  root.append(over, ui, credit); box.append(root)
  root.classList.toggle('hm-compact', !!opts.compact)

  let markers = [], start = null, area = null, view = null, next = null, mode = 'flat', byHand = false, selected = null, hovered = null, dead = false, guard = 0, compact = !!opts.compact
  const startEl = el('span', 'hm-start'); over.append(startEl)
  const marks = new Map(), towns = new Map(), placed = new Map() // placed: where each marker stood in the last layout, ['label', below, shift] or ['dot', dx, dy]
  // nearest first: the marker's rank, else its distance from the start. Markers ranked above maxRank are left out of the first view on narrow screens.
  const rank = (f) => f.rank ?? Math.hypot(f.x - start.x, f.y - start.y), maxRank = opts.maxRank ?? Infinity

  const setMarkerList = (list) => {
    markers = (list || []).map((f) => { const [x, y] = toRD(+f.lat, +f.lng); known.set(f.id, [x, y]); return { ...f, x, y } }).filter((f) => !f.hidden)
    const ids = new Set(markers.map((f) => f.id))
    for (const [id, m] of marks) if (!ids.has(id)) { m.remove(); marks.delete(id); placed.delete(id) }
    for (const f of markers) {
      let m = marks.get(f.id)
      if (!m) {
        m = el('button', 'hm-marker'); m.type = 'button'; m.tabIndex = -1; m.append(el('span', 'hm-pill'), el('i', 'hm-dot'))
        m.addEventListener('click', () => { if (performance.now() > skipClick) pick(f.id === selected ? null : f.id) })
        // a dot the pointer finds turns into a label somewhere else; the marker keeps the dot's spot (is-held) until the pointer leaves, else leave and enter take turns every frame
        m.addEventListener('pointerenter', () => { m.classList.toggle('is-held', !m.classList.contains('is-label')); hoverPick(f.id) }); m.addEventListener('pointerleave', () => { m.classList.remove('is-held'); hoverPick(null) })
        over.append(m); marks.set(f.id, m)
      }
      m.classList.toggle('is-highlight', !!f.highlight)
      m.setAttribute('aria-label', f.ariaLabel ?? fill(f.badge ? say.marker : say.markerNoBadge, f)) // the visible pill is part of the name (WCAG 2.5.3)
    }
  }
  const setStartPoint = (s) => { const [x, y] = toRD(+s.lat, +s.lng); start = { ...s, x, y }; area = areaOf(x, y); startEl.textContent = s.label }
  // the view stays over tiles of the cut. box is how far it reaches from the centre in metres: left, down, right, up; none for the centre alone.
  // Off the tiles the centre goes to the nearest point where the view fits, else where half of it fits, else onto the nearest tile.
  // Such a point has a view edge on a tile edge, so the candidates per axis are the centre and the tile edges shifted by the reach.
  const fits = (x, y, [l, d, r, u]) => {
    const tx0 = Math.floor((x - l) / TILE + 1e-9), ty0 = Math.floor((y - d) / TILE + 1e-9)
    const tx1 = Math.max(tx0, Math.ceil((x + r) / TILE - 1e-9) - 1), ty1 = Math.max(ty0, Math.ceil((y + u) / TILE - 1e-9) - 1)
    return tilesIn(index, tx0, ty0, tx1, ty1) === (tx1 - tx0 + 1) * (ty1 - ty0 + 1)
  }
  const lines = (v, lo, hi, k0, k1) => { const out = [v]; for (let k = k0; k <= k1 + 1; k++) out.push(k * TILE + lo, k * TILE - hi); return out.sort((a, b) => Math.abs(a - v) - Math.abs(b - v)) }
  const bounds = (x, y, box) => {
    if (!area) return [x, y]
    x = clamp(x, area[0] + 400, area[2] - 400); y = clamp(y, area[1] + 400, area[3] - 400)
    for (const f of box ? [1, .5, 0] : [0]) {
      const b = (box || [0, 0, 0, 0]).map((m) => m * f)
      if (fits(x, y, b)) return [x, y]
      const xs = lines(x, b[0], b[2], index.extent[0], index.extent[2]), ys = lines(y, b[1], b[3], index.extent[1], index.extent[3])
      let best = null, bd = Infinity
      for (const cx of xs) {
        const dx = (cx - x) ** 2; if (dx >= bd) break
        for (const cy of ys) { const d = dx + (cy - y) ** 2; if (d >= bd) break; if (fits(cx, cy, b)) { bd = d; best = [cx, cy]; break } }
      }
      if (best) return best
    }
    return [x, y]
  }
  // the first view shows the start and the nearest markers: five of them fit
  const wideMpp = (w, h) => {
    const d = markers.map((f) => Math.hypot(f.x - start.x, f.y - start.y)).sort((a, b) => a - b), r = d.length ? d[Math.min(d.length - 1, 4)] : 4000
    return clamp(r / (.4 * Math.min(w, h)), 7, 19)
  }
  // a view that holds the start and a list of markers (nearest first); when they do not fit within the zoom limits the farthest drop out
  const frame = (list, w, h, lo, hi, [pl, pt, pr, pb], ky = 1) => {
    const pts = [[start.x, start.y], ...list.map((f) => [f.x, f.y])]
    for (;;) {
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys)
      const mpp = Math.max((x1 - x0) / Math.max(40, w - pl - pr), (y1 - y0) * ky / Math.max(40, h - pt - pb), lo)
      if (mpp > hi && pts.length > 1) { pts.pop(); continue }
      const m = Math.min(mpp, hi); return { x: (x0 + x1) / 2 + (pr - pl) / 2 * m, y: (y0 + y1) / 2 + (pt - pb) / 2 * m, mpp: m }
    }
  }
  // first view. Wide screens: the five nearest markers around the start. Phone and strip: the two nearest and the nearest highlighted one, when ranked within maxRank.
  const homeView = (w, h) => {
    if (!compact && w >= 600) { const mpp = wideMpp(w, h); return { ...inArea(w, h, mpp, start.x, start.y), mpp } }
    const by = markers.slice().sort((a, b) => rank(a) - rank(b)), pickd = by.slice(0, 2), open = by.find((f) => f.highlight)
    if (open && !pickd.includes(open)) pickd.push(open)
    let list = pickd.filter((f) => rank(f) <= maxRank).sort((a, b) => rank(a) - rank(b)); if (!list.length) list = by.slice(0, 1)
    const v = frame(list, w, h, compact ? 6 : 7, compact ? 26 : 20, compact ? [70, 52, 70, 30] : [50, 76, 50, 96], compact ? .75 : 1) // the strip is low: there the tilt of the land is counted in
    return { ...inArea(w, h, v.mpp, v.x, v.y), mpp: v.mpp }
  }
  const homeMpp = (w, h) => homeView(w, h).mpp
  // the first view stays inside the cut area, also the far side that the tilted land shows
  const homeXY = (w, h) => { const v = homeView(w, h); return { x: v.x, y: v.y } }
  const inArea = (w, h, mpp, x, y) => { if (!area) return { x, y }; const mx = Math.min(w / 2 * mpp * 1.25 + 300, (area[2] - area[0]) / 2), n = Math.min(h / 2 * mpp * 1.75 + 300, (area[3] - area[1]) / 2), so = Math.min(h / 2 * mpp * 1.25 + 300, (area[3] - area[1]) / 2); const [bx, by] = bounds(clamp(x, area[0] + mx, area[2] - mx), clamp(y, area[1] + so, area[3] - n)); return { x: bx, y: by } }
  const pick = (id) => { api.select(id); opts.onSelect?.(id) }
  const hoverPick = (id) => { if (hovered !== id) api.hover(id); opts.onHover?.(id) } // tell the page even when the label already shows, so it knows the pointer is there
  // houses and trees keep clear of every marker the page has ever passed, also the ones it hides now
  const known = new Map()
  const avoid = (tx, ty) => { const out = []; for (const [x, y] of known.values()) { const lx = x - tx * TILE, ly = y - ty * TILE; if (lx > -900 && ly > -900 && lx < TILE + 900 && ly < TILE + 900) out.push([lx, ly, 400]) } return out }
  setCredit()
  // a missing or broken tile never leaves bare green without a word
  const note = el('p', 'hm-note'); note.hidden = true; note.setAttribute('role', 'status'); note.textContent = say.loadError; root.append(note)
  store.on((type) => { if (type === 'fail') note.hidden = false })
  const ctx = () => ({ store, reduced, bounds, avoid, get markers() { return markers }, get start() { return start }, compact: () => compact, homeMpp, homeXY, onView, onPick: (id) => { if (!press) pick(id) }, onHover: hoverPick })

  // ---------- a press on a label or dot is also a press on the map: moving it drags the land, letting go without moving chooses the marker ----------
  let press = null, skipClick = 0
  const gone = new AbortController(), copy = (e) => ({ pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: e.isPrimary, clientX: e.clientX, clientY: e.clientY, button: e.button, buttons: e.buttons, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, bubbles: true, cancelable: true })
  over.addEventListener('pointerdown', (e) => {
    const m = e.target.closest?.('.hm-marker')
    if (!m || compact || !view || !e.isTrusted) return
    if (press) press.many = true; else { let id = null; for (const [k, el2] of marks) if (el2 === m) id = k; press = { id, pid: e.pointerId, x: e.clientX, y: e.clientY, moved: false, many: false } }
    view.canvas.dispatchEvent(new PointerEvent('pointerdown', copy(e)))
  })
  addEventListener('pointerdown', (e) => { if (press && e.isTrusted && e.pointerId !== press.pid) press.many = true }, { signal: gone.signal, capture: true }) // a second finger anywhere: this is a pinch, not a choice
  addEventListener('pointermove', (e) => {
    if (!press || !e.isTrusted || !view) return
    if (e.pointerId === press.pid && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) press.moved = true
    if (e.target !== view.canvas) view.canvas.dispatchEvent(new PointerEvent('pointermove', copy(e))) // only when the canvas could not capture the pointer
  }, { signal: gone.signal })
  for (const type of ['pointerup', 'pointercancel']) addEventListener(type, (e) => {
    if (!press || !e.isTrusted) return
    if (view && e.target !== view.canvas) view.canvas.dispatchEvent(new PointerEvent(type, copy(e)))
    if (e.pointerId !== press.pid) return
    const p = press; press = null; skipClick = performance.now() + 450
    if (type === 'pointerup' && !p.moved && !p.many && e.button === 0 && p.id !== null) pick(p.id === selected ? null : p.id)
  }, { signal: gone.signal })
  over.addEventListener('wheel', (e) => {
    if (!e.target.closest?.('.hm-marker') || compact || !view) return
    e.preventDefault(); view.canvas.dispatchEvent(new WheelEvent('wheel', { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey, bubbles: true, cancelable: true }))
  }, { passive: false })

  // ---------- labels: one layer for both maps ----------
  let layT = 0, movedT = 0, userMoved = false
  function onView(user) { if (user) userMoved = true; if (!layT) layT = requestAnimationFrame(layout); clearTimeout(movedT); movedT = setTimeout(settled, 320) }
  function settled() {
    if (dead || !view) return
    const v = view.view(), s = view.project(start.x, start.y), [w, h] = view.size()
    const away = !s || Math.abs(s[0] - w / 2) > w * .32 || Math.abs(s[1] - h / 2) > h * .32
    bHome.hidden = !away || compact
    if (userMoved) { userMoved = false; const [lat, lng] = fromRD(v.x, v.y); opts.onMoved?.({ lat, lng, away }) }
  }
  function layout() {
    layT = 0
    if (dead || !view) return
    const [w, h] = view.size(), taken = [], v = view.view()
    const hit = (r, pad = 4) => taken.some((t) => r[0] < t[2] + pad && r[2] > t[0] - pad && r[1] < t[3] + pad && r[3] > t[1] - pad)
    const o = root.getBoundingClientRect()
    for (const e of opts.keepOut?.() || []) { const r = e?.getBoundingClientRect?.(); if (r && r.width && r.height) taken.push([r.left - o.left - 4, r.top - o.top - 4, r.right - o.left + 4, r.bottom - o.top + 4]) }
    for (const e of compact ? [credit] : [ui, credit]) { const r = e.getBoundingClientRect(); taken.push([r.left - o.left - 6, r.top - o.top - 6, r.right - o.left + 6, r.bottom - o.top + 6]) }
    const fixed = taken.length // the page's own things and the controls come first in the list
    // the start pill stands on the tower of the town's church when one is near, so it does not cover the roofs
    let cx = start.x, cy = start.y, cd = 700
    for (const [key, t] of store.tiles) if (t.state === 'ready') { const [tx, ty] = key.split('_').map(Number); for (const k of t.data.marks) { const x = tx * TILE + k.x * Q, y = ty * TILE + k.y * Q, d = Math.hypot(x - start.x, y - start.y); if (k.c === 0 && d < cd && ![...known.values()].some((q) => Math.hypot(q[0] - x, q[1] - y) < 520)) { cd = d; cx = x; cy = y } } }
    const s = view.project(cx, cy, cd < 700 ? view.markTop() : 0)
    // markers in view. The ones that must be seen come first: chosen, under the pointer, the three nearest and every highlighted one.
    const lift = view.lift(), max = compact ? 3 : MAX_LABELS, seen = [], named = []
    for (const f of markers) { const m = marks.get(f.id), p = view.project(f.x, f.y, 0); if (!p || p[0] < 8 || p[0] > w - 8 || p[1] < 8 || p[1] > h - 8) { m.hidden = true; placed.delete(f.id) } else seen.push([f, p, m]) }
    seen.sort((a, b) => (b[0].id === selected) - (a[0].id === selected) || (b[0].id === hovered) - (a[0].id === hovered) || rank(a[0]) - rank(b[0]))
    const near = new Set(seen.slice().sort((a, b) => rank(a[0]) - rank(b[0])).slice(0, compact ? 1 : 3).map((e) => e[0].id))
    const must = (f) => f.id === selected || f.id === hovered || near.has(f.id) || (f.highlight && !compact)
    const plates = []; let labels = 0
    const put = ([f, p, m], first) => {
      const key = f.id === selected || f.id === hovered, text = f.id === selected ? f.name : f.badge ?? f.name, pill = m.firstChild
      if (pill.textContent !== text) pill.textContent = text
      const pw = Math.min(220, text.length * 8.2 + 26 + (f.highlight ? 16 : 0))
      // the label stands above the plate, or under it when there is no room above
      let r = null, below = false, sx = 0
      const side = pw / 2 - 16
      // markers that stand in a stack: only the nearest gets a label, so it is clear which label belongs to which marker
      const stacked = !key && !f.highlight && named.some((q) => Math.abs(q[0] - p[0]) < 66 && Math.abs(q[1] - p[1]) < 60)
      // the marker under the pointer keeps the spot its label had while that still fits; pointing at it puts it first in line, and a label that jumped away from the pointer would lose it again
      const was = f.id === hovered && placed.get(f.id), wasLabel = was && was[0] === 'label' && [was[1], was[2]], wasDot = was && was[0] === 'dot' && [was[1], was[2]]
      if (!stacked && (first || key || labels < max)) for (const [dn, dx] of first || key ? [...(wasLabel ? [wasLabel] : []), [false, 0], [true, 0], [false, -side], [false, side], [true, -side], [true, side]] : [[false, 0]]) {
        const c = dn ? [p[0] + dx - pw / 2, p[1] + lift + 2, p[0] + dx + pw / 2, p[1] + lift + 44] : [p[0] + dx - pw / 2, p[1] - lift - 44, p[0] + dx + pw / 2, p[1] - lift - 2]
        if (c[0] > 10 && c[2] < w - 10 && c[1] > 10 && c[3] < h - 6 && !hit(c, 2)) { r = c; below = dn; sx = dx; break }
      }
      m.style.setProperty('--sx', `${sx.toFixed(1)}px`)
      m.hidden = false; m.classList.toggle('is-label', !!r); m.classList.toggle('is-below', below); m.classList.toggle('is-on', f.id === selected); m.classList.toggle('is-hover', f.id === hovered)
      m.style.transform = `translate(${p[0].toFixed(1)}px,${p[1].toFixed(1)}px)`; m.style.setProperty('--lift', `${lift}px`)
      if (r) placed.set(f.id, ['label', below, sx]); else placed.delete(f.id)
      if (r) { taken.push(r); labels++; named.push(p); if (first) plates.push([p[0] - lift * 1.3, p[1] - lift, p[0] + lift * 1.3, p[1] + lift]); return }
      if (compact) { m.hidden = true; return }
      // no label: a dot at the edge of the plate, wherever it is free, so every marker keeps something to click
      let d = null
      const spots = [[0, -lift], [0, lift], [-lift * 1.3, 0], [lift * 1.3, 0], [0, 0], [-lift, -lift * .8], [lift, -lift * .8], [-lift, lift * .8], [lift, lift * .8]]
      if (wasDot) spots.unshift(wasDot) // a dot under the pointer stays where the pointer found it while that is still free
      // first a spot that is free of everything; under the page's card a spot that at least keeps off labels and other dots
      for (const from of [0, fixed]) { for (const [dx, dy] of spots) { const c = [p[0] + dx - 8, p[1] + dy - 8, p[0] + dx + 8, p[1] + dy + 8]; if (c[0] > 2 && c[2] < w - 2 && c[1] > 2 && c[3] < h - 2 && !taken.some((t, i) => i >= from && c[0] < t[2] && c[2] > t[0] && c[1] < t[3] && c[3] > t[1])) { d = [dx, dy, c]; break } } if (d) break }
      if (!d) { m.hidden = true; return } // no spot at all: the marker can still be chosen from the page and, in 3D, clicked on the land
      m.style.setProperty('--dx', `${d[0].toFixed(1)}px`); m.style.setProperty('--dy', `${d[1].toFixed(1)}px`); taken.push(d[2]); placed.set(f.id, ['dot', d[0], d[1]])
    }
    // what a second try of the markers below must start from: their spots of the last layout and their dot offsets
    const firsts = seen.filter((e) => must(e[0])), before = new Map(placed), offsets = firsts.map(([, , m]) => [m.style.getPropertyValue('--dx'), m.style.getPropertyValue('--dy')])
    for (const e of firsts) put(e, true)
    // the start gives way to those: above its pin, else under it, else beside it (near the edge of the map). When they leave it
    // no spot, it takes one clear of the page's things (off the markers' plates where it can) and those markers go again around
    // it, but only where none of them loses its label or dot; else only the pin
    if (s && s[0] > 0 && s[0] < w && s[1] > 0 && s[1] < h) {
      const sw = start.label.length * (compact ? 9 : 10.5) + 30, over = (r, t) => r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1]
      const side = sw / 2 - 18, pin = [s[0] - 9, s[1] - 9, s[0] + 9, s[1] + 9]
      const rects = { above: (dx) => [s[0] + dx - sw / 2, s[1] - 46, s[0] + dx + sw / 2, s[1] - 10], below: (dx) => [s[0] + dx - sw / 2, s[1] + 10, s[0] + dx + sw / 2, s[1] + 46], right: () => [s[0] + 14, s[1] - 18, s[0] + 14 + sw, s[1] + 18], left: () => [s[0] - 14 - sw, s[1] - 18, s[0] - 14, s[1] + 18] }
      const spots = (free) => [['above', 0], ['below', 0], ['above', -side], ['above', side], ['below', -side], ['below', side], ['right', 0], ['left', 0]]
        .map(([at, dx]) => [at, dx, rects[at](dx)]).filter(([, , c]) => c[0] > 6 && c[2] < w - 6 && c[1] > 6 && c[3] < h - 6 && free(c))
      const offPlates = (r) => !plates.some((t) => over(r, t)), offFixed = (r) => !taken.some((t, i) => i < fixed && over(r, [t[0] - 2, t[1] - 2, t[2] + 2, t[3] + 2]))
      const grade = () => firsts.map((e) => ({ label: 2, dot: 1 })[placed.get(e[0].id)?.[0]] ?? 0)
      const redo = (c) => { taken.length = fixed; plates.length = 0; named.length = 0; labels = 0; placed.clear(); for (const [k, v] of before) placed.set(k, v); firsts.forEach(([, , m], i) => { m.style.setProperty('--dx', offsets[i][0]); m.style.setProperty('--dy', offsets[i][1]) }); if (c) taken.push(c[2]); for (const e of firsts) put(e, true) }
      let got = spots((r) => !hit(r, 2) && offPlates(r))[0] ?? null, led = false
      if (!got) {
        const had = grade(), tries = [...spots((r) => offFixed(r) && offPlates(r)), ...spots((r) => offFixed(r) && !offPlates(r))]
        got = tries.find((c) => { redo(c); return grade().every((g, i) => g >= had[i]) }) ?? null
        led = !!got; if (tries.length && !got) redo(null)
      }
      const at = got?.[0]
      startEl.hidden = false; startEl.classList.toggle('is-below', at === 'below'); startEl.classList.toggle('is-right', at === 'right'); startEl.classList.toggle('is-left', at === 'left'); startEl.classList.toggle('is-pin', !got); startEl.style.setProperty('--sx', `${got ? got[1].toFixed(1) : 0}px`)
      startEl.style.transform = `translate(${s[0].toFixed(1)}px,${s[1].toFixed(1)}px)`; if (got && !led) taken.push(got[2]); taken.push(pin)
    } else startEl.hidden = true
    for (const e of seen) if (!must(e[0])) put(e, false)
    // town names: only where nothing else is, never on a marker
    const live = new Set(); let n = 0
    if (!compact) for (const [key, t] of store.tiles) {
      if (t.state !== 'ready') continue
      const [tx, ty] = key.split('_').map(Number)
      for (const p of t.data.places) {
        if (p.c > 2 || (p.c === 2 && v.mpp > 11) || p.n === start.label || n >= 6) continue
        const q = view.project(tx * TILE + p.x * 4, ty * TILE + p.y * 4, 0)
        if (!q) continue
        q[1] += p.c === 2 ? 26 : 38 // just under the houses of its heart, not on its church
        const tw = p.n.length * (p.c === 0 ? 9 : 7.5) + 10, r = [q[0] - tw / 2, q[1] - 10, q[0] + tw / 2, q[1] + 10]
        if (r[0] < 6 || r[2] > w - 6 || r[1] < 6 || r[3] > h - 6 || hit(r, 8)) continue
        const id = key + p.n; let e = towns.get(id)
        if (!e) { e = el('span', 'hm-town' + (p.c === 0 ? ' is-city' : ''), p.n); over.append(e); towns.set(id, e) }
        e.style.transform = `translate(${q[0].toFixed(1)}px,${q[1].toFixed(1)}px)`; live.add(id); taken.push(r); n++
      }
    }
    for (const [id, e] of towns) if (!live.has(id)) { e.remove(); towns.delete(id) }
  }

  // ---------- flat first, then 3D over it ----------
  const firstPaint = () => new Promise((done) => { const t0 = performance.now(); const tick = () => { if (dead || view?.ready() || performance.now() - t0 > 5000) done(); else setTimeout(tick, 40) }; tick() })
  const announce = (m, reason = '') => { mode = m; root.dataset.mode = m; opts.onMode?.(m, reason) }
  async function to3d() {
    try {
      const t = performance.now(), { create3d } = await import(/* the second bundle */ './view3d.js')
      perf.three = performance.now() - t
      if (dead || next || mode === '3d' || wantFlat) return
      const c = ctx(); c.view = view.view(); c.fromFlat = true
      next = create3d(root, c); next.select(selected); next.hover(hovered)
      next.canvas.classList.add('is-in')
      // wait until the land in view stands, then fade in over the flat map and tilt: no jump
      const t1 = performance.now(); while (!dead && next && !next.ready() && performance.now() - t1 < 8000) await new Promise((r) => setTimeout(r, 50))
      if (dead || !next) return
      if (wantFlat) { next.destroy(); next = null; return }
      const old = view; view = next; next = null
      view.goto({ ...old.view() }, false); view.rise(); view.canvas.classList.add('is-on')
      announce('3d'); onView(false)
      setTimeout(() => { old.destroy(); store.need(old) }, reduced ? 0 : 520)
      clearTimeout(guard)
      if (!byHand) guard = setTimeout(() => { const s = view?.stats(); if (!dead && mode === '3d' && s && s.frame > 50) { flat(say.slow3d) } }, 4500)
    } catch (e) { console.error(e); if (!dead) announce('flat', say.failed3d) }
  }
  let wantFlat = false
  function flat(reason) {
    wantFlat = true; clearTimeout(guard)
    if (next) { next.destroy(); store.need(next); next = null }
    if (view && view.kind === '3d') { const c = ctx(); c.view = view.view(); const old = view; view = create2d(root, c); view.select(selected); view.hover(hovered); old.destroy(); store.need(old) }
    announce('flat', reason); onView(false)
  }

  root.addEventListener('keydown', (e) => {
    if (!view || compact) return
    const step = e.shiftKey ? 240 : 90
    const run = { ArrowLeft: () => view.pan(-step, 0), ArrowRight: () => view.pan(step, 0), ArrowUp: () => view.pan(0, -step), ArrowDown: () => view.pan(0, step), '+': () => view.zoom(.72), '=': () => view.zoom(.72), '-': () => view.zoom(1.4), _: () => view.zoom(1.4), Home: () => home() }[e.key]
    if (run) { e.preventDefault(); run() }
  })
  const home = () => { const [w, h] = view.size(); view.goto({ ...homeView(w, h), home: true }, true) }
  bIn.addEventListener('click', () => view?.zoom(.72)); bOut.addEventListener('click', () => view?.zoom(1.4)); bHome.addEventListener('click', home)

  const api = {
    get mode() { return mode },
    setMarkers(list) { setMarkerList(list); view?.setMarkers(); next?.setMarkers(); onView(false) },
    setStart(s) { setStartPoint(s); view?.setStart(); next?.setStart(); if (view) home() },
    fit(ids) { if (!view) return; const list = (ids || []).map((id) => markers.find((f) => f.id === id)).filter(Boolean).sort((a, b) => rank(a) - rank(b)); if (!list.length) return home(); const [w, h] = view.size(), wide = w >= 600; view.goto({ ...frame(list, w, h, 6, compact ? 26 : 22, compact ? [70, 52, 70, 30] : wide ? [70, 90, 70, 70] : [44, 76, 44, 96], compact ? .75 : 1), home: true }, true) },
    select(id) { selected = id ?? null; view?.select(selected); next?.select(selected); const f = markers.find((q) => q.id === selected); if (f && view) { const p = view.project(f.x, f.y, 0), [w, h] = view.size(); if (!p || p[0] < w * .12 || p[0] > w * .88 || p[1] < h * .2 || p[1] > h * .88) view.goto({ x: f.x, y: f.y }, true) } onView(false) },
    hover(id) { hovered = id ?? null; view?.hover(hovered); onView(false) },
    setCompact(b) { compact = !!b; root.classList.toggle('hm-compact', compact); setCredit(); view?.resize(); if (view) home(); onView(false) },
    setMode(m) { byHand = true; if (m === 'flat') flat(''); else if (mode !== '3d') { if (!canGL()) return announce('flat', say.noWebGL); wantFlat = false; to3d() } },
    resize() { view?.resize(); next?.resize(); onView(false) },
    destroy() { gone.abort(); dead = true; clearTimeout(guard); clearTimeout(movedT); cancelAnimationFrame(layT); view?.destroy(); next?.destroy(); root.remove() },
    stats: () => ({ ...perf, mode, busy: store.busy(), tiles: [...store.tiles.values()].filter((t) => t.state === 'ready').length, ...(view?.stats() || {}) }),
    view: () => view,
  }
  setStartPoint(opts.start); setMarkerList(opts.markers)
  view = create2d(root, ctx())
  const why = opts.mode === 'flat' ? ' ' : whyFlat(say)
  announce('flat', why.trim())
  if (why) wantFlat = true
  await firstPaint(); perf.first = performance.now() - perf.t0
  onView(false)
  if (!why) to3d()
  return api
}
