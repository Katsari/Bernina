// The rules of the music without any Web Audio, so the Node tests can import them.
// Pitches are semitones above a key's root, the second octave D or G of a natural horn.
import { clamp01, SeededRandom, smooth } from './random'

export type Key = 'D' | 'G'
/** Horn fundamentals, D2 and G2, in hertz. */
export const KEY_ROOT: Record<Key, number> = { D: 73.41619, G: 97.99886 }
/** Natural horn harmonics of the motif. 11 is the alphorn fa, about half way between a fourth and a sharp fourth. */
export const MOTIF = [8, 9, 10, 12, 11] as const

export const semisOfHarmonic = (h: number): number => 12 * Math.log2(h)
export const hz = (key: Key, semis: number): number => KEY_ROOT[key] * 2 ** (semis / 12)

export const REGIONS = ['engadin', 'pass', 'descent', 'poschiavo', 'tirano'] as const
export type Region = (typeof REGIONS)[number]
/**
 * Chainage in metres from St. Moritz where each region hands over to the
 * next: past Morteratsch, at Ospizio Bernina (the watershed, and the key
 * change), below Cadera, and past the Brusio spiral.
 */
export const REGION_EDGES = [13000, 23000, 40000, 56000] as const
export const CROSSFADE = 1000
export const REGION_KEY: readonly Key[] = ['D', 'D', 'G', 'G', 'G']

/** Share of each region at a chainage, summing to 1; `NaN` counts as the Engadin. */
export function regionWeights(chainage: number, out: Float64Array = new Float64Array(REGIONS.length)): Float64Array {
  const c = Number.isFinite(chainage) ? chainage : 0
  let before = 1
  for (let k = 0; k < REGION_EDGES.length; k++) {
    const past = smooth(REGION_EDGES[k]! - CROSSFADE / 2, REGION_EDGES[k]! + CROSSFADE / 2, c)
    out[k] = before - past
    before = past
  }
  out[REGIONS.length - 1] = before
  return out
}

/** Summit of the line at Ospizio Bernina, metres above sea level. */
const SUMMIT = 2253
/** 0 at the summit, rising one step for every 200 m lost, 1 after 1000 m. */
export function descentWarmth(elevation: number): number {
  return clamp01(Math.floor(Math.max(0, SUMMIT - elevation) / 200) / 5)
}

/** Seconds: music and rest ranges by day and at night or in a storm, and the pass's longer rests. */
export const EPISODE = { day: [45, 120], night: [45, 90] } as const
export const SILENCE = { day: [2, 6], night: [3, 9], pass: [5, 12] } as const

/**
 * Length of one episode of music. `sparse` is 0 by day and 1 at night or in a
 * storm. Short episodes are likelier. With the rests between them, music is
 * about 90 % of the time by day and 85 % at night.
 */
export function episodeLength(u: number, sparse: number): number {
  const lo = EPISODE.day[0]
  const hi = EPISODE.day[1] + (EPISODE.night[1] - EPISODE.day[1]) * clamp01(sparse)
  return lo + (hi - lo) * u ** (1.5 - 0.5 * clamp01(sparse))
}

/** Length of one rest between episodes; `pass` is the Bernina Pass region's share, whose rests are longest. */
export function silenceLength(u: number, sparse: number, pass: number): number {
  const s = clamp01(sparse)
  let lo = SILENCE.day[0] + (SILENCE.night[0] - SILENCE.day[0]) * s
  let hi = SILENCE.day[1] + (SILENCE.night[1] - SILENCE.day[1]) * s
  const p = clamp01(pass)
  lo = Math.max(lo, lo + (SILENCE.pass[0] - lo) * p)
  hi = Math.max(hi, hi + (SILENCE.pass[1] - hi) * p)
  return lo + (hi - lo) * u ** (0.5 + 0.5 * s)
}

/** Seconds the music takes to come in and to die away at the ends of an episode. */
export const FADE_IN = 4
export const FADE_OUT = 6

/** Alternating episodes and silences, drawn from a seeded stream. */
export class Episodes {
  playing = false
  start = 0
  end = 0
  /** Episodes started so far. */
  count = 0
  private readonly random: SeededRandom

  /** `fadeOut` is the seconds the music dies away over at the end of an episode. */
  constructor(
    seed = 20260927,
    readonly fadeOut = FADE_OUT,
  ) {
    this.random = new SeededRandom(seed)
  }

  /** The first episode comes after `wait` seconds. */
  begin(now: number, wait: number): void {
    this.playing = false
    this.start = now
    this.end = now + wait
  }

  /** Moves to the next episode or silence when the current one is over. Returns true on a change. */
  update(now: number, sparse: number, pass: number): boolean {
    if (now < this.end) return false
    const from = Math.max(this.end, now - 1)
    this.playing = !this.playing
    this.start = from
    this.end = from + (this.playing ? episodeLength(this.random.next(), sparse) : silenceLength(this.random.next(), sparse, pass))
    if (this.playing) this.count++
    return true
  }

  /** Starts an episode now whatever is playing, for a one-time cue. */
  force(now: number, length: number): void {
    this.playing = true
    this.start = now
    this.end = now + length
    this.count++
  }

  /** 0 to 1: the fade in and out of the current episode, 0 in a silence. */
  envelope(now: number): number {
    if (!this.playing) return 0
    return smooth(this.start, this.start + FADE_IN, now) * (1 - smooth(this.end - this.fadeOut, this.end, now))
  }
}

/** Rail length between joints, in metres. Short welded panels on the Bernina line are 18 to 36 m. */
export const JOINT_SPACING = 18
/** Below this speed, in m/s, the Ländler rhythm stops. */
export const RHYTHM_SPEED = 3.5
/** The bar of three beats, in seconds, lies in this range. */
export const BAR = [1.1, 2.0] as const
const MULTIPLES = [0.25, 0.5, 1, 2, 3, 4] as const

/**
 * Length of a 3/4 bar in seconds while riding at `speed` m/s: a whole number
 * of joint periods, or a half or quarter of one, so every downbeat lands on a rail click.
 * `previous` keeps the last multiple while it still fits a wider range, so the
 * tempo does not flip at a boundary. Returns 0 below `RHYTHM_SPEED`.
 */
export function ridingBar(speed: number, previous = 0): { bar: number; multiple: number } {
  if (!(speed >= RHYTHM_SPEED)) return { bar: 0, multiple: 0 }
  const period = JOINT_SPACING / speed
  if (previous > 0) {
    const bar = previous * period
    if (bar >= BAR[0] * 0.85 && bar <= BAR[1] * 1.15) return { bar, multiple: previous }
  }
  let best: number = MULTIPLES[0]
  let miss = Infinity
  const middle = Math.sqrt(BAR[0] * BAR[1])
  for (const m of MULTIPLES) {
    const d = Math.abs(Math.log((m * period) / middle))
    if (d < miss) {
      miss = d
      best = m
    }
  }
  return { bar: best * period, multiple: best }
}

/** 1 beyond 150 m of a station, 0 within 50 m, so the music gives way to the platform. */
export function stationFade(distance: number): number {
  return smooth(50, 150, distance)
}

/**
 * The Camerata Pontresina's salon concerts in the Taiswald: 11:00 on fair
 * summer days. Returns how loud the waltz is heard, 0 to 1.
 */
export function taiswaldConcert(summer: boolean, fair: boolean, hour: number, distance: number): number {
  if (!summer || !fair || hour < 11 || hour >= 12.25) return 0
  return smooth(1500, 300, distance)
}

/** The Poschiavo town band's Sunday morning chorale, 0 to 1. The band is real, the timing invented. */
export function sundayChorale(sunday: boolean, storm: number, hour: number, distance: number): number {
  if (!sunday || storm > 0.3 || hour < 9.5 || hour >= 11.5) return 0
  return smooth(1800, 400, distance)
}

/** Distances in metres under which the one-time cues start. */
export const PALU_VIEW = 700
export const SPIRAL_VIEW = 450

/** Every input the music reads, gathered by the audio engine once per tick. */
export interface MusicInputs {
  /** 0 at dawn to 1 at night, up to 1.1 before dawn. */
  dayTime: number
  clockHour: number
  storm: number
  rain: number
  snow: number
  fair: boolean
  summer: boolean
  sunday: boolean
  /** Metres above the ground, and above sea level. */
  height: number
  elevation: number
  /** Metres from St. Moritz along the line, of the listener's nearest track point. */
  chainage: number
  stationDistance: number
  /** Metres to Alp Grüm, the Brusio spiral, the Taiswald concert site and the Poschiavo piazza. */
  palu: number
  spiral: number
  taiswald: number
  piazza: number
  ride: boolean
  /** Speed of the ridden train, m/s. */
  trainSpeed: number
  /** 0 in the open to 1 deep in a tunnel. */
  enclosed: number
  underwater: boolean
  /** Already 0 when muted or switched off. */
  volume: number
}

export function defaultMusicInputs(): MusicInputs {
  return {
    dayTime: 0.4,
    clockHour: 13,
    storm: 0,
    rain: 0,
    snow: 0,
    fair: true,
    summer: true,
    sunday: false,
    height: 300,
    elevation: 1800,
    chainage: 0,
    stationDistance: Infinity,
    palu: Infinity,
    spiral: Infinity,
    taiswald: Infinity,
    piazza: Infinity,
    ride: false,
    trainSpeed: 0,
    enclosed: 0,
    underwater: false,
    volume: 0.6,
  }
}

/**
 * The nearest point of the line to a listener, by a coarse pass over every
 * tenth point and a fine pass around the best one. `points` holds x, z pairs
 * or x, y, z triples as `stride` says.
 */
export function nearestChainage(points: Float32Array, chainages: Float32Array, stride: number, x: number, z: number): number {
  const n = chainages.length
  if (n === 0) return NaN
  let best = 0
  let bestD = Infinity
  for (let i = 0; i < n; i += 10) {
    const dx = points[i * stride]! - x
    const dz = points[i * stride + stride - 1]! - z
    const d = dx * dx + dz * dz
    if (d < bestD) {
      bestD = d
      best = i
    }
  }
  const from = Math.max(0, best - 10)
  const to = Math.min(n - 1, best + 10)
  for (let i = from; i <= to; i++) {
    const dx = points[i * stride]! - x
    const dz = points[i * stride + stride - 1]! - z
    const d = dx * dx + dz * dz
    if (d < bestD) {
      bestD = d
      best = i
    }
  }
  return chainages[best]!
}
