import { resolve } from 'node:path'
import { isBbox } from './plan'

// Argument parsing of bin/happy-maps.ts (cut and fetch), kept apart so it runs under Vitest on Node.

export const USAGE = `usage: happy-maps cut <nl | province | x0,y0,x1,y1> [--out <dir>] [--cut <id>] [--margin <km>]
       happy-maps fetch [region] [--out <dir>] [--cut <id>] [--catalog <url | file>]

cut: build tiles from open data
  nl             the whole Netherlands
  province       one province, e.g. utrecht or "noord holland" (case and accents free)
  x0,y0,x1,y1    an RD bbox in metres (EPSG:28992)
  --margin <km>  also the land this far around the region, so its edge is not blank
                 (default 15 for nl and a province, 0 for a bbox)

fetch: download a ready-made cut
  region         a region of the catalog (default nl)
  --catalog      another catalog (default the one on GitHub, see tiles/README.md)

  --out <dir>    where the cut goes, as <dir>/<cut>/ (default ./tiles)
  --cut <id>     the cut id (cut: default brp<year>-<yyyymmdd>, or the unfinished cut of the region;
                 fetch: default the latest cut of the region)
  --help         this text

Cache of cut: $HAPPY_MAPS_CACHE, default ~/.cache/happy-maps. Rerun the same command after a stop to resume.`

export type Command =
  | { kind: 'help' }
  | { kind: 'cut', region: string, out: string, cut?: string, margin: number }
  | { kind: 'fetch', region: string, out: string, cut?: string, catalog?: string }

// Metres of land around a country or province cut; a bbox is taken as given.
export const DEFAULT_MARGIN = 15000
const MAX_MARGIN_KM = 100

const fail = (message: string): never => {
  throw new Error(`${message}\n\n${USAGE}`)
}

export function parseArgs(argv: string[], cwd: string): Command {
  if (!argv.length || argv.some(a => a === '--help' || a === '-h') || argv[0] === 'help') return { kind: 'help' }
  const [command, ...rest] = argv
  if (command !== 'cut' && command !== 'fetch') return fail(`unknown command ${command}`)
  const options = command === 'fetch' ? ['--cut', '--out', '--catalog'] : ['--cut', '--out', '--margin']
  let region: string | undefined, cut: string | undefined, catalog: string | undefined, margin: number | undefined
  let out = resolve(cwd, 'tiles')
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? ''
    if (options.includes(a)) {
      const v = rest[++i]
      if (!v || v.startsWith('--')) return fail(`${a} needs a value`)
      if (a === '--cut') cut = v
      else if (a === '--out') out = resolve(cwd, v)
      else if (a === '--margin') {
        const km = Number(v)
        if (!Number.isFinite(km) || km < 0 || km > MAX_MARGIN_KM) return fail(`--margin needs a distance in km from 0 to ${MAX_MARGIN_KM}, got ${v}`)
        margin = Math.round(km * 1000)
      }
      else catalog = /^https?:\/\//.test(v) ? v : resolve(cwd, v)
      continue
    }
    if (a.startsWith('--')) return fail(`unknown option ${a}`)
    if (region) return fail(`one region only, got ${region} and ${a}`)
    region = a
  }
  if (command === 'fetch') return { kind: 'fetch', region: region ?? 'nl', out, cut, catalog }
  if (!region) return fail('cut needs a region')
  return { kind: 'cut', region, out, cut, margin: margin ?? (isBbox(region) ? 0 : DEFAULT_MARGIN) }
}
