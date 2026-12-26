/**
 * The main roads, their furniture and the cars on them.
 *
 * - Road bodies: per vertex `aRoad` (metres across from the centre line,
 *   negative left; metres along; the asphalt half-width; the surface from
 *   `ROAD_SURFACE`) and `aMark` (1 dashed centre line, 2 edge lines, 4 a
 *   village sett gutter, summed). Pulled toward the eye along the view ray,
 *   5 cm near and up to 14 m far, so a road wins over the coarse terrain it
 *   was cut into.
 * - Furniture: posts, guard rails and lamps, placed by `aPlace` and `aSize`,
 *   with vertex colours and `aLight` (`LIGHT`).
 * - Cars: per instance `aCarPosition` (world metres), `aCarForward` (unit),
 *   `aCarPaint` (linear colour) and `aCarMotion` (wheel turn and steering
 *   angle in radians, spoke blur 0 to 1); per vertex the colour, `aPaint`
 *   (1 where the instance paint replaces it), `aLight` and `aWheel` (hub
 *   centre in the body's frame, then 0 body, 1 rear wheel, 2 front wheel).
 */
import { Color, DoubleSide, type Node } from 'three/webgpu'
import {
  Fn,
  If,
  abs,
  attribute,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cos,
  cross,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  mix,
  mod,
  normalGeometry,
  normalWorld,
  normalize,
  positionGeometry,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  step,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { palette } from '../../palette'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { glassSky, type PlacedOptions } from './buildings'
import { carHeadlightPool, carUnderbodyShadow } from './car'
import { GouacheMaterial } from './lib/gouache-light'
import { SURFACES_LOOK } from '../../painterly/look/surfaces'
import { lookColour } from './lib/look-uniforms'
import { wetColour, wetShare } from './lib/wet'
import type { MaterialHandle } from './handle'
import { masonryHash } from './lib/masonry'
import { foldHidden, placedInstance } from './lib/placed'
import { keepMotion } from './lib/motion'

type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

export const ROAD_ATTRIBUTE = 'aRoad'
export const MARK_ATTRIBUTE = 'aMark'
export const LIGHT_ATTRIBUTE = 'aLight'
export const PAINT_ATTRIBUTE = 'aPaint'
export const WHEEL_ATTRIBUTE = 'aWheel'
export const CAR_POSITION_ATTRIBUTE = 'aCarPosition'
export const CAR_FORWARD_ATTRIBUTE = 'aCarForward'
export const CAR_PAINT_ATTRIBUTE = 'aCarPaint'
export const CAR_MOTION_ATTRIBUTE = 'aCarMotion'

export const ROAD_SURFACE = { deck: 0, wall: 1, concrete: 2 } as const
export const ROAD_MARK = { centre: 1, edges: 2, village: 4 } as const
/** `aLight`: headlights run by day too, faintly; lamps light only at night. */
export const LIGHT = { none: 0, headlight: 1, tailLight: 2, lamp: 3, glass: 4, litGlass: 5, spokes: 6, sign: 7 } as const

function linear(hex: number): Vec3 {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

function isLight(kind: Float, value: number): Float {
  return step(abs(kind.sub(value)), 0.5)
}

function valueNoise(p: Vec2): Float {
  const i = floor(p)
  const f = fract(p)
  const u = f.mul(f).mul(f.mul(-2).add(3))
  return mix(mix(masonryHash(i), masonryHash(i.add(vec2(1, 0))), u.x), mix(masonryHash(i.add(vec2(0, 1))), masonryHash(i.add(vec2(1, 1))), u.x), u.y)
}

/** How wet ploughed asphalt is under lying snow, 0 dry to 1 soaked. */
const PLOUGHED_WET = 0.75
/** Metres under the snow line where the snow on the ground around a road starts. */
const SNOW_EDGE_METRES = 300

function snowOn(frame: FrameUniforms, up: Float): Float {
  return smoothstep(0.35, 0.8, up).mul(max(frame.snowDust, frame.season.y))
}

/** Pulls a vertex toward the eye along the view ray: 5 cm near, up to 14 m far. For meshes that cast no shadow. */
function towardEye(position: Vec3): Vec3 {
  const toEye = cameraPosition.sub(position)
  const d = length(toEye)
  return position.add(toEye.div(max(d, 1)).mul(clamp(d.mul(0.0035), 0.05, 14)))
}

/** The road deck with its markings and verges, stone skirts, and concrete bridges and galleries. */
export function createRoadMaterial(frame: FrameUniforms): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = 'roads'
  material.side = DoubleSide
  material.polygonOffset = true
  material.polygonOffsetFactor = -1
  material.polygonOffsetUnits = -2
  material.positionNode = towardEye(positionLocal)
  keepMotion(material)
  const road = attribute<'vec4'>(ROAD_ATTRIBUTE, 'vec4')
  const markAttribute = attribute<'float'>(MARK_ATTRIBUTE, 'float')
  const clearOfSnow = float(0).toVar('roadClear')
  material.colorNode = Fn(() => {
    const across = road.x.toVar()
    const along = road.y.toVar()
    const half = road.z.toVar()
    const kind = floor(road.w.add(0.5)).toVar()
    // Read before the branches: a node first read inside one is declared there and reads zero outside it.
    const up = normalWorld.y.toVar()
    const mark = floor(markAttribute.add(0.5)).toVar()
    const w = positionWorld.xz.toVar()
    const pix = max(fwidth(w.x), fwidth(w.y))
    // Lines thinner than about a pixel fade to the asphalt instead of shimmering.
    const sharp = float(1).sub(smoothstep(0.08, 0.3, pix)).toVar()
    const asphalt = lookColour(() => SURFACES_LOOK.colours.road)
    const line = linear(palette.roadLine)
    const col = asphalt.toVar()
    If(kind.lessThan(0.5), () => {
      const a = abs(across).toVar()
      If(a.lessThanEqual(half), () => {
        // Broad patches of older and newer asphalt, wet with melt where the plough has cleared lying snow.
        // The snow on the ground reaches well under the snow line and snowDust stays low in fresh snow, so either starts the melt.
        const lying = max(smoothstep(0.1, 0.35, frame.snowDust), smoothstep(frame.snowLineY.sub(SNOW_EDGE_METRES), frame.snowLineY, positionWorld.y))
        const ploughed = wetColour(asphalt, lying.mul(PLOUGHED_WET))
        col.assign(ploughed.mul(valueNoise(w.mul(0.06).add(3)).mul(0.1).add(0.95)))
        clearOfSnow.assign(1)
        If(mod(mark, 4).greaterThanEqual(2), () => {
          const edge = step(half.sub(0.38), a).mul(step(a, half.sub(0.23)))
          col.assign(mix(col, line, edge.mul(sharp).mul(0.9)))
        })
        If(mod(mark, 2).greaterThanEqual(1), () => {
          const dash = step(fract(along.div(12)), 0.3334).mul(step(a, 0.075))
          col.assign(mix(col, line, dash.mul(sharp).mul(0.9)))
        })
      }).ElseIf(mark.greaterThanEqual(4), () => {
        col.assign(linear(palette.streetCobble).mul(valueNoise(vec2(along, a).div(1.5)).mul(0.14).add(0.9)))
      }).Else(() => {
        col.assign(linear(palette.roadVerge).mul(valueNoise(w.mul(0.2)).mul(0.16).add(0.9)))
      })
    }).ElseIf(kind.lessThan(1.5), () => {
      // On a wall, the first number is the height under the deck.
      // Stone in broad tones, a course of about a metre each.
      const row = floor(across.div(0.9))
      col.assign(linear(palette.roadWall).mul(masonryHash(vec2(row, floor(along.div(1.8)))).mul(0.14).add(0.9)))
    }).Else(() => {
      col.assign(linear(palette.roadConcrete).mul(valueNoise(w.mul(0.5)).mul(0.12).add(0.9)))
    })
    // The asphalt is ploughed; verges, walls and bridges keep their snow.
    const snow = snowOn(frame, up).mul(float(1).sub(clearOfSnow.mul(0.9)))
    const wet = wetShare(frame, up)
    return mix(wetColour(col, wet), linear(palette.snow), snow).mul(carUnderbodyShadow(frame))
  })()
  material.emissiveNode = carHeadlightPool(frame)
  return { material, dispose: () => material.dispose() }
}

function toView(normal: Vec3): Vec3 {
  return normalize(cameraViewMatrix.mul(vec4(normal, 0)).xyz)
}

/** The light a road thing gives off, by `aLight`, as emission. */
function glow(frame: FrameUniforms, kind: Float): Vec3 {
  const night = frame.night
  return linear(palette.carHeadlight).mul(isLight(kind, LIGHT.headlight).mul(night.mul(2.2).add(0.25)))
    .add(linear(palette.carTailLight).mul(isLight(kind, LIGHT.tailLight).mul(night.mul(1.6).add(0.15))))
    .add(linear(palette.lampLight).mul(isLight(kind, LIGHT.lamp).mul(night.mul(2.4))))
    .add(linear(palette.busSign).mul(isLight(kind, LIGHT.sign).mul(night.mul(1.2).add(0.35))))
}

/** Road posts, guard rails and street lamps, whose heads light at night. */
export function createRoadThingMaterial(options: PlacedOptions): MaterialHandle<GouacheMaterial> {
  const { frame } = options
  const material = new GouacheMaterial(frame)
  material.name = 'road-furniture'
  const instance = placedInstance()
  const world = instance.world(positionGeometry)
  material.positionNode = foldHidden(instance, world, instance.within(options.eye, options.reach))
  keepMotion(material)
  material.castShadowPositionNode = foldHidden(instance, world, instance.within(options.eye, options.shadowReach))
  const vNormal = varying(instance.normal(normalGeometry))
  material.normalNode = toView(vNormal)
  const kind = varying(attribute<'float'>(LIGHT_ATTRIBUTE, 'float'))
  const base = varying(attribute<'vec3'>('color', 'vec3'))
  material.colorNode = mix(base, linear(palette.snow), snowOn(frame, vNormal.y))
  material.emissiveNode = glow(frame, floor(kind.add(0.5)))
  return { material, dispose: () => material.dispose() }
}

/**
 * Cars and PostBuses. Each vertex is turned into the car's frame (forward,
 * up with the road's slope, and right), wheels turn and front wheels steer,
 * paint faces take the instance colour, and glass mirrors the sky; fast
 * spokes read as a grey disc instead of strobing.
 */
export function createCarMaterial(frame: FrameUniforms): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = 'cars'
  const position = attribute<'vec3'>(CAR_POSITION_ATTRIBUTE, 'vec3')
  const forward = attribute<'vec3'>(CAR_FORWARD_ATTRIBUTE, 'vec3')
  const paint = attribute<'vec3'>(CAR_PAINT_ATTRIBUTE, 'vec3')
  const motion = attribute<'vec3'>(CAR_MOTION_ATTRIBUTE, 'vec3')
  const wheel = attribute<'vec4'>(WHEEL_ATTRIBUTE, 'vec4')
  const p = positionGeometry
  const n = normalGeometry
  const isWheel = step(0.5, wheel.w)
  const steers = step(1.5, wheel.w)
  // Rolling forward turns the wheel about the body's z axis; the front ones also steer about y.
  const spinC = cos(motion.x)
  const spinS = sin(motion.x)
  const steerC = cos(motion.y.mul(steers))
  const steerS = sin(motion.y.mul(steers))
  const turn = (v: Vec3): Vec3 => {
    const spun = vec3(spinC.mul(v.x).sub(spinS.mul(v.y)), spinS.mul(v.x).add(spinC.mul(v.y)), v.z)
    return vec3(steerC.mul(spun.x).add(steerS.mul(spun.z)), spun.y, steerC.mul(spun.z).sub(steerS.mul(spun.x)))
  }
  const local = mix(p, wheel.xyz.add(turn(p.sub(wheel.xyz))), isWheel)
  const localNormal = mix(n, turn(n), isWheel)
  const f = normalize(forward)
  const up = normalize(vec3(f.y.negate().mul(f.x), float(1).sub(f.y.mul(f.y)), f.y.negate().mul(f.z)))
  const side = cross(f, up)
  material.positionNode = position.add(f.mul(local.x)).add(up.mul(local.y)).add(side.mul(local.z))
  keepMotion(material)
  const vNormal = varying(normalize(f.mul(localNormal.x).add(up.mul(localNormal.y)).add(side.mul(localNormal.z))))
  material.normalNode = toView(vNormal)
  const kind = floor(varying(attribute<'float'>(LIGHT_ATTRIBUTE, 'float')).add(0.5))
  const paintShare = varying(attribute<'float'>(PAINT_ATTRIBUTE, 'float'))
  const base = mix(varying(attribute<'vec3'>('color', 'vec3')), varying(paint), paintShare)
  const blurred = mix(base, vec3(0.16), varying(motion.z).mul(isLight(kind, LIGHT.spokes)))
  const glass = max(isLight(kind, LIGHT.glass), isLight(kind, LIGHT.litGlass))
  material.colorNode = mix(blurred, blurred.mul(0.45), glass)
  // Car paint keeps a soft highlight; trim and tyres stay matte.
  material.surface.gloss = paintShare.mul(0.6)
  const litInside = linear(palette.litWindow).mul(isLight(kind, LIGHT.litGlass).mul(frame.night).mul(0.35))
  material.emissiveNode = glow(frame, kind).add(glassSky(frame, normalize(vNormal), glass.mul(float(1).sub(frame.night.mul(0.6))))).add(litInside)
  return { material, dispose: () => material.dispose() }
}
