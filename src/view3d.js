// The land in 3D, built tile by tile from the same data and the same house and tree places as the flat map.
// The marker models are built from the kit (kit.js). Everything that stands is a symbol whose size follows the zoom (look.js).
import * as T3 from 'three'
import { Earcut } from 'three/src/extras/Earcut.js'
import { TILE, Q } from './geo.js'
import { LOOK, jitter, clamp, sizes, HOUSE, TREE, ROWMIN } from './look.js'
import { scatter, fieldDir, area } from './scatter.js'
import { makeKit, G, mtx, merge, rng, hash } from './kit.js'

const U = 250 // metres per world unit
const S = Q / U
const FOV = 18, REST = .8, TOP = 1.5 // rest pitch about 46 degrees through a long lens: walls, towers and trunks show, no horizon
const MPP_MIN = 3.5, MPP_MAX = 26
const back = (p) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2) }

export function create3d(el, ctx) {
  const lite = matchMedia('(max-width: 760px), (pointer: coarse)').matches
  const canvas = document.createElement('canvas'); canvas.className = 'hm-canvas'; el.prepend(canvas)
  const renderer = new T3.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, lite ? 1.75 : 2))
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = T3.PCFShadowMap; renderer.shadowMap.autoUpdate = false
  renderer.toneMapping = T3.NoToneMapping
  const scene = new T3.Scene(), camera = new T3.PerspectiveCamera(FOV, 1, 2, 1600)
  scene.background = new T3.Color('#DCEFF7')
  const kit = makeKit({ season: 'summer' }), M = kit.material
  const css = getComputedStyle(el), GO = css.getPropertyValue('--hm-highlight').trim() || '#B9F27C', PINK = css.getPropertyValue('--hm-select').trim() || '#FF5FA2'

  // soft summer light from the south-west, high: short shadows, nothing pale
  const AZ = -52 * Math.PI / 180, EL = 50 * Math.PI / 180
  const sunDir = new T3.Vector3(Math.sin(AZ) * Math.cos(EL), Math.sin(EL), Math.cos(AZ) * Math.cos(EL))
  scene.add(new T3.HemisphereLight('#FFFFFF', '#CFE6B4', 2.0))
  const sun = new T3.DirectionalLight('#FFF8EA', 1.55); sun.castShadow = true; sun.shadow.mapSize.set(lite ? 1024 : 2048, lite ? 1024 : 2048); sun.shadow.bias = -.0004; sun.shadow.normalBias = .04; sun.shadow.radius = 5; scene.add(sun, sun.target)
  scene.fog = new T3.Fog('#DDEEC9', 400, 900)

  // ground: vertex colours, crop rows drawn in the shader, roads that get wider when you zoom out
  const uRows = { value: .1 }, uRoad = { value: 1 }, uBig = { value: 1 }, uSmall = { value: 0 }
  const GM = new T3.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1, metalness: 0, depthWrite: false, side: T3.DoubleSide })
  GM.onBeforeCompile = (sh) => {
    sh.uniforms.uRows = uRows; sh.uniforms.uRoad = uRoad
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uRoad;attribute vec3 aRow;attribute vec2 aOff;varying vec3 vRow;varying vec2 vW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.xz += aOff * uRoad;\nvRow = aRow; vW = (modelMatrix * vec4(transformed, 1.)).xz;')
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uRows;varying vec3 vRow;varying vec2 vW;')
      .replace('#include <color_fragment>', '#include <color_fragment>\nif (vRow.z > 0.) { float ph = dot(vW, vRow.xy) / uRows; float fw = fwidth(ph); float st = smoothstep(.25 - fw, .25 + fw, abs(fract(ph) - .5)); diffuseColor.rgb *= 1. - vRow.z * st * clamp(1.5 - fw * 2.5, 0., 1.); }')
  }
  // what stands: one material, instances scale with the zoom ("big" ones are always there, the others grow in when you come closer)
  const grow = (sh) => {
    sh.uniforms.uBig = uBig; sh.uniforms.uSmall = uSmall
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uBig;uniform float uSmall;attribute float aBig;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n#ifdef USE_INSTANCING\ntransformed *= mix(uSmall, uBig, aBig);\n#endif')
  }
  { const base = M.onBeforeCompile; M.onBeforeCompile = (sh) => { base(sh); grow(sh) }; M.customProgramCacheKey = () => 'hm-land' }
  const DM = new T3.MeshDepthMaterial({ depthPacking: T3.RGBADepthPacking }); DM.onBeforeCompile = grow
  const far = new T3.Mesh(new T3.PlaneGeometry(6000, 6000).rotateX(-Math.PI / 2), new T3.MeshStandardMaterial({ color: LOOK.far, roughness: 1, depthWrite: false }))
  far.renderOrder = -3; scene.add(far)

  // ---------- world: RD metres to units around a fixed origin ----------
  const v0 = ctx.view || { x: ctx.start.x, y: ctx.start.y }
  const ox = Math.round(v0.x / TILE) * TILE, oy = Math.round(v0.y / TILE) * TILE
  const wx = (x) => (x - ox) / U, wz = (y) => -(y - oy) / U
  let w = 1, h = 1
  const K = 2 * U * Math.tan(FOV * Math.PI / 360)
  const mppOf = (d) => d * K / Math.max(h, 1), distOf = (mpp) => mpp * Math.max(h, 1) / K
  const cam = { fx: wx(v0.x), fz: wz(v0.y), yaw: 0, pitch: ctx.fromFlat ? TOP : REST, dist: 100 }, to = { ...cam }

  // ---------- shared models ----------
  const cone4 = new T3.ConeGeometry(1, 1, 4, 1, true).toNonIndexed(), cone6 = new T3.ConeGeometry(1, 1, 6, 1, false).toNonIndexed(), ico = new T3.IcosahedronGeometry(1, 0)
  const trunk = [cone4, LOOK.trunk, mtx([0, .2, 0], [0, 0, 0], [.09, .4, .09])]
  const round = (a, b) => merge([trunk, [ico, a, mtx([0, .56, 0], [.3, .5, 0], [.5, .42, .5]), .004], [ico, b, mtx([.1, .8, -.06], [0, 1.1, .4], [.3, .25, .3]), .004]], kit.rnd, .16)
  const house = (roof) => merge([[G.box(), LOOK.wall, mtx([0, .39, 0], [0, 0, 0], [1, .78, 1.12])], [G.prism(), roof, mtx([0, .78, 0], [0, 0, 0], [1.1, .5, 1.2])]], kit.rnd, .05)
  const geo = {
    tree0: round(LOOK.tree[1], LOOK.tree[0]), tree2: round(LOOK.tree[0], LOOK.tree[2]),
    tree1: merge([trunk, [cone6, LOOK.pine[1], mtx([0, .52, 0], [0, 0, 0], [.42, .66, .42]), .004], [cone6, LOOK.pine[0], mtx([0, .9, 0], [0, .5, 0], [.3, .56, .3]), .004]], kit.rnd, .14),
    ...Object.fromEntries(LOOK.roofs.map((r, i) => ['house' + i, house(r)])),
    shed: merge([[G.box(), LOOK.shed, mtx([0, .2, 0], [0, 0, 0], [1.5, .4, 1])], [G.box(), LOOK.shedRoof, mtx([0, .42, 0], [0, 0, 0], [1.54, .05, 1.04])]], kit.rnd, .04),
    // nave east to west with the tower at the west end, as most old Dutch churches stand
    church: merge([[G.box(), LOOK.wall, mtx([.25, .4, 0], [0, 0, 0], [1.7, .8, .8])], [G.prism(), '#8E9AA3', mtx([.25, .8, 0], [0, 1.5708, 0], [.88, .6, 1.76])], [G.box(), LOOK.wall, mtx([-.85, .85, 0], [0, 0, 0], [.56, 1.7, .56])], [cone4, '#6E7C86', mtx([-.85, 2.25, 0], [0, .7854, 0], [.42, 1.1, .42])]], kit.rnd, .05),
    mill: merge([[new T3.CylinderGeometry(.3, .5, 1.3, 8).toNonIndexed(), '#9A7556', mtx([0, .65, 0])], [new T3.CylinderGeometry(.1, .32, .3, 8).toNonIndexed(), '#5E4A3A', mtx([0, 1.45, 0])],
      ...[0, 1, 2, 3].map((i) => [G.box(), '#FBF6EA', new T3.Matrix4().makeTranslation(0, 1.4, .36).multiply(new T3.Matrix4().makeRotationZ(i * Math.PI / 2 + .5)).multiply(mtx([0, .62, 0], [0, 0, 0], [.2, 1.24, .04]))])], kit.rnd, .05),
  }

  // ---------- one tile ----------
  const built = new Map(), pending = [], buildMs = []
  const C = new T3.Color()
  function buildTile(key, data) {
    const t0 = performance.now(), [tx, ty] = key.split('_').map(Number), gx = tx * TILE, gy = ty * TILE
    const group = new T3.Group(); group.position.set(wx(gx), 0, wz(gy))
    const pos = [], col = [], row = [], offs = [], idx = []
    const poly = (rings, hex, j = 1, rx = 0, rz = 0, rs = 0) => {
      const flat = [], holes = []
      for (let r = 0; r < rings.length; r++) { if (r) holes.push(flat.length / 2); const a = rings[r]; for (let i = 0; i < a.length; i++) flat.push(a[i]) }
      const tri = Earcut.triangulate(flat, holes, 2), base = pos.length / 3
      C.set(hex)
      for (let i = 0; i < flat.length; i += 2) { pos.push(flat[i] * S, 0, -flat[i + 1] * S); col.push(C.r * j, C.g * j, C.b * j); row.push(rx, rz, rs); offs.push(0, 0) }
      for (let i = 0; i < tri.length; i++) idx.push(base + tri[i])
    }
    const ribbon = (p, width, hex) => {
      C.set(hex); const hw = width / U / 2
      for (let i = 0; i + 3 < p.length; i += 2) {
        const ax = p[i] * S, az = -p[i + 1] * S, bx = p[i + 2] * S, bz = -p[i + 3] * S, L = Math.hypot(bx - ax, bz - az) || 1, tx0 = (bx - ax) / L, tz0 = (bz - az) / L, nx = -tz0 * hw, nz = tx0 * hw, ex = tx0 * hw * .6, ez = tz0 * hw * .6, base = pos.length / 3
        pos.push(ax, 0, az, ax, 0, az, bx, 0, bz, bx, 0, bz); offs.push(nx - ex, nz - ez, -nx - ex, -nz - ez, nx + ex, nz + ez, -nx + ex, -nz + ez)
        for (let k = 0; k < 4; k++) { col.push(C.r, C.g, C.b); row.push(0, 0, 0) }
        idx.push(base, base + 1, base + 2, base + 2, base + 1, base + 3)
      }
    }
    const n = TILE / Q
    poly([[0, 0, n, 0, n, n, 0, n]], LOOK.base)
    for (const f of data.cover) poly(f.r, LOOK.cover[f.c])
    for (const f of data.built) poly(f.r, LOOK.built[f.c])
    for (const f of data.fields) { const c = f.c & 15, s = LOOK.rows[c]; if (s && area(f.r[0]) > ROWMIN) { const a = fieldDir(f.r[0]); poly(f.r, LOOK.crop[c], jitter(f.c), -Math.sin(a), -Math.cos(a), s) } else poly(f.r, LOOK.crop[c], jitter(f.c)) }
    for (const f of data.water) poly(f.r, LOOK.water)
    const flatEnd = pos.length
    for (const l of data.ways) ribbon(l.p, LOOK.wayW[l.c], LOOK.way[l.c])
    const wayEnd = offs.length
    for (let k = LOOK.roadW.length - 1; k >= 0; k--) for (const l of data.roads) if (l.c === k) ribbon(l.p, LOOK.roadW[k], LOOK.road[k])
    // rivers keep their width: only roads follow the zoom. Their offsets are baked in.
    for (let i = flatEnd / 3 * 2, v = flatEnd; i < wayEnd; i += 2, v += 3) { pos[v] += offs[i]; pos[v + 2] += offs[i + 1]; offs[i] = offs[i + 1] = 0 }
    const gg = new T3.BufferGeometry()
    gg.setAttribute('position', new T3.Float32BufferAttribute(pos, 3)); gg.setAttribute('color', new T3.Float32BufferAttribute(col, 3)); gg.setAttribute('aRow', new T3.Float32BufferAttribute(row, 3)); gg.setAttribute('aOff', new T3.Float32BufferAttribute(offs, 2)); gg.setIndex(idx)
    const ground = new T3.Mesh(gg, GM); ground.renderOrder = -2; ground.receiveShadow = true; ground.frustumCulled = false; group.add(ground)

    const sc = scatter(data, tx, ty, ctx.avoid(tx, ty))
    const inst = (g, a, pick, base, yk = 1) => {
      const ids = []; for (let i = 0; i < a.length; i += 6) if (pick(a[i + 4])) ids.push(i)
      if (!ids.length) return
      const im = new T3.InstancedMesh(g, M, ids.length), m = im.instanceMatrix.array, big = new Float32Array(ids.length)
      ids.forEach((i, k) => { const s = a[i + 2] * base / U, rot = a[i + 3], cs = Math.cos(rot) * s, sn = Math.sin(rot) * s, o = k * 16
        m[o] = cs; m[o + 2] = -sn; m[o + 5] = s * yk; m[o + 8] = sn; m[o + 10] = cs; m[o + 12] = a[i] / U; m[o + 14] = -a[i + 1] / U; m[o + 15] = 1; big[k] = a[i + 5] })
      g = im.geometry = g.clone(); g.setAttribute('aBig', new T3.InstancedBufferAttribute(big, 1))
      im.customDepthMaterial = DM; im.castShadow = true; im.receiveShadow = false; im.frustumCulled = false; group.add(im)
    }
    for (let i = 0; i < LOOK.roofs.length; i++) inst(geo['house' + i], sc.houses, (k) => k % LOOK.roofs.length === i, HOUSE)
    for (let i = 0; i < 3; i++) inst(geo['tree' + i], sc.trees, (k) => k === i, TREE)
    inst(geo.shed, sc.sheds, () => true, HOUSE)
    // a church or mill that would stand on a marker's plate is left out; it is never moved
    const av = ctx.avoid(tx, ty), mk = (c) => data.marks.filter((p) => p.c === c && !av.some((a) => Math.hypot(a[0] - p.x * Q, a[1] - p.y * Q) < a[2] * 1.3)).flatMap((p) => [p.x * Q, p.y * Q, 1.15, 0, 0, 1])
    inst(geo.church, mk(0), () => true, HOUSE * .85); inst(geo.mill, mk(1), () => true, HOUSE * .5)
    scene.add(group)
    built.set(key, { group, t0: performance.now(), grown: ctx.reduced || ctx.fromFlat && !shown })
    for (const c of group.children) if (c.isInstancedMesh) c.scale.y = built.get(key).grown ? 1 : .001
    buildMs.push(performance.now() - t0); shadowKey = ''; dirty = true
  }
  function dropTile(key) { const t = built.get(key); if (!t) return; scene.remove(t.group); for (const c of t.group.children) { c.geometry.dispose(); if (c.isInstancedMesh) c.dispose() } built.delete(key); shadowKey = ''; dirty = true }

  // ---------- markers: the actors. A pale plate under each one keeps it apart from the land. ----------
  let plots = [], plotQueue = [], selected = null, hovered = null
  const plateG = new T3.CircleGeometry(.62, 28).rotateX(-Math.PI / 2), ringG = new T3.RingGeometry(.62, .7, 36).rotateX(-Math.PI / 2)
  const plateM = new T3.MeshStandardMaterial({ color: LOOK.plate, roughness: 1 }), goM = new T3.MeshBasicMaterial({ color: GO }), selM = new T3.MeshBasicMaterial({ color: PINK })
  function setMarkers() {
    const old = new Map(plots.map((p) => [p.f.id, p]))
    plots = ctx.markers.map((f) => { const o = old.get(f.id); if (o && o.f.lat === f.lat && o.f.lng === f.lng && o.f.kind === f.kind && o.f.highlight === f.highlight) { old.delete(f.id); o.f = f; return o } return { f, x: wx(f.x), z: wz(f.y), g: null } })
    for (const p of old.values()) dropPlot(p)
    dirty = true; wantPlots()
  }
  const dropPlot = (p) => { if (!p.g) return; scene.remove(p.g); p.model.geometry.dispose(); p.g = null; shadowKey = '' }
  function wantPlots() {
    const R = cam.dist * 1.6
    for (const p of plots) { p.d = Math.hypot(p.x - cam.fx, p.z - cam.fz); if (p.g && p.d > R * 1.4) dropPlot(p) }
    plotQueue = plots.filter((p) => !p.g && p.d < R).sort((a, b) => a.d - b.d)
  }
  // a marker at 60 px must read at a glance: one roof, a few big beds or trees, nothing finer
  const BED = { 'self-harvest': ['#5FA84E', '#8FCB6C', '#6FB356'], 'veg-box': ['#6FB356', '#E3B04B', '#5FA84E'], 'community-farm': ['#8FCB6C', '#6FB356'], 'pick-your-own': ['#F08DB0', '#F3C94F', '#B58BD6'] }
  function plotParts(kind, r) {
    const parts = [], tree = (x, z, s, col = LOOK.tree[0]) => parts.push([cone4, LOOK.trunk, mtx([x, .07 * s, z], [0, 0, 0], [.035 * s, .14 * s, .035 * s])], [ico, col, mtx([x, .2 * s, z], [.3, r() * 3, 0], [.15 * s, .13 * s, .15 * s]), .004])
    const home = (x, z, k, roof) => parts.push([G.box(), LOOK.wall, mtx([x, .1 * k, z], [0, 0, 0], [.26 * k, .2 * k, .3 * k])], [G.prism(), roof, mtx([x, .2 * k, z], [0, 0, 0], [.3 * k, .15 * k, .34 * k])])
    if (kind === 'food-forest') { home(-.3, -.26, .7, '#8A6A48'); for (const [x, z, s] of [[.12, -.3, 1.2], [.34, .02, .95], [-.02, .1, 1.35], [-.34, .2, 1], [.2, .34, 1.1]]) tree(x, z, s, LOOK.tree[Math.floor(r() * 3)]); return parts }
    if (kind === 'orchard') { home(-.3, -.3, 1, LOOK.roofs[0]); for (let i = 0; i < 6; i++) tree(-.26 + (i % 3) * .27, .06 + Math.floor(i / 3) * .28, .82, i % 2 ? '#7DBB5E' : '#6AB159'); for (let i = 0; i < 6; i++) parts.push([ico, '#E4573D', mtx([-.2 + (i % 3) * .27, .17, .12 + Math.floor(i / 3) * .28], [0, 0, 0], [.035, .035, .035])]); return parts }
    if (kind === 'food-coop') { // a food collective: a depot with crates, no garden
      parts.push([G.box(), LOOK.wall, mtx([-.08, .13, -.12], [0, 0, 0], [.6, .26, .4])], [G.prism(), '#8E9AA3', mtx([-.08, .26, -.12], [0, 1.5708, 0], [.44, .14, .64])], [G.box(), '#6B5038', mtx([-.08, .08, .085], [0, 0, 0], [.16, .16, .02])])
      for (const [x, z, c] of [[.3, .22, '#E4573D'], [.12, .3, '#6FB356'], [-.08, .26, '#E3B04B'], [.34, .02, '#8FCB6C'], [-.28, .32, '#B58BD6']]) parts.push([G.box(), '#B58A5A', mtx([x, .04, z], [0, r() * .5, 0], [.15, .08, .12])], [G.box(), c, mtx([x, .085, z], [0, 0, 0], [.12, .02, .09])])
      tree(.4, -.3, .9); return parts
    }
    const cols = Object.hasOwn(BED, kind) ? BED[kind] : BED['self-harvest'], barn = kind === 'community-farm'
    home(-.28, -.3, barn ? 1.35 : 1, barn ? '#A94F3C' : LOOK.roofs[0]); tree(.32, -.3, 1.05)
    cols.forEach((c, i) => parts.push([G.box(), '#9B7653', mtx([0, .012, -.02 + i * .2], [0, 0, 0], [.92 - i * .14, .024, .15])], [G.box(), c, mtx([0, .04, -.02 + i * .2], [0, 0, 0], [.86 - i * .14, .04, .1])]))
    if (barn) parts.push([G.box(), '#B9DC94', mtx([0, .012, .4], [0, 0, 0], [.6, .024, .16])])
    return parts
  }
  function buildPlot(p) {
    const r = rng(hash(String(p.f.id))), parts = plotParts(p.f.kind, r)
    const g = new T3.Group(), model = new T3.Mesh(merge(parts, r), M); model.castShadow = true; model.receiveShadow = true; model.rotation.y = (r() - .5) * .3; model.position.y = .012; model.userData.id = p.f.id
    const plate = new T3.Mesh(plateG, plateM)
    plate.position.y = .004; plate.receiveShadow = true; plate.renderOrder = -1
    g.add(plate, model)
    if (p.f.highlight) { const ring = new T3.Mesh(ringG, goM); ring.position.y = .006; ring.renderOrder = -1; g.add(ring) }
    g.position.set(p.x, 0, p.z); g.scale.setScalar(.001); scene.add(g)
    p.g = g; p.model = model; p.t0 = ctx.reduced ? 0 : performance.now(); shadowKey = ''
  }
  const selRing = new T3.Mesh(new T3.RingGeometry(.74, .84, 48).rotateX(-Math.PI / 2), selM); selRing.position.y = .008; selRing.visible = false; selRing.renderOrder = -1; scene.add(selRing)

  // ---------- camera, tiles to ask for, shadows ----------
  let dirty = true, shadowKey = '', needKey = '', needAt = 0, shown = false, SZ = sizes(12)
  const V = new T3.Vector3(), ray = new T3.Raycaster(), ndc = new T3.Vector2(), plane = new T3.Plane(new T3.Vector3(0, 1, 0), 0), hit = new T3.Vector3()
  const project = (x, y, up = 0) => { V.set(wx(x), up, wz(y)).project(camera); return V.z > 1 || V.z < -1 ? null : [(V.x + 1) / 2 * w, (1 - V.y) / 2 * h] }
  const groundAt = (px, py, max = 4) => { ndc.set(px / w * 2 - 1, -(py / h) * 2 + 1); ray.setFromCamera(ndc, camera); if (!ray.ray.intersectPlane(plane, hit)) return null; const d = Math.hypot(hit.x - cam.fx, hit.z - cam.fz); if (d > cam.dist * max) { hit.x = cam.fx + (hit.x - cam.fx) / d * cam.dist * max; hit.z = cam.fz + (hit.z - cam.fz) / d * cam.dist * max } return [hit.x, hit.z] }
  // what the camera at o shows of the ground, as reach from its focus in metres (left, down, right, up): the screen edges cast onto
  // the ground, as far as tiles load (2.2 times the distance); a ray over the horizon counts as that far straight ahead
  const reach = (o) => {
    const keep = { ...cam }; Object.assign(cam, { fx: o.fx, fz: o.fz, dist: o.dist, yaw: o.yaw, pitch: o.pitch }); place()
    const r = [0, 0, 0, 0], ahead = [o.fx - Math.sin(o.yaw) * o.dist * 2.2, o.fz - Math.cos(o.yaw) * o.dist * 2.2]
    for (const [px, py] of [[0, 0], [w / 2, 0], [w, 0], [0, h], [w / 2, h], [w, h], [0, h / 2], [w, h / 2]]) {
      const g = groundAt(px, py, 2.2) || ahead, dx = (g[0] - o.fx) * U, dy = -(g[1] - o.fz) * U
      r[0] = Math.max(r[0], -dx); r[1] = Math.max(r[1], -dy); r[2] = Math.max(r[2], dx); r[3] = Math.max(r[3], dy)
    }
    Object.assign(cam, keep); place()
    return r
  }
  const bound = (o) => { const [x, y] = ctx.bounds(ox + o.fx * U, oy - o.fz * U, reach(o)); o.fx = wx(x); o.fz = wz(y) }
  function place() {
    const cp = Math.cos(cam.pitch)
    camera.position.set(cam.fx + Math.sin(cam.yaw) * cp * cam.dist, Math.sin(cam.pitch) * cam.dist, cam.fz + Math.cos(cam.yaw) * cp * cam.dist)
    camera.up.set(-Math.sin(cam.yaw), 0, -Math.cos(cam.yaw)); if (cam.pitch < 1.45) camera.up.set(0, 1, 0)
    camera.lookAt(cam.fx, 0, cam.fz); camera.updateMatrixWorld()
    far.position.set(cam.fx, -.02, cam.fz)
    scene.fog.near = cam.dist * 1.7; scene.fog.far = cam.dist * 4.2
    const mpp = mppOf(cam.dist); SZ = sizes(mpp)
    uBig.value = SZ.big; uSmall.value = SZ.small; uRoad.value = SZ.road; uRows.value = SZ.rows / U
    const fs = SZ.farm / U
    for (const p of plots) if (p.g && !p.t0) p.g.scale.setScalar(fs)
  }
  function ask(now) {
    if (now < needAt) return
    needAt = now + 120
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const [px, py] of [[0, 0], [w, 0], [0, h], [w, h]]) { const p = groundAt(px, py, 2.2) || [cam.fx, cam.fz]; x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]) }
    const m = 280 / U, list = []
    for (let tx = Math.floor((ox + (x0 - m) * U) / TILE); tx <= Math.floor((ox + (x1 + m) * U) / TILE); tx++) for (let ty = Math.floor((oy - (z1 + m) * U) / TILE); ty <= Math.floor((oy - (z0 - m) * U) / TILE); ty++) list.push([tx, ty, Math.hypot(wx((tx + .5) * TILE) - cam.fx, wz((ty + .5) * TILE) - cam.fz) * U])
    list.sort((a, b) => a[2] - b[2])
    const key = list.map((t) => t[0] + '_' + t[1]).join()
    if (key !== needKey) { needKey = key; ctx.store.need(api, list, 4000) }
    wantPlots()
  }
  function shadows() {
    const key = `${cam.fx.toFixed(1)}|${cam.fz.toFixed(1)}|${cam.dist.toFixed(0)}|${SZ.big.toFixed(2)}|${SZ.small.toFixed(2)}`
    if (key === shadowKey) return
    shadowKey = key
    const s = cam.dist * .62, c = sun.shadow.camera
    sun.target.position.set(cam.fx, 0, cam.fz); sun.position.set(cam.fx + sunDir.x * 300, sunDir.y * 300, cam.fz + sunDir.z * 300); sun.target.updateMatrixWorld()
    c.left = -s; c.right = s; c.top = s; c.bottom = -s; c.near = 20; c.far = 700; c.updateProjectionMatrix()
    renderer.shadowMap.needsUpdate = true
  }

  // ---------- frame: only when something changes ----------
  let user = false, raf = 0, last = 0, dead = false, frames = [], visible = true
  const kick = () => { if (!raf && !dead && visible) raf = requestAnimationFrame(frame) }
  function frame(now) {
    raf = 0
    if (dead) return
    const dt = last ? Math.min(.1, (now - last) / 1000) : .016
    if (last) { frames.push(now - last); if (frames.length > 240) frames.shift() }
    let busy = false
    const k = ctx.reduced ? 1 : 1 - Math.exp(-dt * 9)
    for (const key of ['fx', 'fz', 'dist']) { const d = to[key] - cam[key]; if (Math.abs(d) > 1e-4) { cam[key] += d * k; dirty = busy = true } else cam[key] = to[key] }
    { const d = to.pitch - cam.pitch, kp = ctx.reduced ? 1 : 1 - Math.exp(-dt * 3.2); if (Math.abs(d) > 2e-4) { cam.pitch += d * kp; dirty = busy = true } else cam.pitch = to.pitch }
    { const d = Math.atan2(Math.sin(to.yaw - cam.yaw), Math.cos(to.yaw - cam.yaw)); if (Math.abs(d) > 1e-4) { cam.yaw += d * k; dirty = busy = true } }
    if (dirty) { place(); ask(now) }
    if (pending.length) { pending.sort((a, b) => a.d - b.d); const p = pending.shift(), t = ctx.store.tiles.get(p.key); if (t?.state === 'ready' && !built.has(p.key)) buildTile(p.key, t.data); busy = true }
    else if (plotQueue.length) { buildPlot(plotQueue.shift()); dirty = busy = true }
    for (const t of built.values()) if (!t.grown) { const g = clamp((now - t.t0) / 480, 0, 1), s = Math.max(.001, back(g)); for (const c of t.group.children) if (c.isInstancedMesh) c.scale.y = s; if (g >= 1) t.grown = true; shadowKey = ''; busy = true }
    const fs = SZ.farm / U
    for (const p of plots) if (p.g && p.t0) { const g = clamp((now - p.t0) / 520, 0, 1); p.g.scale.setScalar(Math.max(.001, fs * back(g))); if (g >= 1) p.t0 = 0; shadowKey = ''; busy = true }
    const sel = selected !== null && plots.find((p) => p.f.id === selected && p.g)
    selRing.visible = !!sel; if (sel) { selRing.position.set(sel.x, .008, sel.z); selRing.scale.setScalar(fs) }
    shadows()
    renderer.render(scene, camera)
    if (dirty) { ctx.onView(user); dirty = false }
    if (busy || drag) { last = now; kick() } else { last = 0; user = false }
  }

  // ---------- input: drag moves the land; right button or two fingers turn and tilt ----------
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] }
  const sync = () => { cam.fx = to.fx; cam.fz = to.fz; cam.yaw = to.yaw; cam.pitch = to.pitch; cam.dist = to.dist; place(); dirty = true; kick() }
  const DMIN = () => distOf(MPP_MIN), DMAX = () => distOf(MPP_MAX)
  let drag = null; const fingers = new Map()
  canvas.addEventListener('contextmenu', (e) => e.preventDefault())
  const pair = () => { const [a, b] = [...fingers.values()]; return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), a: Math.atan2(b[1] - a[1], b[0] - a[0]), y: (a[1] + b[1]) / 2 } }
  canvas.addEventListener('pointerdown', (e) => {
    if (ctx.compact()) return
    if (e.pointerType === 'touch') fingers.set(e.pointerId, pos(e))
    const [px, py] = pos(e)
    drag = { x: px, y: py, moved: 0, turn: e.button === 2 || e.ctrlKey || e.shiftKey, grab: groundAt(px, py), two: fingers.size === 2 ? pair() : null }
    try { canvas.setPointerCapture(e.pointerId) } catch { /* fine */ } canvas.classList.add('is-drag'); user = true; kick()
  })
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return
    if (e.pointerType === 'touch') { if (!fingers.has(e.pointerId)) return; fingers.set(e.pointerId, pos(e)) }
    user = true
    if (fingers.size === 2) {
      const p = pair(), o = drag.two || p
      to.dist = clamp(to.dist * o.d / p.d, DMIN(), DMAX()); to.yaw -= Math.atan2(Math.sin(p.a - o.a), Math.cos(p.a - o.a)); to.pitch = clamp(to.pitch + (p.y - o.y) * .005, .62, 1.35)
      drag.two = p; drag.moved = 99; bound(to); sync(); return
    }
    const [px, py] = pos(e), dx = px - drag.x, dy = py - drag.y; drag.x = px; drag.y = py; drag.moved += Math.abs(dx) + Math.abs(dy)
    if (drag.turn) { to.yaw -= dx * .006; to.pitch = clamp(to.pitch + dy * .005, .62, 1.35); bound(to); sync(); return }
    const g = drag.grab && groundAt(px, py)
    if (g) { to.fx += drag.grab[0] - g[0]; to.fz += drag.grab[1] - g[1] }
    bound(to); sync()
  })
  const up = (e, cancel) => {
    fingers.delete(e.pointerId)
    if (!drag) return
    if (drag.moved < 6 && e.button !== 2 && !cancel) {
      const [px, py] = pos(e); ndc.set(px / w * 2 - 1, -(py / h) * 2 + 1); ray.setFromCamera(ndc, camera)
      const hits = ray.intersectObjects(plots.filter((p) => p.g).map((p) => p.model), false)
      ctx.onPick(hits.length ? hits[0].object.userData.id : null)
    }
    if (!fingers.size) { drag = null; canvas.classList.remove('is-drag') } else drag.two = null
    kick()
  }
  canvas.addEventListener('pointerup', (e) => up(e, false)); canvas.addEventListener('pointercancel', (e) => up(e, true))
  canvas.addEventListener('wheel', (e) => {
    if (ctx.compact()) return
    e.preventDefault(); user = true
    const [px, py] = pos(e), before = groundAt(px, py)
    to.dist = clamp(to.dist * Math.exp(clamp(e.deltaY, -80, 80) * (e.ctrlKey ? .012 : .0035)), DMIN(), DMAX())
    const keep = { ...cam }; Object.assign(cam, { fx: to.fx, fz: to.fz, dist: to.dist }); place()
    const after = before && groundAt(px, py)
    if (after) { to.fx += before[0] - after[0]; to.fz += before[1] - after[1] }
    bound(to)
    Object.assign(cam, keep); place(); dirty = true; kick()
  }, { passive: false })

  function resize() { const r = el.getBoundingClientRect(), keep = mppOf(to.dist), first = h === 1; w = Math.max(1, r.width); h = Math.max(1, r.height); renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); if (!first) { to.dist = cam.dist = distOf(keep); bound(to) } dirty = true; kick() }
  const ro = new ResizeObserver(resize); ro.observe(el); resize()
  to.dist = cam.dist = distOf(clamp(v0.mpp || ctx.homeMpp(w, h), MPP_MIN, MPP_MAX))
  bound(to); Object.assign(cam, { fx: to.fx, fz: to.fz })
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; kick() }); io.observe(el)
  const queue = (key) => { const [tx, ty] = key.split('_').map(Number); pending.push({ key, d: Math.hypot(wx((tx + .5) * TILE) - cam.fx, wz((ty + .5) * TILE) - cam.fz) }) }
  const off = ctx.store.on((type, key) => { if (type === 'add') queue(key); else if (type === 'drop') dropTile(key); kick() })
  for (const [key, t] of ctx.store.tiles) if (t.state === 'ready') queue(key)

  const api = {
    kind: '3d', canvas, resize, setMarkers, size: () => [w, h], project,
    setStart() { dirty = true; kick() },
    lift: () => SZ.farm / mppOf(cam.dist) * .62 * Math.sin(cam.pitch), // the far edge of a marker's plate, in pixels above its middle
    markTop: () => HOUSE * .85 * 1.15 * SZ.big * 2.8 / U,
    ready: () => built.size > 0 && !pending.length && !ctx.store.busy() && !plotQueue.length,
    rise() { shown = true; to.pitch = REST; if (ctx.reduced) cam.pitch = REST; dirty = true; kick() },
    view: () => ({ x: ox + cam.fx * U, y: oy - cam.fz * U, mpp: mppOf(cam.dist) }),
    goto(t, animate = true) { to.fx = wx(t.x); to.fz = wz(t.y); if (t.mpp) to.dist = distOf(clamp(t.mpp, MPP_MIN, MPP_MAX)); if (t.home) to.yaw = 0; bound(to); if (!animate || Math.hypot(to.fx - cam.fx, to.fz - cam.fz) > 300) { const p = cam.pitch, tp = to.pitch; sync(); cam.pitch = p; to.pitch = tp; place() } dirty = true; kick() },
    select(id) { selected = id; dirty = true; kick() }, hover(id) { hovered = id },
    zoom(f) { to.dist = clamp(to.dist * f, DMIN(), DMAX()); bound(to); user = true; kick() },
    pan(dx, dy) { const m = mppOf(cam.dist) / U, s = Math.sin(cam.pitch); to.fx += (Math.cos(cam.yaw) * dx + Math.sin(cam.yaw) * dy / s) * m; to.fz += (-Math.sin(cam.yaw) * dx + Math.cos(cam.yaw) * dy / s) * m; bound(to); user = true; kick() },
    stats() { const a = frames.slice().sort((p, q) => p - q), i = renderer.info; let buf = 0; const seen = new Set(); scene.traverse((o) => { const g = o.geometry; if (g && !seen.has(g)) { seen.add(g); for (const k in g.attributes) buf += g.attributes[k].array.byteLength; if (g.index) buf += g.index.array.byteLength } if (o.isInstancedMesh) buf += o.instanceMatrix.array.byteLength }); return { kind: '3d', bufMB: buf / 1048576, frame: a.length ? a.reduce((p, q) => p + q, 0) / a.length : 0, p95: a.length ? a[Math.floor(a.length * .95)] : 0, tris: i.render.triangles, calls: i.render.calls, geos: i.memory.geometries, built: built.size, pending: pending.length + plotQueue.length, plots: plots.filter((p) => p.g).length, buildMs: buildMs.length ? buildMs.reduce((p, q) => p + q, 0) / buildMs.length : 0, buildMax: Math.max(0, ...buildMs) } },
    resetStats() { frames = [] },
    destroy() { dead = true; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); off(); for (const key of [...built.keys()]) dropTile(key); for (const p of plots) dropPlot(p); for (const g of Object.values(geo)) g.dispose(); renderer.dispose(); renderer.forceContextLoss?.(); canvas.remove() },
  }
  setMarkers(); place(); kick()
  return api
}
