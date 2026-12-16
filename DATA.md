# Data sources and licences

The code of happy-maps is MIT. The tiles it cuts are built from these sources.

| what | source | licence | credit on the map |
|---|---|---|---|
| Fields (crop parcels) | BRP Gewaspercelen, RVO, through [PDOK](https://www.pdok.nl/) | CC0 | "Parcels 2025: RVO, PDOK" (given anyway) |
| Water, woods, built-up land, roads, rail, place names | [OpenStreetMap](https://www.openstreetmap.org/copyright) through [OpenFreeMap](https://openfreemap.org/) vector tiles, [OpenMapTiles](https://openmaptiles.org/) schema | ODbL (data), CC BY (schema) | "© OpenStreetMap contributors", "OpenMapTiles" |
| Churches and windmills | OpenStreetMap through Overpass | ODbL | (same OpenStreetMap credit) |
| Which tiles exist (the provinces and 15 km around them) | Province borders, BRK Bestuurlijke Gebieden, Kadaster, through PDOK | CC BY 4.0 | not drawn, so not on the map; credited here |

Houses, sheds and trees on the map are not real buildings. They fill the built-up land and
woods. Churches and windmills are the only real objects.

## What this means for you

- **Keep the credits visible.** The viewer shows them by default; don't hide them.
- **Published tiles are an ODbL derived database.** If you serve tiles you cut, the tile data is
  under the [ODbL](https://opendatacommons.org/licenses/odbl/): keep the attribution and offer the
  tiles under the same licence. The tiles in `demo/tiles/` and the ready-made cuts that
  `happy-maps fetch` downloads (see [tiles/README.md](tiles/README.md)) are offered under the ODbL.
- **Be kind to the free services.** The pipeline sends one request at a time per host, pauses
  between requests, retries with backoff, honours `Retry-After`, caches everything on disk and
  identifies itself as `happy-maps`. Please don't change that.
