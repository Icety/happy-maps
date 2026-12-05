import { resolve } from 'node:path'

// Argument parsing of bin/happy-maps.ts, kept apart so it runs under Vitest on Node.

export const USAGE = `usage: happy-maps cut <nl | provincie | x0,y0,x1,y1> [--out <dir>] [--cut <id>]

  nl             the whole Netherlands
  provincie      one province, e.g. utrecht or "noord holland" (case and accents free)
  x0,y0,x1,y1    an RD bbox in metres (EPSG:28992)

  --out <dir>    where the cut goes, as <dir>/<cut>/ (default ./tiles)
  --cut <id>     the cut id (default brp<year>-<yyyymmdd>, or the unfinished cut of the region)
  --help         this text

Cache: $HAPPY_MAPS_CACHE, default ~/.cache/happy-maps. Rerun the same command after a stop to resume.`

export type Command =
  | { kind: 'help' }
  | { kind: 'cut', region: string, out: string, cut?: string }

const fail = (message: string): never => {
  throw new Error(`${message}\n\n${USAGE}`)
}

export function parseArgs(argv: string[], cwd: string): Command {
  if (!argv.length || argv.some(a => a === '--help' || a === '-h') || argv[0] === 'help') return { kind: 'help' }
  const [command, ...rest] = argv
  if (command !== 'cut') return fail(`unknown command ${command}`)
  let region: string | undefined, cut: string | undefined
  let out = resolve(cwd, 'tiles')
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? ''
    if (a === '--cut' || a === '--out') {
      const v = rest[++i]
      if (!v || v.startsWith('--')) return fail(`${a} needs a value`)
      if (a === '--cut') cut = v
      else out = resolve(cwd, v)
      continue
    }
    if (a.startsWith('--')) return fail(`unknown option ${a}`)
    if (region) return fail(`one region only, got ${region} and ${a}`)
    region = a
  }
  if (!region) return fail('cut needs a region')
  return { kind: 'cut', region, out, cut }
}
