/**
 * What the page URL asks of the engine, read once at start, so no system
 * reads `location` itself. The render settings have their own reader in
 * `render/settings.ts`.
 */
import { isTimeOfDay, type TimeOfDay } from '../weather/daylight'
import { RIDE_LOOKS, type RideLook } from '../systems/cameras/looks'
import { WEATHERS } from '../weather/director'
import type { FlightPreset } from '../flight/presets'
import type { DeviceMode } from '../render/gpu-device'
import { CAMERA_NAMES, type CameraName, type Weather } from './state'

export interface StartOptions {
  /** `?preset=`: a flight preset name (`flight/presets.ts`), null for the default start. */
  preset: string | null
  /** `?time=`: the start time; noon when missing or unknown. */
  time: TimeOfDay
  /** False with `?detail=0`: no swissALTI3D patches. */
  detail: boolean
  /** False with `?town=0`: no houses, streets or props, for before and after timings. */
  town: boolean
  /** False with `?landmarks=0`: the landmark models hidden. */
  landmarks: boolean
  /** False with `?roads=0`: no main roads, road furniture or cars. */
  roads: boolean
  /** False with `?stones=0`: no scree stones, for before and after timings. */
  stones: boolean
  /** False with `?windfx=0`: no wind curls or speed lines, whatever this browser stored. */
  windFx: boolean
  /** `?device=compatibility`: a compatibility-level WebGPU device, as some GPU drivers give; `?device=none`: act as a browser without WebGPU. */
  device: DeviceMode
  /** `?cam=`: the camera to start in; `fly` when missing or unknown, and with `?cam=follow`. */
  camera: CameraName
  /** True with `?cam=follow`, and on the plain start (no `?cam=`, `?preset=`, `?pose=` or `?trainView=`): flight starts beside the nearest train. */
  follow: boolean
  /** `?trainTime=`: the train clock at the start, timetable seconds; null puts a train where the preset looks. */
  trainTime: number | null
  /** `?look=`: with `?cam=ride`, which way the rider looks, as seen facing the way the train runs. */
  look: RideLook | ''
  /** `?unit=` and `?car=`: with `?cam=ride`, the train and car to start in. */
  rideUnit: number | null
  rideCar: number | null
  /** `?cabin=`: with `?cam=ride`, the cable car cabin to start in, by index; null rides a train. */
  cabin: number | null
  /** `?cableAt=`: the cable cars' line clock, seconds, held there for shots; null runs it. */
  cableAt: number | null
  /** `?introAt=`: seconds into the intro flight, held there, for shots; null for none. */
  introAt: number | null
  /** False with `?life=0`: no animals or people, for timings. */
  life: boolean
  /** `?lifeAt=`: seconds to hold the people's clock at, for fixed shots; null when missing. */
  lifeAt: number | null
  /** `?weather=`: the start weather; clear when missing or unknown. */
  weather: Weather
  /** True with `?living=1`: the clock flows from the morning and the weather follows the day's plan. */
  living: boolean
  /** False with `?music=v1`: the native score instead of the composed one. */
  score: boolean
  /** True with `?shot=`: a pinned review shot, which the test hooks can move with `__setShot`. */
  shot: boolean
  /** With `?shot=`, true with `?peaks=1`: the peak name boards, which pinned shots leave out. */
  peaks: boolean
  /** `?pose=lat,lon,above,lookLat,lookLon`: a start of its own in place of the preset; `above` is metres over the floor. */
  pose: FlightPreset | null
  /** `?trainView=`: metres from the first train to start the view at, looking at it; null for none. */
  trainView: number | null
  /** `?eagle=`: the golden eagle as the start (`free`, the default on the plain start), in race-mode flight (`race`), or the drone (`off`, `?eagle=0`, the default with `?shot=`, `?cam=`, `?preset=`, `?pose=`, `?trainView=` or `?introAt=`). */
  eagle: EagleStart
}

export type EagleStart = 'off' | 'free' | 'race'

function readEagle(value: string | null, plain: boolean): EagleStart {
  if (value === 'race') return 'race'
  if (value === '0' || value === 'off') return 'off'
  if (value === '1' || value === 'free') return 'free'
  return plain ? 'free' : 'off'
}

function finiteOrNull(value: string | null): number | null {
  if (value === null || value.trim() === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function pick<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : fallback
}

export function readStartOptions(search: string): StartOptions {
  const params = new URLSearchParams(search)
  const time = params.get('time')
  const introAt = finiteOrNull(params.get('introAt'))
  return {
    preset: params.get('preset'),
    time: isTimeOfDay(time) ? time : 'noon',
    detail: params.get('detail') !== '0',
    town: params.get('town') !== '0',
    landmarks: params.get('landmarks') !== '0',
    roads: params.get('roads') !== '0',
    stones: params.get('stones') !== '0',
    windFx: params.get('windfx') !== '0',
    device: pick<DeviceMode>(params.get('device'), ['auto', 'compatibility', 'none'], 'auto'),
    camera: pick(params.get('cam'), CAMERA_NAMES, 'fly'),
    follow: params.get('cam') === 'follow' || !['cam', 'preset', 'pose', 'trainView'].some((key) => params.has(key)),
    trainTime: finiteOrNull(params.get('trainTime')),
    look: pick<RideLook | ''>(params.get('look'), RIDE_LOOKS, ''),
    rideUnit: finiteOrNull(params.get('unit')),
    rideCar: finiteOrNull(params.get('car')),
    cabin: finiteOrNull(params.get('cabin')),
    cableAt: finiteOrNull(params.get('cableAt')),
    introAt: introAt !== null && introAt >= 0 ? introAt : null,
    life: params.get('life') !== '0',
    lifeAt: Number.isFinite(Number(params.get('lifeAt') ?? NaN)) ? Number(params.get('lifeAt')) : null,
    weather: pick(params.get('weather'), WEATHERS, 'clear'),
    living: params.get('living') === '1',
    score: params.get('music') !== 'v1',
    shot: params.has('shot'),
    peaks: params.get('peaks') === '1',
    pose: readPose(params.get('pose')),
    trainView: finiteOrNull(params.get('trainView')),
    // A page that asks for a camera, a place or a shot keeps it; the plain start is the eagle's.
    eagle: readEagle(params.get('eagle'), !['shot', 'cam', 'preset', 'pose', 'trainView', 'introAt'].some((key) => params.has(key))),
  }
}

function readPose(value: string | null): FlightPreset | null {
  const n = (value ?? '').split(',').map(Number)
  if (n.length !== 5 || !n.every(Number.isFinite)) return null
  return { key: 'pose', label: 'Pose', lat: n[0]!, lon: n[1]!, above: n[2]!, lookLat: n[3]!, lookLon: n[4]!, lookAbove: 0, station: '' }
}
