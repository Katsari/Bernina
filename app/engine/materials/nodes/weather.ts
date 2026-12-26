/**
 * Rain, snow, rain curtains, pollen and dust, and falling
 * leaves: blended quads placed by the vertex shader around the camera, so
 * the CPU writes a few uniforms a frame, painted in a colour and lit by the
 * gouache light. Few and soft: rain as short strokes, snow as round daubs,
 * both larger and fainter right by the eye. Each mesh has the identity
 * matrix; positions are world metres. The atmosphere pass hazes them with
 * the ground behind.
 */
import { Color, DoubleSide, MeshBasicNodeMaterial, NormalBlending, Vector2, Vector3, Vector4, type DataTexture } from 'three/webgpu'
import {
  Fn,
  abs,
  attribute,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  cameraWorldMatrix,
  clamp,
  cos,
  cross,
  float,
  floor,
  fract,
  instanceIndex,
  ivec2,
  length,
  max,
  min,
  mix,
  mod,
  normalize,
  positionGeometry,
  select,
  sin,
  smoothstep,
  step,
  textureLoad,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { MaterialHandle } from './handle'
import { keepMotion } from './lib/motion'
import { gouacheLight } from './lib/gouache-light'
import { cloudShadowLight } from '../../lighting/cloud-shadow'
import { deckLight } from '../../lighting/painted-clouds'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { AIR_LOOK } from '../../painterly/look/air'
import { CURTAIN_MOST_LEAN } from '../../weather/rain'

const look = AIR_LOOK.particles
/** A quad turned to the eye faces back along the view. */
const FACING_EYE = vec3(0, 0, 1)

/** The painted colour `albedo` under the gouache light, for a quad facing the eye that lets `translucency` of the light through; in the clouds' shadow, as rain under a deck is. */
function painted(frame: FrameUniforms, albedo: Node<'vec3'>, translucency: number): Node<'vec3'> {
  return gouacheLight({ albedo, normal: FACING_EYE, translucency: float(translucency), frame, sunVisibility: cloudShadowLight(frame) })
}

/** 1 past `nearBlurMetres` of `near`, rising to `nearBlur` at it: how much wider and fainter a particle is drawn by the eye. */
function nearBlur(dist: Float, near: Float): Float {
  return mix(float(look.nearBlur), float(1), smoothstep(near, near.add(look.nearBlurMetres), dist))
}

type Float = Node<'float'>
type Vec3 = Node<'vec3'>


/** Per instance of the rain and snow fields: a point in the unit cube, and for rain a random number for size and speed. */
export const PRECIPITATION_SEED = 'aSeed'
/** Per curtain: foot x and z, foot height (world Y), width; birth second, life in seconds, a random number. */
export const CURTAIN_PLACE = 'aCurtain'
export const CURTAIN_LIFE = 'aLife'

function blended(name: string): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial()
  material.name = name
  material.transparent = true
  material.depthWrite = false
  material.blending = NormalBlending
  material.fog = false
  return material
}

export function createRainUniforms(radius: number, ground: DataTexture) {
  return {
    /** Half the side of the box the drops fill around the camera, metres. */
    radius: uniform(radius),
    time: uniform(0),
    /** Wind displacement so far, wrapped into the box by the CPU, metres. */
    drift: uniform(new Vector3()),
    /** Wind now, m/s. */
    wind: uniform(new Vector3()),
    /** Camera velocity in m/s: a streak is the drop's motion relative to the eye. */
    cameraVelocity: uniform(new Vector3()),
    /** Terminal fall speed of an average drop, m/s. */
    speed: uniform(8),
    /** Seconds a streak spans, like a camera shutter. */
    exposure: uniform(1 / 30),
    /** World size of one screen pixel one metre from the camera. */
    pixel: uniform(0.001),
    /** Distance where drops start to show, metres. */
    inner: uniform(2.5),
    /** Share of the instances shown, 0 to 1; drops past it fade out by rank over `rankBand`. */
    density: uniform(0),
    rankBand: uniform(0.06),
    count: uniform(1),
    /** Drop width in metres at seed 0 and 1. */
    width: uniform(new Vector2(0.004, 0.007)),
    /** Floor heights round the camera, world Y, one float per cell. */
    ground,
    /** Ground grid: x and z of cell (0, 0), one over the cell size, cells per side. */
    groundMap: uniform(new Vector4(0, 0, 1, 0)),
    color: uniform(new Color(1, 1, 1)),
    opacity: uniform(0.5),
  }
}
export type RainUniforms = ReturnType<typeof createRainUniforms>

/** Floor height at world (x, z), filtered by hand because float textures are not filterable everywhere; very low off the grid. */
function groundAt(u: RainUniforms, xz: Node<'vec2'>): Float {
  const map = u.groundMap
  const t = xz.sub(map.xy).mul(map.z)
  const last = map.w.sub(1)
  const off = t.x.lessThan(0).or(t.y.lessThan(0)).or(t.x.greaterThan(last)).or(t.y.greaterThan(last)).or(map.w.lessThan(1.5))
  const b = min(floor(max(t, vec2(0))), vec2(map.w.sub(2)))
  const f = t.sub(b)
  const cell = (dx: number, dy: number) => textureLoad(u.ground, ivec2(b.add(vec2(dx, dy)))).r
  const h = mix(mix(cell(0, 0), cell(1, 0), f.x), mix(cell(0, 1), cell(1, 1), f.x), f.y)
  return select(off, float(-1e5), h)
}

/**
 * Rain streaks; with `splash`, every fourth instance is a ring on the
 * ground instead. The streak is where the drop went during one exposure as
 * seen by a moving eye, so flying fast slants the rain toward the camera.
 */
export function createRainMaterial(frame: FrameUniforms, u: RainUniforms, splash: boolean, name: string): MaterialHandle<MeshBasicNodeMaterial> {
  const material = blended(name)
  // Streaks turn to the camera and rings lie flat, so which face shows depends on the view.
  material.side = DoubleSide
  const seed = attribute<'vec4'>(PRECIPITATION_SEED, 'vec4')
  const quad = positionGeometry.xy
  const side = u.radius.mul(2)
  const corner = cameraPosition.sub(u.radius)
  const id = float(instanceIndex)
  // Drops come and go by rank as the density changes, so a thinning shower never pops a drop mid-fall.
  const shown = float(1).sub(smoothstep(u.density.sub(u.rankBand), u.density, id.div(u.count)))
  const speed = u.speed.mul(seed.w.mul(0.35).add(0.8))
  const isSplash = splash ? step(2.5, mod(id, 4)) : float(0)

  const streak = Fn(() => {
    const fall = seed.xyz.mul(side).add(u.drift).sub(vec3(0, u.time.mul(speed), 0))
    const world = corner.add(mod(fall.sub(corner), side)).toVar()
    const toCamera = cameraPosition.sub(world)
    const dist = length(toCamera)
    const rel = vec3(u.wind.x, speed.negate(), u.wind.z).sub(u.cameraVelocity)
    const relLength = length(rel)
    const axis = select(relLength.greaterThan(1e-3), rel.div(max(relLength, 1e-3)), vec3(0, -1, 0))
    const reach = clamp(relLength.mul(u.exposure), 0.12, look.rainStroke)
    const acrossRaw = cross(axis, toCamera)
    const acrossLength = length(acrossRaw)
    const across = select(acrossLength.greaterThan(1e-4), acrossRaw.div(max(acrossLength, 1e-4)), vec3(1, 0, 0))
    // Keep rain streaks wide enough to stay readable through TAAU/TRAA during rain and storms.
    const real = mix(u.width.x, u.width.y, seed.w)
    const pixelWide = dist.mul(u.pixel).mul(2.1)
    const blur = nearBlur(dist, u.inner)
    const fade = float(1).sub(smoothstep(u.radius.mul(0.65), u.radius, dist))
      .mul(smoothstep(u.inner, u.inner.mul(1.5), dist))
      .mul(step(groundAt(u, world.xz), world.y))
      .mul(clamp(real.div(pixelWide).mul(2.5).add(0.58), 0, 1))
      .div(mix(float(1), blur, float(0.55)))
    const placed = world.add(across.mul(quad.x.mul(max(real, pixelWide)).mul(blur))).add(axis.mul(quad.y.mul(reach)))
    return vec4(placed, fade)
  })()

  const ring = Fn(() => {
    const cycle = u.time.mul(2.5).add(seed.w.mul(13))
    const round = floor(cycle)
    const hash = (p: Node<'vec2'>) => fract(sin(p.dot(vec2(127.1, 311.7))).mul(43758.5453))
    const r = vec2(hash(seed.xz.mul(91).add(round.mul(0.37))), hash(seed.zy.mul(57).add(round.mul(0.71))))
    const xz = corner.xz.add(mod(r.mul(side).sub(corner.xz), side))
    const ground = groundAt(u, xz)
    const phase = fract(cycle)
    const centre = vec3(xz.x, ground.add(0.04), xz.y)
    const dist = length(centre.sub(cameraPosition))
    const size = phase.mul(0.22).add(0.06).mul(2)
    const fade = float(1).sub(smoothstep(u.radius.mul(0.7), u.radius, dist))
      .mul(smoothstep(u.inner, u.inner.add(1.5), dist))
      .mul(step(-1e4, ground))
      .mul(float(1).sub(phase))
    return vec4(centre.add(vec3(quad.x.mul(size), 0, quad.y.mul(size))), fade)
  })()

  const placed = mix(streak, ring, isSplash)
  const vFade = varying(placed.w.mul(shown))
  const vKind = varying(isSplash)
  material.positionNode = placed.xyz
  keepMotion(material)
  // Lift rain slightly with sky light so silver-blue streaks remain visible against dark storm clouds.
  material.colorNode = painted(frame, vec3(1).mul(u.color), 0.7).add(vec3(1).mul(frame.skyLight).mul(0.28))
  material.opacityNode = Fn(() => {
    const r = length(quad).mul(2)
    const ringAlpha = float(1).sub(smoothstep(0, 0.18, abs(r.sub(0.8)))).mul(1.2)
    // Ascending smoothstep edges for WGSL safety: rounded ends and soft sides.
    const streakAlpha = float(1).sub(smoothstep(0.15, 0.5, abs(quad.y))).mul(float(1).sub(smoothstep(0.05, 0.5, abs(quad.x))))
    return min(u.opacity.mul(1.45).mul(vFade).mul(mix(max(streakAlpha, 0), ringAlpha, vKind)), 1)
  })()
  return { material, dispose: () => material.dispose() }
}

export function createSnowUniforms(radius: number) {
  return {
    /** World offset of the whole field, advanced by the fall and the wind, wrapped by the CPU. */
    offset: uniform(new Vector3()),
    radius: uniform(radius),
    time: uniform(0),
    pixel: uniform(0.001),
    color: uniform(new Color(1, 1, 1)),
    opacity: uniform(0.9),
  }
}
export type SnowUniforms = ReturnType<typeof createSnowUniforms>

/** Flakes as soft round daubs facing the camera, of varied size, at least about a pixel and a half wide, swaying as they fall. */
export function createSnowMaterial(frame: FrameUniforms, u: SnowUniforms): MaterialHandle<MeshBasicNodeMaterial> {
  const material = blended('snow')
  const seed = attribute<'vec3'>(PRECIPITATION_SEED, 'vec3')
  const quad = positionGeometry.xy
  const side = u.radius.mul(2)
  const corner = cameraPosition.sub(u.radius)
  const phase = seed.x.mul(37).add(seed.z.mul(11))
  const fixed = seed.mul(side).add(u.offset)
  const world = corner.add(mod(fixed.sub(corner), side))
    .add(vec3(sin(u.time.mul(0.7).add(phase)), 0, cos(u.time.mul(0.5).add(phase.mul(1.3)))).mul(0.6))
  const dist = length(cameraPosition.sub(world))
  const blur = nearBlur(dist, float(0.6))
  const fade = float(1).sub(smoothstep(u.radius.mul(0.6), u.radius, dist)).mul(smoothstep(0.6, 2, dist)).div(blur)
  const size = max(mix(look.snowSmall, look.snowLarge, seed.y).mul(0.085), dist.mul(u.pixel).mul(1.8)).mul(blur)
  const right = cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz
  const up = cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz
  material.positionNode = world.add(right.mul(quad.x.mul(size)).add(up.mul(quad.y.mul(size))))
  keepMotion(material)
  const vFade = varying(fade)
  material.colorNode = painted(frame, vec3(1).mul(u.color), 0.8)
  material.opacityNode = Fn(() => {
    const r = length(quad).mul(2)
    return u.opacity.mul(vFade).mul(float(1).sub(smoothstep(0.25, 1, r)))
  })()
  return { material, dispose: () => material.dispose() }
}

export function createCurtainUniforms() {
  return {
    time: uniform(0),
    /** Wind now, m/s: the foot of a curtain trails downwind of its top. */
    wind: uniform(new Vector3()),
    speed: uniform(8),
    fade: uniform(14),
    /** Nearest and farthest a curtain shows, metres. */
    range: uniform(new Vector2(1600, 6500)),
    /** The curtain's colour over the haze behind it (`curtainShade`). */
    shade: uniform(0.82),
    opacity: uniform(0),
  }
}
export type CurtainUniforms = ReturnType<typeof createCurtainUniforms>

/**
 * Distant rain: one card per curtain from below the ground up to the cloud
 * base (`curtainTop`), turned to the camera about Y and leaning downwind. Its
 * alpha is `curtainProfile` in `weather/rain.ts`.
 */
export function createCurtainMaterial(frame: FrameUniforms, u: CurtainUniforms): MaterialHandle<MeshBasicNodeMaterial> {
  const material = blended('rain-curtains')
  material.side = DoubleSide
  const place = attribute<'vec4'>(CURTAIN_PLACE, 'vec4')
  const life = attribute<'vec3'>(CURTAIN_LIFE, 'vec3')
  const quad = positionGeometry.xy
  const foot = vec3(place.x, place.z, place.y)
  const v = quad.y.add(0.5)
  const level = cameraPosition.xz.sub(foot.xz)
  const dist = length(level)
  const dir = level.div(max(dist, 1e-3))
  const right = vec3(dir.y.negate(), 0, dir.x)
  const width = place.w.mul(v.mul(0.3).add(0.85))
  const deckShows = frame.cloudDeck.x.greaterThan(0)
  const top = select(deckShows, min(frame.cloudBaseY, frame.cloudDeck.z), frame.cloudBaseY)
  const height = max(top.sub(foot.y), 1)
  const wind = u.wind.xz.div(u.speed)
  const windLength = length(wind)
  const lean = select(windLength.greaterThan(1e-3), wind.div(max(windLength, 1e-3)).mul(min(windLength, 1.6).mul(CURTAIN_MOST_LEAN / 1.6)), vec2(0))
  const world = foot.add(right.mul(quad.x.mul(width))).add(vec3(0, v.mul(height), 0)).sub(vec3(lean.x, 0, lean.y).mul(v.mul(height)))
  const age = u.time.sub(life.x)
  const fade = smoothstep(0, u.fade, age)
    .mul(float(1).sub(smoothstep(life.y.sub(u.fade), life.y, age)))
    .mul(smoothstep(u.range.x.mul(0.55), u.range.x, dist))
    .mul(float(1).sub(smoothstep(u.range.y, u.range.y.mul(1.4), dist)))
    // From inside or above the cloud the curtains below it are hidden.
    .mul(float(1).sub(smoothstep(top.sub(300), top, cameraPosition.y)))
  material.positionNode = world
  keepMotion(material)
  const vFade = varying(fade)
  const vSeed = varying(life.z)
  const vUv = varying(vec2(quad.x.add(0.5), v))
  // The foot greys into the haze like the far land; the top meets the deck in the deck's own light.
  const underDeck = select(deckShows, deckLight(frame), vec3(1).mul(frame.hazeColor))
  material.colorNode = mix(vec3(1).mul(frame.hazeColor), underDeck, smoothstep(0.3, 1, vUv.y)).mul(u.shade)
  material.opacityNode = Fn(() => {
    const x = vUv.x
    const y = vUv.y
    const s = vSeed.mul(40)
    const edge = sin(y.mul(3).add(s)).mul(0.06).add(sin(y.mul(7).add(s.mul(1.7))).mul(0.03))
    const body = smoothstep(0, 0.42, x.add(edge)).mul(float(1).sub(smoothstep(0.58, 1, x.sub(edge))))
    const footFade = smoothstep(0, 0.6, y)
    const topFade = float(1).sub(smoothstep(0.96, 1, y))
    const streaks = sin(x.mul(11).add(s).add(y.mul(2.5))).mul(sin(x.mul(4.3).sub(s.mul(0.6)))).mul(0.18).add(0.82)
    const spells = sin(y.mul(4).add(u.time.mul(0.35)).add(s.mul(0.3))).mul(0.15).add(0.85)
    return min(u.opacity.mul(vFade).mul(body).mul(footFade).mul(topFade).mul(streaks).mul(spells), 1)
  })()
  return { material, dispose: () => material.dispose() }
}

export function createStreakUniforms() {
  return {
    time: uniform(0),
    /** 0 at cruise speed to 1 at full speed. */
    strength: uniform(0),
    aspect: uniform(16 / 9),
    /** Drawing buffer height, pixels. */
    height: uniform(1080),
    color: uniform(new Color(1, 1, 1)),
  }
}
export type StreakUniforms = ReturnType<typeof createStreakUniforms>

/** Per streak: three random numbers. */
export const STREAK_SEED = 'aSeed'

/** Speed lines drawn in clip space near the screen edges, over everything. */
export function createStreakMaterial(u: StreakUniforms): MaterialHandle<MeshBasicNodeMaterial> {
  const material = blended('speed-streaks')
  material.depthTest = false
  const seed = attribute<'vec3'>(STREAK_SEED, 'vec3')
  const quad = positionGeometry.xy
  const hash = (n: Float) => fract(sin(n.mul(12.9898).add(4.1414)).mul(43758.5453))
  const period = seed.z.mul(0.3).add(0.28)
  const clock = u.time.div(period).add(seed.x.mul(17))
  const cycle = floor(clock)
  const k = clock.sub(cycle)
  const angle = hash(cycle.add(seed.y.mul(101))).mul(6.2832)
  // Radius on the ellipse that touches the screen edges: 1 is an edge's middle.
  const radius = hash(cycle.mul(1.7).add(seed.x.mul(53))).mul(0.3).add(0.72).add(k.mul(0.35))
  const onEllipse = vec2(cos(angle).mul(u.aspect), sin(angle))
  const dir = normalize(onEllipse)
  const perp = vec2(dir.y.negate(), dir.x)
  const len = u.strength.mul(0.26).add(0.06).mul(hash(cycle.add(7).add(seed.z.mul(31))).mul(0.6).add(0.7))
  const width = seed.y.add(1.2).mul(2).div(u.height)
  const p = onEllipse.mul(radius).add(dir.mul(quad.y.mul(len))).add(perp.mul(quad.x.mul(width)))
  material.vertexNode = vec4(p.x.div(u.aspect), p.y, 0, 1)
  const vAlpha = varying(u.strength.mul(sin(k.mul(3.14159))).mul(smoothstep(0.7, 0.9, radius)).mul(seed.z.mul(0.12).add(0.1)))
  material.colorNode = u.color
  material.opacityNode = vAlpha.mul(float(1).sub(abs(quad.y).mul(2))).mul(float(1).sub(abs(quad.x).mul(1.4)))
  return { material, dispose: () => material.dispose() }
}

/** Per mote and per leaf: a point in the unit cube and a random number for size, colour and phase. */
export const DRIFTER_SEED = 'aSeed'

export function createMoteUniforms(radius: number) {
  return {
    /** World offset of the whole field, advanced by the wind, wrapped by the CPU. */
    offset: uniform(new Vector3()),
    /** Half the side of the box the motes fill round the camera, metres. */
    radius: uniform(radius),
    time: uniform(0),
    pixel: uniform(0.001),
    /** Mote size, metres. */
    size: uniform(0.03),
    /** Share of the motes shown, 0 to 1; the rest fade out by rank. */
    shown: uniform(0),
    count: uniform(1),
    /** Painted colour, linear. */
    color: uniform(new Color(1, 1, 1)),
    /** Opacity away from the sun and in a sunbeam toward it, and the beam's tightness. */
    shade: uniform(0.12),
    beam: uniform(0.75),
    beamTightness: uniform(5),
  }
}
export type MoteUniforms = ReturnType<typeof createMoteUniforms>

/**
 * Pollen and dust: tiny soft dots drifting and bobbing on the wind, faint
 * against the light and glowing where the eye looks toward the sun through
 * them, as dust does in a sunbeam.
 */
export function createMoteMaterial(frame: FrameUniforms, u: MoteUniforms): MaterialHandle<MeshBasicNodeMaterial> {
  const material = blended('pollen-dust')
  const seed = attribute<'vec4'>(DRIFTER_SEED, 'vec4')
  const quad = positionGeometry.xy
  const side = u.radius.mul(2)
  const corner = cameraPosition.sub(u.radius)
  const phase = seed.w.mul(6.2832)
  const fixed = seed.xyz.mul(side).add(u.offset)
  const bob = vec3(sin(u.time.mul(0.31).add(phase)), sin(u.time.mul(0.23).add(phase.mul(1.7))).mul(0.6), cos(u.time.mul(0.27).add(phase.mul(0.6)))).mul(0.5)
  const world = corner.add(mod(fixed.sub(corner), side)).add(bob)
  const toMote = world.sub(cameraPosition)
  const dist = length(toMote)
  const rank = float(1).sub(smoothstep(u.shown.sub(0.05), u.shown, float(instanceIndex).div(u.count)))
  const fade = float(1).sub(smoothstep(u.radius.mul(0.6), u.radius, dist)).mul(smoothstep(0.4, 1.5, dist)).mul(rank)
  const size = max(u.size.mul(seed.w.mul(0.8).add(0.6)), dist.mul(u.pixel).mul(1.5))
  const right = cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz
  const up = cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz
  material.positionNode = world.add(right.mul(quad.x.mul(size)).add(up.mul(quad.y.mul(size))))
  keepMotion(material)
  const toSun = max(toMote.div(max(dist, 1e-3)).dot(frame.sunDirection), 0)
  const day = smoothstep(0, 0.08, frame.sunDirection.y).mul(float(1).sub(frame.night))
  const vAlpha = varying(fade.mul(mix(u.shade, u.beam, toSun.pow(u.beamTightness))).mul(day))
  material.colorNode = painted(frame, vec3(1).mul(u.color), 1)
  material.opacityNode = Fn(() => vAlpha.mul(float(1).sub(smoothstep(0.2, 1, length(quad).mul(2)))))()
  return { material, dispose: () => material.dispose() }
}

export function createLeafUniforms(radius: number) {
  return {
    /** World offset of the whole field, advanced by the fall and the wind, wrapped by the CPU. */
    offset: uniform(new Vector3()),
    radius: uniform(radius),
    time: uniform(0),
    /** Leaf length, metres. */
    size: uniform(0.07),
    /** Share of the leaves shown, 0 to 1; the rest fade out by rank. */
    shown: uniform(0),
    count: uniform(1),
    /** Painted colours, linear: each leaf picks one between them. */
    gold: uniform(new Color(1, 0.8, 0.3)),
    rust: uniform(new Color(0.7, 0.3, 0.1)),
  }
}
export type LeafUniforms = ReturnType<typeof createLeafUniforms>

/** Autumn leaves tumbling down: each turns about the vertical and rocks over as it falls, swaying on the air. */
export function createLeafMaterial(frame: FrameUniforms, u: LeafUniforms): MaterialHandle<MeshBasicNodeMaterial> {
  const material = blended('falling-leaves')
  material.side = DoubleSide
  const seed = attribute<'vec4'>(DRIFTER_SEED, 'vec4')
  const quad = positionGeometry.xy
  const side = u.radius.mul(2)
  const corner = cameraPosition.sub(u.radius)
  const phase = seed.w.mul(6.2832)
  const fixed = seed.xyz.mul(side).add(u.offset)
  const sway = vec3(sin(u.time.mul(0.9).add(phase)), 0, cos(u.time.mul(0.7).add(phase.mul(1.3)))).mul(0.7)
  const world = corner.add(mod(fixed.sub(corner), side)).add(sway)
  const dist = length(world.sub(cameraPosition))
  const rank = float(1).sub(smoothstep(u.shown.sub(0.05), u.shown, float(instanceIndex).div(u.count)))
  const fade = float(1).sub(smoothstep(u.radius.mul(0.6), u.radius, dist)).mul(smoothstep(0.5, 1.5, dist)).mul(rank)
  // Two unit vectors at right angles span the leaf: turned by `spin` about the vertical and rocked by `rock`.
  const spin = u.time.mul(seed.x.mul(1.4).add(0.6)).add(phase)
  const rock = sin(u.time.mul(seed.z.mul(2).add(1.5)).add(phase.mul(2.1))).mul(1.1)
  const along = vec3(cos(spin), 0, sin(spin))
  const across = vec3(sin(spin).negate().mul(cos(rock)), sin(rock), cos(spin).mul(cos(rock)))
  const size = u.size.mul(seed.y.mul(0.6).add(0.7))
  material.positionNode = world.add(along.mul(quad.y.mul(size))).add(across.mul(quad.x.mul(size.mul(0.6))))
  keepMotion(material)
  const vFade = varying(fade)
  const vTone = varying(seed.z)
  material.colorNode = painted(frame, mix(vec3(1).mul(u.gold), vec3(1).mul(u.rust), vTone), 0.5)
  material.opacityNode = Fn(() => {
    // A leaf: widest in the middle, pointed at both ends, with soft edges.
    const halfWidth = float(0.42).mul(float(1).sub(quad.y.mul(2).pow(2)).max(0).sqrt())
    return vFade.mul(float(1).sub(smoothstep(halfWidth.sub(0.08), halfWidth, abs(quad.x))))
  })()
  return { material, dispose: () => material.dispose() }
}
