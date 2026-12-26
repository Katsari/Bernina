// The conductor plans an episode as a row of cells and rests, then plays it one
// bar at a time just ahead of the audio clock: melody roles through the performer,
// the string pad voiced by common tones, and the harp, the dance accompaniment or
// the riding rhythm from patterns over the chord track. A bar is placed when its
// start comes within the lead time, so a change of train speed, a tunnel or a cut
// takes effect at the next bar.
import { SeededRandom } from '../random'
import { KEY_ROOT, type Key } from '../score'
import { chordAt, degreeSemis, N_ACCENT, N_FA, N_LEAN, N_SLUR, N_STACCATO, noteHz, type Chord, type Part, type Tuning } from './notation'
import { arch, archGain, beatStretch, perform, played, Player, type NoteContext } from './performer'
import { Bus, F_ACCENT, F_SLUR, F_SOFT, F_STACCATO, Inst } from './protocol'
import { inKey, parsePattern, toneSemis, type Cell, type PatternEvent, type Role, type Theme } from './theme'
import { GOD } from './themes/concerts'
import { CHANZUN, LEJS, PATTERNS, STAILAS } from './themes/engadin'
import { PORTA, VADRET } from './themes/pass'
import { CORALE, DISCESA, GIROTONDO, LANDLER, VALZER } from './themes/south'
import { TEMPORALE } from './themes/weather'

export type Piece =
  | 'chanzun'
  | 'lejs'
  | 'golden'
  | 'stailas'
  | 'plovgia'
  | 'vadret'
  | 'discesa'
  | 'landler'
  | 'valzer'
  | 'temporale'
  | 'porta'
  | 'girotondo'
  | 'god'
  | 'corale'
export const PIECE_NAMES: Record<Piece, string> = {
  chanzun: 'Chanzun da la val',
  lejs: 'Lejs',
  golden: 'Lejs',
  stailas: 'Stailas',
  plovgia: 'Plövgia',
  vadret: 'Vadret',
  discesa: 'La discesa',
  landler: 'Il Ländler del Borgo',
  valzer: 'Valzer della Madonna',
  temporale: 'Temporale',
  porta: 'La porta del Sud',
  girotondo: 'Girotondo',
  god: 'Il god chanta',
  corale: 'Corale della domenica',
}
/** The Italian names of the night and rain forms south of the pass. */
const SOUTH_NAMES: Partial<Record<Piece, string>> = { stailas: 'Stelle', plovgia: 'Pioggia' }

/** Where the notes go: the score batches them for the worklet. */
export interface Sink {
  note(time: number, inst: number, hz: number, velocity: number, duration: number, flags: number, pan: number, part: number, phrase: number, vibDepth: number, vibRate: number, vibOnset: number, glide: number): void
  /** Drops queued notes on the buses in `mask` from `time` and releases the sounding ones over `fade` seconds. */
  hush(time: number, mask: number, fade: number): void
}

interface Seat {
  inst: number
  /** Degree 1 of this role is the key's horn root times this. */
  mult: number
  tuning: Tuning
  pan: number
  part: number
  /** Scales the written dynamics. */
  level: number
  flags: number
  /** Cents off pitch, as a band's tuba sits a little flat. */
  cents: number
  /** Scale steps the line is moved, for a second part a third under the tune. */
  shift: number
  /** Repeated quick plucks through each note, as a mandolin holds a note. */
  tremolo: boolean
  /** A player a little late and apart from the others. */
  loose: boolean
}

type Style = 'drops' | 'song' | 'rain' | 'arpeggio' | 'landler' | 'waltz' | 'salon' | 'none'

interface Orchestra {
  theme: Theme
  voices: { role: Role; seat: Seat }[]
  /** One instrument plays the tune and fills its gaps from the other role. */
  merge: Seat | null
  /** `swells`: each chord rises and dies away inside its length, as storm swells do. */
  pad: { lo: number; hi: number; level: number; bass: boolean; soft: boolean; swells?: boolean } | null
  /** Harp patterns between the tune's notes, or a dance accompaniment on every bar. */
  style: Style
  harpInst: number
  harpLevel: number
  tempo: number
  /** Minor harmony and no fa: I to vi, IV to ii. */
  rain: boolean
  /** A church bell on the last cadence. */
  bell: boolean
  /** The instrument of the riding rhythm's chords: guitar in the north, örgeli in the south. */
  rideChords: number
}

interface Step {
  cell: Cell | null
  bars: number
}

export interface PieceOptions {
  key: Key
  snow: boolean
  /** 0 at the summit to 1 a thousand metres down: the descent's orchestration. */
  warmth: number
  /** Lo spartiacque, the D-to-G bridge, opens the piece. */
  bridge: boolean
  /** Seconds of a riding bar, 0 when not riding. */
  ridingBar: number
  /** A repeat of a concert piece, played with variations. */
  repeat: number
}

const PART_TUNE = 0
const PART_ANSWER = 1
const PART_DRONE = 2
const PART_THIRDS = 3
const PART_PAD = 4
const PART_ALTO = 9
const PART_TENOR = 10
const PART_BASS = 11
const PART_LOW = 12
const PART_STINGER = 13
const MELODY_SD = 0.011
const RHYTHM_SD = 0.005

const parsed = (list: readonly string[], meter = 3) => list.map((p) => parsePattern(p, meter))
const HARP: Record<'drops' | 'song' | 'rain' | 'arpeggio', PatternEvent[][]> = {
  drops: parsed(PATTERNS.drops),
  song: parsed(PATTERNS.song),
  rain: parsed(PATTERNS.rain),
  arpeggio: parsed(["0:B,, 1:5,, 2:R, 3:3, 4:5, 5:3,", "0:B,, 2:R, 3:5, 4:R", "0:B,, 1:R, 3:3, 5:5,"], 6),
}
const RIDE = {
  bass: parsePattern(PATTERNS.viafier.bass, 3),
  chords: parsePattern(PATTERNS.viafier.chords, 3),
  harp: parsePattern(PATTERNS.viafier.harp, 3),
}

const seat = (inst: number, mult: number, pan: number, part: number, level = 1, extra: Partial<Seat> = {}): Seat => ({
  inst,
  mult,
  tuning: 'equal',
  pan,
  part,
  level,
  flags: 0,
  cents: 0,
  shift: 0,
  tremolo: false,
  loose: false,
  ...extra,
})

function orchestra(piece: Piece, o: PieceOptions): Orchestra {
  const horn = seat(Inst.Horn, 4, -0.22, PART_TUNE, 1, { tuning: 'pure' })
  const clarinet = seat(Inst.Clarinet, 2, 0.28, PART_ANSWER, 0.95)
  const north = o.key === 'D'
  const base: Omit<Orchestra, 'theme' | 'voices'> = {
    merge: null,
    pad: { lo: 50, hi: 64, level: 0.85, bass: true, soft: false },
    style: 'drops',
    harpInst: o.snow ? Inst.Celesta : Inst.Harp,
    harpLevel: 0.75,
    tempo: 1,
    rain: false,
    bell: false,
    rideChords: north ? Inst.Guitar : Inst.Orgeli,
  }
  const t = (theme: Theme) => (theme.key === o.key ? theme : inKey(theme, o.key, theme.id, theme.name))
  switch (piece) {
    case 'chanzun':
      return { ...base, theme: t(CHANZUN), voices: [{ role: 'lead', seat: horn }, { role: 'answer', seat: clarinet }], pad: { ...base.pad!, level: 0.9 }, style: 'song', harpLevel: 0.8 }
    case 'lejs':
      return { ...base, theme: LEJS, voices: [{ role: 'lead', seat: horn }, { role: 'answer', seat: clarinet }] }
    case 'golden':
      return {
        ...base,
        theme: LEJS,
        voices: [
          { role: 'lead', seat: horn },
          { role: 'answer', seat: clarinet },
          { role: 'lead', seat: seat(Inst.Pad, 4, 0.22, PART_THIRDS, 0.75, { shift: -2, loose: true }) },
        ],
        pad: { ...base.pad!, level: 0.95 },
        harpLevel: 0.7,
        tempo: 0.95,
      }
    case 'plovgia':
      if (!north) return { ...base, theme: DISCESA, voices: [], merge: seat(Inst.Cello, 2, -0.12, PART_TUNE, 0.9), pad: { lo: 55, hi: 67, level: 0.8, bass: true, soft: false }, style: 'arpeggio', harpLevel: 0.45, tempo: 0.9, rain: true }
      return { ...base, theme: LEJS, voices: [], merge: seat(Inst.Cello, 2, -0.12, PART_TUNE, 0.9), pad: { lo: 55, hi: 67, level: 0.8, bass: true, soft: false }, style: 'rain', harpLevel: 0.6, tempo: 0.9, rain: true }
    case 'stailas':
      return {
        ...base,
        theme: t(STAILAS),
        voices: [
          { role: 'lead', seat: seat(Inst.Harp, 4, -0.2, PART_TUNE, 1.9) },
          { role: 'answer', seat: seat(Inst.Celesta, 8, 0.3, PART_ANSWER, 1.5) },
          { role: 'drone', seat: seat(Inst.Cello, 2, -0.05, PART_DRONE, 0.85, { flags: F_SOFT }) },
        ],
        pad: { lo: 50, hi: 62, level: 1, bass: false, soft: false },
        style: 'none',
        harpInst: Inst.Harp,
      }
    case 'vadret':
      return {
        ...base,
        theme: VADRET,
        voices: [
          { role: 'lead', seat: seat(Inst.Alphorn, 4, -0.15, PART_TUNE, 1, { tuning: 'pure' }) },
          { role: 'answer', seat: seat(Inst.Glass, 16, 0.3, -1, 1.3) },
          { role: 'drone', seat: seat(Inst.Cello, 1, 0, PART_DRONE, 0.7, { flags: F_SOFT }) },
        ],
        pad: { lo: 38, hi: 57, level: 0.8, bass: true, soft: true },
        style: 'none',
      }
    case 'discesa': {
      const warm = o.warmth
      const lead = warm >= 0.4 ? seat(Inst.Clarinet, 4, 0.2, PART_TUNE, 0.95) : horn
      const voices: Orchestra['voices'] = [{ role: 'lead', seat: lead }]
      if (warm >= 0.8) voices.push({ role: 'answer', seat: seat(Inst.Cello, 2, -0.25, PART_ANSWER, 0.8) })
      return {
        ...base,
        theme: DISCESA,
        voices,
        pad: { lo: 50, hi: 64, level: warm >= 0.4 ? 0.8 : 0.55, bass: true, soft: false },
        style: 'arpeggio',
        harpLevel: warm >= 0.4 ? 0.6 : 0.4,
        tempo: 1 + 0.13 * warm,
      }
    }
    case 'landler':
      return {
        ...base,
        theme: LANDLER,
        voices: [
          { role: 'lead', seat: seat(Inst.Clarinet, 4, 0.25, PART_TUNE, 1) },
          { role: 'lead', seat: seat(Inst.Clarinet, 4, -0.2, PART_ANSWER, 0.85, { shift: -2, loose: true }) },
        ],
        pad: null,
        style: 'landler',
      }
    case 'girotondo':
      return {
        ...base,
        theme: GIROTONDO,
        voices: [
          { role: 'lead', seat: seat(Inst.Clarinet, 4, 0.25, PART_TUNE, 1) },
          { role: 'answer', seat: seat(Inst.Clarinet, 2, -0.25, PART_ANSWER, 0.9) },
        ],
        pad: null,
        style: 'landler',
      }
    case 'valzer':
      return {
        ...base,
        theme: VALZER,
        voices: [
          { role: 'lead', seat: seat(Inst.Fisarmonica, 4, 0.15, PART_TUNE, 1) },
          { role: 'answer', seat: seat(Inst.Cello, 2, -0.25, PART_ANSWER, 0.75) },
          { role: 'lead', seat: seat(Inst.Mandolin, 4, 0.4, -1, 0.5, { shift: -2, tremolo: true, loose: true }) },
        ],
        pad: null,
        style: 'waltz',
        bell: true,
        tempo: 1,
      }
    case 'temporale':
      return { ...base, theme: t(TEMPORALE), voices: [], pad: { lo: 38, hi: 55, level: 1.3, bass: true, soft: true, swells: true }, style: 'none' }
    case 'porta':
      return {
        ...base,
        theme: PORTA,
        voices: [
          { role: 'lead', seat: seat(Inst.Alphorn, 4, -0.15, PART_TUNE, 1.05, { tuning: 'pure' }) },
          { role: 'answer', seat: seat(Inst.Cello, 2, -0.3, PART_ANSWER, 0.85) },
          { role: 'drone', seat: seat(Inst.Glass, 16, 0.3, -1, 1.2) },
        ],
        pad: { lo: 50, hi: 66, level: 1.05, bass: true, soft: false },
        style: 'song',
        harpLevel: 0.8,
        bell: true,
      }
    case 'god':
      // A repeat drops the tune an octave, the way a salon trio varies a return.
      return { ...base, theme: GOD, voices: [{ role: 'lead', seat: seat(Inst.Violin, o.repeat % 2 === 1 ? 4 : 8, 0.1, PART_TUNE, 0.9) }], pad: null, style: 'salon' }
    case 'corale':
      return {
        ...base,
        theme: CORALE,
        voices: [
          { role: 'lead', seat: seat(Inst.Cornet, 4, 0.3, PART_TUNE, 0.9, { loose: true }) },
          { role: 'alto', seat: seat(Inst.Flugelhorn, 4, 0.1, PART_ALTO, 0.85, { loose: true }) },
          { role: 'tenor', seat: seat(Inst.Horn, 2, -0.1, PART_TENOR, 0.85, { loose: true }) },
          { role: 'bass', seat: seat(Inst.Tuba, 1, -0.3, PART_BASS, 0.8, { loose: true }) },
          { role: 'bass', seat: seat(Inst.Tuba, 0.5, 0, PART_LOW, 0.8, { loose: true, cents: -8 }) },
        ],
        pad: null,
        style: 'none',
      }
  }
}

const MAJOR = [0, 2, 4, 5, 7, 9, 11]
const hzOf = (midi: number) => 440 * 2 ** ((midi - 69) / 12)

/** The rain's reharmonisation: I to vi and IV to ii, keeping any bass that is not the root, such as a tonic pedal. */
export function rainChord(c: Chord): Chord {
  if (c.minor || (c.root !== 0 && c.root !== 5) || c.tones.length < 3) return c
  const root = c.root === 0 ? 9 : 2
  const pedal = c.bass !== c.root
  const symbol = (c.root === 0 ? 'vi' : 'ii') + (pedal ? `/${MAJOR.indexOf(c.bass) + 1}` : '')
  return { ...c, symbol, root, tones: [0, 3, 7], bass: pedal ? c.bass : root, minor: true }
}

export interface ConductorState {
  now: number
  /** Seconds a bar is placed before it starts. */
  lead: number
  /** Seconds of a riding bar, 0 when not riding. */
  ridingBar: number
  /** The next rail-click downbeat at or after a time, for a bar of `bar` seconds. */
  downbeat(at: number, bar: number): number
  /** The riding rhythm's level, 0 to 1: softer at night and in rain. */
  rhythm: number
  /** Inside a tunnel or under water: only the pad plays, and melodies wait. */
  quiet: boolean
}

export class Conductor {
  playing = false
  piece: Piece = 'lejs'
  cellName = ''
  /** Estimated end of the planned music, seconds. */
  plannedEnd = 0
  /** Degree of the tune's last note and the chord under it, per finished episode: `1/I`. */
  readonly cadences: string[] = []
  cells = 0
  chords = 0
  bars = 0
  key: Key = 'D'
  private orch: Orchestra = orchestra('lejs', { key: 'D', snow: false, warmth: 0, bridge: false, ridingBar: 0, repeat: 0 })
  private root = KEY_ROOT.D
  private tonicPc = 2
  private steps: Step[] = []
  private stepIndex = 0
  private barInStep = 0
  private nextBar = 0
  private beat = 1
  private lastChord: Chord | null = null
  private padVoicing: number[] = []
  private changedAtBar = false
  private harpTurn = 0
  private rhythmBar = 0
  private finishing = false
  private readonly random: SeededRandom
  private readonly players: Record<'tune' | 'answer' | 'drone' | 'thirds' | 'pad' | 'harp' | 'band', Player>
  private readonly play = played()
  private readonly times = new Float64Array(9)
  private lastTune = { degree: 0, symbol: '' }

  constructor(
    private readonly sink: Sink,
    seed: number,
  ) {
    this.random = new SeededRandom(seed)
    this.players = {
      tune: new Player(seed + 1, MELODY_SD),
      answer: new Player(seed + 2, MELODY_SD * 1.1),
      drone: new Player(seed + 3, RHYTHM_SD),
      thirds: new Player(seed + 4, MELODY_SD),
      pad: new Player(seed + 5, RHYTHM_SD),
      harp: new Player(seed + 6, RHYTHM_SD),
      band: new Player(seed + 8, 0.009),
    }
  }

  /** The name the player would read for the piece now playing. */
  get name(): string {
    return (this.key === 'G' ? SOUTH_NAMES[this.piece] : undefined) ?? PIECE_NAMES[this.piece]
  }

  /** Plans an episode of `piece` from `at`, to last about `seconds`. Returns the planned end. */
  begin(at: number, piece: Piece, seconds: number, options: Partial<PieceOptions> = {}): number {
    const o: PieceOptions = { key: 'D', snow: false, warmth: 0, bridge: false, ridingBar: 0, repeat: 0, ...options }
    this.piece = piece
    this.orch = orchestra(piece, o)
    const theme = this.orch.theme
    this.key = piece === 'porta' ? 'G' : theme.key
    this.root = KEY_ROOT[theme.key]
    this.tonicPc = theme.key === 'D' ? 2 : 7
    this.beat = this.beatFor(o.ridingBar, theme.tempo)
    this.steps = this.plan(piece, seconds / (this.beat * theme.meter))
    if (o.bridge && theme.cells.bridge) this.steps.unshift({ cell: theme.cells.bridge, bars: theme.cells.bridge.bars })
    this.stepIndex = 0
    this.barInStep = 0
    this.nextBar = at
    this.playing = true
    this.finishing = false
    this.lastChord = null
    this.padVoicing = []
    this.lastTune = { degree: 0, symbol: '' }
    this.plannedEnd = at + this.remainingSeconds() + 2
    return this.plannedEnd
  }

  /** Seconds a beat lasts: the written tempo, or locked to the rail clicks with as many riding bars to the bar as keep it nearest. */
  private beatFor(ridingBar: number, tempo: number): number {
    const written = 60 / (tempo * this.orch.tempo)
    if (ridingBar <= 0) return written
    const meter = this.orch.theme.meter
    let best = written
    let miss = Infinity
    for (let ratio = 1; ratio <= 4; ratio++) {
      const beat = (ratio * ridingBar) / meter
      const d = Math.abs(Math.log(beat / written))
      if (d < miss) {
        miss = d
        best = beat
      }
    }
    return best
  }

  private remainingSeconds(): number {
    let bars = -this.barInStep
    for (let s = this.stepIndex; s < this.steps.length; s++) bars += this.steps[s]!.bars
    return bars * this.beat * this.orch.theme.meter
  }

  /** The row of cells and rests for an episode of about `bars` bars. */
  private plan(piece: Piece, bars: number): Step[] {
    const c = this.orch.theme.cells
    const r = this.random
    const cell = (name: string): Step => ({ cell: c[name]!, bars: c[name]!.bars })
    const rest = (n: number): Step[] => (n > 0 ? [{ cell: null, bars: n }] : [])
    switch (piece) {
      case 'chanzun':
        return [cell('intro'), cell('song')]
      case 'golden':
        return [cell('intro'), cell('a'), cell('a2'), cell('b'), ...(r.next() < 0.5 ? [cell('fa')] : []), cell('coda')]
      case 'porta':
        return [cell('door')]
      case 'girotondo':
        return [cell('one'), cell('one'), cell('two'), cell('two'), cell('three'), cell('three'), cell('coda')]
      case 'god':
        return [cell('a'), cell('b'), cell('a')]
      case 'corale':
        return [cell('verse'), ...rest(1), cell('verse')]
      case 'temporale': {
        const steps: Step[] = []
        for (let k = 0; k < Math.max(1, Math.floor(bars / 2) - 1); k++) steps.push(cell('swell'))
        return [...steps, cell('home')]
      }
      case 'stailas': {
        const steps = [cell('intro'), cell(r.next() < 0.5 ? 'rise' : 'fall')]
        if (bars > 14) steps.push(...rest(1), cell(steps[1]!.cell!.name === 'rise' ? 'fall' : 'rise'))
        if (r.next() < 0.6) steps.push(cell('star'))
        steps.push(cell('coda'))
        return steps
      }
      case 'vadret': {
        // Cells four to ten seconds apart; the fa at most once.
        const steps = [cell('intro')]
        const order = r.next() < 0.5 ? ['rise', 'fa'] : ['top', 'fa']
        let left = bars - 1 - c.coda!.bars
        for (const name of order) {
          if (left < c[name]!.bars + 1 && steps.length > 1) break
          steps.push(cell(name), ...rest(1))
          left -= c[name]!.bars + 1
        }
        steps.push(cell('coda'))
        return steps
      }
      case 'discesa':
      case 'plovgia':
        if (this.orch.theme === DISCESA) {
          const steps = [cell('intro'), cell('a'), cell('b')]
          if (piece === 'discesa' && bars > 38) steps.push(...rest(1), cell('a'), cell('b'))
          return steps
        }
        break
      case 'landler': {
        const steps = [cell('intro'), cell('a'), cell('a'), cell('b'), cell('a')]
        if (bars > 52) steps.splice(4, 0, cell('trio'), cell('trio'))
        return steps
      }
      case 'valzer':
        return bars > 40 ? [cell('intro'), cell('a'), cell('b'), cell('a')] : [cell('intro'), cell('a'), cell('b'), cell('a')].slice(0, 2)
    }
    // The Lejs and its rain form: an intro, fragments with space between them, a coda.
    const steps: Step[] = [cell('intro')]
    const coda = cell(piece === 'plovgia' || r.next() < 0.4 ? 'coda2' : 'coda')
    let left = bars - steps[0]!.bars - coda.bars
    const firsts = piece === 'plovgia' ? ['a', 'a2'] : ['a', 'a2', 'a', 'fa']
    const laters = piece === 'plovgia' ? ['a2', 'b', 'b2'] : ['a2', 'b', 'b2', 'b', 'a']
    const most = piece === 'plovgia' ? 3 : 5
    const used = new Set<string>()
    for (let count = 0; count < most; count++) {
      const gap = count === 0 ? 0 : piece === 'plovgia' ? 1 + r.int(2) : r.int(3)
      // Always one fragment; more only while they fit.
      if (count > 0 && left < 4 + gap) break
      const pool = (count === 0 ? firsts : laters).filter((n) => !used.has(n))
      let name = pool.length ? pool[r.int(pool.length)]! : 'a2'
      // The fa is rare: at most once an episode, and only a quarter of the times it is drawn.
      if (name === 'fa' && r.next() > 0.25) name = 'a'
      used.add(name)
      steps.push(...rest(gap), cell(name))
      left -= gap + c[name]!.bars
    }
    steps.push(...rest(left >= 1 ? 1 : 0), coda)
    return steps
  }

  /** Places every bar that starts within the lead time. */
  update(s: ConductorState): void {
    // After the music was switched off, or the page slept, the episode is over rather than played in a rush.
    if (this.playing && this.nextBar < s.now - 1) {
      this.playing = false
      return
    }
    while (this.playing && this.nextBar < s.now + s.lead) this.bar(s)
  }

  /**
   * Makes the episode end by `deadline`, as a train reaches a platform: from the
   * next bar the coda plays at once if it fits, or else a two-beat close.
   */
  finishBy(deadline: number): void {
    if (!this.playing || this.finishing || this.plannedEnd - 2 <= deadline) return
    this.finishing = true
    const last = this.steps[this.steps.length - 1]!
    const codaSeconds = last.bars * this.beat * this.orch.theme.meter
    if (last.cell?.cadence && this.nextBar + codaSeconds <= deadline && this.stepIndex < this.steps.length - 1) {
      this.steps = [...this.steps.slice(0, this.stepIndex), last]
      this.barInStep = 0
      this.plannedEnd = this.nextBar + codaSeconds + 2
      return
    }
    this.cut(Math.max(this.nextBar, deadline - 3 * this.beat), true)
  }

  /** The time of the next beat of the music now playing, for a stinger to land on. */
  nextBeat(after: number): number {
    if (!this.playing) return after
    const beats = Math.ceil((after - this.nextBar) / this.beat)
    return this.nextBar + beats * this.beat
  }

  /**
   * Stops the episode at `at`. With `cadence`, a two-beat close on V and I
   * follows on the pad and harp; otherwise everything fades.
   */
  cut(at: number, cadence: boolean): void {
    if (!this.playing) return
    this.playing = false
    const mask = (1 << Bus.Soloists) | (1 << Bus.Accompaniment) | (1 << Bus.Percussion) | (cadence ? 0 : 1 << Bus.Pads)
    this.sink.hush(at, mask, cadence ? 0.25 : 1.2)
    if (!cadence) return
    const beat = Math.min(this.beat, 1)
    const pad = this.orch.pad ?? { lo: 50, hi: 64, level: 0.8, bass: true, soft: false }
    this.padChord(triad('V', 7), at, beat * 1.05, 0.9, null, 0, 3, pad)
    this.padChord(triad('I', 0), at + beat, beat * 2.5, 0.8, null, 0, 3, pad)
    this.harpNote(at + beat, this.root, 0.5, 3)
    this.plannedEnd = at + beat * 3 + 2
  }

  /**
   * A tiny reward: `cartolina` a harp arpeggio and the motif's head on the
   * celesta, `allegra` a clarinet grace figure and one pluck. `soft` during an
   * episode, where it lands on the next beat.
   */
  stinger(kind: 'cartolina' | 'allegra', at: number, soft: boolean): void {
    const v = soft ? 0.6 : 1
    const root = this.root
    if (kind === 'cartolina') {
      ;[0, 4, 7, 12, 16].forEach((s, k) => this.harpNote(at + k * 0.07, root * 2 * 2 ** (s / 12), 0.5 * v, 2.5))
      ;[0, 2, 4, 7].forEach((s, k) => this.sink.note(at + 0.45 + k * 0.2, Inst.Celesta, root * 8 * 2 ** (s / 12), 0.45 * v, 0.3, 0, 0.35, -1, 0, 0, 5, 0.3, 0))
      return
    }
    ;[[9, 0.07], [7, 0.07], [9, 0.07], [12, 0.5]].reduce((t, [s, len], k) => {
      this.sink.note(t, Inst.Clarinet, root * 4 * 2 ** (s! / 12), 0.5 * v, len! * 1.1, k > 0 ? F_SLUR : 0, 0.25, PART_STINGER, 0, 0, 5, 0.3, 0)
      return t + len!
    }, at)
    this.harpNote(at + 0.21, root * 4, 0.55 * v, 2)
  }

  /** Plays the next bar of the plan, or ends the episode after its last. */
  private bar(s: ConductorState): void {
    const step = this.steps[this.stepIndex]
    if (!step) {
      this.playing = false
      if (this.lastTune.symbol) this.cadences.push(`${this.lastTune.degree}/${this.lastTune.symbol}`)
      if (this.cadences.length > 32) this.cadences.shift()
      return
    }
    const orch = this.orch
    const theme = orch.theme
    const meter = theme.meter
    const riding = s.ridingBar > 0
    const cell = step.cell
    this.beat = this.beatFor(s.ridingBar, cell?.tempo ?? theme.tempo)
    let start = this.nextBar
    if (riding) start = s.downbeat(start, s.ridingBar)
    const b = this.barInStep
    const times = this.times
    times[0] = start
    const lastStep = this.stepIndex === this.steps.length - 1
    const ritard = cell && cell.cadence && lastStep ? 0.1 : cell ? 0.04 : 0
    for (let k = 0; k < meter; k++) {
      const x = (b + (k + 0.5) / meter) / step.bars
      const stretch = riding || !cell ? 1 : beatStretch(x, cell.peak, 1 / step.bars, ritard)
      times[k + 1] = times[k]! + this.beat * stretch
    }
    const from = b * meter
    this.bars++
    if (cell) {
      if (b === 0) {
        this.cells++
        this.cellName = cell.name
      }
      if (!s.quiet) this.melody(cell, from, meter, step.bars, lastStep)
    }
    // The pad takes each chord that starts in the bar, and renews the one it holds at the barline.
    this.changedAtBar = false
    for (let k = 0; k < meter; k++) {
      const written = cell ? chordAt(cell.chords, from + k) : null
      const starts = written !== null && Math.abs(written.beat - (from + k)) < 1e-6
      if (k > 0 && !starts) continue
      const chord = written ? this.heard(cell!, written) : this.lastChord
      if (!chord) continue
      const changed = !this.lastChord || chord.symbol !== this.lastChord.symbol
      const beats = written ? written.beat + written.len - (from + k) : meter
      const hold = orch.pad?.swells ? beats * this.beat * 0.55 : beats * this.beat + 0.4
      if (orch.pad && (k === 0 || !orch.pad.swells || starts)) this.padChord(chord, this.timeAt(k), hold, 1, cell, from + k, written?.len ?? meter, orch.pad)
      if (changed) {
        this.chords++
        if (k === 0) this.changedAtBar = true
      }
      this.lastChord = chord
    }
    const chord = this.lastChord
    if (chord && !s.quiet) {
      const barSeconds = times[meter]! - start
      const dance = orch.style === 'landler' || orch.style === 'waltz' || orch.style === 'salon'
      if (riding && s.rhythm > 0) {
        const count = Math.max(1, Math.round(barSeconds / s.ridingBar))
        this.rhythm(dance ? orch.style : 'ride', chord, cell, from, start, barSeconds / count, count, s.rhythm)
      } else if (dance) this.rhythm(orch.style, chord, cell, from, start, barSeconds / (meter / 3), meter / 3, 1)
      else if (orch.style !== 'none') this.harp(chord, b, cell !== null)
    }
    this.nextBar = times[meter]!
    this.barInStep++
    if (this.barInStep >= step.bars) {
      this.barInStep = 0
      this.stepIndex++
    }
    this.plannedEnd = this.nextBar + this.remainingSeconds() + 2
  }

  /** The chord as played: in the rain reharmonised, except the last chord of a cadence, which comes home to major. */
  private heard(cell: Cell, chord: Chord): Chord {
    if (!this.orch.rain) return chord
    const chords = cell.chords.chords
    return cell.cadence && chord === chords[chords.length - 1] ? chord : rainChord(chord)
  }

  /** Seconds of beat `x` (0 to meter) of the bar being placed; past its end at the written pace. */
  private timeAt(x: number): number {
    const meter = this.orch.theme.meter
    const t = this.times
    if (x >= meter) return t[meter]! + (x - meter) * this.beat
    const k = Math.floor(x)
    return t[k]! + (x - k) * (t[k + 1]! - t[k]!)
  }

  private melody(cell: Cell, from: number, meter: number, bars: number, lastStep: boolean): void {
    const orch = this.orch
    if (orch.merge) {
      const tune = cell.parts[cell.tune]
      const other = cell.parts[cell.tune === 'lead' ? 'answer' : 'lead']
      if (tune) this.part(tune, orch.merge, this.players.tune, cell, from, meter, bars, null, lastStep)
      if (other) this.part(other, orch.merge, this.players.tune, cell, from, meter, bars, tune ?? null, lastStep)
      return
    }
    for (const { role, seat } of orch.voices) {
      const part = cell.parts[role === 'lead' && seat.shift !== 0 ? cell.tune : role]
      if (!part) continue
      const player = seat.loose ? this.players.band : role === 'lead' ? (seat.shift !== 0 ? this.players.thirds : this.players.tune) : role === 'answer' ? this.players.answer : this.players.drone
      this.part(part, seat, player, cell, from, meter, bars, null, lastStep)
    }
  }

  /**
   * Plays the notes of `part` that start in this bar on `seat`. With `yieldTo`,
   * notes that would sound over a note of that part are left out.
   */
  private part(part: Part, seat: Seat, player: Player, cell: Cell, from: number, meter: number, bars: number, yieldTo: Part | null, lastStep: boolean): void {
    const orch = this.orch
    const tonic = this.root * seat.mult
    const c: NoteContext = {
      inst: seat.inst,
      flags: 0,
      beats: 1,
      seconds: 1,
      toNext: -1,
      nextSlurred: false,
      velocity: 0.5,
      archGain: 1,
      highest: false,
      interval: NaN,
      degree: 1,
      strict: false,
      second: seat.shift !== 0 || seat.loose,
    }
    for (let k = 0; k < part.count; k++) {
      const beat = part.beat[k]!
      if (beat < from - 1e-6 || beat >= from + meter - 1e-6) continue
      const degree = part.degree[k]!
      if (degree === 0) continue
      if (yieldTo && sounding(yieldTo, beat, part.len[k]!)) continue
      const x = beat - from
      const onset = this.timeAt(x)
      const end = this.timeAt(x + part.len[k]!)
      let next = k + 1
      while (next < part.count && part.degree[next] === 0) next++
      const hasNext = next < part.count && part.beat[next]! === beat + part.len[k]!
      let flags = part.flags[k]!
      if (orch.rain) flags &= ~N_FA
      c.flags = flags
      c.beats = part.len[k]!
      c.seconds = end - onset
      c.toNext = hasNext ? end - onset : -1
      c.nextSlurred = hasNext && (part.flags[next]! & N_SLUR) !== 0
      c.velocity = part.velocity[k]! * seat.level
      const phrase = (beat + part.len[k]! / 2) / (bars * meter)
      c.archGain = archGain(phrase, cell.peak)
      c.highest = part.octave[k]! * 7 + degree === cell.high
      c.degree = degree > 0 ? degree : 1
      const prev = k > 0 && part.degree[k - 1]! > 0 ? degreeSemis(part, k - 1) : NaN
      c.interval = degree > 0 ? degreeSemis(part, k) - prev : NaN
      const p = perform(player, c, this.play)
      let hz = noteHz(part, k, tonic, this.root, seat.tuning)
      if (orch.rain && part.flags[k]! & N_FA) hz = tonic * 2 ** ((5 + 12 * part.octave[k]!) / 12)
      if (seat.shift !== 0) hz = tonic * 2 ** (stepSemis(degreeSemis(part, k), seat.shift) / 12)
      hz *= 2 ** ((p.cents + seat.cents) / 1200)
      let out = seat.flags
      // A repeated note under a slur is re-articulated, as a player tongues or changes bow.
      if (flags & N_SLUR && c.interval !== 0) out |= F_SLUR
      if (flags & N_ACCENT || flags & N_LEAN) out |= F_ACCENT
      if (flags & N_STACCATO) out |= F_STACCATO
      const at = onset + p.shift
      if (seat.tremolo && c.seconds >= 0.9) this.tremolo(at, p.dur, seat, hz, p.velocity)
      else if (!seat.tremolo || c.seconds >= 0.4) this.sink.note(at, seat.inst, hz, p.velocity, p.dur, out, seat.pan, seat.part, arch(phrase, cell.peak), p.vibDepth, p.vibRate, p.vibOnset, p.glide)
      // The note that closes a cadence cell, for the check that episodes end on 1, 3 or 5 over I.
      if (cell.cadence && seat.shift === 0 && part === cell.parts[cell.tune] && beat + part.len[k]! >= cell.chords.beats - 1e-6) {
        const chord = chordAt(cell.chords, beat)
        this.lastTune = { degree, symbol: this.heard(cell, chord).symbol }
        if (orch.bell && lastStep && seat.part === PART_TUNE) this.sink.note(onset, Inst.Bell, this.root * 4, 0.6, 0.3, 0, 0.35, -1, 0, 0, 5, 0.3, 0)
      }
    }
  }

  /** A mandolin's tremolo: plucks about twelve a second, a little uneven, through the note. */
  private tremolo(at: number, dur: number, seat: Seat, hz: number, velocity: number): void {
    const r = this.players.band.random
    let t = at
    let k = 0
    while (t < at + dur) {
      this.sink.note(t, seat.inst, hz, velocity * (k % 2 === 0 ? 1 : 0.8), 0.12, 0, seat.pan, -1, 0, 0, 5, 0.3, 0)
      t += 0.083 * (0.85 + 0.3 * r.next())
      k++
    }
  }

  /** Voices a chord on the pad by common tones and small steps, clear of the tune, and holds it for `dur` seconds. */
  private padChord(chord: Chord, at: number, dur: number, swell: number, cell: Cell | null, beat: number, span: number, pad: NonNullable<Orchestra['pad']>): void {
    const pc = this.tonicPc
    const pcs = chord.tones.map((t) => (pc + chord.root + t) % 12)
    const avoid = cell ? this.melodyPcs(cell, beat, span) : []
    const third = chord.tones.length > 2 && (chord.tones[1] === 3 || chord.tones[1] === 4) ? pcs[1]! : -1
    const voicing = voiceChord(pcs, third, pcs[0]!, this.padVoicing, pad.lo, pad.hi, avoid)
    const level = 0.24 * pad.level * swell
    const flags = F_SLUR | (pad.soft ? F_SOFT : 0)
    const player = this.players.pad
    for (let v = 0; v < voicing.length; v++) {
      const midi = voicing[v]!
      this.sink.note(at + player.nextTiming(), Inst.Pad, hzOf(midi), level * (v === voicing.length - 1 ? 1 : 0.85), dur, flags, -0.35 + 0.35 * v, PART_PAD + 1 + v, 0, 0, 5, 0.3, 0)
    }
    this.padVoicing = voicing
    if (pad.bass) {
      // The bass sits between D2 and C#3.
      const bass = 38 + ((((pc + chord.bass) % 12) - 2 + 12) % 12)
      this.sink.note(at, Inst.Pad, hzOf(bass), level * 0.9, dur, flags, 0, PART_PAD, 0, 0, 5, 0.3, 0)
    }
  }

  /** Pitch classes the tune and answer sound during `span` beats from `beat`, so the pad leaves them alone. */
  private melodyPcs(cell: Cell, beat: number, span: number): number[] {
    const out: number[] = []
    for (const role of ['lead', 'answer'] as const) {
      const part = cell.parts[role]
      if (!part) continue
      for (let k = 0; k < part.count; k++) {
        if (part.degree[k]! <= 0) continue
        const b0 = part.beat[k]!
        if (b0 + part.len[k]! <= beat || b0 >= beat + span) continue
        const semis = this.orch.rain && part.flags[k]! & N_FA ? 5 : degreeSemis(part, k)
        out.push((((this.tonicPc + semis) % 12) + 12) % 12)
      }
    }
    return out
  }

  private harp(chord: Chord, barInStep: number, inCell: boolean): void {
    const orch = this.orch
    const patterns = HARP[orch.style as keyof typeof HARP]
    // Between cells the harp plays every other bar, so the rests stay open.
    if (!inCell && barInStep % 2 === 1) return
    const pattern = patterns[(this.harpTurn++ + (this.random.next() < 0.3 ? 1 : 0)) % patterns.length]!
    const player = this.players.harp
    for (const e of pattern) {
      if (e.tone === 'C') continue
      if (e.tone === 'B' && !this.changedAtBar) continue
      const semis = toneSemis(e.tone, chord.root, chord.tones, chord.bass) + 12 * e.octave
      const hz = this.root * 4 * 2 ** (semis / 12)
      const inst = e.tone === 'B' ? Inst.Harp : orch.harpInst
      const v = 0.85 * orch.harpLevel * (e.tone === 'B' ? 1.1 : 0.8 + 0.3 * player.random.next())
      this.harpNote(this.timeAt(e.beat) + player.nextTiming(), hz, v, Math.max(1.6, e.len * this.beat * 1.5), inst)
    }
  }

  private harpNote(at: number, hz: number, velocity: number, dur: number, inst: number = Inst.Harp): void {
    this.sink.note(at, inst, hz, velocity, dur, 0, 0.35 + 0.1 * (this.random.next() - 0.5), -1, 0, 0, 5, 0.3, 0)
  }

  /**
   * The rhythm section, `count` bars of three beats in the melody bar: bass on
   * one exactly on its beat, alternating with the fifth below, and chords on
   * two and three. Riding it is Viafier; in the dances the örgeli, the
   * guitar under the waltz, or the felt piano in the salon.
   */
  private rhythm(style: Style | 'ride', chord: Chord, cell: Cell | null, from: number, start: number, bar: number, count: number, level: number): void {
    const meter = this.orch.theme.meter
    const chords = style === 'ride' ? this.orch.rideChords : style === 'landler' ? Inst.Orgeli : style === 'salon' ? Inst.Piano : Inst.Guitar
    const r = this.players.harp
    for (let n = 0; n < count; n++) {
      const t0 = start + n * bar
      const heard = cell ? this.heard(cell, chordAt(cell.chords, from + (n * meter) / count)) : chord
      let semis = toneSemis('B', heard.root, heard.tones, heard.bass) - 24
      // The Ländler's alternating bass: the chord's bass, then the fifth below it.
      if (this.rhythmBar++ % 2 === 1) semis -= 5
      const bassLevel = style === 'salon' ? 0.7 : 0.9
      this.sink.note(t0, Inst.Bass, this.root * 4 * 2 ** (semis / 12), bassLevel * level, 0.8 * (bar / 3), F_ACCENT, 0, -1, 0, 0, 5, 0.3, 0)
      const tones = [heard.root, heard.root + heard.tones[1]!, heard.root + (heard.tones[2] ?? 12)]
      for (let beat = 1; beat < 3; beat++) {
        const t = t0 + (beat * bar) / 3 + r.nextTiming()
        // The Ländler's weight: the second and third beats light and short.
        const light = style === 'landler' ? 0.8 : 1
        tones.forEach((s, v) => {
          const hz = this.root * 2 * 2 ** (s / 12) * (chords === Inst.Orgeli || chords === Inst.Piano ? 2 : 1)
          if (chords === Inst.Piano) {
            // Two strings of a unison, tuned a hair apart, so the note beats as a piano's does.
            for (const cents of [-1.2, 1.2]) this.sink.note(t + v * 0.006, Inst.Piano, hz * 2 ** (cents / 1200), 0.3 * level, bar / 3, 0, -0.2, -1, 0, 0, 5, 0.3, 0)
          } else this.sink.note(t + v * 0.012, chords, hz, (chords === Inst.Orgeli ? 0.42 : 0.6) * light * level, (0.4 * bar) / 3, chords === Inst.Orgeli ? F_STACCATO : 0, chords === Inst.Orgeli ? 0.3 : -0.38, -1, 0, 0, 5, 0.3, 0)
        })
        if (style === 'ride' && chords === Inst.Guitar) {
          const e = RIDE.harp[beat - 1]!
          if (e.tone !== 'C') this.sink.note(t, Inst.Harp, this.root * 4 * 2 ** ((toneSemis(e.tone, heard.root, heard.tones, heard.bass) + 12 * e.octave) / 12), 0.4 * level, Math.max(0.3, bar / 6), 0, 0.4, -1, 0, 0, 5, 0.3, 0)
        }
      }
    }
  }
}

const triad = (symbol: string, root: number): Chord => ({ beat: 0, len: 3, symbol, root, tones: [0, 4, 7], bass: root, minor: false })

/** Whether `part` has a note sounding anywhere in `beat` to `beat + len`. */
function sounding(part: Part, beat: number, len: number): boolean {
  for (let k = 0; k < part.count; k++) {
    if (part.degree[k] === 0) continue
    const b = part.beat[k]!
    if (b < beat + len - 1e-6 && b + part.len[k]! > beat + 1e-6) return true
  }
  return false
}

/** Moves a pitch in semitones above the tonic by `steps` scale steps. */
function stepSemis(semis: number, steps: number): number {
  const s = Math.round(semis)
  const octave = Math.floor(s / 12)
  let index = MAJOR.indexOf(s - octave * 12)
  if (index < 0) index = MAJOR.indexOf(s - octave * 12 - 1)
  const k = index + steps
  const o = Math.floor(k / 7)
  return MAJOR[k - o * 7]! + 12 * (octave + o)
}

/**
 * Three upper voices for a chord of pitch classes `pcs`, as MIDI notes between
 * `lo` and `hi`: the root and the third (when there is one) always sound,
 * nothing a semitone or less from a melody pitch class in `avoid`, and the
 * least total movement from `previous`. A bare fifth doubles its tones.
 */
export function voiceChord(pcs: number[], third: number, root: number, previous: number[], lo: number, hi: number, avoid: number[]): number[] {
  const clash = (pc: number) =>
    avoid.some((a) => {
      const d = Math.abs(pc - a) % 12
      return d === 1 || d === 11
    })
  const usable = pcs.filter((pc) => !clash(pc))
  if (!usable.includes(root)) usable.push(root)
  if (third >= 0 && !usable.includes(third)) usable.push(third)
  const candidates: number[] = []
  for (let m = lo; m <= hi; m++) if (usable.includes(((m % 12) + 12) % 12)) candidates.push(m)
  let best: number[] = []
  let bestScore = Infinity
  const centre = (lo + hi) / 2
  for (let a = 0; a < candidates.length; a++) {
    for (let b = a + 1; b < candidates.length; b++) {
      for (let c = b + 1; c < candidates.length; c++) {
        const v = [candidates[a]!, candidates[b]!, candidates[c]!]
        if (v[1]! - v[0]! < 3 || v[2]! - v[1]! < 3 || v[2]! - v[0]! > 19) continue
        const set = v.map((m) => m % 12)
        if (!set.includes(root % 12)) continue
        if (third >= 0 && !set.includes(third % 12)) continue
        let score = 0
        if (previous.length === 3) for (let i = 0; i < 3; i++) score += Math.abs(v[i]! - previous[i]!)
        else score = Math.abs((v[0]! + v[1]! + v[2]!) / 3 - centre) * 2
        // A doubled third thickens the chord; a fifth is welcome.
        if (third >= 0 && set.filter((p) => p === third % 12).length > 1) score += 3
        if (score < bestScore) {
          bestScore = score
          best = v
        }
      }
    }
  }
  return best.length ? best : previous.length === 3 ? previous : [lo + 2, lo + 6, lo + 9]
}
