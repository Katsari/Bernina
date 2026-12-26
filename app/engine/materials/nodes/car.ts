// TSL node materials for the Drive Mode hero car (2022 Toyota GR86),
// projected road headlight pools, contact shadow, skidmarks, sparks, and organic wispy smoke.
// Zero descending smoothstep calls (WGSL safe on Nvidia Dawn).
import { AdditiveBlending, Color, DoubleSide, MeshBasicNodeMaterial, type Node, type Texture, type UniformNode } from 'three/webgpu'
import {
  abs,
  cameraPosition,
  clamp,
  cross,
  dot,
  float,
  length,
  max,
  mix,
  normalWorld,
  normalize,
  positionGeometry,
  positionWorld,
  pow,
  reflect,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
} from 'three/tsl'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { GouacheMaterial } from './lib/gouache-light'
import { fresnel, skyMirror } from './lib/sky-mirror'
import { keepMotion } from './lib/motion'
import { markSeeThrough } from './lib/see-through'
import { skipOcclusion } from './lib/skip-occlusion'
import { wetShare } from './lib/wet'
import type { MaterialHandle } from './handle'

type Vec3 = Node<'vec3'>

function linear(hex: number): Vec3 {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

/**
 * Projects realistic twin warm-white low-beam headlight cones originating from
 * the left and right front headlight bulbs (`±0.62 m` across the car nose)
 * directly onto road and terrain surfaces. Returns zero when headlights are off.
 */
export function carHeadlightPool(frame: FrameUniforms): Vec3 {
  const intensity = frame.carHeadlightPos.w
  const dir = normalize(frame.carHeadlightDir.xyz)
  const right = normalize(cross(dir, vec3(0, 1, 0)))

  // Twin headlamp emitters seated inside the left and right GR86 housings.
  const leftOrigin = frame.carHeadlightPos.xyz.sub(right.mul(0.62))
  const rightOrigin = frame.carHeadlightPos.xyz.add(right.mul(0.62))

  const evalBeam = (origin: Vec3) => {
    const rel = positionWorld.sub(origin)
    const fwd = dot(rel, dir)
    const lateral = rel.sub(dir.mul(fwd))
    const perp = length(lateral)
    // Tight near-lamp cone widening smoothly down the road to 62 m.
    const coneRadius = max(fwd, float(0)).mul(0.24).add(0.42)
    const core = float(1).sub(smoothstep(coneRadius.mul(0.22), coneRadius, perp))
    const nearFade = smoothstep(-0.15, 0.85, fwd)
    const farFade = float(1).sub(smoothstep(14.0, 62.0, fwd))
    const vertFade = float(1).sub(smoothstep(2.4, 7.2, abs(rel.y)))
    const hotspot = float(1).sub(smoothstep(0.0, 26.0, fwd)).mul(0.55).add(0.45)
    return core.mul(nearFade).mul(farFade).mul(vertFade).mul(hotspot)
  }

  const twin = clamp(evalBeam(leftOrigin).add(evalBeam(rightOrigin)), 0, 1.35)
  return vec3(1.0, 0.94, 0.82).mul(twin).mul(intensity)
}

/**
 * Analytical rounded-rectangle underbody contact shadow projected directly onto
 * road decks, road markings, bridges, and terrain beneath the GR86.
 * Returns 1.0 outside the car and down to 0.16 directly under the chassis.
 * Zero floating geometry, zero z-fighting, zero grainy AO edges.
 */
export function carUnderbodyShadow(frame: FrameUniforms): Node<'float'> {
  const strength = frame.carShadowPos.w
  const dx = positionWorld.x.sub(frame.carShadowPos.x)
  const dz = positionWorld.z.sub(frame.carShadowPos.z)
  const sinY = frame.carShadowAxis.x
  const cosY = frame.carShadowAxis.y
  const fwd = dx.mul(sinY).add(dz.mul(cosY))
  const lat = dx.mul(cosY).sub(dz.mul(sinY))

  const q = max(abs(vec2(lat, fwd)).sub(vec2(0.58, 1.74)), vec2(0.0, 0.0))
  const sd = length(q).sub(0.38)
  const core = float(1).sub(smoothstep(-0.08, 0.16, sd))
  const penumbra = float(1).sub(smoothstep(0.0, 0.56, sd))
  const vertFade = float(1).sub(smoothstep(0.35, 2.4, abs(positionWorld.y.sub(frame.carShadowPos.y))))
  const darkness = clamp(core.mul(0.62).add(penumbra.mul(penumbra).mul(0.26)), 0, 0.88).mul(vertFade).mul(strength)
  return float(1).sub(darkness)
}

export interface CarMaterialSet {
  readonly byName: ReadonlyMap<string, GouacheMaterial>
  readonly headlight: UniformNode<'float', number>
  readonly brake: UniformNode<'float', number>
  readonly reverse: UniformNode<'float', number>
  readonly paintColor: UniformNode<'color', Color>
  dispose(): void
}

// Track bRed: deep metallic crimson with cherry highlights against alpine terrain.
const GR86_RED = 0xaa1a22

function makeClearcoatPaint(
  frame: FrameUniforms,
  paintColor: UniformNode<'color', Color>,
): GouacheMaterial {
  const mat = new GouacheMaterial(frame)
  mat.name = 'car_paint'
  mat.surface.gloss = float(0.92)
  keepMotion(mat)

  const viewDir = normalize(positionWorld.sub(cameraPosition))
  const n = normalize(normalWorld)
  const ndotv = clamp(dot(n, viewDir.negate()), 0, 1)
  const refl = reflect(viewDir, n)
  const sky = skyMirror(frame, refl)
  const f = fresnel(ndotv, 0.06)

  const baseCol = vec3(1).mul(paintColor)
  const metallicDepth = mix(baseCol.mul(0.72), baseCol.mul(1.12), pow(ndotv, 0.7))

  const wet = wetShare(frame, n.y)
  const coatStrength = mix(float(0.68), float(0.95), wet)

  const halfVec = normalize(frame.sunDirection.sub(viewDir))
  const ndoth = clamp(dot(n, halfVec), 0, 1)
  const broadSpec = pow(ndoth, 18).mul(0.22)
  const sharpSpec = pow(ndoth, 96).mul(0.85)
  const sunGlint = vec3(1).mul(frame.sunColor).mul(broadSpec.add(sharpSpec))

  mat.colorNode = metallicDepth
  mat.emissiveNode = sky.mul(f).mul(coatStrength).add(sunGlint)
  return mat
}

// Opaque dark reflective cabin glass (depthWrite: true) so TAAU and Kuwahara
// never smear moving road/sky pixels through the windows.
function makeOpaqueGlass(frame: FrameUniforms, hex: number, reflBoost: number, name: string): GouacheMaterial {
  const mat = new GouacheMaterial(frame)
  mat.name = name
  mat.transparent = false
  mat.depthWrite = true
  mat.surface.gloss = float(0.95)
  keepMotion(mat)

  const viewDir = normalize(positionWorld.sub(cameraPosition))
  const n = normalize(normalWorld)
  const ndotv = clamp(dot(n, viewDir.negate()), 0, 1)
  const sky = skyMirror(frame, reflect(viewDir, n))
  const f = fresnel(ndotv, 0.12)

  const halfVec = normalize(frame.sunDirection.sub(viewDir))
  const spec = pow(clamp(dot(n, halfVec), 0, 1), 110).mul(0.9)
  const sunGlint = vec3(1).mul(frame.sunColor).mul(spec)

  mat.colorNode = linear(hex)
  mat.emissiveNode = sky.mul(f).mul(reflBoost).add(sunGlint)
  return mat
}

function makeMetallic(frame: FrameUniforms, hex: number, reflStrength: number, name: string): GouacheMaterial {
  const mat = new GouacheMaterial(frame)
  mat.name = name
  mat.surface.gloss = float(0.8)
  keepMotion(mat)

  const viewDir = normalize(positionWorld.sub(cameraPosition))
  const n = normalize(normalWorld)
  const ndotv = clamp(dot(n, viewDir.negate()), 0, 1)
  const sky = skyMirror(frame, reflect(viewDir, n))
  const f = fresnel(ndotv, 0.28)

  mat.colorNode = linear(hex)
  mat.emissiveNode = sky.mul(f).mul(reflStrength)
  return mat
}

function makeMatte(frame: FrameUniforms, hex: number, gloss: number, name: string): GouacheMaterial {
  const mat = new GouacheMaterial(frame)
  mat.name = name
  mat.surface.gloss = float(gloss)
  keepMotion(mat)
  mat.colorNode = linear(hex)
  return mat
}

// Crystal-clear outer headlight lens cover: lets the glowing LED projector bulbs
// and internal DRL reflectors shine straight through with realistic polycarbonate Fresnel.
function makeHeadlightLens(frame: FrameUniforms, headlight: UniformNode<'float', number>, name: string): GouacheMaterial {
  const mat = new GouacheMaterial(frame)
  mat.name = name
  mat.transparent = true
  mat.depthWrite = false
  mat.surface.gloss = float(0.96)
  keepMotion(mat)
  skipOcclusion(mat)
  markSeeThrough(mat)

  const viewDir = normalize(positionWorld.sub(cameraPosition))
  const n = normalize(normalWorld)
  const ndotv = clamp(dot(n, viewDir.negate()), 0, 1)
  const sky = skyMirror(frame, reflect(viewDir, n))
  const f = fresnel(ndotv, 0.08)
  const level = max(frame.night, headlight)

  mat.colorNode = linear(0xdce8f4)
  mat.opacityNode = clamp(float(0.16).add(f.mul(0.42)), 0.14, 0.58)
  mat.emissiveNode = sky.mul(f).mul(0.65).add(vec3(1.0, 0.95, 0.84).mul(level).mul(0.55))
  return mat
}

// Front internal headlight reflector housing and DRL ring.
function makeFrontLight(frame: FrameUniforms, headlight: UniformNode<'float', number>, name: string): GouacheMaterial {
  const mat = new GouacheMaterial(frame)
  mat.name = name
  mat.surface.gloss = float(0.94)
  keepMotion(mat)
  const level = max(frame.night, headlight)
  mat.colorNode = linear(0xdce4ee)
  mat.emissiveNode = vec3(1.0, 0.95, 0.84).mul(mix(float(0.45), float(3.8), level))
  return mat
}

// Center trunk third brake light (deep crimson when braking, subtle dim red at night).
function makeBrakeOnlyLight(
  frame: FrameUniforms,
  brake: UniformNode<'float', number>,
  headlight: UniformNode<'float', number>,
  name: string,
): GouacheMaterial {
  const mat = new GouacheMaterial(frame)
  mat.name = name
  mat.surface.gloss = float(0.9)
  keepMotion(mat)
  mat.colorNode = linear(0x4e080c)
  const nightLevel = max(frame.night, headlight)
  const glow = max(nightLevel.mul(0.18), brake.mul(1.85))
  mat.emissiveNode = vec3(1.0, 0.015, 0.005).mul(glow)
  return mat
}

/** Bright glowing LED projector bulb seated inside the left and right GR86 headlights. */
export function createCarHeadlightBulbMaterial(
  frame: FrameUniforms,
  headlight: UniformNode<'float', number>,
): MaterialHandle<MeshBasicNodeMaterial> {
  const material = new MeshBasicNodeMaterial()
  material.name = 'car_headlight_bulb'
  const level = max(frame.night, headlight)
  material.colorNode = vec3(1.0, 0.97, 0.88).mul(mix(float(1.1), float(5.5), level))
  return {
    material,
    dispose() {
      material.dispose()
    },
  }
}

// Rear taillight lenses (`red_glass`) and inner emitters (`light_rear`) both glow
// unmistakable crimson at night and blaze bright red on braking.
function makeRearLight(
  frame: FrameUniforms,
  brake: UniformNode<'float', number>,
  reverse: UniformNode<'float', number>,
  headlight: UniformNode<'float', number>,
  name: string,
): GouacheMaterial {
  const mat = new GouacheMaterial(frame)
  mat.name = name
  mat.surface.gloss = float(0.9)
  keepMotion(mat)
  mat.colorNode = linear(0x7c0e14)
  const nightLevel = max(frame.night, headlight)
  const tailGlow = mix(float(0.18), float(0.95), nightLevel)
  // Pure deep red below AgX desaturation knee so taillights stay saturated crimson at night.
  const brakeGlow = vec3(1.0, 0.015, 0.005).mul(max(tailGlow, brake.mul(1.85)))
  const revGlow = linear(0xfff6e8).mul(reverse.mul(1.6))
  mat.emissiveNode = brakeGlow.add(revGlow)
  return mat
}

/** Creates the complete TSL material set for public/models/cars/gr86.glb. */
export function createCarMaterials(frame: FrameUniforms): CarMaterialSet {
  const headlight = uniform(0.0)
  const brake = uniform(0.0)
  const reverse = uniform(0.0)
  const paintColor = uniform(new Color(GR86_RED))

  const byName = new Map<string, GouacheMaterial>([
    ['paint', makeClearcoatPaint(frame, paintColor)],
    ['glass', makeOpaqueGlass(frame, 0x0c131a, 0.92, 'car_glass')],
    ['headlight_lens', makeHeadlightLens(frame, headlight, 'car_headlight_lens')],
    ['red_glass', makeRearLight(frame, brake, reverse, headlight, 'car_red_glass')],
    ['brake_light', makeBrakeOnlyLight(frame, brake, headlight, 'car_brake_light')],
    ['light_glass', makeBrakeOnlyLight(frame, brake, headlight, 'car_light_glass')],
    ['light_front', makeFrontLight(frame, headlight, 'car_light_front')],
    ['light_rear', makeRearLight(frame, brake, reverse, headlight, 'car_light_rear')],
    ['tire', makeMatte(frame, 0x1d1f23, 0.14, 'car_tire')],
    ['rim', makeMetallic(frame, 0x626a74, 0.62, 'car_rim')],
    ['brake_disc', makeMetallic(frame, 0x949ba4, 0.52, 'car_brake_disc')],
    ['trim', makeMatte(frame, 0x202226, 0.28, 'car_trim')],
    ['black_trim', makeMatte(frame, 0x15171a, 0.38, 'car_black_trim')],
    ['grille', makeMatte(frame, 0x16181c, 0.18, 'car_grille')],
    ['mirror', makeMetallic(frame, 0xbecad6, 0.9, 'car_mirror')],
    ['logo', makeMetallic(frame, 0xd0d7e0, 0.78, 'car_logo')],
    ['cabin', makeMatte(frame, 0x22242a, 0.15, 'car_cabin')],
    ['leather', makeMatte(frame, 0x1c1d21, 0.22, 'car_leather')],
    ['dashboard', makeMatte(frame, 0x1e2228, 0.2, 'car_dashboard')],
  ])

  return {
    byName,
    headlight,
    brake,
    reverse,
    paintColor,
    dispose() {
      for (const mat of byName.values()) mat.dispose()
      byName.clear()
    },
  }
}

/** Textured chrome/enamel badge material preserving the original Toyota & GR86 emblems. */
export function createCarLogoMaterial(frame: FrameUniforms, badgeMap: Texture): MaterialHandle<GouacheMaterial> {
  const mat = new GouacheMaterial(frame)
  mat.name = 'car_logo_textured'
  mat.surface.gloss = float(0.92)
  mat.alphaTest = 0.35
  keepMotion(mat)

  const sample = texture(badgeMap)
  const viewDir = normalize(positionWorld.sub(cameraPosition))
  const n = normalize(normalWorld)
  const ndotv = clamp(dot(n, viewDir.negate()), 0, 1)
  const sky = skyMirror(frame, reflect(viewDir, n))
  const f = fresnel(ndotv, 0.22)

  mat.colorNode = sample.rgb
  mat.opacityNode = sample.a
  mat.emissiveNode = sky.mul(f).mul(0.65)
  return {
    material: mat,
    dispose() {
      mat.dispose()
    },
  }
}

/** Dark rubber skidmark decal material stamped on asphalt during drifts. */
export function createDriveSkidMaterial(): MaterialHandle<MeshBasicNodeMaterial> {
  const material = new MeshBasicNodeMaterial()
  material.name = 'drive_skidmarks'
  material.color = new Color(0x101114)
  material.transparent = true
  material.depthWrite = false
  material.alphaTest = 0.005
  material.polygonOffset = true
  material.polygonOffsetFactor = -2
  material.polygonOffsetUnits = -3

  // Soft feathered rubber edges with subtle tread ribs across tire width.
  const u = uv().x
  const edge = smoothstep(0.0, 0.18, u).mul(float(1).sub(smoothstep(0.82, 1.0, u)))
  const ribs = sin(u.mul(25.13)).mul(0.12).add(0.88)
  material.opacityNode = edge.mul(ribs).mul(0.42)
  skipOcclusion(material)
  markSeeThrough(material)

  return {
    material,
    dispose() {
      material.dispose()
    },
  }
}

/** Additive bright spark material for guardrail and vehicle impacts. */
export function createDriveSparkMaterial(): MaterialHandle<MeshBasicNodeMaterial> {
  const material = new MeshBasicNodeMaterial()
  material.name = 'drive_sparks'
  material.color = new Color(0xffb84a)
  material.transparent = true
  material.opacity = 0.92
  material.blending = AdditiveBlending
  material.depthWrite = false
  skipOcclusion(material)
  markSeeThrough(material)
  return {
    material,
    dispose() {
      material.dispose()
    },
  }
}

/**
 * Organic noise-warped wispy smoke / spray / dust billboard material.
 * Discards zero-alpha corners and skips AO/TAAU normal-velocity writes so
 * smoke renders as soft bright clouds with zero rectangular quad artifacts.
 */
export function createDriveSprayMaterial(frame: FrameUniforms): MaterialHandle<MeshBasicNodeMaterial> {
  const material = new MeshBasicNodeMaterial()
  material.name = 'drive_spray'
  material.transparent = true
  material.depthWrite = false
  material.alphaTest = 0.008
  material.side = DoubleSide

  const disc = varying(positionGeometry.xy.mul(2.0))
  const dist = length(disc)
  const nz = frame.noise.sample(disc.mul(0.35).add(vec2(frame.time.mul(0.15), frame.time.mul(-0.11))))
  const warped = dist.add(nz.b.sub(0.5).mul(0.42))
  const radial = float(1).sub(smoothstep(0.05, 0.92, warped))
  // Sunlit bright wispy cloud tint; smooth radial falloff eliminates hard quad edges while keeping splashes readable.
  const sunLift = vec3(1).mul(frame.skyLight).add(vec3(1).mul(frame.sunColor).mul(0.45)).clamp(0.25, 1.55)
  material.colorNode = sunLift.mul(vec3(0.96, 0.98, 1.0))
  material.opacityNode = radial.mul(radial).mul(0.66).mul(step(dist, 0.98))
  skipOcclusion(material)
  markSeeThrough(material)

  return {
    material,
    dispose() {
      material.dispose()
    },
  }
}
