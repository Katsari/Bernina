/**
 * Motes in the air round the flown eagle: seeds and insects in summer,
 * snowflakes in winter, drizzle in rain. Each is fixed in the world inside
 * a cube that moves with the eye, wrapping from one face to the opposite,
 * so the air reads as still while the eagle rushes through it; each is
 * drawn as a thin ribbon stretched along how fast it passes the eye, and
 * fades near the cube's faces and right at the eye. Drawn additively in the
 * overlay after the temporal resolve (`render/passes/motes.ts`).
 */
import { AdditiveBlending, Color, DoubleSide, MeshBasicNodeMaterial, Vector3, Vector4, type UniformNode } from 'three/webgpu'
import { abs, attribute, cross, float, fract, length, max, mix, normalize, positionGeometry, select, smoothstep, step, uniform, varying, vec3 } from 'three/tsl'
import type { MaterialHandle } from './handle'

/** Per mote: its place in the cube (xyz, 0 to 1) and a random number (w) that picks its kind and size. */
export const MOTE_SEED = 'aSeed'

export interface MoteHandle extends MaterialHandle<MeshBasicNodeMaterial> {
  /** The eye, world metres. */
  eye: UniformNode<'vec3', Vector3>
  /** Metres along each edge of the cube of motes. */
  span: UniformNode<'float', number>
  /** Metres the air has carried every mote so far: wind, rising seeds, falling snow and rain. */
  drift: UniformNode<'vec3', Vector3>
  /** How far a mote moves past the eye in one exposure, world metres: the stretch of its ribbon. */
  streak: UniformNode<'vec3', Vector3>
  /** Radians one screen pixel spans. */
  pixel: UniformNode<'float', number>
  /** 0 to 1, how strongly the motes show. */
  strength: UniformNode<'float', number>
  /** Shares of seeds and insects (x), snowflakes (y) and drizzle (z). */
  kinds: UniformNode<'vec4', Vector4>
  /** The light on the motes, linear. */
  light: UniformNode<'color', Color>
}

/** Radius of each kind, metres: a seed's fluff, an insect, a snowflake, a drizzle drop. */
const SEED_SIZE = 0.006
const INSECT_SIZE = 0.004
const SNOW_SIZE = 0.005
const RAIN_SIZE = 0.0012
/** Share of summer motes that are insects. */
const INSECTS = 0.3

export function createMoteMaterial(): MoteHandle {
  const material = new MeshBasicNodeMaterial()
  material.name = 'motes'
  material.transparent = true
  // Written so the overlay's composite can hide a mote behind the scene's surface.
  material.depthWrite = true
  material.blending = AdditiveBlending
  material.side = DoubleSide
  material.fog = false
  const eye = uniform(new Vector3())
  const span = uniform(36)
  const drift = uniform(new Vector3())
  const streak = uniform(new Vector3())
  const pixel = uniform(0.001)
  const strength = uniform(0)
  const kinds = uniform(new Vector4(1, 0, 0, 0))
  const light = uniform(new Color(1, 1, 1))
  const seed = attribute<'vec4'>(MOTE_SEED, 'vec4')
  const along = positionGeometry.x
  const side = positionGeometry.y
  // Where the mote is now in the cube round the eye, -0.5 to 0.5 on each axis.
  const inCube = fract(seed.xyz.mul(span).add(drift).sub(eye).div(span)).sub(0.5)
  const point = eye.add(inCube.mul(span))
  const toEye = eye.sub(point)
  const dist = length(toEye)
  const summer = kinds.x
  const snow = kinds.y
  const rain = kinds.z
  const insect = step(seed.w, INSECTS).mul(summer)
  const size = mix(mix(mix(float(SEED_SIZE), float(INSECT_SIZE), insect), float(SNOW_SIZE), snow), float(RAIN_SIZE), rain)
  // At least a drawn pixel across either side, so a far mote fades instead of breaking into dots.
  const width = max(size, dist.mul(pixel).mul(1.1))
  const stretch = length(streak)
  const direction = select(stretch.greaterThan(1e-4), streak.div(max(stretch, 1e-4)), vec3(0, 1, 0))
  const length2 = max(stretch, width.mul(2))
  const centre = point.add(direction.mul(along.sub(0.5).mul(length2)))
  const acrossRaw = cross(direction, toEye)
  const across = select(length(acrossRaw).greaterThan(1e-5), normalize(acrossRaw), normalize(cross(direction, vec3(0.3, 0.1, 0.9))))
  material.positionNode = centre.add(across.mul(side.mul(width)))
  const edge = float(1).sub(smoothstep(0.36, 0.5, max(abs(inCube.x), max(abs(inCube.y), abs(inCube.z)))))
  const near = smoothstep(0.6, 2, dist)
  // A long streak spreads the same light over more of the screen.
  const spread = width.mul(2).div(max(length2, width.mul(2)))
  const bright = mix(mix(mix(float(0.9), float(0.45), insect), float(1), snow), float(0.5), rain)
  const vAlpha = varying(strength.mul(edge).mul(near).mul(spread.mul(0.7).add(0.3)).mul(bright))
  const vSide = varying(side)
  const tint = mix(mix(mix(vec3(1, 0.97, 0.9), vec3(0.75, 0.62, 0.38), insect), vec3(1, 1, 1), snow), vec3(0.78, 0.83, 0.88), rain)
  material.colorNode = tint.mul(light)
  material.opacityNode = vAlpha.mul(float(1).sub(vSide.mul(vSide)))
  return { material, eye, span, drift, streak, pixel, strength, kinds, light, dispose: () => material.dispose() }
}
