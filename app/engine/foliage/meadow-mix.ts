/**
 * Which flower grows where: the species mixes of the meadows along the
 * line, by meadow type (sources in `assets/reference/vegetation/SPECIES.md`).
 *
 * - Hay meadows of the valleys, up to about 1800 m: buttercup, ox-eye
 *   daisy, red clover, knapweed, yarrow, bistort, red campion, harebell.
 * - Pastures of the Bernina side, 1800 to 2300 m, on acid siliceous soil:
 *   arnica, bistort, mountain buttercup and hawkbit (drawn as buttercup),
 *   bearded bellflower (harebell), alpine clover, alpine forget-me-not,
 *   spring and trumpet gentians, alpine daisy.
 * - High turf above about 2300 m: gentians, forget-me-not, buttercups,
 *   arnica, bellflowers.
 * - Wet ground by lakes and streams: cotton grass, bistort, marsh buttercup.
 *
 * A slow noise picks the species, so flowers come in drifts of one kind, as
 * in a real meadow, blending where the drifts meet.
 */
import { FLOWER_SPECIES, type FlowerSpecies } from './plants'

type Mix = Partial<Record<FlowerSpecies, number>>

export const HAY_MIX: Mix = { buttercup: 0.2, daisy: 0.18, redclover: 0.14, knapweed: 0.12, yarrow: 0.1, bistort: 0.1, campion: 0.08, harebell: 0.08 }
export const PASTURE_MIX: Mix = { arnica: 0.16, bistort: 0.16, buttercup: 0.12, harebell: 0.12, redclover: 0.1, forgetmenot: 0.1, daisy: 0.08, gentian: 0.08, yarrow: 0.04, campion: 0.04 }
export const ALPINE_MIX: Mix = { gentian: 0.25, forgetmenot: 0.2, buttercup: 0.2, arnica: 0.1, harebell: 0.1, bistort: 0.1, daisy: 0.05 }
export const WET_MIX: Mix = { cottongrass: 0.5, bistort: 0.3, buttercup: 0.2 }

/** Metres above sea level where the hay meadows give way to pasture, and pasture to high turf. */
export const PASTURE_FROM = [1700, 1900] as const
export const ALPINE_FROM = [2200, 2400] as const

function smooth(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

const weights = new Float64Array(FLOWER_SPECIES.length)

/**
 * Index into `FLOWER_SPECIES` for a flower at `elevation` metres above sea
 * level; `wet` 0 to 1 near water; `u` 0 to 1 from the drift noise.
 */
export function flowerAt(elevation: number, wet: number, u: number): number {
  const pasture = smooth(PASTURE_FROM[0], PASTURE_FROM[1], elevation)
  const alpine = smooth(ALPINE_FROM[0], ALPINE_FROM[1], elevation)
  const shares: [Mix, number][] = [
    [HAY_MIX, (1 - pasture) * (1 - wet)],
    [PASTURE_MIX, pasture * (1 - alpine) * (1 - wet)],
    [ALPINE_MIX, alpine * (1 - wet)],
    [WET_MIX, wet],
  ]
  weights.fill(0)
  let total = 0
  for (const [mix, share] of shares) {
    if (share <= 0) continue
    FLOWER_SPECIES.forEach((species, k) => {
      const w = (mix[species] ?? 0) * share
      weights[k] = weights[k]! + w
      total += w
    })
  }
  let pick = Math.min(0.999999, Math.max(0, u)) * total
  for (let k = 0; k < weights.length; k++) {
    pick -= weights[k]!
    if (pick < 0) return k
  }
  return 0
}
