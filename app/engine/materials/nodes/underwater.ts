/**
 * The effects of a dive: light shafts from the surface, bubbles and churn
 * going in, and the waterline and drops on the view coming out. Unlit node
 * materials, drawn only while their effect shows.
 */
import { AdditiveBlending, Color, MeshBasicNodeMaterial, NormalBlending, Vector3, Vector4, type Node } from 'three/webgpu'
import {
  Discard, Fn, attribute, cameraPosition, cameraWorldMatrix, clamp, cos, cross, exp, float, floor, fract, length, max, min, mix, mrt, packNormalToRGB,
  mod, normalize, positionGeometry, positionWorld, select, sin, smoothstep, step, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { palette } from '../../palette'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { MaterialHandle } from './handle'
import { perFrame } from './lib/per-frame'
import { waterHash } from './water'
import { keepMotion } from './lib/motion'
import { NORMAL_FLAG } from './lib/soft-foliage'

/** The attributes the effect draws read; the system writes the same names. */
export const UNDERWATER_ATTRIBUTES = {
  /** Per shaft, vec4: x and z offset in the field (metres), width (metres), a seed. */
  shaft: 'shaftSeed',
  /** Per bubble, vec4: start relative to where the eye went in, metres, and radius, metres. */
  bubble: 'bubblePlace',
  /** Per bubble, vec3: a seed, 1 for a churn puff, start delay in seconds. */
  bubbleKind: 'bubbleKind',
} as const

/** Shafts wrap in a square of this side round the camera, in metres, so they stay put as it swims. */
export const SHAFT_FIELD = 64
/** Seconds a churn puff lives after a dive. */
export const CHURN_LIFE = 0.45

/** What the underwater system writes each frame and the effect materials read. */
export function createUnderwaterUniforms() {
  return {
    /** World Y of the surface over the eye. */
    surfaceY: perFrame(uniform(-10_000)),
    /** Shaft strength 0 to 1, and length in metres. */
    shaftStrength: perFrame(uniform(0)),
    shaftLength: perFrame(uniform(18)),
    /** The sun's direction bent into the water, pointing down. */
    refracted: perFrame(uniform(new Vector3(0, -1, 0))),
    /** Linear sunlight that reaches into the water. */
    light: perFrame(uniform(new Color(0, 0, 0))),
    /** xyz where the eye went in, w seconds since. */
    dive: perFrame(uniform(new Vector4(0, 0, 0, 100))),
    /** x drops on the view 0 to 1, y the waterline's sweep 0 to 1, z seconds, w width over height. */
    lens: perFrame(uniform(new Vector4(0, 0, 0, 1))),
    /** 1 while the waterline climbs the view (going in), 0 while it falls. */
    lensSide: perFrame(uniform(1)),
  }
}

export type UnderwaterUniforms = ReturnType<typeof createUnderwaterUniforms>

function linear(hex: number) {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

function unlit(name: string, additive: boolean): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial()
  material.name = name
  material.transparent = true
  material.depthWrite = false
  material.blending = additive ? AdditiveBlending : NormalBlending
  material.fog = false
  return material
}

/** A shaft's colour over the light in the water, and its most opacity. */
const SHAFT_GLOW = 0.55
const SHAFT_OPACITY = 0.35

/** Columns of light from the surface down along the refracted sun, each turned to face the eye round its axis. */
export function createShaftMaterial(frame: FrameUniforms, u: UnderwaterUniforms): MaterialHandle<MeshBasicNodeMaterial> {
  const material = unlit('underwater-shafts', true)
  const shaft = attribute<'vec4'>(UNDERWATER_ATTRIBUTES.shaft, 'vec4')
  const time = frame.time
  const cell = mod(shaft.xy.sub(cameraPosition.xz), SHAFT_FIELD).sub(SHAFT_FIELD / 2)
  const top = vec3(cameraPosition.x.add(cell.x), u.surfaceY, cameraPosition.z.add(cell.y))
  const axis = u.refracted
  const side = normalize(cross(axis, cameraPosition.sub(top)).add(vec3(1e-4, 0, 0)))
  const reach = u.shaftLength.mul(fract(shaft.w.mul(7.3)).mul(0.6).add(0.7))
  const sway = sin(time.mul(shaft.w.mul(0.1).add(0.15)).add(shaft.w.mul(40))).mul(0.6)
  const p = positionGeometry
  const world = top.add(side.mul(p.x.mul(shaft.z).add(sway.mul(p.y)))).add(axis.mul(p.y.mul(reach)))
  material.positionNode = world
  keepMotion(material)
  // The scene's normal target takes the cards' normal, not a blend; GTAO read them as solid walls. Facing the eye and
  // flagged, they draw no occlusion inside or along their edges.
  material.mrtNode = mrt({ normal: vec4(packNormalToRGB(vec3(0, 0, 1)), NORMAL_FLAG.nearLayer) })
  const fade = varying(float(1).sub(smoothstep(SHAFT_FIELD * 0.3, SHAFT_FIELD * 0.5, length(cell))).mul(smoothstep(1.5, 5, length(world.sub(cameraPosition)))))
  material.colorNode = u.light.mul(SHAFT_GLOW)
  material.opacityNode = Fn(() => {
    const across = p.x.mul(2)
    const along = p.y
    // Light scattered in the water: a wide soft veil, brightest along the middle, zero at every edge of the card.
    const width = exp(across.mul(across).mul(-3)).mul(float(1).sub(across.mul(across)))
    const length_ = smoothstep(0, 0.2, along).mul(float(1).sub(smoothstep(0.1, 1, along)))
    // Slow breathing, several seconds long, so a shaft never blinks.
    const breath = sin(time.mul(shaft.w.mul(0.13).add(0.21)).add(shaft.w.mul(17))).mul(0.45).add(0.55)
    const seen = exp(length(positionWorld.sub(cameraPosition)).mul(-1.7).div(max(frame.underwaterSight, 1)))
    return min(width.mul(length_).mul(breath).mul(fade).mul(seen).mul(u.shaftStrength).mul(SHAFT_OPACITY), 1)
  })()
  return { material, dispose: () => material.dispose() }
}

/** Bubbles rising from where the eye went in, and a few puffs of churn close by. */
export function createBubbleMaterial(u: UnderwaterUniforms): MaterialHandle<MeshBasicNodeMaterial> {
  const material = unlit('underwater-bubbles', false)
  const place = attribute<'vec4'>(UNDERWATER_ATTRIBUTES.bubble, 'vec4')
  const kind = attribute<'vec3'>(UNDERWATER_ATTRIBUTES.bubbleKind, 'vec3')
  const age = u.dive.w.sub(kind.z)
  const puff = kind.y.greaterThan(0.5)
  const life = select(puff, float(CHURN_LIFE), float(1.6))
  const t = clamp(age.div(life), 0, 1)
  const seed = kind.x
  const start = u.dive.xyz.add(place.xyz)
  // A bubble rises at 0.2 to 0.3 m/s and wobbles as it goes, never out of the water.
  const rise = place.w.mul(1.2).add(0.18).mul(age)
  const wobble = vec3(sin(age.mul(9).add(seed.mul(30))).mul(0.03), rise, cos(age.mul(7).add(seed.mul(20))).mul(0.03))
  const bubbleCentre = start.add(wobble)
  const centre = select(puff, start.add(vec3(0, t.mul(0.6), 0)), vec3(bubbleCentre.x, min(bubbleCentre.y, u.surfaceY.sub(0.02)), bubbleCentre.z))
  const size = select(puff, place.w.mul(t.mul(1.2).add(0.6)), place.w)
  const shown = step(0, age).mul(step(age, life))
  const alpha = varying(select(puff, float(1).sub(t).mul(float(1).sub(t)).mul(0.4), smoothstep(0, 0.05, t).mul(float(1).sub(smoothstep(0.6, 1, t)))).mul(shown))
  const right = cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz
  const up = cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz
  material.positionNode = centre.add(right.mul(positionGeometry.x).add(up.mul(positionGeometry.y)).mul(size))
  keepMotion(material)
  const disc = varying(positionGeometry.xy)
  const isPuff = varying(kind.y)
  const foam = linear(palette.waterFoam)
  material.colorNode = Fn(() => {
    const r = length(disc)
    Discard(r.greaterThan(1).or(alpha.lessThanEqual(0)))
    // A bubble is a bright rim round a clear middle, with a small highlight up top.
    const rim = smoothstep(0.55, 0.85, r).mul(float(1).sub(smoothstep(0.85, 1, r)))
    const glint = float(1).sub(smoothstep(0, 0.22, length(disc.sub(vec2(-0.3, 0.35)))))
    const bubble = vec4(foam.mul(u.light.mul(0.3).add(0.7)).add(glint.mul(0.2)), max(rim.mul(0.8), glint).mul(alpha))
    const churn = vec4(foam.mul(u.light.mul(0.45).add(0.55)), float(1).sub(smoothstep(0.2, 1, r)).mul(alpha))
    return select(isPuff.greaterThan(0.5), churn, bubble)
  })()
  return { material, dispose: () => material.dispose() }
}

/**
 * A few drops on the view after coming out, sliding off and drying, and the
 * waterline passing over it when the eye goes through the surface. Drawn as
 * one triangle over the whole screen in clip space.
 */
export function createLensMaterial(u: UnderwaterUniforms): MaterialHandle<MeshBasicNodeMaterial> {
  const material = unlit('underwater-lens', false)
  material.depthTest = false
  material.vertexNode = vec4(positionGeometry.xy, 0, 1)
  const screen = varying(positionGeometry.xy.mul(0.5).add(0.5))
  const water = linear(palette.waterUnderShallow)
  const noise = (x: Node<'float'>): Node<'float'> => {
    const i = floor(x)
    const f = fract(x)
    return mix(waterHash(vec2(i, 3.7)), waterHash(vec2(i.add(1), 3.7)), f.mul(f).mul(f.mul(-2).add(3)))
  }
  material.colorNode = Fn(() => {
    const wet = u.lens.x
    const sweep = u.lens.y
    const t = u.lens.z
    const light = u.light.add(0.25)
    const p = vec2(screen.x.mul(u.lens.w), screen.y)
    // Few drops: most cells are empty. The heavier ones slide down and leave.
    const q = p.div(vec2(0.09, 0.12))
    const cell = floor(q)
    const h = waterHash(cell)
    const slide = step(0.08, h).mul(float(1).sub(wet)).mul(h.mul(6).add(1.5))
    const centre = vec2(waterHash(cell.add(1.3)).sub(0.5).mul(0.5).add(0.5), waterHash(cell.add(2.9)).sub(0.5).mul(0.4).add(0.5))
    const f = fract(q.add(vec2(0, slide))).sub(centre)
    const radius = waterHash(cell.add(5.1)).mul(0.12).add(0.1)
    const r = length(f.mul(vec2(1, 1.2))).div(radius)
    const body = float(1).sub(smoothstep(0.75, 1, r))
    const rim = body.mul(smoothstep(0.55, 0.95, r))
    const glint = float(1).sub(smoothstep(0, 0.25, length(f.sub(vec2(-0.03, 0.04))).div(radius)))
    const dropped = step(h, 0.16).mul(step(0.001, wet))
    const dropColour = mix(water.mul(0.35), light, glint)
    const dropAlpha = rim.mul(0.22).add(glint.mul(0.35)).mul(wet).mul(dropped)
    // The waterline: thin, softly darker, with a faint light edge on the water's side.
    const waver = noise(p.x.mul(6).add(t.mul(3))).sub(0.5).mul(0.02).add(noise(p.x.mul(17).sub(t.mul(5))).sub(0.5).mul(0.008))
    const line = mix(-0.05, 1.05, select(u.lensSide.greaterThan(0.5), sweep, float(1).sub(sweep))).add(waver)
    const d = screen.y.sub(line)
    const dark = exp(d.mul(d).mul(-40000))
    const edge = exp(d.add(0.004).mul(d.add(0.004)).mul(-60000))
    const sweeping = step(0.0001, sweep).mul(step(sweep, 0.9999))
    const lineAlpha = max(dark.mul(0.3), edge.mul(0.12)).mul(sweeping)
    const lineColour = mix(water.mul(0.3), light, edge.div(max(dark.add(edge), 1e-3)))
    const alpha = max(dropAlpha, lineAlpha)
    Discard(alpha.lessThanEqual(0.002))
    const colour = mix(dropColour, lineColour, clamp(lineAlpha.div(max(alpha, 1e-3)), 0, 1))
    return vec4(colour, alpha)
  })()
  return { material, dispose: () => material.dispose() }
}
