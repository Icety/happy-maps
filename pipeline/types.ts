// Types of the tile cutter. Every coordinate in a CutInput is in RD metres (EPSG:28992);
// every coordinate in a Tile is in 4 m steps from the tile's south-west corner (the OW2
// tile format of src/geo.js).

// A flat list [x, y, x, y, ...]; a ring never repeats its first point at the end.
export type Ring = number[]

export type PolyLayer = 'cover' | 'built' | 'water'
export type LineLayer = 'ways' | 'roads'

// One BRP parcel: c is the crop index in CROPS (0..12) of src/geo.js.
export type Field = { id: string, c: number, r: Ring }

// An OSM polygon: the outer ring first, then its holes.
export type OsmPoly = { layer: PolyLayer, c: number, r: Ring[] }
export type OsmLine = { layer: LineLayer, c: number, p: Ring }

// c is the index in PLACES (city, town, village, suburb); n is the name.
export type Place = { c: number, x: number, y: number, n: string }

// A place centre (already moved onto its church), with the class of its place.
export type Hub = { c: number, x: number, y: number }

// A church (0) or windmill (1), already thinned over the whole country.
export type Mark = { c: number, x: number, y: number }

export type CutInput = {
  fields: Field[]
  polys: OsmPoly[]
  lines: OsmLine[]
  places: Place[]
  hubs: Hub[]
  marks: Mark[]
}

export type TilePoly = { c: number, r: Ring[] }
export type TileLine = { c: number, p: Ring }
export type TilePoint = { c: number, x: number, y: number }

// The object src/geo.js encodeTile turns into an OW2 tile.
export type Tile = {
  cover: TilePoly[]
  built: TilePoly[]
  fields: TilePoly[]
  water: TilePoly[]
  ways: TileLine[]
  roads: TileLine[]
  places: Place[]
  hubs: TilePoint[]
  marks: TilePoint[]
}
