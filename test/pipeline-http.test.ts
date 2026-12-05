import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createClient } from '../pipeline/http'
import type { ClientOptions } from '../pipeline/http'

// The transport of the tile pipeline: a disk cache, one request
// in flight per host with a pause between two, retries with growing pauses. Tested
// against a real local server; sleep and clock are injected so no test waits real
// seconds.

type Answer = (req: IncomingMessage, res: ServerResponse, hit: number) => void
type Fake = { url: string, hits: () => number, maxInFlight: () => number, agents: string[] }

const servers: Server[] = []
let cacheDir = ''

async function fake(answer: Answer): Promise<Fake> {
  let hits = 0
  let inFlight = 0
  let maxInFlight = 0
  const agents: string[] = []
  const server = createServer((req, res) => {
    hits++
    inFlight++
    maxInFlight = Math.max(maxInFlight, inFlight)
    agents.push(req.headers['user-agent'] ?? '')
    res.on('close', () => { inFlight-- })
    req.resume()
    req.on('end', () => answer(req, res, hits))
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}`, hits: () => hits, maxInFlight: () => maxInFlight, agents }
}

function send(status: number, body = '', headers: Record<string, string> = {}): Answer {
  return (_req, res) => { res.writeHead(status, headers).end(body) }
}

// A clock that only moves when the client sleeps, so pauses are exact numbers.
function virtualTime(): { waits: number[], options: Pick<ClientOptions, 'sleep' | 'now'> } {
  let t = 0
  const waits: number[] = []
  return {
    waits,
    options: {
      now: () => t,
      sleep: async (ms: number) => { waits.push(ms); t += ms }
    }
  }
}

function host(url: string, pauseMs: number, timeoutMs = 5000): ClientOptions['hosts'] {
  return { [new URL(url).host]: { pauseMs, timeoutMs } }
}

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'tiles-http-'))
})

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => { s.closeAllConnections(); s.close(resolve) })))
  await rm(cacheDir, { recursive: true, force: true })
})

describe('tiles http client', () => {
  it('a rerun answers from the disk cache without a network request', async () => {
    const server = await fake((req, res) => { res.writeHead(200).end(`${req.method} ${req.url}`) })
    const first = createClient({ cacheDir, hosts: host(server.url, 0), ...virtualTime().options })
    await first.get(`${server.url}/a`)
    await first.post(`${server.url}/q`, 'data=1')
    await first.post(`${server.url}/q`, 'data=2')
    expect(server.hits()).toBe(3)

    const rerun = createClient({ cacheDir, hosts: host(server.url, 0), ...virtualTime().options })
    expect(text(await rerun.get(`${server.url}/a`))).toBe('GET /a')
    expect(text(await rerun.post(`${server.url}/q`, 'data=2'))).toBe('POST /q')
    expect(server.hits()).toBe(3)
    expect(rerun.stats().requests).toBe(0)
  })

  it.each<{ name: string, answer: Answer, timeoutMs: number, waits: number[], last: string }>([
    { name: '502 every time', answer: send(502), timeoutMs: 5000, waits: [2000, 4000, 6000, 8000], last: '502' },
    { name: 'no answer within the timeout', answer: () => {}, timeoutMs: 50, waits: [2000, 4000, 6000, 8000], last: 'timeout' },
    { name: '429 with Retry-After longer than the backoff', answer: send(429, '', { 'Retry-After': '30' }), timeoutMs: 5000, waits: [30000, 30000, 30000, 30000], last: '429' }
  ])('$name: retries with growing pauses, then fails naming the URL and the last status', async ({ answer, timeoutMs, waits, last }) => {
    const server = await fake(answer)
    const time = virtualTime()
    const client = createClient({ cacheDir, hosts: host(server.url, 0, timeoutMs), ...time.options })
    const url = `${server.url}/brp?page=7`

    const error = await client.get(url).catch((e: unknown) => e)

    expect(server.hits()).toBe(5)
    expect(time.waits).toEqual(waits)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain(url)
    expect((error as Error).message).toContain(last)
  })

  it('a retry that succeeds returns the bytes', async () => {
    const server = await fake((_req, res, hit) => { res.writeHead(hit < 3 ? 503 : 200).end('ok') })
    const time = virtualTime()
    const client = createClient({ cacheDir, hosts: host(server.url, 0), ...time.options })

    expect(text(await client.get(`${server.url}/x`))).toBe('ok')
    expect(time.waits).toEqual([2000, 4000])
  })

  it('one request in flight per host, the host pause between two, an honest User-Agent', async () => {
    const server = await fake((_req, res) => { setTimeout(() => res.writeHead(200).end('ok'), 20) })
    const time = virtualTime()
    const client = createClient({ cacheDir, hosts: host(server.url, 250), ...time.options })

    await Promise.all([1, 2, 3].map((n) => client.get(`${server.url}/${n}`)))

    expect(server.hits()).toBe(3)
    expect(server.maxInFlight()).toBe(1)
    expect(time.waits).toEqual([250, 250])
    expect(server.agents).toHaveLength(3)
    for (const agent of server.agents) expect(agent).toMatch(/^happy-maps\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/Icety\/happy-maps\)$/)
  })

  it.each([404, 204])('%i returns empty bytes, is cached and not retried', async (status) => {
    const server = await fake(send(status))
    const time = virtualTime()
    const client = createClient({ cacheDir, hosts: host(server.url, 0), ...time.options })

    expect((await client.get(`${server.url}/gone`)).length).toBe(0)
    expect((await client.get(`${server.url}/gone`)).length).toBe(0)
    expect(server.hits()).toBe(1)
    expect(time.waits).toEqual([])
  })

  it('a body cut off mid-transfer leaves no cache file, so a rerun fetches again', async () => {
    let broken = true
    const server = await fake((_req, res) => {
      if (!broken) return void res.writeHead(200).end('whole')
      res.writeHead(200, { 'Content-Length': '1000' })
      res.write('half', () => res.destroy())
    })
    const url = `${server.url}/cut`
    const client = createClient({ cacheDir, hosts: host(server.url, 0), tries: 1, ...virtualTime().options })

    await expect(client.get(url)).rejects.toThrow(url)
    broken = false
    expect(text(await client.get(url))).toBe('whole')
    expect(server.hits()).toBe(2)
    const files = await readdir(cacheDir, { recursive: true })
    expect(files.filter((f) => f.endsWith('.tmp'))).toEqual([])
  })
})
