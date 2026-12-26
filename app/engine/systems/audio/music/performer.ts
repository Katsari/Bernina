// How each note is played rather than written: 1/f timing and loudness drift per
// player (Hennig et al. 2011), the phrase arch and final ritard (KTH rules),
// articulation lengths, slurs that overlap, breaths, portamento and vibrato that
// comes in late. Pure functions and seeded state, so renders repeat.
import { SeededRandom } from '../random'
import { Inst } from './protocol'
import { N_ACCENT, N_BREATH, N_LEAN, N_SLUR, N_STACCATO, N_TENUTO } from './notation'

/**
 * Voss-McCartney 1/f noise over `rows` octaves, scaled to unit standard
 * deviation. Each call is one step: one note, for a player's timing.
 */
export class OneOverF {
  private readonly rows: Float64Array
  private sum = 0
  private count = 0
  private readonly scale: number

  constructor(
    private readonly random: SeededRandom,
    rows = 10,
  ) {
    this.rows = new Float64Array(rows)
    for (let r = 0; r < rows; r++) {
      this.rows[r] = random.next() * 2 - 1
      this.sum += this.rows[r]!
    }
    // Each row and the white term are uniform on -1 to 1, of variance 1/3.
    this.scale = 1 / Math.sqrt((rows + 1) / 3)
  }

  next(): number {
    this.count++
    let r = 0
    let c = this.count
    while (r < this.rows.length - 1 && (c & 1) === 0) {
      c >>= 1
      r++
    }
    const fresh = this.random.next() * 2 - 1
    this.sum += fresh - this.rows[r]!
    this.rows[r] = fresh
    return (this.sum + this.random.next() * 2 - 1) * this.scale
  }
}

export type Family = 'brass' | 'reed' | 'string' | 'pluck' | 'bell' | 'pad'

export function familyOf(inst: number): Family {
  switch (inst) {
    case Inst.Horn:
    case Inst.Alphorn:
    case Inst.Cornet:
    case Inst.Flugelhorn:
    case Inst.Tuba:
      return 'brass'
    case Inst.Clarinet:
    case Inst.Orgeli:
    case Inst.Fisarmonica:
      return 'reed'
    case Inst.Cello:
    case Inst.Violin:
      return 'string'
    case Inst.Pad:
      return 'pad'
    case Inst.Bell:
    case Inst.Celesta:
    case Inst.Glass:
      return 'bell'
    default:
      return 'pluck'
  }
}

/** One musician: independent 1/f streams for timing and loudness, and a stream of plain chances. */
export class Player {
  private readonly timing: OneOverF
  private readonly loudness: OneOverF
  readonly random: SeededRandom

  /** `timingSd` in seconds: 0.008 to 0.015 for a melody, 0.004 to 0.006 for the rhythm section. */
  constructor(
    seed: number,
    readonly timingSd: number,
  ) {
    this.random = new SeededRandom(seed)
    this.timing = new OneOverF(new SeededRandom(seed ^ 0x51ed), 10)
    this.loudness = new OneOverF(new SeededRandom(seed ^ 0x2c1b), 8)
  }

  /** Seconds this note is early or late. */
  nextTiming(): number {
    return this.timing.next() * this.timingSd
  }

  /** A loudness factor within about 1.5 dB. */
  nextLoudness(): number {
    return 10 ** ((this.loudness.next() * 0.7) / 20)
  }
}

/** 0 at the ends of a phrase rising to 1 at its peak, `x` and `peak` as shares of the phrase. */
export function arch(x: number, peak: number): number {
  const p = Math.min(0.95, Math.max(0.05, peak))
  return x <= p ? x / p : Math.max(0, (1 - x) / (1 - p))
}

/**
 * The length of a beat against the written one at share `x` of a phrase: up to
 * 3 % faster toward the peak, and slowing by `ritard` over the last `lastShare`.
 */
export function beatStretch(x: number, peak: number, lastShare: number, ritard: number): number {
  let s = 1 / (1 + 0.03 * arch(x, peak))
  if (ritard > 0 && x > 1 - lastShare) s *= 1 + ritard * ((x - (1 - lastShare)) / lastShare)
  return s
}

/** Loudness factor of the phrase arch: up to 3 dB at the peak. */
export const archGain = (x: number, peak: number): number => 10 ** ((3 * arch(x, peak)) / 20)

/** Share of the written length a note sounds, before slurs and breaths. */
export function heldShare(flags: number, beats: number, family: Family): number {
  let share = flags & N_STACCATO ? 0.45 : flags & N_TENUTO ? 0.95 : family === 'pluck' || family === 'bell' ? 1 : 0.86
  // Duration contrast: short notes a little shorter, long ones a little longer.
  if (beats < 0.75) share *= 0.92
  else if (beats >= 2) share *= 1.04
  return share
}

export interface Played {
  /** Seconds added to the written onset. */
  shift: number
  /** Seconds the note sounds. */
  dur: number
  velocity: number
  vibDepth: number
  vibRate: number
  vibOnset: number
  /** Seconds to glide from the previous note; 0 for the voice's own slur time. */
  glide: number
  /** Cents added to the written pitch. */
  cents: number
}

export interface NoteContext {
  inst: number
  flags: number
  /** Written length in beats and in seconds, and the seconds to the next note's onset. */
  beats: number
  seconds: number
  toNext: number
  /** The next note of the part is slurred from this one. */
  nextSlurred: boolean
  /** Dynamic velocity, phrase arch gain and whether this is the phrase's highest note. */
  velocity: number
  archGain: number
  highest: boolean
  /** Semitones from the previous note of the part, for portamento; NaN if none. */
  interval: number
  /** Scale degree 1 to 7, for the leading tone. */
  degree: number
  /** The part plays exactly on the beat, as the bass on a rail click does. */
  strict: boolean
  /** A second part doubling another: a little late and apart. */
  second: boolean
}

const VIBRATO: Record<Family, readonly [number, number]> = {
  brass: [0, 4],
  reed: [3, 8],
  string: [10, 25],
  pluck: [0, 0],
  bell: [0, 0],
  pad: [0, 0],
}

/** How `player` plays one note. */
export function perform(player: Player, c: NoteContext, out: Played): Played {
  const family = familyOf(c.inst)
  const r = player.random
  out.shift = c.strict ? 0 : player.nextTiming()
  if (c.second) out.shift += 0.005 + 0.015 * r.next()
  let dur = c.seconds * heldShare(c.flags, c.beats, family)
  if (c.nextSlurred && family !== 'pluck' && family !== 'bell') {
    // Slurred on: sound into the next note by 20 to 40 ms.
    dur = Math.max(dur, c.toNext + 0.02 + 0.02 * r.next())
  }
  if (c.flags & N_BREATH && (family === 'brass' || family === 'reed')) dur = Math.min(dur, c.seconds - 0.15)
  out.dur = Math.max(0.06, dur)
  let v = c.velocity * c.archGain * player.nextLoudness()
  if (c.highest) v *= 10 ** (1 / 20)
  if (c.flags & N_ACCENT) v *= 10 ** (2.5 / 20)
  if (c.flags & N_LEAN) v *= 10 ** (1.5 / 20)
  out.velocity = Math.min(1, v)
  out.vibDepth = 0
  out.vibRate = 5.5
  out.vibOnset = 0.3
  const [lo, hi] = VIBRATO[family]
  if (hi > 0 && out.dur > 0.4) {
    out.vibDepth = lo + (hi - lo) * r.next()
    out.vibRate = 5 + 1.5 * r.next()
    out.vibOnset = 0.2 + 0.3 * r.next()
  }
  out.glide = 0
  const slurred = (c.flags & N_SLUR) !== 0
  // Strings always slide an octave leap under a slur; smaller leaps of a fourth or more one time in four.
  const leap = Math.abs(c.interval)
  if (slurred && (family === 'string' || c.inst === Inst.Clarinet) && leap >= 5 && ((family === 'string' && leap >= 12) || r.next() < 0.25)) out.glide = 0.06 + 0.06 * r.next()
  out.cents = 0
  if (family === 'string' && c.degree === 7) out.cents += 5 + 5 * r.next()
  if (c.second) out.cents += (r.next() < 0.5 ? -1 : 1) * (3 + 5 * r.next())
  return out
}

export function played(): Played {
  return { shift: 0, dur: 0, velocity: 0, vibDepth: 0, vibRate: 5.5, vibOnset: 0.3, glide: 0, cents: 0 }
}
