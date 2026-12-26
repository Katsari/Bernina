/**
 * The meadow's own plants, drawn as scatter from 45 m out, past the near
 * grass blades: the kit's painted grass tufts, and the flowers of the
 * Engadin and Valposchiavo meadows by species, each a painted dab of its
 * real colour at its real height (sources in
 * `assets/reference/vegetation/SPECIES.md`).
 */
import { palette } from '../../palette'
import { PATTERN, PlantMesh, SURFACE, direction, finishShape, linear, random, scale, tint, unit, type Pattern, type PlantShape, type Vec } from './kit'
import { MEADOW_KIT, MEADOW_MEANS } from '../painted-kit'

export const TUFT_VARIANTS = 8

/** Flower species, `variant % FLOWER_SPECIES.length`; `foliage/placement.ts` picks them by meadow type. */
export const FLOWER_SPECIES = [
  'arnica', 'buttercup', 'daisy', 'harebell', 'bistort', 'redclover', 'gentian', 'forgetmenot', 'yarrow', 'cottongrass', 'campion', 'knapweed',
] as const
export type FlowerSpecies = (typeof FLOWER_SPECIES)[number]
export const FLOWER_VARIANTS = FLOWER_SPECIES.length * 2

export function flowerSpecies(variant: number): FlowerSpecies {
  return FLOWER_SPECIES[variant % FLOWER_SPECIES.length]!
}

interface Bloom {
  /** Metres, stem length range. */
  height: [number, number]
  heads: [number, number]
  /** Head radius, metres. */
  size: number
  colour: number
  pattern: Pattern
  /** Leaves at the foot: count and length in metres. */
  leaves: [number, number]
  /** Heads face up (discs) or out (bells, spikes). */
  facing: 'up' | 'out'
}

const BLOOMS: Record<FlowerSpecies, Bloom> = {
  arnica: { height: [0.25, 0.45], heads: [1, 2], size: 0.035, colour: palette.arnica, pattern: PATTERN.ray, leaves: [3, 0.1], facing: 'up' },
  buttercup: { height: [0.3, 0.55], heads: [2, 4], size: 0.013, colour: palette.buttercup, pattern: PATTERN.ray, leaves: [3, 0.08], facing: 'up' },
  daisy: { height: [0.3, 0.5], heads: [1, 2], size: 0.025, colour: palette.daisy, pattern: PATTERN.ray, leaves: [3, 0.07], facing: 'up' },
  harebell: { height: [0.2, 0.35], heads: [2, 3], size: 0.015, colour: palette.harebell, pattern: PATTERN.bell, leaves: [2, 0.06], facing: 'out' },
  bistort: { height: [0.35, 0.55], heads: [1, 1], size: 0.03, colour: palette.bistort, pattern: PATTERN.spike, leaves: [2, 0.14], facing: 'out' },
  redclover: { height: [0.15, 0.3], heads: [1, 2], size: 0.014, colour: palette.redClover, pattern: PATTERN.spike, leaves: [4, 0.05], facing: 'out' },
  gentian: { height: [0.05, 0.1], heads: [1, 1], size: 0.022, colour: palette.gentian, pattern: PATTERN.bell, leaves: [4, 0.04], facing: 'up' },
  forgetmenot: { height: [0.1, 0.2], heads: [2, 3], size: 0.018, colour: palette.forgetMeNot, pattern: PATTERN.umbel, leaves: [3, 0.05], facing: 'up' },
  yarrow: { height: [0.3, 0.5], heads: [1, 1], size: 0.035, colour: palette.yarrow, pattern: PATTERN.umbel, leaves: [3, 0.1], facing: 'up' },
  cottongrass: { height: [0.25, 0.4], heads: [1, 3], size: 0.02, colour: palette.cottonGrass, pattern: PATTERN.umbel, leaves: [3, 0.2], facing: 'out' },
  campion: { height: [0.25, 0.45], heads: [2, 3], size: 0.013, colour: palette.campion, pattern: PATTERN.ray, leaves: [2, 0.07], facing: 'out' },
  knapweed: { height: [0.35, 0.6], heads: [1, 3], size: 0.02, colour: palette.knapweed, pattern: PATTERN.spike, leaves: [2, 0.1], facing: 'up' },
}

/** Each species' head colour (sRGB hex) and the pattern its head is cut to, for the near grass's flowers too. */
export function flowerLook(species: FlowerSpecies): { colour: number; pattern: Pattern } {
  const bloom = BLOOMS[species]
  return { colour: bloom.colour, pattern: bloom.pattern }
}

const LEAF = linear(palette.grassBlade)

/**
 * A grass tuft: two of the kit's painted tufts on upright cards that turn
 * to face the viewer, 0.3 to 0.6 m at scale 1, one a little behind and
 * beside the other.
 */
export function tuft(variant: number): PlantShape {
  const r = random(0x44f1 + variant * 977)
  const mesh = new PlantMesh(0x1b3 + variant)
  const [first, count] = MEADOW_KIT.tufts
  for (let k = 0; k < 2; k++) {
    const H = (0.3 + r() * 0.3) * (k === 0 ? 1 : 0.8)
    const yaw = r() * Math.PI * 2
    const centre: Vec = [Math.cos(yaw) * 0.08 * k, H / 2 - 0.02, Math.sin(yaw) * 0.08 * k]
    mesh.clumpCard(centre, H / 2, [0, 1, 0], LEAF, SURFACE.leaves, 0, { sway: 0.8, light: 0.85 + 0.15 * r() }, first + ((variant * 2 + k) % count))
  }
  return finishShape(mesh, `tuft-${variant}`, 'tuft', variant)
}

/** The kit's flower dab nearest a species' colour, in linear RGB. */
function dabFor(colour: Vec): number {
  const [first, count] = MEADOW_KIT.flowers
  let best = first
  let bestD = Infinity
  for (let layer = first; layer < first + count; layer++) {
    const m = MEADOW_MEANS[layer]!
    const d = Math.hypot(m[0] - colour[0], m[1] - colour[1], m[2] - colour[2])
    if (d < bestD) {
      bestD = d
      best = layer
    }
  }
  return best
}

/**
 * A flowering plant: a small painted tuft at its foot and thin stems, each
 * carrying a painted flower dab of the species' colour, a little larger
 * than life so it reads as one daub of paint.
 */
export function flower(variant: number): PlantShape {
  const species = flowerSpecies(variant)
  const bloom = BLOOMS[species]
  const r = random(0x2e99 + variant * 1543)
  const mesh = new PlantMesh(0x5c1 + variant)
  const [first, count] = MEADOW_KIT.tufts
  const foot = 0.12 + r() * 0.08
  mesh.clumpCard([0, foot / 2 - 0.02, 0], foot / 2, [0, 1, 0], LEAF, SURFACE.leaves, 0, { sway: 0.6, light: 0.9 }, first + (variant % count))
  const heads = bloom.heads[0] + Math.floor(r() * (bloom.heads[1] - bloom.heads[0] + 1))
  const colour = linear(bloom.colour)
  const dab = dabFor(colour)
  for (let h = 0; h < heads; h++) {
    const yaw = r() * Math.PI * 2
    const tall = Math.max(bloom.height[0] + r() * (bloom.height[1] - bloom.height[0]), foot * 0.9)
    const top: Vec = scale(direction(yaw, Math.PI / 2 - (0.05 + r() * 0.2) * (h > 0 ? 1.8 : 1)), tall)
    const side = unit([-Math.sin(yaw), 0, Math.cos(yaw)])
    mesh.ribbon([[0, -0.02, 0], scale(top, 0.5), top], [0.0025, 0.002, 0.0018], [side, side, side], [[0, 1, 0], [0, 1, 0], [0, 1, 0]],
      tint(LEAF, 0.85), SURFACE.leaves, PATTERN.blade, [{ sway: 0, light: 0.5 }, { sway: 0.6, light: 0.9 }, { sway: 1, light: 1 }])
    mesh.clumpCard(top, Math.max(bloom.size * 2, 0.04), [0, 1, 0], colour, SURFACE.petals, 0, { sway: 1, light: 1 }, dab)
  }
  return finishShape(mesh, `${species}-${variant}`, 'flowers', variant)
}
