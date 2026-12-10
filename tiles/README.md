# Ready-made tiles

`catalog.json` lists the cuts that `happy-maps fetch` can download. The CLI reads it from
`https://raw.githubusercontent.com/Icety/happy-maps/main/tiles/catalog.json`, and falls back to
the copy in the npm package when GitHub is not reachable. A new cut or region is a release and a
catalog edit; no package release needed.

```json
{
  "version": 1,
  "regions": {
    "nl": {
      "name": "Netherlands",
      "latest": "<cut id fetched by default>",
      "cuts": [{ "id", "year", "url", "sha256", "bytes", "tiles", "licence", "credit" }]
    }
  }
}
```

Each cut is one `.tar.gz` with the files of the cut folder at its top level (`index.json`,
`manifest.json`, `<tx>_<ty>.owt`), attached to a GitHub release tagged `tiles-<region>-<cut>`.

## Adding a cut

1. Cut it: `bun bin/happy-maps.ts cut nl --out .cache/cuts` (see [pipeline/README.md](../pipeline/README.md)).
2. Pack it: `bun scripts/pack-tiles.ts nl .cache/cuts/<cut>`. This writes
   `.cache/tiles-release/happy-maps-tiles-nl-<cut>.tar.gz` and prints the catalog entry.
3. Release it: `gh release create tiles-nl-<cut> --latest=false --title "Tiles: Netherlands, <cut>"
   --notes-file notes.md <archive>`. The notes carry the ODbL licence and the credit text, see
   [DATA.md](../DATA.md).
4. Add the entry to `catalog.json`, point `latest` at it, commit and push to `main`.

A published archive never changes: a new build is a new cut id.

A new region needs its own grid in the viewer and the pipeline first; today both are Netherlands only.
