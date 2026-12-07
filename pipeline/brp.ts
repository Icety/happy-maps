import { CROPS, fromRD } from '../src/geo.js'
import type { Client } from './http'
import type { Field, Ring } from './types'

// Fields: BRP Gewaspercelen (RVO, through PDOK, OGC API Features, CC0). The area is
// asked for in 10 km RD blocks, the bbox in WGS84, the answer in RD (crs 28992),
// following next links. The blocks lie on one country-wide grid (x and y multiples of
// 10 km), not on the box's own corner, so the same block is always the same request
// and any region after an nl run is served from the client's disk cache.

// RD metres: x0, y0, x1, y1.
export type Box = readonly [number, number, number, number]

export const BRP_URL = 'https://api.pdok.nl/rvo/gewaspercelen/ogc/v1/collections/brpgewas/items'
export const BRP_YEAR = 2025

const BLOCK = 10_000
const RD_CRS = 'http://www.opengis.net/def/crs/EPSG/0/28992'

type Position = number[]
type BrpFeature = {
  id: string | number
  properties: { category: string, gewas: string, jaar: number } // field names as the PDOK API sends them (crop, year)
  geometry: { type: 'Polygon', coordinates: Position[][] } | { type: 'MultiPolygon', coordinates: Position[][][] }
}
type BrpPage = { features: BrpFeature[], links?: { rel: string, href: string }[] }

// The BRP's own Dutch category and crop names (gewas) to a crop class; the patterns match its values.
const crop = (cat: string, g: string): number => {
  const s = g.toLowerCase()
  const is = (n: string): number => CROPS.indexOf(n)
  if (/sloot|water|poel/.test(s)) return -1 // ditches are left out: they made the land busy and were a third of the weight
  if (cat === 'Landschapselement') return /hout|bos|boom|heg|haag|struweel|singel|griend/.test(s) ? is('trees') : -1
  if (cat === 'Grasland' || /^gras/.test(s)) return is('grass')
  if (/ma[iï]s/.test(s)) return is('maize')
  if (/aardappel/.test(s)) return is('potato')
  if (/tarwe|gerst|rogge|haver|triticale|spelt|graan|koolzaad|raapzaad/.test(s)) return is('grain')
  if (/biet/.test(s)) return is('beet')
  if (/tulp|lelie|narcis|bloem|hyacint|dahlia|gladiool|krokus|iris|zantedeschia|pioen|bolgewas|knolgewas/.test(s)) return is('flower')
  if (/appel|peren|peer|fruit|kers|pruim|bes|bessen|druiven|noten|wijn|boomkwekerij|boomgroep|bomen|kwekerij|bos/.test(s)) return is('fruit')
  if (/ui|kool|wortel|peen|prei|sla|spinazie|boon|bonen|erwt|groente|pompoen|witlof|asperge|aardbei|kruid|knolselderij|courgette|cichorei/.test(s)) return is('vegetable')
  if (cat === 'Natuurterrein' || /natuur|heide|riet/.test(s)) return is('nature')
  if (cat === 'Braakland' || /braak|rand|onbeteeld/.test(s)) return is('fallow')
  return is('arable')
}

// geo.js is plain JavaScript; fromRD always answers [lat, lng].
const wgs = (x: number, y: number): [number, number] => fromRD(x, y) as [number, number]

const blockUrl = (bx: number, by: number): string => {
  const c = [wgs(bx, by), wgs(bx + BLOCK, by), wgs(bx, by + BLOCK), wgs(bx + BLOCK, by + BLOCK)]
  const lat = c.map((v) => v[0])
  const lng = c.map((v) => v[1])
  const bb = [Math.min(...lng), Math.min(...lat), Math.max(...lng), Math.max(...lat)].map((v) => v.toFixed(5)).join(',')
  return `${BRP_URL}?f=json&limit=1000&crs=${encodeURIComponent(RD_CRS)}&bbox=${bb}`
}

const outer = (p: Position[][]): Ring => (p[0] ?? []).slice(0, -1).flatMap((v) => [Math.round(v[0]!), Math.round(v[1]!)])

const parse = (buf: Uint8Array, url: string): BrpPage => {
  const page = JSON.parse(new TextDecoder().decode(buf)) as BrpPage
  if (!Array.isArray(page.features)) throw new Error(`BRP answered without features: ${url}`)
  return page
}

// Every parcel in the block once, as one Field per polygon part (<id>, <id>_1, ...),
// its outer ring in whole RD metres. Ditches, water and non-wood landscape elements
// are left out. Fails when a parcel is not from the expected BRP year.
export async function brpFields(client: Client, box: Box, year: number = BRP_YEAR): Promise<Field[]> {
  const [x0, y0, x1, y1] = box
  const gx = Math.floor(x0 / BLOCK) * BLOCK
  const gy = Math.floor(y0 / BLOCK) * BLOCK
  const seen = new Set<string>()
  const list: Field[] = []
  for (let bx = gx; bx < x1; bx += BLOCK) {
    for (let by = gy; by < y1; by += BLOCK) {
      const asked = new Set<string>()
      let url: string | undefined = blockUrl(bx, by)
      while (url) {
        if (asked.has(url)) throw new Error(`BRP next link loops back to ${url}`)
        asked.add(url)
        const page = parse(await client.get(url), url)
        for (const f of page.features) {
          if (f.properties.jaar !== year) throw new Error(`BRP parcel ${f.id} is from ${f.properties.jaar}, expected ${year}`)
          const c = crop(f.properties.category, f.properties.gewas)
          const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates
          polys.forEach((p, i) => {
            const id = `${f.id}${i ? `_${i}` : ''}`
            if (seen.has(id)) return
            seen.add(id)
            if (c < 0) return
            list.push({ id, c, r: outer(p) })
          })
        }
        url = page.links?.find((l) => l.rel === 'next')?.href
      }
    }
  }
  return list
}
