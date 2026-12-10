import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import pkg from '../package.json'

// The transport of the tile pipeline: every source (PDOK, OpenFreeMap, Overpass)
// fetches through one client, polite enough for a whole-country run: a disk cache (a
// rerun from a warm cache makes no request), one request in flight per host with that
// host's pause between two, and retries with growing pauses that honour Retry-After.
// Runs under Bun, tested under Vitest on Node: no Bun globals here.

export type HostPolicy = { pauseMs: number, timeoutMs: number }

export type ClientStats = { requests: number, bytes: number, cacheHits: number }

export type ClientOptions = {
  cacheDir?: string
  hosts?: Record<string, HostPolicy>
  tries?: number
  backoffMs?: number
  userAgent?: string
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

// Decides whether a 2xx body is a real answer: one that is not is a failure of that request and never cached.
export type Valid = (bytes: Uint8Array) => boolean

export type Client = {
  get: (url: string) => Promise<Uint8Array>
  post: (url: string, body: string, valid?: Valid) => Promise<Uint8Array>
  stats: () => ClientStats
}

// Pauses and timeouts as measured on whole-country runs; keyed by URL host (host:port).
export const DEFAULT_HOSTS: Record<string, HostPolicy> = {
  'api.pdok.nl': { pauseMs: 250, timeoutMs: 90_000 },
  'tiles.openfreemap.org': { pauseMs: 200, timeoutMs: 90_000 },
  'overpass-api.de': { pauseMs: 3000, timeoutMs: 180_000 },
  'overpass.kumi.systems': { pauseMs: 3000, timeoutMs: 180_000 },
  'overpass.private.coffee': { pauseMs: 3000, timeoutMs: 180_000 }
}

const UNKNOWN_HOST: HostPolicy = { pauseMs: 1000, timeoutMs: 90_000 }
export const USER_AGENT = `happy-maps/${pkg.version} (+https://github.com/Icety/happy-maps)`
const TRIES = 5
const BACKOFF_MS = 2000
const EMPTY = new Uint8Array()
// Every POST is an Overpass query; one content type keeps method + url + body a complete cache key.
const FORM = 'application/x-www-form-urlencoded'

// The on-disk layout (<host>/<sha256>.bin, overpass/, cuts/) is the one of oogstwijzer.nl's
// tile cutter, so HAPPY_MAPS_CACHE=~/.cache/oogstwijzer-tiles reuses a warm cache.
export function defaultCacheDir(): string {
  return process.env.HAPPY_MAPS_CACHE || join(homedir(), '.cache', 'happy-maps')
}

type Request = { method: 'GET' | 'POST', url: string, body?: string }

type Attempt =
  | { kind: 'done', bytes: Uint8Array }
  | { kind: 'retry', status: string, retryAfterMs: number }
  | { kind: 'fail', status: string }

class HttpError extends Error {}

function cachePath(dir: string, req: Request): string {
  const key = createHash('sha256').update(`${req.method}\n${req.url}\n${req.body ?? ''}`).digest('hex')
  const host = new URL(req.url).host.replace(/[^a-z0-9.-]/gi, '_')
  return join(dir, host, `${key}.bin`)
}

async function readCache(path: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await readFile(path))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

// Temp file then rename: a run killed mid-write leaves only a *.tmp, never a half file at the key.
async function writeCache(path: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(tmp, bytes)
    await rename(tmp, path)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
}

// Seconds or an HTTP date; 0 when absent or unreadable.
function retryAfterMs(header: string | null, now: number): number {
  if (!header) return 0
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const at = Date.parse(header)
  return Number.isNaN(at) ? 0 : Math.max(0, at - now)
}

export function createClient(options: ClientOptions = {}): Client {
  const dir = options.cacheDir ?? defaultCacheDir()
  const hosts = { ...DEFAULT_HOSTS, ...options.hosts }
  const tries = options.tries ?? TRIES
  const backoffMs = options.backoffMs ?? BACKOFF_MS
  const userAgent = options.userAgent ?? USER_AGENT
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = options.now ?? Date.now
  const stats: ClientStats = { requests: 0, bytes: 0, cacheHits: 0 }
  // Per host: the tail of its queue and when its last request ended.
  const queues = new Map<string, Promise<void>>()
  const lastEnd = new Map<string, number>()

  async function attempt(req: Request, policy: HostPolicy): Promise<Attempt> {
    stats.requests++
    try {
      const headers: Record<string, string> = { 'User-Agent': userAgent }
      if (req.body !== undefined) headers['Content-Type'] = FORM
      const res = await fetch(req.url, { method: req.method, headers, body: req.body, signal: AbortSignal.timeout(policy.timeoutMs) })
      if (res.status === 404 || res.status === 204) {
        await res.body?.cancel()
        return { kind: 'done', bytes: EMPTY }
      }
      if (res.status === 429 || res.status >= 500) {
        await res.body?.cancel()
        return { kind: 'retry', status: String(res.status), retryAfterMs: retryAfterMs(res.headers.get('retry-after'), now()) }
      }
      if (!res.ok) {
        await res.body?.cancel()
        return { kind: 'fail', status: String(res.status) }
      }
      const bytes = new Uint8Array(await res.arrayBuffer())
      stats.bytes += bytes.length
      return { kind: 'done', bytes }
    } catch (e) {
      const name = (e as Error).name
      const status = name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : `network error: ${(e as Error).message}`
      return { kind: 'retry', status, retryAfterMs: 0 }
    }
  }

  // Runs with the host's turn held: retries keep the turn, so a failing host is not hammered.
  async function fetchWithRetry(req: Request, policy: HostPolicy, host: string): Promise<Uint8Array> {
    for (let n = 1; ; n++) {
      const since = lastEnd.get(host)
      if (since !== undefined) {
        const wait = policy.pauseMs - (now() - since)
        if (wait > 0) await sleep(wait)
      }
      const result = await attempt(req, policy)
      lastEnd.set(host, now())
      if (result.kind === 'done') return result.bytes
      if (result.kind === 'fail') throw new HttpError(`${req.method} ${req.url} failed: ${result.status}`)
      if (n >= tries) throw new HttpError(`${req.method} ${req.url} failed after ${tries} tries, last: ${result.status}`)
      await sleep(Math.max(backoffMs * n, result.retryAfterMs))
    }
  }

  async function request(req: Request, valid?: Valid): Promise<Uint8Array> {
    const path = cachePath(dir, req)
    const usable = (bytes: Uint8Array): boolean => !valid || valid(bytes)
    const cached = await readCache(path)
    if (cached && usable(cached)) {
      stats.cacheHits++
      return cached
    }
    const host = new URL(req.url).host
    const policy = hosts[host] ?? UNKNOWN_HOST
    const previous = queues.get(host) ?? Promise.resolve()
    let release = (): void => {}
    const turn = new Promise<void>((resolve) => { release = resolve })
    queues.set(host, previous.then(() => turn))
    await previous
    try {
      // Another caller may have fetched the same key while this one waited its turn.
      const raced = await readCache(path)
      if (raced && usable(raced)) {
        stats.cacheHits++
        return raced
      }
      const bytes = await fetchWithRetry(req, policy, host)
      if (!usable(bytes)) throw new HttpError(`${req.method} ${req.url} answered a body that is not a valid answer: ${new TextDecoder().decode(bytes.subarray(0, 160))}`)
      await writeCache(path, bytes)
      return bytes
    } finally {
      release()
    }
  }

  return {
    get: (url) => request({ method: 'GET', url }),
    post: (url, body, valid) => request({ method: 'POST', url, body }, valid),
    stats: () => ({ ...stats })
  }
}
