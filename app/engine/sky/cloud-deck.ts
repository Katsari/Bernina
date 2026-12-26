/**
 * The grey deck of overcast, rain, snow and storm skies: a sheet of cloud
 * at the layer's base, carved from the cloud noise at three scales that
 * drift with the wind, and painted in a few flat values
 * (`lighting/painted-clouds.ts` draws it behind the painted sprites).
 * Fair weather has none. No three.js, so Node tests check it.
 */
import { AIR_LOOK } from '../painterly/look/air'
import { CLOUD_NOISE_SIZE } from './cloud-noise'
import type { CloudLayerParams } from './cloud-layer'
import { noiseAt } from './painted-clouds'

const look = AIR_LOOK.clouds

/**
 * Metres across one tile of each of the deck's noise scales, the noise
 * channel it reads, its share of the sum, and that channel's mean over the
 * cube, which stands in for the scale where it is too fine for a pixel.
 * Each tile divides `DRIFT_WRAP` (`weather/wind.ts`).
 */
export const DECK_SCALES = [
  { tile: 10_240, channel: 0, weight: 0.55, mean: 0.678 },
  { tile: 2_560, channel: 1, weight: 0.3, mean: 0.479 },
  { tile: 640, channel: 2, weight: 0.15, mean: 0.481 },
] as const

export interface CloudDeckWeather {
  /** 0.22 clear, 1 overcast and every wet weather. */
  cloud: number
  rain: number
  snow: number
  /** 1 in a storm. */
  gust: number
}

export interface CloudDeck {
  /** Share of the sky the deck closes, 0 none. */
  cover: number
  /** Noise value above which the deck is cloud, so that `cover` of it is. */
  threshold: number
  /** 0 a pale deck to 1 the dark grey of a rain deck. */
  darkness: number
  /** Spread of the deck's values, 1 overcast; under 1 more even, over 1 heavier. */
  contrast: number
  /** World Y of the deck, metres. */
  baseY: number
  /** Noise value above which the deck is painted as its dark undersides. */
  darkFrom: number
  /** 0 to 1: how far the deck is a storm's, with towering flanks, soft heavy masses and a deep shadow. */
  storm: number
}

export function newCloudDeck(): CloudDeck {
  return { cover: 0, threshold: 1, darkness: 0, contrast: 1, baseY: 0, darkFrom: 1, storm: 0 }
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t

/** The deck's noise at drifted point (x, z), 0 to 1, as the shader reads it. */
export function deckNoiseAt(noise: Uint8Array, x: number, z: number, evolve: number): number {
  let sum = 0
  for (const scale of DECK_SCALES) sum += noiseAt(noise, x / scale.tile, (evolve * 0.25) / scale.tile, z / scale.tile, scale.channel) * scale.weight
  return sum
}

/** Sorted deck noise over one tile of the largest scale, so a cover can be turned into a threshold. */
export function deckNoiseQuantiles(noise: Uint8Array): Float32Array {
  const n = CLOUD_NOISE_SIZE * 2
  const tile = DECK_SCALES[0].tile
  const values = new Float32Array(n * n)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) values[j * n + i] = deckNoiseAt(noise, ((i + 0.5) / n) * tile, ((j + 0.5) / n) * tile, 0)
  return values.sort()
}

/** The noise value that `cover` of the deck lies above. */
export function thresholdFor(quantiles: Float32Array, cover: number): number {
  if (cover <= 0) return 1
  const at = Math.min(Math.max(Math.round((1 - cover) * (quantiles.length - 1)), 0), quantiles.length - 1)
  return quantiles[at]!
}

/**
 * The deck for a weather, blended as the weather blends; `layer` is the
 * cloud layer of the same moment (`cloudLayerFor`). Rewrites `out`.
 */
export function cloudDeckFor(weather: CloudDeckWeather, layer: CloudLayerParams, quantiles: Float32Array, out: CloudDeck): CloudDeck {
  const closing = smoothstep(0.55, 1, weather.cloud)
  const wet = Math.min(weather.rain, 1)
  const snow = Math.min(weather.snow, 1)
  const storm = Math.min(weather.gust, 1)
  out.cover = closing * mix(mix(mix(look.deckCover, look.deckCoverRain, wet), look.deckCoverSnow, snow), look.deckCoverStorm, storm)
  out.threshold = thresholdFor(quantiles, out.cover)
  out.darkness = layer.gloom
  out.contrast = mix(mix(mix(1, look.deckContrastRain, wet), look.deckContrastSnow, snow), look.deckContrastStorm, storm)
  out.baseY = layer.baseY - look.deckSnowDrop * snow
  out.darkFrom = thresholdFor(quantiles, mix(look.deckDarkShare, look.deckDarkShareStorm, storm))
  out.storm = storm * closing
  return out
}
