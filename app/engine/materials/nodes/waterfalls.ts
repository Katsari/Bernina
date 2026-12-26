/**
 * Waterfalls and the spray over white water. A fall is a sheet of foam
 * streaks set into its notch, scrolling in free-fall time so they stretch as
 * the water speeds up: glassy and whole at the lip, breaking into strands on
 * the way down, white where it lands in its round plunge pool. The notch's
 * walls beside it are dark with wet rock. In winter the sheet narrows to
 * still ice. Spray at a fall's foot and mist over rapids are camera-facing
 * puffs that rise, drift with the current and the wind and fade on their own
 * clocks, lit by hand from the frame's sun and sky light.
 */
import { DoubleSide, MeshBasicNodeMaterial, type Node } from 'three/webgpu'
import { GouacheMaterial, gouacheLight } from './lib/gouache-light'
import {
  abs, attribute, cameraPosition, cameraViewMatrix, cameraWorldMatrix, cos, float, fract, length, max, min, mix, normalize, positionGeometry, positionWorld,
  select, sign, sin, smoothstep, sqrt, step, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { palette } from '../../palette'
import { DROPLET_FADE, MIST_FADE } from '../../waterfalls/mist-layout'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { MaterialHandle } from './handle'
import { linear } from './water'
import { keepMotion } from './lib/motion'

type Float = Node<'float'>
type Vec3 = Node<'vec3'>

/** The attributes the fall and mist meshes carry; the geometry builders write the same names. */
export const FALL_ATTRIBUTES = {
  /** Per vertex, vec4. Sheet: metres from the top, across (-1 to 1 on the water, past that the wet rock of the notch), 0, length in metres. Pool: distance from the centre over the radius, turn 0 to 1, 1, radius in metres. */
  fall: 'fallRibbon',
  /** Per instance, vec4: the fall's foot on the ground, world metres, and the spray radius in metres. */
  puff: 'fallPuff',
  /** Per instance, vec4: seed 0 to 1, downstream unit x and z, unused. */
  spray: 'fallSpray',
} as const

export const MIST_ATTRIBUTES = {
  /** Per instance, vec4: the water surface where the puff starts, world metres, and its size in metres. */
  puff: 'mistPuff',
  /** Per instance, vec4: seed 0 to 1, downstream unit x and z, 1 for a droplet. */
  mist: 'mistSeed',
  /** Per instance, vec2: current in m/s and white water 0 to 1. */
  flow: 'mistFlow',
} as const

/** Metres and seconds. `FALL_ACCEL` is gravity along a steep cascade, less drag. */
export const FALL_LIP_SPEED = 1.5
export const FALL_ACCEL = 5
export const FALL_TOP_SPEED = 8
const FALL_TOP_AT = (FALL_TOP_SPEED ** 2 - FALL_LIP_SPEED ** 2) / (2 * FALL_ACCEL)

export function fallSpeed(along: number): number {
  return Math.min(Math.sqrt(FALL_LIP_SPEED ** 2 + 2 * FALL_ACCEL * Math.max(along, 0)), FALL_TOP_SPEED)
}

/** Seconds the water takes from the lip to `along` metres down, at the speeds of `fallSpeed`. */
function fallTime(along: Float): Float {
  const d = max(along, 0)
  const accel = sqrt(min(d, FALL_TOP_AT).mul(2 * FALL_ACCEL).add(FALL_LIP_SPEED ** 2)).sub(FALL_LIP_SPEED).div(FALL_ACCEL)
  return accel.add(max(d.sub(FALL_TOP_AT), 0).div(FALL_TOP_SPEED))
}

function tones(v: Float, a: number, b: number): Float {
  return smoothstep(a - 0.03, a + 0.03, v).mul(0.5).add(smoothstep(b - 0.03, b + 0.03, v).mul(0.5))
}

/** Share of the sheet's width that has broken into gaps by its foot. */
const STRAND_GAPS = 0.55
/** Across the mesh, where the water ends and where the wet rock round it fades out. */
const SHEET_EDGE = 1
const WET_EDGE = 1.9

/** The fall sheets, their wet rock and their plunge pools, one draw. Blended without depth writes, so the foam frays into the rock at its edges. */
export function createWaterfallMaterial(frame: FrameUniforms): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = 'waterfalls'
  material.side = DoubleSide
  material.transparent = true
  material.depthWrite = false
  // Draped a few decimetres over the ground; a coarser terrain level can rise past it.
  material.polygonOffset = true
  material.polygonOffsetFactor = -2
  material.polygonOffsetUnits = -4

  const fall = attribute<'vec4'>(FALL_ATTRIBUTES.fall, 'vec4')
  const winter = frame.season.y
  const flowing = float(1).sub(winter)
  const shallow = linear(palette.waterShallow)
  const deep = linear(palette.waterDeep)
  const foam = linear(palette.waterFoam)
  const ice = linear(palette.snow)
  const iceBlue = linear(palette.glacier)
  const noise = (s: Float, t: Float) => frame.noise.sample(vec2(s, t))

  // Sheet: a texture row at fall time times k, scrolled by time times k, moves with the water.
  const along = fall.x
  const across = fall.y
  const onSheet = abs(across)
  const len = fall.w
  const down = along.div(max(len, 1)).clamp(0, 1)
  const flow = fallTime(along).sub(frame.time.mul(flowing))
  const coarse = noise(across.mul(0.22).add(0.13), flow.mul(0.3)).b
  const fine = noise(across.mul(0.4).add(0.61), flow.mul(0.75)).a
  const clump = noise(across.mul(0.9).add(0.37), flow.mul(0.45)).g
  const foot = smoothstep(len.sub(25), len, along)
  // The lip: smooth glassy water over the brink, then white as it breaks on the first rock.
  const glassy = float(1).sub(smoothstep(0.4, 2.2, along))
  const brink = smoothstep(0.8, 1.6, along).mul(float(1).sub(smoothstep(2.2, 4.5, along)))
  const streak = coarse.mul(0.6).add(fine.mul(0.4)).add(foot.mul(0.18)).add(brink.mul(0.25)).sub(glassy.mul(0.3))
  const t = max(tones(streak, 0.38, 0.55), step(0.72, clump).mul(float(1).sub(glassy)).mul(float(1).sub(onSheet)).mul(flowing))
  const gap = mix(mix(deep, shallow, 0.45), vec3(0.3, 0.36, 0.42), 0.45).mul(0.85)
  const mid = mix(shallow, foam, 0.7)
  const water = mix(mix(gap, mid, min(t.mul(2), 1)), foam, max(t.mul(2).sub(1), 0))
  const sheetColor = mix(water, mix(iceBlue, ice, tones(coarse, 0.45, 0.6)), winter)
  const width = mix(float(1), float(0.5), winter)
  const fray = noise(sign(across).mul(0.31).add(0.5), flow.mul(0.5)).g
  const edge = onSheet.div(width).add(fray.sub(0.5).mul(0.45))
  // The sheet thins into strands on the way down: gaps open between them from about a fifth of the way.
  const strand = noise(across.mul(2.7).add(0.19), flow.mul(0.11)).r.mul(0.7).add(noise(across.mul(6.1).add(0.77), flow.mul(0.23)).a.mul(0.3))
  const gaps = smoothstep(0.2, 0.9, down).mul(STRAND_GAPS).mul(flowing)
  const strands = smoothstep(gaps.sub(0.06), gaps.add(0.06), strand).max(foot.mul(0.8))
  const sheetAlpha = float(1).sub(smoothstep(0.64, 0.96, edge)).mul(strands)
    .mul(smoothstep(0, 1.8, along)).mul(float(1).sub(smoothstep(len.sub(6), len, along).mul(0.65)))

  // Wet rock on the notch's walls: dark, with trickles running down it; dry and gone in winter.
  const trickle = smoothstep(0.55, 0.8, noise(across.mul(1.9).add(0.43), flow.mul(0.06)).g)
  const rock = linear(palette.waterWetStone).mul(mix(float(0.55), float(0.85), trickle))
  const wetAlpha = float(1).sub(smoothstep(SHEET_EDGE + 0.3, WET_EDGE, onSheet)).mul(0.8).mul(flowing)
  const onRock = step(SHEET_EDGE, onSheet)
  const ribbonColor = mix(sheetColor, rock, onRock)
  const ribbonAlpha = mix(sheetAlpha, wetAlpha, onRock)

  // Pool: foam spreading from the fall's foot over a darker body.
  const r = fall.x
  const spread = frame.noise.sample(positionWorld.xz.div(14).add(vec2(r.mul(0.4).sub(frame.time.mul(0.05).mul(flowing)), 0))).a
  const poolFoam = smoothstep(0.42, 0.68, spread.mul(0.7).add(float(1).sub(r).mul(0.55)))
  const body = mix(deep, shallow, r.mul(0.4).add(0.35))
  const poolColor = mix(mix(body, foam, poolFoam.mul(0.85)), mix(ice, iceBlue, float(1).sub(r).mul(0.25)), winter)
  const rim = r.add(frame.noise.sample(positionWorld.xz.div(20)).g.sub(0.5).mul(0.3))
  const poolAlpha = float(1).sub(smoothstep(0.62, 0.96, rim))

  const isPool = fall.z.greaterThan(0.5)
  material.colorNode = select(isPool, poolColor, ribbonColor)
  material.opacityNode = select(isPool, poolAlpha, ribbonAlpha)
  material.surface.gloss = select(isPool, float(0.3), mix(glassy, float(0.6), onRock)).mul(flowing)
  material.surface.translucency = select(isPool, float(0.25), float(1).sub(onRock).mul(0.75))
  return { material, dispose: () => material.dispose() }
}

/** The gouache light on a puff of `colour`, shaded as a soft ball with sunlight passing through it by `through`. */
function puffLight(frame: FrameUniforms, colour: Vec3, uv: Node<'vec2'>, right: Vec3, up: Vec3, through: number): Vec3 {
  const facing = normalize(right.mul(uv.x).add(up.mul(uv.y)).add(vec3(0, 0.3, 0)))
  return gouacheLight({ albedo: colour, normal: normalize(cameraViewMatrix.mul(vec4(facing, 0)).xyz), translucency: float(through), frame })
}

function puffMaterial(name: string): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial()
  material.name = name
  material.transparent = true
  material.depthWrite = false
  return material
}

const cameraRight = (): Vec3 => cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz
const cameraUp = (): Vec3 => cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz

/** Spray rising from the falls' feet. None in winter. */
export function createFallSprayMaterial(frame: FrameUniforms): MaterialHandle<MeshBasicNodeMaterial> {
  const material = puffMaterial('waterfall-spray')
  const puff = attribute<'vec4'>(FALL_ATTRIBUTES.puff, 'vec4')
  const spray = attribute<'vec4'>(FALL_ATTRIBUTES.spray, 'vec4')
  const summer = float(1).sub(frame.season.y)
  const seed = spray.x
  const radius = puff.w
  const life = fract(frame.time.mul(seed.mul(0.12).add(0.22)).add(seed.mul(7.13)))
  const angle = seed.mul(43.7)
  const around = vec3(cos(angle), 0, sin(angle)).mul(radius.mul(fract(seed.mul(13.1)).mul(0.5).add(0.25)))
  const drift = vec3(spray.y, 0, spray.z).mul(radius.mul(0.6).mul(life))
  // The spray rises and drifts off with the wind, further the stronger it blows.
  const blown = vec3(frame.windDirection.x, 0, frame.windDirection.y).mul(frame.windStrength.mul(radius).mul(life).mul(2.2))
  const centre = puff.xyz.add(around).add(drift).add(blown).add(vec3(0, radius.mul(life.mul(1.1).add(0.3)), 0))
  const size = radius.mul(life.mul(0.55).add(0.35)).mul(summer)
  const right = cameraRight()
  const up = cameraUp()
  material.positionNode = centre.add(right.mul(positionGeometry.x).add(up.mul(positionGeometry.y)).mul(size))
  keepMotion(material)
  const dist = length(centre.sub(cameraPosition))
  // Thin close up, so the camera can pass through; gone before it would be a speck.
  const fade = smoothstep(size.mul(0.5), size.mul(2), dist).mul(float(1).sub(smoothstep(700, 1100, dist)))
  const disc = varying(vec4(positionGeometry.xy, seed, sin(life.mul(Math.PI)).mul(0.2).mul(fade).mul(summer)))
  const uv = disc.xy
  const nz = frame.noise.sample(uv.mul(0.3).add(vec2(disc.z, disc.z.mul(1.7))))
  const alpha = float(1).sub(smoothstep(0.3, 0.95, length(uv).add(nz.b.sub(0.5).mul(0.4)))).mul(disc.w).mul(step(length(uv), 1))
  material.colorNode = puffLight(frame, linear(palette.waterFoam), uv, right, up, 0.3)
  material.opacityNode = alpha
  return { material, dispose: () => material.dispose() }
}

/** Mist puffs rising and drifting with the current over rapids, and droplets thrown up and falling back. None in winter. */
export function createRiverMistMaterial(frame: FrameUniforms): MaterialHandle<MeshBasicNodeMaterial> {
  const material = puffMaterial('river-mist')
  const puff = attribute<'vec4'>(MIST_ATTRIBUTES.puff, 'vec4')
  const mist = attribute<'vec4'>(MIST_ATTRIBUTES.mist, 'vec4')
  const flow = attribute<'vec2'>(MIST_ATTRIBUTES.flow, 'vec2')
  const summer = float(1).sub(frame.season.y)
  const seed = mist.x
  const down = vec3(mist.y, 0, mist.z)
  const side = vec3(mist.z.negate(), 0, mist.y)
  const isDroplet = mist.w.greaterThan(0.5)
  const dist = length(puff.xyz.sub(cameraPosition))
  const time = frame.time

  // A droplet flies up off the water and falls back under gravity in 0.5 to 0.9 s.
  const dropLife = fract(time.mul(seed.mul(0.9).add(1.1)).add(seed.mul(7.13)))
  const dropT = dropLife.mul(fract(seed.mul(5.3)).mul(0.4).add(0.5))
  const dropV = down.mul(flow.x.mul(0.6)).add(side.mul(fract(seed.mul(11.7)).sub(0.5).mul(1.2))).add(vec3(0, fract(seed.mul(3.1)).mul(1.6).add(1.4), 0))
  const dropCentre = puff.xyz.add(dropV.mul(dropT)).add(vec3(0, dropT.mul(dropT).mul(-4.9), 0))
  const dropStrength = float(1).sub(smoothstep(DROPLET_FADE[0], DROPLET_FADE[1], dist)).mul(0.9)

  // A puff rises slowly and drifts with the current as it thins out.
  const puffLife = fract(time.mul(seed.mul(0.1).add(0.16)).add(seed.mul(7.13)))
  const puffCentre = puff.xyz.add(down.mul(flow.x.mul(puffLife).mul(2.5))).add(side.mul(fract(seed.mul(13.1)).sub(0.5).mul(puff.w)))
    .add(vec3(frame.windDirection.x, 0, frame.windDirection.y).mul(frame.windStrength.mul(puff.w).mul(puffLife).mul(2)))
    .add(vec3(0, puff.w.mul(puffLife.mul(0.8).add(0.15)), 0))
  const puffSize = puff.w.mul(puffLife.mul(0.75).add(0.55))
  const puffStrength = flow.y.mul(0.3).mul(float(1).sub(smoothstep(MIST_FADE[0], MIST_FADE[1], dist)))

  const life = select(isDroplet, dropLife, puffLife)
  const centre = select(isDroplet, dropCentre, puffCentre)
  const size = select(isDroplet, puff.w, puffSize)
  const strength = select(isDroplet, dropStrength, puffStrength)
  const right = cameraRight()
  const up = cameraUp()
  material.positionNode = centre.add(right.mul(positionGeometry.x).add(up.mul(positionGeometry.y)).mul(size))
  keepMotion(material)
  // Thin close up, so the camera can pass through.
  const near = smoothstep(size.mul(0.4), size.mul(2), length(centre.sub(cameraPosition)))
  const disc = varying(vec4(positionGeometry.xy, seed, sin(life.mul(Math.PI)).mul(strength).mul(near).mul(summer)))
  const droplet = varying(mist.w)
  const uv = disc.xy
  const r = length(uv)
  const nz = frame.noise.sample(uv.mul(0.3).add(vec2(disc.z, disc.z.mul(1.7))))
  const soft = float(1).sub(smoothstep(0.15, 0.95, r.add(nz.b.sub(0.5).mul(0.45))))
  const hard = float(1).sub(smoothstep(0.4, 1, r))
  material.opacityNode = select(droplet.greaterThan(0.5), hard, soft).mul(disc.w).mul(step(r, 1))
  material.colorNode = puffLight(frame, linear(palette.waterFoam), uv, right, up, 0.8)
  return { material, dispose: () => material.dispose() }
}
