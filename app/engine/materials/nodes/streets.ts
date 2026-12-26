/**
 * Village streets and flags; the props are drawn by `houses.ts`.
 *
 * - Streets: ribbons over the ground with per-vertex `aStreet` (across the
 *   ribbon from -1 at the left edge to 1 at the right, the surface from
 *   `buildings/streets.ts` `SURFACE` plus 8 on a main road, metres along,
 *   and the distance to an open end in units of the end fade, 1 or more for
 *   none) and `aHalf` (the half-width, metres). They write no depth and
 *   draw after the terrain.
 * - Flags: cloth hanging from the pole, with `aFlag` (1 Swiss, 0 Graubünden; a phase).
 */
import { Color, DoubleSide, type Node } from 'three/webgpu'
import { GouacheMaterial } from './lib/gouache-light'
import {
  Discard,
  Fn,
  If,
  abs,
  attribute,
  cameraViewMatrix,
  clamp,
  faceDirection,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  mix,
  normalGeometry,
  normalWorld,
  normalize,
  positionGeometry,
  positionWorld,
  screenCoordinate,
  select,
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
import type { PlacedOptions } from './buildings'
import type { MaterialHandle } from './handle'
import { masonryHash } from './lib/masonry'
import { foldHidden, placedInstance } from './lib/placed'
import { keepMotion } from './lib/motion'

type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

export const STREET_ATTRIBUTE = 'aStreet'
export const STREET_HALF_ATTRIBUTE = 'aHalf'
export const FLAG_ATTRIBUTE = 'aFlag'

function linear(hex: number): Vec3 {
  const c = new Color(hex)
  return vec3(c.r, c.g, c.b)
}

/** Smooth value noise over the hash, at world metres `p`. */
function valueNoise(p: Vec2): Float {
  const i = floor(p)
  const f = fract(p)
  const u = f.mul(f).mul(f.mul(-2).add(3))
  const a = masonryHash(i)
  const b = masonryHash(i.add(vec2(1, 0)))
  const c = masonryHash(i.add(vec2(0, 1)))
  const d = masonryHash(i.add(vec2(1, 1)))
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y)
}

/** Interleaved gradient noise: the temporal resolve turns a dither into a smooth fade. */
function dither(): Float {
  return fract(fract(screenCoordinate.x.mul(0.06711056).add(screenCoordinate.y.mul(0.00583715))).mul(52.9829189))
}

function snowOn(frame: FrameUniforms, up: Float): Float {
  return smoothstep(0.35, 0.8, up).mul(max(frame.snowDust, frame.season.y))
}

/**
 * Asphalt lanes with sett gutters, cobbles, gravel, dirt tracks with a grass
 * strip, and footpaths. Ragged edges and ribbons thinner than a pixel are
 * dithered out, not blended.
 */
export function createStreetMaterial(frame: FrameUniforms): MaterialHandle<GouacheMaterial> {
  const material = new GouacheMaterial(frame)
  material.name = 'streets'
  material.depthWrite = false
  material.polygonOffset = true
  material.polygonOffsetFactor = -2
  material.polygonOffsetUnits = -4
  const street = attribute<'vec4'>(STREET_ATTRIBUTE, 'vec4')
  const half = attribute<'float'>(STREET_HALF_ATTRIBUTE, 'float')
  material.colorNode = Fn(() => {
    const across = street.x.toVar()
    const code = floor(street.y.add(0.5)).toVar()
    const main = step(7.5, code).toVar()
    const surface = code.sub(main.mul(8)).toVar()
    const along = street.z.toVar()
    const edge = abs(across).toVar()
    const fromEdge = float(1).sub(edge).mul(half).toVar()
    const w = positionWorld.xz.toVar()
    // Derivatives first, outside every branch.
    const acrossPix = max(fwidth(across), 1e-5)
    const pix = max(fwidth(w.x), fwidth(w.y))
    const widthPix = float(2).div(acrossPix)
    const lineSharp = float(1).sub(smoothstep(0.15, 0.4, pix)).toVar()

    const asphalt = linear(palette.streetAsphalt)
    const cobble = linear(palette.streetCobble)
    const gravel = linear(palette.streetGravel)
    const dirt = linear(palette.streetDirt)
    const footpath = linear(palette.footpath)
    const grass = linear(palette.meadow)
    const ragged = float(1).toVar()
    const col = asphalt.toVar()
    If(surface.lessThan(0.5), () => {
      col.assign(asphalt.mul(valueNoise(w.mul(0.3)).mul(0.12).add(0.93)))
      col.assign(mix(col, asphalt.mul(0.86), step(0.8, valueNoise(w.mul(0.12).add(5))).mul(0.6)))
      If(main.greaterThan(0.5), () => {
        const line = step(0.35, fromEdge).mul(float(1).sub(step(0.5, fromEdge))).mul(lineSharp)
        col.assign(mix(col, linear(palette.roadLine), line.mul(0.85)))
      }).Else(() => {
        // A gutter of setts along each edge.
        const gutter = float(1).sub(step(0.4, fromEdge))
        col.assign(mix(col, cobble.mul(0.9), gutter))
      })
      ragged.assign(0.985)
    }).ElseIf(surface.lessThan(1.5), () => {
      // Cobbles painted as soft patches of tone, no joints.
      col.assign(cobble.mul(valueNoise(w.mul(0.5)).mul(0.16).add(0.92)))
      col.assign(mix(col, cobble.mul(0.8), step(0.86, edge).mul(0.6)))
    }).ElseIf(surface.lessThan(2.5), () => {
      col.assign(gravel.mul(valueNoise(w.mul(0.5)).mul(0.14).add(0.9)))
      col.assign(mix(col, gravel.mul(0.9), smoothstep(0.3, 0.7, edge).mul(0.4)))
      ragged.assign(valueNoise(vec2(along.mul(0.7), across.mul(3))).mul(0.1).add(0.9))
    }).ElseIf(surface.lessThan(3.5), () => {
      // Two wheel ruts with grass between and at the sides.
      const rut = float(1).sub(smoothstep(0.12, 0.3, abs(edge.sub(0.5))))
      const strip = float(1).sub(smoothstep(0.14, 0.26, edge.add(valueNoise(vec2(along.mul(0.5), 3)).mul(0.08))))
      const soil = dirt.mul(valueNoise(w.mul(0.6)).mul(0.16).add(0.9))
      const turf = grass.mul(valueNoise(w.mul(0.8)).mul(0.2).add(0.9))
      const tracked = mix(turf, soil, max(rut, 0.25))
      col.assign(mix(tracked, grass.mul(valueNoise(w).mul(0.16).add(0.92)), strip.mul(0.85)))
      ragged.assign(valueNoise(vec2(along.mul(0.6), across.mul(2).add(7))).mul(0.22).add(0.78))
    }).Else(() => {
      const trodden = footpath.mul(valueNoise(w.mul(0.9)).mul(0.14).add(0.92))
      col.assign(mix(trodden.mul(0.92), trodden, smoothstep(0, 0.6, edge)))
      col.assign(mix(col, grass, smoothstep(0.55, 1, edge).mul(0.55)))
      ragged.assign(valueNoise(vec2(along.mul(0.9), across.mul(2).add(3))).mul(0.38).add(0.62))
    })
    const keep = float(1).sub(smoothstep(ragged.sub(0.12), ragged, edge)).mul(clamp(street.w, 0, 1)).mul(clamp(widthPix.div(2.5), 0, 1))
    Discard(dither().greaterThanEqual(keep))
    const snow = snowOn(frame, normalWorld.y).mul(0.85)
    return mix(col, linear(palette.snow), snow)
  })()
  return { material, dispose: () => material.dispose() }
}

function toView(normal: Vec3): Vec3 {
  return normalize(cameraViewMatrix.mul(vec4(normal, 0)).xyz)
}

/**
 * Flags on house poles: the Swiss cross, and the arms of Graubünden (the
 * Grey League, the ibex of the League of God's House, and the blue and gold
 * cross of the Ten Jurisdictions). The cloth ripples more toward its free end
 * and hangs limp without wind.
 */
export function createFlagMaterial(options: PlacedOptions): MaterialHandle<GouacheMaterial> {
  const { frame } = options
  const material = new GouacheMaterial(frame)
  material.name = 'flags'
  material.side = DoubleSide
  material.surface.translucency = float(0.5)
  const instance = placedInstance()
  const flag = attribute<'vec2'>(FLAG_ATTRIBUTE, 'vec2')
  const p = positionGeometry
  const flutter = frame.windStrength.add(0.35)
  const phase = frame.time.mul(frame.windStrength.mul(3).add(2)).sub(p.x.mul(5)).add(flag.y.mul(6.2832))
  const local = vec3(p.x, p.y.sub(float(1).sub(flutter.mul(0.8)).mul(0.25).mul(p.x).mul(p.x)), p.z.add(sin(phase).mul(0.09).mul(p.x).mul(flutter)))
  const world = instance.world(local)
  material.positionNode = foldHidden(instance, world, instance.within(options.eye, options.reach))
  keepMotion(material)
  material.castShadowPositionNode = foldHidden(instance, world, instance.within(options.eye, options.shadowReach))
  material.normalNode = toView(varying(instance.normal(normalGeometry))).mul(faceDirection)
  const vUv = varying(vec2(p.x, p.y.add(1)))
  const vKind = varying(flag.x)
  material.colorNode = Fn(() => {
    const st = vUv
    const white = linear(palette.wallWhite)
    const dark = linear(palette.bogie)
    const c = white.toVar()
    If(vKind.greaterThan(0.5), () => {
      // Swiss: a white cross of arms one sixth wide on red.
      const d = abs(st.sub(0.5))
      const cross = max(step(d.x, 1 / 12).mul(step(d.y, 0.3)), step(d.y, 1 / 12).mul(step(d.x, 0.3)))
      c.assign(mix(linear(palette.swissRed), white, cross))
    }).Else(() => {
      const third = floor(st.x.mul(3)).toVar()
      const f = vec2(fract(st.x.mul(3)), st.y).toVar()
      If(third.lessThan(0.5), () => {
        c.assign(select(f.x.lessThan(0.5), dark, white))
      }).ElseIf(third.lessThan(1.5), () => {
        c.assign(mix(white, dark, step(length(f.sub(0.5).mul(vec2(1, 1.4))), 0.22)))
      }).Else(() => {
        const gold = abs(step(0.5, f.x).sub(step(0.5, f.y))).lessThan(0.5)
        c.assign(select(gold, linear(palette.grisonsGold), linear(palette.grisonsBlue)))
      })
    })
    return c
  })()
  return { material, dispose: () => material.dispose() }
}
