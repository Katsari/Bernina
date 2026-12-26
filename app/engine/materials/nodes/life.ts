/**
 * People, animals and birds as physically based node materials. Every draw
 * is one mesh with the identity matrix and an instanced geometry; each
 * instance carries its place, turn, pose and tint in the attributes named
 * in `LIFE_ATTRIBUTES`, and the rig (`lib/rig.ts`) bends the body before it
 * is turned and placed, so the shadow pass sees the same pose.
 */
import { Color, FrontSide, Vector3, type Node, type UniformNode } from 'three/webgpu'
import { GouacheMaterial } from './lib/gouache-light'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { attribute, cameraViewMatrix, cross, mix, normalize, positionGeometry, normalGeometry, select, uniformArray, varying, vec3, vec4 } from 'three/tsl'
import { palette } from '../../palette'
import type { MaterialHandle } from './handle'
import { humanRig, quadrupedRig, type RigInputs } from './lib/rig'
import { keepMotion } from './lib/motion'

type Float = Node<'float'>
type Vec3 = Node<'vec3'>
type Vec4 = Node<'vec4'>

/** The attributes the life draws read; the mesh builder writes the same names. */
export const LIFE_ATTRIBUTES = {
  /** Per vertex, vec4: chain, upper joint weight, lower joint weight, torso weight. */
  chain: 'rigChain',
  /** Per vertex, vec3: the upper joint, model metres. */
  jointA: 'rigJointA',
  /** Per vertex, vec4: the lower joint, model metres, and the foot's forward reach. */
  jointB: 'rigJointB',
  /** Per vertex, float: 0 the vertex colour alone, 1 times the instance colour, 2 the skin tone, 3 the hair colour. */
  tint: 'lifeTint',
  /** Per instance, vec4: world x, y, z in metres and the scale. */
  place: 'lifePlace',
  /** Per instance, vec4: the body's turn as a quaternion. */
  turn: 'lifeTurn',
  /** Per instance, vec4: gait phase, walk amount, head pitch and head yaw, radians. */
  pose: 'lifePose',
  /** Per instance, vec4: gait, tail swish, idle pose, clock offset in seconds. */
  pose2: 'lifePose2',
  /** Per instance, vec4: linear rgb of the instance colour, and skin tone times 8 plus hair colour. */
  colour: 'lifeColour',
} as const

export const SKIN_TONES = [palette.skinFair, palette.skinLight, palette.skinMedium, palette.skinTan, palette.skinDark] as const
export const HAIR_TONES = [palette.hairBlack, palette.hairDark, palette.hairBrown, palette.hairAuburn, palette.hairBlond, palette.hairGrey] as const
/** `LIFE_ATTRIBUTES.colour` w packs the skin tone times this plus the hair colour. */
export const TONE_STRIDE = 8

export type LifeRig = 'human' | 'quadruped' | 'none'
/** `instance`: the tint attribute mixes toward the instance colour. `people`: it picks the instance colour, skin or hair. */
export type LifeTint = 'none' | 'instance' | 'people'

export interface LifeMaterialOptions {
  rig: LifeRig
  tint: LifeTint
  /** Seconds the idle motions and tails run on; the system that owns the draws advances it. */
  clock: UniformNode<'float', number>
  name: string
}

/** Turns `v` by the unit quaternion `q`. */
function turn(q: Vec4, v: Vec3): Vec3 {
  const t = cross(q.xyz, v).mul(2)
  return v.add(t.mul(q.w)).add(cross(q.xyz, t))
}

function tones(list: readonly number[]) {
  return uniformArray<'vec3'>(list.map((hex) => {
    const c = new Color(hex)
    return new Vector3(c.r, c.g, c.b)
  }), 'vec3')
}

export function createLifeMaterial(frame: FrameUniforms, options: LifeMaterialOptions): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = options.name
  material.side = FrontSide

  const place = attribute<'vec4'>(LIFE_ATTRIBUTES.place, 'vec4')
  const quaternion = attribute<'vec4'>(LIFE_ATTRIBUTES.turn, 'vec4')
  const colour = attribute<'vec4'>(LIFE_ATTRIBUTES.colour, 'vec4')
  let body = { position: positionGeometry as Vec3, normal: normalGeometry as Vec3 }
  if (options.rig !== 'none') {
    const inputs: RigInputs = {
      chain: attribute<'vec4'>(LIFE_ATTRIBUTES.chain, 'vec4'),
      jointA: attribute<'vec3'>(LIFE_ATTRIBUTES.jointA, 'vec3'),
      jointB: attribute<'vec4'>(LIFE_ATTRIBUTES.jointB, 'vec4'),
      pose: attribute<'vec4'>(LIFE_ATTRIBUTES.pose, 'vec4'),
      pose2: attribute<'vec4'>(LIFE_ATTRIBUTES.pose2, 'vec4'),
      clock: options.clock,
    }
    body = options.rig === 'human' ? humanRig(positionGeometry, normalGeometry, inputs) : quadrupedRig(positionGeometry, normalGeometry, inputs)
  }
  material.positionNode = place.xyz.add(turn(quaternion, body.position.mul(place.w)))
  keepMotion(material)
  const worldNormal = varying(normalize(turn(quaternion, body.normal)))
  material.normalNode = normalize(cameraViewMatrix.mul(vec4(worldNormal, 0)).xyz)

  const vertexColour = attribute<'vec3'>('color', 'vec3')
  let tintColour: Vec3 = vec3(1, 1, 1)
  if (options.tint !== 'none') {
    const mode: Float = attribute<'float'>(LIFE_ATTRIBUTES.tint, 'float')
    if (options.tint === 'instance') tintColour = mix(vec3(1, 1, 1), colour.xyz, mode)
    else {
      const skinIndex = colour.w.div(TONE_STRIDE).floor()
      const hairIndex = colour.w.sub(skinIndex.mul(TONE_STRIDE))
      const skin = tones(SKIN_TONES).element(skinIndex.toInt())
      const hair = tones(HAIR_TONES).element(hairIndex.toInt())
      tintColour = select(mode.lessThan(0.5), vec3(1, 1, 1), select(mode.lessThan(1.5), colour.xyz, select(mode.lessThan(2.5), skin, hair)))
    }
  }
  material.colorNode = vec4(varying(vertexColour.mul(tintColour)), 1)
  return { material, dispose: () => material.dispose() }
}
