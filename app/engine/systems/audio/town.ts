// A village heard from its middle: the murmur of people and a fountain, placed where
// the houses stand thickest. The sources come from the real building footprints.
import { Gate } from './gate'
import type { NoiseBuffers } from './noise'
import { smooth } from './random'

const MURMUR_LEVEL = 0.05
const FOUNTAIN_LEVEL = 0.018

export interface TownHeard {
  /** 0 to 1 from the distance and the village's size. */
  gain: number
  pan: number
  distance: number
}

export class TownVoice {
  readonly heard: TownHeard = { gain: 0, pan: 0, distance: Infinity }
  private readonly output: GainNode
  private readonly panner: StereoPannerNode
  private readonly murmur: GainNode
  private readonly voices: GainNode[] = []
  private readonly fountain: GainNode
  private readonly gate: Gate
  private readonly sources: AudioScheduledSourceNode[] = []

  constructor(context: AudioContext, buffers: NoiseBuffers, destination: AudioNode, sleepy = false) {
    const gain = (value = 0) => {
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
    const loop = (buffer: AudioBuffer) => {
      const s = context.createBufferSource()
      s.buffer = buffer
      s.loop = true
      s.start(0, Math.random() * buffer.duration)
      this.sources.push(s)
      return s
    }
    this.output = gain()
    this.panner = context.createStereoPanner()
    this.output.connect(this.panner)
    this.gate = new Gate<AudioNode>(this.panner, destination, sleepy)

    // Voices from afar: speech's first formants, each band rising and falling on its own.
    this.murmur = gain()
    this.murmur.connect(this.output)
    const brown = loop(buffers.brown)
    const white = loop(buffers.white)
    for (const [source, centre, q] of [[brown, 420, 1.1], [white, 950, 2.2], [white, 1700, 3]] as const) {
      const voice = gain()
      source.connect(filter('bandpass', centre, q)).connect(voice).connect(this.murmur)
      this.voices.push(voice)
    }

    this.fountain = gain()
    this.fountain.connect(this.output)
    white.connect(filter('bandpass', 3200, 0.8)).connect(gain(0.6)).connect(this.fountain)
    brown.connect(filter('bandpass', 700, 0.9)).connect(gain(1.4)).connect(this.fountain)
  }

  /** `dayTime` 0 dawn to 1 night, `rain` 0 to 1.5: the square empties at night and in the rain. */
  set(now: number, heard: TownHeard, dayTime: number, rain: number): void {
    const h = this.heard
    h.gain = heard.gain
    h.pan = heard.pan
    h.distance = heard.distance
    if (!this.gate.set(now, heard.gain)) return
    this.output.gain.setTargetAtTime(heard.gain, now, 0.3)
    this.panner.pan.setTargetAtTime(heard.pan, now, 0.3)
    const day = smooth(0.02, 0.1, dayTime) * (1 - smooth(0.78, 0.9, dayTime))
    const out = (0.25 + 0.75 * day) * (1 - 0.6 * Math.min(1, rain))
    this.murmur.gain.setTargetAtTime(MURMUR_LEVEL * out, now, 1)
    // About twice a second per band, so the murmur rises and falls like talk, not like a hiss.
    for (const voice of this.voices) if (Math.random() < 0.1) voice.gain.setTargetAtTime(0.3 + 0.7 * Math.random(), now, 0.4)
    this.fountain.gain.setTargetAtTime(FOUNTAIN_LEVEL, now, 1)
  }

  get awake(): boolean {
    return this.gate.awake
  }

  dispose(): void {
    for (const s of this.sources) s.stop()
    this.panner.disconnect()
  }
}
