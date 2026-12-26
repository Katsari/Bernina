/**
 * Every code-made plant group, its variants and their detail, and the one
 * float texture the plant shader reads them from by vertex number, so one
 * draw holds every variant of a group.
 */
import { broadleaf, BROADLEAF_VARIANTS } from './broadleaves'
import { isBentPine, larch, spruce, stonePine } from './conifers'
import { VERTEX_FLOATS, type PlantShape } from './kit'
import { FLOWER_VARIANTS, flower, TUFT_VARIANTS, tuft } from './meadow'
import { shrub, SHRUB_VARIANTS } from './shrubs'

export { BROADLEAF_KINDS, BROADLEAF_VARIANTS, broadleafKind, type BroadleafKind } from './broadleaves'
export { SHRUB_KINDS, SHRUB_VARIANTS, shrubKind, type ShrubKind } from './shrubs'
export { FLOWER_SPECIES, FLOWER_VARIANTS, TUFT_VARIANTS, flowerLook, flowerSpecies, type FlowerSpecies } from './meadow'
export { isBentPine }

/** The first four match `SPECIES` in `foliage/placement.ts`; the `near` groups are the detailed versions drawn near the camera. */
export const TREE_GROUPS = ['spruce', 'larch', 'stonepine', 'broadleaf', 'shrub', 'shrubnear', 'sprucenear', 'larchnear', 'stonepinenear', 'broadleafnear', 'tuft', 'flowers'] as const
export type TreeGroup = (typeof TREE_GROUPS)[number]
export const BROADLEAF_GROUP = 3
export const SHRUB_GROUP = 4
export const SHRUB_NEAR_GROUP = 5
/** The detailed version of species `s` is group `TREE_NEAR_GROUP + s`. */
export const TREE_NEAR_GROUP = 6
export const TUFT_GROUP = 10
export const FLOWER_GROUP = 11

/** Placement kinds use the full range; the shader folds a kind onto the variants built. */
export const TREE_VARIANTS = 16

/**
 * Most triangles one variant of a group may have: every variant of a group
 * costs its largest variant's count, and the near band's trees are the
 * foliage's largest share of the scene pass.
 */
export const TRIANGLE_LIMITS: Record<TreeGroup, number> = {
  spruce: 320, larch: 230, stonepine: 320, broadleaf: 330, shrub: 110, shrubnear: 460,
  sprucenear: 2600, larchnear: 1950, stonepinenear: 2200, broadleafnear: 1850, tuft: 56, flowers: 44,
}

export function variantCount(group: TreeGroup): number {
  if (group === 'shrub' || group === 'shrubnear') return SHRUB_VARIANTS
  if (group === 'broadleaf' || group === 'broadleafnear') return BROADLEAF_VARIANTS
  if (group === 'tuft') return TUFT_VARIANTS
  if (group === 'flowers') return FLOWER_VARIANTS
  return TREE_VARIANTS
}

/** Variants a placement kind is folded over; equal to the variants built. */
export function kindVariants(group: TreeGroup): number {
  return variantCount(group)
}

function buildOne(group: TreeGroup, variant: number): PlantShape {
  switch (group) {
    case 'spruce': return spruce(variant, { near: false })
    case 'sprucenear': return spruce(variant, { near: true })
    case 'larch': return larch(variant, { near: false })
    case 'larchnear': return larch(variant, { near: true })
    case 'stonepine': return stonePine(variant, { near: false })
    case 'stonepinenear': return stonePine(variant, { near: true })
    case 'broadleaf': return broadleaf(variant, { near: false })
    case 'broadleafnear': return broadleaf(variant, { near: true })
    case 'shrub': return shrub(variant, false)
    case 'shrubnear': return shrub(variant, true)
    case 'tuft': return tuft(variant)
    case 'flowers': return flower(variant)
  }
}

const built = new Map<TreeGroup, PlantShape[]>()

/** Every variant of a group, built on first use and kept. */
export function treeShapes(group: TreeGroup): PlantShape[] {
  let shapes = built.get(group)
  if (!shapes) {
    shapes = Array.from({ length: variantCount(group) }, (_, v) => buildOne(group, v))
    built.set(group, shapes)
  }
  return shapes
}

export interface PackedGroup {
  /** First texel of variant 0. */
  first: number
  /** Vertices per variant, padded to the largest variant. */
  vertices: number
  variants: number
}

export interface PackedTrees {
  data: Float32Array
  width: number
  height: number
  groups: PackedGroup[]
}

/** Texture width in texels. A power of two keeps the shader's row maths exact. */
export const PACK_WIDTH = 1024
export const TEXELS_PER_VERTEX = 4

/** Colour as the square root of r, g, b in 8 bits each, `r + 256 g + 65536 b`, so dark greens do not band; exact in a float. */
export function packColour(r: number, g: number, b: number): number {
  const byte = (c: number) => Math.round(Math.sqrt(Math.min(1, Math.max(0, c))) * 255)
  return byte(r) + 256 * byte(g) + 65536 * byte(b)
}

/** `surface + 4 snow + 8 pick + 512 pattern`, exact in a float. */
export function packFlags(surface: number, snow: number, pick: number, pattern: number): number {
  return surface + 4 * snow + 8 * pick + 512 * pattern
}

/**
 * Four texels per vertex for the shader to read by vertex number:
 * position and colour; normal and flags; u, v, sway and light; the foliage
 * mass's centre and radius (`plants/kit.ts`).
 * Short variants are padded with zero-area triangles.
 */
export function packTrees(groups: PlantShape[][]): PackedTrees {
  const layout: PackedGroup[] = []
  let texels = 0
  for (const shapes of groups) {
    const vertices = Math.max(...shapes.map((s) => s.triangles * 3))
    layout.push({ first: texels, vertices, variants: shapes.length })
    texels += vertices * shapes.length * TEXELS_PER_VERTEX
  }
  const height = Math.ceil(texels / PACK_WIDTH)
  const data = new Float32Array(PACK_WIDTH * height * 4)
  groups.forEach((shapes, g) => {
    const { first, vertices } = layout[g]!
    shapes.forEach((shape, v) => {
      const count = shape.triangles * 3
      for (let i = 0; i < count; i++) {
        const o = (first + (v * vertices + i) * TEXELS_PER_VERTEX) * 4
        const s = i * VERTEX_FLOATS
        data.set(shape.data.subarray(s, s + VERTEX_FLOATS), o)
        data[o + 3] = packColour(shape.colours[i * 3]!, shape.colours[i * 3 + 1]!, shape.colours[i * 3 + 2]!)
        data[o + 7] = packFlags(shape.flags[i * 4]!, shape.flags[i * 4 + 1]!, shape.flags[i * 4 + 2]!, shape.flags[i * 4 + 3]!)
      }
    })
  })
  return { data, width: PACK_WIDTH, height, groups: layout }
}

