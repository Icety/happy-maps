# Cutting tiles: `happy-maps cut`

The pipeline cuts the map's OW2 tiles: 5 x 5 km squares of the Dutch RD grid
(EPSG:28992), each a small binary file with fields, woods, water, built-up land,
roads, rail, place names, churches and windmills. The format is documented in
`src/geo.js` (`encodeTile` / `decodeTile`). Netherlands only.

Requires [Bun](https://bun.sh) 1.4 or newer.

To download a ready-made cut instead, use `happy-maps fetch nl`; see [tiles/README.md](../tiles/README.md).

```sh
happy-maps cut nl                                   # the whole country
happy-maps cut utrecht                              # one province (case and accents free: "noord holland", fryslan)
happy-maps cut 130000,445000,150000,465000          # an RD bbox x0,y0,x1,y1 in metres
happy-maps cut nl --out public/tiles                # choose the output folder (default ./tiles)
happy-maps cut nl --cut brp2025-spring              # choose the cut id
happy-maps --help
```

## Output

A cut is written to `<out>/<cut>/`:

| file | what |
|---|---|
| `<tx>_<ty>.owt` | one gzipped OW2 tile per 5 km square; `tx = floor(x / 5000)`, `ty = floor(y / 5000)` in RD metres |
| `index.json` | `{ cut, year, extent, bits }`: which tiles exist |
| `index.js` | the same object as `export default { ... }`, for a bundler |
| `manifest.json` | sources, OpenFreeMap snapshot, licences, counts and the run summary |

The index: `extent` is the tile range `[tx0, ty0, tx1, ty1]`; `bits` (base64) holds
one bit per tile of that range, row by row from `ty0`, bit `tx - tx0` within a row,
the lowest bit of a byte first. For `nl` it is about 500 bytes. The viewer reads it
to know which tiles to fetch.

A published cut folder never changes: a new run needs a new cut id. The default id
is `brp<year>-<yyyymmdd>` of the day the run started (`-2`, `-3` when taken). The
cut is staged in `<out>/.staging-<cut>/` and renamed into place only after every
check has passed.

## What a run does

1. **Tiles.** The 12 province polygons from PDOK; every tile that intersects one
   exists, plus every tile within the margin of those (`--margin`, 15 km by default; measured
   square to square). `nl` is 2,647 tiles in 40 blocks of 50 x 50 km (1,826 without margin).
2. **Places and marks, always for the whole country.** The place layer of every
   OpenFreeMap z12 tile over the Netherlands, and churches and windmills from
   Overpass per 50 km block, thinned once, so a regional cut gets the same marks
   and town centres as a national one.
3. **Per 50 km block:** BRP parcels, OpenFreeMap features, the cut, gzip level 9.
   One log line per block, e.g. `block 7/31 2_10: 100 tiles, 1350 KB, 412 requests, 41.3 min`.
4. **Checks and publish.** Every tile must unzip, decode and encode back to the
   same bytes (a coordinate outside Int16 does not) and be at most 150 KB gzip; the
   whole cut at most 30 MB. Any failure exits non-zero, names the tiles and writes
   nothing to `<out>`. A summary is printed and kept in `manifest.json`.

## Resume

Stop a run any time (Ctrl-C) and start the same command again: it finds the
unfinished cut of that region in the cache, keeps its id and skips finished blocks.
The output is byte-identical to an uninterrupted run.

A cut fixes the BRP year and the OpenFreeMap snapshot. A new cut asks OpenFreeMap's
TileJSON for today's snapshot and stores its tile template in the cut's
`state.json`; a resume keeps that template, so it finishes on the snapshot it
started with. For a newer snapshot, start a new cut: BRP and Overpass stay cached,
only OpenStreetMap is fetched again.

## Cache and cost

Everything downloaded is cached on disk: `$HAPPY_MAPS_CACHE`, default
`~/.cache/happy-maps`. A rerun from a warm cache makes one request (the TileJSON of
a new cut). The work of a cut lives in `<cache>/cuts/<cut>/` (`state.json`,
`thin.json`, `tiles/`); its tiles are removed after the publish.

BRP is asked in 10 km blocks on one country-wide grid, whatever the region, so a
province or bbox run after an `nl` run asks BRP nothing.

- One request in flight per host with a pause between two (PDOK 250 ms,
  OpenFreeMap 200 ms, Overpass 3 s); retries with growing backoff that honour
  `Retry-After`; User-Agent `happy-maps/<version> (+https://github.com/Icety/happy-maps)`.
- BRP pages are about 16 MB per 10 km block: 5 to 7 GB of cache for `nl`.
- A cold `nl` run took 29 minutes (2,815 requests, 5.8 GB, December 2026; slower when the
  services are busy), mostly BRP paging; a warm one takes minutes. Please do not run cold national cuts more often than you need:
  the sources are free public services.
- A national cut is about 18 to 25 MB gzip (hard limit 30 MB).

## Programmatic use

```ts
import { cutRegion } from 'happy-maps/pipeline'

const summary = await cutRegion({ region: 'utrecht', out: 'public/tiles' })
```

`runTiles` takes injectable `sources` (for tests or other mirrors); the building
blocks (`createClient`, `brpFields`, `osmFeatures`, `marks`, `thin`, `tilesFor`,
`cutTiles`, `publish`, `tileIndex`) are exported from `pipeline/index.ts`.

## Sources and licences

| source | by | licence | use |
|---|---|---|---|
| BRP Gewaspercelen | RVO, via PDOK | CC0 | the fields |
| OpenStreetMap (OpenMapTiles schema) | OpenFreeMap | ODbL | water, woods, built-up land, roads, rail, places |
| OpenStreetMap churches and windmills | Overpass API | ODbL | the marks |
| BRK Bestuurlijke Gebieden, provinciegebied | Kadaster, via PDOK | CC BY 4.0 | only to choose which tiles exist, never drawn |

Tiles you cut contain OpenStreetMap data (ODbL). Credit on the map: "Parcels <year>: RVO, PDOK", "© OpenStreetMap contributors"
and "OpenMapTiles".
