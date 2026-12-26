// A rock tube rings: a dense, dark tail of about two seconds, its highs dying first,
// as the walls of a single-track tunnel return them. The impulse is made here, no file.

const TAIL_S = 2.2
/** Seconds for the tail to fall by 60 dB. */
const DECAY_S = 1.8
/** Seconds over which the tail's highs fade faster than its lows. */
const DARKEN_S = 0.35
const WET = 0.6

function impulse(context: BaseAudioContext): AudioBuffer {
  const rate = context.sampleRate
  const length = Math.round(TAIL_S * rate)
  const buffer = context.createBuffer(2, length, rate)
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel)
    let low = 0
    for (let i = 0; i < length; i++) {
      const t = i / rate
      const white = Math.random() * 2 - 1
      // A one-pole low-pass that closes with time keeps the late tail dark.
      const k = Math.exp(-t / DARKEN_S) * 0.85 + 0.08
      low += (white - low) * k
      data[i] = low * Math.pow(10, (-3 * t) / DECAY_S)
    }
  }
  return buffer
}

/** One reverb for every sound that rings in a tunnel; each sends to `input` by how deep it is in one. */
export class TunnelReverb {
  readonly input: GainNode
  private readonly convolver: ConvolverNode
  private readonly wet: GainNode

  constructor(context: AudioContext, destination: AudioNode) {
    this.input = context.createGain()
    this.convolver = context.createConvolver()
    this.convolver.buffer = impulse(context)
    this.wet = context.createGain()
    this.wet.gain.value = WET
    this.input.connect(this.convolver).connect(this.wet).connect(destination)
  }

  dispose(): void {
    this.input.disconnect()
    this.wet.disconnect()
  }
}
