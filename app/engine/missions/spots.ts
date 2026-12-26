// Each pose was probed over the real heightfield: the sight line clears the
// ground and the pitch is inside the flyer's 30 degree limit. Elevations are
// above sea level so a pose does not move while terrain tiles stream in.
import type { CameraName, SpotNeed, TimeOfDay, Weather } from '../api/state'
import { DOG_FROM, DOG_TO, HABITATS, placeList } from '../animals/habitats'

export type Subject = 'none' | 'train' | 'ibex' | 'chamois' | 'dog' | 'cow' | 'eagle'

/** The ibex herd the postcard shows. */
export const IBEX_SPOT_HABITAT = HABITATS.ibex[0]!

export interface PostcardSpot {
  id: string
  title: string
  hint: string
  lat: number
  lon: number
  elevation: number
  lookLat: number
  lookLon: number
  lookElevation: number
  /** Metres. */
  positionTolerance: number
  /** Degrees. */
  angleTolerance: number
  subject: Subject
  time?: TimeOfDay
  weather?: Weather
  /** Any camera when absent. */
  camera?: CameraName
  /** For the scripted run: where a train is put before the shot. */
  trainAt?: { lat: number; lon: number }
}

export const SPOTS: readonly PostcardSpot[] = [
  {
    id: 'brusio-spiral',
    title: 'Brusio spiral',
    hint: 'High above the Brusio circular viaduct, 700 m to its north.',
    lat: 46.2605,
    lon: 10.1279,
    elevation: 1100,
    lookLat: 46.2542175,
    lookLon: 10.1278742,
    lookElevation: 717,
    positionTolerance: 150,
    angleTolerance: 15,
    subject: 'train',
    trainAt: { lat: 46.2542175, lon: 10.1278742 },
  },
  {
    id: 'alp-grum-loop',
    title: 'Alp Grüm loop',
    hint: 'Over Cavaglia, looking up at the loop below Alp Grüm.',
    lat: 46.35898,
    lon: 10.05204,
    elevation: 2085,
    lookLat: 46.37312,
    lookLon: 10.03216,
    lookElevation: 2074,
    positionTolerance: 250,
    angleTolerance: 15,
    subject: 'train',
    trainAt: { lat: 46.37312, lon: 10.03216 },
  },
  {
    id: 'lago-bianco',
    title: 'Lago Bianco',
    hint: 'Over Lej Nair, looking down Lago Bianco to Ospizio Bernina.',
    lat: 46.4178,
    lon: 10.0169,
    elevation: 2566,
    lookLat: 46.39884,
    lookLon: 10.02419,
    lookElevation: 2243,
    positionTolerance: 250,
    angleTolerance: 15,
    subject: 'none',
  },
  {
    id: 'morteratsch',
    title: 'Morteratsch glacier',
    hint: 'Over the valley south of Morteratsch, facing the glacier.',
    lat: 46.44639,
    lon: 9.93655,
    elevation: 2406,
    lookLat: 46.41491,
    lookLon: 9.93406,
    lookElevation: 2277,
    positionTolerance: 300,
    angleTolerance: 12,
    subject: 'none',
  },
  {
    id: 'poschiavo-night',
    title: 'Poschiavo at night',
    hint: 'On the slope north-east of Poschiavo, above the village.',
    lat: 46.3335,
    lon: 10.066,
    elevation: 1586,
    lookLat: 46.3245,
    lookLon: 10.0575,
    lookElevation: 1015,
    positionTolerance: 200,
    angleTolerance: 15,
    subject: 'none',
    time: 'night',
  },
  {
    id: 'ospizio-snow',
    title: 'Ospizio Bernina in snow',
    hint: 'Over the east shore of Lago Bianco, facing the summit station.',
    lat: 46.4125,
    lon: 10.0228,
    elevation: 2439,
    lookLat: 46.40876,
    lookLon: 10.01986,
    lookElevation: 2254,
    positionTolerance: 150,
    angleTolerance: 18,
    subject: 'none',
    weather: 'snow',
  },
  {
    id: 'lago-di-poschiavo',
    title: 'Lago di Poschiavo',
    hint: 'From a train on the west shore of Lago di Poschiavo, across the lake.',
    lat: 46.28043,
    lon: 10.08528,
    elevation: 990,
    // Square across the lake from the track, which runs south-east here.
    // The ride camera looks 48 degrees off the direction of travel toward
    // the window, so a train running either way looks about 42 degrees to
    // one side of this; the tolerance takes both, and a view turned toward
    // the lake by hand.
    lookLat: 46.28447,
    lookLon: 10.09225,
    lookElevation: 962,
    positionTolerance: 300,
    angleTolerance: 65,
    subject: 'none',
    time: 'golden',
    camera: 'ride',
    trainAt: { lat: 46.28043, lon: 10.08528 },
  },
  {
    id: 'ibex-herd',
    title: `Ibex on ${IBEX_SPOT_HABITAT.name}`,
    hint: `On the scree of ${IBEX_SPOT_HABITAT.name}, near the herd.`,
    lat: 46.45541,
    lon: 9.9664,
    elevation: 2602,
    lookLat: 46.45561,
    lookLon: 9.96575,
    lookElevation: 2603,
    positionTolerance: 60,
    angleTolerance: 25,
    subject: 'ibex',
  },
  {
    id: 'bernese-dog',
    title: `The dog at ${DOG_TO}`,
    hint: `At ${DOG_TO} station, where the dog rests.`,
    lat: 46.4414,
    lon: 9.9824,
    elevation: 2109,
    lookLat: 46.44186,
    lookLon: 9.98237,
    lookElevation: 2083,
    positionTolerance: 60,
    angleTolerance: 25,
    subject: 'dog',
  },
  {
    id: 'tirano-dawn',
    title: 'Tirano at dawn',
    hint: 'On the hill north-west of Tirano, over the end of the line.',
    lat: 46.224,
    lon: 10.156,
    elevation: 708,
    lookLat: 46.21574,
    lookLon: 10.16661,
    lookElevation: 430,
    positionTolerance: 200,
    angleTolerance: 15,
    subject: 'none',
    time: 'dawn',
  },
]

export const ANIMAL_ENTRIES = [
  { id: 'animal-ibex', subject: 'ibex', title: 'Alpine ibex', hint: `Herds live on the scree of ${placeList('ibex')}, above 2500 m.` },
  { id: 'animal-chamois', subject: 'chamois', title: 'Chamois', hint: `Small herds on the steep slopes of ${placeList('chamois')}. They bound away if you fly too close.` },
  { id: 'animal-dog', subject: 'dog', title: 'Bernese mountain dog', hint: `Trots beside the track between ${DOG_FROM} and ${DOG_TO}.` },
  { id: 'animal-cow', subject: 'cow', title: 'Brown Swiss cow', hint: `Herds graze the summer pastures of ${placeList('cow')} from spring to autumn. Follow the bells.` },
  { id: 'animal-eagle', subject: 'eagle', title: 'Golden eagle', hint: `Circles over the ridges of ${placeList('eagle')} on fair afternoons, or rests on a crag nearby.` },
] as const

export function spotNeeds(spot: PostcardSpot): SpotNeed[] {
  const needs: SpotNeed[] = []
  if (spot.camera) needs.push(`camera:${spot.camera}`)
  if (spot.time) needs.push(`time:${spot.time}`)
  if (spot.weather) needs.push(`weather:${spot.weather}`)
  if (spot.subject !== 'none') needs.push(`subject:${spot.subject}`)
  return needs
}

/** '' when every condition holds. A null `subjectInFrame` skips the subject test. */
export function missingNeed(
  spot: PostcardSpot,
  now: { camera: CameraName; time: TimeOfDay; weather: Weather },
  subjectInFrame: boolean | null,
): SpotNeed | '' {
  if (spot.camera && now.camera !== spot.camera) return `camera:${spot.camera}`
  if (spot.time && now.time !== spot.time) return `time:${spot.time}`
  if (spot.weather && now.weather !== spot.weather) return `weather:${spot.weather}`
  if (spot.subject !== 'none' && subjectInFrame === false) return `subject:${spot.subject}`
  return ''
}

const TIME_WORDS: Record<TimeOfDay, string> = {
  dawn: 'at dawn',
  morning: 'in the morning',
  noon: 'at noon',
  golden: 'at golden hour',
  dusk: 'at dusk',
  night: 'at night',
}
const WEATHER_WORDS: Record<Weather, string> = {
  clear: 'in clear weather',
  fog: 'in fog',
  overcast: 'under cloud',
  rain: 'in rain',
  snow: 'in snow',
  storm: 'in a storm',
}
const CAMERA_WORDS: Record<CameraName, string> = {
  fly: 'Take it from the flight camera',
  drive: 'Take it from the car camera',
  train: 'Take it from the train camera',
  ride: 'Take it riding a train',
  cinematic: 'Take it from the cinematic camera',
}
const SUBJECT_WORDS: Record<string, string> = { train: 'a train', ibex: 'an ibex', chamois: 'a chamois', dog: 'the dog', cow: 'a cow', eagle: 'an eagle' }

export function needWords(need: SpotNeed): string {
  const [kind, value] = need.split(':') as [string, string]
  if (kind === 'time') return `Come back ${TIME_WORDS[value as TimeOfDay]}`
  if (kind === 'weather') return `Come back ${WEATHER_WORDS[value as Weather]}`
  if (kind === 'camera') return CAMERA_WORDS[value as CameraName]
  return `Needs ${SUBJECT_WORDS[value]} in view`
}
