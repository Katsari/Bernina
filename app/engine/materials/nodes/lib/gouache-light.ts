/**
 * The gouache lighting model every lit material uses: banded diffuse, a
 * warmer band where light turns to shadow, coloured shadow and ambient, and
 * rim and back light, from the shared frame uniforms.
 *
 * Lit materials are `GouacheMaterial` (or `GouachePhysicalMaterial` where a
 * system still types them as physical). Their lighting model reads the
 * sun's light colour as three.js delivers it, so the cascaded, mountain and
 * cloud shadows already in it still fall on every surface; the share of the
 * sun that got through is that colour over `frame.sunColor`. Unlit materials
 * that want the same light call `gouacheLight` on their colour.
 */
import { LightingModel, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, type LightingModelDirectInput, type Node, type NodeBuilder, type PhysicalLightingModel } from 'three/webgpu'
import { cameraViewMatrix, cameraWorldMatrix, clamp, diffuseColor, dot, float, floor, max, mix, normalView, normalize, positionView, positionWorld, pow, property, smoothstep, vec3, vec4 } from 'three/tsl'
import type { FrameUniforms } from '../../../lighting/frame-uniforms'
import { WORLD } from '../../../geo'
import { AIR_LOOK } from '../../../painterly/look/air'
import { SURFACES_LOOK } from '../../../painterly/look/surfaces'
import { lookColour, lookNumbers } from './look-uniforms'

const LOOK = lookNumbers(SURFACES_LOOK.light)
const ALPEN = lookNumbers(AIR_LOOK.alpenglow)
const AIR_LIGHT = lookNumbers(AIR_LOOK.light)
const DARK_SHADE = lookColour(() => SURFACES_LOOK.light.darkShade)
const INV_PI = 1 / Math.PI

export interface GouacheLightInput {
  /** The surface's own colour, linear RGB. */
  albedo: Node
  /** View-space normal; the material's own when left out. */
  normal?: Node
  /** Share of light passing through the surface (thin leaves, grass, feathers), 0 to 1. */
  translucency?: Node
  frame: FrameUniforms
  /** Share of the sun reaching the surface past shadows, 0 to 1; full sun when left out. */
  sunVisibility?: Node
  /** Ambient occlusion, 1 open to 0 closed; open when left out. */
  occlusion?: Node
  /** Strength of the soft painted highlight, 0 matte to 1; matte when left out. */
  gloss?: Node
  /** Linear colour multiplied into the shade and ambient only, such as blue-violet on snow; none when left out. */
  shade?: Node
}

/** Optional surface qualities a gouache material passes to its lighting model. */
export interface GouacheSurface {
  /** As `GouacheLightInput.translucency`. */
  translucency?: Node
  /** As `GouacheLightInput.gloss`. */
  gloss?: Node
  /** As `GouacheLightInput.shade`. */
  shade?: Node
  /** Share of the sun reaching the surface, 0 to 1, multiplied into the shadows three.js applies; for meshes that take no shadow maps. */
  sunVisibility?: Node
}

type Vec3 = Node<'vec3'>
type Float = Node<'float'>

/** A colour uniform as a vec3 node. */
function rgb(colour: Node<'color'>): Vec3 {
  return vec3(1).mul(colour)
}

function luminance(colour: Vec3): Float {
  return dot(colour, vec3(0.2126, 0.7152, 0.0722))
}

/** Lighting share 0 to 1 pulled toward a few value bands, blended softly. */
function banded(share: Float): Float {
  const steps = share.mul(LOOK.bands)
  const band = floor(steps)
  const step = smoothstep(float(0.5).sub(LOOK.bandSoftness), float(0.5).add(LOOK.bandSoftness), steps.sub(band))
  return mix(share, band.add(step).div(LOOK.bands), LOOK.bandMix)
}

/**
 * `paintShadowTint` scaled to luminance 1, so tinting turns shade cool
 * without darkening it. Dark surfaces take `paintShadeDark` of its hue.
 */
function shadowHue(frame: FrameUniforms, albedo: Vec3): Vec3 {
  const tint = rgb(frame.paintShadowTint)
  const light = smoothstep(0.06, 0.2, luminance(albedo))
  const share = mix(frame.paintShadeDark, float(1), light)
  const hue = mix(tint.div(max(luminance(tint), 1e-3)), DARK_SHADE.div(max(luminance(DARK_SHADE), 1e-3)), float(1).sub(light).mul(LOOK.darkShadeShare))
  return mix(vec3(1), hue, LOOK.shadowTint.mul(share))
}

/**
 * The albedo shade paints with: its own hue partly turned to grey, by the
 * frame's veil times `shaded` (0 lit to 1 in full shade). Dark surfaces such
 * as forest reflect little sky, so they keep their hue.
 */
function veiled(albedo: Vec3, shaded: Float, frame: FrameUniforms): Vec3 {
  const grey = luminance(albedo)
  return mix(albedo, vec3(grey), shaded.mul(frame.paintShadeVeil).mul(smoothstep(0.06, 0.2, grey)))
}

/**
 * The view-space direction the land is modelled by: the key light leaning
 * toward the horizon by `sideLight`, as a painter lowers a high sun.
 */
function modelledLight(frame: FrameUniforms): Vec3 {
  return cameraViewMatrix.mul(vec4(frame.modelLight, 0)).xyz
}

/** Share of the sun's light a surface takes, banded, 0 to 1, shadows included through `visibility`. */
function litShare(normal: Vec3, toLight: Vec3, visibility: Float): Float {
  const wrapped = clamp(dot(normal, toLight).add(LOOK.wrap).div(LOOK.wrap.add(1)), 0, 1)
  return banded(pow(wrapped, LOOK.modelling)).mul(visibility)
}

/** Occlusion that darkens toward the surface's own hue instead of grey. */
function tintedOcclusion(occlusion: Float, albedo: Vec3): Vec3 {
  const hue = albedo.div(max(max(max(albedo.r, albedo.g), albedo.b), 1e-4))
  return vec3(occlusion).mul(mix(vec3(1), mix(vec3(1), hue, LOOK.occlusionHue), float(1).sub(occlusion)))
}

interface DirectInput {
  albedo: Vec3
  normal: Vec3
  toLight: Vec3
  toEye: Vec3
  light: Vec3
  visibility: Float
  frame: FrameUniforms
  translucency?: Float
  gloss?: Float
  shade?: Vec3
  /** The lit share when the caller has it already. */
  lit?: Float
}

/** Radiance from one direct light (the sun or the moon), shadows included through `visibility`. */
function paintDirect({ albedo, normal, toLight, toEye, light, visibility, frame, translucency, gloss, shade, lit: given }: DirectInput): Vec3 {
  const cosine = dot(normal, toLight)
  const lit = given ?? litShare(normal, modelledLight(frame), visibility)
  const terminator = float(1).sub(smoothstep(0, LOOK.terminatorWidth, lit.sub(LOOK.terminatorAt).abs()))
  const grey = vec3(luminance(albedo))
  const rich = max(mix(grey, albedo, terminator.mul(LOOK.terminatorSaturation).add(1)), 0)
    .mul(mix(vec3(1), vec3(LOOK.terminatorWarmth.mul(0.75).add(1), 1, LOOK.terminatorWarmth.mul(-1.25).add(1)), terminator))
  const sunSide = rich.mul(frame.paintLightTint).mul(lit)
  const shadeHue = shade ? shadowHue(frame, albedo).mul(shade) : shadowHue(frame, albedo)
  const bounced = veiled(albedo, float(1).sub(lit), frame).mul(shadeHue).mul(float(1).sub(lit).mul(LOOK.bounce))
  // A low sun outlines the ridges and treetops turned toward it.
  const silhouette = pow(float(1).sub(clamp(dot(normal, toEye), 0, 1)), AIR_LIGHT.rimTightness)
  const outline = silhouette.mul(smoothstep(0.25, 0.7, cosine)).mul(visibility).mul(frame.sunRim)
  let sum: Vec3 = sunSide.add(bounced).add(rich.add(0.06).mul(frame.paintLightTint).mul(outline)).mul(light)
  if (translucency) {
    const against = pow(clamp(dot(toEye, toLight.negate()), 0, 1), LOOK.backPower)
    const through = against.mul(clamp(cosine.negate().add(0.6), 0, 1)).mul(visibility).mul(translucency).mul(LOOK.back)
    sum = sum.add(rich.mul(light).mul(frame.paintLightTint).mul(through))
  }
  if (gloss) {
    const half = normalize(toLight.add(toEye))
    const highlight = smoothstep(LOOK.glossFrom, LOOK.glossFull, dot(normal, half)).mul(lit).mul(gloss).mul(LOOK.gloss)
    sum = sum.add(light.mul(frame.paintLightTint).mul(highlight))
  }
  return sum.mul(INV_PI)
}

/**
 * Radiance from the sky and ground fill (`irradiance`, linear), tinted cool,
 * occluded in the local hue, with the sky's rim; `shaded` (0 lit to 1 in
 * full shade) sets how far the fill takes the veiled albedo.
 */
function paintAmbient(albedo: Vec3, normal: Vec3, toEye: Vec3, irradiance: Vec3, occlusion: Float, frame: FrameUniforms, shaded: Float, shade?: Vec3): Vec3 {
  const occluded = tintedOcclusion(occlusion, albedo)
  const shadeHue = shade ? shadowHue(frame, albedo).mul(shade) : shadowHue(frame, albedo)
  const fill = veiled(albedo, shaded, frame).mul(irradiance).mul(shadeHue).mul(occluded)
  const world = cameraWorldMatrix.mul(vec4(normal, 0)).xyz
  const edge = pow(float(1).sub(clamp(dot(normal, toEye), 0, 1)), LOOK.rimPower)
  const rim = mix(albedo, vec3(1), LOOK.rimSky).mul(frame.skyHorizon).mul(edge.mul(clamp(world.y.add(0.6), 0, 1)).mul(LOOK.rim)).mul(occlusion)
  return fill.add(rim).add(alpenglow(albedo, world, frame)).mul(INV_PI)
}

/**
 * The low sun's glow on high ground, which stays after the valleys are in
 * shade and after sunset; it ignores shadows, as it comes from the lit sky
 * and the haze as much as from the sun.
 */
function alpenglow(albedo: Vec3, world: Vec3, frame: FrameUniforms): Vec3 {
  const facing = clamp(dot(world, frame.alpenglowFrom).mul(0.7).add(0.3), 0, 1)
  const offset = WORLD.elevationOffset
  const high = smoothstep(ALPEN.heightFrom.sub(offset), ALPEN.heightFull.sub(offset), positionWorld.y)
  return albedo.mul(rgb(frame.alpenglow)).mul(facing.mul(high))
}

const toEyeView = (): Vec3 => normalize(positionView.negate())

/**
 * Returns the lit colour of a surface, linear RGB, lit by the sun and the
 * sky in the frame uniforms. For unlit materials: it has no cascaded
 * shadows unless the caller passes `sunVisibility`.
 */
export function gouacheLight(input: GouacheLightInput): Node<'vec3'> {
  const { frame } = input
  const albedo = input.albedo as Vec3
  const normal = (input.normal ?? normalView) as Vec3
  const toEye = toEyeView()
  const toLight = normalize(cameraViewMatrix.mul(vec4(frame.sunDirection, 0)).xyz)
  const up = cameraWorldMatrix.mul(vec4(normal, 0)).y
  const irradiance = mix(rgb(frame.groundLight), rgb(frame.skyLight), up.mul(0.5).add(0.5))
  const visibility = (input.sunVisibility ?? float(1)) as Float
  const lit = litShare(normal, modelledLight(frame), visibility).toVar()
  const direct = paintDirect({
    lit,
    albedo,
    normal,
    toLight,
    toEye,
    light: rgb(frame.sunColor),
    visibility,
    frame,
    translucency: input.translucency as Float | undefined,
    gloss: input.gloss as Float | undefined,
    shade: input.shade as Vec3 | undefined,
  })
  const shaded = float(1).sub(lit)
  return direct.add(paintAmbient(albedo, normal, toEye, irradiance, (input.occlusion ?? float(1)) as Float, frame, shaded, input.shade as Vec3 | undefined))
}

/** What three.js's lighting context holds while a lighting model runs. */
interface LightingContext {
  irradiance: Vec3
  ambientOcclusion: Float
  reflectedLight: LightingModelDirectInput['reflectedLight']
}

/**
 * The gouache model as a three.js lighting model, for node materials lit by
 * the scene's sun and sky. three.js runs every direct light before the
 * indirect one, so the sun's shade share reaches the ambient through `shaded`.
 */
export class GouacheLightingModel extends LightingModel {
  private readonly shaded = property('float', 'gouacheShaded')

  constructor(
    private readonly frame: FrameUniforms,
    private readonly surface: GouacheSurface,
  ) {
    super()
  }

  override start(builder: NodeBuilder): void {
    this.shaded.assign(1)
    super.start(builder)
  }

  override direct({ lightDirection, lightColor, reflectedLight }: LightingModelDirectInput): void {
    const shadowed = clamp(luminance(lightColor as Vec3).div(max(luminance(rgb(this.frame.sunColor)), 1e-6)), 0, 1)
    const visibility = this.surface.sunVisibility ? shadowed.mul(this.surface.sunVisibility as Float) : shadowed
    const diffuse = reflectedLight.directDiffuse as Vec3
    const lit = litShare(normalView, modelledLight(this.frame), visibility).toVar()
    this.shaded.assign(float(1).sub(lit))
    diffuse.addAssign(
      paintDirect({
        lit,
        albedo: diffuseColor.rgb,
        normal: normalView,
        toLight: lightDirection as Vec3,
        toEye: toEyeView(),
        light: rgb(this.frame.sunColor),
        visibility,
        frame: this.frame,
        translucency: this.surface.translucency as Float | undefined,
        gloss: this.surface.gloss as Float | undefined,
        shade: this.surface.shade as Vec3 | undefined,
      }),
    )
  }

  override indirect(builder: NodeBuilder): void {
    // three.js types the context as unknown; these are the fields `LightingContextNode` sets.
    const { irradiance, ambientOcclusion, reflectedLight } = builder.context as LightingContext
    const diffuse = reflectedLight.indirectDiffuse as Vec3
    diffuse.addAssign(paintAmbient(diffuseColor.rgb, normalView, toEyeView(), irradiance, ambientOcclusion, this.frame, this.shaded, this.surface.shade as Vec3 | undefined))
  }
}

/** three.js types every standard material's lighting model as physical; the renderer only calls the `LightingModel` methods. */
function gouacheModel(frame: FrameUniforms, surface: GouacheSurface): PhysicalLightingModel {
  return new GouacheLightingModel(frame, surface) as unknown as PhysicalLightingModel
}

/**
 * A lit node material shaded by the gouache model. Set `colorNode`,
 * `normalNode`, `aoNode`, `emissiveNode` and the rest as usual; metalness,
 * roughness and environment maps play no part.
 */
export class GouacheMaterial extends MeshStandardNodeMaterial {
  readonly surface: GouacheSurface = {}

  constructor(private readonly frame: FrameUniforms) {
    super()
  }

  override setupLightingModel(): PhysicalLightingModel {
    return gouacheModel(this.frame, this.surface)
  }
}

/** `GouacheMaterial` for the materials systems still hold as physical ones (glass, water, interiors). */
export class GouachePhysicalMaterial extends MeshPhysicalNodeMaterial {
  readonly surface: GouacheSurface = {}

  constructor(private readonly frame: FrameUniforms) {
    super()
  }

  override setupLightingModel(): PhysicalLightingModel {
    return gouacheModel(this.frame, this.surface)
  }
}
