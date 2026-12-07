import { covers, mountMap, nl } from '../src/index.js'
import type { HappyMap, MapMode, MapStart, Marker, MarkerKind, TileIndex } from '../src/index.js'

// The demo: the national cut, six places with made-up markers, a 3D/flat toggle and an English/Dutch toggle.
// Every URL is relative, so the page works under any folder (GitHub Pages serves it at /happy-maps/).

const CUT = 'tiles/brp2025-20261205'

type Place = MapStart & { id: string }
type Lang = 'en' | 'nl'

const PLACES: Place[] = [
  { id: 'amsterdam', label: 'Amsterdam', lat: 52.3728, lng: 4.8936 },
  { id: 'utrecht', label: 'Utrecht', lat: 52.0907, lng: 5.1214 },
  { id: 'groningen', label: 'Groningen', lat: 53.2194, lng: 6.5665 },
  { id: 'zwolle', label: 'Zwolle', lat: 52.5168, lng: 6.0830 },
  { id: 'middelburg', label: 'Middelburg', lat: 51.4988, lng: 3.6136 },
  { id: 'maastricht', label: 'Maastricht', lat: 50.8514, lng: 5.6910 }
]

// Made-up examples, never real places: a name per kind and language, put around each start at [east km, north km].
const NAMES: Record<Lang, Record<string, string>> = {
  en: {
    'self-harvest': 'Example garden',
    'veg-box': 'Example veg box',
    'community-farm': 'Example farm',
    'pick-your-own': 'Example flower field',
    'food-forest': 'Example food forest',
    orchard: 'Example orchard',
    'food-coop': 'Example food coop'
  },
  nl: {
    'self-harvest': 'Voorbeeldtuin',
    'veg-box': 'Voorbeeldpakket',
    'community-farm': 'Voorbeeldboerderij',
    'pick-your-own': 'Voorbeeldpluktuin',
    'food-forest': 'Voorbeeldvoedselbos',
    orchard: 'Voorbeeldboomgaard',
    'food-coop': 'Voorbeeldvoko'
  }
}
const AROUND: [kind: MarkerKind, east: number, north: number, highlight: boolean][] = [
  ['self-harvest', 2.6, -1.8, true],
  ['veg-box', -3.1, -2.4, false],
  ['community-farm', 4.8, 3.2, false],
  ['pick-your-own', -1.2, 3.9, false],
  ['food-forest', 6.4, -4.6, true],
  ['orchard', -5.8, 1.1, false],
  ['food-coop', 1.1, 0.9, false]
]
const KM_LAT = 1 / 110.6
const MIN_PER_KM = 4 // by bike, roughly

const markersOf = (place: Place): Marker[] => AROUND.map(([kind, east, north, highlight]) => {
  const min = Math.round(Math.hypot(east, north) * MIN_PER_KM)
  return {
    id: `${place.id}-${kind}`,
    name: `${NAMES[state.lang][kind] ?? NAMES[state.lang]['self-harvest']} ${place.label}`,
    kind,
    lat: place.lat + north * KM_LAT,
    lng: place.lng + east * KM_LAT / Math.cos(place.lat * Math.PI / 180),
    badge: `${min} min`,
    rank: min,
    highlight
  }
})

const $ = <T extends Element>(sel: string): T => {
  const found = document.querySelector<T>(sel)
  if (!found) throw new Error(`demo: ${sel} is not on the page`)
  return found
}

const query = new URLSearchParams(location.search)
const state = {
  place: PLACES.find((p) => p.id === query.get('place')) ?? PLACES[1],
  lang: (query.get('lang') === 'nl' ? 'nl' : 'en') as Lang,
  flat: query.get('mode') === 'flat'
}

const box = $<HTMLElement>('#map')
const why = $<HTMLElement>('#why')
const places = $<HTMLElement>('#places')
let map: HappyMap | null = null
let index: TileIndex | null = null

const remember = (): void => {
  const q = new URLSearchParams({ place: state.place.id })
  if (state.lang === 'nl') q.set('lang', 'nl')
  if (state.flat) q.set('mode', 'flat')
  history.replaceState(null, '', `?${q}`)
}

const pressed = (attr: string, value: string): void => {
  for (const b of document.querySelectorAll<HTMLButtonElement>(`[data-${attr}]`)) b.setAttribute('aria-pressed', String(b.dataset[attr] === value))
}

const showMode = (mode: MapMode, reason: string): void => {
  pressed('mode', mode)
  why.textContent = reason
  why.hidden = !reason
}

for (const place of PLACES) {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'chip'
  b.dataset.place = place.id
  b.textContent = place.label
  b.addEventListener('click', () => go(place))
  places.append(b)
}

const go = (place: Place): void => {
  state.place = place
  pressed('place', place.id)
  remember()
  if (!map || !index) return
  if (!covers(index, place.lat, place.lng)) throw new Error(`demo: the cut has no land at ${place.label}`)
  map.setMarkers(markersOf(place))
  map.setStart(place)
}

// Mounts can overlap when the language is switched quickly: only the latest one keeps its map.
let mounting = 0
const mount = async (): Promise<void> => {
  if (!index) return
  const ticket = ++mounting
  map?.destroy()
  map = null
  const place = state.place
  pressed('place', place.id)
  pressed('lang', state.lang)
  const mounted = await mountMap(box, {
    tiles: { url: CUT, index },
    markers: markersOf(place),
    start: place,
    strings: state.lang === 'nl' ? nl : undefined,
    mode: state.flat ? 'flat' : undefined,
    maxRank: 30,
    onMode: showMode
  })
  if (ticket !== mounting) return mounted.destroy()
  map = mounted
  if (state.place !== place) go(state.place)
}

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
  b.addEventListener('click', () => {
    const mode = b.dataset.mode === 'flat' ? 'flat' : '3d'
    state.flat = mode === 'flat'
    remember()
    map?.setMode(mode)
  })
}

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-lang]')) {
  b.addEventListener('click', () => {
    const lang: Lang = b.dataset.lang === 'nl' ? 'nl' : 'en'
    if (lang === state.lang) return
    state.lang = lang
    document.documentElement.lang = lang
    remember()
    void mount()
  })
}

const start = async (): Promise<void> => {
  const res = await fetch(`${CUT}/index.json`)
  if (!res.ok) throw new Error(`demo: the tile index did not load (${res.status})`)
  index = await res.json() as TileIndex
  document.documentElement.lang = state.lang
  await mount()
}

void start().catch((error: unknown) => {
  console.error('demo: the map did not start', error)
  why.textContent = 'The map did not load.'
  why.hidden = false
})
