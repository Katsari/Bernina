// The score's text notation, parsed once at load into typed arrays.
//
// A part is a line of tokens: degrees `1` to `7` in the piece's key, `#4` and `b7`
// altered, `4^` the alphorn fa (harmonic 11), `'` and `,` for an octave up or down,
// `h9` an absolute horn harmonic, `:n` a length in beats, `r:n` a rest, `|` a bar
// line checked against the meter, `pp p mp mf f ff` dynamics with `<` and `>`
// hairpins, `!` `.` `-` accent, staccato and tenuto, `( ... )` a slur, `{4}3` an
// appoggiatura taking half the note, `~` a tie to the next note, `;` a breath.
//
// A chord track is roman numerals with lengths: `I | IV/1 | V7sus:1 V:2`.

export const DYNAMICS = ['pp', 'p', 'mp', 'mf', 'f', 'ff'] as const
/** Velocity of each dynamic mark. */
export const DYNAMIC_VELOCITY = [0.24, 0.34, 0.45, 0.57, 0.7, 0.82]
const MAJOR = [0, 2, 4, 5, 7, 9, 11]

export const N_ACCENT = 1
export const N_STACCATO = 2
export const N_TENUTO = 4
/** Slurred from the previous note: no new attack. */
export const N_SLUR = 8
/** A breath follows the note. */
export const N_BREATH = 16
export const N_FA = 32
/** The note is the second half of an appoggiatura, resolving the one before. */
export const N_RESOLUTION = 64
/** The note is an appoggiatura, leaning on the strong beat before it resolves. */
export const N_LEAN = 128
/** Formatting marks, kept so the text round-trips: a slur opens or closes here, a bar line follows. */
export const N_OPEN = 256
export const N_CLOSE = 512
export const N_BAR = 1024

/** One part, as parallel typed arrays, one entry per note or rest. */
export interface Part {
  count: number
  meter: number
  /** Beats from the start of the part, and length in beats. */
  beat: Float32Array
  len: Float32Array
  /** 1 to 7, or 0 for a rest, or -h for an absolute horn harmonic h. */
  degree: Int16Array
  /** Semitones of `#` and `b`, and octaves of `'` and `,`. */
  alter: Int8Array
  octave: Int8Array
  flags: Uint16Array
  /** Velocity from the dynamics and hairpins in force. */
  velocity: Float32Array
  /** The dynamic mark written before the note (index into DYNAMICS), -1 for none; a hairpin starting at it, 1 up, -1 down. */
  mark: Int8Array
  hairpin: Int8Array
  /** Total beats. */
  beats: number
}

export class NotationError extends Error {}

interface Raw {
  beat: number
  len: number
  degree: number
  alter: number
  octave: number
  flags: number
  mark: number
  hairpin: number
}

/** Parses one part. Throws `NotationError` on a bad token or a bar that does not fill the meter. */
export function parsePart(text: string, meter: number): Part {
  const raw: Raw[] = []
  const tokens = text
    .replace(/([|();<>])/g, ' $1 ')
    .split(/\s+/)
    .filter(Boolean)
  let beat = 0
  let barStart = 0
  let slurOpen = false
  let slurFirst = false
  let mark = -1
  let hairpin = 0
  let tie = false
  for (const token of tokens) {
    const dyn = (DYNAMICS as readonly string[]).indexOf(token)
    if (dyn >= 0) {
      mark = dyn
      continue
    }
    if (token === '<' || token === '>') {
      hairpin = token === '<' ? 1 : -1
      continue
    }
    if (token === '(') {
      if (slurOpen) throw new NotationError(`nested slur at beat ${beat}`)
      slurOpen = true
      slurFirst = true
      continue
    }
    if (token === ')') {
      if (!slurOpen) throw new NotationError(`slur closed but never opened at beat ${beat}`)
      slurOpen = false
      const last = raw[raw.length - 1]
      if (last) last.flags |= N_CLOSE
      continue
    }
    if (token === ';') {
      const last = raw[raw.length - 1]
      if (!last) throw new NotationError('breath before any note')
      last.flags |= N_BREATH
      continue
    }
    if (token === '|') {
      const length = beat - barStart
      if (length <= 0 || Math.abs(length / meter - Math.round(length / meter)) > 1e-6) throw new NotationError(`bar ending at beat ${beat} holds ${length} beats, not a whole number of ${meter}-beat bars`)
      barStart = beat
      const last = raw[raw.length - 1]
      if (last) last.flags |= N_BAR
      continue
    }
    const m = /^(?:\{([#b]?)([1-7])(\^?)([',]*)\})?(r|h\d+|([#b]?)([1-7])(\^?)([',]*))(?::(\d+(?:\.\d+)?))?([!.-]?)(~?)$/.exec(token)
    if (!m) throw new NotationError(`cannot read "${token}" at beat ${beat}`)
    const len = m[10] ? Number(m[10]) : 1
    if (!(len > 0)) throw new NotationError(`zero length at beat ${beat}`)
    let flags = 0
    if (m[11] === '!') flags |= N_ACCENT
    else if (m[11] === '.') flags |= N_STACCATO
    else if (m[11] === '-') flags |= N_TENUTO
    let degree = 0
    let alter = 0
    let octave = 0
    if (m[5] === 'r') {
      if (m[1] !== undefined || m[2] !== undefined) throw new NotationError(`an appoggiatura on a rest at beat ${beat}`)
    } else if (m[5]!.startsWith('h')) degree = -Number(m[5]!.slice(1))
    else {
      degree = Number(m[7])
      alter = m[6] === '#' ? 1 : m[6] === 'b' ? -1 : 0
      if (m[8] === '^') {
        if (degree !== 4 || alter !== 0) throw new NotationError(`only 4 takes the fa mark, at beat ${beat}`)
        flags |= N_FA
      }
      octave = octaves(m[9]!)
    }
    const inSlur = slurOpen && !slurFirst
    if (slurOpen && slurFirst) flags |= N_OPEN
    slurFirst = false
    if (tie) {
      const last = raw[raw.length - 1]!
      if (degree === 0 || last.degree !== degree || last.alter !== alter || last.octave !== octave) throw new NotationError(`a tie joins different notes at beat ${beat}`)
      last.len += len
      last.flags |= flags & (N_BAR | N_BREATH)
      beat += len
      tie = m[12] === '~'
      continue
    }
    const note: Raw = { beat, len, degree, alter, octave, flags: flags | (inSlur && degree !== 0 ? N_SLUR : 0), mark, hairpin }
    mark = -1
    hairpin = 0
    if (m[2] !== undefined) {
      const graceDegree = Number(m[2])
      const graceAlter = m[1] === '#' ? 1 : m[1] === 'b' ? -1 : 0
      const grace: Raw = { ...note, len: len / 2, degree: graceDegree, alter: graceAlter, octave: octaves(m[4]!), flags: (note.flags & ~(N_FA | N_BREATH)) | N_LEAN | (m[3] === '^' ? N_FA : 0) }
      raw.push(grace)
      raw.push({ ...note, beat: beat + len / 2, len: len / 2, flags: (note.flags & ~(N_OPEN | N_ACCENT)) | N_SLUR | N_RESOLUTION, mark: -1, hairpin: 0 })
    } else raw.push(note)
    beat += len
    tie = m[12] === '~'
  }
  if (slurOpen) throw new NotationError('a slur is never closed')
  if (tie) throw new NotationError('a tie at the end')
  if (beat > barStart) {
    const length = beat - barStart
    if (Math.abs(length / meter - Math.round(length / meter)) > 1e-6) throw new NotationError(`the last bar holds ${length} beats`)
  }
  return pack(raw, meter, beat)
}

const octaves = (marks: string): number => {
  let o = 0
  for (const c of marks) o += c === "'" ? 1 : -1
  return o
}

function pack(raw: Raw[], meter: number, beats: number): Part {
  const n = raw.length
  const part: Part = {
    count: n,
    meter,
    beat: new Float32Array(n),
    len: new Float32Array(n),
    degree: new Int16Array(n),
    alter: new Int8Array(n),
    octave: new Int8Array(n),
    flags: new Uint16Array(n),
    velocity: new Float32Array(n),
    mark: new Int8Array(n),
    hairpin: new Int8Array(n),
    beats,
  }
  raw.forEach((r, k) => {
    part.beat[k] = r.beat
    part.len[k] = r.len
    part.degree[k] = r.degree
    part.alter[k] = r.alter
    part.octave[k] = r.octave
    part.flags[k] = r.flags
    part.mark[k] = r.mark
    part.hairpin[k] = r.hairpin
  })
  // Dynamics: a mark holds until the next; a hairpin moves the level from its note to the next mark.
  let level = DYNAMIC_VELOCITY[2]!
  for (let k = 0; k < n; k++) {
    if (part.mark[k]! >= 0) level = DYNAMIC_VELOCITY[part.mark[k]!]!
    part.velocity[k] = level
    if (part.hairpin[k] !== 0) {
      let end = k + 1
      while (end < n && part.mark[end]! < 0) end++
      const to = end < n ? DYNAMIC_VELOCITY[part.mark[end]!]! : level + 0.12 * part.hairpin[k]!
      const from = part.beat[k]!
      const span = (end < n ? part.beat[end]! : beats) - from
      for (let j = k; j < end; j++) part.velocity[j] = level + ((to - level) * (part.beat[j]! - from)) / Math.max(span, 1e-6)
      k = end - 1
      level = to
    }
  }
  return part
}

/** Writes a part back as text; parsing the text gives the same part. */
export function formatPart(part: Part): string {
  const out: string[] = []
  for (let k = 0; k < part.count; k++) {
    const flags = part.flags[k]!
    if (part.mark[k]! >= 0) out.push(DYNAMICS[part.mark[k]!]!)
    if (part.hairpin[k] !== 0) out.push(part.hairpin[k]! > 0 ? '<' : '>')
    if (flags & N_OPEN) out.push('(')
    let token = ''
    if (flags & N_LEAN) {
      const next = k + 1
      token = `{${noteText(part, k)}}${noteText(part, next)}`
      const len = part.len[k]! + part.len[next]!
      if (len !== 1) token += `:${trim(len)}`
      token += articulation(flags)
      out.push(token)
      k = next
      pushAfter(out, part.flags[k]!)
      continue
    }
    token = part.degree[k] === 0 ? 'r' : noteText(part, k)
    if (part.len[k] !== 1 || part.degree[k] === 0) token += `:${trim(part.len[k]!)}`
    token += articulation(flags)
    out.push(token)
    pushAfter(out, flags)
  }
  return out.join(' ')
}

function pushAfter(out: string[], flags: number): void {
  if (flags & N_CLOSE) out.push(')')
  if (flags & N_BREATH) out.push(';')
  if (flags & N_BAR) out.push('|')
}

const articulation = (flags: number): string => (flags & N_ACCENT ? '!' : flags & N_STACCATO ? '.' : flags & N_TENUTO ? '-' : '')
const trim = (x: number): string => String(Math.round(x * 1000) / 1000)

function noteText(part: Part, k: number): string {
  const d = part.degree[k]!
  if (d < 0) return `h${-d}`
  const alter = part.alter[k]! > 0 ? '#' : part.alter[k]! < 0 ? 'b' : ''
  const o = part.octave[k]!
  const marks = o > 0 ? "'".repeat(o) : ','.repeat(-o)
  return `${alter}${d}${part.flags[k]! & N_FA ? '^' : ''}${marks}`
}

// Chords.

export interface Chord {
  beat: number
  len: number
  symbol: string
  /** Semitones of the root above the key's tonic, 0 to 11. */
  root: number
  /** Semitones of each chord tone above the root, the root first. */
  tones: number[]
  /** Semitones of the bass above the tonic, 0 to 11. */
  bass: number
  minor: boolean
}

export interface ChordTrack {
  chords: Chord[]
  beats: number
}

const NUMERALS = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii']

/** Parses a roman numeral chord in a major key: `IV/1`, `ii7`, `V7sus`, `bVI`, `viio`, and `I5` for a bare fifth. */
export function parseChord(symbol: string): Omit<Chord, 'beat' | 'len'> {
  const m = /^([#b]?)(VII|VI|V|IV|III|II|I|vii|vi|v|iv|iii|ii|i)(o|\+)?(maj7|7|6|9|add9|5)?(sus2|sus4|sus)?(?:\/([#b]?)([1-7]))?$/.exec(symbol)
  if (!m) throw new NotationError(`cannot read the chord "${symbol}"`)
  const shift = m[1] === '#' ? 1 : m[1] === 'b' ? -1 : 0
  const index = NUMERALS.indexOf(m[2]!.toLowerCase())
  const minor = m[2] === m[2]!.toLowerCase()
  const root = (MAJOR[index]! + shift + 12) % 12
  let third = minor ? 3 : 4
  let fifth = 7
  if (m[3] === 'o') fifth = 6
  if (m[3] === '+') fifth = 8
  if (m[5] === 'sus2') third = 2
  else if (m[5]) third = 5
  const tones = m[4] === '5' ? [0, fifth] : [0, third, fifth]
  if (m[4] === '7') tones.push(m[3] === 'o' ? 9 : 10)
  if (m[4] === 'maj7') tones.push(11)
  if (m[4] === '6') tones.push(9)
  if (m[4] === '9') tones.push(10, 14)
  if (m[4] === 'add9') tones.push(14)
  let bass = root
  if (m[7]) bass = (MAJOR[Number(m[7]) - 1]! + (m[6] === '#' ? 1 : m[6] === 'b' ? -1 : 0) + 12) % 12
  return { symbol, root, tones, bass, minor: minor && m[3] !== 'o' }
}

/** Parses a chord track: chords with optional `:beats`, bar lines checked against the meter; a chord without a length fills its bar's remaining beats equally with its neighbours. */
export function parseChords(text: string, meter: number): ChordTrack {
  const chords: Chord[] = []
  let beat = 0
  for (const bar of text.split('|').map((b) => b.trim())) {
    if (!bar) throw new NotationError('an empty bar in a chord track')
    const items = bar.split(/\s+/).map((t) => {
      const [symbol, len] = t.split(':')
      return { symbol: symbol!, len: len === undefined ? NaN : Number(len) }
    })
    const given = items.reduce((s, i) => s + (Number.isNaN(i.len) ? 0 : i.len), 0)
    const free = items.filter((i) => Number.isNaN(i.len)).length
    const total = free > 0 ? Math.max(meter, Math.ceil((given + free) / meter) * meter) : given
    const each = free > 0 ? (total - given) / free : 0
    if (Math.abs(total / meter - Math.round(total / meter)) > 1e-6 || each < 0) throw new NotationError(`chord bar "${bar}" does not fill whole bars of ${meter}`)
    for (const item of items) {
      const len = Number.isNaN(item.len) ? each : item.len
      chords.push({ ...parseChord(item.symbol), beat, len })
      beat += len
    }
  }
  return { chords, beats: beat }
}

/** The chord sounding at `beat`. */
export function chordAt(track: ChordTrack, beat: number): Chord {
  const c = track.chords
  for (let k = c.length - 1; k >= 0; k--) if (c[k]!.beat <= beat + 1e-6) return c[k]!
  return c[0]!
}

// Pitch.

export type Tuning = 'equal' | 'pure'
/** Pure ratios of the major scale over its tonic, as a natural horn's harmonics give them. */
const PURE = [1, 9 / 8, 5 / 4, 4 / 3, 3 / 2, 5 / 3, 15 / 8]
/** The alphorn fa: harmonic 11 over the tonic, 551.3 cents. */
export const FA_RATIO = 11 / 8

/**
 * Hertz of note `k` of a part, whose degree 1 is `tonic` hertz. Pure tuning
 * gives the horn's ratios, the fa always harmonic 11; `root` is the key's horn
 * fundamental, for absolute harmonics.
 */
export function noteHz(part: Part, k: number, tonic: number, root: number, tuning: Tuning): number {
  const d = part.degree[k]!
  if (d < 0) return root * -d
  const octave = 2 ** part.octave[k]!
  if (part.flags[k]! & N_FA) return tonic * FA_RATIO * octave
  const alter = part.alter[k]!
  if (tuning === 'pure' && alter === 0) return tonic * PURE[d - 1]! * octave
  return tonic * 2 ** ((MAJOR[d - 1]! + alter) / 12) * octave
}

/** Semitones of a scale degree above the tonic, for the harmony checks; the fa counts as its 551 cents. */
export function degreeSemis(part: Part, k: number): number {
  const d = part.degree[k]!
  if (part.flags[k]! & N_FA) return 5.513 + 12 * part.octave[k]!
  return MAJOR[d - 1]! + part.alter[k]! + 12 * part.octave[k]!
}
