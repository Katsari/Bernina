// No Vue or DOM, so `npm run test:tips` runs the same rules in Node.
import { SEASONS, type CameraName, type Season, type TimeOfDay, type Weather } from '../engine/api/state'
import { allUltraParts, type UltraParts } from '../engine/render-plan'
import { say, type ControlDevice, type ControlMode } from './controls'

export type TipId =
  | 'postcard' | 'ride' | 'walk' | 'cable' | 'cinematic' | 'night' | 'pilot' | 'day'
  | 'thermal' | 'dive' | 'raceMap' | 'drone'
  | 'stamina' | 'flow' | 'gate'
export type DiscoveryId = 'ride' | 'cable' | 'pilot' | 'cinematic' | 'storm' | 'night' | 'lake' | 'brusio'

export interface KeyValueStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export const STORAGE_KEYS = {
  tipsSeen: 'bernina.tips.seen',
  tipsOff: 'bernina.tips.off',
  discoveries: 'bernina.discoveries',
  /** '1' once the first flight has played through or been skipped. */
  introSeen: 'bernina.intro.seen',
  onboarding: 'bernina.onboarding',
  season: 'bernina.season',
  /** Ultra and its effect switches, as JSON. */
  ultra: 'bernina.ultra',
  /** '1' once the touch hint of the move and look halves has shown. */
  touchZonesSeen: 'bernina.touchZones.seen',
} as const

/** Seconds with no tip after the world shows. */
export const QUIET_START_S = 10
export const TIP_SHOW_S = 6
export const TIP_GAP_S = 15
export const PILOT_AFTER_S = 60
/** Long enough to see the light move. */
export const DAY_AFTER_S = 150
/** Metres from the Brusio spiral's centre that count as near it, for the cinematic tip. Flight preset 4 starts 1.4 km out. */
export const BRUSIO_NEAR_M = 1500
/** Metres from the spiral's centre that count as flying it. The loop's radius is about 70 m. */
export const BRUSIO_OVER_M = 300
/** Seconds seated on a train ride before the walking tip. */
export const WALK_TIP_AFTER_S = 8
/** Must match `RIDE_RANGE` in `engine/cameras`. */
export const RIDE_RANGE_M = 150
/** Seconds of free eagle flight before each eagle tip, in the order they come. */
export const EAGLE_TIP_AFTER_S = { thermal: 45, dive: 90, raceMap: 150, drone: 240 } as const
/** Seconds into a race before each race tip. */
export const RACE_TIP_AFTER_S = { stamina: 8, flow: 35, gate: 70 } as const

export interface TipContext {
  elapsed: number
  flying: number
  /** Infinity before the first tip. */
  sinceLast: number
  busy: boolean
  touch: boolean
  camera: CameraName
  pilotView: boolean
  trainDistance: number
  /** Metres to the nearest cable car cabin. Missing counts as none near. */
  cabinDistance?: number
  brusioDistance: number
  time: TimeOfDay
  spotNear: boolean
  /** Missing counts as false. */
  timeFlowing?: boolean
  /** Seconds seated in a train on this ride; missing counts as not riding a train. */
  trainRide?: number
  /** What the player flies; missing counts as the drone. */
  mode?: ControlMode
  /** Seconds the eagle has flown free, out of a race; missing counts as 0. */
  eagleFlying?: number
  /** Seconds since the drop, while racing; missing counts as not racing. */
  raceTime?: number
}

interface Tip {
  id: TipId
  /** The tip shows only while the player flies one of these. */
  modes: readonly ControlMode[]
  when(c: TipContext): boolean
  text(device: ControlDevice): string
}

const DRONE: readonly ControlMode[] = ['drone']
const EAGLE: readonly ControlMode[] = ['eagle']
const RACE: readonly ControlMode[] = ['race']
const FREE: readonly ControlMode[] = ['eagle', 'drone']

/** In priority order: the fleeting chances first, since a postcard spot or a train passes by. */
export const TIPS: readonly Tip[] = [
  {
    id: 'postcard',
    modes: DRONE,
    when: (c) => c.spotNear,
    text: (d) => say(d, 'Press P when the postcard chip turns red', 'Tap Photo when the chip turns red', (b) => `Press ${b('south')} when the postcard chip turns red`),
  },
  {
    id: 'ride',
    modes: DRONE,
    when: (c) => c.trainDistance <= RIDE_RANGE_M && c.camera !== 'ride',
    text: (d) => say(d, 'Press R to ride this train', 'Ride this train: Menu, then Camera', (b) => `Press ${b('r1')} to ride this train`),
  },
  {
    // After a few seconds in the seat, so the view out of the window comes first.
    id: 'walk',
    modes: DRONE,
    when: (c) => c.camera === 'ride' && (c.trainRide ?? 0) >= WALK_TIP_AFTER_S,
    text: (d) =>
      say(d, 'Walk the train with W A S D, sit down with Space', 'Tap Stand up and walk with your left thumb, then Sit down', (b) => `Walk the train with ${b('lstick')}, sit down with ${b('l3')}`),
  },
  {
    id: 'cable',
    modes: DRONE,
    when: (c) => (c.cabinDistance ?? Infinity) <= RIDE_RANGE_M && c.camera !== 'ride',
    text: (d) => say(d, 'Press R to ride this cable car', 'Ride this cable car: Menu, then Camera', (b) => `Press ${b('r1')} to ride this cable car`),
  },
  {
    id: 'cinematic',
    modes: DRONE,
    when: (c) => c.brusioDistance <= BRUSIO_NEAR_M && c.camera !== 'cinematic',
    text: (d) => say(d, 'Press C for the cinematic camera', 'Tap with two fingers until the camera says Cinematic', (b) => `Press ${b('l1')} until the camera says Cinematic`),
  },
  {
    // Golden hour or dusk: at night the suggestion is already taken.
    id: 'night',
    modes: FREE,
    when: (c) => c.time === 'golden' || c.time === 'dusk',
    text: (d) => say(d, 'Try night: Menu, Time', 'Try night: Menu, Settings, Time', (b) => `Try night: ${b('start')}, then Menu, Time`),
  },
  {
    id: 'pilot',
    modes: DRONE,
    when: (c) => c.flying >= PILOT_AFTER_S && !c.pilotView,
    text: (d) => say(d, 'Press H for the pilot view', 'Try the pilot view: Menu, Settings, View', (b) => `Try the pilot view: ${b('start')}, then Menu, View`),
  },
  {
    id: 'stamina',
    modes: RACE,
    when: (c) => (c.raceTime ?? 0) >= RACE_TIP_AFTER_S.stamina,
    text: (d) =>
      say(
        d,
        'Each wingbeat on W or Space uses stamina, the left arc. Glide and ride rising air to save it.',
        'Each wingbeat uses stamina, the left arc. Glide and ride rising air to save it.',
        (b) => `Each ${b('r2')} wingbeat uses stamina, the left arc. Glide and ride rising air to save it.`,
      ),
  },
  {
    id: 'flow',
    modes: RACE,
    when: (c) => (c.raceTime ?? 0) >= RACE_TIP_AFTER_S.flow,
    text: (d) =>
      say(
        d,
        'Fly close to rock, masts and the train to fill the flow arc, then press Q for a tailwind.',
        'Fly close to rock, masts and the train to fill the flow arc, on the right.',
        (b) => `Fly close to rock, masts and the train to fill the flow arc, then press ${b('r1')} for a tailwind.`,
      ),
  },
  {
    id: 'gate',
    modes: RACE,
    when: (c) => (c.raceTime ?? 0) >= RACE_TIP_AFTER_S.gate,
    text: () => 'Finish by flying through the gold gate at the next station.',
  },
  {
    id: 'thermal',
    modes: EAGLE,
    when: (c) => (c.eagleFlying ?? 0) >= EAGLE_TIP_AFTER_S.thermal,
    text: () => 'Warm air rises over sunny slopes, and wind lifts off the slope it blows onto. Glide there to climb without flapping.',
  },
  {
    id: 'dive',
    modes: EAGLE,
    when: (c) => (c.eagleFlying ?? 0) >= EAGLE_TIP_AFTER_S.dive,
    text: (d) => say(d, 'Hold Shift to fold your wings and dive.', 'Pull your left thumb down to dive.', (b) => `Push ${b('rstick')} down to fold your wings and dive.`),
  },
  {
    id: 'raceMap',
    modes: EAGLE,
    when: (c) => (c.eagleFlying ?? 0) >= EAGLE_TIP_AFTER_S.raceMap,
    text: (d) =>
      say(
        d,
        'Press M for the map. Click a gold star to stand on that race start.',
        'Open the map in Menu. Tap a gold star to stand on that race start.',
        (_b, map) => `Press ${map} for the map. Pick a gold star to stand on that race start.`,
      ),
  },
  {
    id: 'drone',
    modes: EAGLE,
    when: (c) => (c.eagleFlying ?? 0) >= EAGLE_TIP_AFTER_S.drone,
    text: (d) =>
      say(d, 'Press B to fly the drone, with places and map travel.', 'The drone has places and map travel.', (b) => `Press ${b('r3')} to fly the drone, with places and map travel.`),
  },
  {
    // Last: it never goes stale, so any passing chance goes first.
    id: 'day',
    modes: FREE,
    when: (c) => c.timeFlowing === true && c.elapsed >= DAY_AFTER_S,
    text: (d) =>
      say(d, 'The day passes on its own. Pause it in Menu, Time.', 'The day passes on its own. Pause it in Menu, Settings, Time.', (b) => `The day passes on its own. Pause it with ${b('start')}, then Menu, Time.`),
  },
]

export function pickTip(c: TipContext, seen: ReadonlySet<TipId>, enabled: boolean): TipId | null {
  if (!enabled || c.busy || c.elapsed < QUIET_START_S || c.sinceLast < TIP_GAP_S) return null
  const mode = c.mode ?? 'drone'
  return TIPS.find((tip) => !seen.has(tip.id) && tip.modes.includes(mode) && tip.when(c))?.id ?? null
}

/** A tip `offer` returns is stored as seen at once, so a reload while it shows cannot bring it back. */
export class TipSession {
  private readonly seen: Set<TipId>
  private on: boolean

  constructor(private readonly store: KeyValueStore | null = defaultStore()) {
    this.seen = new Set(readList(STORAGE_KEYS.tipsSeen, store) as TipId[])
    this.on = readTipsOn(store)
  }

  get enabled(): boolean {
    return this.on
  }

  set enabled(on: boolean) {
    this.on = on
    writeTipsOn(on, this.store)
  }

  offer(c: TipContext): TipId | null {
    const id = pickTip(c, this.seen, this.on)
    if (id) {
      this.seen.add(id)
      writeList(STORAGE_KEYS.tipsSeen, [...this.seen], this.store)
    }
    return id
  }
}

export function tipText(id: TipId, device: ControlDevice): string {
  return TIPS.find((tip) => tip.id === id)!.text(device)
}

export interface DiscoveryContext {
  camera: CameraName
  /** True while the ride camera is in a cable car cabin. Missing counts as false. */
  rideCable?: boolean
  pilotView: boolean
  weather: Weather
  time: TimeOfDay
  underwater: boolean
  brusioDistance: number
}

export interface Discovery {
  id: DiscoveryId
  title: string
  hint(device: ControlDevice): string
  done(c: DiscoveryContext): boolean
  /** True when the hint's keys are the drone's, so the eagle is told to switch first. */
  drone?: boolean
}

/** A discovery's hint for what the player flies now. */
export function discoveryHint(discovery: Discovery, device: ControlDevice, eagle: boolean): string {
  const hint = discovery.hint(device)
  if (!eagle || !discovery.drone) return hint
  return `${say(device, 'Press B for the drone.', 'Fly the drone.', (b) => `Press ${b('r3')} for the drone.`)} ${hint}`
}

export const DISCOVERIES: readonly Discovery[] = [
  {
    id: 'ride',
    drone: true,
    title: 'Ride a train',
    hint: (d) => say(d, 'Fly close to a train and press R, or pick Ride with Camera in the menu.', 'Fly close to a train, then pick Ride with Camera in the menu.', (b) => `Fly close to a train and press ${b('r1')}.`),
    done: (c) => c.camera === 'ride' && c.rideCable !== true,
  },
  {
    id: 'cable',
    drone: true,
    title: 'Ride a cable car',
    hint: (d) =>
      say(
        d,
        'Fly close to a Diavolezza or Lagalb cabin and press R.',
        'Fly close to a Diavolezza or Lagalb cabin, then pick Ride with Camera in the menu.',
        (b) => `Fly close to a Diavolezza or Lagalb cabin and press ${b('r1')}.`,
      ),
    done: (c) => c.camera === 'ride' && c.rideCable === true,
  },
  {
    id: 'pilot',
    title: 'Fly in the pilot view',
    hint: (d) => say(d, 'Press H, or pick Pilot in Menu, View.', 'Pick Pilot in Menu, Settings, View.', (b) => `Press ${b('start')}, then pick Pilot in Menu, View.`),
    done: (c) => c.pilotView,
  },
  {
    id: 'cinematic',
    drone: true,
    title: 'Watch the cinematic camera',
    hint: (d) => say(d, 'Press C until it says Cinematic.', 'Tap with two fingers until it says Cinematic.', (b) => `Press ${b('l1')} until it says Cinematic.`),
    done: (c) => c.camera === 'cinematic',
  },
  {
    id: 'storm',
    title: 'See a storm',
    hint: (d) => say(d, 'Menu, Weather, all the way right.', 'Menu, Settings, Weather, all the way right.', (b) => `${b('start')}, then Menu, Weather, all the way right.`),
    done: (c) => c.weather === 'storm',
  },
  {
    id: 'night',
    title: 'Fly at night',
    hint: (d) => say(d, 'Menu, Time, all the way right.', 'Menu, Settings, Time, all the way right.', (b) => `${b('start')}, then Menu, Time, all the way right.`),
    done: (c) => c.time === 'night',
  },
  {
    id: 'lake',
    drone: true,
    title: 'Dive into a lake',
    hint: (d) => say(d, 'Press 3 for Poschiavo, then fly down into the clear lake.', 'Pick Poschiavo in Menu, Places, then fly down into the lake.', (_b, map) => `Press ${map} for the map, pick Lago di Poschiavo, then fly down into it.`),
    done: (c) => c.underwater,
  },
  {
    id: 'brusio',
    drone: true,
    title: 'Fly the Brusio spiral',
    hint: (d) => say(d, 'Press 4, then fly down over the loop.', 'Pick Brusio in Menu, Places, then fly down over the loop.', (_b, map) => `Press ${map} for the map, pick Brusio, then fly down over the loop.`),
    done: (c) => c.brusioDistance <= BRUSIO_OVER_M,
  },
]

export function newDiscoveries(c: DiscoveryContext, done: readonly string[]): DiscoveryId[] {
  return DISCOVERIES.filter((d) => !done.includes(d.id) && d.done(c)).map((d) => d.id)
}

/** One short line each, in the controls of the device the page guesses from its screen. The eagle's come first, since it is the start. */
export const EAGLE_LOADING_TIPS: readonly ((device: ControlDevice) => string)[] = [
  (d) => say(d, 'Steer with the mouse or A and D, and flap with W.', 'Steer with your thumbs, and climb with the left one.', (b) => `Steer with ${b('lstick')} and flap with ${b('r2')}.`),
  () => 'Sunny slopes and wind blowing onto a slope both lift you.',
  (d) => say(d, 'Race a train: land on its gold mast with E.', 'Race a train: tap Land at its glinting gold mast.', (b) => `Race a train: land on its gold mast with ${b('south')}.`),
  (d) => say(d, 'Press M, then a gold star, to stand on a race start.', 'On the map, a gold star puts you on its race start.', (_b, map) => `Press ${map}, then a gold star, to stand on a race start.`),
  (d) => say(d, 'After a bronze, Enter continues with the same train.', 'After a bronze, Continue races on with the same train.', (b) => `After a bronze, ${b('north')} continues with the same train.`),
  (d) => say(d, 'E lands on the outlined rock, roof, mast or train.', 'Tap Land to land on the outlined rock, roof, mast or train.', (b) => `${b('south')} lands on the outlined rock, roof, mast or train.`),
  (d) => say(d, 'Press B for the drone, with places and map travel.', 'Menu, then Fly the drone, gives places and map travel.', (b) => `Press ${b('r3')} for the drone, with places and map travel.`),
  (d) => say(d, 'Press ? for the controls of the eagle, races and the drone.', 'Menu, then Help, lists the controls.', (b) => `Press ${b('start')}, then Controls, for every button.`),
]

export const LOADING_TIPS: readonly ((device: ControlDevice) => string)[] = [
  (d) => say(d, 'Hold S to slow down and hover in place.', 'Slide the right edge down to hover in place.', (b) => `Hold ${b('l2')} to slow down and hover in place.`),
  (d) => say(d, 'Near a train, press R to ride inside it.', 'Near a train, open Menu, then Camera, to ride inside.', (b) => `Near a train, press ${b('r1')} to ride inside it.`),
  (d) => say(d, 'Near a cable car, press R to ride inside it.', 'Near a cable car, open Menu, then Camera, to ride it.', (b) => `Near a cable car, press ${b('r1')} to ride inside it.`),
  (d) => say(d, 'Press C to switch cameras.', 'Tap with two fingers to switch cameras.', (b) => `Press ${b('l1')} to switch cameras.`),
  (d) => say(d, 'Press H to see your height and direction.', 'See your height and direction in Menu, Settings, View.', (b) => `See your height and direction: ${b('start')}, then Menu, View.`),
  (d) => say(d, 'Find a postcard spot and press P to earn it.', 'Find a postcard spot and tap Photo to earn it.', (b) => `Find a postcard spot and press ${b('south')} to earn it.`),
  (d) => say(d, 'Press M for the map, then click a place to fly there.', 'Open the map in Menu and tap a place to fly there.', (_b, map) => `Press ${map} for the map and pick a place to fly there.`),
  () => 'Dive into a clear lake to swim with trout and char.',
  (d) => say(d, 'Press B to fly the golden eagle and race trains.', 'The golden eagle races the trains.', (b) => `Press ${b('r3')} to fly the golden eagle and race trains.`),
  (d) => say(d, 'Try a storm at night: set time and weather in Menu.', 'Try a storm at night: set time and weather in Menu, Settings.', (b) => `Try a storm at night: set it in ${b('start')}, then Menu.`),
]

export function defaultStore(): KeyValueStore | null {
  try {
    return (globalThis as { localStorage?: KeyValueStore }).localStorage ?? null
  } catch {
    // Reading `localStorage` itself throws when site data is blocked.
    return null
  }
}

export function readList(key: string, store: KeyValueStore | null = defaultStore()): string[] {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(key) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function writeList(key: string, list: readonly string[], store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.setItem(key, JSON.stringify(list))
  } catch {
    // Full or blocked storage: the list lasts for this visit only.
  }
}

export function readTipsOn(store: KeyValueStore | null = defaultStore()): boolean {
  try {
    return store?.getItem(STORAGE_KEYS.tipsOff) !== '1'
  } catch {
    return true
  }
}

export function writeTipsOn(on: boolean, store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.setItem(STORAGE_KEYS.tipsOff, on ? '0' : '1')
  } catch {
  }
}

/**
 * URL parameters that mark a screenshot or a scripted check. Any of them keeps the first
 * flight and its prompts off, so a shot never catches them.
 */
export const REVIEW_PARAMS = ['shot', 'preset', 'time', 'weather', 'cam', 'view', 'model', 'trainTime', 'trainView', 'quality', 'scale', 'look', 'detail', 'season'] as const

function introForced(params: URLSearchParams): boolean {
  return params.get('intro') === '1' || params.has('introAt')
}

/** @param automated True when a script drives the browser (`navigator.webdriver`). */
export function promptsAllowed(search: string, automated: boolean): boolean {
  const params = new URLSearchParams(search)
  if (introForced(params)) return true
  if (params.get('intro') === '0' || automated) return false
  return !REVIEW_PARAMS.some((key) => params.has(key))
}

export function shouldPlayIntro(search: string, automated: boolean, store: KeyValueStore | null = defaultStore()): boolean {
  if (introForced(new URLSearchParams(search))) return true
  return promptsAllowed(search, automated) && !readFlag(STORAGE_KEYS.introSeen, store)
}

/** `?zones` shows the hint of the touch halves whatever this browser stored. */
export function shouldShowTouchZones(search: string, automated: boolean, store: KeyValueStore | null = defaultStore()): boolean {
  if (new URLSearchParams(search).has('zones')) return true
  return promptsAllowed(search, automated) && !readFlag(STORAGE_KEYS.touchZonesSeen, store)
}

export function markTouchZonesSeen(store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.setItem(STORAGE_KEYS.touchZonesSeen, '1')
  } catch {
  }
}

export function markIntroSeen(store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.setItem(STORAGE_KEYS.introSeen, '1')
  } catch {
  }
}

function readFlag(key: string, store: KeyValueStore | null): boolean {
  try {
    return store?.getItem(key) === '1'
  } catch {
    return false
  }
}

export function readSeason(store: KeyValueStore | null = defaultStore()): Season {
  try {
    const value = store?.getItem(STORAGE_KEYS.season) ?? ''
    return (SEASONS as readonly string[]).includes(value) ? (value as Season) : 'summer'
  } catch {
    return 'summer'
  }
}

export function writeSeason(season: Season, store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.setItem(STORAGE_KEYS.season, season)
  } catch {
  }
}

export interface StoredUltra {
  on: boolean
  parts: UltraParts
}

export function readUltra(store: KeyValueStore | null = defaultStore()): StoredUltra {
  const off: StoredUltra = { on: false, parts: allUltraParts() }
  try {
    const value: unknown = JSON.parse(store?.getItem(STORAGE_KEYS.ultra) ?? 'null')
    if (typeof value !== 'object' || value === null) return off
    const { on, parts } = value as Partial<StoredUltra>
    return {
      on: on === true,
      parts: { shadows: parts?.shadows !== false, ao: parts?.ao !== false, tone: parts?.tone !== false },
    }
  } catch {
    return off
  }
}

export function writeUltra(ultra: StoredUltra, store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.setItem(STORAGE_KEYS.ultra, JSON.stringify(ultra))
  } catch {
  }
}

export type PromptId = 'look' | 'throttle' | 'postcard' | 'journal'

export interface PromptContext {
  /** Compass heading of the camera, degrees. */
  heading: number
  /** Nose-up angle of the camera, degrees. */
  pitch: number
  throttle: number
  photoOpen: boolean
  journalOpen: boolean
}

export const LOOK_DEGREES = 40
export const THROTTLE_CHANGE = 0.2

interface Prompt {
  id: PromptId
  text(device: ControlDevice): string
}

export const PROMPTS: readonly Prompt[] = [
  {
    id: 'look',
    text: (d) => say(d, 'Drag on the view or use the arrow keys to steer.', 'Drag on the right half to steer.', () => 'Use the left stick to steer.'),
  },
  {
    id: 'throttle',
    text: (d) =>
      say(d, 'Press W to fly faster and S to slow down. The mouse wheel works too.', 'Slide the bar at the right edge up to fly faster.', (b) => `Hold ${b('r2')} to fly faster and ${b('l2')} to slow down.`),
  },
  {
    id: 'postcard',
    text: (d) => say(d, 'Press P to take a postcard.', 'Tap Photo to take a postcard.', (b) => `Press ${b('south')} to take a postcard.`),
  },
  {
    id: 'journal',
    text: (d) => say(d, 'Press J to open your journal.', 'Tap Menu, then Journal, to see your postcards.', (b) => `Press ${b('north')} to open your journal.`),
  },
]

export function promptText(id: PromptId, device: ControlDevice): string {
  return PROMPTS.find((prompt) => prompt.id === id)!.text(device)
}

export function promptsDoneText(device: ControlDevice): string {
  return say(
    device,
    'You are set. Press ? for every control, M for the map.',
    'You are set. Menu, then Help, lists every control.',
    (b, map) => `You are set. ${map} opens the map; ${b('start')}, then Menu, lists every button.`,
  )
}

export class Onboarding {
  private step: number
  private last: PromptContext | null = null
  private start: PromptContext | null = null
  private turned = 0

  constructor(private readonly store: KeyValueStore | null = defaultStore()) {
    let stored = 0
    try {
      stored = Number.parseInt(store?.getItem(STORAGE_KEYS.onboarding) ?? '0', 10)
    } catch {
      stored = 0
    }
    this.step = Number.isFinite(stored) ? Math.max(0, Math.min(PROMPTS.length, stored)) : 0
  }

  get current(): PromptId | null {
    return PROMPTS[this.step]?.id ?? null
  }

  get index(): number {
    return this.step
  }

  get done(): boolean {
    return this.step >= PROMPTS.length
  }

  restart(): void {
    this.move(0)
  }

  finish(): void {
    this.move(PROMPTS.length)
  }

  /** The first reading after a prompt comes up is its baseline. True when this reading completes the prompt. */
  observe(c: PromptContext): boolean {
    const id = this.current
    if (id === null) return false
    const last = this.last
    const start = this.start
    this.last = { ...c }
    if (!last || !start) {
      this.start = { ...c }
      this.turned = 0
      return false
    }
    let doneNow: boolean
    if (id === 'look') {
      const turn = Math.abs(((((c.heading - last.heading) % 360) + 540) % 360) - 180)
      this.turned += turn + Math.abs(c.pitch - last.pitch)
      doneNow = this.turned >= LOOK_DEGREES
    } else if (id === 'throttle') {
      // The throttle reads to 0.01, so a change of exactly the step must count.
      doneNow = Math.abs(c.throttle - start.throttle) >= THROTTLE_CHANGE - 1e-6
    } else if (id === 'postcard') {
      // Only an opening counts, not a modal or journal already open when the prompt came up.
      doneNow = c.photoOpen && !last.photoOpen
    } else {
      doneNow = c.journalOpen && !last.journalOpen
    }
    if (doneNow) this.move(this.step + 1)
    return doneNow
  }

  private move(step: number): void {
    this.step = step
    this.start = null
    this.last = null
    this.turned = 0
    try {
      this.store?.setItem(STORAGE_KEYS.onboarding, String(step))
    } catch {
    }
  }
}
