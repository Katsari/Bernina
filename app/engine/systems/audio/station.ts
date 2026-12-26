// A spoken announcement needs recordings, so a gong in the manner of the Swiss
// platform chime stands in for it. One voice serves both trains.
import { Gate } from './gate'
import type { Key } from './score'

/** Chime tube partials as multiples of the note, and their levels and decays in seconds. */
const PARTIALS = [1, 2.0, 3.01]
const PARTIAL_LEVEL = [1, 0.3, 0.12]
const PARTIAL_DECAY = [1.6, 0.9, 0.5]
/**
 * The gong rises through the music's key chord, fifth, root and third, so it
 * never clashes with the score: A4, D5, F sharp 5 in D and D5, G5, B5 in G,
 * in hertz. The arrival chime falls from the third to the root.
 */
const GONG: Record<Key, number[]> = { D: [440, 587.33, 739.99], G: [587.33, 783.99, 987.77] }
const ARRIVAL: Record<Key, number[]> = { D: [739.99, 587.33], G: [987.77, 783.99] }
const GONG_STEP = 0.75
const ARRIVAL_STEP = 0.5
const WHISTLE_PITCH = 2900
const NEAR = 30
const SILENT = 450
/** Seconds the last partial rings after a sound ends: five of its time constants. */
const RING_OUT = 3

export type StationSound = 'arrive' | 'gong' | 'whistle'

export function stationGain(distance: number): number {
  const fade = distance >= SILENT ? 0 : 1 - distance / SILENT
  return Math.min(1, NEAR / Math.max(distance, NEAR)) * fade * fade
}

export class StationVoice {
  private readonly output: GainNode
  private readonly panner: StereoPannerNode
  private readonly partials: OscillatorNode[] = []
  private readonly envelopes: GainNode[] = []
  private readonly whistle: OscillatorNode
  private readonly trill: OscillatorNode
  private readonly whistleEnvelope: GainNode
  /** Audio time the last sound ends, so a later one does not cut it short. */
  private busyUntil = 0
  private key: Key = 'D'
  private readonly gate: Gate

  /** With `sleepy`, the voice is cut off between sounds; see `Gate`. */
  constructor(context: AudioContext, destination: AudioNode, sleepy = false) {
    this.output = context.createGain()
    this.output.gain.value = 0
    this.panner = context.createStereoPanner()
    this.output.connect(this.panner)
    this.gate = new Gate<AudioNode>(this.panner, destination, sleepy)
    for (let p = 0; p < PARTIALS.length; p++) {
      const oscillator = context.createOscillator()
      oscillator.frequency.value = GONG.D[0]! * PARTIALS[p]!
      const envelope = context.createGain()
      envelope.gain.value = 0
      oscillator.connect(envelope).connect(this.output)
      oscillator.start()
      this.partials.push(oscillator)
      this.envelopes.push(envelope)
    }
    this.whistle = context.createOscillator()
    this.whistle.frequency.value = WHISTLE_PITCH
    this.trill = context.createOscillator()
    this.trill.frequency.value = 26
    const depth = context.createGain()
    depth.gain.value = 140
    this.trill.connect(depth).connect(this.whistle.frequency)
    this.whistleEnvelope = context.createGain()
    this.whistleEnvelope.gain.value = 0
    this.whistle.connect(this.whistleEnvelope).connect(this.output)
    this.whistle.start()
    this.trill.start()
  }

  /** The key of the music now, which the next chime is played in. */
  setKey(key: Key): void {
    this.key = key
  }

  place(now: number, gain: number, pan: number): void {
    if (!this.gate.set(now, now < this.busyUntil + RING_OUT ? gain : 0)) return
    this.output.gain.setTargetAtTime(gain, now, 0.1)
    this.panner.pan.setTargetAtTime(pan, now, 0.1)
  }

  /** Returns the time it starts. */
  play(sound: StationSound, at: number): number {
    const start = Math.max(at, this.busyUntil)
    this.gate.set(at, 1)
    if (sound === 'whistle') {
      const g = this.whistleEnvelope.gain
      g.cancelScheduledValues(start)
      g.setValueAtTime(0, start)
      g.linearRampToValueAtTime(0.09, start + 0.03)
      g.setValueAtTime(0.09, start + 0.55)
      g.linearRampToValueAtTime(0, start + 0.65)
      this.busyUntil = start + 0.8
      return start
    }
    const notes = (sound === 'gong' ? GONG : ARRIVAL)[this.key]
    const step = sound === 'gong' ? GONG_STEP : ARRIVAL_STEP
    for (let n = 0; n < notes.length; n++) {
      const t = start + n * step
      for (let p = 0; p < PARTIALS.length; p++) {
        const g = this.envelopes[p]!.gain
        // A quick fade before the retune, so the old note does not jump in pitch.
        g.cancelScheduledValues(t - 0.02)
        g.setTargetAtTime(0, t - 0.02, 0.005)
        this.partials[p]!.frequency.setValueAtTime(notes[n]! * PARTIALS[p]!, t)
        g.setTargetAtTime(0.11 * PARTIAL_LEVEL[p]!, t, 0.004)
        // The last note rings out; the others are cut by the next note.
        g.setTargetAtTime(0, t + 0.02, PARTIAL_DECAY[p]! / (n === notes.length - 1 ? 3 : 4))
      }
    }
    this.busyUntil = start + notes.length * step + 0.6
    return start
  }

  get awake(): boolean {
    return this.gate.awake
  }

  dispose(): void {
    for (const oscillator of [...this.partials, this.whistle, this.trill]) {
      oscillator.stop()
      oscillator.disconnect()
    }
    this.output.disconnect()
  }
}
