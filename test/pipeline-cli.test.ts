import { describe, expect, it } from 'vitest'
import { parseArgs } from '../pipeline/cli'
import type { Command } from '../pipeline/cli'

describe('happy-maps arguments', () => {
  it.each<{ argv: string[], want: Command }>([
    // A country or province cut takes 15 km of land around it by default, so its edge is not blank; a bbox is exact.
    { argv: ['cut', 'nl'], want: { kind: 'cut', region: 'nl', out: '/work/tiles', cut: undefined, margin: 15000 } },
    { argv: ['cut', 'utrecht', '--margin', '2.5'], want: { kind: 'cut', region: 'utrecht', out: '/work/tiles', cut: undefined, margin: 2500 } },
    { argv: ['cut', 'nl', '--margin', '0'], want: { kind: 'cut', region: 'nl', out: '/work/tiles', cut: undefined, margin: 0 } },
    { argv: ['cut', '--out', 'public/t', '140000,455000,150000,465000', '--cut', 'probe'], want: { kind: 'cut', region: '140000,455000,150000,465000', out: '/work/public/t', cut: 'probe', margin: 0 } },
    { argv: ['cut', '1.4e5,455000,150000,465000'], want: { kind: 'cut', region: '1.4e5,455000,150000,465000', out: '/work/tiles', cut: undefined, margin: 0 } },
    { argv: ['fetch'], want: { kind: 'fetch', region: 'nl', out: '/work/tiles', cut: undefined, catalog: undefined } },
    { argv: ['fetch', 'nl', '--out', 'public/tiles', '--cut', 'brp2025-20261205', '--catalog', 'mirror/catalog.json'], want: { kind: 'fetch', region: 'nl', out: '/work/public/tiles', cut: 'brp2025-20261205', catalog: '/work/mirror/catalog.json' } },
    { argv: [], want: { kind: 'help' } },
    { argv: ['cut', 'nl', '-h'], want: { kind: 'help' } }
  ])('$argv', ({ argv, want }) => {
    expect(parseArgs(argv, '/work')).toEqual(want)
  })

  it.each([
    { argv: ['tiles', 'nl'], error: /unknown command tiles/ },
    { argv: ['cut'], error: /needs a region/ },
    { argv: ['cut', 'nl', '--out'], error: /--out needs a value/ },
    { argv: ['cut', 'nl', '--cut', '--out', 'x'], error: /--cut needs a value/ },
    { argv: ['cut', 'nl', '--root', 'x'], error: /unknown option --root/ },
    { argv: ['cut', 'nl', 'utrecht'], error: /one region only/ },
    { argv: ['cut', 'nl', '--catalog', 'x'], error: /unknown option --catalog/ },
    { argv: ['cut', 'nl', '--margin', 'wide'], error: /--margin needs a distance in km/ },
    { argv: ['cut', 'nl', '--margin', '-5'], error: /--margin needs a distance in km/ },
    { argv: ['cut', 'nl', '--margin', '1e20'], error: /--margin needs a distance in km/ },
    { argv: ['fetch', 'nl', '--margin', '5'], error: /unknown option --margin/ }
  ])('refuses $argv with the usage', ({ argv, error }) => {
    expect(() => parseArgs(argv, '/work')).toThrow(error)
    expect(() => parseArgs(argv, '/work')).toThrow(/usage: happy-maps cut/)
  })
})
