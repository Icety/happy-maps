// The model kit of the 3D land: seeded random, geometry helpers, one material and the season palettes.
// Modelling approach (merged flat-shaded geometry with per-triangle colour jitter, grow-in, sway)
// comes from Thomas' "Demo Voedseltuin in 3D".
import * as T3 from 'three'

// ---------- seeded random ----------
export const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return h >>> 0 }
export const rng = (seed) => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }

// ---------- geometry kit ----------
const cache = new Map()
const memo = (key, make) => { let g = cache.get(key); if (!g) { g = make(); if (g.index) g = g.toNonIndexed(); cache.set(key, g) } return g }
const prismGeo = () => {
  const g = new T3.BufferGeometry()
  const a = [-.5, 0, .5], b = [.5, 0, .5], c = [0, 1, .5], d = [-.5, 0, -.5], e = [.5, 0, -.5], f = [0, 1, -.5]
  g.setAttribute('position', new T3.Float32BufferAttribute([a, b, c, e, d, f, a, c, f, a, f, d, b, e, f, b, f, c].flat(), 3))
  return g
}
export const G = {
  box: () => memo('box', () => new T3.BoxGeometry(1, 1, 1)),
  ico: (d = 0) => memo('ico' + d, () => new T3.IcosahedronGeometry(1, d)),
  cyl: (rt = 1, s = 6) => memo(`cyl${rt}_${s}`, () => new T3.CylinderGeometry(rt, 1, 1, s)),
  cone: (s = 5) => memo('cone' + s, () => new T3.ConeGeometry(1, 1, s)),
  prism: () => memo('prism', prismGeo),
  tunnel: () => memo('tunnel', () => new T3.CylinderGeometry(1, 1, 1, 8, 1, false, -Math.PI / 2, Math.PI).rotateX(Math.PI / 2)),
  disc: (s = 14) => memo('disc' + s, () => new T3.CircleGeometry(1, s).rotateX(-Math.PI / 2)),
}
const _p = new T3.Vector3(), _q = new T3.Quaternion(), _e = new T3.Euler(), _s = new T3.Vector3()
export const mtx = (p = [0, 0, 0], r = [0, 0, 0], s = 1) => {
  _p.set(p[0], p[1], p[2]); _q.setFromEuler(_e.set(r[0], r[1], r[2]))
  typeof s === 'number' ? _s.set(s, s, s) : _s.set(s[0], s[1], s[2])
  return new T3.Matrix4().compose(_p, _q, _s)
}
const rotY = (a) => new T3.Matrix4().makeRotationY(a)

// parts: [geometry, colour | null, matrix, sway = 0, glow = 0]. colour null = the geometry brings its own.
export function merge(parts, rnd = Math.random, jitter = .09) {
  let n = 0
  for (const p of parts) n += p[0].attributes.position.count
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), sw = new Float32Array(n), gl = new Float32Array(n)
  const c = new T3.Color(), v = new T3.Vector3()
  let o = 0
  for (const [geo, hex, m, sway = 0, glow = 0] of parts) {
    const a = geo.attributes.position.array, own = hex === null
    const oc = own && geo.attributes.color.array, os = own && geo.attributes.aSway.array, og = own && geo.attributes.aGlow.array
    if (!own) c.set(hex)
    for (let i = 0; i < a.length; i += 9) {
      const j = own ? 1 : 1 + (rnd() - .5) * jitter
      for (let k = 0; k < 9; k += 3) {
        v.set(a[i + k], a[i + k + 1], a[i + k + 2]); if (m) v.applyMatrix4(m)
        const t = o * 3, s = (i + k) / 3
        pos[t] = v.x; pos[t + 1] = v.y; pos[t + 2] = v.z
        if (own) { col[t] = oc[i + k]; col[t + 1] = oc[i + k + 1]; col[t + 2] = oc[i + k + 2]; sw[o] = os[s]; gl[o] = og[s] }
        else { col[t] = c.r * j; col[t + 1] = c.g * j; col[t + 2] = c.b * j; sw[o] = sway * Math.max(0, v.y); gl[o] = glow }
        o++
      }
    }
  }
  const out = new T3.BufferGeometry()
  out.setAttribute('position', new T3.BufferAttribute(pos, 3))
  out.setAttribute('color', new T3.BufferAttribute(col, 3))
  out.setAttribute('aSway', new T3.BufferAttribute(sw, 1))
  out.setAttribute('aGlow', new T3.BufferAttribute(gl, 1))
  out.computeVertexNormals()
  return out
}

// One material for everything: vertex colours, flat shading, wind in the vertex shader, lit windows through aGlow.
export function landMaterial(uTime) {
  const m = new T3.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: .9, metalness: 0 })
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uTime
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;attribute float aSway;attribute float aGlow;varying float vGlow;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vGlow = aGlow;
        #ifdef USE_INSTANCING
          float ph = instanceMatrix[3].x * 1.7 + instanceMatrix[3].z * 1.3;
        #else
          float ph = modelMatrix[3].x * 1.7 + modelMatrix[3].z * 1.3;
        #endif
        float wv = uTime * 1.25 + ph + position.x * 1.9 + position.z * 1.4;
        transformed.x += sin(wv) * aSway;
        transformed.z += cos(wv * .8) * aSway * .6;`)
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vColor.rgb * vGlow;')
  }
  return m
}

// ---------- season palettes ----------
export const PAL = {
  winter: {
    skyTop: '#A9CDEA', skyMid: '#F8ECE4', skyHor: '#FFDCC4', fog: '#EEE6DA', sun: '#FFDDBE', sunDisc: '#FFE3B0', hemiSky: '#E4EEFF', hemiGround: '#B4B79A',
    sunInt: 4.3, hemiInt: 1.75, grass: ['#B7D39C', '#A9C98F', '#C3DBA8', '#9FC088', '#B0CE96'], field: ['#9C846A', '#AB9273', '#DCC88E', '#8FA872'],
    water: '#A9C7DA', ditch: '#A8C2CF', town: '#D2D2BE', forest: '#86A077', road: '#C9C4BC',
    leaf: ['#5F8F5A', '#6C9A62', '#547F52'], pine: ['#3F6B4E', '#4A7757', '#365F46'], soil: '#6B5140', plotGrass: '#B4D49A', path: '#DCC79A',
  },
  summer: {
    skyTop: '#6DB6E8', skyMid: '#E4F1F2', skyHor: '#FFE9C8', fog: '#E9E6D2', sun: '#FFD9A6', sunDisc: '#FFE9B8', hemiSky: '#DCEBFF', hemiGround: '#7C9A5C',
    sunInt: 3.4, hemiInt: 2.5, grass: ['#86BE62', '#7AB35B', '#93C96D', '#70A955', '#8CC268'], field: ['#E3C968', '#8A6A4C', '#D9BD5C', '#9CCB5A'],
    water: '#8FC3E0', ditch: '#7FB4D2', town: '#DDD3C0', forest: '#5C9750', road: '#CFC8BA',
    leaf: ['#4F9247', '#5FA552', '#437F3E'], pine: ['#2F6B41', '#3A7A4B', '#2A5F3A'], soil: '#5E4230', plotGrass: '#8CC66A', path: '#D9BE86',
  },
}

// ---------- plants and props, in garden units (the demo's scale) ----------
const WOOD = '#B98A55', BARK = '#7A5536'
function plantKit(pal, winter, rnd) {
  const m = (parts) => merge(parts, rnd)
  const ico = (r, c, p, rot = [0, 0, 0], s = [1, 1, 1], d = 0, sw = 0) => [G.ico(d), c, mtx(p, rot, [r * s[0], r * s[1], r * s[2]]), sw]
  const cyl = (rt, rb, h, c, p, rot = [0, 0, 0], seg = 6, sw = 0) => [G.cyl(+(rt / rb).toFixed(2), seg), c, mtx(p, rot, [rb, h, rb]), sw]
  const cone = (r, h, c, p, rot = [0, 0, 0], seg = 5, sw = 0) => [G.cone(seg), c, mtx(p, rot, [r, h, r]), sw]
  const P = {}
  const S = .05 // sway per unit of height
  P.lettuce = m([ico(.3, '#9CCB5A', [0, .16, 0], [0, 0, 0], [1, .55, 1], 0, S), ico(.2, '#B7DB6E', [0, .27, 0], [.3, .5, 0], [1, .6, 1], 0, S), ico(.17, '#86BC4B', [.2, .12, .05], [0, 0, .5], [1, .5, 1], 0, S), ico(.17, '#86BC4B', [-.18, .12, -.1], [0, 0, -.5], [1, .5, 1], 0, S)])
  { const parts = [ico(.26, winter ? '#C9B7D6' : '#B4DBBE', [0, .25, 0], [0, 0, 0], [1, 1, 1], 1)]
    for (let i = 0; i < 6; i++) parts.push([G.ico(0), winter ? '#6E7FA0' : '#5E9E7A', rotY(i * 1.047).multiply(mtx([.25, .17, 0], [0, 0, .6], [.26, .057, .195]))])
    P.cabbage = m(parts) }
  { const parts = [cyl(.07, .05, .1, '#F08A2B', [0, .04, 0])]
    for (let i = 0; i < 6; i++) parts.push([G.cone(4), i % 2 ? '#4FA245' : '#5DB24E', rotY(i * 1.047).multiply(mtx([.07, .3, 0], [0, 0, -.42], [.05, .5, .05])), S * 2.4])
    P.carrot = m(parts) }
  P.pumpkin = m([ico(.36, '#EE8A1F', [0, .26, 0], [0, 0, 0], [1, .72, 1], 1), cyl(.04, .06, .16, '#5B7B2F', [0, .56, 0], [0, 0, 0], 5), ico(.24, '#4E8F3A', [.46, .07, .1], [0, .4, 0], [1, .12, .8]), ico(.22, '#58993F', [-.36, .07, .34], [0, 1.2, 0], [1, .12, .8])])
  { const H = mtx([0, 1.95, .1], [1.25, 0, 0])
    const parts = [cyl(.035, .05, 1.9, '#4F8F3A', [0, .95, 0], [0, 0, 0], 5, S), ico(.2, '#5DA244', [.2, .85, 0], [0, 0, .5], [1, .15, .6], 0, S), ico(.2, '#4F8F3A', [-.2, 1.2, 0], [0, 0, -.5], [1, .15, .6], 0, S), [G.cyl(1, 10), '#5A3A1C', H.clone().multiply(mtx([0, 0, 0], [0, 0, 0], [.2, .08, .2])), S]]
    for (let i = 0; i < 12; i++) parts.push([G.cone(4), i % 2 ? '#F7C21B' : '#F9D23F', H.clone().multiply(rotY(i * .5236)).multiply(mtx([.29, 0, 0], [0, 0, -Math.PI / 2], [.075, .24, .075])), S])
    P.sunflower = m(parts) }
  { const parts = [[G.box(), WOOD, mtx([0, .75, 0], [0, 0, 0], [.05, 1.5, .05])], ico(.32, '#3F8F42', [0, .5, 0], [0, 0, 0], [1, 1, 1], 0, S * .5), ico(.27, '#4A9B4A', [.1, .85, .05], [0, 0, 0], [1, 1, 1], 0, S * .5), ico(.2, '#3F8F42', [-.08, 1.15, 0], [0, 0, 0], [1, 1, 1], 0, S * .5)]
    for (const p of [[.3, .5, .1], [-.22, .62, .2], [.18, .95, .22], [-.2, 1.0, -.12], [.05, .4, .3], [.28, .8, -.14]]) parts.push(ico(.085, '#E0362B', p, [0, 0, 0], [1, 1, 1], 0, S * .5))
    P.tomato = m(parts) }
  // winter crops
  { const parts = [cyl(.04, .06, .5, '#8FA27A', [0, .25, 0], [0, 0, 0], 5, S)]
    for (let i = 0; i < 5; i++) parts.push([G.ico(0), i % 2 ? '#3E6B5A' : '#4B7A63', rotY(i * 1.26).multiply(mtx([.17, .55 + (i % 3) * .08, 0], [0, 0, .9], [.2, .07, .13])), S])
    P.kale = m(parts) }
  { const parts = [cyl(.045, .05, .3, '#EDEBD8', [0, .15, 0], [0, 0, 0], 5)]
    for (let i = 0; i < 5; i++) parts.push([G.cone(3), i % 2 ? '#5E8F84' : '#6B9C8C', mtx([(i - 2) * .05, .5, 0], [0, 0, -(i - 2) * .32], [.04, .55, .1]), S * 1.6])
    P.leek = m(parts) }
  P.mulch = m([[G.box(), '#D9C48E', mtx([0, .03, 0], [0, 0, 0], [.5, .06, .44])], ico(.07, '#8FAE73', [.1, .08, .05], [0, 0, 0], [1, .6, 1])])
  P.greenManure = m([cone(.09, .3, '#86A86C', [0, .15, 0], [0, 0, 0], 4, S * 2), cone(.07, .24, '#94B478', [.12, .12, .06], [0, 0, -.3], 4, S * 2), cone(.07, .22, '#7B9C64', [-.1, .11, -.05], [0, 0, .35], 4, S * 2)])
  P.flower = (col) => m([cyl(.015, .02, .5, '#5DA244', [0, .25, 0], [0, 0, 0], 3, S * 2), ico(.11, col, [0, .54, 0], [0, 0, 0], [1, .6, 1], 0, S * 2), [G.cone(3), '#F7C21B', mtx([0, .62, 0], [0, 0, 0], [.05, .06, .05]), S * 2]])
  P.flowers = ['#F3F0E6', '#E87FA7', '#B79BE0', '#F29F3A', '#E4572E', '#F7C21B'].map(P.flower)
  P.seedhead = (col) => m([cyl(.012, .016, .55, '#B79E6E', [0, .27, 0], [0, 0, 0], 3, S * 2), ico(.07, col, [0, .58, 0], [0, 0, 0], [1, .8, 1], 0, S * 2)])
  P.seedheads = ['#C9A562', '#A8734A', '#D8C59A', '#8C6A4E'].map(P.seedhead)
  P.tuft = m([cone(.07, .42, pal.leaf[1], [0, .2, 0], [0, 0, 0], 4, S * 2), cone(.06, .34, pal.leaf[0], [.09, .16, .03], [0, 0, -.35], 4, S * 2), cone(.06, .3, pal.leaf[2], [-.08, .14, -.04], [0, 0, .4], 4, S * 2)])
  P.shrub = (c1, c2, berries) => { const parts = [ico(.42, c1, [0, .36, 0], [0, 0, 0], [1, .85, 1], 0, .01), ico(.3, c2, [.3, .3, .1], [0, 0, 0], [1, .8, 1], 0, .01), ico(.28, c1, [-.28, .26, -.1], [0, 0, 0], [1, .8, 1], 0, .01)]
    if (berries) for (let i = 0; i < 7; i++) { const a = rnd() * 6.28; parts.push(ico(.06, berries, [Math.cos(a) * .36, .3 + rnd() * .35, Math.sin(a) * .36], [0, 0, 0], [1, 1, 1], 1)) }
    return m(parts) }
  // trees: leafy in summer, bare branches with a few leaves left in winter
  P.tree = (kind) => {
    const parts = [cyl(.18, .28, 1.7, BARK, [0, .85, 0])]
    if (!winter) {
      parts.push(ico(1.15, pal.leaf[0], [0, 2.5, 0], [0, 0, 0], [1, 1, 1], 1, .012), ico(.82, pal.leaf[1], [.65, 3.0, .2], [0, 0, 0], [1, 1, 1], 1, .012), ico(.78, pal.leaf[2], [-.62, 2.85, -.2], [0, 0, 0], [1, 1, 1], 1, .012))
      if (kind === 'apple') for (let i = 0; i < 12; i++) { const a = rnd() * 6.28, b = -.4 + rnd() * 1.3; parts.push(ico(.09, '#D8372B', [Math.cos(a) * Math.cos(b) * 1.15, 2.5 + Math.sin(b) * 1.1, Math.sin(a) * Math.cos(b) * 1.15], [0, 0, 0], [1, 1, 1], 1)) }
    } else {
      const n = 7
      for (let i = 0; i < n; i++) {
        const a = i / n * 6.28 + rnd(), tilt = .5 + rnd() * .5, len = 1.3 + rnd() * .7, base = 1.5 + rnd() * .4
        const M = rotY(a).multiply(mtx([0, base, 0], [0, 0, -tilt]))
        parts.push([G.cyl(.4, 5), '#8A6A4E', M.clone().multiply(mtx([0, len / 2, 0], [0, 0, 0], [.09, len, .09])), .006])
        for (let j = 0; j < 2; j++) parts.push([G.cyl(.3, 4), '#9A7B5E', M.clone().multiply(mtx([0, len * (.55 + j * .3), 0], [rnd() - .5, rnd() * 3, .8])).multiply(mtx([0, .35, 0], [0, 0, 0], [.045, .7, .045])), .008])
        if (kind === 'apple' && i % 2) parts.push([G.ico(1), '#C8452F', M.clone().multiply(mtx([.08, len * .8, 0], [0, 0, 0], .08))])
        if (kind === 'oak') parts.push([G.ico(0), '#B8793F', M.clone().multiply(mtx([0, len * .9, 0], [0, 0, 0], [.34, .22, .34])), .01])
      }
      parts.push(cyl(.07, .15, 1.6, '#8A6A4E', [0, 2.3, 0], [0, 0, 0], 5, .004))
    }
    return m(parts)
  }
  P.treeLow = winter
    ? m([cyl(.16, .26, 2.0, BARK, [0, 1, 0], [0, 0, 0], 4), ...[0, 1, 2, 3, 4].map((i) => [G.cyl(.3, 3), i % 2 ? '#8A6A4E' : '#9A7B5E', rotY(i * 1.3 + rnd()).multiply(mtx([0, 1.6 + (i % 3) * .25, 0], [0, 0, -.55 - rnd() * .4])).multiply(mtx([0, .8, 0], [0, 0, 0], [.07, 1.6, .07])), .006])])
    : m([cyl(.18, .28, 1.7, BARK, [0, .85, 0], [0, 0, 0], 4), ico(1.15, pal.leaf[0], [0, 2.5, 0], [0, 0, 0], [1, 1, 1], 0, .012), ico(.85, pal.leaf[1], [.6, 3.0, .2], [0, 0, 0], [1, 1, 1], 0, .012)])
  P.pineLow = m([cyl(.12, .18, .9, '#6B4B32', [0, .45, 0], [0, 0, 0], 3), cone(1.0, 2.1, pal.pine[0], [0, 1.75, 0], [0, 0, 0], 5, .008), cone(.62, 1.7, pal.pine[1], [0, 3.0, 0], [0, .6, 0], 5, .008)])
  P.pine = m([cyl(.12, .18, .9, '#6B4B32', [0, .45, 0], [0, 0, 0], 5), cone(1.0, 1.8, pal.pine[0], [0, 1.6, 0], [0, 0, 0], 6, .008), cone(.78, 1.5, pal.pine[1], [0, 2.5, 0], [0, .5, 0], 6, .008), cone(.5, 1.2, pal.pine[2], [0, 3.3, 0], [0, 1, 0], 6, .008)])
  { // pollard willow, the tree of the polder
    const parts = [cyl(.26, .3, 1.5, '#7B6652', [0, .75, 0], [0, 0, 0], 6), ico(.38, '#6F5B49', [0, 1.6, 0], [0, 0, 0], [1, .8, 1])]
    for (let i = 0; i < 9; i++) { const a = i / 9 * 6.28 + rnd() * .4, t = .25 + rnd() * .7
      parts.push([G.cone(3), winter ? (i % 3 ? '#C98A4B' : '#B5733C') : (i % 2 ? '#8DBF63' : '#7AB058'), rotY(a).multiply(mtx([0, 1.7, 0], [0, 0, -t])).multiply(mtx([0, .65, 0], [0, 0, 0], [winter ? .035 : .12, 1.3, winter ? .035 : .12])), .02]) }
    P.willow = m(parts) }
  P.poplar = m([cyl(.14, .2, 1.4, '#6B4B32', [0, .7, 0], [0, 0, 0], 5), winter ? cyl(.03, .1, 5, '#8A6A4E', [0, 3.6, 0], [0, 0, 0], 5, .004) : cone(.8, 5.6, pal.pine[1], [0, 3.9, 0], [0, 0, 0], 6, .008),
    ...(winter ? [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [G.cyl(.3, 4), '#9A7B5E', rotY(i * 2.4).multiply(mtx([0, 1.6 + i * .5, 0], [0, 0, -.35])).multiply(mtx([0, .7 - i * .05, 0], [0, 0, 0], [.04, 1.4 - i * .1, .04])), .008]) : [])])
  return P
}

// ---------- for the tile engine: the material and the seeded random the land is built with ----------
// plantKit runs in full although the land uses none of its plants: every model it merges draws from rnd,
// and the land's colour jitter continues that same sequence.
export function makeKit({ season = 'winter' } = {}) {
  const winter = season === 'winter', pal = PAL[season], rnd = rng(20261202), uTime = { value: 0 }
  const P = plantKit(pal, winter, rnd)
  P.trees = { apple: P.tree('apple'), plain: P.tree('plain'), oak: P.tree('oak'), willow: P.willow, poplar: P.poplar }
  P.shrubs = [P.shrub(pal.pine[1], pal.pine[0], winter ? '#C8452F' : null), P.shrub(winter ? '#9C7A56' : pal.leaf[1], winter ? '#8A6A4E' : pal.leaf[0], winter ? '#D8372B' : '#7A3B8F'), P.shrub(pal.leaf[0], pal.leaf[2], null)]
  return { pal, winter, rnd, uTime, P, material: landMaterial(uTime) }
}
