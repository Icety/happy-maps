import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fetchTiles } from '../pipeline/fetch'
import type { Catalog, CatalogCut } from '../pipeline/fetch'

// happy-maps fetch against a real local server and the system tar: the catalog, the
// download, the sha256 check and the unpacking into <out>/<cut>/.

const CUT = 'brp2025-test'
const FILES: Record<string, string> = { 'index.json': '{"cut":"brp2025-test"}', '1_2.owt': 'tile 1_2', 'manifest.json': '{}' }

let root = ''
let base = ''
let archive = new Uint8Array()
let server: Server
const catalogs = new Map<string, Catalog>()
const agents: string[] = []

const entry = (id: string, sha256: string): CatalogCut => ({
  id, year: 2025, url: `${base}/${id}.tar.gz`, sha256, bytes: archive.length, tiles: 1, licence: 'ODbL-1.0', credit: 'credit'
})

// Serves the catalog under /<name>.json and the one archive under every *.tar.gz.
function serveCatalog(name: string, latest: string, cuts: CatalogCut[]): string {
  catalogs.set(`/${name}.json`, { version: 1, regions: { nl: { name: 'Netherlands', latest, cuts } } })
  return `${base}/${name}.json`
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'tiles-fetch-'))
  const source = join(root, 'source')
  await mkdir(source)
  for (const [name, body] of Object.entries(FILES)) await writeFile(join(source, name), body)
  execFileSync('tar', ['-czf', join(root, 'cut.tar.gz'), '-C', source, ...Object.keys(FILES)])
  archive = new Uint8Array(await readFile(join(root, 'cut.tar.gz')))
  server = createServer((req, res) => {
    agents.push(req.headers['user-agent'] ?? '')
    const catalog = catalogs.get(req.url ?? '')
    if (catalog) return res.writeHead(200).end(JSON.stringify(catalog))
    if (req.url?.endsWith('.tar.gz')) return res.writeHead(200).end(archive)
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise((resolve) => { server.closeAllConnections(); server.close(resolve) })
  await rm(root, { recursive: true, force: true })
})

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const quiet = (): void => {}

describe('happy-maps fetch', () => {
  it('downloads the latest cut of the region and unpacks it into <out>/<cut>/', async () => {
    const catalog = serveCatalog('latest', CUT, [entry('brp2024-old', 'not used'), entry(CUT, sha256(archive))])
    const out = join(root, 'out-latest')

    const fetched = await fetchTiles({ region: 'nl', out, catalog, log: quiet })

    expect(fetched.dir).toBe(join(out, CUT))
    expect(await readdir(out)).toEqual([CUT])
    for (const [name, body] of Object.entries(FILES)) expect(await readFile(join(out, CUT, name), 'utf8')).toBe(body)
    expect(agents.at(-1)).toMatch(/^happy-maps\/\d+\.\d+\.\d+ /)
  })

  it('refuses an archive whose sha256 differs from the catalog and writes nothing', async () => {
    const catalog = serveCatalog('tampered', CUT, [entry(CUT, '0'.repeat(64))])
    const out = join(root, 'out-tampered')

    await expect(fetchTiles({ region: 'nl', out, catalog, log: quiet })).rejects.toThrow(/checksum mismatch .* expected sha256 0{64}, got [0-9a-f]{64}/)
    expect(await readdir(out).catch(() => [])).toEqual([])
  })

  it('refuses a catalog cut id that would write outside --out', async () => {
    const catalog = serveCatalog('escape', '../escape', [entry('../escape', sha256(archive))])
    const out = join(root, 'out-escape')

    await expect(fetchTiles({ region: 'nl', out, catalog, log: quiet })).rejects.toThrow(/must be letters, digits and dashes/)
    expect(await readdir(root)).not.toContain('escape')
  })

  it.each([
    { region: 'be', cut: undefined, error: /no tiles for region "be" .*; there are: nl$/ },
    { region: 'nl', cut: 'brp2023-gone', error: /no cut "brp2023-gone" for nl .*; there are: brp2025-test \(latest\)$/ }
  ])('names what the catalog has when $region $cut is not in it', async ({ region, cut, error }) => {
    const catalog = serveCatalog('missing', CUT, [entry(CUT, sha256(archive))])
    await expect(fetchTiles({ region, cut, out: join(root, 'out-missing'), catalog, log: quiet })).rejects.toThrow(error)
  })
})
