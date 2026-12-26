/**
 * The cable cars as gouache node materials: the station halls and pylons
 * (`statics`), the cabins (`cabins`) and the cabins' panes (`glass`).
 * `aCableFinish` says how much soft highlight a surface keeps and `aGlass`
 * marks panes (`cablecars/surfaces.ts`). Panes mirror the sky; halls are
 * concrete with glazed walls.
 *
 * The cabins never rebuild their geometry: `aCabinBone` picks one of the
 * matrices in `CableCarUniforms.bones`, which the system rewrites each frame,
 * so a body swings and its carriage tilts in the vertex shader. The mesh
 * sits at the world origin with an identity matrix.
 */
import { Color, Matrix4, type Node } from 'three/webgpu'
import { GouachePhysicalMaterial } from './lib/gouache-light'
import {
  Fn,
  abs,
  attribute,
  cameraPosition,
  clamp,
  dot,
  float,
  floor,
  length,
  mix,
  normalLocal,
  normalWorld,
  normalize,
  positionGeometry,
  positionView,
  positionWorld,
  pow,
  reflect,
  smoothstep,
  step,
  uniform,
  uniformArray,
  vec3,
  vec4,
} from 'three/tsl'
import { CABLE_BONE_ATTRIBUTE, CABLE_FINISH_ATTRIBUTE, CABLE_GLASS_ATTRIBUTE, FINISH, GLASS } from '../../cablecars/surfaces'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { palette } from '../../palette'
import type { MaterialHandle } from './handle'
import { perFrame } from './lib/per-frame'
import { skyMirror } from './lib/sky-mirror'
import { keepMotion } from './lib/motion'

function linear(hex: number): Node<'vec3'> {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

function isValue(value: Node<'float'>, target: number): Node<'float'> {
  return step(abs(value.sub(target)), 0.5)
}

/**
 * What the cabin materials share: `matrices`, cabin `i`'s body at `2 i` and
 * its carriage at `2 i + 1`, which the caller rewrites in place each frame,
 * and how near the interiors show through the glass.
 */
export function createCableCarUniforms(matrices: Matrix4[]) {
  return {
    bones: uniformArray<'mat4'>(matrices.length > 0 ? matrices : [new Matrix4()], 'mat4'),
    /** Metres within which a cabin's interior is drawn behind its glass; 0 for none. */
    interiorRange: perFrame(uniform(0)),
  }
}

export type CableCarUniforms = ReturnType<typeof createCableCarUniforms>

export type CableCarRole = 'statics' | 'cabins' | 'glass'

/** The soft highlight each finish keeps: paint and steel a little, concrete and rubber none. */
function glossOf(): Node<'float'> {
  const finish = floor(attribute<'float'>(CABLE_FINISH_ATTRIBUTE, 'float').add(0.5))
  let gloss: Node<'float'> = float(0.4)
  gloss = mix(gloss, float(0.5), isValue(finish, FINISH.steel))
  gloss = mix(gloss, float(0), isValue(finish, FINISH.concrete))
  gloss = mix(gloss, float(0.2), isValue(finish, FINISH.roof))
  gloss = mix(gloss, float(0), isValue(finish, FINISH.rubber))
  return gloss
}

/** The eye's view of this fragment: its mirror ray about the surface and the cosine to the eye. */
function viewOf(): { ray: Node<'vec3'>; facing: Node<'float'> } {
  const view = normalize(positionWorld.sub(cameraPosition))
  const normal = normalize(normalWorld)
  return { ray: reflect(view, normal), facing: clamp(dot(view.negate(), normal), 0, 1) }
}

/** Moves the cabin geometry by its bone, and its normal with it, for `material`. */
function onBones(material: GouachePhysicalMaterial, uniforms: CableCarUniforms): void {
  const bone = uniforms.bones.element(attribute<'float'>(CABLE_BONE_ATTRIBUTE, 'float').add(0.5).toInt())
  // The normal turns in the vertex stage as instancing and skinning turn theirs, so three's own lighting, shadow and AO normals all follow.
  material.positionNode = Fn(() => {
    normalLocal.assign(bone.mul(vec4(normalLocal, 0)).xyz)
    return bone.mul(vec4(positionGeometry, 1)).xyz
  })()
  keepMotion(material)
}

export function createCableCarMaterial(frame: FrameUniforms, uniforms: CableCarUniforms, role: CableCarRole): MaterialHandle<GouachePhysicalMaterial> {
  const material = new GouachePhysicalMaterial(frame)
  material.name = `cable-${role}`
  const base = attribute<'vec3'>('color', 'vec3')
  const glassKind = floor(attribute<'float'>(CABLE_GLASS_ATTRIBUTE, 'float').add(0.5))
  const pane = step(0.5, glassKind)
  const litInside = isValue(glassKind, GLASS.lit)
  const { ray, facing } = viewOf()
  const reflectShare = pow(float(1).sub(facing), 4).mul(0.9).add(0.1)
  const mirror = skyMirror(frame, ray)
  // At night a cabin's lamps light its panes warm from inside.
  const glow = linear(palette.litWindow).mul(frame.night.mul(0.5))

  if (role === 'glass') {
    onBones(material, uniforms)
    material.transparent = true
    material.depthWrite = false
    const range = uniforms.interiorRange
    // Near the camera the real interior stands behind the pane, so the pane only tints and reflects.
    const near = step(0.01, range).mul(float(1).sub(smoothstep(range.mul(0.75), range, length(positionView))))
    // Glazed on every side, a cabin is bright inside by day.
    const inside = base.mul(frame.skyHorizon.mul(0.25)).add(glow.mul(litInside))
    material.colorNode = base.mul(reflectShare.mul(0.25))
    material.emissiveNode = inside.mul(float(1).sub(reflectShare)).mul(float(1).sub(near)).add(mirror.mul(reflectShare.add(near.mul(0.06))))
    material.opacityNode = mix(float(1), reflectShare.mul(0.6).add(0.28), near)
    return { material, dispose: () => material.dispose() }
  }

  if (role === 'cabins') onBones(material, uniforms)
  // The halls' glazing is not split off: it mirrors the sky over a dim hall.
  const paneColour = base.mul(reflectShare.mul(0.2))
  material.colorNode = mix(base, paneColour, pane)
  material.surface.gloss = glossOf().mul(float(1).sub(pane))
  const paneLight = mirror.mul(reflectShare).add(base.mul(frame.skyHorizon.mul(0.06)).add(glow.mul(litInside)).mul(float(1).sub(reflectShare)))
  material.emissiveNode = paneLight.mul(pane)
  return { material, dispose: () => material.dispose() }
}
