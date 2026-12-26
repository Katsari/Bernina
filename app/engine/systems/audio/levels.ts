// Apart from `train-voice.ts` so the Node audio test can import them without DOM types.

export const TRAIN_LEVEL = 0.8

export function tractionGains(speed: number, effort: number, out: TractionGains = { motor: 0, inverter: 0 }): TractionGains {
  const moving = speed > 0.2 ? 1 : 0
  const running = Math.min(speed / 9.7, 1.5)
  out.motor = moving * (0.007 + 0.025 * effort)
  // The inverter is heard most pulling away, and fades as the train reaches line speed.
  out.inverter = 0.01 * effort * Math.max(0, 1 - 0.6 * running) * moving
  return out
}

export interface TractionGains {
  motor: number
  inverter: number
}

/** Faint, so a squeal reads as a brief accent under the rolling noise. */
export const SQUEAL_PEAK = 0.0225

/**
 * Gain of the music after its own volume, before the limiter: at the slider's
 * 100 % the music sits a few dB over wind, water and rain, as a game
 * soundtrack does.
 */
export const MUSIC_LEVEL = 1.5

/**
 * The limiter every sound passes last, threshold in dBFS. The browser adds
 * makeup gain from the threshold and ratio, so changing them changes every level.
 */
export const LIMITER = { threshold: -10, knee: 4, ratio: 20, attack: 0.003, release: 0.25 } as const
