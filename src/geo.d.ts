// Types for geo.js: Dutch grid (RD) maths, the tile grid and the OW2 tile format.

// metres, one tile is 5 x 5 km on the RD grid
export declare const TILE: number
// tile coordinates are whole steps of 4 metres
export declare const Q: number

// WGS84 to RD (EPSG:28992) and back, good to about a metre inside the Netherlands
export declare function toRD(lat: number, lng: number): [x: number, y: number]
export declare function fromRD(x: number, y: number): [lat: number, lng: number]

export declare function tileKey(tx: number, ty: number): string
export declare function tileOf(x: number, y: number): [tx: number, ty: number]

// class names, by class index: crop groups of the fields, then the classes of the other layers
export declare const CROPS: string[]
export declare const COVER: string[]
export declare const BUILT: string[]
export declare const WAYS: string[]
export declare const ROADS: string[]
export declare const PLACES: string[]
// metres: how far a place of each PLACES class makes its surroundings a town
export declare const REACH: number[]
export declare const MARKS: string[]
export declare const LAYERS: string[]

// A flat list [x, y, x, y, ...] in 4 m steps from the tile's south-west corner.
export type TileRing = ArrayLike<number>
export type TilePoly<R extends TileRing = TileRing> = { c: number, r: R[] }
export type TileLine<R extends TileRing = TileRing> = { c: number, p: R }
export type TilePlace = { c: number, x: number, y: number, n: string }
export type TilePoint = { c: number, x: number, y: number }

export type TileLayers<R extends TileRing = TileRing> = {
  cover: TilePoly<R>[]
  built: TilePoly<R>[]
  fields: TilePoly<R>[]
  water: TilePoly<R>[]
  ways: TileLine<R>[]
  roads: TileLine<R>[]
  places: TilePlace[]
  hubs: TilePoint[]
  marks: TilePoint[]
}

// A missing layer is written as empty.
export declare function encodeTile(t: Partial<TileLayers>): Uint8Array
// Throws on bytes that are not an OW2 tile. Points come back as Int16Array.
export declare function decodeTile(buf: ArrayBufferLike | ArrayLike<number>): TileLayers<Int16Array>
