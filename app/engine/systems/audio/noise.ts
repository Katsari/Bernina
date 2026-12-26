// Looped, so a layer is a filter on a running source and costs no JavaScript per frame.

/** Long enough that the loop is not heard. */
const NOISE_SECONDS = 3
const PATTER_SECONDS = 2.5

export interface NoiseBuffers {
  white: AudioBuffer
  /** Mono: the train voices are panned as one point. */
  whiteMono: AudioBuffer
  brown: AudioBuffer
  pink: AudioBuffer
  drops: AudioBuffer
}

export function makeNoiseBuffers(context: BaseAudioContext): NoiseBuffers {
  const rate = context.sampleRate
  const length = Math.floor(rate * NOISE_SECONDS)
  const white = context.createBuffer(2, length, rate)
  for (let c = 0; c < 2; c++) {
    const data = white.getChannelData(c)
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1
  }
  const whiteMono = context.createBuffer(1, length, rate)
  whiteMono.copyToChannel(white.getChannelData(0), 0)

  const brown = context.createBuffer(1, length, rate)
  const b = brown.getChannelData(0)
  let last = 0
  for (let i = 0; i < length; i++) {
    // A leaky integrator keeps brown noise from drifting off to DC.
    last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02
    b[i] = last * 3.5
  }
  // The loop point would click if the two ends differ, so fade them together.
  const fade = Math.floor(rate * 0.05)
  for (let i = 0; i < fade; i++) {
    const k = i / fade
    b[i] = b[i]! * k + b[length - fade + i]! * (1 - k)
  }

  // Pink noise by Paul Kellet's filter: equal energy per octave, so rain
  // reads as a soft wash rather than the hiss white noise gives.
  const pink = context.createBuffer(2, length, rate)
  for (let c = 0; c < 2; c++) {
    const data = pink.getChannelData(c)
    let b0 = 0
    let b1 = 0
    let b2 = 0
    for (let i = 0; i < length; i++) {
      const w = Math.random() * 2 - 1
      b0 = 0.99765 * b0 + w * 0.099046
      b1 = 0.963 * b1 + w * 0.2965164
      b2 = 0.57 * b2 + w * 1.0526913
      data[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2
    }
  }

  return { white, whiteMono, brown, pink, drops: drops(context, 40) }
}

/** A pitched or sharp drop reads as rain on the listener's own head, which open-air rain is not. */
function drops(context: BaseAudioContext, perSecond: number): AudioBuffer {
  const rate = context.sampleRate
  const length = Math.floor(rate * PATTER_SECONDS)
  const buffer = context.createBuffer(2, length, rate)
  const left = buffer.getChannelData(0)
  const right = buffer.getChannelData(1)
  const count = Math.floor(perSecond * PATTER_SECONDS)
  const attack = rate * 0.002
  for (let d = 0; d < count; d++) {
    const start = Math.floor(Math.random() * length)
    const decay = 0.004 + Math.random() * 0.008
    const amplitude = 0.15 + Math.random() * Math.random() * 0.5
    const pan = Math.random()
    const gl = Math.sqrt(1 - pan) * amplitude
    const gr = Math.sqrt(pan) * amplitude
    const span = Math.floor(decay * 5 * rate)
    for (let i = 0; i < span; i++) {
      const envelope = Math.min(1, i / attack) * Math.exp(-i / rate / decay)
      const n = (Math.random() * 2 - 1) * envelope
      // Wraps round the end, so the loop has no gap.
      const k = (start + i) % length
      left[k] = left[k]! + n * gl
      right[k] = right[k]! + n * gr
    }
  }
  // Two passes of a one-pole low-pass near 2 kHz take the click off every tap.
  const a = Math.exp((-2 * Math.PI * 2000) / rate)
  for (const data of [left, right]) {
    for (let pass = 0; pass < 2; pass++) {
      let y = data[length - 1]!
      for (let i = 0; i < length; i++) {
        y = data[i]! + a * (y - data[i]!)
        data[i] = y
      }
    }
  }
  return buffer
}
