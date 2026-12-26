/**
 * What the foliage factories share: their inputs, the whole-plant sway in
 * the wind, snow on upward faces, the larch's and broadleaves' autumn
 * colours, and small colour and frame helpers. The meshes have the
 * identity matrix, so every position here is in world space.
 */
import { Color, type Node, type Side, type UniformNode, type Vector3 } from 'three/webgpu'
import { If, cameraViewMatrix, clamp, cos, dot, float, fract, max, mix, normalize, positionWorld, pow, select, sin, smoothstep, step, vec3, vec4 } from 'three/tsl'
import { palette } from '../../palette'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { InstanceFade, InstanceLife, InstancePages } from './lib/instances'
import { GUST_REACH, TREE_GUST_LEAN, windGust, windShow } from './lib/wind'
import { GouacheMaterial } from './lib/gouache-light'
import { SURFACES_LOOK } from '../../painterly/look/surfaces'
import { lookColours, lookNumbers } from './lib/look-uniforms'

const FOLIAGE = lookNumbers(SURFACES_LOOK.foliage)
const MASS = lookColours(SURFACES_LOOK.colours)

export type Float = Node<'float'>
export type Vec2 = Node<'vec2'>
export type Vec3 = Node<'vec3'>

export const TAU = Math.PI * 2

/** What every foliage factory reads. */
export interface FoliageDrawInputs {
  frame: FrameUniforms
  /** The viewer's position, world metres, written each frame by the system that owns it. */
  eye: UniformNode<'vec3', Vector3>
  /** The viewer's right and up, unit world vectors, written with `eye`. */
  eyeRight: UniformNode<'vec3', Vector3>
  eyeUp: UniformNode<'vec3', Vector3>
  pages: InstancePages
  fade: InstanceFade
  name: string
}

/** How a draw moves in the wind. */
export interface Motion {
  /** Height the bend is measured against, model metres. */
  height: number
  /** Sideways sway of the top at full wind, metres at scale 1. */
  sway: number
}

export function linear(hex: number): Vec3 {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

/** The ratio of one palette colour to another, so a seasonal tint keeps a model's own light and dark. */
export function over(hex: number, base: number): Vec3 {
  const c = new Color(hex)
  const a = new Color(base)
  return vec3(c.r / a.r, c.g / a.g, c.b / a.b)
}

export function luma(c: Vec3): Float {
  return dot(c, vec3(0.3, 0.59, 0.11))
}

/** Turns `v` about world Y by `yaw` radians: +x toward -z. */
export function yawTurn(v: Vec3, yaw: Float): Vec3 {
  const c = cos(yaw)
  const s = sin(yaw)
  return vec3(c.mul(v.x).add(s.mul(v.z)), v.y, s.negate().mul(v.x).add(c.mul(v.z)))
}

/** A world-space normal as the view-space normal the lighting reads. */
export function toView(normal: Vec3): Vec3 {
  return normalize(cameraViewMatrix.mul(vec4(normal, 0)).xyz)
}

/** The gust over `base`, 0 where the instance is hidden or so far that its lean is under a pixel. */
export function gustAt(frame: FrameUniforms, life: InstanceLife, base: Vec3): Float {
  const gust = float(0).toVar()
  If(frame.windStrength.greaterThan(0).and(life.shown.greaterThan(0)).and(life.distance.lessThan(GUST_REACH)), () => {
    gust.assign(windGust(frame, base.xz))
  })
  return gust
}

/** The sideways sway of a point `bendAt` up the model, in world metres at scale 1. */
export function swayOf(frame: FrameUniforms, life: InstanceLife, gust: Float, motion: Motion, bendAt: Float): Vec2 {
  const bend = pow(clamp(bendAt.div(motion.height), 0, 1.5), 2)
  const phase = life.seed.mul(TAU)
  const t = frame.time
  const calm = windShow(frame.windStrength).mul(sin(t.mul(1.1).add(phase)).mul(0.65).add(sin(t.mul(2.7).add(phase.mul(3))).mul(0.35)))
  const gusty = windShow(gust).mul(sin(t.mul(1.9).add(phase)).mul(0.2).add(TREE_GUST_LEAN - 0.2))
  return frame.windDirection.mul(bend.mul(motion.sway).mul(calm.add(gusty)))
}

export function snowOn(frame: FrameUniforms, up: Float): Float {
  return frame.snowDust.mul(smoothstep(0.35, 0.85, up))
}

/**
 * Winter snow on a conifer crown, 0 to 1, by the crown's light normal's
 * up: the upper side of every mass and shelf white, the underside left
 * its dark green, as snowy firs are painted.
 */
export function winterCrownSnow(frame: FrameUniforms, up: Float): Float {
  return frame.season.y.mul(smoothstep(WINTER_SNOW_UP[0], WINTER_SNOW_UP[1], up)).mul(WINTER_SNOW_COVER)
}

/** The up of a crown's light normal over which winter snow sets in, and its most cover. */
export const WINTER_SNOW_UP = [0.52, 0.78] as const
export const WINTER_SNOW_COVER = 0.88
/** How dark winter needles under the snow fall, as a share of their own colour. */
export const WINTER_NEEDLE_DARK = 0.58

/** Snow lying on crowns, a warm white in the sun (`snowCap`). */
export function snowCap(): Vec3 {
  return MASS.snowCap
}
/** Share of a conifer's winter snow that bare branches and twigs hold. */
export const BARE_SNOW_SHARE = 0.6

/** A bare winter crown's twigs, keeping a little of their own light and dark, as `bareWinter` from afar. */
export function bareTwigs(c: Vec3): Vec3 {
  return MASS.bareWinter.mul(luma(c).div(max(luma(MASS.bareWinter), 1e-4)).mul(0.35).add(0.65))
}

/** Low larches turn late: a share of them keep some green while the rest are gold. */
export function larchLate(seed: Float, elevation: Float): Float {
  const low = float(1).sub(smoothstep(1500, 1850, elevation))
  return low.mul(step(0.6, fract(seed.mul(7.13).add(0.29)))).mul(fract(seed.mul(3.91)).mul(0.5).add(0.4))
}

/** Species whose leaves join the forest's painted masses. */
export type MassSpecies = 'spruce' | 'stonepine' | 'larch' | 'broadleaf' | 'shrub'

/**
 * Leaf colour `c` pulled toward the forest's painted masses, keeping its own
 * light and dark: spruce and stone pine a dark green (the pines darker), the
 * spruce at the lightness of its mass colour rather than its darker needles,
 * larch a lighter green turning gold in autumn (`autumn` 0 to 1, after its
 * late trees), broadleaves and shrubs left their own. Broad fields of value
 * a few hundred metres across break up a slope. `leaf` is 1 on needles and
 * leaves, 0 on bark.
 */
export function forestMass(frame: FrameUniforms, c: Vec3, species: MassSpecies, leaf: Float, autumn: Float): Vec3 {
  const tone = (target: Vec3) => target.mul(luma(c).div(max(luma(target), 1e-4)))
  let painted: Vec3 = c
  if (species === 'spruce') painted = mix(c, tone(MASS.conifer).mul(luma(MASS.conifer).div(luma(linear(palette.spruceNeedle)))), FOLIAGE.massPull)
  if (species === 'stonepine') painted = mix(c, tone(MASS.coniferDeep), FOLIAGE.massPull)
  if (species === 'larch') painted = mix(c, mix(tone(MASS.larchSummer), MASS.larchGold, autumn), max(FOLIAGE.massPull, autumn))
  const field = frame.noise.sample(positionWorld.xz.div(FOLIAGE.fieldMetres)).r.mul(2).sub(1)
  return mix(c, painted.mul(field.mul(FOLIAGE.fieldValue).add(1)), leaf)
}

export function broadleafLate(seed: Float, elevation: Float): Float {
  return fract(seed.mul(7.13).add(0.29)).mul(0.5).add(0.15).mul(float(1).sub(smoothstep(600, 1250, elevation)))
}

/** 0 chestnut, 1 birch, 2 ash, 3 hazel, 4 walnut (`foliage/plants/broadleaves.ts`). */
export function broadleafAutumn(kind: Float, seed: Float): Vec3 {
  const c = select(kind.lessThan(0.5), over(palette.chestnutAutumn, palette.chestnut),
    select(kind.lessThan(1.5), over(palette.birchAutumn, palette.birch),
      select(kind.lessThan(2.5), over(palette.ashAutumn, palette.ash),
        select(kind.lessThan(3.5), over(palette.hazelAutumn, palette.hazel), over(palette.walnutAutumn, palette.walnut)))))
  return c.mul(fract(seed.mul(17.3).add(0.2)).mul(0.28).add(0.86))
}

export function gouache(frame: FrameUniforms, name: string, side: Side): GouacheMaterial {
  const material = new GouacheMaterial(frame)
  material.name = name
  material.side = side
  return material
}

export { GUST_REACH, windShow }
