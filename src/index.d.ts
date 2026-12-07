// Types for happy-maps (src/index.js).

export type MapMode = '3d' | 'flat'

// The tile index of one cut, written by the pipeline as <cut>/index.json.
// extent is the tile range [tx0, ty0, tx1, ty1] on the 5 km RD grid; bits (base64) holds one bit per tile of it,
// row by row from ty0, bit tx - tx0 of a row, the lowest bit of a byte first.
export type TileIndex = {
  cut: string
  year: number
  extent: [tx0: number, ty0: number, tx1: number, ty1: number]
  bits: string
}

export type MapTiles = {
  // folder of the cut, absolute or relative to the page; tiles are fetched as <url>/<tx>_<ty>.owt
  url: string
  index: TileIndex
}

// Kinds with their own model on the map. Any other string draws as 'self-harvest'.
export type MarkerKind =
  | 'self-harvest'
  | 'veg-box'
  | 'community-farm'
  | 'pick-your-own'
  | 'food-forest'
  | 'orchard'
  | 'food-coop'
  | (string & {})

export type Marker = {
  id: string
  lat: number
  lng: number
  name: string
  kind: MarkerKind
  // the pill text when the marker is not chosen, e.g. "12 min"; the name when left out
  badge?: string
  // nearest first: lower comes first. Without it, the distance from the start. Give it to all markers or to none.
  rank?: number
  // a ring and a check mark; highlighted markers in view always get a label
  highlight?: boolean
  // the accessible name of the marker; strings.marker (or strings.markerNoBadge) when left out
  ariaLabel?: string
  // hidden markers are not drawn, but houses and trees keep clear of them
  hidden?: boolean
}

export type MapStart = {
  lat: number
  lng: number
  label: string
}

export type MapMoved = {
  lat: number
  lng: number
  away: boolean
}

// Every text the map shows or reads out, as plain strings: src/locales/en.json has them all.
// credit and creditShort are HTML. {year} is the BRP year of the cut; {name} and {badge} come from the marker.
export type MapStrings = {
  map: string
  zoomIn: string
  zoomOut: string
  home: string
  loadError: string
  // has {year}
  credit: string
  creditShort: string
  // the accessible name of a marker with a badge, has {name} and {badge}
  marker: string
  // the accessible name of a marker without a badge, has {name}
  markerNoBadge: string
  // reasons passed to onMode when the map stays or goes flat
  noWebGL: string
  saveData: string
  slowNetwork: string
  reducedMotion: string
  lightDevice: string
  slow3d: string
  failed3d: string
}

export type MapOptions = {
  tiles: MapTiles
  markers: Marker[]
  start: MapStart
  // English by default; pass nl, or nl or en with some keys of your own
  strings?: Partial<MapStrings>
  // a low strip without controls or dragging
  compact?: boolean
  // start flat and stay flat
  mode?: 'flat'
  // the first view on narrow screens and in compact mode leaves out markers ranked above this
  maxRank?: number
  // elements of the page that labels must stay out from under
  keepOut?: () => (Element | null | undefined)[]
  onSelect?: (id: string | null) => void
  onHover?: (id: string | null) => void
  onMoved?: (moved: MapMoved) => void
  onMode?: (mode: MapMode, reason: string) => void
}

// The camera of the map in view, in RD metres and metres per CSS pixel. For tests and debugging.
export type MapView = {
  readonly kind: '2d' | '3d'
  view: () => { x: number, y: number, mpp: number }
}

export type MapStats = {
  t0: number
  first: number
  bytes: number
  files: number
  three: number
  mode: MapMode
  busy: number
  tiles: number
  kind?: '2d' | '3d'
  bufMB?: number
  frame?: number
  p95?: number
}

export type HappyMap = {
  readonly mode: MapMode
  setMarkers: (markers: Marker[]) => void
  setStart: (start: MapStart) => void
  select: (id: string | null) => void
  hover: (id: string | null) => void
  setCompact: (compact: boolean) => void
  setMode: (mode: MapMode) => void
  fit: (ids?: string[]) => void
  resize: () => void
  destroy: () => void
  stats: () => MapStats
  view: () => MapView | null
}

// Resolves once the flat map is painted (or after 5 s); 3D follows when the device can take it.
export declare function mountMap(el: HTMLElement, opts: MapOptions): Promise<HappyMap>

// true when the cut has a tile at this place
export declare function covers(index: TileIndex, lat: number, lng: number): boolean

// every text in English (the default) and in Dutch: src/locales/en.json and nl.json
export declare const en: MapStrings
export declare const nl: MapStrings
