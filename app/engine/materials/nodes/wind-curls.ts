/**
 * Wind curls: one tapered ribbon per instance along the path `curlPoint` in
 * `weather/curls.ts` describes, in a plane facing the eye and aligned with
 * the wind as the eye sees it. Sized by distance so its length and width
 * stay within a set pixel range, drawn on from its start and lifted from
 * its tail over its life, with soft edges and a dry-brush break fixed to
 * the stroke, never to the frame.
 *
 * Drawn in the overlay after the paint (`render/passes/wind-curls.ts`), in
 * display colour, so the paint filter cannot smear it and the scene's
 * upscaling cannot drop it. The blend keeps the colour premultiplied and
 * the alpha as what lets the frame through, which the pass composites over
 * the frame.
 */
import { Color, CustomBlending, DoubleSide, MeshBasicNodeMaterial, OneMinusSrcAlphaFactor, SrcAlphaFactor, ZeroFactor } from 'three/webgpu'
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraProjectionMatrixInverse, cameraViewMatrix, cameraWorldMatrix, clamp, cos, cross, dot, exp, float, length, log, max, min, mix,
  getViewPosition, mod, normalize, positionGeometry, positionView, pow, screenUV, select, sin, smoothstep, step, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl'
import type { Node, TextureNode } from 'three/webgpu'
import { CURL, CURL_CENTRE } from '../../weather/curls'
import type { MaterialHandle } from './handle'

type Float = Node<'float'>

/** Per curl: world start and birth second; unit direction of travel and speed, m/s; lead bend, signed spiral turn, tightening, natural length in metres; life in seconds (negative for an empty slot), shade 0 to 1, a random number, and how much it fades at the view's middle. */
export const CURL_ORIGIN = 'aCurlOrigin'
export const CURL_MOTION = 'aCurlMotion'
export const CURL_SHAPE = 'aCurlShape'
export const CURL_LOOK = 'aCurlLook'
/** Seconds after which the curl clock wraps; the CPU wraps birth times the same way. */
export const CURL_TIME_WRAP = 1000

export function createWindCurlUniforms() {
  return {
    time: uniform(0),
    /** Radians a pixel at 1080 lines spans. */
    pixel: uniform(0.001),
    /** View width over height. */
    aspect: uniform(16 / 9),
    /** Display colours: in sun, in shade, and far off in the haze. */
    sunTint: uniform(new Color(1, 0.97, 0.9)),
    shadeTint: uniform(new Color(0.78, 0.83, 0.92)),
    hazeTint: uniform(new Color(0.8, 0.84, 0.9)),
    /** Alpha at a stroke's middle; the weather's light and the night lower it. */
    opacity: uniform(CURL.opacity),
  }
}
export type WindCurlUniforms = ReturnType<typeof createWindCurlUniforms>

/** Metres a curl may lie behind the scene's surface and still show, so one brushing the trees does not flicker. */
const DEPTH_SOFT = 1.5

/** @param sceneDepth The scene's depth at the pixel drawn (`OverlayScene.sceneDepth`). */
export function createWindCurlMaterial(u: WindCurlUniforms, sceneDepth: TextureNode): MaterialHandle<MeshBasicNodeMaterial> {
  const material = new MeshBasicNodeMaterial()
  material.name = 'wind-curls'
  material.transparent = true
  material.depthWrite = false
  material.depthTest = false
  material.side = DoubleSide
  material.fog = false
  material.blending = CustomBlending
  material.blendSrc = SrcAlphaFactor
  material.blendDst = OneMinusSrcAlphaFactor
  material.blendSrcAlpha = ZeroFactor
  material.blendDstAlpha = OneMinusSrcAlphaFactor

  const origin = attribute<'vec4'>(CURL_ORIGIN, 'vec4')
  const motion = attribute<'vec4'>(CURL_MOTION, 'vec4')
  const shape = attribute<'vec4'>(CURL_SHAPE, 'vec4')
  const look = attribute<'vec4'>(CURL_LOOK, 'vec4')
  const s = positionGeometry.x
  const side = positionGeometry.y

  const age = mod(u.time.sub(origin.w), CURL_TIME_WRAP)
  const life = look.x
  const alive = step(age, life)
  const k = age.div(max(life, 1e-3))
  const tail = smoothstep(CURL.liftFrom, 1, k)
  const head = smoothstep(0, CURL.drawnBy, k)
  const l = mix(tail, head, s)

  const anchor = origin.xyz.add(motion.xyz.mul(motion.w.mul(age)))
  const toEye = cameraPosition.sub(anchor)
  const dist = max(length(toEye), 1e-3)
  const view = toEye.div(dist)
  const right = cameraWorldMatrix.mul(vec4(1, 0, 0, 0)).xyz
  const up = cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz
  // The level wind as the eye sees it, tilted a little by the rise; straight at the eye it lies across the view.
  const level = vec3(motion.x, 0, motion.z)
  const across = level.sub(view.mul(dot(level, view)))
  const sideways = select(dot(level, right).lessThan(0), right.negate(), right)
  const flat = normalize(select(length(across).greaterThan(length(level).mul(0.25)), across, sideways))
  const tilted = flat.add(up.mul(clamp(motion.y.mul(0.6), -CURL.tiltMost, CURL.tiltMost)))
  const e1 = normalize(tilted.sub(view.mul(dot(tilted, view))))
  const e2raw = cross(view, e1)
  const e2 = select(dot(e2raw, up).lessThan(0), e2raw.negate(), e2raw)

  // `curlSize`.
  const metresPerPixel = dist.mul(u.pixel)
  const strokeLength = min(clamp(shape.w, metresPerPixel.mul(CURL.lengthPx[0]), metresPerPixel.mul(CURL.lengthPx[1])), CURL.lengthMost)
  const strokePixels = strokeLength.div(metresPerPixel)
  const width = clamp(strokePixels.mul(CURL.widthShare), CURL.widthPx[0], CURL.widthPx[1]).mul(metresPerPixel)

  // `curlPoint`.
  const sense = select(shape.y.lessThan(0), float(-1), float(1))
  const turn = abs(shape.y)
  const lead = shape.x
  const c = shape.z
  const leadLength = 1 - CURL.curlShare
  const t = lead.mul(min(l, leadLength)).div(leadLength)
  const r1 = float(leadLength).div(lead)
  const rho = float(CURL.curlShare).mul(c).div(float(1).sub(exp(c.mul(turn).negate())))
  const psi = log(max(float(1).sub(c.mul(max(l.sub(leadLength), 0)).div(rho)), 1e-6)).negate().div(c)
  const spiral = rho.div(c.mul(c).add(1))
  const e = exp(c.mul(psi).negate())
  const a = lead.add(psi)
  const sx = e.mul(sin(a).sub(c.mul(cos(a)))).sub(sin(lead).sub(c.mul(cos(lead))))
  const sy = e.mul(c.mul(sin(a)).add(cos(a)).negate()).add(c.mul(sin(lead)).add(cos(lead)))
  const px = r1.mul(sin(t)).add(spiral.mul(sx)).sub(CURL_CENTRE.x)
  const py = r1.mul(float(1).sub(cos(t))).add(spiral.mul(sy)).mul(sense).sub(CURL_CENTRE.y)
  const angle = select(l.greaterThan(leadLength), a, t).mul(sense)
  const normal = e1.mul(sin(angle).negate()).add(e2.mul(cos(angle)))

  // A brush stroke: thin where the brush lands, widest a little before the middle, thinning into the curl.
  const swell = pow(max(sin(s.mul(Math.PI)), 0), 0.65).mul(float(1.2).sub(s.mul(0.45)))
  const centre = anchor.add(e1.mul(px.mul(strokeLength))).add(e2.mul(py.mul(strokeLength)))
  const world = centre.add(normal.mul(side.mul(width).mul(0.5).mul(swell)))
  // A dead curl folds to its anchor, which draws nothing; a select, since a product with 0 would keep a NaN.
  material.positionNode = select(alive.greaterThan(0.5), world, anchor)

  const clip = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(anchor, 1)))
  const ndc = clip.xy.div(max(clip.w, 1e-3)).mul(vec2(u.aspect, 1))
  const middleFade = mix(float(1), smoothstep(0.08, 0.4, length(ndc)), look.w)
  const near = smoothstep(CURL.near, CURL.nearSoft, dist)
  const far = float(1).sub(smoothstep(CURL.fade[0], CURL.fade[1], dist))
  const vAlpha = varying(u.opacity.mul(alive).mul(near).mul(far).mul(middleFade))
  const vHaze = varying(smoothstep(12, CURL.fade[1], dist).mul(0.65))
  const vShade: Float = varying(look.y)
  const vSeed: Float = varying(look.z)
  const vAlong: Float = varying(s)
  const vPixels: Float = varying(strokePixels.mul(head.sub(tail)))
  const vSide: Float = varying(side)

  // Silky feathered edge across the ribbon and soft taper at both ends, like a painterly air wisp.
  const edge = pow(max(float(1).sub(abs(vSide)), 0), 1.65)
  const taper = pow(max(sin(vAlong.mul(Math.PI)), 0), 0.7)
  // Fine dry-brush silk texture running along the wisp, opening further as the curl lifts.
  const dry = mix(float(0.22), float(0.72), smoothstep(0.45, 1, vAlong)).mul(sin(vAlong.mul(vPixels).div(3.2).add(vSide.mul(4.5)).add(vSeed.mul(17))).mul(0.5).add(0.5))
  const sceneDistance = getViewPosition(screenUV, sceneDepth.r, cameraProjectionMatrixInverse).z.negate()
  const behind = smoothstep(-DEPTH_SOFT, DEPTH_SOFT, sceneDistance.sub(positionView.z.negate()))
  material.opacityNode = vAlpha.mul(0.58).mul(edge).mul(taper).mul(float(1).sub(dry)).mul(behind)
  material.colorNode = mix(mix(u.sunTint, u.shadeTint, vShade), u.hazeTint, vHaze)
  return { material, dispose: () => material.dispose() }
}
