# Changelog

## 0.3.0 (2026-12-16)

- No more blank squares along the border and the coast: a country or province cut takes the land
  15 km around it (`happy-maps cut --margin <km>`, 0 for none; an RD box stays exact). Abroad it
  has roads, water, woods, towns, churches and windmills, no fields.
- The whole view stays over tiles of the cut: panning, zooming out, turning in 3D, selecting a
  marker and resizing stop at the last tiles instead of showing the blank land of the cut's
  bounding box. The 3D view measures what its camera shows of the ground.
- The `nl` cut is now `brp2025-20261216`: 2,647 tiles, 21 MB to download.
- `scripts/pack-tiles.ts` packs tiles west of RD x = 0 (`-1_70.owt`), which tar took for options.

## 0.2.0 (2026-12-14)

- `happy-maps fetch [region] [--cut id] [--out dir]` downloads a ready-made cut instead of
  cutting one: the whole Netherlands in 19 MB. The cuts are listed in `tiles/catalog.json`
  (read from GitHub, with a copy in the package as a fallback) and hosted as archives on GitHub
  releases; the sha256 is checked before anything is unpacked. The tiles are not in the npm package.
- The README starts with `bunx happy-maps fetch nl --out public/tiles`; `cut` is now "build your own".
- Staged from GitHub Actions with npm trusted publishing and provenance, approved by a maintainer with 2FA.
- `npx happy-maps` without Bun prints how to get Bun instead of a shebang error. The `happy-maps`
  command is now `bin/happy-maps.js`.
- `package.json`: `"sideEffects": ["*.css"]`, so bundlers can tree-shake the viewer; no `engines`
  field any more, since only the command line tool needs Bun 1.4+.
- Install from npm (`bun add happy-maps three`) instead of from GitHub.
- The start label (the place name next to the start pin) no longer collapses to the bare pin on
  phones when marker labels take its spots: it may move the must-show markers' labels, but only if
  every one of them keeps its label, and it can now also sit left or right of the pin near the edge.

## 0.1.1 (2026-12-08)

- First release on npm.
- The `bin` path without `./`, so npm keeps the `happy-maps` command.

## 0.1.0 (2026-12-07, tagged on GitHub, not published to npm)

- First release: the 3D and flat viewer (three.js loaded only for 3D), markers with little
  models, the `happy-maps cut` tile pipeline for the Netherlands, and the demo on GitHub Pages.
- Translations as files: `src/locales/en.json` and `nl.json`, exported as `happy-maps/locales/*.json`.
