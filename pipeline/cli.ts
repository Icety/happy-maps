import { resolve } from 'node:path'

// Argument parsing of bin/happy-maps.ts (cut and fetch), kept apart so it runs under Vitest on Node.

export const USAGE = `usage: happy-maps cut <nl | province | x0,y0,x1,y1> [--out <dir>] [--cut <id>]
       happy-maps fetch [region] [--out <dir>] [--cut <id>] [--catalog <url | file>]

cut: build tiles from open data
  nl             the whole Netherlands
  province       one province, e.g. utrecht or "noord holland" (case and accents free)
  x0,y0,x1,y1    an RD bbox in metres (EPSG:28992)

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
  | { kind: 'cut', region: string, out: string, cut?: string }
  | { kind: 'fetch', region: string, out: string, cut?: string, catalog?: string }

const fail = (message: string): never => {
  throw new Error(`${message}\n\n${USAGE}`)
}

export function parseArgs(argv: string[], cwd: string): Command {
  if (!argv.length || argv.some(a => a === '--help' || a === '-h') || argv[0] === 'help') return { kind: 'help' }
  const [command, ...rest] = argv
  if (command !== 'cut' && command !== 'fetch') return fail(`unknown command ${command}`)
  const options = command === 'fetch' ? ['--cut', '--out', '--catalog'] : ['--cut', '--out']
  let region: string | undefined, cut: string | undefined, catalog: string | undefined
  let out = resolve(cwd, 'tiles')
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? ''
    if (options.includes(a)) {
      const v = rest[++i]
      if (!v || v.startsWith('--')) return fail(`${a} needs a value`)
      if (a === '--cut') cut = v
      else if (a === '--out') out = resolve(cwd, v)
      else catalog = /^https?:\/\//.test(v) ? v : resolve(cwd, v)
      continue
    }
    if (a.startsWith('--')) return fail(`unknown option ${a}`)
    if (region) return fail(`one region only, got ${region} and ${a}`)
    region = a
  }
  if (command === 'fetch') return { kind: 'fetch', region: region ?? 'nl', out, cut, catalog }
  if (!region) return fail('cut needs a region')
  return { kind: 'cut', region, out, cut }
}
