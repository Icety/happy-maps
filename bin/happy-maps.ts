#!/usr/bin/env bun
import { parseArgs, USAGE } from '../pipeline/cli'
import { fetchHint, fetchTiles } from '../pipeline/fetch'
import { cutRegion } from '../pipeline/run'

// happy-maps cut <nl | province | x0,y0,x1,y1> [--out <dir>] [--cut <id>]; see pipeline/README.md.
// happy-maps fetch [region] [--out <dir>] [--cut <id>]; see tiles/README.md.

async function main(): Promise<void> {
  const command = parseArgs(Bun.argv.slice(2), process.cwd())
  if (command.kind === 'help') {
    console.log(USAGE)
    return
  }
  if (command.kind === 'fetch') {
    const fetched = await fetchTiles({ region: command.region, out: command.out, cut: command.cut, catalog: command.catalog })
    console.log(`\n${fetchHint(fetched, process.cwd())}`)
    return
  }
  await cutRegion({ region: command.region, margin: command.margin, out: command.out, cut: command.cut })
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
