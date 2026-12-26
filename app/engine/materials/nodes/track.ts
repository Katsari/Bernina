/**
 * The railway's own materials: the track chunks with their ballast, rails
 * and sleepers, the stone of walls, viaducts and portals, catenary masts and
 * steel bridges (`createTrackMaterial`); the contact wires as ribbons a pixel
 * wide at least (`createWireMaterial`); the tunnel tubes, lit from inside
 * (`createTubeMaterial`); the dark mouths of far tunnels; and the pasture
 * fences. Surface kinds and attributes are in `track-surfaces.ts`.
 */
import { DoubleSide, MeshBasicNodeMaterial, type Node } from 'three/webgpu'
import { GouacheMaterial } from './lib/gouache-light'
import {
  Discard,
  Fn,
  abs,
  attribute,
  cameraPosition,
  clamp,
  cross,
  float,
  floor,
  fract,
  frontFacing,
  length,
  luminance,
  max,
  mix,
  mx_noise_float,
  normalWorld,
  normalize,
  positionLocal,
  positionWorld,
  select,
  smoothstep,
  step,
  uniform,
  vec2,
  vec3,
} from 'three/tsl'
import { Color } from 'three'
import { palette } from '../../palette'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { MaterialHandle } from './handle'
import { ballastStones, coursedStone, masonryHash } from './lib/masonry'
import { trainLampLight } from './lib/tunnel-lamps'
import {
  MASONRY_ATTRIBUTE,
  SURFACE_BALLAST,
  SURFACE_RAIL,
  SURFACE_RING,
  SURFACE_SLEEPER,
  SURFACE_STONE,
  TUBE_SURFACE,
  TUNNEL_ATTRIBUTE,
  WIRE_SIDE,
  WIRE_TANGENT,
} from './track-surfaces'
import { perFrame } from './lib/per-frame'
import { GALLERY_PILLAR, PILLAR_SPACING } from '../../track/tunnel-plan'
import { keepMotion } from './lib/motion'

function linear(hex: number): Node<'vec3'> {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

/** 1 where `kind` is `value`, else 0. */
function isKind(kind: Node<'float'>, value: number): Node<'float'> {
  return step(abs(kind.sub(value)), 0.5)
}

interface TrackSurface {
  color: Node<'vec3'>
  /** The soft highlight of the worn rail heads, 0 to 1. */
  gloss: Node<'float'>
}

/**
 * The shared stone and steel shading on the vertex colour `base`, by the
 * `aMasonry` kind. Every pattern is built for every fragment and chosen by
 * mask, so no derivative sits in a branch.
 */
function trackSurface(base: Node<'vec3'>): TrackSurface {
  const masonry = attribute<'vec4'>(MASONRY_ATTRIBUTE, 'vec4')
  const kind = floor(masonry.x.add(0.5))
  const ballastMask = isKind(kind, SURFACE_BALLAST)
  const ringMask = isKind(kind, SURFACE_RING)
  const stoneMask = max(isKind(kind, SURFACE_STONE), ringMask)
  const railMask = isKind(kind, SURFACE_RAIL)
  const sleeperMask = isKind(kind, SURFACE_SLEEPER)

  const stones = ballastStones(positionWorld.xz)
  const ballast = base.mul(mix(float(1), stones.tone.mul(mix(float(1), float(0.45), stones.gap)), stones.detail))

  const face = coursedStone(masonry.yz, ringMask, masonry.w)
  const blocks = base.mul(face.tint).mul(face.bevel.mul(0.07).add(0.93))
  const bloomed = mix(blocks, linear(palette.limeBloom), face.lime.mul(0.35))
  const mortared = mix(bloomed, base.mul(0.52), face.joint)
  const weathered = stoneWeathering(mix(base.mul(0.94), mortared, face.detail), masonry.yz, face.joint)
  const stone = weathered

  // The worn head is bright polished steel; the web and foot are rust with darker blotches.
  const head = step(0.5, masonry.y)
  const blotch = mx_noise_float(positionWorld.mul(0.6)).mul(0.5).add(0.5)
  const rust = linear(palette.railRust).mul(blotch.mul(0.35).add(0.75))
  const rail = mix(rust, linear(palette.railHead), head)

  const sleeper = base

  let color: Node<'vec3'> = base
  color = mix(color, ballast, ballastMask)
  color = mix(color, stone, stoneMask)
  color = mix(color, rail, railMask)
  color = mix(color, sleeper, sleeperMask)

  return { color, gloss: head.mul(railMask) }
}

/**
 * Weather on old stone: dark rain streaks running down the faces from the
 * copings, moss on surfaces that face up or north and deep in the joints,
 * and a slightly greener cast low on every wall. `uv` is the face's along
 * and up coordinates in metres.
 */
function stoneWeathering(stone: Node<'vec3'>, uv: Node<'vec2'>, joint: Node<'float'>): Node<'vec3'> {
  const n = normalize(normalWorld)
  const streakNoise = mx_noise_float(vec3(uv.x.mul(2.6), uv.y.mul(0.12), 0.5)).mul(0.5).add(0.5)
  const streak = smoothstep(0.55, 0.85, streakNoise).mul(float(1).sub(abs(n.y)))
  let out = mix(stone, stone.mul(vec3(0.62, 0.62, 0.6)), streak.mul(0.45))
  const patches = mx_noise_float(positionWorld.mul(0.9)).mul(0.5).add(0.5)
  const up = smoothstep(0.35, 0.85, n.y)
  const north = smoothstep(0.2, 0.9, n.z.negate()).mul(float(1).sub(up))
  const moss = smoothstep(0.35, 0.75, patches).mul(up.mul(0.75).add(north.mul(0.35))).add(joint.mul(patches).mul(0.35))
  const mossColour = linear(palette.moss).mul(patches.mul(0.4).add(0.8))
  out = mix(out, mossColour, clamp(moss, 0, 0.8))
  return out
}

/** Track chunks, bridges, portals, walls and masts: `aMasonry` and the vertex colour, linear. */
export function createTrackMaterial(frame: FrameUniforms): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = 'track'
  const surface = trackSurface(attribute<'vec3'>('color', 'vec3'))
  material.colorNode = surface.color
  material.surface.gloss = surface.gloss
  return { material, dispose: () => material.dispose() }
}

export interface WireMaterial extends MaterialHandle<GouacheMaterial> {
  /** Set each frame: the height of one drawn pixel at 1 m from the eye, metres (2 tan(fov / 2) over the scene height in pixels). */
  pixel: { value: number }
}

/** Metres. A contact wire is about 12 mm thick; past `WIRE_FADE_TO` none is drawn. */
const WIRE_RADIUS = 0.006
const WIRE_FADE_FROM = 300
const WIRE_FADE_TO = 420
/** Coverage of a wire thinner than the one pixel it is drawn at: its true share of the pixel, never less than this. */
const WIRE_LEAST_COVER = 0.3

/** A wire kind other than the contact wire: its name, radius and fade in metres, and its colour. */
export interface WireOptions {
  name?: string
  radius?: number
  fadeFrom?: number
  fadeTo?: number
  colour?: number
}

/**
 * Wires as ribbons turned to the camera: each vertex moves off the wire
 * along `WIRE_SIDE`, at least half a drawn pixel, so a wire never breaks up
 * into dashes; thinner than a pixel, it fades to its true coverage instead. The world origin must be the mesh origin. The ribbon widens
 * with distance from the eye, so a wire mesh must not cast shadows: seen from
 * the sun it would be metres wide.
 */
export function createWireMaterial(frame: FrameUniforms, options: WireOptions = {}): WireMaterial {
  const radius = options.radius ?? WIRE_RADIUS
  const fadeFrom = options.fadeFrom ?? WIRE_FADE_FROM
  const fadeTo = options.fadeTo ?? WIRE_FADE_TO
  const material = new GouacheMaterial(frame)
  material.name = options.name ?? 'catenary-wires'
  material.side = DoubleSide
  const pixel = perFrame(uniform(0.001))
  const tangent = attribute<'vec3'>(WIRE_TANGENT, 'vec3')
  const side = attribute<'float'>(WIRE_SIDE, 'float')
  material.positionNode = Fn(() => {
    const toCamera = cameraPosition.sub(positionLocal)
    const distance = length(toCamera)
    const across = cross(tangent, toCamera)
    const acrossLength = length(across)
    const unit = select(acrossLength.greaterThan(1e-5), across.div(max(acrossLength, 1e-5)), vec3(0, 1, 0))
    const half = max(float(radius), distance.mul(pixel).mul(0.5)).mul(step(distance, fadeTo))
    return positionLocal.add(unit.mul(side).mul(half))
  })()
  keepMotion(material)
  // Blended, not dithered: discarding pixels of a line one pixel wide breaks it into dashes.
  // Without depth, the haze and the cloud composite treat the pixel as what lies behind the wire.
  material.transparent = true
  material.depthWrite = false
  const eyeDistance = length(cameraPosition.sub(positionWorld))
  const fade = float(1).sub(smoothstep(fadeFrom, fadeTo, eyeDistance))
  const cover = clamp(float(radius * 2).div(eyeDistance.mul(pixel)), WIRE_LEAST_COVER, 1)
  material.colorNode = linear(options.colour ?? palette.catenaryWire)
  material.opacityNode = cover.mul(fade)
  return { material, pixel, dispose: () => material.dispose() }
}

/**
 * The tunnel tube. Inside, the sun and sky do not reach, so the inner faces
 * are black to the lights and glow instead with the daylight carried in from
 * the mouths and gallery openings (`aTunnel.x` of the haze colour) and with
 * the windows and head lamps of trains passing through. The
 * outer faces, seen only where a shallow tube breaks the ground, are lit like
 * any rock outdoors.
 */
export function createTubeMaterial(frame: FrameUniforms): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = 'tunnel-tube'
  material.side = DoubleSide
  const tunnel = attribute<'vec4'>(TUNNEL_ATTRIBUTE, 'vec4')
  const day = tunnel.x
  const kind = floor(tunnel.y.add(0.5))
  const s = tunnel.z
  const v = tunnel.w
  const base = attribute<'vec3'>('color', 'vec3')
  const surface = trackSurface(base)

  // Blasted rock: drill marks along the tunnel, damp streaks down the walls, slabs of a metre or two.
  const drill = smoothstep(0.35, 0.5, abs(fract(s.mul(0.9).add(masonryHash(vec2(floor(v.mul(1.3)), 1)).mul(3))).sub(0.5)))
  const streak = smoothstep(0.62, 0.9, masonryHash(vec2(floor(s.mul(1.7)), 7))).mul(float(1).sub(smoothstep(1.5, 5.5, v)))
  const grain = masonryHash(floor(vec2(s, v).mul(6)))
  const slab = masonryHash(floor(vec2(s.div(1.7).add(floor(v.div(0.9)).mul(0.37)), v.div(0.9))))
  const rock = base.mul(slab.mul(0.5).add(0.72)).mul(grain.mul(0.12).add(0.92).sub(drill.mul(0.1))).mul(streak.mul(-0.35).add(1))
  // Gallery concrete: board marks and the joints of each pour.
  const board = abs(fract(v.mul(3.3)).sub(0.5))
  const pour = float(1).sub(smoothstep(0, 0.03, abs(fract(s.div(9)).sub(0.5)).sub(0.47)))
  const concrete = base.mul(smoothstep(0.4, 0.5, board).mul(0.05).add(0.95).sub(pour.mul(0.18)))
  // Sleepers every 0.6 m across the tube's own ballast.
  const sleeper = step(abs(fract(s.div(0.6)).sub(0.5)), 0.2).mul(step(abs(v), 1))
  const bed = mix(surface.color, linear(palette.sleeperShade), sleeper)
  const niche = base.mul(v.mul(0.45).add(0.55))

  const isRock = isKind(kind, TUBE_SURFACE.rock)
  const isConcrete = max(isKind(kind, TUBE_SURFACE.concrete), isKind(kind, TUBE_SURFACE.opening))
  const isBed = isKind(kind, TUBE_SURFACE.bed)
  const isNiche = isKind(kind, TUBE_SURFACE.niche)
  let albedo: Node<'vec3'> = surface.color
  albedo = mix(albedo, rock, isRock)
  albedo = mix(albedo, concrete, isConcrete)
  albedo = mix(albedo, bed, isBed)
  albedo = mix(albedo, niche, isNiche)

  // Where a shallow tube breaks the ground, its outside reads as weathered rock.
  const outside = linear(palette.rock).mul(masonryHash(floor(positionWorld.xz.mul(0.7))).mul(0.25).add(0.85))
  // A gallery's inside sits in the shade of its roof and the hill: grey daylight, not the blue of the open sky.
  const shaded = mix(frame.hazeColor, vec3(luminance(frame.hazeColor)), 0.75).mul(0.55)
  const daylight = mix(frame.hazeColor.mul(1.1), shaded, isConcrete)
  // Never quite black: a trace of light that travels in along the tube. Wet rock gives the light back as a sheen.
  const light = daylight.mul(day).add(vec3(0.010, 0.011, 0.013)).add(trainLampLight(frame, positionWorld, normalize(normalWorld)))
  const inside = albedo.mul(light).mul(streak.mul(isRock).mul(0.6).add(1))
  // Gallery openings between the pillars are cut out, so the valley shows through; the stone pillars outside frame them.
  const bay = step(abs(fract(s.div(PILLAR_SPACING)).sub(0.5)), 0.5 - GALLERY_PILLAR.half / PILLAR_SPACING)
  const opening = bay.mul(smoothstep(0.75, 0.95, v)).mul(float(1).sub(smoothstep(4.3, 4.6, v))).mul(isKind(kind, TUBE_SURFACE.opening))

  material.colorNode = Fn(() => {
    Discard(opening.greaterThan(0.5))
    return select(frontFacing, vec3(0), outside)
  })()
  material.emissiveNode = select(frontFacing, inside, vec3(0))
  return { material, dispose: () => material.dispose() }
}

/** The filled-in opening of a far tunnel whose tube is not built. */
export function createMouthMaterial(): MaterialHandle<MeshBasicNodeMaterial> {
  const material = new MeshBasicNodeMaterial()
  material.name = 'tunnel-mouths'
  material.colorNode = linear(palette.tunnelMouth)
  return { material, dispose: () => material.dispose() }
}

/** Pasture fences and gates: weathered larch in the vertex colour. */
export function createFenceMaterial(frame: FrameUniforms): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = 'fences'
  material.colorNode = attribute<'vec3'>('color', 'vec3')
  return { material, dispose: () => material.dispose() }
}
