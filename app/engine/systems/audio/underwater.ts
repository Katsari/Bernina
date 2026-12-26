/**
 * Under water every sound but the music goes through a low-pass, a soft low
 * rumble of moving water comes in, and a splash marks going in and coming out.
 */
import type { NoiseBuffers } from './noise'

/** Hz. Above water nothing is cut; under it only the low body of a sound gets through. */
export const MUFFLE_OPEN = 20000
export const MUFFLE_UNDER = 420
/** Seconds of the filter's and the rumble's ease, so crossing the surface is a quick blend, not a click. */
const EASE = 0.12
const RUMBLE_GAIN = 0.05
const SPLASH_IN = 0.3
const SPLASH_OUT = 0.14

export class UnderwaterSound {
  /** Every effect runs through this before the master's photo fade. */
  readonly input: BiquadFilterNode
  private readonly rumble: GainNode
  private readonly splashBus: GainNode
  private under = false

  constructor(
    private readonly context: AudioContext,
    private readonly buffers: NoiseBuffers,
    out: AudioNode,
  ) {
    const muffle = context.createBiquadFilter()
    muffle.type = 'lowpass'
    muffle.frequency.value = MUFFLE_OPEN
    muffle.Q.value = 0.7
    muffle.connect(out)
    this.input = muffle

    const source = context.createBufferSource()
    source.buffer = buffers.brown
    source.loop = true
    const low = context.createBiquadFilter()
    low.type = 'lowpass'
    low.frequency.value = 260
    const rumble = context.createGain()
    rumble.gain.value = 0
    source.connect(low)
    low.connect(rumble)
    rumble.connect(out)
    source.start()
    this.rumble = rumble

    this.splashBus = context.createGain()
    this.splashBus.connect(out)
  }

  /** Call on the audio tick. */
  set(under: boolean, now: number): void {
    if (under === this.under) return
    this.under = under
    this.input.frequency.setTargetAtTime(under ? MUFFLE_UNDER : MUFFLE_OPEN, now, EASE)
    this.rumble.gain.setTargetAtTime(under ? RUMBLE_GAIN : 0, now, EASE * 2)
    this.splash(now, under)
  }

  /** A burst of filtered noise: a deep plunge going in, a light spill of drops coming out. */
  private splash(now: number, going: boolean): void {
    const context = this.context
    const source = context.createBufferSource()
    source.buffer = going ? this.buffers.white : this.buffers.drops
    const band = context.createBiquadFilter()
    band.type = 'bandpass'
    band.frequency.value = going ? 900 : 2600
    band.Q.value = 0.8
    const gain = context.createGain()
    const peak = going ? SPLASH_IN : SPLASH_OUT
    const length = going ? 0.9 : 1.6
    gain.gain.setValueAtTime(0, now)
    gain.gain.linearRampToValueAtTime(peak, now + 0.02)
    gain.gain.setTargetAtTime(0, now + 0.05, length / 4)
    if (going) band.frequency.setTargetAtTime(300, now + 0.05, 0.15)
    source.connect(band)
    band.connect(gain)
    gain.connect(this.splashBus)
    source.start(now, Math.random() * 1.5)
    source.stop(now + length)
    source.onended = () => {
      source.disconnect()
      band.disconnect()
      gain.disconnect()
    }
  }

  get muffled(): boolean {
    return this.under
  }
}
