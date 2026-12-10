import { describe, expect, it } from 'vitest'
import { parseArgs } from '../pipeline/cli'
import type { Command } from '../pipeline/cli'

describe('happy-maps arguments', () => {
  it.each<{ argv: string[], want: Command }>([
    { argv: ['cut', 'nl'], want: { kind: 'cut', region: 'nl', out: '/work/tiles', cut: undefined } },
    { argv: ['cut', '--out', 'public/t', '140000,455000,150000,465000', '--cut', 'probe'], want: { kind: 'cut', region: '140000,455000,150000,465000', out: '/work/public/t', cut: 'probe' } },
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
    { argv: ['cut', 'nl', '--catalog', 'x'], error: /unknown option --catalog/ }
  ])('refuses $argv with the usage', ({ argv, error }) => {
    expect(() => parseArgs(argv, '/work')).toThrow(error)
    expect(() => parseArgs(argv, '/work')).toThrow(/usage: happy-maps cut/)
  })
})
