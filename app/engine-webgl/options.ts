import type { ReviewView } from './models/review'
import { START_PRESET, type FlightPreset } from '../engine/flight/presets'
import { WORLD_VIEWS, type WorldView } from './presets'
import { parseUltraParts, type UltraParts } from '../engine/render-plan'
import { CAMERA_NAMES, SEASONS, type CameraName, type QualityLevel, type Season, type TimeOfDay, type Weather } from '../engine/api/state'

export interface SceneOptions {
  preset: string
  time: TimeOfDay
  /** Set from `?time=` as a number from 0 (dawn) to 1 (night), or null when it named a time. */
  dayTime: number | null
  weather: Weather
  /** True when the URL names no time, weather or shot: the clock flows and the weather runs. */
  living: boolean
  camera: CameraName
  shot: number
  /** True when `shot` was in the URL: a plain visit resolves `shot` to 1 as well. */
  pinned: boolean
  quality: QualityLevel | null
  ultra: boolean
  ultraParts: UltraParts | null
  scale: number | null
  model: string
  view: ReviewView
  worldView: WorldView
  /** True when `?view=` named a world view; the flight camera then starts at it. */
  worldViewSet: boolean
  /** Set from `?trainTime=`, timetable seconds; null puts a train where the preset looks. */
  trainTime: number | null
  /** Set from `?trainView=`, metres; places the camera that far from train 0's middle car. */
  trainView: number | null
  look: RideLook | ''
  /** Set from `?cabin=`: with `?cam=ride`, the cable car cabin to start in, by index. */
  cabin: number | null
  /** Set from `?unit=` and `?car=`: with `?cam=ride`, the train unit and the car of it to start in. */
  rideUnit: number | null
  rideCar: number | null
  /** Seconds: plays the first flight held at that moment. Null for none. */
  introAt: number | null
  season: Season | null
  /** `above` is metres over the ground. Null for none. */
  pose: FlightPreset | null
  /** A pinned shot leaves the boards out unless `?peaks=1`, so its image does not change with them. */
  peaks: boolean
  windFx: boolean
  /** `?record=1`: installs `window.__record` for the frame-by-frame video recorder. */
  record: boolean
}

export const RIDE_LOOKS = ['forward', 'left', 'right', 'back', 'up', 'ahead-left', 'ahead-right'] as const
export type RideLook = (typeof RIDE_LOOKS)[number]

function finiteOrNull(value: string | null): number | null {
  const number = Number.parseFloat(value ?? '')
  return Number.isFinite(number) ? number : null
}

const TIMES: TimeOfDay[] = ['dawn', 'morning', 'noon', 'golden', 'dusk', 'night']
const WEATHERS: Weather[] = ['clear', 'fog', 'overcast', 'rain', 'snow', 'storm']
const CAMERAS = CAMERA_NAMES.filter((name) => name !== 'drive') as CameraName[]
const QUALITIES: QualityLevel[] = ['low', 'medium', 'high']
const VIEWS: ReviewView[] = ['front', 'side', 'threequarter', 'aerial']

/** One folder at most, so a shot URL cannot walk out of `public/models/`. */
const MODEL_NAME = /^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)?$/

function pick<T extends string>(value: string | null, allowed: T[], fallback: T): T {
  return value !== null && (allowed as string[]).includes(value) ? (value as T) : fallback
}

/** Render scale accepted from the URL. Below 0.25 the page is unreadable. */
const MIN_URL_SCALE = 0.25
const MAX_URL_SCALE = 1

/** Unknown values fall back to the defaults, so a typo in a shot URL still renders. */
export function readOptions(search: string): SceneOptions {
  const params = new URLSearchParams(search)
  const rawShot = params.get('shot')
  const shot = Number.parseInt(rawShot ?? '1', 10)
  const rawScale = params.get('scale')
  const scale = Number.parseFloat(rawScale ?? '')

  return {
    // A plain visit to `/` opens in flight over the track above Cadera.
    preset: params.get('preset') ?? START_PRESET,
    time: pick(params.get('time'), TIMES, 'noon'),
    dayTime: (() => {
      const value = finiteOrNull(params.get('time'))
      return value !== null && value >= 0 && value <= 1 ? value : null
    })(),
    weather: pick(params.get('weather'), WEATHERS, 'clear'),
    living: !params.has('time') && !params.has('weather') && rawShot === null,
    camera: pick(params.get('cam'), CAMERAS, 'fly'),
    shot: Number.isFinite(shot) && shot > 0 ? shot : 1,
    pinned: rawShot !== null,
    quality: params.get('quality') === 'ultra'
      ? 'high'
      : params.get('quality') !== null
        ? pick(params.get('quality'), QUALITIES, 'medium')
        : null,
    ultra: params.get('quality') === 'ultra',
    ultraParts: parseUltraParts(params.get('ultra')),
    scale:
      Number.isFinite(scale) && scale >= MIN_URL_SCALE && scale <= MAX_URL_SCALE ? scale : null,
    model: MODEL_NAME.test(params.get('model') ?? '') ? params.get('model')! : 'cube',
    view: pick(params.get('view'), VIEWS, 'threequarter'),
    worldView: pick(params.get('view'), WORLD_VIEWS, 'aerial'),
    worldViewSet: (WORLD_VIEWS as string[]).includes(params.get('view') ?? ''),
    trainTime: finiteOrNull(params.get('trainTime')),
    trainView: finiteOrNull(params.get('trainView')),
    look: pick<RideLook | ''>(params.get('look'), [...RIDE_LOOKS], ''),
    cabin: finiteOrNull(params.get('cabin')),
    rideUnit: finiteOrNull(params.get('unit')),
    rideCar: finiteOrNull(params.get('car')),
    introAt: (() => {
      const value = finiteOrNull(params.get('introAt'))
      return value !== null && value >= 0 ? value : null
    })(),
    season: (SEASONS as string[]).includes(params.get('season') ?? '') ? (params.get('season') as Season) : null,
    pose: readPose(params.get('pose')),
    peaks: params.get('peaks') === '1',
    windFx: params.get('windfx') !== '0',
    record: params.get('record') === '1',
  }
}

function readPose(value: string | null): FlightPreset | null {
  const n = (value ?? '').split(',').map(Number)
  if (n.length !== 5 || !n.every(Number.isFinite)) return null
  return { key: 'pose', label: 'Pose', lat: n[0]!, lon: n[1]!, above: n[2]!, lookLat: n[3]!, lookLon: n[4]!, lookAbove: 0, station: '' }
}
