/**
 * Fish, water plants, sunken wood and stones on the lake beds, as physically
 * based node materials. Every draw is one mesh with the identity matrix and
 * an instanced geometry; each instance carries its place and turn in the
 * attributes named here. Fish bend in a travelling wave from head to tail;
 * plants sway in the slow surge under the surface.
 */
import { Color, DoubleSide, type Node } from 'three/webgpu'
import { GouacheMaterial } from './lib/gouache-light'
import {
  Fn, abs, attribute, cameraViewMatrix, clamp, cos, float, floor, fract, length, max, mix, normalGeometry, normalize, positionGeometry,
  select, sin, smoothstep, step, uv, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { palette } from '../../palette'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { MaterialHandle } from './handle'
import { waterHash } from './water'
import type { FishKind } from '../../underwater/fish-schools'
import { keepMotion } from './lib/motion'

type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

/** The attributes the lake-bed draws read; the system writes the same names. */
export const LAKE_LIFE_ATTRIBUTES = {
  /** Per fish, vec4: world x, y, z and the body length in metres. */
  fishPlace: 'fishPlace',
  /** Per fish, vec4: heading about y and pitch nose up (radians), the wave's phase (radians) and strength (0 to 1). */
  fishPose: 'fishPose',
  /** Per fish, float: 1 for a lake trout's colours on the char body. */
  fishVariant: 'fishVariant',
  /** Per vertex of a fish, float: which part it is (`FISH_PART` in the fish model). */
  fishPart: 'fishPart',
  /** Per bed instance, vec4: world x, y, z of its foot and its turn about y, radians. */
  bedPlace: 'bedPlace',
  /** Per bed instance, vec3: scale along x, y and z. */
  bedSize: 'bedSize',
  /** Per bed instance, vec3: linear colour the vertex colours are multiplied by. */
  bedTint: 'bedTint',
} as const

/** Per vertex of a plant: 0 at its foot to 1 at its tip, how far the surge moves it. */
export const PLANT_SWAY = 'plantSway'

/** Values of `LAKE_LIFE_ATTRIBUTES.fishPart`. */
export const FISH_PART = { body: 0, fin: 1, lowerFin: 2, eye: 3, tail: 4 } as const
const PART = FISH_PART
/** Metres of wave along a one metre body: a little under one wavelength shows, as in a swimming trout. */
const WAVELENGTH = 0.95

function linear(hex: number): Vec3 {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

/** Turns `v` about x by `a`, then about y by `b`, radians. */
function turnXY(v: Vec3, a: Float, b: Float): Vec3 {
  const y = v.y.mul(cos(a)).sub(v.z.mul(sin(a)))
  const z = v.y.mul(sin(a)).add(v.z.mul(cos(a)))
  return vec3(v.x.mul(cos(b)).add(z.mul(sin(b))), y, v.x.mul(sin(b)).negate().add(z.mul(cos(b))))
}

function toView(worldNormal: Vec3): Vec3 {
  return normalize(cameraViewMatrix.mul(vec4(worldNormal, 0)).xyz)
}

/**
 * Round spots in cells over the side of the fish: x the spot, 1 inside with
 * a soft edge; y a ring round it; z the cell's hash.
 */
const fishSpots = Fn(([q, radius, seed]: [Vec2, Float, Float]) => {
  const cell = floor(q)
  const jitter = vec2(waterHash(cell.add(seed)), waterHash(cell.add(seed).add(7.1))).sub(0.5)
  const r = length(fract(q).sub(0.5).sub(jitter.mul(0.45)))
  const w = float(0.05)
  const spot = float(1).sub(smoothstep(radius.sub(w), radius.add(w), r))
  const ring = float(1).sub(smoothstep(radius.mul(1.7).sub(w), radius.mul(1.7).add(w), r))
  return vec3(spot, ring.sub(spot), waterHash(cell.add(seed).add(3.3)))
}).setLayout({ name: 'fishSpots', type: 'vec3', inputs: [{ name: 'q', type: 'vec2' }, { name: 'radius', type: 'float' }, { name: 'seed', type: 'float' }] })

function isPart(part: Float, value: number): Node<'bool'> {
  return abs(part.sub(value)).lessThan(0.5)
}

/** A brown trout or the char body, from `fishGeometry(kind)`. */
export function createFishMaterial(frame: FrameUniforms, kind: FishKind): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = `fish-${kind}`
  material.side = DoubleSide
  material.surface.gloss = float(0.4)

  const place = attribute<'vec4'>(LAKE_LIFE_ATTRIBUTES.fishPlace, 'vec4')
  const pose = attribute<'vec4'>(LAKE_LIFE_ATTRIBUTES.fishPose, 'vec4')
  const part = attribute<'float'>(LAKE_LIFE_ATTRIBUTES.fishPart, 'float')
  const wave = (z: Float): Float => {
    const t = clamp(float(0.5).sub(z), 0, 1)
    return pose.w.mul(0.07).mul(t.mul(t).mul(0.88).add(0.12)).mul(sin(t.mul(6.2831853 / WAVELENGTH).sub(pose.z)))
  }
  const p = positionGeometry
  // Pectoral and pelvic fins scull a little out of step with the body.
  const scull = select(isPart(part, PART.lowerFin).and(abs(p.x).greaterThan(0.02)), sin(pose.z.mul(0.7).add(p.z.mul(20))).mul(0.012).mul(abs(p.x).sub(0.02)).mul(20), float(0))
  const bent = vec3(p.x.add(wave(p.z)), p.y.add(scull), p.z)
  // The model's head is toward +z; a positive x turn would dip it, so the pitch is negated.
  material.positionNode = place.xyz.add(turnXY(bent, pose.y.negate(), pose.x).mul(place.w))
  keepMotion(material)
  const n = normalGeometry
  const slope = wave(p.z.add(0.01)).sub(wave(p.z.sub(0.01))).div(0.02)
  const bentNormal = normalize(vec3(n.x, n.y, n.z.sub(slope.mul(n.x))))
  material.normalNode = toView(varying(normalize(turnXY(bentNormal, pose.y.negate(), pose.x))))

  const trout = kind === 'trout'
  const back = linear(trout ? palette.troutBack : palette.charBack)
  const flankColour = linear(trout ? palette.troutFlank : palette.charFlank)
  const belly = linear(palette.troutBelly)
  const spotDark = linear(palette.troutSpotDark)
  const spotWarm = linear(trout ? palette.troutSpotRed : palette.charBelly)
  const spotPale = linear(palette.charSpot)
  const fin = linear(trout ? palette.troutFin : palette.charFin)
  const finEdge = linear(palette.finEdge)
  const iris = linear(palette.fishIris)
  const lakeBack = linear(palette.lakeTroutBack)
  const lakeFlank = linear(palette.lakeTroutFlank)
  const local = varying(positionGeometry)
  const variant = attribute<'float'>(LAKE_LIFE_ATTRIBUTES.fishVariant, 'float')

  material.colorNode = Fn(() => {
    const u = uv()
    const t = u.x
    const side = step(local.x, 0)
    const flank = vec2(local.z, local.y)
    const darkSpots = fishSpots(flank.mul(34).add(side.mul(13.7)), float(0.2), float(1))
    const warmSpots = fishSpots(flank.mul(21).add(side.mul(5.3)).add(0.37), float(0.16), float(9))
    const paleSpots = fishSpots(flank.mul(30).add(side.mul(3.1)).add(0.61), float(0.17), float(4))
    const fineSpots = fishSpots(flank.mul(52).add(side.mul(8.9)), float(0.24), float(6))
    const lakeTrout = variant.greaterThan(0.5)
    const body = step(0.06, t).mul(step(t, 0.79))

    const up = cos(u.y.mul(6.2831853))
    let skin: Vec3 = mix(belly, select(lakeTrout, lakeFlank, flankColour), smoothstep(-0.75, -0.2, up))
    skin = mix(skin, select(lakeTrout, lakeBack, back), smoothstep(0.15, 0.8, up))
    if (trout) {
      // Brown trout: black spots over the back and upper flank, red ones with a pale halo along the lateral line.
      const dark = darkSpots.x.mul(step(darkSpots.z, 0.55)).mul(smoothstep(-0.35, -0.1, up)).mul(body)
      skin = mix(skin, spotDark, dark.mul(0.9))
      const band = float(1).sub(smoothstep(0.2, 0.45, abs(up.add(0.05))))
      const warm = step(warmSpots.z, 0.4).mul(band).mul(step(0.15, t)).mul(step(t, 0.74))
      skin = mix(skin, finEdge, warmSpots.y.mul(warm).mul(0.7))
      skin = mix(skin, spotWarm, warmSpots.x.mul(warm))
    } else {
      // Lake trout: dense pale marbling. Arctic char: pale spots on the flanks and an orange-red belly.
      const marbled = mix(skin, spotPale, fineSpots.x.mul(step(fineSpots.z, 0.75)).mul(smoothstep(-0.4, 0, up)).mul(body).mul(0.8))
      const pale = paleSpots.x.mul(step(paleSpots.z, 0.5)).mul(smoothstep(-0.4, -0.2, up)).mul(float(1).sub(smoothstep(0.55, 0.75, up))).mul(body)
      const spotted = mix(mix(skin, spotPale, pale.mul(0.85)), spotWarm, float(1).sub(smoothstep(-0.7, -0.35, up)).mul(step(0.12, t)).mul(0.85))
      skin = select(lakeTrout, marbled, spotted)
    }
    // The gill cover's curved edge and the line of the mouth.
    const gill = abs(t.sub(up.mul(up).mul(0.035).add(0.16))).mul(-260).exp().mul(step(-0.75, up)).mul(step(up, 0.75))
    const mouth = float(1).sub(smoothstep(0.05, 0.075, t)).mul(abs(up.add(0.08)).mul(-40).exp())
    skin = skin.mul(float(1).sub(max(gill, mouth).mul(0.3)))

    const lower = isPart(part, PART.lowerFin)
    const tail = part.greaterThan(PART.tail - 0.5)
    let fins: Vec3 = fin
    if (trout) {
      // Spotted dorsal fin; the adipose fin has an orange rim.
      const upper = lower.not().and(tail.not())
      fins = select(upper.and(t.lessThan(0.6)), mix(fins, spotDark, darkSpots.x.mul(step(darkSpots.z, 0.6)).mul(0.8)), fins)
      fins = select(lower.not().and(t.greaterThan(0.66)), mix(fins, spotWarm, smoothstep(0.6, 0.9, u.y)), fins)
      fins = select(tail, fins.mul(0.85), fins)
    } else {
      // The lower fins of a char are orange-red with a white leading edge.
      fins = select(lower.and(lakeTrout.not()), mix(spotWarm, finEdge, smoothstep(0.82, 0.92, u.y)), select(lower, mix(fins, finEdge, smoothstep(0.85, 0.95, u.y).mul(0.6)), fins))
      fins = select(tail, fins.mul(0.9), fins)
    }
    // A round black pupil in a golden iris, dark at the rim.
    const eye = select(t.lessThan(0.52), spotDark.mul(0.25), mix(iris, spotDark, smoothstep(0.8, 1, t)))
    return vec4(select(isPart(part, PART.eye), eye, select(part.lessThan(0.5), skin, fins)), 1)
  })()
  return { material, dispose: () => material.dispose() }
}

function bedPosition(sway: Float | null, frame: FrameUniforms): { position: Vec3; normal: Vec3 } {
  const place = attribute<'vec4'>(LAKE_LIFE_ATTRIBUTES.bedPlace, 'vec4')
  const size = attribute<'vec3'>(LAKE_LIFE_ATTRIBUTES.bedSize, 'vec3')
  let p: Vec3 = positionGeometry
  if (sway) {
    const w = sway.mul(sway)
    const t = frame.time
    // A slow surge that rolls across the bed, and a faster small flutter.
    const surge = sin(t.mul(0.7).add(place.x.mul(0.23)).add(place.z.mul(0.17))).mul(0.14)
      .add(sin(t.mul(1.9).add(place.x.mul(0.9)).add(p.y.mul(3))).mul(0.035))
    p = p.add(vec3(surge.mul(w), abs(surge).mul(w).mul(-0.2), surge.mul(w).mul(0.6)))
  }
  const zero = float(0)
  const position = place.xyz.add(turnXY(p.mul(size), zero, place.w))
  const normal = normalize(turnXY(normalGeometry.div(size), zero, place.w))
  return { position, normal }
}

function createBedMaterial(frame: FrameUniforms, name: string, sways: boolean): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = name
  material.side = DoubleSide
  material.vertexColors = true
  const { position, normal } = bedPosition(sways ? attribute<'float'>(PLANT_SWAY, 'float') : null, frame)
  material.positionNode = position
  keepMotion(material)
  material.normalNode = toView(varying(normal))
  material.colorNode = vec4(attribute<'vec3'>(LAKE_LIFE_ATTRIBUTES.bedTint, 'vec3'), 1)
  return { material, dispose: () => material.dispose() }
}

/** Stoneworts and pondweed: vertex coloured, double-sided, swaying. */
export function createPlantMaterial(frame: FrameUniforms, name: string): MaterialHandle<GouacheMaterial> {
  return createBedMaterial(frame, name, true)
}

/** Sunken wood and stones on the bed: still and vertex coloured. */
export function createStillBedMaterial(frame: FrameUniforms, name: string): MaterialHandle<GouacheMaterial> {
  return createBedMaterial(frame, name, false)
}
