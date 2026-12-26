/**
 * Bark on the code-made trunks and branches: soft vertical furrows and
 * cross plates as colour, grey-green lichen, moss round the foot
 * of a trunk, and a birch's white bark with dark bands and a black,
 * cracked foot. `uv`: u runs round the tube 0 to 1, v along it in metres.
 */
import { cos, cross, float, fwidth, max, mix, normalize, select, sin, smoothstep, vec2, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { palette } from '../../../palette'
import type { FrameUniforms } from '../../../lighting/frame-uniforms'

type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

const TAU = Math.PI * 2
/** Furrows round a tube. */
const FURROWS = 7

export interface BarkLook {
  /** 1 where the furrows spiral up the trunk, as on an old chestnut. */
  twist: Float
  /** 1 on a birch. */
  birch: Float
  /** Lichen cover, 0 to 1: conifers in the damp subalpine forest carry the most. */
  lichen: number
  /** Moss round the foot, 0 to 1. */
  moss: number
}

function hex(value: number): Vec3 {
  const r = ((value >> 16) & 255) / 255
  const g = ((value >> 8) & 255) / 255
  const b = (value & 255) / 255
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
  return vec3(lin(r), lin(g), lin(b))
}

/** The furrow pattern: `ridge` 1 on the plates and 0 in a furrow, and `sharp`, which fades it as a furrow nears a pixel. */
function furrows(uv: Vec2, look: BarkLook): { ridge: Float; plates: Float; sharp: Float } {
  const across = uv.x.mul(FURROWS).add(uv.y.mul(0.18).mul(look.twist)).add(sin(uv.y.mul(0.9).add(uv.x.mul(19))).mul(0.18))
  const ridge = cos(across.mul(TAU)).mul(0.5).add(0.5)
  const plates = sin(uv.y.mul(2.3).add(uv.x.mul(3)).mul(TAU)).mul(0.5).add(0.5)
  // Smooth waves, not steps, so the temporal resolve has no edges to turn into grain.
  const sharp = float(1).sub(smoothstep(0.15, 0.45, fwidth(across)))
  return { ridge, plates, sharp }
}

/** Perturbs a world-space bark normal across the furrow ridges so raking sunlight catches bark plates. */
export function barkNormal(n: Vec3, uv: Vec2, look: BarkLook): Vec3 {
  const across = uv.x.mul(FURROWS).add(uv.y.mul(0.18).mul(look.twist)).add(sin(uv.y.mul(0.9).add(uv.x.mul(19))).mul(0.18))
  const sharp = float(1).sub(smoothstep(0.15, 0.45, fwidth(across)))
  const slope = sin(across.mul(TAU)).mul(sharp).mul(select(look.birch.greaterThan(0.5), float(0.12), float(0.32)))
  const tangent = normalize(cross(vec3(0, 1, 0), n).add(vec3(1e-4, 0, 0)))
  return normalize(n.add(tangent.mul(slope)))
}

export function barkColour(frame: FrameUniforms, c: Vec3, uv: Vec2, light: Float, lift: Float, look: BarkLook): Vec3 {
  const { ridge, plates, sharp } = furrows(uv, look)
  const read = (p: Vec2) => frame.noise.sample(p).level(float(0))
  const patch = read(vec2(uv.x.mul(0.5).add(uv.y.mul(0.05)), uv.y.mul(0.09)))
  // Plates weather paler and greyer than the furrows between them.
  const weathered = mix(c.mul(0.6), mix(c, c.dot(vec3(0.3, 0.59, 0.11)).mul(vec3(1.02, 1, 0.96)), 0.25).mul(1.1), ridge)
  const barkTone = mix(c, weathered, sharp).mul(plates.mul(0.08).add(0.96)).toVar()
  const lichen = smoothstep(0.56, 0.74, patch.g.add(ridge.mul(0.12))).mul(look.lichen)
  barkTone.assign(mix(barkTone, hex(palette.barkLichen).mul(patch.b.mul(0.3).add(0.85)), lichen.mul(0.8)))
  const foot = float(1).sub(smoothstep(0.1, 1.3, lift.add(patch.r.sub(0.5).mul(0.9)))).mul(look.moss)
  barkTone.assign(mix(barkTone, hex(palette.rockMoss).mul(0.78).mul(patch.a.mul(0.3).add(0.85)), foot.mul(float(1).sub(ridge.mul(0.35)))))
  // Birch: dark bands across the white, and a black, cracked foot.
  const bands = smoothstep(0.72, 0.84, read(vec2(uv.x.mul(1.7), uv.y.mul(1.9))).g).mul(smoothstep(0.35, 0.65, sin(uv.x.mul(TAU * 2).add(uv.y.mul(0.7))).mul(0.5).add(0.5)))
  const blackFoot = float(1).sub(smoothstep(0.4, 1.6, lift.add(patch.g.sub(0.5)))).mul(max(float(1).sub(ridge.mul(1.4)), 0.35))
  const birch = mix(barkTone, hex(palette.birchBand), max(bands.mul(0.85), blackFoot.mul(0.9)))
  const out = select(look.birch.greaterThan(0.5), birch, barkTone)
  // Bark in the crown's shade stays a warm brown, never near black.
  return out.mul(light.mul(0.38).add(0.68))
}
