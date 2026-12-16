# happy-maps

[![npm](https://img.shields.io/npm/v/happy-maps)](https://www.npmjs.com/package/happy-maps)

A small, friendly map of the Netherlands, in 3D or flat. Fields from the national
crop register, towns full of little houses, woods, water, roads, churches and
windmills. The whole country, with 15 km of the land around it, fits in 20 MB of tiles, about 8 KB per 5 x 5 km.

**[Live demo](https://icety.github.io/happy-maps/)** · used on [oogstwijzer.nl](https://oogstwijzer.nl)

![happy-maps around Utrecht](docs/utrecht-3d.jpg)

- **3D on three.js, with a flat 2D fallback.** three is loaded only when 3D is shown. Phones,
  slow networks, "reduce motion" and devices without WebGL get the flat map.
- **Markers with little models** (a vegetable garden, an orchard, a food forest...), labels that
  stay out of each other's way, a start point, select and hover.
- **Tiles ready to download, or cut your own.** `happy-maps fetch nl` downloads the whole country
  (21 MB); `happy-maps cut nl` builds it from open data in about half an hour, politely and
  resumably. You host the files wherever you like.
- **Netherlands only**, on the Dutch RD grid (EPSG:28992). Other countries may come later.

## Install

```sh
bun add happy-maps three
npm install happy-maps three
pnpm add happy-maps three
```

`three` (0.187 or newer) is a peer dependency. The viewer is plain ES modules and works in any
bundler (Vite, Bun, esbuild, webpack); it does not need Bun. Only the command line tool,
`happy-maps fetch` and `happy-maps cut`, needs [Bun](https://bun.sh) 1.4+. `npx happy-maps` works
too, but still runs on Bun, so Bun has to be installed; without it the command says so. With
only Bun and no Node installed, run it as `bunx happy-maps`.

## Show a map

First get the tiles of the whole country into your public folder (21 MB, once):

```sh
bunx happy-maps fetch nl --out public/tiles
```

This downloads the latest cut, `brp2025-20261216` today, checks its sha256, unpacks it into
`public/tiles/brp2025-20261216/` and prints the lines to use below. `--cut <id>` picks another cut
from [tiles/catalog.json](tiles/catalog.json). The tiles are not in the npm package.

Then mount the map:

```ts
import { covers, mountMap, nl } from 'happy-maps'
import 'happy-maps/style.css'
import index from '../public/tiles/brp2025-20261216/index.json'

const tiles = { url: '/tiles/brp2025-20261216/', index }
const start = { lat: 52.0907, lng: 5.1214, label: 'Utrecht' }

if (covers(index, start.lat, start.lng)) {
  const map = await mountMap(document.querySelector('#map')!, {
    tiles,
    start,
    markers: [
      { id: 'a', lat: 52.10, lng: 5.15, name: 'Example garden', kind: 'self-harvest', badge: '8 min', rank: 8, highlight: true }
    ],
    strings: nl,                       // Dutch texts; English by default
    onSelect: (id) => console.log('selected', id)
  })
  map.setMode('flat')
}
```

The element needs `position: relative` (or absolute) and an explicit height; the map fills it. `covers(index, lat, lng)` tells you whether the cut has a tile there,
so you can show your own message instead of an empty map.

### Options

| option | |
|---|---|
| `tiles` | `{ url, index }`: where the `.owt` files are served and the cut's `index.json` |
| `start` | `{ lat, lng, label }`: the pill the first view is built around |
| `markers` | `Marker[]`, see below |
| `strings` | `Partial<MapStrings>`: every user-visible text. English by default, see [Languages](#languages) |
| `mode` | `'flat'` to start flat and stay flat |
| `compact` | a short strip map (fewer labels, short credit) |
| `maxRank` | on phones and in the strip, the first view only fits markers up to this rank |
| `keepOut` | `() => Element[]`: page elements that labels must not hide under |
| `onSelect`, `onHover`, `onMoved`, `onMode` | callbacks; `onMoved` only fires after user input |

### Markers

```ts
type Marker = {
  id: string
  lat: number
  lng: number
  name: string
  kind: MarkerKind      // 'self-harvest' | 'veg-box' | 'community-farm' | 'pick-your-own'
                        // | 'food-forest' | 'orchard' | 'food-coop' | any other string
  badge?: string        // the label text, e.g. "12 min"; the name when left out
  rank?: number         // "nearest first" order; distance from the start when left out
  highlight?: boolean   // a highlight ring and a check in the label
  ariaLabel?: string
  hidden?: boolean
}
```

Every kind has its own little model. Unknown kinds draw as `self-harvest`.

### The map object

`mountMap` resolves when the flat map has painted, with `setMarkers`, `setStart`, `select`,
`hover`, `setCompact`, `setMode`, `fit(ids?)`, `resize`, `destroy` and `mode`. Full types are in
[`src/index.d.ts`](src/index.d.ts).

### Languages

The map speaks English by default. `en` and `nl` (Dutch) are exported; pass one as `strings`:

```ts
import { mountMap, nl } from 'happy-maps'

mountMap(el, { tiles, start, markers, strings: nl })
```

To change a few texts, spread a language and override single keys. Placeholders are in braces:
`{year}` in `credit` is the parcel year of the cut, `{name}` and `{badge}` in `marker` come from the
marker (`markerNoBadge` is used when it has no badge).

```ts
strings: { ...nl, marker: '{name}, {badge} fietsen' }
```

To add a language, copy [`src/locales/en.json`](src/locales/en.json), translate the values, keep
the keys and placeholders, and pass it as `strings`. The files are exported as
`happy-maps/locales/en.json` and `happy-maps/locales/nl.json`. A pull request with a new language
is welcome. `credit` and `creditShort` are HTML; keep their links.

### Styling

All classes start with `hm-`. Set `--hm-ink`, `--hm-select` and `--hm-highlight` on a parent
to match your colours. The map inherits your font.

## Build your own tiles

Instead of fetching a ready-made cut, you can cut one yourself: a single province, or the whole
country on today's OpenStreetMap.

```sh
bunx happy-maps cut nl --out public/tiles          # the whole country: 37 min and 5.7 GB of downloads from cold (Dec 2026)
bunx happy-maps cut utrecht                        # one province
bunx happy-maps cut 130000,445000,150000,465000    # an RD box in metres
bunx happy-maps cut nl --margin 0                  # without the land around it
```

A country or province cut also takes the land 15 km around it (`--margin <km>`), so Belgium,
Germany and the sea along the border are drawn with their roads, water, woods and towns instead of
ending in blank squares. Fields are Dutch data, so there are none abroad. The camera never centres
on a place without tiles. An RD box is cut as given.

Downloads are cached in `~/.cache/happy-maps` (or `HAPPY_MAPS_CACHE`), so a rerun makes almost no
requests, and a stopped run picks up where it was. Each cut gets its own folder, so you can serve
it with a year-long `immutable` cache header. Details: [pipeline/README.md](pipeline/README.md).

## Data and credits

The tiles come from open data and the map must show its credits, which it does by itself:
"© OpenStreetMap contributors, OpenMapTiles. Parcels 2025: RVO, PDOK." Tiles you publish are
derived from OpenStreetMap and fall under the ODbL. See [DATA.md](DATA.md).

## Develop

```sh
bun install
bun run test        # vitest
bun run typecheck
bun run demo        # build and serve the demo on http://localhost:4350/happy-maps/
```

A release is a version bump in `package.json`, a `CHANGELOG.md` entry and a pushed `v<version>`
tag. The [publish workflow](.github/workflows/publish.yml) then tests and stages the release on npm
through trusted publishing, with provenance. It goes public once a maintainer approves it with 2FA
(`npm stage list happy-maps`, then `npm stage approve <stage-id>`, npm 11.15+, or on npmjs.com).

## License

Code: [MIT](LICENSE). Tile data: see [DATA.md](DATA.md).
