/**
 * The sound of the line: train voices with rail joints, horns, the Brusio
 * squeal and station sounds; wind, rain, birds, water by distance, falls and
 * cowbells; thunder, barks, the valley echo, the muffle under water, the
 * shutter, and the composed score. Browsers start audio only inside a user
 * activation, so nothing is built until the first gesture; the gestures are
 * listened for on the window in the capture phase.
 */
import { Vector3, type PerspectiveCamera } from 'three/webgpu'
import type { CameraName, JournalEntry, Season, Weather } from '../../api/state'
import { seasonLook } from '../../weather/season'
import type { TrainEvent, TrainFleet } from '../../train/fleet'
import { MAX_CARS, UNIT_COUNT } from '../../train/layout'
import { ACCELERATION, newPosition, trainAt } from '../../train/timetable'
import type { WorldData } from '../../world-data'
import type { Mask } from '../../terrain/masks'
import { portalFaces } from '../../track/portal-faces'
import { RiderLight } from '../../track/rider-light'
import { daylightAt, planTunnels, tubeAt, type TubeHit, type TunnelPlan } from '../../track/tunnel-plan'
import type { FrameContext, System, SystemContext } from '../system'
import { Ambience, SPEED_OF_SOUND, type AmbienceInputs, type AmbienceLevels } from './ambience'
import { Cowbells, placeHerds, type Herd } from './cowbells'
import { ValleyEcho } from './echo'
import { LIMITER, MUSIC_LEVEL } from './levels'
import { Music, musicDebug } from './music'
import type { ScoreMusic } from './music/index'
import { loadScore, scoreSupported } from './music/load'
import { defaultMusicInputs, JOINT_SPACING, nearestChainage } from './score'
import { makeNoiseBuffers, type NoiseBuffers } from './noise'
import { StationVoice, stationGain, type StationSound } from './station'
import { TrainVoice, type TrainVoiceParams } from './train-voice'
import { WaterMap } from './water-map'
import { humGain } from '../../cablecars/sound'
import { FALL_SITES } from '../../waterfalls/sites'
import { fallMiddles, hearFalls, type FallHeard } from '../../waterfalls/sound'
import { UnderwaterSound } from './underwater'
import { TunnelReverb } from './tunnel-reverb'
import { TownVoice, type TownHeard } from './town'
import { TOWN_NEAR, TOWN_SILENT, townSources, type TownSource } from './town-map'
import { falloff, panToward } from './spatial'
import { EagleVoice } from './eagle-voice'
import { CarVoice } from './car-voice'
import type { EagleSoundState } from '../../bird/sound'
import type { DriveSoundParams } from '../../drive/sound'
import { toWorld, WORLD } from '../../geo'

const FULL_VOLUME_DISTANCE = 40
/** The fade starts at 60 % of it. */
const SILENT_DISTANCE = 3000
/** Axle offsets from a bogie's centre, in metres: the bogie is 1.8 m between axles. */
const AXLES = [-0.9, 0.9]
/** Train voices, shared by every train within earshot: rarely more than two trains are heard at once. */
const VOICES = 3
/**
 * Scheduling delay, in seconds. Parameters move at 20 Hz, so a click found
 * up to one tick late still lands at its true time.
 */
const LOOKAHEAD = 0.08
/**
 * A phone asks for playback latency, and its audio clock then moves in steps
 * of up to tens of milliseconds, so events are placed further ahead there.
 */
const PHONE_LOOKAHEAD = 0.15
const PHONE_MUSIC_LEAD = 0.25
const TICK = 0.05
/** Share of the music taken away in a full stoop. */
const STOOP_DUCK = 0.85
const ALP_GRUM = { lat: 46.3745132, lon: 10.0312223 }
const BRUSIO_SPIRAL = { lat: 46.2542175, lon: 10.1278742 }
/** The Camerata Pontresina's concert site in the Taiswald and the piazza in Poschiavo, both approximate. */
const TAISWALD = { lat: 46.4865, lon: 9.899 }
const PIAZZA = { lat: 46.3238, lon: 10.0583 }
/** Squeal starts below this curve radius, in metres, and is full 25 m tighter, at the line's 45 m minimum. */
const SQUEAL_RADIUS = 70
const SQUEAL_FULL = 25
const SQUEAL_BURST = [1.5, 4]
const SQUEAL_REST = [8, 20]
const TRAIN_JUMP = 100
/** Half the chord the curve radius is measured over, in metres. OSM track is noisy at shorter spans. */
const CURVE_HALF = 25
const SQUEAL_SPEED = 1.5
const INTERIOR_DISTANCE = 12
const TELEPORT = 150
const BARK_FROM = 520
const BARK_TO = 290
const BARK_LENGTH = 0.13
const BARK_GAP = 0.26
const BARK_SILENT = 400
/** Lowest cut-off, in hertz, of a train deep in a tunnel heard from outside it, and the share of its level that gets out. */
const TUNNEL_MUFFLE_HZ = 600
const TUNNEL_LEAK = 0.35
/** Send to the tunnel reverb of a train in a tunnel or gallery, and of the coach around a rider in one. */
const TUNNEL_RING = 0.8
const RIDER_RING = 0.3
/** Houses round a village's middle for its full murmur. */
const TOWN_FULL_HOUSES = 80
/** Seconds between a shutter's opening and closing clicks. */
const SHUTTER_GAP = 0.07
/** The start perch's feather rustle: its level near, metres at which it is quietest, and seconds between its strokes. */
const FEATHER_GAIN = 0.22
const FEATHER_REACH = 300
const FEATHER_GAP = 0.11
/** The finish chime: its level, and its two strikes, a fifth apart (E6 then B6), in Hz with the seconds between them. */
const CHIME_GAIN = 0.12
const CHIME_NOTES = [1318.5, 1975.5] as const
const CHIME_GAP = 0.14
const GONG_LEAD = 12
const WHISTLE_LEAD = 4
const LONGEST_STOP = 600
/**
 * Events that count as a user activation somewhere. A touch press does not
 * on Android Chrome; its release does. `pointerdown` stays for desktop,
 * where a mouse press counts and starts the sound one moment sooner.
 */
const GESTURES = ['pointerdown', 'pointerup', 'touchend', 'mousedown', 'click', 'keydown'] as const
const LOCK_CHECK = 400

/** What each weather does to the sound. Wind values match the foliage wind in `weather/`. */
const WEATHER_SOUND: Record<Weather, { rain: number; wind: number; storm: number; snow: number }> = {
  clear: { rain: 0, wind: 0.35, storm: 0, snow: 0 },
  fog: { rain: 0, wind: 0.12, storm: 0, snow: 0 },
  overcast: { rain: 0, wind: 0.45, storm: 0, snow: 0 },
  rain: { rain: 1, wind: 0.55, storm: 0, snow: 0 },
  snow: { rain: 0, wind: 0.3, storm: 0, snow: 1 },
  storm: { rain: 1.5, wind: 0.75, storm: 1, snow: 0 },
}
const WEATHER_BLEND = 4

/** What the sound follows of the game, copied in by the binding at the HUD rate. */
export interface AudioConditions {
  /** Effects volume, 0 to 1. */
  soundVolume: number
  soundMuted: boolean
  /** 0 to 1. */
  musicVolume: number
  musicOn: boolean
  /** Photo mode and the pause fade everything but the shutter. */
  photoMode: boolean
  paused: boolean
  camera: CameraName
  rideCable: boolean
  /** Metres along the line of the ridden car; NaN off a train. */
  rideChainage: number
  underwater: boolean
  weather: Weather
  season: Season
  /** The time slider, 0 dawn to 1 night. */
  dayTime: number
  clockHour: number
  /** The camera's speed, km/h. */
  speed: number
  /** Metres above the sea and above the ground under the eye. */
  altitude: number
  altitudeAboveGround: number
  journal: readonly JournalEntry[]
}

export function defaultAudioConditions(): AudioConditions {
  return {
    soundVolume: 0.4,
    soundMuted: false,
    musicVolume: 0.6,
    musicOn: true,
    photoMode: false,
    paused: false,
    camera: 'fly',
    rideCable: false,
    rideChainage: NaN,
    underwater: false,
    weather: 'clear',
    season: 'summer',
    dayTime: 0.4,
    clockHour: 13,
    speed: 0,
    altitude: 0,
    altitudeAboveGround: 0,
    journal: [],
  }
}

/** The trains the sound follows; the fleet is there once the trains system has started. */
export interface AudioTrains {
  readonly fleet: TrainFleet | null
}

export interface AudioOptions {
  trains: AudioTrains
  /** False with `?music=v1`: the native score instead of the composed one in the AudioWorklet. */
  score: boolean
  /** The flown eagle, read each tick; absent when there is none. */
  eagle?: () => EagleSoundState
  /** The driven car, read each tick; absent when there is none. */
  drive?: () => { active: boolean; params: DriveSoundParams }
}

interface TrainDebug {
  distance: number
  gain: number
  gainParam: number
  rumble: number
  clicks: number
  doppler: number
  radius: number
  squeal: number
  squealParam: number
  interior: boolean
  cutoff: number
  pan: number
  /** 0 in the open to 1 deep in a tunnel, at the train's nearest car. */
  tunnel: number
  /** Send to the tunnel reverb. */
  ring: number
}

export interface AudioDebugState {
  started: boolean
  context: string
  /** The latency the context asked for, and the one it got, in seconds. */
  latency: 'interactive' | 'playback'
  baseLatency: number
  /** Voices and layers joined to the output, of those a phone cuts off while silent. */
  awake: { trains: number; ambience: number; music: boolean; cowbells: boolean; station: boolean; of: number }
  /** `gain` is the effects volume; `hush` is photo mode's fade after the effects and the music, 1 outside photo mode. */
  master: { volume: number; muted: boolean; gain: number; hush: number; muffled: boolean }
  interior: boolean
  /** 0 in the open to 1 deep in a tunnel, at the listener. */
  enclosed: number
  trains: TrainDebug[]
  town: TownHeard & { sources: number }
  ambience: AmbienceLevels & { total: number }
  inputs: AmbienceInputs
  horns: (TrainEvent & { audioTime: number; distance: number; gain: number })[]
  barks: { audioTime: number; distance: number }[]
  thunders: { audioTime: number; distance: number; arrives: number }[]
  cowbells: { bus: number; heard: number; nearest: number; strikes: number; herds: { x: number; z: number; y: number }[] }
  music: Music['debug'] & { volume: number; on: boolean; gain: number }
  echo: ValleyEcho['debug']
  stations: StationLog[]
  locked: boolean
}

interface StationLog {
  kind: StationSound
  train: number
  station: string
  time: number
  audioTime: number
  distance: number
  gain: number
}

interface Stop {
  station: string
  departAt: number
  gong: boolean
  whistle: boolean
  lastTime: number
}

export interface AudioOverride {
  speed?: number | null
  height?: number | null
  rain?: number | null
  dayTime?: number | null
}

/** The sound's hooks for tests, since a headless browser cannot listen. */
export interface AudioDebug {
  state(): AudioDebugState
  /** Forces the ambience and music inputs (speed in m/s, height in m, rain 0 to 1.5, dayTime 0 to 1.1); null clears. */
  override(values: AudioOverride | null): void
  thunder(distance: number): void
}

export function distanceGain(distance: number): number {
  const inverse = FULL_VOLUME_DISTANCE / Math.max(distance, FULL_VOLUME_DISTANCE)
  const fadeStart = SILENT_DISTANCE * 0.6
  const fade = distance <= fadeStart ? 1 : Math.max(0, 1 - (distance - fadeStart) / (SILENT_DISTANCE - fadeStart))
  return inverse * fade * fade
}

/**
 * Air absorption as a low-pass cut-off, in hertz. At 20 degrees air takes
 * off tens of decibels per kilometre above 4 kHz and little below 1 kHz, so
 * a far train keeps its rumble and loses its hiss.
 */
export function airCutoff(distance: number): number {
  return Math.min(18000, 300 + 20000 / (1 + distance / 80))
}

export class AudioSystem implements System {
  readonly name = 'audio'
  /** True while the browser holds the audio back after a gesture, so the HUD can ask for another. */
  locked = false
  /** Copied in by the binding. */
  readonly game: AudioConditions = defaultAudioConditions()
  private fleet: TrainFleet | null = null
  private world: WorldData | null = null
  private tunnels: TunnelPlan[] = []
  private readonly rider = new RiderLight()
  private readonly unsubscribe: (() => void)[] = []
  private context: AudioContext | null = null
  /** True once a player's gesture has started the sound; until then the context stays suspended. */
  private gestured = false
  private master: GainNode | null = null
  /** Photo mode's fade, after the effects and the music. The context keeps running, so a phone stays unlocked. */
  private hush: GainNode | null = null
  private limiter: DynamicsCompressorNode | null = null
  private noise: NoiseBuffers | null = null
  private outside: BiquadFilterNode | null = null
  private underwater: UnderwaterSound | null = null
  private reverb: TunnelReverb | null = null
  private town: TownVoice | null = null
  private towns: TownSource[] | null = null
  private readonly townHeard: TownHeard = { gain: 0, pan: 0, distance: Infinity }
  private readonly toward = { x: 0, z: 0 }
  private readonly trainHit: TubeHit = { plan: null as unknown as TunnelPlan, chainage: 0, u: 0, v: 0 }
  private voices: TrainVoice[] = []
  private ambience: Ambience | null = null
  private water: WaterMap | null = null
  private fallMiddles: Float32Array | null = null
  private readonly fallHeard: FallHeard = { gain: 0, pan: 0, distance: Infinity }
  private readonly clicks = new Array<number>(UNIT_COUNT).fill(0)
  private readonly voiceOf = new Int8Array(UNIT_COUNT).fill(-1)
  private readonly voiceTrain = new Int8Array(VOICES).fill(-1)
  private readonly horns: AudioDebugState['horns'] = []
  private readonly barks: AudioDebugState['barks'] = []
  private realHerds: Herd[] | null = null
  private readonly thunders: AudioDebugState['thunders'] = []
  private readonly lastAxle: Float64Array
  private readonly unlock = (event: Event) => this.gesture(event)
  private readonly wake = () => this.resume()
  private cowbells: Cowbells | null = null
  private station: StationVoice | null = null
  private eagle: EagleVoice | null = null
  private car: CarVoice | null = null
  /** Cab passes heard so far; -1 until the eagle's count is first read. */
  private cabPasses = -1
  private music: Music | ScoreMusic | null = null
  private journalSeen: readonly JournalEntry[] | null = null
  private readonly unearnedSeen = new Set<string>()
  private readonly pendingStingers: ('postcard' | 'animal')[] = []
  private echo: ValleyEcho | null = null
  private herdForest: Mask | null = null
  private lockTimer: ReturnType<typeof setTimeout> | null = null
  private readonly stations: StationLog[] = []
  private readonly stops: Stop[] = Array.from({ length: UNIT_COUNT }, () => ({ station: '', departAt: NaN, gong: false, whistle: false, lastTime: NaN }))
  private readonly probe = newPosition()
  private stationTrain = 0
  private readonly musicInputs = defaultMusicInputs()
  /** Horizontal x, z of Alp Grüm, the Brusio spiral, the Taiswald concert site and the Poschiavo piazza. */
  private readonly musicPlaces = [ALP_GRUM, BRUSIO_SPIRAL, TAISWALD, PIAZZA].map((p) => toWorld(p.lat, p.lon))
  private riddenTrain = -1
  private sunday = false
  private sundayCheckedAt = -Infinity
  private readonly ground = (x: number, z: number): number => this.world!.field.sampleHeight(x, z)
  private cameraRightX = 1
  private cameraRightZ = 0
  private readonly lookahead: number

  private lastTick = -1
  private readonly listenerLast = new Vector3()
  private readonly listenerVelocity = new Vector3()
  private readonly lastSpeed = new Float64Array(UNIT_COUNT)
  private readonly acceleration = new Float64Array(UNIT_COUNT)
  private readonly squealEnd = new Float64Array(UNIT_COUNT)
  private readonly squealNext = new Float64Array(UNIT_COUNT)
  private readonly lastMiddle = new Float64Array(UNIT_COUNT).fill(NaN)
  private readonly debug: TrainDebug[] = Array.from({ length: UNIT_COUNT }, () => ({
    distance: Infinity,
    gain: 0,
    gainParam: 0,
    rumble: 0,
    clicks: 0,
    doppler: 1,
    radius: Infinity,
    squeal: 0,
    squealParam: 0,
    interior: false,
    cutoff: 18000,
    pan: 0,
    tunnel: 0,
    ring: 0,
  }))
  private readonly params: TrainVoiceParams[] = Array.from({ length: UNIT_COUNT }, () => ({
    speed: 0,
    effort: 0,
    braking: 0,
    squeal: 0,
    gain: 0,
    cutoff: 18000,
    doppler: 1,
    pan: 0,
    interior: false,
    enclosed: 0,
    ring: 0,
  }))
  private readonly inputs: AmbienceInputs = {
    speed: 0,
    height: 0,
    altitude: 0,
    dayTime: 0.4,
    rain: 0,
    wind: 0.35,
    storm: 0,
    snow: 0,
    gust: 0,
    forest: 0,
    river: Infinity,
    shore: Infinity,
    overLake: false,
    waterPan: 0,
    fall: 0,
    fallPan: 0,
    hum: 0,
    humPan: 0,
  }
  private readonly weather: { rain: number; wind: number; storm: number; snow: number }
  private readonly override: Required<AudioOverride> = { speed: null, height: null, rain: null, dayTime: null }
  private interior = false
  /** 0 in the open to 1 deep in a tunnel, at the listener. */
  enclosed = 0
  private readonly tangent = new Vector3()
  private readonly tangentB = new Vector3()

  private readonly phone: boolean

  constructor(private readonly options: AudioOptions & { /** Playback latency, and silent voices cut off, which a phone's audio thread needs. */ phone?: boolean }) {
    this.phone = options.phone ?? false
    this.lookahead = this.phone ? PHONE_LOOKAHEAD : LOOKAHEAD
    this.lastAxle = new Float64Array(UNIT_COUNT * MAX_CARS * 2 * AXLES.length).fill(NaN)
    this.weather = { ...WEATHER_SOUND[this.game.weather] }
  }

  async init(context: SystemContext): Promise<void> {
    const fleet = this.options.trains.fleet
    if (!fleet) throw new Error('the audio starts after the trains')
    this.fleet = fleet
    this.world = context.data
    // Under the loading screen: built on the first sounding frame it held that frame up by about 130 ms.
    this.water = new WaterMap(context.data.field.half, context.data.lakes)
    if (context.data.rivers) this.water.addRivers(context.data.rivers)
    this.tunnels = planTunnels(fleet.line, portalFaces(fleet.line, context.data.field), context.heightAt)
    fleet.onEvent = (event) => this.horn(event)
    const events = context.events
    this.unsubscribe.push(
      events.on('dogBarked', ({ distance, pan }) => this.bark(distance, pan)),
      events.on('cowHerdsPlaced', ({ herds }) => this.setHerds(herds.map((h) => ({ x: h.x, y: h.y, z: h.z, cows: [...h.cows], live: h.live })))),
      events.on('lightningStruck', ({ distance }) => this.thunder(distance)),
      events.on('shutterPressed', () => this.shutter()),
      events.on('startPerchNear', ({ distance, pan }) => this.feathers(distance, pan)),
      events.on('raceFinished', ({ pan }) => this.chime(pan)),
    )
    for (const type of GESTURES) addEventListener(type, this.unlock, { capture: true, passive: true })
    document.addEventListener('visibilitychange', this.wake)
    // The context and its whole graph are made under the loading screen: suspended, silent until the
    // player's first gesture resumes it. Made in that gesture they held its frame up by about 150 ms.
    // A browser that lets the site autoplay starts it running, so it is suspended until that gesture too.
    this.begin()
    void this.context?.suspend().catch(() => undefined)
  }

  /** The hooks tests read through `window.__audio`. */
  debugHooks(): AudioDebug {
    return {
      state: () => this.debugState(),
      override: (values) => {
        this.override.speed = values?.speed ?? null
        this.override.height = values?.height ?? null
        this.override.rain = values?.rain ?? null
        this.override.dayTime = values?.dayTime ?? null
      },
      thunder: (distance) => this.thunder(distance),
    }
  }

  /** The listeners stay: a phone suspends the audio again in the background, and some browsers resume it only inside a gesture. */
  private gesture(event: Event): void {
    // A script's click is no user activation, and would only leave a context that cannot start.
    if (!event.isTrusted || this.context?.state === 'running') return
    this.gestured = true
    if (!this.context) this.begin()
    const context = this.context!
    void context.resume().then(() => this.checkLock(), () => undefined)
    // Older WebKit unlocks only once a source has started inside the gesture.
    const silence = context.createBufferSource()
    silence.buffer = context.createBuffer(1, 1, context.sampleRate)
    silence.connect(context.destination)
    silence.start()
    // A touch press does not unlock, so only a failure after a release or a key means locked.
    if (event.type === 'pointerdown' || event.type === 'mousedown') return
    if (this.lockTimer) clearTimeout(this.lockTimer)
    this.lockTimer = setTimeout(() => this.checkLock(), LOCK_CHECK)
  }

  private checkLock(): void {
    this.lockTimer = null
    this.locked = this.context !== null && this.context.state !== 'running'
  }

  private resume(): void {
    if (document.visibilityState !== 'visible' || !this.gestured || !this.context || this.context.state === 'running') return
    void this.context.resume().then(() => this.checkLock(), () => undefined)
    if (this.lockTimer) clearTimeout(this.lockTimer)
    this.lockTimer = setTimeout(() => this.checkLock(), LOCK_CHECK)
  }

  private begin(): void {
    const context = new AudioContext(this.phone ? { latencyHint: 'playback' } : undefined)
    this.context = context
    context.onstatechange = () => {
      if (context.state === 'running') this.locked = false
    }

    const limiter = context.createDynamicsCompressor()
    limiter.threshold.value = LIMITER.threshold
    limiter.knee.value = LIMITER.knee
    limiter.ratio.value = LIMITER.ratio
    limiter.attack.value = LIMITER.attack
    limiter.release.value = LIMITER.release
    limiter.connect(context.destination)
    this.limiter = limiter
    const hush = context.createGain()
    hush.gain.value = this.game.photoMode || this.game.paused ? 0 : 1
    hush.connect(limiter)
    this.hush = hush
    const buffers = makeNoiseBuffers(context)
    this.noise = buffers
    const master = context.createGain()
    master.gain.value = this.game.soundMuted ? 0 : this.game.soundVolume
    this.underwater = new UnderwaterSound(context, buffers, hush)
    master.connect(this.underwater.input)
    this.master = master

    // Everything outside the train passes one low-pass, so inside a coach
    // wind, rain and birds are heard through the walls.
    const outside = context.createBiquadFilter()
    outside.type = 'lowpass'
    outside.frequency.value = 18000
    outside.Q.value = 0.5
    outside.connect(master)
    this.outside = outside

    const echo = new ValleyEcho(context, outside)
    this.echo = echo
    const reverb = new TunnelReverb(context, master)
    this.reverb = reverb
    const sleepy = this.phone
    for (let v = 0; v < VOICES; v++) this.voices.push(new TrainVoice(context, buffers, master, echo.input, reverb.input, sleepy))
    this.town = new TownVoice(context, buffers, outside, sleepy)
    this.ambience = new Ambience(context, buffers, outside, sleepy)
    this.ambience.thunderBus.connect(echo.input)
    this.cowbells = new Cowbells(context, outside, sleepy)
    this.station = new StationVoice(context, outside, sleepy)
    this.eagle = new EagleVoice(context, buffers, outside, sleepy)
    this.car = new CarVoice(context, buffers, outside)
    // The music skips the effects gain and the coach walls: it has its own volume.
    const musicLevel = context.createGain()
    musicLevel.gain.value = MUSIC_LEVEL
    musicLevel.connect(hush)
    const lead = this.phone ? PHONE_MUSIC_LEAD : undefined
    this.music = new Music(context, musicLevel, sleepy, lead)
    // Today's score plays until the worklet has loaded, and stays if it fails.
    if (this.options.score && scoreSupported()) {
      loadScore(context, musicLevel, sleepy, lead ?? 0.1).then(
        (score) => {
          if (this.context !== context) return score.dispose()
          this.music?.dispose()
          this.music = score
        },
        (error: unknown) => console.warn('music worklet failed, keeping the native score:', error),
      )
    }
  }

  /**
   * A journal entry just earned plays a small reward in the music, once photo
   * mode's fade has lifted.
   */
  private stingers(): void {
    const journal = this.game.journal
    if (journal !== this.journalSeen) {
      // Only an entry seen unearned before counts, so a journal loaded from storage stays quiet.
      for (const entry of journal) {
        if (!entry.earned) this.unearnedSeen.add(entry.id)
        else if (this.unearnedSeen.delete(entry.id)) this.pendingStingers.push(entry.kind)
      }
      this.journalSeen = journal
    }
    if (this.game.photoMode || this.pendingStingers.length === 0) return
    const music = this.music
    if (music && 'stinger' in music) music.stinger(this.pendingStingers.shift()!)
    else this.pendingStingers.length = 0
  }

  /** Runs after the trains and cameras; the sound's own work runs at 20 Hz at most. */
  update(frame: FrameContext): void {
    const camera = frame.camera
    const p = camera.position
    this.rider.update(frame.dt, this.rider.sample(this.tunnels, p.x, p.y, p.z), frame.dt === 0)
    this.enclosed = 1 - this.rider.level
    this.listen(p, camera)
  }

  private listen(listener: Vector3, camera: PerspectiveCamera): void {
    const context = this.context
    const ambience = this.ambience
    if (!context || !ambience || !this.master || !this.outside || !this.hush) return
    const now = context.currentTime
    if (this.lastTick >= 0 && now - this.lastTick < TICK) return
    const dt = this.lastTick < 0 ? TICK : Math.min(now - this.lastTick, 0.5)
    this.lastTick = now

    // Listener velocity from its movement, for the Doppler shift. A jump is
    // a teleport or a camera change, not motion.
    const moved = listener.distanceTo(this.listenerLast)
    if (moved > TELEPORT || this.listenerLast.lengthSq() === 0) this.listenerVelocity.set(0, 0, 0)
    else {
      const k = Math.min(1, dt / 0.2)
      const lv = this.listenerVelocity
      lv.x += ((listener.x - this.listenerLast.x) / dt - lv.x) * k
      lv.y += ((listener.y - this.listenerLast.y) / dt - lv.y) * k
      lv.z += ((listener.z - this.listenerLast.z) / dt - lv.z) * k
    }
    this.listenerLast.copy(listener)

    this.master.gain.setTargetAtTime(this.game.soundMuted ? 0 : this.game.soundVolume, now, 0.05)
    this.hush.gain.setTargetAtTime(this.game.photoMode || this.game.paused ? 0 : 1, now, 0.1)
    this.interior = this.game.camera === 'ride'
    // In a tunnel the birds, wind and water of the valley are shut out.
    this.outside.frequency.setTargetAtTime((this.interior ? 1100 : 18000) * (1 - 0.94 * this.enclosed), now, 0.15)
    this.underwater?.set(this.game.underwater, now)

    const e = camera.matrixWorld.elements
    this.cameraRightX = e[0]!
    this.cameraRightZ = e[2]!
    this.updateTrains(listener, camera, now, dt)
    this.updateAmbience(listener, now, dt)
    this.updateStations(now)
    this.updateLandscape(listener, now)
    const eagle = this.options.eagle?.()
    if (eagle) {
      this.eagle?.update(eagle, listener, this.cameraRightX, this.cameraRightZ, now, TICK + this.lookahead)
      // Flown past close, the train sounds its horn.
      if (eagle.cabPasses !== this.cabPasses) {
        if (eagle.on && this.cabPasses >= 0 && eagle.cabTrain >= 0 && this.fleet) this.horn({ time: this.fleet.time, train: eagle.cabTrain, kind: 'station', name: 'eagle' })
        this.cabPasses = eagle.cabPasses
      }
    }
    const drive = this.options.drive?.()
    if (drive) this.car?.update(drive.active, drive.params, now)
  }

  /** The departure is found once per stop by stepping the timetable, so a clock jump into a stop still gets its gong. */
  private updateStations(now: number): void {
    const trains = this.fleet!
    const time = trains.time
    for (let t = 0; t < UNIT_COUNT; t++) {
      const pos = trains.positions[t]!
      const stop = this.stops[t]!
      if (!pos.active) {
        stop.station = ''
        continue
      }
      const continuous = Math.abs(time - stop.lastTime) < 2
      stop.lastTime = time
      if (!pos.stoppedAt) {
        stop.station = ''
        continue
      }
      if (pos.stoppedAt !== stop.station || !continuous) {
        const arrived = stop.station === '' && continuous
        stop.station = pos.stoppedAt
        stop.departAt = this.departure(t, time, pos.stoppedAt)
        stop.gong = false
        stop.whistle = false
        if (arrived) this.stationSound('arrive', t, now)
      }
      const left = stop.departAt - time
      if (!stop.gong && left <= GONG_LEAD && left > WHISTLE_LEAD) {
        stop.gong = true
        this.stationSound('gong', t, now)
      }
      if (!stop.whistle && left <= WHISTLE_LEAD && left > 0) {
        stop.whistle = true
        this.stationSound('whistle', t, now)
      }
    }
    const d = this.debug[this.stationTrain]!
    this.station!.place(now, stationGain(d.distance), d.pan)
  }

  private departure(t: number, time: number, station: string): number {
    const probe = this.probe
    for (let s = 0.5; s <= LONGEST_STOP; s += 0.5) {
      trainAt(this.fleet!.table, t, time + s, probe)
      if (probe.speed > 0 || probe.stoppedAt !== station) return time + s - 0.5
    }
    return Infinity
  }

  private stationSound(kind: StationSound, t: number, now: number): void {
    this.stationTrain = t
    const d = this.debug[t]!
    const at = this.station!.play(kind, now + this.lookahead)
    this.stations.push({ kind, train: t, station: this.stops[t]!.station, time: this.fleet!.time, audioTime: at, distance: d.distance, gain: stationGain(d.distance) })
    if (this.stations.length > 100) this.stations.shift()
  }

  private updateLandscape(listener: Vector3, now: number): void {
    const world = this.world
    const input = this.inputs
    const w = this.weather
    if (world) {
      // Placed once, and again when the forest arrives, so no herd ends up in a wood.
      if (this.realHerds) {
        if (this.cowbells!.herds !== this.realHerds) this.cowbells!.herds = this.realHerds
      } else if (world.forest !== this.herdForest) {
        this.herdForest = world.forest
        const water = this.water
        this.cowbells!.herds = placeHerds(world.field, world.forest, world.glacier, water ? (x, z) => water.overLake(x, z) : null)
      }
      // The herds are down in the stables in winter, so the bells fall silent as in snow.
      const bellsOff = seasonLook(this.game.season).cows ? w.snow : 1
      this.cowbells!.set(now, listener.x, listener.y, listener.z, this.cameraRightX, this.cameraRightZ, input.dayTime, bellsOff, input.rain)
      this.echo!.set(now, listener.x, listener.y, listener.z, this.ground)
    }
    const m = this.musicInputs
    m.dayTime = input.dayTime
    m.clockHour = this.game.clockHour
    m.storm = w.storm
    m.rain = input.rain
    m.snow = w.snow
    m.fair = this.game.weather === 'clear'
    m.summer = this.game.season === 'summer'
    // The device's own weekday: the game clock has hours but no date.
    if (now - this.sundayCheckedAt > 60) {
      this.sundayCheckedAt = now
      this.sunday = new Date().getDay() === 0
    }
    m.sunday = this.sunday
    m.height = input.height
    m.elevation = listener.y + WORLD.elevationOffset
    const line = this.fleet!.line
    const riding = this.interior && !this.game.rideCable && this.riddenTrain >= 0
    m.chainage = riding && Number.isFinite(this.game.rideChainage) ? this.game.rideChainage : nearestChainage(line.points, line.chainages, 3, listener.x, listener.z)
    let station = Infinity
    for (const s of line.stations) station = Math.min(station, Math.hypot(s.world[0] - listener.x, s.world[1] - listener.y, s.world[2] - listener.z))
    m.stationDistance = station
    const places = this.musicPlaces
    m.palu = Math.hypot(places[0]!.x - listener.x, places[0]!.z - listener.z)
    m.spiral = Math.hypot(places[1]!.x - listener.x, places[1]!.z - listener.z)
    m.taiswald = Math.hypot(places[2]!.x - listener.x, places[2]!.z - listener.z)
    m.piazza = Math.hypot(places[3]!.x - listener.x, places[3]!.z - listener.z)
    m.ride = riding
    m.trainSpeed = riding ? this.fleet!.positions[this.riddenTrain]!.speed : 0
    m.enclosed = this.enclosed
    m.underwater = this.game.underwater
    // The music falls away in a stoop, leaving the wind.
    const eagle = this.options.eagle?.()
    const stoop = eagle?.on ? eagle.dive : 0
    m.volume = (this.game.soundMuted || !this.game.musicOn ? 0 : this.game.musicVolume) * (1 - STOOP_DUCK * stoop)
    this.music!.set(now, m)
    this.station!.setKey(this.music!.debug.key)
    this.stingers()
  }

  private updateTrains(listener: Vector3, camera: PerspectiveCamera, now: number, dt: number): void {
    const trains = this.fleet!
    const e = camera.matrixWorld.elements
    const rx = e[0]!
    const rz = e[2]!
    const lv = this.listenerVelocity
    this.riddenTrain = -1
    for (let t = 0; t < UNIT_COUNT; t++) {
      const pos = trains.positions[t]!
      const debug = this.debug[t]!
      const p = this.params[t]!
      if (!pos.active) {
        this.release(t, now)
        debug.gain = 0
        debug.distance = Infinity
        continue
      }
      // Nearest car, so a long train close by is not heard from its middle.
      let nearest = Infinity
      let nx = 0
      let ny = 0
      let nz = 0
      let car = 0
      for (let c = 0; c < trains.cars[t]!.length; c++) {
        const o = (t * MAX_CARS + c) * 3
        const dx = trains.carCentres[o]! - listener.x
        const dy = trains.carCentres[o + 1]! - listener.y
        const dz = trains.carCentres[o + 2]! - listener.z
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
        if (d < nearest) {
          nearest = d
          nx = dx
          ny = dy
          nz = dz
          car = c
        }
      }
      const inside = this.interior && nearest < INTERIOR_DISTANCE
      if (inside) this.riddenTrain = t
      // A train in a tunnel heard from outside it: the rock takes its highs and most of its level, and the tube rings.
      const tube = tubeAt(this.tunnels, listener.x + nx, listener.y + ny, listener.z + nz, this.trainHit)
      const tunnel = tube ? 1 - daylightAt(tube.plan, tube.chainage) : 0
      const sameTube = tube !== null && this.rider.inside !== null && this.rider.inside.plan === tube.plan
      const muffle = inside || sameTube ? 0 : tunnel
      const gain = inside ? 1 : distanceGain(nearest) * (1 - (1 - TUNNEL_LEAK) * muffle)

      // Doppler: f' = f (c + listener speed toward the source) / (c + source
      // speed away from the listener). Web Audio dropped its own Doppler, so
      // it is done here for every layer at once.
      const carArc = (trains.bogieArcs[(t * MAX_CARS + car) * 2]! + trains.bogieArcs[(t * MAX_CARS + car) * 2 + 1]!) / 2
      trains.frame.tangent(carArc, pos.direction, this.tangent)
      const inv = nearest > 1e-3 ? 1 / nearest : 0
      const ux = nx * inv
      const uy = ny * inv
      const uz = nz * inv
      const sourceAway = pos.speed * (this.tangent.x * ux + this.tangent.y * uy + this.tangent.z * uz)
      const listenerToward = lv.x * ux + lv.y * uy + lv.z * uz
      let doppler = inside ? 1 : (SPEED_OF_SOUND + listenerToward) / (SPEED_OF_SOUND + sourceAway)
      doppler = Math.min(1.3, Math.max(0.77, doppler))

      const accel = (pos.speed - this.lastSpeed[t]!) / dt
      this.lastSpeed[t] = pos.speed
      const smoothed = this.acceleration[t]! + (Math.max(-1, Math.min(1, accel)) - this.acceleration[t]!) * Math.min(1, dt)
      this.acceleration[t] = smoothed
      const a = smoothed / ACCELERATION
      const moving = pos.speed > 0.2

      const radius = this.tightestCurve(t)
      const squeal = this.squealStrength(t, pos.middle, pos.speed, radius, now)
      const flutter = 0.7 + 0.3 * Math.sin(now * 2.3 + t * 2) * Math.sin(now * 0.77 + t)

      const horizontal = Math.hypot(nx, nz) || 1
      const pan = ((nx * rx + nz * rz) / horizontal) * 0.8 * Math.min(1, horizontal / 15)

      p.speed = pos.speed
      p.effort = moving ? Math.max(0.15, Math.min(1, a)) : 0
      p.braking = Math.max(0, Math.min(1, -a))
      p.squeal = squeal * flutter
      p.gain = gain
      p.cutoff = Math.min(airCutoff(nearest), TUNNEL_MUFFLE_HZ * Math.pow(18000 / TUNNEL_MUFFLE_HZ, 1 - muffle))
      p.ring = inside ? RIDER_RING * this.enclosed : TUNNEL_RING * Math.max(this.enclosed, tunnel)
      p.doppler = doppler
      p.pan = pan
      p.interior = inside
      p.enclosed = this.enclosed
      debug.gain = gain
      const voice = gain > 0 ? this.claim(t) : null
      if (voice) voice.set(now, p)
      else this.release(t, now)

      debug.distance = nearest
      debug.gain = gain
      debug.doppler = doppler
      debug.radius = radius
      debug.squeal = squeal
      debug.interior = inside
      debug.cutoff = p.cutoff
      debug.pan = pan
      debug.tunnel = tunnel
      debug.ring = p.ring
      if (voice) this.scheduleClicks(t, voice, pos.speed, now, gain > 0, inside, car)
    }
    for (let v = 0; v < this.voices.length; v++) if (this.voiceTrain[v]! < 0) this.voices[v]!.rest(now)
  }

  /** Takes over the quietest train's voice if that one is quieter. Null when every voice is held by a louder train. */
  private claim(t: number): TrainVoice | null {
    const held = this.voiceOf[t]!
    if (held >= 0) return this.voices[held] ?? null
    let pick = -1
    let quietest = this.debug[t]!.gain
    for (let v = 0; v < this.voices.length; v++) {
      const other = this.voiceTrain[v]!
      if (other < 0) {
        pick = v
        break
      }
      const g = this.debug[other]!.gain
      if (g < quietest) {
        quietest = g
        pick = v
      }
    }
    if (pick < 0) return null
    const other = this.voiceTrain[pick]!
    if (other >= 0) this.voiceOf[other] = -1
    this.voiceTrain[pick] = t
    this.voiceOf[t] = pick
    // A fresh train's clicks start from its own axles, not the last train's.
    const per = MAX_CARS * 2 * AXLES.length
    this.lastAxle.fill(NaN, t * per, (t + 1) * per)
    return this.voices[pick] ?? null
  }

  private release(t: number, now: number): void {
    const v = this.voiceOf[t]!
    if (v < 0) return
    const p = this.params[t]!
    p.gain = 0
    this.voices[v]?.set(now, p)
    this.voiceOf[t] = -1
    this.voiceTrain[v] = -1
  }

  /** A tight curve starts one short burst, and another only after a rest, so a long curve is mostly quiet. */
  private squealStrength(t: number, middle: number, speed: number, radius: number, now: number): number {
    if (Math.abs(middle - this.lastMiddle[t]!) > TRAIN_JUMP) {
      this.squealEnd[t] = 0
      this.squealNext[t] = 0
    }
    this.lastMiddle[t] = middle
    const tight = speed > SQUEAL_SPEED && radius < SQUEAL_RADIUS
    if (tight && now >= this.squealNext[t]!) {
      const end = now + SQUEAL_BURST[0]! + (SQUEAL_BURST[1]! - SQUEAL_BURST[0]!) * Math.random()
      this.squealEnd[t] = end
      this.squealNext[t] = end + SQUEAL_REST[0]! + (SQUEAL_REST[1]! - SQUEAL_REST[0]!) * Math.random()
    }
    if (!tight || now >= this.squealEnd[t]!) return 0
    return Math.min(1, (SQUEAL_RADIUS - radius) / SQUEAL_FULL)
  }

  private tightestCurve(t: number): number {
    const line = this.fleet!.line
    const pos = this.fleet!.positions[t]!
    const half = this.fleet!.table.units[t]!.length / 2
    let smallest = Infinity
    for (let k = -1; k <= 1; k++) {
      const arc = pos.middle + k * half
      line.tangentAt(arc - CURVE_HALF, this.tangent)
      line.tangentAt(arc + CURVE_HALF, this.tangentB)
      const a = this.tangent
      const b = this.tangentB
      const dot = (a.x * b.x + a.z * b.z) / ((Math.hypot(a.x, a.z) * Math.hypot(b.x, b.z)) || 1)
      const angle = Math.acos(Math.min(1, Math.max(-1, dot)))
      const radius = angle > 1e-5 ? (2 * CURVE_HALF) / angle : Infinity
      if (radius < smallest) smallest = radius
    }
    return smallest
  }

  private scheduleClicks(t: number, voice: TrainVoice, speed: number, now: number, audible: boolean, inside: boolean, car: number): void {
    const arcs = this.fleet!.bogieArcs
    const perTrain = MAX_CARS * 2
    const bogies = this.fleet!.cars[t]!.length * 2
    for (let b = 0; b < bogies; b++) {
      const bogie = arcs[t * perTrain + b]!
      for (let a = 0; a < AXLES.length; a++) {
        const k = (t * perTrain + b) * AXLES.length + a
        const axle = bogie + AXLES[a]!
        const last = this.lastAxle[k]!
        this.lastAxle[k] = axle
        if (!audible || speed <= 0 || Number.isNaN(last) || Math.abs(axle - last) > JOINT_SPACING) continue
        const jointNow = Math.floor(axle / JOINT_SPACING)
        if (jointNow === Math.floor(last / JOINT_SPACING)) continue
        const joint = (axle > last ? jointNow : jointNow + 1) * JOINT_SPACING
        const late = Math.abs(axle - joint) / speed
        const at = now + this.lookahead - Math.min(late, this.lookahead)
        const own = b >> 1 === car
        voice.click(at, inside ? (own ? 1 : 0.3) : 0.8)
        if (inside && own && b === car * 2 && a === 0) this.music?.railClick(at)
        this.clicks[t]!++
      }
    }
  }

  private updateAmbience(listener: Vector3, now: number, dt: number): void {
    const input = this.inputs
    const target = WEATHER_SOUND[this.game.weather]
    const w = this.weather
    const k = 1 - Math.exp(-dt / WEATHER_BLEND)
    w.rain += (target.rain - w.rain) * k
    w.wind += (target.wind - w.wind) * k
    w.storm += (target.storm - w.storm) * k
    w.snow += (target.snow - w.snow) * k

    // Gusts: two slow waves, squared so the peaks are short and the lulls long.
    const wave = 0.5 + 0.5 * (0.6 * Math.sin(now * 0.37) + 0.4 * Math.sin(now * 1.13 + 2))

    const o = this.override
    input.speed = o.speed ?? this.game.speed / 3.6
    input.height = o.height ?? Math.max(0, this.game.altitudeAboveGround)
    input.altitude = this.game.altitude
    input.dayTime = o.dayTime ?? this.game.dayTime
    input.rain = o.rain ?? w.rain
    input.wind = w.wind
    input.storm = w.storm
    input.snow = w.snow
    input.gust = wave * wave

    const world = this.world
    if (world) {
      if (!this.water) this.water = new WaterMap(world.field.half, world.lakes)
      if (!this.water.hasRivers && world.rivers) this.water.addRivers(world.rivers)
      input.forest = world.forest.coverage(listener.x, listener.z)
      input.river = this.water.riverDistance(listener.x, listener.z)
      input.shore = this.water.shoreDistance(listener.x, listener.z)
      input.overLake = this.water.overLake(listener.x, listener.z)
      const river = input.river <= input.shore
      if (river) this.water.riverToward(listener.x, listener.z, this.toward)
      else this.water.shoreToward(listener.x, listener.z, this.toward)
      const away = river ? input.river : input.shore
      input.waterPan = panToward(this.toward.x * away, this.toward.z * away, this.cameraRightX, this.cameraRightZ, 40)
      // Refreshed every tick: the ground under a fall changes as its tile streams in.
      this.fallMiddles = fallMiddles(FALL_SITES, this.ground, this.fallMiddles ?? undefined)
      const winter = seasonLook(this.game.season).winter
      hearFalls(this.fallMiddles, FALL_SITES, listener.x, listener.y, listener.z, this.cameraRightX, this.cameraRightZ, winter, this.fallHeard)
      input.fall = this.fallHeard.gain
      input.fallPan = this.fallHeard.pan
      input.hum = humGain(listener.x, listener.y, listener.z, this.ground, this.toward)
      input.humPan = input.hum > 0 ? panToward(this.toward.x, this.toward.z, this.cameraRightX, this.cameraRightZ) : 0
      this.hearTown(listener, world)
    }
    this.ambience!.set(now, input)
    this.town!.set(now, this.townHeard, input.dayTime, input.rain)
  }

  /** The nearest village's middle, from the building footprints once they have loaded. */
  private hearTown(listener: Vector3, world: WorldData): void {
    if (!this.towns && world.buildings) this.towns = townSources(world.buildings.metres('centres'))
    const heard = this.townHeard
    heard.gain = 0
    heard.pan = 0
    heard.distance = Infinity
    for (const town of this.towns ?? []) {
      const dx = town.x - listener.x
      const dz = town.z - listener.z
      if (Math.abs(dx) > TOWN_SILENT || Math.abs(dz) > TOWN_SILENT) continue
      const d = Math.hypot(dx, listener.y - this.ground(town.x, town.z), dz)
      const gain = falloff(d, TOWN_NEAR, TOWN_SILENT) * Math.sqrt(Math.min(1, town.houses / TOWN_FULL_HOUSES))
      if (gain <= heard.gain) continue
      heard.gain = gain
      heard.distance = d
      heard.pan = panToward(dx, dz, this.cameraRightX, this.cameraRightZ, 30)
    }
  }

  private horn(event: TrainEvent): void {
    const context = this.context
    if (!context) return
    const v = this.voiceOf[event.train]!
    const at = context.currentTime + this.lookahead
    if (v >= 0) this.voices[v]!.horn(at, event.kind)
    const debug = this.debug[event.train]!
    this.horns.push({ ...event, audioTime: at, distance: debug.distance, gain: debug.gain })
    if (this.horns.length > 100) this.horns.shift()
  }

  /** Call at the flash: the sound arrives distance / 343 seconds later. */
  thunder(distance: number): void {
    const context = this.context
    if (!context || !this.ambience) return
    const delay = this.ambience.thunder(distance)
    this.thunders.push({ audioTime: context.currentTime, distance, arrives: context.currentTime + delay })
    if (this.thunders.length > 50) this.thunders.shift()
  }

  /** Its few nodes are made here and dropped when they end: a bark is rare and short. */
  bark(distance: number, pan: number): void {
    const context = this.context
    if (!context || !this.outside || distance > BARK_SILENT) return
    const gain = Math.min(1, 12 / Math.max(distance, 12)) * (1 - distance / BARK_SILENT)
    const at = context.currentTime + this.lookahead
    const output = context.createGain()
    output.gain.value = gain * 0.5
    const panner = context.createStereoPanner()
    panner.pan.value = Math.max(-1, Math.min(1, pan))
    const filter = context.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.value = 900
    filter.Q.value = 1.4
    filter.connect(output).connect(panner).connect(this.outside)
    for (let k = 0; k < 2; k++) {
      const start = at + k * BARK_GAP
      const oscillator = context.createOscillator()
      oscillator.type = 'sawtooth'
      oscillator.frequency.setValueAtTime(BARK_FROM, start)
      oscillator.frequency.exponentialRampToValueAtTime(BARK_TO, start + BARK_LENGTH)
      const envelope = context.createGain()
      envelope.gain.setValueAtTime(0, start)
      envelope.gain.linearRampToValueAtTime(1, start + 0.015)
      envelope.gain.exponentialRampToValueAtTime(0.001, start + BARK_LENGTH)
      oscillator.connect(envelope).connect(filter)
      oscillator.start(start)
      oscillator.stop(start + BARK_LENGTH + 0.02)
      if (k === 1) oscillator.onended = () => output.disconnect()
    }
    this.barks.push({ audioTime: at, distance })
    if (this.barks.length > 100) this.barks.shift()
  }

  /**
   * A soft rustle of feathers from a race's start perch: three quick
   * strokes of band-passed noise, each a little softer, placed by `pan`
   * and quieter with `distance` (metres). Its few nodes end with it.
   */
  feathers(distance: number, pan: number): void {
    const context = this.context
    if (!context || !this.outside || !this.noise) return
    const at = context.currentTime + this.lookahead
    const output = context.createGain()
    output.gain.value = FEATHER_GAIN * (1 - 0.6 * Math.min(1, distance / FEATHER_REACH))
    const panner = context.createStereoPanner()
    panner.pan.value = Math.max(-1, Math.min(1, pan))
    const filter = context.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.value = 3400
    filter.Q.value = 0.7
    filter.connect(output).connect(panner).connect(this.outside)
    for (let k = 0; k < 3; k++) {
      const start = at + k * FEATHER_GAP
      const stroke = context.createBufferSource()
      stroke.buffer = this.noise.whiteMono
      const envelope = context.createGain()
      envelope.gain.setValueAtTime(0, start)
      envelope.gain.linearRampToValueAtTime(1 - k * 0.25, start + 0.04)
      envelope.gain.setTargetAtTime(0, start + 0.05, 0.06)
      stroke.connect(envelope).connect(filter)
      stroke.start(start, Math.random() * 2, 0.4)
      if (k === 2) stroke.onended = () => output.disconnect()
    }
  }

  /**
   * A soft chime as the eagle passes through a race's finish gate: two bell
   * strikes, each a sine with a quieter octave, ringing out over about 1.5 s,
   * placed by `pan`. Its few nodes end with it.
   */
  chime(pan: number): void {
    const context = this.context
    if (!context || !this.outside) return
    const at = context.currentTime + this.lookahead
    const output = context.createGain()
    output.gain.value = CHIME_GAIN
    const panner = context.createStereoPanner()
    panner.pan.value = Math.max(-1, Math.min(1, pan)) * 0.5
    output.connect(panner).connect(this.outside)
    CHIME_NOTES.forEach((note, k) => {
      const start = at + k * CHIME_GAP
      for (const [ratio, level] of [[1, 1], [2, 0.3]] as const) {
        const tone = context.createOscillator()
        tone.frequency.value = note * ratio
        const envelope = context.createGain()
        envelope.gain.setValueAtTime(0, start)
        envelope.gain.linearRampToValueAtTime(level, start + 0.008)
        envelope.gain.setTargetAtTime(0, start + 0.01, ratio === 1 ? 0.45 : 0.2)
        tone.connect(envelope).connect(output)
        tone.start(start)
        tone.stop(start + 2)
        if (k === CHIME_NOTES.length - 1 && ratio === 1) tone.onended = () => output.disconnect()
      }
    })
  }

  /**
   * A camera shutter: two short clicks of filtered noise, the blades opening and closing.
   * It goes in after photo mode's fade, which silences everything else there.
   */
  shutter(): void {
    const context = this.context
    if (!context || !this.limiter || !this.noise || this.game.soundMuted) return
    const at = context.currentTime + 0.01
    const output = context.createGain()
    output.gain.value = 0.35 * this.game.soundVolume
    const filter = context.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.value = 2600
    filter.Q.value = 0.9
    filter.connect(output).connect(this.limiter)
    for (let k = 0; k < 2; k++) {
      const start = at + k * SHUTTER_GAP
      const click = context.createBufferSource()
      click.buffer = this.noise.whiteMono
      const envelope = context.createGain()
      envelope.gain.setValueAtTime(k === 0 ? 1 : 0.7, start)
      envelope.gain.setTargetAtTime(0, start + 0.002, 0.008)
      click.connect(envelope).connect(filter)
      click.start(start, Math.random() * 2, 0.05)
      if (k === 1) click.onended = () => output.disconnect()
    }
  }

  setHerds(herds: Herd[]): void {
    this.realHerds = herds
  }

  private debugState(): AudioDebugState {
    const levels = this.ambience?.levels ?? { wind: 0, whistle: 0, water: 0, falls: 0, hum: 0, birds: 0, crickets: 0, rain: 0 }
    return {
      started: this.context !== null,
      context: this.context?.state ?? 'none',
      latency: this.phone ? 'playback' : 'interactive',
      baseLatency: this.context?.baseLatency ?? 0,
      awake: {
        trains: this.voices.filter((v) => v.awake).length,
        ambience: this.ambience?.awake().awake ?? 0,
        music: this.music?.awake ?? false,
        cowbells: this.cowbells?.awake ?? false,
        station: this.station?.awake ?? false,
        of: VOICES + (this.ambience?.awake().of ?? 0) + 3,
      },
      master: { volume: this.game.soundVolume, muted: this.game.soundMuted, gain: this.master?.gain.value ?? 0, hush: this.hush?.gain.value ?? 0, muffled: this.underwater?.muffled ?? false },
      interior: this.interior,
      trains: this.debug.map((d, t) => {
        const voice = this.voiceOf[t]! >= 0 ? this.voices[this.voiceOf[t]!] : undefined
        return {
          ...d,
          gainParam: voice ? voice.output.gain.value : 0,
          rumble: voice ? voice.rumble.gain.value : 0,
          squealParam: voice ? voice.squeal.gain.value : 0,
          clicks: this.clicks[t]!,
        }
      }),
      ambience: { ...levels, total: levels.wind + levels.whistle + levels.water + levels.falls + levels.birds + levels.crickets + levels.rain },
      inputs: { ...this.inputs },
      horns: [...this.horns],
      barks: [...this.barks],
      thunders: [...this.thunders],
      cowbells: {
        bus: this.cowbells?.levels.bus ?? 0,
        heard: this.cowbells?.levels.heard ?? 0,
        nearest: this.cowbells?.levels.nearest ?? Infinity,
        strikes: this.cowbells?.levels.strikes ?? 0,
        herds: (this.cowbells?.herds ?? []).map((h) => ({ x: h.x, z: h.z, y: h.y })),
      },
      music: {
        ...(this.music?.debug ?? musicDebug()),
        volume: this.game.musicVolume,
        on: this.game.musicOn,
        gain: this.music?.out.gain.value ?? 0,
      },
      echo: { ...(this.echo?.debug ?? { valley: 0, wall: 0, delay: 0, wet: 0 }) },
      town: { ...this.townHeard, sources: this.towns?.length ?? 0 },
      enclosed: this.enclosed,
      stations: [...this.stations],
      locked: this.locked,
    }
  }

  dispose(): void {
    for (const off of this.unsubscribe.splice(0)) off()
    for (const type of GESTURES) removeEventListener(type, this.unlock, { capture: true })
    document.removeEventListener('visibilitychange', this.wake)
    if (this.lockTimer) clearTimeout(this.lockTimer)
    this.lockTimer = null
    this.locked = false
    if (this.fleet) this.fleet.onEvent = null
    // Closing the context frees every node, but only once the close
    // resolves; stopping the sources first ends the sound at once.
    for (const voice of this.voices) voice.dispose()
    this.voices = []
    this.ambience?.dispose()
    this.ambience = null
    this.cowbells?.dispose()
    this.cowbells = null
    this.station?.dispose()
    this.station = null
    this.eagle?.dispose()
    this.eagle = null
    this.car?.dispose()
    this.car = null
    this.music?.dispose()
    this.music = null
    this.echo?.dispose()
    this.echo = null
    this.reverb?.dispose()
    this.reverb = null
    this.town?.dispose()
    this.town = null
    this.outside?.disconnect()
    this.outside = null
    this.master?.disconnect()
    this.master = null
    this.underwater?.input.disconnect()
    this.underwater = null
    this.hush?.disconnect()
    this.hush = null
    this.limiter?.disconnect()
    this.limiter = null
    void this.context?.close()
    this.context = null
  }
}
