// One five-note motif on the natural horn harmonics, re-voiced by region, played in
// short episodes between long silences. Every voice is one oscillator made once, 14 in
// all with the vibrato, so a phone never runs more; a layer with nothing to play is cut
// off by its gate. A voice's waveform is only swapped while it is silent, because
// `setPeriodicWave` acts at once rather than at a scheduled time.
import { Gate } from './gate'
import { clamp01, daylight, SeededRandom, smooth } from './random'
import {
  descentWarmth,
  Episodes,
  FADE_OUT,
  hz,
  JOINT_SPACING,
  PALU_VIEW,
  REGION_KEY,
  REGIONS,
  regionWeights,
  RHYTHM_SPEED,
  ridingBar,
  semisOfHarmonic,
  SPIRAL_VIEW,
  stationFade,
  sundayChorale,
  taiswaldConcert,
  type Key,
  type MusicInputs,
  type Region,
} from './score'

export type { MusicInputs } from './score'

const H = semisOfHarmonic
type Timbre = 'horn' | 'alphorn' | 'clarinet' | 'reed' | 'violin' | 'soft' | 'brass' | 'bass' | 'sine'
/** Harmonic amplitudes of each waveform. The clarinet's are mostly odd, as a closed pipe's. */
const TIMBRES: Record<Exclude<Timbre, 'sine'>, number[]> = {
  horn: [1, 0.55, 0.32, 0.2, 0.12, 0.07, 0.04, 0.025],
  alphorn: [1, 0.85, 0.66, 0.5, 0.38, 0.28, 0.2, 0.14, 0.1, 0.07, 0.05, 0.035],
  clarinet: [1, 0.04, 0.72, 0.03, 0.46, 0.03, 0.3, 0.02, 0.17, 0.01, 0.1, 0, 0.06],
  reed: [1, 0.7, 0.55, 0.42, 0.36, 0.3, 0.24, 0.2, 0.16, 0.13, 0.1, 0.08, 0.06, 0.05],
  violin: [1, 0.62, 0.48, 0.36, 0.3, 0.22, 0.17, 0.12, 0.09, 0.06],
  soft: [1, 0.35, 0.12, 0.05],
  brass: [1, 0.78, 0.62, 0.46, 0.34, 0.24, 0.16, 0.1, 0.06],
  bass: [1, 0.45, 0.18, 0.06],
}
/** Vibrato depth in cents per waveform. */
const VIBRATO: Partial<Record<Timbre, number>> = { horn: 4, alphorn: 3, clarinet: 2, violin: 13, brass: 3 }

const DRONE = 0
const LEAD = 1
const ANSWER = 2
const REEDS = 3
const COLOUR = 4
const RHYTHM = 5
const LAYERS = 6
/** Per region, the level of each layer: drone, lead, answer, reeds, colour, rhythm. */
const REGION_MIX: Record<Region, number[]> = {
  engadin: [0.8, 1, 0.8, 0.25, 0.5, 1],
  pass: [0.7, 1, 0.3, 0, 0.9, 0.8],
  descent: [0.8, 1, 0.8, 0.6, 0.5, 1],
  poschiavo: [0.6, 0.9, 1, 1, 0.6, 1],
  tirano: [0.7, 0.8, 0.8, 1, 0.8, 1],
}

/** Peak gains of one note. */
const DRONE_PEAK = [0.022, 0.016, 0.012]
const LEAD_PEAK = 0.05
const ANSWER_PEAK = 0.04
const REED_PEAK = 0.013
const BELL_PEAK = 0.03
const PLUCK_PEAK = 0.03
const GLASS_PEAK = 0.009
const BASS_PEAK = 0.075
/** Bell partials, as the cowbells: struck-bell modes over the fundamental, their levels and decays in seconds. */
const BELL = { ratio: [1, 2.76, 5.4, 8.9], level: [1, 0.55, 0.32, 0.16], decay: [1.7, 0.95, 0.5, 0.28] }
/** A church bell: hum a octave down, the prime, the minor third that makes a bell sound like one, the fifth. */
const CHURCH = { ratio: [0.5, 1, 1.2, 1.5], level: [0.7, 1, 0.6, 0.35], decay: [6, 4.5, 3, 2] }
/** Harmonics of the key's root for the glassy partials over the pass and in snow. */
const GLASS = [16, 18, 20, 24]

const MAJOR = [0, 2, 4, 5, 7, 9, 11]
/** Moves a pitch by scale steps in the major key, from the nearest scale note at or below it. */
function diatonic(semis: number, steps: number): number {
  const s = Math.round(semis)
  const octave = Math.floor(s / 12)
  const within = s - octave * 12
  let index = MAJOR.indexOf(within)
  if (index < 0) index = MAJOR.indexOf(within - 1)
  const k = index + steps
  const o = Math.floor(k / 7)
  return MAJOR[k - o * 7]! + 12 * (octave + o)
}

/** Motif shapes in horn harmonics (north), and waltz tunes in major-scale semitones (south), with lengths in beats. */
const NORTH_FORMS: { h: number[]; beats: number[] }[] = [
  { h: [8, 9, 10, 12, 11], beats: [1, 1, 1, 2, 3] },
  { h: [6, 8, 9, 10], beats: [1, 1, 1, 3] },
  { h: [8, 9, 10], beats: [1, 1, 3] },
  { h: [12, 10, 9, 8], beats: [1, 1, 1, 3] },
]
const PASS_FORMS: { h: number[]; beats: number[] }[] = [
  { h: [8, 9, 10], beats: [2, 2, 4] },
  { h: [12, 11], beats: [3, 5] },
  { h: [12, 11, 12], beats: [2, 3, 4] },
  { h: [6, 8], beats: [2, 5] },
  { h: [9, 8], beats: [2, 5] },
]
const DOWN_FORMS: { s: number[]; beats: number[] }[] = [
  { s: [7, 5, 4, 2, 0], beats: [1, 1, 1, 1, 3] },
  { s: [12, 11, 9, 7], beats: [1, 1, 1, 3] },
  { s: [7, 4, 2, 0, -5], beats: [2, 1, 1, 1, 3] },
]
const WALTZ_FORMS: { s: number[]; beats: number[] }[] = [
  { s: [0, 2, 4, 7, 5, 4, 2], beats: [1, 1, 1, 2, 1, 3, 3] },
  { s: [7, 4, 5, 2, 4, 0, 2], beats: [2, 1, 2, 1, 2, 1, 3] },
  { s: [4, 5, 7, 9, 7, 5, 4, 2, 0], beats: [1, 1, 1, 2, 1, 1, 1, 1, 3] },
  { s: [12, 11, 9, 7, 5, 4, 2, 0], beats: [2, 1, 2, 1, 2, 1, 2, 1] },
]
/** The Ländler's harmony over eight bars: 0 the tonic, 1 the dominant. */
const LANDLER = [0, 0, 1, 1, 1, 1, 0, 0]
/** A slow waltz's harmony over eight bars: 0 tonic, 1 dominant, 2 subdominant. */
const SALON = [0, 0, 1, 1, 2, 2, 1, 0]
/** Chord tones above the key's root in the pah-pah register; the north's are pure harmonics. */
const CHORDS_NORTH = [[H(4), H(5), H(6)], [H(6), H(7.5), H(9)], [H(16 / 3), H(20 / 3), H(8)]]
const CHORDS_SOUTH = [[16, 19, 24], [19, 23, 26], [17, 21, 24]]
const BASS_NOTES = [0, 7, 5]
/** The band's chorale in G, five voices from the bass up, each chord two beats. */
const CHORALE = [
  [0, 16, 19, 24, 28],
  [5, 17, 21, 24, 29],
  [0, 16, 24, 28, 31],
  [7, 19, 23, 26, 31],
  [9, 16, 21, 24, 28],
  [5, 17, 21, 24, 26],
  [7, 14, 19, 23, 26],
  [0, 12, 16, 19, 24],
]

interface Voice {
  osc: OscillatorNode
  env: GainNode
  /** Audio time from which the voice may take a new note. */
  free: number
  timbre: Timbre
  /** Audio time its last release has died away by, when its waveform may be swapped. */
  quiet: number
  /** Semitones above the key root it is tuned to; drones only. */
  semis: number
}

type Mood = 'day' | 'golden' | 'night' | 'storm'
type Concert = 'none' | 'waltz' | 'chorale'
type Cue = 'none' | 'palu' | 'spiral'

export function musicDebug() {
  return {
    mood: 'day' as Mood,
    region: 'engadin' as Region,
    key: 'D' as Key,
    target: 0,
    duck: 1,
    episode: 'silence' as 'music' | 'silence',
    episodes: 0,
    envelope: 0,
    concert: 'none' as Concert,
    cue: 'none' as Cue,
    bar: 0,
    phrases: 0,
    chords: 0,
    notes: 0,
    oscillators: 0,
  }
}

export class Music {
  readonly debug = musicDebug()
  readonly out: GainNode
  private readonly scene: GainNode
  private readonly tone: BiquadFilterNode
  private readonly layers: GainNode[] = []
  private readonly layerGates: Gate<AudioNode>[] = []
  private readonly layerAwake: boolean[] = []
  private readonly gate: Gate<AudioNode>
  private readonly sources: AudioScheduledSourceNode[] = []
  private readonly waves = new Map<Timbre, PeriodicWave>()
  private readonly drone: Voice[] = []
  private readonly melody: Voice
  private readonly answer: Voice
  private readonly reeds: Voice[] = []
  private readonly colour: Voice[] = []
  private readonly bass: Voice
  private readonly leadFilter: BiquadFilterNode
  private readonly breath: GainNode
  private readonly leadVibrato: GainNode
  private readonly answerVibrato: GainNode
  private readonly random: SeededRandom
  readonly episodes: Episodes
  private readonly weights = new Float64Array(REGIONS.length)
  private started = false
  private nextPhrase = 0
  private nextBar = 0
  private barMultiple = 0
  private barIndex = 0
  private lastClick = -1
  private clickPeriod = 0
  private swellUntil = 0
  private wasEnclosed = 0
  private paluDone = false
  private spiralDone = false
  private pendingCue: Cue = 'none'
  private pendingAt = 0
  private concert: Concert = 'none'
  private concertStart = 0
  private colourNext = 0
  private snow = false
  /** Time, voice and frequency of the last notes, for the tests. */
  readonly log = new Float64Array(3 * 1024)
  private logged = 0

  /**
   * `ahead` is how far ahead, in seconds, a phrase is scheduled. With `sleepy`,
   * silent layers and the whole music in a silence are cut off; see `Gate`.
   */
  constructor(
    context: BaseAudioContext,
    destination: AudioNode,
    sleepy = false,
    private readonly ahead = 0.1,
    seed = 20260927,
  ) {
    this.random = new SeededRandom(seed)
    this.episodes = new Episodes(seed + 1)
    const gain = (value: number) => {
      const g = context.createGain()
      g.gain.value = value
      return g
    }
    const filter = (type: BiquadFilterType, frequency: number, q = 0.7) => {
      const f = context.createBiquadFilter()
      f.type = type
      f.frequency.value = frequency
      f.Q.value = q
      return f
    }
    for (const [name, amplitudes] of Object.entries(TIMBRES)) {
      const real = new Float32Array(amplitudes.length + 1)
      const imag = new Float32Array(amplitudes.length + 1)
      amplitudes.forEach((a, k) => (imag[k + 1] = a))
      this.waves.set(name as Timbre, context.createPeriodicWave(real, imag))
    }

    this.out = gain(0)
    this.gate = new Gate<AudioNode>(this.out, destination, sleepy)
    this.scene = gain(1)
    this.scene.connect(this.out)
    this.tone = filter('lowpass', 7000, 0.5)
    this.tone.connect(this.scene)
    // Brings an episode to the level the old always-on pads had.
    const bus = gain(1.4)
    bus.connect(this.tone)
    // A valley echo: one delay fed back through a low-pass, no convolver.
    const delay = context.createDelay(1)
    delay.delayTime.value = 0.43
    const echoTone = filter('lowpass', 1700)
    const feedback = gain(0.32)
    const wet = gain(0.22)
    bus.connect(delay).connect(echoTone).connect(wet).connect(this.tone)
    echoTone.connect(feedback).connect(delay)
    for (let k = 0; k < LAYERS; k++) {
      const layer = gain(0)
      this.layers.push(layer)
      this.layerGates.push(new Gate<AudioNode>(layer, bus, sleepy))
      this.layerAwake.push(true)
    }

    const vibrato = context.createOscillator()
    vibrato.frequency.value = 4.8
    this.sources.push(vibrato)
    this.leadVibrato = gain(4)
    this.answerVibrato = gain(2)
    vibrato.connect(this.leadVibrato)
    vibrato.connect(this.answerVibrato)
    const voice = (timbre: Timbre, into: AudioNode): Voice => {
      const osc = context.createOscillator()
      if (timbre === 'sine') osc.type = 'sine'
      else osc.setPeriodicWave(this.waves.get(timbre)!)
      const env = gain(0)
      osc.connect(env).connect(into)
      this.sources.push(osc)
      return { osc, env, free: 0, quiet: 0, timbre, semis: NaN }
    }

    const droneFilter = filter('lowpass', 900, 0.4)
    droneFilter.connect(this.layers[DRONE]!)
    for (let v = 0; v < 3; v++) this.drone.push(voice('soft', droneFilter))

    // The alphorn's brightness follows its envelope through this filter, and its breath joins here.
    this.leadFilter = filter('lowpass', 1800, 0.6)
    this.leadFilter.connect(this.layers[LEAD]!)
    this.melody = voice('horn', this.leadFilter)
    this.leadVibrato.connect(this.melody.osc.detune)
    this.breath = gain(0)
    const noise = context.createBuffer(1, context.sampleRate * 2, context.sampleRate)
    const samples = noise.getChannelData(0)
    const hiss = new SeededRandom(seed + 2)
    for (let i = 0; i < samples.length; i++) samples[i] = hiss.next() * 2 - 1
    const breathSource = context.createBufferSource()
    breathSource.buffer = noise
    breathSource.loop = true
    breathSource.connect(filter('bandpass', 1300, 0.8)).connect(this.breath).connect(this.leadFilter)
    this.sources.push(breathSource)

    const answerFilter = filter('lowpass', 2600, 0.5)
    answerFilter.connect(this.layers[ANSWER]!)
    this.answer = voice('clarinet', answerFilter)
    this.answerVibrato.connect(this.answer.osc.detune)

    const reedFilter = filter('lowpass', 2400, 0.6)
    reedFilter.connect(this.layers[REEDS]!)
    for (let v = 0; v < 3; v++) this.reeds.push(voice('reed', reedFilter))
    for (let v = 0; v < 4; v++) this.colour.push(voice('sine', this.layers[COLOUR]!))
    const bassFilter = filter('lowpass', 420, 0.5)
    bassFilter.connect(this.layers[RHYTHM]!)
    this.bass = voice('bass', bassFilter)

    this.debug.oscillators = this.sources.filter((s) => s !== breathSource).length
    for (const source of this.sources) source.start()
  }

  /** A rail click of the ridden coach's leading axle at audio time `at`: the Ländler's downbeats land on these. */
  railClick(at: number): void {
    this.lastClick = at
  }

  set(now: number, input: MusicInputs): void {
    const t = input.dayTime
    const day = daylight(t)
    const golden = clamp01(smooth(0.55, 0.65, t) * (1 - smooth(0.76, 0.84, t)) + (t <= 1 ? 1 - smooth(0.03, 0.14, t) : 0))
    const storm = clamp01(input.storm)
    const rain = clamp01(input.rain)
    this.snow = input.snow > 0.5
    const mood: Mood = storm > 0.5 ? 'storm' : day < 0.4 ? 'night' : golden > 0.5 ? 'golden' : 'day'
    this.debug.mood = mood
    const level = (0.6 + 0.4 * day) * (1 - 0.45 * storm)

    const low = 1 - smooth(10, 150, input.height)
    const duck = input.ride ? 0.75 : 1 - 0.8 * low
    this.debug.duck = duck
    this.debug.target = input.volume * level * duck

    const w = regionWeights(input.chainage, this.weights)
    let region = 0
    for (let k = 1; k < w.length; k++) if (w[k]! > w[region]!) region = k
    this.debug.region = REGIONS[region]!
    const key: Key = w[0]! + w[1]! >= 0.5 ? 'D' : 'G'
    this.debug.key = key

    const waltz = taiswaldConcert(input.summer, input.fair, input.clockHour, input.taiswald)
    const chorale = sundayChorale(input.sunday, storm, input.clockHour, input.piazza)
    const concertLevel = Math.max(waltz, chorale)
    const concert: Concert = concertLevel <= 0 ? 'none' : waltz >= chorale ? 'waltz' : 'chorale'
    const sparse = Math.max(1 - day, storm)
    const episodes = this.episodes
    if (input.volume > 0 && !this.started) {
      this.started = true
      episodes.begin(now, 5)
    }
    if (this.started && input.volume > 0 && concert === 'none') {
      if (!this.paluDone && input.palu < PALU_VIEW && input.height < 1500) {
        this.paluDone = true
        this.startCue('palu', now, 50)
      } else if (!this.spiralDone && input.spiral < SPIRAL_VIEW && input.height < 800) {
        this.spiralDone = true
        this.startCue('spiral', now, 45)
      } else if (episodes.update(now, sparse, w[1]!) && episodes.playing) {
        this.debug.cue = 'none'
        this.nextPhrase = now + 1.5
        this.nextBar = 0
      }
    }
    const envelope = concert !== 'none' ? 0 : episodes.envelope(now)
    this.debug.envelope = envelope
    this.debug.episode = episodes.playing ? 'music' : 'silence'
    this.debug.episodes = episodes.count
    this.debug.concert = concert

    const awake = envelope > 0 || concertLevel > 0 || (this.pendingCue !== 'none' && now < this.pendingAt + 2)
    if (!this.gate.set(now, awake ? this.debug.target : 0)) return
    this.out.gain.setTargetAtTime(this.debug.target, now, 0.8)

    const enclosed = clamp01(input.enclosed)
    // Leaving a tunnel, the drone swells for a few seconds.
    if (this.wasEnclosed > 0.7 && enclosed < 0.3) this.swellUntil = now + 4
    if (enclosed > 0.7 || enclosed < 0.3) this.wasEnclosed = enclosed
    const swell = now < this.swellUntil ? 1 + 0.7 * Math.sin((Math.PI * (this.swellUntil - now)) / 4) : 1
    const under = input.underwater
    const concertGain = concert === 'waltz' ? 0.7 : 0.9
    this.scene.gain.setTargetAtTime(stationFade(input.stationDistance) * (concert !== 'none' ? concertGain * concertLevel : 1), now, 0.4)
    // The tunnel's 500 Hz and the water's 350 Hz; rain darkens, and a distant concert loses its top.
    let cutoff = 7000 * (1 - 0.45 * rain) * (concert !== 'none' ? 0.35 : 1)
    cutoff = cutoff ** (1 - enclosed) * 500 ** enclosed
    if (under) cutoff = 350
    this.tone.frequency.setTargetAtTime(cutoff, now, 0.3)

    const warmth = descentWarmth(input.elevation)
    const riding = input.ride && input.trainSpeed >= RHYTHM_SPEED
    for (let k = 0; k < LAYERS; k++) {
      let mix = 0
      for (let r = 0; r < REGIONS.length; r++) mix += w[r]! * REGION_MIX[REGIONS[r]!][k]!
      if (k === REEDS) mix += w[2]! * 0.4 * (warmth - 0.5)
      let moodShare = 1
      if (k === LEAD || k === ANSWER) moodShare = day * (1 - storm)
      else if (k === REEDS) moodShare = day * (1 - storm) * (0.6 + 0.5 * golden)
      else if (k === COLOUR) moodShare = (1 - storm) * (1 - 0.5 * rain)
      else if (k === RHYTHM) moodShare = riding ? 1 - storm : 0
      let shared = k === DRONE ? swell : (1 - enclosed) * (under ? 0 : 1)
      if (concert !== 'none') {
        moodShare = 1
        shared = concert === 'chorale' ? (k === DRONE || k === LEAD || k === ANSWER ? 1 : 0) : k === LEAD || k === COLOUR || k === RHYTHM ? 1 : 0
      }
      const target = (concert !== 'none' ? concertLevel : envelope) * mix * moodShare * shared
      this.layerAwake[k] = this.layerGates[k]!.set(now, target)
      if (this.layerAwake[k]) this.layers[k]!.gain.setTargetAtTime(target, now, 0.3)
    }

    // Nothing is scheduled while the music is off, so switching it on starts fresh, not mid-backlog.
    if (input.volume <= 0) return
    if (concert !== this.concert) {
      this.concert = concert
      if (concert !== 'none') {
        this.hush(now + this.ahead)
        this.concertStart = now + 1.5
        this.nextPhrase = this.concertStart
        this.nextBar = 0
      }
    }
    const bar = riding || concert === 'waltz' ? this.barLength(concert === 'waltz' ? 0 : input.trainSpeed) : 0
    this.debug.bar = bar
    if (concert === 'none' && this.pendingCue !== 'none') {
      if (now + this.ahead >= this.pendingAt) {
        this.nextPhrase = this.cue(this.pendingCue, this.pendingAt, now) + 3
        this.pendingCue = 'none'
      }
      return
    }
    if (concert !== 'none') {
      if (now >= this.concertStart - this.ahead) this.playConcert(now, concert, bar)
      return
    }
    if (!episodes.playing || envelope <= 0) return
    if (bar > 0) this.rhythm(now, bar, key)
    if (now + 2 * this.ahead >= this.nextPhrase && now < episodes.end - FADE_OUT - 8) {
      let at = Math.max(this.nextPhrase, now + this.ahead)
      if (bar > 0) at = this.downbeat(at, bar)
      const end = this.compose(at, now, mood, key, warmth, rain, riding ? bar / 3 : 0)
      const rest = mood === 'night' || w[1]! > 0.5 ? this.random.range(6, 12) : this.random.range(3, 8)
      this.nextPhrase = end + rest * (1 + rain)
    }
  }

  private startCue(cue: Cue, now: number, length: number): void {
    this.episodes.force(now, length)
    this.debug.cue = cue
    this.hush(now + this.ahead)
    this.pendingCue = cue
    this.pendingAt = now + 1.5
    this.nextBar = 0
  }

  /** Bar length for the train at `speed`, or a salon waltz's 1.8 s when `speed` is 0. */
  private barLength(speed: number): number {
    if (speed <= 0) return 1.8
    const { bar, multiple } = ridingBar(speed, this.barMultiple)
    if (multiple !== this.barMultiple) this.barMultiple = multiple
    this.clickPeriod = JOINT_SPACING / speed
    return bar
  }

  /** `at` moved onto the rail click grid when clicks are heard: to the next grid point, or with `nearest` the closest. */
  private downbeat(at: number, bar: number, nearest = false): number {
    if (this.lastClick < 0 || this.clickPeriod <= 0 || Math.abs(at - this.lastClick) > 4 + bar) return at
    const grid = Math.min(bar, this.clickPeriod)
    const steps = (at - this.lastClick) / grid
    return this.lastClick + (nearest ? Math.round(steps) : Math.ceil(steps - 1e-6)) * grid
  }

  /** The Ländler while riding: bass on one, a chord on two and three, from reeds in the south and plucks in the north. */
  private rhythm(now: number, bar: number, key: Key): void {
    if (this.nextBar < now + this.ahead) this.nextBar = this.downbeat(now + this.ahead, bar)
    while (this.nextBar < now + 0.6) {
      const at = this.nextBar
      const chord = LANDLER[this.barIndex % LANDLER.length]!
      this.oomPahPah(at, bar / 3, key, chord)
      this.barIndex++
      this.nextBar = Math.max(at + bar * 0.5, this.downbeat(at + bar, bar, true))
    }
  }

  private oomPahPah(at: number, beat: number, key: Key, chord: number): void {
    if (this.layerAwake[RHYTHM]) {
      this.play(this.bass, at, hz(key, BASS_NOTES[chord]! + (key === 'D' ? 12 : 0)), beat * 0.85, BASS_PEAK, 0.008, 0.09)
    }
    const tones = (key === 'D' ? CHORDS_NORTH : CHORDS_SOUTH)[chord]!
    const reeds = key === 'G' && this.layerAwake[REEDS]
    for (let b = 1; b < 3; b++) {
      for (let v = 0; v < 3; v++) {
        const f = hz(key, tones[v]!)
        if (reeds) this.play(this.reeds[v]!, at + b * beat, f, beat * 0.45, REED_PEAK * 1.1, 0.012, 0.05)
        else if (this.layerAwake[COLOUR]) this.play(this.colour[v]!, at + b * beat, f, 0.02, PLUCK_PEAK * 0.45, 0.004, 0.16)
      }
    }
  }

  /** Composes one phrase for the current place and mood, from `at`. Returns when it ends. */
  private compose(at: number, now: number, mood: Mood, key: Key, warmth: number, rain: number, ridingBeat: number): number {
    this.debug.phrases++
    const region = this.pickRegion(key)
    if (mood === 'storm') return this.stormSwell(at, key, region)
    this.setDrone(at, key, region, warmth)
    if (mood === 'night') return this.nightPlucks(at, key, ridingBeat)
    const sparse = rain > 0.3
    const glass = this.weights[1]! > 0.5 || this.snow
    if (region === 'engadin' || region === 'pass') {
      const pass = region === 'pass'
      const forms = pass ? PASS_FORMS : NORTH_FORMS
      const form = forms[this.random.int(sparse ? 2 : forms.length)]!
      const beat = ridingBeat || (pass ? 1.25 : this.random.range(0.8, 1.05))
      const timbre = this.timbre(this.melody, pass ? 'alphorn' : 'horn', now)
      let t = at
      for (let n = 0; n < form.h.length; n++) {
        let h = form.h[n]!
        // The fa is rare off the pass: most statements end on the third instead.
        if (h === 11 && !pass && this.random.next() > 0.25) h = 10
        t = this.leadNote(t, hz(key, H(h)), form.beats[n]! * beat, timbre)
      }
      if (glass && this.layerAwake[COLOUR]) this.glass(at + beat, key)
      else if (this.random.next() < 0.4) this.bell(t - beat, hz(key, H(16)), BELL, BELL_PEAK * 0.6)
      if (pass || this.random.next() < 0.2 || !this.layerAwake[ANSWER]) return t + beat
      // The clarinet answers an octave down, with the motif turned back; at golden hour the reeds join a third below.
      const reply = NORTH_FORMS[3]!
      t += beat * this.random.range(1, 2)
      this.timbre(this.answer, 'clarinet', now)
      for (let n = 0; n < reply.h.length; n++) {
        const semis = H(reply.h[n]!) - 12
        const len = reply.beats[n]! * beat
        this.play(this.answer, t, hz(key, semis), len, ANSWER_PEAK, 0.05, 0.3, 0.03)
        if (mood === 'golden') this.reedNote(t, hz(key, diatonic(semis, -2)), len, 5)
        t += len
      }
      return t
    }
    if (region === 'descent') {
      const form = DOWN_FORMS[this.random.int(DOWN_FORMS.length)]!
      const beat = ridingBeat || 0.9 - 0.2 * warmth
      const timbre = this.timbre(this.melody, warmth > 0.5 ? 'clarinet' : 'horn', now)
      let t = at
      for (let n = 0; n < form.s.length; n++) {
        const semis = form.s[n]! + 24
        const len = form.beats[n]! * beat
        if (warmth > 0.3 || mood === 'golden') this.play(this.answer, t, hz(key, diatonic(semis, -2)), len * 0.95, ANSWER_PEAK * 0.7, 0.05, 0.3, 0.03)
        t = this.leadNote(t, hz(key, semis), len, timbre)
      }
      if (warmth > 0.6) this.reedNote(at, hz(key, 16), t - at, 5)
      return t + beat
    }
    // Val Poschiavo and Tirano: a waltz tune on the reeds with the clarinet a third (Tirano: a sixth) below.
    const tirano = region === 'tirano'
    const beat = ridingBeat || (tirano ? 0.62 : 0.5)
    const detune = tirano ? 15 : 8
    const reedsFree = ridingBeat === 0 && this.layerAwake[REEDS]
    const first = WALTZ_FORMS[this.random.int(WALTZ_FORMS.length)]!
    const second = WALTZ_FORMS[this.random.int(WALTZ_FORMS.length)]!
    if (!reedsFree) this.timbre(this.melody, 'clarinet', now)
    let t = at
    for (const form of [first, second]) {
      for (let n = 0; n < form.s.length; n++) {
        const semis = form.s[n]! + 24
        const len = form.beats[n]! * beat
        const f = hz(key, semis)
        if (reedsFree) this.reedNote(t, f, len, detune)
        else this.play(this.melody, t, f, len * 0.92, LEAD_PEAK * 0.7, 0.04, 0.2, 0.02)
        this.play(this.answer, t, hz(key, diatonic(semis, tirano ? -5 : -2)), len * 0.92, ANSWER_PEAK * 0.75, 0.04, 0.25, 0.02)
        t += len
      }
    }
    if (ridingBeat === 0 && !tirano && this.layerAwake[COLOUR]) {
      for (let b = at; b < t - beat; b += 3 * beat) {
        this.play(this.colour[this.colourNext++ % 4]!, b + beat, hz(key, 19), 0.02, PLUCK_PEAK * 0.35, 0.004, 0.14)
        this.play(this.colour[this.colourNext++ % 4]!, b + 2 * beat, hz(key, 23), 0.02, PLUCK_PEAK * 0.3, 0.004, 0.14)
      }
    }
    if (tirano) this.bell(t - beat, hz(key, 24), CHURCH, BELL_PEAK)
    return t + beat
  }

  /** A region of the current key, chosen by its weight here, so a phrase in a crossfade takes either voicing. */
  private pickRegion(key: Key): Region {
    const w = this.weights
    let sum = 0
    for (let r = 0; r < w.length; r++) if (REGION_KEY[r] === key) sum += w[r]!
    let pick = this.random.next() * sum
    for (let r = 0; r < w.length; r++) {
      if (REGION_KEY[r] !== key) continue
      pick -= w[r]!
      if (pick <= 0) return REGIONS[r]!
    }
    return key === 'D' ? 'engadin' : 'poschiavo'
  }

  private leadNote(t: number, f: number, len: number, timbre: Timbre): number {
    const alphorn = timbre === 'alphorn'
    const start = this.play(this.melody, t, f, len * 0.94, LEAD_PEAK * (alphorn ? 0.9 : 1), alphorn ? 0.09 : 0.06, alphorn ? 0.5 : 0.35, 0.04)
    // Brightness follows the envelope, and a puff of breath marks the start.
    const lf = this.leadFilter.frequency
    const bright = alphorn ? 2600 : timbre === 'clarinet' ? 2800 : 1900
    lf.setTargetAtTime(bright, start, 0.08)
    lf.setTargetAtTime(bright * 0.55, start + len * 0.5, len * 0.4)
    const breath = this.breath.gain
    breath.setTargetAtTime(alphorn ? 0.05 : 0.02, start, 0.02)
    breath.setTargetAtTime(alphorn ? 0.012 : 0.004, start + 0.12, 0.1)
    breath.setTargetAtTime(0, start + len * 0.9, 0.15)
    return start + len
  }

  private reedNote(t: number, f: number, len: number, detune: number): void {
    for (let v = 0; v < 3; v++) {
      const r = this.reeds[v]!
      r.osc.detune.setTargetAtTime((v - 1) * detune, Math.max(t - 0.05, r.free), 0.02)
      // A bellows swell: the reed comes in slowly and grows through the note.
      this.play(r, t, f, len * 0.95, REED_PEAK * (v === 1 ? 1 : 0.8), 0.07, 0.18)
    }
  }

  private bell(t: number, f: number, bell: { ratio: number[]; level: number[]; decay: number[] }, peak: number): void {
    if (!this.layerAwake[COLOUR]) return
    for (let p = 0; p < 4; p++) this.play(this.colour[p]!, t, f * bell.ratio[p]!, 0.01, peak * bell.level[p]!, 0.003, bell.decay[p]! / 3)
  }

  /** High partials fading in one after another: glass over the pass and in snow. */
  private glass(t: number, key: Key): void {
    for (let p = 0; p < 4; p++) {
      const start = t + p * this.random.range(0.8, 1.6)
      this.play(this.colour[p]!, start, hz(key, H(GLASS[p]!)), 3, GLASS_PEAK * (1 - p * 0.15), 0.6, 1.4)
    }
  }

  /** Night: only the drone and the motif as soft plucks. */
  private nightPlucks(at: number, key: Key, ridingBeat: number): number {
    const form = NORTH_FORMS[this.random.int(3)]!
    const beat = ridingBeat || 1.35
    let t = at
    for (let n = 0; n < form.h.length; n++) {
      const h = form.h[n] === 11 ? 10 : form.h[n]!
      const semis = key === 'D' ? H(h) - 12 : [0, 2, 4, 7, 5][n % 5]! + 24
      if (this.layerAwake[COLOUR]) this.play(this.colour[this.colourNext++ % 4]!, t, hz(key, semis), 0.02, PLUCK_PEAK, 0.004, 0.5)
      t += form.beats[n]! * beat
    }
    return t + beat
  }

  /** A storm: the drone only, swelling and falling. */
  private stormSwell(at: number, key: Key, region: Region): number {
    this.setDrone(at, key, region, 1)
    for (let v = 0; v < 3; v++) {
      const g = this.drone[v]!.env.gain
      const start = Math.max(at + v * 0.7, this.drone[v]!.free)
      g.setTargetAtTime(DRONE_PEAK[v]! * 1.5, start, 2.5)
      g.setTargetAtTime(DRONE_PEAK[v]! * 0.5, start + 6, 3)
      this.drone[v]!.free = start + 6
    }
    return at + 13
  }

  /** Retunes the drone for a region: open fifths in the north, high over the pass, triads in the south. */
  private setDrone(at: number, key: Key, region: Region, warmth: number): void {
    let chord: readonly number[]
    if (region === 'engadin') chord = [H(2), H(3), H(4)]
    else if (region === 'pass') chord = [H(4), H(6), H(8)]
    else if (region === 'descent') chord = warmth < 0.4 ? [12, 19, 24] : [12, 16, 19]
    else if (region === 'poschiavo') chord = [12, 16, 19]
    else chord = [7, 12, 16]
    let changed = false
    for (let v = 0; v < 3; v++) {
      const d = this.drone[v]!
      const semis = chord[v]!
      const peak = DRONE_PEAK[v]! * (region === 'pass' ? 0.6 : 1)
      this.timbre(d, 'soft', at - this.ahead)
      if (Math.abs(d.semis - semis) < 0.01) {
        d.env.gain.setTargetAtTime(peak, Math.max(at, d.free), 1.5)
        continue
      }
      changed = true
      // Each voice fades, retunes and returns in turn, so the chord never jumps.
      const t = Math.max(at + v * this.random.range(0.4, 1), d.free)
      d.env.gain.setTargetAtTime(0, t, 0.35)
      d.osc.frequency.setValueAtTime(hz(key, semis), t + 1.8)
      d.env.gain.setTargetAtTime(peak, t + 1.85, 1.4)
      d.semis = semis
      d.free = t + 1.85
      d.quiet = Infinity
      this.note(t + 1.85, v, hz(key, semis))
    }
    if (changed) this.debug.chords++
  }

  /** Plays one note on a voice from `t` or when it is free. Gains move only by exponential approach, so nothing clicks. Returns the start. */
  private play(v: Voice, t: number, f: number, len: number, peak: number, attack: number, release: number, glide = 0): number {
    const start = Math.max(t, v.free)
    const fp = v.osc.frequency
    if (glide > 0 && start < v.free + 0.25) fp.setTargetAtTime(f, start - glide, glide / 2)
    else fp.setValueAtTime(f, start)
    const g = v.env.gain
    g.setTargetAtTime(peak, start, attack)
    g.setTargetAtTime(0, start + Math.max(len, attack * 3), release)
    v.free = start + Math.max(len, attack * 3) + 0.001
    v.quiet = Math.max(v.quiet, v.free + 5 * release)
    this.note(start, this.voiceIndex(v), f)
    return start
  }

  private voiceIndex(v: Voice): number {
    if (v === this.melody) return 3
    if (v === this.answer) return 4
    if (v === this.bass) return 12
    const d = this.drone.indexOf(v)
    if (d >= 0) return d
    const r = this.reeds.indexOf(v)
    if (r >= 0) return 5 + r
    return 8 + this.colour.indexOf(v)
  }

  private note(t: number, voice: number, f: number): void {
    const k = (this.logged++ % 1024) * 3
    this.log[k] = t
    this.log[k + 1] = voice
    this.log[k + 2] = f
    this.debug.notes++
  }

  /** The waveform the voice now has: `want` only if it is silent, since a swap is immediate. */
  private timbre(v: Voice, want: Timbre, now: number): Timbre {
    if (v.timbre === want) return want
    if (now < v.quiet || want === 'sine') return v.timbre
    v.osc.setPeriodicWave(this.waves.get(want)!)
    v.timbre = want
    const depth = VIBRATO[want] ?? 0
    if (v === this.melody) this.leadVibrato.gain.setValueAtTime(depth, now)
    if (v === this.answer) this.answerVibrato.gain.setValueAtTime(depth, now)
    return want
  }

  /** Fades every voice out from `at`, dropping what was scheduled after it. */
  private hush(at: number): void {
    for (const v of [...this.drone, this.melody, this.answer, ...this.reeds, ...this.colour, this.bass]) {
      v.env.gain.cancelScheduledValues(at)
      v.env.gain.setTargetAtTime(0, at, 0.08)
      v.osc.frequency.cancelScheduledValues(at)
      v.free = at + 0.5
      v.quiet = at + 0.5
      v.semis = NaN
    }
    this.breath.gain.cancelScheduledValues(at)
    this.breath.gain.setTargetAtTime(0, at, 0.05)
    this.leadFilter.frequency.cancelScheduledValues(at)
  }

  /** The one-time cues. Returns when the cue's music ends. */
  private cue(cue: Cue, at: number, now: number): number {
    const key: Key = 'G'
    this.debug.phrases++
    if (cue === 'palu') {
      // The Palü glacier opens up: the full motif on the alphorn, fa and all, in the south's key.
      this.setDrone(at, key, 'descent', 0)
      const timbre = this.timbre(this.melody, 'alphorn', now)
      const beat = 0.85
      let t = at + 2
      const rise = [6, 8, 9, 10, 12, 11, 12]
      const beats = [2, 2, 2, 2, 3, 2, 6]
      for (let n = 0; n < rise.length; n++) t = this.leadNote(t, hz(key, H(rise[n]!)), beats[n]! * beat, timbre)
      this.glass(at + 6, key)
      this.timbre(this.answer, 'clarinet', now)
      t += beat * 2
      for (const h of [12, 10, 9, 8]) {
        this.play(this.answer, t, hz(key, H(h) - 12), beat * 2, ANSWER_PEAK, 0.05, 0.4, 0.03)
        t += beat * 2
      }
      return t + beat * 3
    }
    // The Brusio spiral: the waltz motif goes round and round, a step higher each turn.
    this.setDrone(at, key, 'poschiavo', 1)
    this.timbre(this.answer, 'clarinet', now)
    const beat = 0.5
    let t = at + 1
    for (let turn = 0; turn < 3; turn++) {
      for (let n = 0; n < 5; n++) {
        const semis = diatonic([0, 2, 4, 7, 5][n]! + 24, turn)
        const len = [1, 1, 1, 2, 1][n]! * beat
        this.reedNote(t, hz(key, semis), len, 10)
        this.play(this.answer, t, hz(key, diatonic(semis, -2)), len * 0.92, ANSWER_PEAK * 0.75, 0.04, 0.25, 0.02)
        t += len
      }
    }
    for (const s of [7, 5, 4, 2, 0]) {
      this.reedNote(t, hz(key, s + 24), beat * 2, 10)
      this.play(this.answer, t, hz(key, diatonic(s + 24, -2)), beat * 1.9, ANSWER_PEAK * 0.75, 0.04, 0.3, 0.02)
      t += beat * 2
    }
    return t + beat
  }

  /** The Taiswald salon waltz and the Poschiavo chorale, phrase by phrase while in earshot. */
  private playConcert(now: number, concert: Concert, bar: number): void {
    if (now + 2 * this.ahead < this.nextPhrase) return
    const at = Math.max(this.nextPhrase, now + this.ahead)
    this.debug.phrases++
    if (concert === 'chorale') {
      const voices = [...this.drone, this.answer, this.melody]
      for (const v of voices) this.timbre(v, 'brass', now)
      const beat = 0.95
      let t = at
      for (let c = 0; c < CHORALE.length; c++) {
        const len = (c === CHORALE.length - 1 ? 4 : 2) * beat
        for (let v = 0; v < 5; v++) this.play(voices[v]!, t, hz('G', CHORALE[c]![v]!), len * 0.93, 0.03 - v * 0.002, 0.09, 0.3)
        t += len
      }
      this.nextPhrase = t + this.random.range(8, 14)
      return
    }
    // A salon waltz: violin tune, piano on two and three, bass on one.
    this.timbre(this.melody, 'violin', now)
    const beat = bar / 3
    let t = at
    for (let b = 0; b < SALON.length; b++) {
      const chord = SALON[b]!
      this.play(this.bass, t, hz('D', BASS_NOTES[chord]! + 12), beat * 0.9, BASS_PEAK * 0.8, 0.008, 0.12)
      for (let k = 1; k < 3; k++) {
        for (let v = 0; v < 3; v++) this.play(this.colour[v]!, t + k * beat, hz('D', CHORDS_SOUTH[chord]![v]!), 0.02, PLUCK_PEAK * 0.4, 0.004, 0.2)
      }
      t += bar
    }
    const form = WALTZ_FORMS[this.random.int(WALTZ_FORMS.length)]!
    const answer = WALTZ_FORMS[(this.random.int(WALTZ_FORMS.length - 1) + 1) % WALTZ_FORMS.length]!
    let m = at
    for (const f of [form, answer]) {
      for (let n = 0; n < f.s.length; n++) {
        m = this.play(this.melody, m, hz('D', f.s[n]! + 36), f.beats[n]! * beat * 0.95, LEAD_PEAK * 0.8, 0.07, 0.25, 0.03) + f.beats[n]! * beat
      }
    }
    this.nextPhrase = Math.max(t, m) + (this.random.next() < 0.3 ? 3 : 0)
  }

  get awake(): boolean {
    return this.gate.awake
  }

  dispose(): void {
    for (const source of this.sources) {
      source.stop()
      source.disconnect()
    }
    this.sources.length = 0
    this.out.disconnect()
  }
}
