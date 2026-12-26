/**
 * The near house models (`buildings/house-model.ts`): one material for every
 * surface, chosen per vertex by `aSurf.x` (`SURF`), painted simply:
 * plaster in soft patches of one colour, Engadin walls with flat sgraffito
 * corners and an eaves band, stone and wood in a few broad tones, roofs in
 * one or two tones, and windows as panes of sky colour that glow warm at
 * night where the far plan lights them.
 *
 * Per-vertex numbers:
 * - `color`: linear base colour.
 * - `aSurf`: kind, then u, v and w as the kind defines them (`house-kit.ts`).
 * - `aHouse`: the house centre's world x and z, its eaves height above its
 *   base, and 100 times its floor height above the base plus its seed.
 *
 * A house is drawn only while its centre lies within `cut` metres of the
 * viewer; the far boxes take over past it (`buildings.ts`).
 */
import { Color, type Node, type UniformNode, type Vector3 } from 'three/webgpu'
import {
  Fn,
  If,
  abs,
  atan,
  attribute,
  cameraPosition,
  clamp,
  dot,
  float,
  floor,
  fract,
  length,
  max,
  min,
  mix,
  mod,
  normalWorld,
  normalize,
  positionLocal,
  positionWorld,
  reflect,
  select,
  smoothstep,
  step,
  varying,
  vec2,
  vec3,
} from 'three/tsl'
import { SURF } from '../../buildings/house-kit'
import { ROOF } from '../../buildings/styles'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { palette } from '../../palette'
import type { MaterialHandle } from './handle'
import { masonryHash } from './lib/masonry'
import { keepMotion } from './lib/motion'
import { fresnel, skyMirror } from './lib/sky-mirror'
import { wetColour, wetShare } from './lib/wet'
import { litWindowGlow } from './lib/lit-windows'
import { GouacheMaterial } from './lib/gouache-light'
import { brushMark } from './lib/brush'
import { SURFACES_LOOK } from '../../painterly/look/surfaces'
import { lookColours, lookNumbers } from './lib/look-uniforms'

const LOOK = lookNumbers(SURFACES_LOOK.buildings)
const COLOURS = lookColours(SURFACES_LOOK.colours)

type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

export const SURF_ATTRIBUTE = 'aSurf'
export const HOUSE_ATTRIBUTE = 'aHouse'

export interface HouseMaterialOptions {
  frame: FrameUniforms
  /** The viewer, world metres; not `cameraPosition`, which in a shadow pass is the light. */
  eye: UniformNode<'vec3', Vector3>
  /** Metres from the viewer within which house centres are drawn near. */
  cut: UniformNode<'float', number>
}

function linear(hex: number): Vec3 {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

function isKind(kind: Float, value: number): Node<'bool'> {
  return abs(kind.sub(value)).lessThan(0.5)
}

/** Smooth value noise in [0, 1] at `p`, one cell per unit. */
function valueNoise(p: Vec2): Float {
  const i = floor(p)
  const f = fract(p)
  const s = f.mul(f).mul(float(3).sub(f.mul(2)))
  const a = masonryHash(i)
  const b = masonryHash(i.add(vec2(1, 0)))
  const c = masonryHash(i.add(vec2(0, 1)))
  const d = masonryHash(i.add(vec2(1, 1)))
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y)
}

/** What `shadeSurface` reads per fragment. */
export interface SurfaceInput {
  /** `aSurf`: kind, then u, v and w as the kind defines them. */
  surf: Node<'vec4'>
  /** Eaves height above the base, floor height above the base, seed in [0, 1). */
  house: Vec3
  /** Linear base colour. */
  base: Vec3
  world: Vec3
  /** World normal; the interpolated vertex normal when omitted. */
  normal?: Vec3
}

/** `colour` moved `share` of the way toward `target` in hue and chroma, keeping its own lightness. */
function pullToward(colour: Vec3, target: Vec3, share: Float): Vec3 {
  const luma = (c: Vec3) => dot(c, vec3(0.2126, 0.7152, 0.0722))
  const retinted = target.mul(luma(colour).div(max(luma(target), 1e-4)))
  return mix(colour, retinted, share)
}

/**
 * The painted colour of a house or prop surface by its kind (`SURF`): flat
 * areas with soft variation, a few large shapes (quoins, the sgraffito band,
 * rows of logs and slabs), and no fine joints or grain. Writes the glow of
 * lit windows and lamps to `glow`. Call inside an `Fn`.
 */
export function shadeSurface(frame: FrameUniforms, input: SurfaceInput, glow: ReturnType<Vec3['toVar']>): Vec3 {
  const sgraffito = linear(palette.sgraffito)
  const stoneFrame = linear(palette.stoneFrame)
  const kind = floor(input.surf.x.add(0.5)).toVar()
  const u = input.surf.y.toVar()
  const v = input.surf.z.toVar()
  const w = input.surf.w.toVar()
  const eaves = input.house.x.toVar()
  const plinth = input.house.y.toVar()
  const seed = input.house.z.toVar()
  const b = input.base.toVar()
  const n = normalize(input.normal ?? normalWorld).toVar()
  const world = input.world.toVar()
  // Soft patches a few metres across, the variation a painter leaves in a wall.
  const patches = valueNoise(vec2(world.x.add(world.z), world.y).div(LOOK.patchMetres).add(seed.mul(17))).toVar()
  const col = b.toVar()

  const plasterish = kind.lessThan(2.5).or(isKind(kind, SURF.quoined)).or(isKind(kind, SURF.chimney)).or(isKind(kind, SURF.paintFrame))
  If(plasterish, () => {
    const plaster = pullToward(b, COLOURS.wallPlaster, LOOK.plasterPull)
    col.assign(plaster.mul(patches.sub(0.5).mul(LOOK.plasterVariation.mul(2)).add(1)))
    If(isKind(kind, SURF.sgraffito).or(isKind(kind, SURF.paintFrame)), () => {
      // Painted corners and a band under the eaves, as single flat shapes.
      const corner = min(u, w.sub(u))
      const course = floor(v.sub(plinth).div(0.5))
      const quoin = select(mod(course, 2).lessThan(0.5), float(0.62), float(0.4))
      const onCorner = corner.lessThan(quoin).and(v.greaterThan(plinth)).and(v.lessThan(eaves))
      const fromTop = eaves.sub(v)
      const band = fromTop.greaterThan(0.18).and(fromTop.lessThan(0.66))
      const frameEdge = isKind(kind, SURF.paintFrame).and(u.greaterThan(0.78))
      col.assign(mix(col, sgraffito, select(onCorner.or(band).or(frameEdge), float(0.55), float(0))))
    })
    If(isKind(kind, SURF.quoined), () => {
      const corner = min(u, w.sub(u))
      const course = floor(v.div(0.55))
      const quoin = select(mod(course, 2).lessThan(0.5), float(0.7), float(0.45))
      If(corner.lessThan(quoin), () => {
        col.assign(stoneFrame.mul(masonryHash(vec2(course, floor(u))).mul(0.08).add(0.92)))
      })
    })
    If(isKind(kind, SURF.chimney), () => {
      col.assign(mix(col, col.mul(0.35), smoothstep(0.62, 0.95, v.div(max(w, 0.5))).mul(0.6)))
    }).Else(() => {
      // The foot of the wall in a darker, cooler tone.
      col.assign(mix(col, col.mul(vec3(0.72, 0.72, 0.74)), float(1).sub(smoothstep(0, 0.9, v.sub(plinth))).mul(0.45)))
    })
  })
  If(isKind(kind, SURF.rubble).or(isKind(kind, SURF.dressed)).or(isKind(kind, SURF.slab)), () => {
    // Stone in a few broad tones by course, no joints.
    const course = floor(v.div(0.7))
    col.assign(b.mul(masonryHash(vec2(course, floor(u.div(1.6)))).mul(0.12).add(0.92)).mul(patches.mul(0.14).add(0.93)))
  })
  If(isKind(kind, SURF.logs), () => {
    // Each log one stroke: lit on its upper half, a shade below.
    const fy = fract(v.div(0.24))
    col.assign(b.mul(mix(float(0.72), float(1), step(0.45, fy))).mul(masonryHash(vec2(floor(v.div(0.24)), floor(u.div(5)))).mul(0.12).add(0.92)))
  })
  If(isKind(kind, SURF.boards).or(isKind(kind, SURF.soffit)).or(isKind(kind, SURF.wood)), () => {
    const across = select(isKind(kind, SURF.soffit), v, u)
    col.assign(b.mul(masonryHash(vec2(floor(across.div(0.6)), 11)).mul(0.14).add(0.9)).mul(patches.mul(0.12).add(0.94)))
  })
  If(isKind(kind, SURF.shutter).or(isKind(kind, SURF.sash)).or(isKind(kind, SURF.fascia)), () => {
    col.assign(b.mul(patches.mul(0.08).add(0.96)))
  })
  If(isKind(kind, SURF.clock), () => {
    const r = length(vec2(u, v))
    const angle = atan(v, u)
    const tick = step(0.78, r).mul(step(r, 0.9)).mul(step(0.92, fract(angle.div(Math.PI / 6).add(0.04))))
    const hand = (turn: number, reach: number, half: number) => {
      const dir = vec2(Math.cos(turn), Math.sin(turn))
      const along = dot(vec2(u, v), dir)
      const off = abs(u.mul(dir.y).sub(v.mul(dir.x)))
      return step(0, along).mul(step(along, reach)).mul(step(off, half))
    }
    // Ten past ten, as on a clock maker's sign.
    const hands = max(hand((150 * Math.PI) / 180, 0.5, 0.05), hand((30 * Math.PI) / 180, 0.78, 0.035))
    col.assign(mix(b, vec3(0.06, 0.06, 0.07), max(tick, hands)))
  })
  If(isKind(kind, SURF.glass), () => {
    // A painted pane: the sky's colour by day, a flat warm glow where the far plan lights the window at night.
    const lit = step(1e6 - 1, w)
    const view = normalize(cameraPosition.sub(world))
    const facing = clamp(dot(n, view), 0, 1)
    const sky = skyMirror(frame, reflect(view.negate(), n)).mul(fresnel(facing, 0.04).mul(0.6).add(0.15))
    const lamp = linear(palette.litWindow).mul(fract(seed.mul(7.3)).mul(0.25).add(0.85))
    col.assign(b.mul(0.5))
    // Warm glowing windows wake up at golden hour and blue hour, strong enough to bloom against cool dusk shadows.
    const duskGlow = float(1).sub(smoothstep(-0.02, 0.18, frame.sunDirection.y)).mul(0.75)
    const winLevel = max(litWindowGlow(frame, fract(seed.mul(3.1))), duskGlow)
    glow.assign(sky.mul(float(1).sub(frame.night.mul(0.8))).add(lamp.mul(lit).mul(winLevel).mul(LOOK.windowGlow).mul(2.4)))
  })
  If(kind.greaterThan(SURF.roof - 0.5), () => {
    const covering = kind.sub(SURF.roof)
    const warm = isKind(covering, ROOF.tile).or(b.r.greaterThan(b.g.mul(1.25)))
    const target = select(warm, COLOURS.roofTerracotta, COLOURS.roofSlate)
    const roof = pullToward(b, target, LOOK.roofPull)
    // Two tones: the courses alternate a little, and the roof darkens toward its eaves.
    const course = select(isKind(covering, ROOF.metal), floor(u.div(0.55)), floor(v.div(0.5)))
    const second = mod(course.add(floor(patches.mul(3))), 2).mul(LOOK.roofSecondTone)
    col.assign(roof.mul(float(1).sub(second)).mul(mix(float(1.03), float(0.93), smoothstep(0.5, 4, v))))
  })
  If(isKind(kind, SURF.lamp), () => {
    glow.assign(linear(palette.litWindow).mul(frame.night.mul(3.2)))
  })
  If(isKind(kind, SURF.logEnds), () => {
    col.assign(linear(palette.logEnd).mul(patches.mul(0.2).add(0.85)))
  })
  If(isKind(kind, SURF.flowers), () => {
    // Window boxes as a band of green with a few daubs of bloom.
    const q = vec2(u, v).mul(4)
    const bloom = step(0.45, masonryHash(floor(q).add(seed.mul(17))))
    col.assign(mix(linear(palette.geraniumLeaf), b, bloom.mul(0.8)))
  })
  const up = n.y
  const snow = smoothstep(0.35, 0.8, up).mul(max(frame.snowDust, frame.season.y)).mul(select(isKind(kind, SURF.glass), float(0), float(1)))
  const wet = wetShare(frame, up)
  glow.mulAssign(float(1).sub(snow))
  const brushed = col.mul(brushMark(frame, world, n).value.mul(select(isKind(kind, SURF.glass), float(0), float(1))).add(1))
  // Ground walls softly into the turf, add crisp eaves overhang shadow, and warm sunlit facades.
  const sunWarm = smoothstep(0.1, 0.7, dot(n, frame.sunDirection)).mul(select(isKind(kind, SURF.glass).or(isKind(kind, SURF.roof)), float(0), float(1)))
  const underEaves = float(1).sub(smoothstep(0.05, 0.9, max(eaves.sub(v), 0))).mul(select(isKind(kind, SURF.glass).or(kind.greaterThan(SURF.roof - 0.5)), float(0), float(1)))
  const warmed = brushed.mul(mix(vec3(1), vec3(1.09, 1.04, 0.92), sunWarm)).mul(float(1).sub(underEaves.mul(0.28)))
  const grounded = warmed.mul(mix(float(0.72), float(1), smoothstep(0, 0.9, positionLocal.y)))
  return mix(wetColour(grounded, wet), linear(palette.snow), snow)
}

export function createHouseMaterial(options: HouseMaterialOptions): MaterialHandle<GouacheMaterial> {
  const { frame, eye, cut } = options
  const material = new GouacheMaterial(frame)
  material.name = 'houses'
  const house = attribute<'vec4'>(HOUSE_ATTRIBUTE, 'vec4')
  const surfAttr = attribute<'vec4'>(SURF_ATTRIBUTE, 'vec4')
  const base = attribute<'vec3'>('color', 'vec3')
  const toEye = vec2(house.x, house.y).sub(eye.xz)
  const shown = step(dot(toEye, toEye), cut.mul(cut))
  material.positionNode = positionLocal.mul(shown)
  keepMotion(material)
  material.castShadowPositionNode = positionLocal.mul(shown)

  const vSurf = varying(surfAttr)
  const vHouse = varying(vec3(house.z, floor(house.w).div(100), fract(house.w)))
  const vBase = varying(base)
  const glow = vec3(0).toVar('houseGlow')
  material.colorNode = Fn(() => shadeSurface(frame, { surf: vSurf, house: vHouse, base: vBase, world: positionWorld }, glow))()
  material.emissiveNode = glow
  return { material, dispose: () => material.dispose() }
}
