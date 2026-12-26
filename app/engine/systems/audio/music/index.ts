// The composed score: every voice runs in one AudioWorklet, scheduled from here by
// the conductor. After the worklet come the native nodes the old score had: the
// valley echo, the tone low-pass that tunnels and water close, the scene gain, the
// output gain and its gate, and a glue compressor. Today's native score
// (`../music.ts`) stands in whole when AudioWorklet is missing.
import { Gate } from '../gate'
import { musicDebug } from '../music'
import { clamp01, daylight, SeededRandom, smooth } from '../random'
import {
  descentWarmth,
  Episodes,
  JOINT_SPACING,
  PALU_VIEW,
  REGIONS,
  regionWeights,
  RHYTHM_SPEED,
  ridingBar,
  SPIRAL_VIEW,
  stationFade,
  sundayChorale,
  taiswaldConcert,
  type Key,
  type MusicInputs,
} from '../score'
import { Conductor, type Piece, type Sink } from './conductor'
import {
  Bus,
  C_BUS,
  C_HUSH,
  C_REVERB,
  PROCESSOR,
  R_DUR,
  R_FLAGS,
  R_GLIDE,
  R_HZ,
  R_INST,
  R_PAN,
  R_PART,
  R_PHRASE,
  R_TIME,
  R_VEL,
  R_VIB_DEPTH,
  R_VIB_ONSET,
  R_VIB_RATE,
  RECORD,
  Room,
  type EngineStats,
} from './protocol'

export interface ScoreOptions {
  /** URL of the worklet module. */
  url: string
  sleepy: boolean
  /** Seconds notes are posted ahead of their time. */
  lead: number
  seed: number
  /** Whether the session's first episode is the valley song; the listening renders turn it off. */
  opening?: boolean
}

export function scoreDebug() {
  return {
    ...musicDebug(),
    piece: '',
    cell: '',
    units: 0,
    peakUnits: 0,
    voices: 0,
    late: 0,
    stolen: 0,
    dropped: 0,
    stingers: 0,
    cadences: [] as string[],
  }
}

const LEAD = 0.3
const BATCH = 512
/** Output gain of the worklet, set so the score meets the native score's loudness. */
const MASTER = 0.107
/** Per piece, the level against the others, set by measured loudness. */
const PIECE_LEVEL: Record<Piece, number> = {
  chanzun: 1,
  lejs: 1,
  golden: 1,
  stailas: 1.5,
  plovgia: 1.12,
  vadret: 1,
  discesa: 1.41,
  landler: 0.8,
  valzer: 0.81,
  temporale: 1.29,
  porta: 0.81,
  girotondo: 0.77,
  god: 1.23,
  corale: 0.62,
}
const ROOM: Record<Piece, Room> = {
  chanzun: Room.Valley,
  lejs: Room.Valley,
  golden: Room.Valley,
  stailas: Room.Valley,
  plovgia: Room.Valley,
  vadret: Room.Valley,
  discesa: Room.Descent,
  landler: Room.Descent,
  valzer: Room.Church,
  temporale: Room.Valley,
  porta: Room.Valley,
  girotondo: Room.Descent,
  god: Room.Forest,
  corale: Room.Piazza,
}
/** Riding, the native score adds a loud Ländler layer; the dances already carry their own, and the descent a light one. */
const RIDE_LEVEL: Partial<Record<Piece, number>> = { landler: 1.45, valzer: 1.45, girotondo: 1.45, discesa: 1.3 }
const REGION_PIECE: Record<(typeof REGIONS)[number], Piece> = { engadin: 'lejs', pass: 'vadret', descent: 'discesa', poschiavo: 'landler', tirano: 'valzer' }
/** Seconds the ring of an episode's last bar fades over, after its written end. */
const FADE_OUT = 3
/** Seconds after music in D within which the first music in G opens with the bridge over the watershed. */
const BRIDGE_WITHIN = 180

type Concert = 'none' | 'waltz' | 'chorale'
type Cue = 'none' | 'palu' | 'spiral'

export class ScoreMusic implements Sink {
  readonly debug = scoreDebug()
  readonly out: GainNode
  /** Time, instrument and hertz of the last notes, for the tests. */
  readonly log = new Float64Array(3 * 4096)
  readonly episodes: Episodes
  private logged = 0
  private readonly node: AudioWorkletNode
  private readonly scene: GainNode
  private readonly tone: BiquadFilterNode
  private readonly gate: Gate<AudioNode>
  private readonly conductor: Conductor
  private readonly weights = new Float64Array(REGIONS.length)
  private readonly random: SeededRandom
  private readonly lead: number
  private readonly batch = new Float64Array(BATCH * RECORD)
  private batched = 0
  private started = false
  private swellUntil = 0
  private wasEnclosed = 0
  private readonly busLevels = new Float64Array(4).fill(-1)
  private lastClick = -1
  private clickPeriod = 0
  private barMultiple = 0
  private readonly opening: boolean
  private room: Room = Room.Valley
  private lastInD = -Infinity
  private concert: Concert = 'none'
  private concertRepeat = 0
  private concertNext = 0
  private cue: Cue = 'none'
  private paluDone = false
  private spiralDone = false
  private now = 0
  private awakeUntil = 0
  private target = 0

  static async create(context: BaseAudioContext, destination: AudioNode, options: ScoreOptions): Promise<ScoreMusic> {
    await context.audioWorklet.addModule(options.url)
    return new ScoreMusic(context, destination, options)
  }

  private constructor(context: BaseAudioContext, destination: AudioNode, options: ScoreOptions) {
    this.episodes = new Episodes(options.seed + 1, FADE_OUT)
    this.random = new SeededRandom(options.seed + 3)
    this.lead = Math.max(LEAD, options.lead)
    this.opening = options.opening ?? true
    this.conductor = new Conductor(this, options.seed + 7)
    const gain = (value: number) => {
      const g = context.createGain()
      g.gain.value = value
      return g
    }
    this.node = new AudioWorkletNode(context, PROCESSOR, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: { seed: options.seed, master: MASTER },
    })
    this.node.port.onmessage = (event: MessageEvent<EngineStats>) => {
      const s = event.data
      this.debug.units = s.units
      this.debug.peakUnits = Math.max(this.debug.peakUnits, s.peakUnits)
      this.debug.voices = s.voices
      this.debug.late = s.late
      this.debug.stolen = s.stolen
      this.debug.dropped = s.dropped
    }
    this.out = gain(0)
    const glue = context.createDynamicsCompressor()
    glue.ratio.value = 2
    glue.threshold.value = -18
    glue.knee.value = 6
    glue.attack.value = 0.03
    glue.release.value = 0.3
    this.out.connect(glue)
    this.gate = new Gate<AudioNode>(glue, destination, options.sleepy)
    this.scene = gain(1)
    this.scene.connect(this.out)
    this.tone = context.createBiquadFilter()
    this.tone.type = 'lowpass'
    this.tone.frequency.value = 7000
    this.tone.Q.value = 0.5
    this.tone.connect(this.scene)
    const bus = gain(1)
    this.node.connect(bus)
    bus.connect(this.tone)
    // The valley echo of the old score: one delay fed back through a low-pass.
    const delay = context.createDelay(1)
    delay.delayTime.value = 0.43
    const echoTone = context.createBiquadFilter()
    echoTone.type = 'lowpass'
    echoTone.frequency.value = 1700
    const feedback = gain(0.32)
    const wet = gain(0.12)
    bus.connect(delay).connect(echoTone).connect(wet).connect(this.tone)
    echoTone.connect(feedback).connect(delay)
  }

  /** A rail click of the ridden coach's leading axle at audio time `at`: riding downbeats land on these. */
  railClick(at: number): void {
    this.lastClick = at
  }

  /**
   * A journal entry was just earned: a postcard gives Cartolina, an animal
   * Allegra. During music it lands softly on the next beat; in a silence it
   * plays alone and starts no episode.
   */
  stinger(kind: 'postcard' | 'animal'): void {
    if (this.target <= 0) return
    const playing = this.conductor.playing
    const at = playing ? this.conductor.nextBeat(this.now + this.lead) : this.now + this.lead
    this.conductor.stinger(kind === 'postcard' ? 'cartolina' : 'allegra', at, playing)
    this.awakeUntil = Math.max(this.awakeUntil, at + 5)
    this.debug.stingers++
    this.flush()
  }

  set(now: number, input: MusicInputs): void {
    this.now = now
    const t = input.dayTime
    const day = daylight(t)
    const storm = clamp01(input.storm)
    const rain = clamp01(input.rain)
    const golden = clamp01(smooth(0.55, 0.65, t) * (1 - smooth(0.76, 0.84, t)) + (t <= 1 ? 1 - smooth(0.03, 0.14, t) : 0))
    const mood = storm > 0.5 ? 'storm' : day < 0.4 ? 'night' : golden > 0.5 ? 'golden' : 'day'
    const level = (0.8 + 0.2 * day) * (1 - 0.45 * storm)
    const low = 1 - smooth(5, 60, input.height)
    // The native score ducks to 0.75 when riding but adds a loud Ländler layer; this lighter rhythm layer needs less ducking for the same level.
    const duck = input.ride ? 0.95 : 1 - 0.55 * low
    const w = regionWeights(input.chainage, this.weights)
    let region = 0
    for (let k = 1; k < w.length; k++) if (w[k]! > w[region]!) region = k
    const regionKey: Key = w[0]! + w[1]! >= 0.5 ? 'D' : 'G'
    const waltz = taiswaldConcert(input.summer, input.fair, input.clockHour, input.taiswald)
    const chorale = sundayChorale(input.sunday, storm, input.clockHour, input.piazza)
    const concertLevel = Math.max(waltz, chorale)
    const concert: Concert = concertLevel <= 0 ? 'none' : waltz >= chorale ? 'waltz' : 'chorale'
    const conductor = this.conductor
    const d = this.debug
    const episodes = this.episodes
    const riding = input.ride && input.trainSpeed >= RHYTHM_SPEED
    const bar = riding ? this.barLength(input.trainSpeed) : 0
    const sparse = Math.max(1 - day, storm)
    const begin = (at: number, piece: Piece, seconds: number, key: Key, extra: { repeat?: number } = {}) => {
      const bridge = key === 'G' && piece !== 'porta' && piece !== 'girotondo' && piece !== 'corale' && now - this.lastInD < BRIDGE_WITHIN
      const planned = conductor.begin(at, piece, seconds, { key, snow: input.snow > 0.5, warmth: descentWarmth(input.elevation), bridge, ridingBar: bar, repeat: extra.repeat ?? 0 })
      this.setRoom(now, ROOM[piece])
      d.phrases++
      return planned
    }

    if (input.volume > 0 && !this.started) {
      this.started = true
      episodes.begin(now, 5)
    }
    if (input.volume > 0 && this.started) {
      if (concert !== this.concert) {
        this.concert = concert
        conductor.cut(now + this.lead, false)
        this.concertRepeat = 0
        this.concertNext = now + 1.5
      }
      if (concert !== 'none') {
        if (!conductor.playing && now + this.lead >= this.concertNext) {
          const piece: Piece = concert === 'waltz' ? 'god' : 'corale'
          const end = begin(Math.max(now + this.lead, this.concertNext), piece, 120, piece === 'god' ? 'D' : 'G', { repeat: this.concertRepeat++ })
          this.concertNext = end - 2 + (piece === 'corale' ? this.random.range(8, 14) : 1)
        }
      } else if (!this.paluDone && input.palu < PALU_VIEW && input.height < 1500) {
        this.paluDone = true
        this.startCue('palu', now, begin)
      } else if (!this.spiralDone && input.spiral < SPIRAL_VIEW && input.height < 800) {
        this.spiralDone = true
        this.startCue('spiral', now, begin)
      } else if (episodes.update(now, sparse, w[1]!) && episodes.playing) {
        this.cue = 'none'
        const key = regionKey
        const piece: Piece =
          mood === 'storm'
            ? 'temporale'
            : mood === 'night'
              ? 'stailas'
              : rain > 0.3
                ? 'plovgia'
                : episodes.count === 1 && this.opening
                  ? 'chanzun'
                  : region === 0 && mood === 'golden'
                    ? 'golden'
                    : REGION_PIECE[REGIONS[region]!]
        const at = now + 1.5
        const planned = begin(at, piece, episodes.end - at - FADE_OUT, key)
        episodes.end = planned - 2 + FADE_OUT
      }
    }
    // The episode lasts as long as its music: longer when the music runs over, shorter when it finished early at a station.
    if (concert === 'none' && episodes.playing && this.cue === 'none') episodes.end = conductor.playing ? Math.max(episodes.end, conductor.plannedEnd - 2 + FADE_OUT) : Math.min(episodes.end, Math.max(now, conductor.plannedEnd - 2) + FADE_OUT)
    if (conductor.playing && conductor.key === 'D') this.lastInD = now

    // A train drawing into a station: the music finishes before the platform.
    if (riding && input.stationDistance < 600 && input.stationDistance > 50) conductor.finishBy(now + (input.stationDistance - 50) / Math.max(1, input.trainSpeed))

    const envelope = concert !== 'none' ? 0 : episodes.envelope(now)
    const piece = conductor.piece
    const target = input.volume * level * duck * PIECE_LEVEL[piece] * (input.ride ? (RIDE_LEVEL[piece] ?? 1) : 1)
    this.target = target
    d.mood = mood
    d.region = REGIONS[region]!
    d.key = conductor.playing || envelope > 0 ? conductor.key : regionKey
    d.duck = duck
    d.target = target
    d.bar = bar
    d.envelope = envelope
    d.episode = episodes.playing ? 'music' : 'silence'
    d.episodes = episodes.count
    d.concert = concert
    d.cue = this.cue
    d.piece = conductor.playing || envelope > 0 || concert !== 'none' ? conductor.name : ''
    d.cell = conductor.cellName
    d.chords = conductor.chords
    d.cadences = conductor.cadences

    const heard = concert !== 'none' ? concertLevel : envelope > 0 || now < this.awakeUntil ? 1 : 0
    if (!this.gate.set(now, heard > 0 ? target : 0)) {
      this.flush()
      return
    }
    this.out.gain.setTargetAtTime(target, now, 0.8)
    const enclosed = clamp01(input.enclosed)
    // Leaving a tunnel, the pad swells for a few seconds.
    if (this.wasEnclosed > 0.7 && enclosed < 0.3) this.swellUntil = now + 4
    if (enclosed > 0.7 || enclosed < 0.3) this.wasEnclosed = enclosed
    const swell = now < this.swellUntil ? 1 + 0.7 * Math.sin((Math.PI * (this.swellUntil - now)) / 4) : 1
    const concertGain = concert === 'waltz' ? 0.7 : 0.9
    this.scene.gain.setTargetAtTime(stationFade(input.stationDistance) * (concert !== 'none' ? concertGain * concertLevel : 1), now, 0.4)
    // The tunnel's 500 Hz and the water's 350 Hz; rain darkens, and a distant concert loses its top.
    let cutoff = 7000 * (1 - 0.45 * rain) * (concert !== 'none' ? 0.35 : 1)
    cutoff = cutoff ** (1 - enclosed) * 500 ** enclosed
    if (input.underwater) cutoff = 350
    this.tone.frequency.setTargetAtTime(cutoff, now, 0.3)
    // Under water only the pad is heard. In a tunnel the melodies finish their notes and wait.
    const open = input.underwater ? 0 : 1
    const fade = concert !== 'none' || now < this.awakeUntil ? 1 : envelope
    this.setBus(now, Bus.Soloists, open * fade)
    this.setBus(now, Bus.Accompaniment, open * fade)
    this.setBus(now, Bus.Percussion, open * fade)
    // The native score's drone carried on in tunnels and under water louder than this pad does.
    const held = input.underwater ? 2.1 : 1 + enclosed
    this.setBus(now, Bus.Pads, swell * fade * held)

    // Nothing is scheduled while the music is off, so switching it on starts fresh.
    if (input.volume > 0 && conductor.playing) {
      const rhythm = mood === 'night' ? 0.6 : rain > 0.3 ? 0.7 : 1
      conductor.update({ now, lead: this.lead, ridingBar: bar, downbeat: (at, b) => this.downbeat(at, b), rhythm, quiet: enclosed > 0.7 || input.underwater })
    }
    this.flush()
  }

  /** One of the two one-time cues: whatever plays fades, and the cue takes a whole episode. */
  private startCue(cue: 'palu' | 'spiral', now: number, begin: (at: number, piece: Piece, seconds: number, key: Key) => number): void {
    this.conductor.cut(now + this.lead, false)
    this.cue = cue
    const at = now + 1.5
    const planned = begin(at, cue === 'palu' ? 'porta' : 'girotondo', 60, cue === 'palu' ? 'D' : 'G')
    this.episodes.force(now, planned - 2 + FADE_OUT - now)
  }

  /** Bar length for the ridden train at `speed`, a whole number of joint periods. */
  private barLength(speed: number): number {
    const { bar, multiple } = ridingBar(speed, this.barMultiple)
    this.barMultiple = multiple
    this.clickPeriod = JOINT_SPACING / speed
    return bar
  }

  /** `at` moved onto the next rail-click grid point, when clicks are being heard. */
  private downbeat(at: number, bar: number): number {
    if (this.lastClick < 0 || this.clickPeriod <= 0 || Math.abs(at - this.lastClick) > 4 + bar) return at
    const grid = Math.min(bar, this.clickPeriod)
    return this.lastClick + Math.ceil((at - this.lastClick) / grid - 1e-6) * grid
  }

  private setRoom(now: number, room: Room): void {
    if (room === this.room) return
    this.room = room
    const o = this.reserve()
    this.batch[o + R_TIME] = now
    this.batch[o + R_INST] = C_REVERB
    this.batch[o + R_HZ] = room
  }

  private setBus(now: number, bus: number, level: number): void {
    if (Math.abs(this.busLevels[bus]! - level) < 0.005) return
    this.busLevels[bus] = level
    const o = this.reserve()
    this.batch[o + R_TIME] = now
    this.batch[o + R_INST] = C_BUS
    this.batch[o + R_HZ] = bus
    this.batch[o + R_VEL] = level
    this.batch[o + R_DUR] = 0.3
  }

  note(time: number, inst: number, hz: number, velocity: number, duration: number, flags: number, pan: number, part: number, phrase: number, vibDepth: number, vibRate: number, vibOnset: number, glide: number): void {
    const o = this.reserve()
    const b = this.batch
    b[o + R_TIME] = time
    b[o + R_INST] = inst
    b[o + R_HZ] = hz
    b[o + R_VEL] = velocity
    b[o + R_DUR] = duration
    b[o + R_FLAGS] = flags
    b[o + R_PAN] = pan
    b[o + R_PART] = part
    b[o + R_PHRASE] = phrase
    b[o + R_VIB_DEPTH] = vibDepth
    b[o + R_VIB_RATE] = vibRate
    b[o + R_VIB_ONSET] = vibOnset
    b[o + R_GLIDE] = glide
    const k = (this.logged++ % 4096) * 3
    this.log[k] = time
    this.log[k + 1] = inst
    this.log[k + 2] = hz
    this.debug.notes++
  }

  hush(time: number, mask: number, fade: number): void {
    const o = this.reserve()
    this.batch[o + R_TIME] = time
    this.batch[o + R_INST] = C_HUSH
    this.batch[o + R_HZ] = mask
    this.batch[o + R_DUR] = fade
  }

  private reserve(): number {
    if (this.batched === BATCH) this.flush()
    const o = this.batched * RECORD
    this.batch.fill(0, o, o + RECORD)
    this.batch[o + R_PART] = -1
    this.batched++
    return o
  }

  private flush(): void {
    if (this.batched === 0) return
    const batch = this.batch.slice(0, this.batched * RECORD)
    this.node.port.postMessage(batch, [batch.buffer])
    this.batched = 0
  }

  get awake(): boolean {
    return this.gate.awake
  }

  dispose(): void {
    this.node.port.onmessage = null
    this.node.disconnect()
    this.out.disconnect()
  }
}
