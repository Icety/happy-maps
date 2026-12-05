#!/usr/bin/env bun
import { parseArgs, USAGE } from '../pipeline/cli'
import { cutRegion } from '../pipeline/run'

// happy-maps cut <nl | provincie | x0,y0,x1,y1> [--out <dir>] [--cut <id>]; see pipeline/README.md.

async function main(): Promise<void> {
  const command = parseArgs(Bun.argv.slice(2), process.cwd())
  if (command.kind === 'help') {
    console.log(USAGE)
    return
  }
  await cutRegion({ region: command.region, out: command.out, cut: command.cut })
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
