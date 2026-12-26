// The only file under app/engine/ that touches Vue. It imports the reactivity
// primitive alone, never a component, so the engine stays renderer-agnostic.
import { shallowReactive } from 'vue'
import type { Medal } from '../bird/medals'
import type { PhotoFilter, PhotoFrame } from '../photo/look'
import type { TimeOfDay } from '../weather/daylight'

export type { Medal, TimeOfDay }

export type QualityLevel = 'low' | 'medium' | 'high'
export type Weather = 'clear' | 'fog' | 'overcast' | 'rain' | 'snow' | 'storm'
export type CameraName = 'fly' | 'drive' | 'train' | 'ride' | 'cinematic'
export const CAMERA_NAMES: readonly CameraName[] = ['fly', 'drive', 'train', 'ride', 'cinematic']
export type Season = 'summer' | 'autumn' | 'winter'
export const SEASONS: readonly Season[] = ['summer', 'autumn', 'winter']
/**
 * `loading` under the loading cover, `ready` on the first frame until the
 * start gesture, `waiting` while a replay waits for the ground.
 */
export type IntroPhase = 'off' | 'loading' | 'ready' | 'waiting' | 'playing'
export type InputDevice = 'keyboard' | 'touch' | 'gamepad'
/** Which button names a controller has printed on it. Nintendo swaps A and B, and X and Y. */
export type PadFamily = 'playstation' | 'xbox' | 'nintendo' | 'generic'

export type SpotNeed =
  | `time:${TimeOfDay}`
  | `weather:${Weather}`
  | `camera:${CameraName}`
  | 'subject:train'
  | 'subject:ibex'
  | 'subject:chamois'
  | 'subject:dog'
  | 'subject:cow'
  | 'subject:eagle'

export interface JournalEntry {
  id: string
  kind: 'postcard' | 'animal'
  title: string
  hint: string
  earned: boolean
  /** A small JPEG data URL of its latest photo, or '' when none was stored. */
  thumb: string
  /** The photo's id in the photo store, '' when none. Its full-size file is there when `full` is true. */
  photo: string
  full: boolean
  /** Local date of the photo, YYYY-MM-DD, '' when unknown. */
  date: string
  needs: SpotNeed[]
}

export interface GpuPassTime {
  name: string
  ms: number
}

export interface AlbumPhoto {
  id: string
  thumb: string
  full: boolean
  starred: boolean
  place: string
  date: string
}

// Every field is a primitive, so `shallowReactive` sees each assignment. Only
// `app/engine/` writes it.
// Units: `altitude` metres, `speed` km/h, `frameTime` ms, `renderScale` a share of
// the CSS pixel size, `heading` and `stationBearing` compass degrees (0 north, -Z),
// `pitch` and `bank` degrees (nose up and right wing up positive), `trainDistance`
// metres, `rideChainage` metres from St. Moritz (NaN when not riding), `dayTime` 0 at
// dawn to 1 at night and up to 1.1 before dawn, `clockHour` 0 to 24.
// `journal` is replaced whole on every change, never mutated.
export type RacePhaseName = 'off' | 'perch' | 'ready' | 'racing' | 'finished' | 'failed'

/** One race leg as the HUD shows it. Seconds unless named; NaN where a value does not exist yet. */
export interface RaceReadout {
  phase: RacePhaseName
  /** Station names of the leg's start and finish. */
  from: string
  to: string
  /** Metres along the line from the start perch to the race train's head at the drop, the head start the train has; NaN outside a race. */
  lead: number
  /** Seconds since the drop; frozen at the finish. */
  time: number
  /** Seconds ahead of the train at the eagle's place along the line, negative while behind; at the finish, against the train's arrival. */
  split: number
  /** True once the race train stands at the finish before the eagle. */
  trainArrived: boolean
  /** Why the race ended: '' while it runs, 'gate', 'landed' short, 'early' off the perch before the drop. */
  end: '' | 'gate' | 'landed' | 'early' | 'left'
  /** Par times from the drop: gold, silver, and bronze (the train's arrival). */
  gold: number
  silver: number
  bronze: number
  /** Best time saved for this leg. */
  best: number
  /** True when the finish just set the best time. */
  newBest: boolean
  medal: Medal
  /** The medal of the leg's best time, '' for none. */
  bestMedal: Medal
  /** The next medal up and the seconds missing for it, '' and NaN at gold. */
  nextMedal: Medal
  nextMargin: number
  /** In free flight near a start perch: the finish station of its leg, for the hint; '' otherwise. */
  startNear: string
  /** In free flight: metres to the nearest start perch, in steps of 10 m; Infinity otherwise. */
  startDistance: number
  /** On the results of a finished leg: the finish station of the next leg, which Continue races; '' when there is none. */
  next: string
}

export function emptyRace(): RaceReadout {
  return { phase: 'off', from: '', to: '', lead: NaN, time: 0, split: NaN, trainArrived: false, end: '', gold: NaN, silver: NaN, bronze: NaN, best: NaN, newBest: false, medal: '', bestMedal: '', nextMedal: '', nextMargin: NaN, startNear: '', startDistance: Infinity, next: '' }
}

/** A race leg, in line order, for the map and the journal: its start perch in world metres, the leg's id and stations, whether it is open, and the medal of its best time ('' for none). */
export interface RaceStart {
  id: string
  x: number
  z: number
  from: string
  to: string
  open: boolean
  medal: Medal
  /** Best time from the drop, seconds; NaN for none. */
  best: number
  /** When the best was flown, milliseconds since 1970 (UTC); NaN when unknown. */
  bestAt: number
  /** The current par from the drop, seconds; NaN when the leg has none. */
  gold: number
  silver: number
  bronze: number
}

export interface EngineState {
  /** The game shows: the loading screen may go. */
  ready: boolean
  /** True when the loading screen also waits for the opening view to be built and compiled after the first frame. */
  startHeld: boolean
  /** Share of that wait done, 0 to 1. */
  startProgress: number
  /** Why this browser cannot run the game on WebGPU, '' while it can; the page then shows a notice, not the game. */
  gpuUnsupported: string
  altitude: number
  altitudeAboveGround: number
  speed: number
  throttle: number
  heading: number
  pitch: number
  bank: number
  stationBearing: number
  nearestStation: string | null
  nearestStationDistance: number
  /** Metres above the sea of the nearest station's track, NaN when none is named. */
  nearestStationElevation: number
  camera: CameraName
  turningBack: boolean
  following: boolean
  trainDistance: number
  rideInRange: boolean
  /** Metres to the nearest cable car cabin's middle, Infinity when there are none. */
  cabinDistance: number
  /** True while riding in a cable car cabin rather than a train. */
  rideCable: boolean
  /** True while standing inside a ridden train, free to walk; sitting down is offered. */
  rideWalking: boolean
  /** True while seated inside a ridden train or cable car cabin; standing up is offered. */
  rideSeated: boolean
  rideChainage: number
  underwater: boolean
  brusioDistance: number
  notice: string
  noticeSerial: number
  time: TimeOfDay
  dayTime: number
  weather: Weather
  clockHour: number
  timeFlowing: boolean
  weatherChanging: boolean
  liveOn: boolean
  liveStatus: string
  quality: QualityLevel
  soundVolume: number
  soundMuted: boolean
  musicVolume: number
  musicOn: boolean
  audioLocked: boolean
  intro: IntroPhase
  introTime: number
  season: Season
  qualityAuto: boolean
  ultra: boolean
  ultraShadows: boolean
  ultraAO: boolean
  ultraTone: boolean
  ultraAvailable: boolean
  windFx: boolean

  spotNear: string
  spotAligned: boolean
  spotNeed: SpotNeed | ''
  photoUrl: string
  photoTitle: string
  photoResult: string
  /** Counts shutter presses on a phone, so the HUD flashes before the photo is ready. */
  photoShutter: number
  journal: readonly JournalEntry[]

  /** `photoFov` is vertical, in degrees. `album` is newest first; the files live in IndexedDB. */
  photoMode: boolean
  photoFrame: PhotoFrame
  photoFilter: PhotoFilter
  photoIntensity: number
  photoFov: number
  photoPlace: string
  photoView: number
  /** Photo mode's lens: f-number, and metres to the plane in focus (Infinity at infinity). */
  photoAperture: number
  photoFocus: number
  album: readonly AlbumPhoto[]

  paused: boolean

  input: InputDevice
  padFamily: PadFamily
  /** True while the player flies the golden eagle instead of the drone. */
  eagle: boolean
  /** The race leg the eagle is on; phase 'off' in free flight. Replaced whole on a change. */
  race: RaceReadout
  /** Start perches of the legs open to race, once the trains exist. */
  raceStarts: RaceStart[]
  /** True while the flown eagle stands or walks on the ground or a perch. */
  eagleGround: boolean
  /** True while a landing spot is outlined for the flown eagle, so E would land. */
  eagleOffered: boolean
  /** Rising air under the flown eagle, m/s in steps of 0.5; 0 for the drone. */
  eagleRising: number
  driveSpeedKmh: number
  driveGear: number
  driveRpmNorm: number
  driveCamView: 'chase' | 'hood' | 'bumper'
  driveOffRoad: boolean
  driveFlipped: boolean
  driveResetting: boolean
  driveResetFade: number
  /** Remaining tire traction margin 0..100% across loaded wheels. */
  driveGripPct: number
  /** Dominant surface under the tires. */
  driveSurface: string
  /** Per-wheel remaining grip margin 0..1 (FL, FR, RL, RR). */
  driveWheelGripFL: number
  driveWheelGripFR: number
  driveWheelGripRL: number
  driveWheelGripRR: number

  fps: number
  frameTime: number
  drawCalls: number
  triangles: number
  chunksInView: number
  renderScale: number
  /** MSAA samples the screen got; 0 when the context has none. */
  msaaSamples: number
  /** Level the foliage and terrain detail are drawn at; below `quality` when the governor cut it. Old engine only. */
  detailLevel: QualityLevel
  /** Distances the foliage draws to: detailed and model trees, grass blades, meadow. '' on the old engine. */
  foliageBands: string
  /** GPU ms per frame over every pass, 0 when the GPU has no timestamp queries. */
  gpuMs: number
  /** GPU ms per pass, in draw order; replaced whole on every change. */
  gpuPasses: readonly GpuPassTime[]
  /** Render graph tier: `high` or `ultra`, '' on an engine without one. */
  tier: string

  debugVisible: boolean
}

export const state: EngineState = shallowReactive<EngineState>({
  ready: false,
  startHeld: false,
  startProgress: 0,
  gpuUnsupported: '',
  altitude: 0,
  altitudeAboveGround: 0,
  speed: 0,
  throttle: 1,
  heading: 0,
  pitch: 0,
  bank: 0,
  stationBearing: NaN,
  nearestStation: null,
  nearestStationDistance: Infinity,
  nearestStationElevation: NaN,
  camera: 'fly',
  turningBack: false,
  following: false,
  trainDistance: Infinity,
  rideInRange: false,
  cabinDistance: Infinity,
  rideCable: false,
  rideWalking: false,
  rideSeated: false,
  rideChainage: NaN,
  underwater: false,
  brusioDistance: Infinity,
  notice: '',
  noticeSerial: 0,
  time: 'noon',
  dayTime: 0.4,
  weather: 'clear',
  clockHour: 13,
  timeFlowing: false,
  weatherChanging: false,
  liveOn: false,
  liveStatus: '',
  quality: 'medium',
  soundVolume: 0.4,
  soundMuted: false,
  musicVolume: 0.6,
  musicOn: true,
  audioLocked: false,
  intro: 'off',
  introTime: 0,
  season: 'summer',
  qualityAuto: true,
  ultra: false,
  ultraShadows: true,
  ultraAO: true,
  ultraTone: true,
  ultraAvailable: false,
  windFx: true,

  spotNear: '',
  spotAligned: false,
  spotNeed: '',
  photoUrl: '',
  photoTitle: '',
  photoResult: '',
  photoShutter: 0,
  journal: [],

  photoMode: false,
  photoFrame: 'postcard',
  photoFilter: 'none',
  photoIntensity: 1,
  photoFov: 60,
  photoPlace: '',
  photoView: 0,
  photoAperture: 2.8,
  photoFocus: Infinity,
  album: [],

  paused: false,

  // A phone starts with touch, anything else with the keyboard, until the first input says otherwise.
  input: (globalThis as { matchMedia?: (query: string) => { matches: boolean } }).matchMedia?.('(pointer: coarse)').matches ? 'touch' : 'keyboard',
  padFamily: 'generic',
  eagle: false,
  race: emptyRace(),
  raceStarts: [],
  eagleGround: false,
  eagleOffered: false,
  eagleRising: 0,
  driveSpeedKmh: 0,
  driveGear: 1,
  driveRpmNorm: 0,
  driveCamView: 'chase',
  driveOffRoad: false,
  driveFlipped: false,
  driveResetting: false,
  driveResetFade: 0,
  driveGripPct: 100,
  driveSurface: 'asphalt',
  driveWheelGripFL: 1,
  driveWheelGripFR: 1,
  driveWheelGripRL: 1,
  driveWheelGripRR: 1,

  fps: 0,
  frameTime: 0,
  drawCalls: 0,
  triangles: 0,
  chunksInView: 0,
  renderScale: 1,
  msaaSamples: 0,
  detailLevel: 'low',
  foliageBands: '',
  gpuMs: 0,
  gpuPasses: [],
  tier: '',

  debugVisible: false,
})

/** One per train unit, `UNIT_COUNT` in `train/layout.ts`, which this file cannot import without three.js. */
export const MAP_TRAINS = 8
export const MAP_CABINS = 8

// Plain arrays, not reactive: the map reads them on its own animation frames.
// `player` is x, z and compass heading in radians; `trains` is x, z and the unit
// direction per running train; `cabins` is x, z per cabin.
export const mapLive = {
  player: new Float64Array(3),
  trains: new Float64Array(MAP_TRAINS * 4),
  trainCount: 0,
  cabins: new Float64Array(MAP_CABINS * 2),
  cabinCount: 0,
  serial: 0,
}

// Plain, not reactive: the race HUD reads it on its own animation frames.
// `fade` is 0 clear to 1 dark over a race's jump; `stamina` and `flow` are
// the flown eagle's, 0 to 1; `active` is true from getting ready to the results;
// the `finish` values place the finish's mark (`RaceLive` in systems/race).
export const raceLive = {
  fade: 0,
  active: false,
  stamina: 1,
  flow: 0,
  finishOn: false,
  finishX: 0.5,
  finishY: 0.5,
  finishAhead: true,
  finishSide: 1,
  finishDistance: 0,
}
