// One look for the 3D land and the flat map: fresh summer greens, white roads, clear water.
// Order of the crop colours follows CROPS in geo.js: grass maize potato grain beet vegetable flower fruit nature fallow arable ditch trees
export const LOOK = {
  base: '#A8D08A', far: '#ABD28E', water: '#62AEE8',
  crop: ['#B1D693', '#A0CB85', '#A6CE8A', '#D9DDAA', '#AAD08D', '#9DCB8D', '#EACBD2', '#A8D08C', '#A4CD8A', '#D0D7AE', '#BCD69B', '#62AEE8', '#8EC47A'],
  rows: [0, .15, .13, .11, .13, .15, .11, .13, 0, 0, .12, 0, 0], // how dark the crop rows are drawn, 0 = none
  cover: ['#93C67F', '#EDE4C2', '#CDBDD6', '#A3D0A8', '#A1D08A'], // wood sand heath wetland park
  built: ['#D6E3C0', '#D5DBCB'], // residential industrial
  way: ['#62AEE8', '#62AEE8'], wayW: [70, 34],
  road: ['#FFFFFF', '#FFFFFF', '#FFFFFF', '#FFFFFF', '#9AA59A'], roadW: [44, 32, 24, 17, 8], // metres at the far zoom; drawn wide on purpose
  wall: '#FBF6EA', roofs: ['#E27C5E', '#D98C6C', '#CB6F56', '#E9A27F', '#9FAAB0'], shed: '#EEF0EA', shedRoof: '#C9D0CE',
  tree: ['#58A44C', '#478F42', '#6AB159'], pine: ['#3D8850', '#327848'], trunk: '#8A6A48',
  plate: '#F6F2DC',
}
export const jitter = (c) => .986 + (c >> 4) / 15 * .028
export const ROWMIN = 90000 // square metres: only big fields show their crop rows
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
export const ease = (k) => k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }

// Everything that stands is a map symbol: its size follows the zoom, so a town stays a few big houses from far
// and becomes more, smaller houses when you come closer. mpp = metres per screen pixel.
export const sizes = (mpp) => ({
  big: clamp(mpp / 8, 1, 1.9),          // scale of the objects that are there at every zoom
  small: smooth(11.5, 8, mpp),            // scale of the ones in between: they grow in below 11 m per pixel
  road: clamp(mpp / 13, .42, 1.15),       // road width factor
  farm: clamp(mpp * 62, 280, 860),        // metres: a farm is about 62 px wide
  rows: 24 * Math.pow(2, Math.round(Math.log2(clamp(mpp / 4.5, 1, 8)))), // crop row distance in metres
})
export const HOUSE = 150, TREE = 165 // metres: width of a house and of a tree crown at scale 1
