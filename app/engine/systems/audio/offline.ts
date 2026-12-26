// Renders the music into an OfflineAudioContext, for listening and for the tests. Only
// the scripts load it, bundled on its own in a headless browser; the game never does.
import { Ambience, type AmbienceInputs } from './ambience'
import { LIMITER, MUSIC_LEVEL } from './levels'
import { Music } from './music'
import { makeNoiseBuffers } from './noise'
import { defaultMusicInputs, JOINT_SPACING, RHYTHM_SPEED, type MusicInputs } from './score'
import { TrainVoice } from './train-voice'

export interface OfflineSpec {
  seconds: number
  sampleRate?: number
  seed?: number
  sleepy?: boolean
  /** Inputs from each time on, in seconds, applied in order over the defaults. */
  keys: { at: number; inputs: Partial<MusicInputs> }[]
  /** Return 16-bit mono PCM as base64: the music has no panning. */
  pcm?: boolean
  /** Options for the worklet score: `opening` false skips the song that opens a session. */
  score?: { opening?: boolean }
  /**
   * Plays the game's other sounds too, at the default effects volume: the
   * ambience from `ambience` over inputs taken from the music's, and the
   * ridden coach while riding.
   */
  mix?: { effects: number; ambience: Partial<AmbienceInputs> }
}

export interface OfflineResult {
  sampleRate: number
  /** Exceptions thrown while ticking the music. */
  errors: string[]
  peak: number
  nan: number
  /** RMS of each half second, mixed to mono. */
  windows: number[]
  /** Largest change in slope from one sample to the next, per 50 ms: a click shows as a spike. */
  steps: number[]
  oscillatorsMax: number
  oscillatorsMade: number
  /** Once a second: the music's debug state. */
  trace: Record<string, unknown>[]
  /** Time, voice and frequency of every note played. */
  notes: number[]
  pcm?: string
  /** Wall-clock milliseconds the render took, ticks included. */
  renderMs: number
  /** Integrated loudness in LUFS (ITU-R BS.1770) of the music alone before the limiter, and of everything after it. */
  loudness: { music: number; mix: number }
  /** RMS of the music alone for each half second. */
  musicWindows: number[]
}

type MusicLike = {
  set(now: number, input: MusicInputs): void
  railClick?(at: number): void
  debug: Record<string, unknown>
  log?: Float64Array
}
type MusicMaker = new (context: BaseAudioContext, destination: AudioNode, sleepy?: boolean, lead?: number, seed?: number) => MusicLike
/** Builds a music that needs to load first, such as the worklet score. */
export type MusicCreator = (context: BaseAudioContext, destination: AudioNode, sleepy: boolean, lead: number, seed: number, score: { opening?: boolean }) => Promise<MusicLike>

/** Ticks the music every 2048 frames, about 20 Hz as in the game, with the game's limiter after it. */
export async function renderMusic(spec: OfflineSpec, Maker: MusicMaker = Music, create?: MusicCreator): Promise<OfflineResult> {
  const rate = spec.sampleRate ?? 44100
  const frames = Math.round(spec.seconds * rate)
  // Channels 0 and 1 are the output after the limiter, 2 and 3 the music alone before it.
  const context = new OfflineAudioContext(4, frames, rate)
  context.destination.channelCount = 4
  context.destination.channelInterpretation = 'discrete'
  const merger = context.createChannelMerger(4)
  merger.connect(context.destination)
  let alive = 0
  let most = 0
  let made = 0
  const makeOscillator = context.createOscillator.bind(context)
  context.createOscillator = () => {
    const o = makeOscillator()
    made++
    const start = o.start.bind(o)
    const stop = o.stop.bind(o)
    let running = false
    o.start = (when?: number) => {
      running = true
      most = Math.max(most, ++alive)
      start(when)
    }
    o.stop = (when?: number) => {
      if (running) alive--
      running = false
      stop(when)
    }
    return o
  }
  const limiter = context.createDynamicsCompressor()
  limiter.threshold.value = LIMITER.threshold
  limiter.knee.value = LIMITER.knee
  limiter.ratio.value = LIMITER.ratio
  limiter.attack.value = LIMITER.attack
  limiter.release.value = LIMITER.release
  const heard = context.createChannelSplitter(2)
  limiter.connect(heard)
  heard.connect(merger, 0, 0)
  heard.connect(merger, 1, 1)
  const hush = context.createGain()
  hush.connect(limiter)
  const musicBus = context.createGain()
  musicBus.gain.value = MUSIC_LEVEL
  musicBus.connect(hush)
  const alone = context.createChannelSplitter(2)
  musicBus.connect(alone)
  alone.connect(merger, 0, 2)
  alone.connect(merger, 1, 3)
  const music = create ? await create(context, musicBus, spec.sleepy ?? false, 0.1, spec.seed ?? 1, spec.score ?? {}) : new Maker(context, musicBus, spec.sleepy ?? false, 0.1, spec.seed)
  const mix = spec.mix ? gameMix(context, hush, spec.mix) : null
  const input = defaultMusicInputs()
  const trace: Record<string, unknown>[] = []
  const tick = 2048 / rate
  let key = 0
  let nextClick = -1
  let lastSecond = -1
  const errors: string[] = []
  const step = (now: number) => {
    while (key < spec.keys.length && spec.keys[key]!.at <= now) Object.assign(input, spec.keys[key++]!.inputs)
    if (input.ride && input.trainSpeed >= RHYTHM_SPEED && music.railClick) {
      const period = JOINT_SPACING / input.trainSpeed
      if (nextClick < now) nextClick = now + 0.08
      while (nextClick < now + 0.1) {
        music.railClick(nextClick)
        mix?.coach.click(nextClick, 1)
        nextClick += period
      }
    } else nextClick = -1
    music.set(now, input)
    mix?.set(now, input)
    const second = Math.floor(now)
    if (second !== lastSecond) {
      lastSecond = second
      trace.push({ t: now, ...music.debug, reduction: limiter.reduction })
    }
  }
  for (let k = 1; k * tick < spec.seconds - tick; k++) {
    const at = k * tick
    void context.suspend(at).then(() => {
      try {
        step(at)
      } catch (error) {
        errors.push(`${at.toFixed(2)} s: ${String(error)}`)
      }
      void context.resume()
    })
  }
  step(0)
  const began = performance.now()
  const buffer = await context.startRendering()
  const renderMs = performance.now() - began
  const windowFrames = Math.round(rate / 2)
  const left = buffer.getChannelData(0)
  const right = buffer.getChannelData(1)
  const musicLeft = buffer.getChannelData(2)
  const musicRight = buffer.getChannelData(3)
  const loudness = { music: integratedLoudness([musicLeft, musicRight], rate), mix: integratedLoudness([left, right], rate) }
  const musicWindows: number[] = []
  for (let from = 0; from + windowFrames <= frames; from += windowFrames) {
    let s = 0
    for (let i = from; i < from + windowFrames; i++) {
      const m = (musicLeft[i]! + musicRight[i]!) / 2
      s += m * m
    }
    musicWindows.push(Math.sqrt(s / windowFrames))
  }

  let peak = 0
  let nan = 0
  const windows: number[] = []
  let sum = 0
  const steps: number[] = []
  const blockFrames = Math.round(rate / 20)
  let jerk = 0
  let p1 = 0
  let p2 = 0
  for (let i = 0; i < frames; i++) {
    const l = left[i]!
    const r = right[i]!
    if (!Number.isFinite(l) || !Number.isFinite(r)) {
      nan++
      continue
    }
    peak = Math.max(peak, Math.abs(l), Math.abs(r))
    const m = (l + r) / 2
    sum += m * m
    if ((i + 1) % windowFrames === 0) {
      windows.push(Math.sqrt(sum / windowFrames))
      sum = 0
    }
    if (i > 1) jerk = Math.max(jerk, Math.abs(m - 2 * p1 + p2))
    if ((i + 1) % blockFrames === 0) {
      steps.push(jerk)
      jerk = 0
    }
    p2 = p1
    p1 = m
  }

  const notes: number[] = []
  const log = music.log
  if (log) for (let k = 0; k < log.length; k += 3) if (log[k + 2]! > 0) notes.push(log[k]!, log[k + 1]!, log[k + 2]!)

  let pcm: string | undefined
  if (spec.pcm) {
    const ints = new Int16Array(frames)
    for (let i = 0; i < frames; i++) ints[i] = Math.max(-32768, Math.min(32767, Math.round(((left[i] || 0) + (right[i] || 0)) * 16383.5)))
    const bytes = new Uint8Array(ints.buffer)
    let text = ''
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    pcm = btoa(text)
  }
  return { sampleRate: rate, errors, peak, nan, windows, steps, oscillatorsMax: most, oscillatorsMade: made, trace, notes, pcm, renderMs, loudness, musicWindows }
}

/** The ambience and a ridden coach, through the effects gain, as the game wires them. */
function gameMix(context: BaseAudioContext, destination: AudioNode, spec: NonNullable<OfflineSpec['mix']>) {
  const effects = context.createGain()
  effects.gain.value = spec.effects
  effects.connect(destination)
  const buffers = makeNoiseBuffers(context)
  // Both take an AudioContext only for its node factories, which an offline context has too.
  const ambience = new Ambience(context as AudioContext, buffers, effects)
  const coach = new TrainVoice(context as AudioContext, buffers, effects, context.createGain(), context.createGain())
  const heard: AmbienceInputs = { speed: 0, height: 0, altitude: 0, dayTime: 0, rain: 0, wind: 0.3, storm: 0, snow: 0, gust: 0, forest: 0.4, river: 1000, shore: 1000, overLake: false, waterPan: 0, fall: 0, fallPan: 0, hum: 0, humPan: 0, ...spec.ambience }
  const params = { speed: 0, effort: 0.3, braking: 0, squeal: 0, gain: 0, cutoff: 18000, doppler: 1, pan: 0, interior: true, enclosed: 0, ring: 0 }
  return {
    coach,
    set(now: number, input: MusicInputs & { speed?: number }) {
      const wave = 0.5 + 0.5 * (0.6 * Math.sin(now * 0.37) + 0.4 * Math.sin(now * 1.13 + 2))
      heard.speed = input.ride ? input.trainSpeed : (input.speed ?? 0)
      heard.height = input.height
      heard.altitude = input.elevation
      heard.dayTime = input.dayTime
      heard.rain = input.rain
      heard.storm = input.storm
      heard.snow = input.snow
      heard.gust = wave * wave
      ambience.set(now, heard)
      params.speed = input.trainSpeed
      params.gain = input.ride ? 1 : 0
      params.enclosed = input.enclosed
      coach.set(now, params)
    },
  }
}

/** Integrated loudness of one to two channels in LUFS: K-weighted, 400 ms blocks, absolute and relative gates. */
export function integratedLoudness(channels: Float32Array[], rate: number): number {
  const shelf = (() => {
    const K = Math.tan((Math.PI * 1681.974450955533) / rate)
    const Q = 0.7071752369554196
    const Vh = 10 ** (3.999843853973347 / 20)
    const Vb = Vh ** 0.4996667741545416
    const a0 = 1 + K / Q + K * K
    return { b: [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0], a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] }
  })()
  const highPass = (() => {
    const K = Math.tan((Math.PI * 38.13547087602444) / rate)
    const Q = 0.5003270373238773
    const a0 = 1 + K / Q + K * K
    return { b: [1, -2, 1], a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] }
  })()
  const step = Math.round(rate * 0.1)
  const blocks = Math.floor(channels[0]!.length / step)
  const power = new Float64Array(blocks)
  for (const x of channels) {
    let [x1, x2, y1, y2, z1, z2] = [0, 0, 0, 0, 0, 0]
    for (let i = 0; i < blocks * step; i++) {
      const v = x[i]!
      const y = shelf.b[0]! * v + shelf.b[1]! * x1 + shelf.b[2]! * x2 - shelf.a[0]! * y1 - shelf.a[1]! * y2
      x2 = x1
      x1 = v
      const z = highPass.b[0]! * y + highPass.b[1]! * y1 + highPass.b[2]! * y2 - highPass.a[0]! * z1 - highPass.a[1]! * z2
      y2 = y1
      y1 = y
      z2 = z1
      z1 = z
      const block = Math.floor(i / step)
      power[block] = power[block]! + z * z
    }
  }
  const gated: number[] = []
  for (let k = 3; k < blocks; k++) {
    const p = (power[k]! + power[k - 1]! + power[k - 2]! + power[k - 3]!) / (4 * step)
    if (-0.691 + 10 * Math.log10(p) > -70) gated.push(p)
  }
  if (!gated.length) return -Infinity
  const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length
  const relative = -0.691 + 10 * Math.log10(mean(gated)) - 10
  const kept = gated.filter((p) => -0.691 + 10 * Math.log10(p) > relative)
  return -0.691 + 10 * Math.log10(mean(kept))
}
