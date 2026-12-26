/**
 * The train interiors as gouache node materials: the ridden car
 * and its neighbour through an open gangway (`ride`, `rideGlass`,
 * `frosted`), drawn round the eye in front of the world
 * (`lib/near-layer.ts`), and the cut-down interiors seen through the glass
 * of passing cars (`outside`). `aSurface` picks a soft painted pattern
 * (`train/interiors/surfaces.ts`), worked out from the mesh's own
 * coordinates so it stays on a seat wherever the seat is placed.
 */
import { Color, Matrix4, Vector3, type Node } from 'three/webgpu'
import {
  Discard,
  Fn,
  abs,
  attribute,
  cameraPosition,
  clamp,
  dot,
  float,
  floor,
  fract,
  length,
  max,
  mix,
  normalGeometry,
  normalWorld,
  normalize,
  positionGeometry,
  positionView,
  positionWorld,
  pow,
  reflect,
  screenCoordinate,
  sin,
  smoothstep,
  step,
  uniform,
  vec3,
  vec4,
} from 'three/tsl'
import { palette } from '../../palette'
import { SURFACE, SURFACE_ATTRIBUTE } from '../../train/interiors/surfaces'
import { DOOR_HEIGHT, END_DOOR_WIDTH } from '../../train/interiors/plans'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { MaterialHandle } from './handle'
import { markNearLayer, nearLayerClip } from './lib/near-layer'
import { skyMirror } from './lib/sky-mirror'
import { GouacheMaterial, GouachePhysicalMaterial } from './lib/gouache-light'
import { perFrame } from './lib/per-frame'
import { markSeeThrough } from './lib/see-through'

/** An interior seen from outside: the share of its albedo the sun and sky light. */
const OUTSIDE_DIRECT = 0.45

/** The ride interior's own near and far planes, metres from the eye. */
export const INTERIOR_NEAR = 0.05
export const INTERIOR_FAR = 40

function linear(hex: number): Node<'vec3'> {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

function isSurface(surface: Node<'float'>, value: number): Node<'float'> {
  return step(abs(surface.sub(value)), 0.5)
}

/** 1 on a thin line at every whole number of `v`, `width` its share of the period. */
function line(v: Node<'float'>, width: number): Node<'float'> {
  return smoothstep(1 - width, 1, abs(fract(v).sub(0.5)).mul(2))
}

function hash(p: Node<'vec2'>): Node<'float'> {
  const a = fract(vec3(p.x, p.y, p.x).mul(0.1031))
  const b = a.add(dot(a, a.yzx.add(33.33)))
  return fract(b.x.add(b.y).mul(b.z))
}

/** What the interiors share: the daylight share at the rider's eye, and the end door the next car is seen through. */
export function createInteriorUniforms() {
  return {
    /** 0 deep in a tunnel to 1 in the open, eased so a portal passes over about a second. */
    tunnelLight: perFrame(uniform(1)),
    /** 1 while the eye is inside the ridden car, so the next car and the gangway show only through its end door. */
    doorClip: perFrame(uniform(0)),
    /** World to the ridden car's frame (`train/interiors/plans.ts`). */
    doorToCar: perFrame(uniform(new Matrix4())),
    /** The eye in the ridden car's frame. */
    doorEye: perFrame(uniform(new Vector3())),
    /** The end door's plane along z and its sill height, in the ridden car's frame. */
    doorZ: perFrame(uniform(0)),
    doorFloor: perFrame(uniform(0)),
  }
}

export type InteriorUniforms = ReturnType<typeof createInteriorUniforms>

/** The vertex colour with the painted pattern of its `aSurface`, linear. */
function patterned(): Node<'vec3'> {
  const base = attribute<'vec3'>('color', 'vec3')
  const surface = floor(attribute<'float'>(SURFACE_ATTRIBUTE, 'float').add(0.5))
  const q = positionGeometry
  const n = normalGeometry

  const across = q.x.mul(9)
  const up = q.y.add(q.z).mul(9)
  const coolLine = max(line(across, 0.1).mul(0.35), line(up.mul(1.6), 0.14).mul(0.5))
  const dash = line(up.mul(1.6), 0.1).mul(step(0.55, fract(across.mul(2))))
  const weave = sin(q.x.mul(190)).mul(sin(q.y.add(q.z).mul(190))).mul(0.035).add(0.965)
  const fabric = mix(mix(base.mul(weave), linear(palette.threadBlue), coolLine), linear(palette.wallCream), dash.mul(0.45))

  const leather = base.mul(float(1).sub(line(q.y.add(q.z).mul(5.5), 0.08).mul(0.14)))
  const floorFleck = base.mul(step(0.82, hash(floor(q.xz.mul(34)))).mul(0.08).add(0.95))
  const carpet = base.mul(line(q.x.mul(6), 0.25).mul(0.1).add(0.93))
  const cell = fract(q.xz.mul(22)).sub(0.5)
  const perforated = base.mul(float(1).sub(float(1).sub(smoothstep(0.12, 0.2, length(cell))).mul(0.18)))
  const rib = base.mul(line(q.z.mul(16), 0.3).mul(0.12).add(0.9))
  const flatFace = step(0.6, abs(n.y))
  const stripe = line(mix(q.y, q.x, flatFace).mul(26), 0.16)
  const striped = mix(base.mul(sin(q.x.mul(210).add(q.y.mul(170))).mul(0.03).add(0.97)), linear(palette.liveryWhite), stripe.mul(0.42))
  const oak = base.mul(float(1).sub(line(q.y.mul(14), 0.1).mul(0.12)))
  const a = line(q.x.mul(0.9).add(q.z.mul(0.35)).mul(1.4), 0.05)
  const b = line(q.x.mul(0.8).sub(q.z.mul(0.4)).mul(1.1).add(0.3), 0.05)
  const c = line(q.x.mul(0.5).add(q.z.mul(0.6)).mul(0.9).add(0.6), 0.04)
  const lineFleck = base.mul(step(0.8, hash(floor(q.xz.mul(40)))).mul(0.08).add(0.94))
  const carpetLines = mix(mix(lineFleck, linear(palette.rhbRed), a.mul(0.75)), linear(palette.grisonsBlue), max(b, c).mul(0.6))

  let colour: Node<'vec3'> = base
  colour = mix(colour, fabric, isSurface(surface, SURFACE.fabric))
  colour = mix(colour, leather, isSurface(surface, SURFACE.leather))
  colour = mix(colour, floorFleck, isSurface(surface, SURFACE.floor))
  colour = mix(colour, carpet, isSurface(surface, SURFACE.carpet))
  colour = mix(colour, perforated, isSurface(surface, SURFACE.perforated))
  colour = mix(colour, rib, isSurface(surface, SURFACE.ribbed))
  colour = mix(colour, striped, isSurface(surface, SURFACE.striped))
  colour = mix(colour, oak, isSurface(surface, SURFACE.oak))
  colour = mix(colour, carpetLines, isSurface(surface, SURFACE.carpetLines))
  return colour
}

/** Soft highlight by surface: leather and oak a little, everything else matte. */
function glossOf(): Node<'float'> {
  const surface = floor(attribute<'float'>(SURFACE_ATTRIBUTE, 'float').add(0.5))
  return max(isSurface(surface, SURFACE.leather), isSurface(surface, SURFACE.oak)).mul(0.35)
}

/** The strip lamps' colour by night, warmer than by day. */
const NIGHT_LAMP = 0xffb460
/** Metres over the rail between which the night saloon brightens toward the ceiling strips. */
const CEILING_GLOW = [1.2, 3.0] as const

/** How lit the coach's own lamps are: at night, and whenever a tunnel shuts the daylight out. */
function lampsOn(frame: FrameUniforms, tunnelLight: Node<'float'>): Node<'float'> {
  return max(frame.night.mul(0.8), float(1).sub(tunnelLight))
}

/**
 * 1 where the sight line from the eye to this fragment passes through the
 * ridden car's end door, else 0; always 1 while `doorClip` is off. Drawn in
 * front of the whole world, the next car and the gangway would otherwise
 * cover the view out of the side windows near the car's end.
 */
function throughEndDoor(interior: InteriorUniforms): Node<'float'> {
  const p = interior.doorToCar.mul(vec4(positionWorld, 1)).xyz
  const eye = interior.doorEye
  const run = p.z.sub(eye.z)
  const t = interior.doorZ.sub(eye.z).div(run.add(step(abs(run), 1e-4).mul(1e-4)))
  const hit = eye.add(p.sub(eye).mul(t))
  const inside = step(abs(hit.x), END_DOOR_WIDTH / 2 + 0.005)
    .mul(step(interior.doorFloor.sub(0.005), hit.y))
    .mul(step(hit.y, interior.doorFloor.add(DOOR_HEIGHT + 0.01)))
    .mul(step(0, t))
    .mul(step(t, 1))
  return max(inside, float(1).sub(interior.doorClip))
}

export type InteriorRole = 'ride' | 'rideGlass' | 'frosted'

export interface InteriorOptions {
  /** The glass's opacity seen square on; it rises toward a glancing view, where the pane mirrors the sky. */
  faceOn?: number
  /** Drawn only through the ridden car's end door while `doorClip` is on: the next car and the gangway. */
  throughDoor?: boolean
}

/** The ridden car's materials, and with `throughDoor` those of the next car and the gangway. */
export function createInteriorMaterial(frame: FrameUniforms, interior: InteriorUniforms, role: InteriorRole, options: InteriorOptions = {}): MaterialHandle<GouachePhysicalMaterial> {
  const material = createRoleMaterial(frame, interior, role, options.faceOn ?? 0.22)
  if (options.throughDoor) {
    material.name += '-next'
    const keep = throughEndDoor(interior)
    const colour = material.colorNode!
    material.colorNode = Fn(() => {
      Discard(keep.lessThan(0.5))
      return colour
    })()
  }
  return { material, dispose: () => material.dispose() }
}

function createRoleMaterial(frame: FrameUniforms, interior: InteriorUniforms, role: InteriorRole, faceOn: number): GouachePhysicalMaterial {
  const material = new GouachePhysicalMaterial(frame)
  material.name = `coach-${role}`
  material.vertexNode = nearLayerClip(INTERIOR_NEAR, INTERIOR_FAR)
  markNearLayer(material)
  const tunnel = interior.tunnelLight
  const lamps = lampsOn(frame, tunnel)
  const warm = linear(palette.lightWarm)
  if (role === 'rideGlass') {
    material.transparent = true
    material.depthWrite = false
    markSeeThrough(material)
    const view = normalize(positionWorld.sub(cameraPosition))
    const normal = normalize(normalWorld)
    const facing = clamp(dot(view.negate(), normal), 0, 1)
    const reflectShare = pow(float(1).sub(facing), 3.5).mul(0.6).add(0.08)
    material.colorNode = linear(palette.coachWindow).mul(float(1).sub(reflectShare.mul(0.55).add(0.45)))
    // In a tunnel the panes show the dark walls and a faint reflection of the lit saloon.
    const sky = skyMirror(frame, reflect(view, normal)).mul(reflectShare).mul(frame.night.mul(-0.5).add(0.85)).mul(tunnel.mul(0.88).add(0.12))
    material.emissiveNode = sky.add(linear(palette.litWindow).mul(lamps.mul(float(1).sub(tunnel)).mul(0.05)))
    material.opacityNode = pow(float(1).sub(facing), 3).mul(0.5).add(faceOn)
    return material
  }
  if (role === 'frosted') {
    material.colorNode = linear(palette.frostedGlass)
    material.emissiveNode = frame.skyHorizon.mul(frame.night.oneMinus().mul(0.35))
    return material
  }
  const surface = floor(attribute<'float'>(SURFACE_ATTRIBUTE, 'float').add(0.5))
  const albedo = patterned()
  const lamp = isSurface(surface, SURFACE.lamp)
  // In a tunnel no daylight comes through the windows: only the warm ceiling lamps light the saloon.
  material.colorNode = albedo.mul(tunnel)
  material.surface.gloss = glossOf().mul(tunnel)
  // By night the strip lamps are amber and light the ceiling and the upper walls most, as the night grade cools all else.
  const lampColour = mix(warm, linear(NIGHT_LAMP), frame.night)
  const nearStrip = smoothstep(CEILING_GLOW[0], CEILING_GLOW[1], positionGeometry.y).mul(frame.night)
  const saloon = albedo.mul(lampColour).mul(lamps.mul(nearStrip.mul(0.3).add(0.45)))
  material.emissiveNode = saloon.add(mix(linear(palette.litWindow), linear(NIGHT_LAMP), frame.night).mul(lamp.mul(lamps.mul(1.5).add(0.25))))
  return material
}

/**
 * An interior seen through the glass from outside, drawn with the world:
 * lit mostly by the sky, as under a roof, glowing warm at night, and
 * dithered out toward `range` metres, where the glass shows the painted
 * saloon instead.
 */
export function createOutsideInteriorMaterial(frame: FrameUniforms, range: Node<'float'>): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = 'train-interiors'
  const albedo = patterned()
  const surface = floor(attribute<'float'>(SURFACE_ATTRIBUTE, 'float').add(0.5))
  const fade = float(1).sub(smoothstep(range.mul(0.75), range, length(positionView)))
  // Interleaved gradient noise: the temporal resolve turns the dither into a smooth fade.
  const dither = fract(fract(screenCoordinate.x.mul(0.06711056).add(screenCoordinate.y.mul(0.00583715))).mul(52.9829189))
  material.colorNode = Fn(() => {
    Discard(fade.lessThan(dither))
    // Under the roof the sky reaches in through the windows only.
    return albedo.mul(OUTSIDE_DIRECT)
  })()
  material.surface.gloss = glossOf()
  const glow = linear(palette.litWindow).mul(frame.night.mul(0.9))
  material.emissiveNode = albedo.mul(glow).add(glow.mul(isSurface(surface, SURFACE.lamp)))
  return { material, dispose: () => material.dispose() }
}
