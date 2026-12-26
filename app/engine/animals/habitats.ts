// Where each animal lives. Placement reads these areas and the journal and
// postcard texts are written from the same names, so the two cannot drift.
import { toWorld } from '../geo'

export type HabitatSpecies = 'ibex' | 'chamois' | 'cow' | 'eagle'

export interface Habitat {
  /** The place as a player reads it on the map and in the journal. */
  name: string
  lat: number
  lon: number
  /** Metres: every animal of the area stands within this distance of the point. */
  radius: number
  /** Where the habitat is documented. Empty when no source could be found and the choice is ours. */
  source: string
}

const PONTRESINA_IBEX = 'https://www.pontresina.ch/de/guide/erlebniswelten/steinbock-paradies'
const ALBRIS_SCREE = 'https://www.suisse-rando.ch/de/wandervorschlaege/1195/Im-Reich-von-Alpenmohn-und-Steinbock'
const VAL_DA_FAIN = 'https://www.maps.engadin.ch/en/tour/mountain-hike/val-da-fain-fuorcla-pischa-paradis-hut/23436464/'
const VAL_DA_PILA = 'https://www.graubuenden.ch/en/tours/alp-grum-cavaglia-via-val-da-pila'
const ENGADIN_EAGLES = 'https://www.vogelwarte.ch/de/news/monitoring-des-steinadlers-im-engadin/'
const ROSEG_EAGLES = 'https://www.birdingtours.de/reisen/europa/schweiz/oberengadin-vogelbeobachtung-auf-dem-gipfel/'
const SUMMER_ALPS = 'https://corporate.migros.ch/en/story/why-do-cows-spend-time-on-the-alp'

/**
 * Each ibex and chamois point is the herd's home: the lowest open scree of the
 * slope, where the herd is seen from the valley. Cows and eagles are spread
 * over the whole circle.
 */
export const HABITATS: Record<HabitatSpecies, readonly Habitat[]> = {
  ibex: [
    { name: 'Piz Albris', lat: 46.4556, lon: 9.9657, radius: 320, source: `${PONTRESINA_IBEX} ${ALBRIS_SCREE}` },
    { name: 'Val Languard', lat: 46.48, lon: 9.9502, radius: 320, source: PONTRESINA_IBEX },
    { name: 'Val da Fain', lat: 46.4558, lon: 10.0065, radius: 320, source: VAL_DA_FAIN },
    { name: 'Piz Lagalb', lat: 46.424, lon: 10.017, radius: 320, source: '' },
  ],
  chamois: [
    { name: 'Val da Pila', lat: 46.372, lon: 10.025, radius: 400, source: VAL_DA_PILA },
    { name: 'Alp Languard', lat: 46.4917, lon: 9.9225, radius: 400, source: PONTRESINA_IBEX },
  ],
  cow: [
    { name: 'Alp Grüm', lat: 46.3751, lon: 10.0338, radius: 1200, source: SUMMER_ALPS },
    { name: 'Cavaglia', lat: 46.3672, lon: 10.0414, radius: 1200, source: '' },
    { name: 'La Rösa', lat: 46.4013, lon: 10.067, radius: 1200, source: '' },
    { name: 'Val Bernina', lat: 46.4407, lon: 9.9803, radius: 1500, source: '' },
    { name: 'Morteratsch', lat: 46.4507, lon: 9.9404, radius: 1500, source: '' },
    { name: 'Pontresina', lat: 46.49, lon: 9.9043, radius: 1500, source: '' },
    { name: 'Aurafreida', lat: 46.3734, lon: 10.0941, radius: 1200, source: '' },
  ],
  eagle: [
    { name: 'Val Roseg', lat: 46.445, lon: 9.875, radius: 3000, source: ROSEG_EAGLES },
    { name: 'Pontresina', lat: 46.485, lon: 9.935, radius: 3000, source: `${ROSEG_EAGLES} ${ENGADIN_EAGLES}` },
    { name: 'Val Bernina', lat: 46.43, lon: 9.99, radius: 3500, source: ENGADIN_EAGLES },
    { name: 'Alp Grüm', lat: 46.38, lon: 10.04, radius: 3500, source: '' },
  ],
}

/** The dog's route, between two stations in `track.bin`. */
export const DOG_FROM = 'Bernina Suot'
export const DOG_TO = 'Bernina Diavolezza'

export function habitatPoint(h: Habitat): { x: number; z: number } {
  const w = toWorld(h.lat, h.lon)
  return { x: w.x, z: w.z }
}

export interface HabitatArea {
  x: number
  z: number
  radius: number
}

const areas = new Map<HabitatSpecies, HabitatArea[]>()

/** The habitats of a species in world metres, in the order of `HABITATS`. */
export function habitatAreas(species: HabitatSpecies): readonly HabitatArea[] {
  let list = areas.get(species)
  if (!list) {
    list = HABITATS[species].map((h) => ({ ...habitatPoint(h), radius: h.radius }))
    areas.set(species, list)
  }
  return list
}

/** Index of the first habitat whose circle holds the point, or -1. */
export function habitatOf(species: HabitatSpecies, x: number, z: number): number {
  const list = habitatAreas(species)
  for (let k = 0; k < list.length; k++) {
    const a = list[k]!
    if ((a.x - x) ** 2 + (a.z - z) ** 2 <= a.radius * a.radius) return k
  }
  return -1
}

/** "A, B and C". */
export function placeList(species: HabitatSpecies): string {
  const names = [...new Set(HABITATS[species].map((h) => h.name))]
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}
