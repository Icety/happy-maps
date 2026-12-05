import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { REACH, fromRD, toRD } from '../src/geo.js'
import { defaultCacheDir } from './http'
import type { Client } from './http'
import type { Bbox } from './plan'
import type { Hub, Mark, Place } from './types'

// Churches and windmills that really stand there (OpenStreetMap through Overpass), and
// their thinning, plus one hub per place. Thinning runs once over the whole
// country, so a regional rerun gives the same marks and hubs as a full run.

// An Overpass element in RD metres; id is `<type>/<id>`, unique across queries.
export type RawMark = { id: string, x: number, y: number, tags: Record<string, string> }

export type MarksOptions = { cacheDir?: string }

const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter']

const CHURCH_GAP = 2400 // metres between two churches
const MILL_GAP = 700 // between two mills
const MIXED_GAP = 300 // between a church and a mill
const HEART = 900 // a hub moves onto a church at most this far from its centre

type Element = { type?: string, id?: number, lat?: number, lon?: number, center?: { lat: number, lon: number }, tags?: Record<string, string> }
type Answer = { elements?: Element[], remark?: string }

function query(bbox: Bbox): string {
  const [x0, y0, x1, y1] = bbox
  const c = [fromRD(x0, y0), fromRD(x1, y0), fromRD(x0, y1), fromRD(x1, y1)]
  const lats = c.map(v => v[0] ?? 0), lngs = c.map(v => v[1] ?? 0)
  const bb = [Math.min(...lats), Math.min(...lngs), Math.max(...lats), Math.max(...lngs)].map(v => v.toFixed(4)).join(',')
  return `[out:json][timeout:90];(nwr["building"~"^(church|cathedral)$"](${bb});nwr["man_made"="windmill"](${bb}););out center tags;`
}

// A 200 with a runtime-error remark is Overpass timing out inside the query: a failed host, not an answer.
function read(bytes: Uint8Array): Element[] {
  const answer = JSON.parse(new TextDecoder().decode(bytes)) as Answer
  if (answer.remark?.includes('runtime error')) throw new Error(answer.remark)
  if (!Array.isArray(answer.elements)) throw new Error('no elements in the answer')
  return answer.elements
}

// An HTML error page or a runtime-error remark must never be cached as the host's answer.
function isAnswer(bytes: Uint8Array): boolean {
  try {
    read(bytes)
    return true
  } catch {
    return false
  }
}

function toRaw(elements: Element[]): RawMark[] {
  const out: RawMark[] = []
  for (const e of elements) {
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon
    if (lat === undefined || lon === undefined || e.type === undefined || e.id === undefined) continue
    const [x = 0, y = 0] = toRD(lat, lon)
    out.push({ id: `${e.type}/${e.id}`, x, y, tags: e.tags ?? {} })
  }
  return out
}

// The elements of a query are kept apart from the client's cache, which keys on the host:
// a query a fallback host answered must not be asked of the first host again on a rerun.
const cacheFile = (dir: string, q: string): string => join(dir, 'overpass', `${createHash('sha256').update(q).digest('hex')}.json`)

async function readCache(path: string): Promise<Element[] | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as Element[]
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

async function writeCache(path: string, elements: Element[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(tmp, JSON.stringify(elements))
    await rename(tmp, path)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
}

// Raw churches and windmills in an RD bbox; each Overpass host in turn until one answers.
export async function marks(client: Client, bbox: Bbox, options: MarksOptions = {}): Promise<RawMark[]> {
  const q = query(bbox)
  const path = cacheFile(options.cacheDir ?? defaultCacheDir(), q)
  const cached = await readCache(path)
  if (cached) return toRaw(cached)
  const failures: string[] = []
  for (const url of OVERPASS) {
    try {
      const elements = read(await client.post(url, `data=${encodeURIComponent(q)}`, isAnswer))
      await writeCache(path, elements)
      return toRaw(elements)
    } catch (e) {
      failures.push(`${new URL(url).host}: ${(e as Error).message}`)
    }
  }
  throw new Error(`Overpass failed on every host for bbox ${bbox.join(',')}:\n${failures.join('\n')}`)
}

const placeKey = (p: Place): string => `${p.n}|${Math.round(p.x / 500)}|${Math.round(p.y / 500)}`
const byKey = <T>(key: (v: T) => string) => (a: T, b: T): number => {
  const ka = key(a), kb = key(b)
  return ka < kb ? -1 : ka > kb ? 1 : 0
}

// One per key, the same one whatever the input order: the westmost, then southmost, then lowest class wins.
function unique<T extends { x: number, y: number, c?: number }>(list: T[], key: (v: T) => string): T[] {
  const seen = new Map<string, T>()
  for (const v of [...list].sort((a, b) => a.x - b.x || a.y - b.y || (a.c ?? 0) - (b.c ?? 0))) if (!seen.has(key(v))) seen.set(key(v), v)
  return [...seen.values()].sort(byKey(key))
}

const isMill = (m: RawMark): boolean => m.tags.man_made === 'windmill'
const gone = (m: RawMark): boolean => m.tags.ruins === 'yes' || m.tags.disused === 'yes' || m.tags['windmill:type'] === 'windpump'

// Marks thinned over the whole country (the church nearest a place centre first: it becomes
// the heart of that place), and one hub per place, on its church when one stands near.
// Duplicates from overlapping regions count once, and the input order never matters.
export function thin(places: Place[], raw: RawMark[]): { marks: Mark[], hubs: Hub[] } {
  const all = unique(places, placeKey)
  const centres = all.filter(p => p.c < 3)
  const cand = unique(raw, m => m.id)
    .filter(m => !(isMill(m) && gone(m)))
    .map(m => ({ id: m.id, c: isMill(m) ? 1 : 0, x: m.x, y: m.y, d: Math.min(1e9, ...centres.map(p => Math.hypot(p.x - m.x, p.y - m.y))) }))
    .sort((a, b) => a.d - b.d || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  const marks: Mark[] = []
  for (const { c, x, y } of cand) {
    if (marks.some(o => Math.hypot(o.x - x, o.y - y) < (o.c === c ? (c ? MILL_GAP : CHURCH_GAP) : MIXED_GAP))) continue
    marks.push({ c, x, y })
  }

  const churches = marks.filter(m => m.c === 0)
  const hubs: Hub[] = all.map((p) => {
    let hx = p.x, hy = p.y, best = Math.min((REACH[p.c] ?? 0) * 0.6, HEART)
    if (p.c < 3) {
      for (const m of churches) {
        const d = Math.hypot(m.x - p.x, m.y - p.y)
        if (d < best) { best = d; hx = m.x; hy = m.y }
      }
    }
    return { c: p.c, x: hx, y: hy }
  })
  return { marks, hubs }
}
