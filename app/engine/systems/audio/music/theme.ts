// A piece as data: its key, meter and tempo, and cells of a few bars, each with
// its melodic parts by role and a chord track. Accompaniment comes from patterns,
// short strings of chord tones on beats, played over the chord track.
import type { Key } from '../score'
import { NotationError, parseChords, parsePart, type ChordTrack, type Part } from './notation'

/** The melodic roles a cell may fill; the conductor gives each an instrument. */
export type Role = 'lead' | 'answer' | 'drone' | 'alto' | 'tenor' | 'bass'
export const ROLES: readonly Role[] = ['lead', 'answer', 'drone', 'alto', 'tenor', 'bass']

export interface CellSpec {
  lead?: string
  answer?: string
  drone?: string
  alto?: string
  tenor?: string
  bass?: string
  chords: string
  /** Crotchets per minute for this cell alone, as each turn of a round dance quickens. */
  tempo?: number
  /** The cell ends a statement on a cadence, so the phrase slows into it. */
  cadence?: boolean
  /** The role that carries the tune, when one instrument plays the cell alone. */
  tune?: Role
}

export interface ThemeSpec {
  id: string
  name: string
  gloss: string
  key: Key
  meter: number
  /** Crotchets per minute. */
  tempo: number
  cells: Record<string, CellSpec>
}

export interface Cell {
  name: string
  bars: number
  parts: Partial<Record<Role, Part>>
  chords: ChordTrack
  cadence: boolean
  tune: Role
  tempo: number
  /** Beat of the highest tune note, where the phrase arch peaks, as a share of the cell. */
  peak: number
  /** Scale steps of that note above degree 1, octaves included. */
  high: number
}

export interface Theme {
  id: string
  name: string
  gloss: string
  key: Key
  meter: number
  tempo: number
  cells: Record<string, Cell>
}

/** The same theme in another key: every degree and chord moves with the tonic. */
export const inKey = (t: Theme, key: Key, id: string, name: string): Theme => ({ ...t, id, name, key })

/** Parses every cell of a theme, checking that each part and the chords fill the same bars. */
export function theme(spec: ThemeSpec): Theme {
  const cells: Record<string, Cell> = {}
  for (const [name, c] of Object.entries(spec.cells)) {
    const chords = parseChords(c.chords, spec.meter)
    const parts: Partial<Record<Role, Part>> = {}
    for (const role of ROLES) {
      const text = c[role]
      if (!text) continue
      const part = parsePart(text, spec.meter)
      if (Math.abs(part.beats - chords.beats) > 1e-6) throw new NotationError(`${spec.id}.${name}: the ${role} holds ${part.beats} beats, the chords ${chords.beats}`)
      parts[role] = part
    }
    let peak = 0
    let high = -Infinity
    const tune = c.tune ?? (parts.lead ? 'lead' : parts.answer ? 'answer' : 'drone')
    const lead = parts[tune]
    if (lead) {
      for (let k = 0; k < lead.count; k++) {
        if (lead.degree[k]! <= 0) continue
        const pitch = lead.octave[k]! * 7 + lead.degree[k]!
        if (pitch > high) {
          high = pitch
          peak = lead.beat[k]! / chords.beats
        }
      }
    }
    cells[name] = { name, bars: chords.beats / spec.meter, parts, chords, cadence: c.cadence ?? false, tune, tempo: c.tempo ?? spec.tempo, peak, high }
  }
  return { id: spec.id, name: spec.name, gloss: spec.gloss, key: spec.key, meter: spec.meter, tempo: spec.tempo, cells }
}

// Accompaniment patterns.

/** B the chord's bass, R its root, 3 5 7 its third, fifth and seventh, 8 10 12 those an octave up, C the whole chord. */
export type Tone = 'B' | 'R' | '3' | '5' | '7' | '8' | '10' | '12' | 'C'

export interface PatternEvent {
  beat: number
  tone: Tone
  octave: number
  /** Beats the note is held before it is damped. */
  len: number
  accent: boolean
}

/**
 * Parses a pattern of one bar: events `beat:tone`, with `'` or `,` for octaves,
 * `~n` for a held length in beats (default 1) and `!` for an accent, as in
 * `0:B,, 1.5:5' 2.5:3'~2`.
 */
export function parsePattern(text: string, meter: number): PatternEvent[] {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      const m = /^(\d+(?:\.\d+)?):(B|R|C|10|12|3|5|7|8)([',]*)(?:~(\d+(?:\.\d+)?))?(!?)$/.exec(token)
      if (!m) throw new NotationError(`cannot read the pattern event "${token}"`)
      const beat = Number(m[1])
      if (beat >= meter) throw new NotationError(`pattern event "${token}" falls outside a bar of ${meter}`)
      let octave = 0
      for (const c of m[3]!) octave += c === "'" ? 1 : -1
      return { beat, tone: m[2] as Tone, octave, len: m[4] ? Number(m[4]) : 1, accent: m[5] === '!' }
    })
}

/**
 * Semitones above the tonic of the base octave for a pattern tone over a chord:
 * the root sits in the base octave, the other tones above it.
 */
export function toneSemis(tone: Exclude<Tone, 'C'>, root: number, tones: readonly number[], bass: number): number {
  switch (tone) {
    case 'B':
      return bass
    case 'R':
      return root
    case '3':
      return root + tones[1]!
    case '5':
      return root + tones[2]!
    case '7':
      return root + (tones[3] ?? 12)
    case '8':
      return root + 12
    case '10':
      return root + tones[1]! + 12
    case '12':
      return root + tones[2]! + 12
  }
}
