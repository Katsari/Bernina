/**
 * The slopes, forests, peaks and clouds mirrored in still lakes, in screen
 * space. A lake is level, so its reflected ray is the view ray with the
 * vertical flipped; the pass marches it through the scene's depth and takes
 * the resolved colour where it meets the scene, or where it leaves through
 * the sky. Where it finds nothing, off screen or turning back past the eye,
 * the lake keeps the sky its material mirrored. The water writes where and
 * how much it mirrors into the scene's `mirror` target
 * (`materials/nodes/lib/lake-mirror.ts`).
 *
 * It runs on the resolved, hazed and clouded colour, so the mirrored
 * mountain wears its own haze and the clouds come with it. The sums are in
 * `water/mirror.ts`.
 */
import { Break, Fn, If, Loop, clamp, dot, float, getScreenPosition, getViewPosition, max, min, mix, pow, screenSize, screenUV, sin, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { airAlong } from '../../lighting/aerial'
import { skyRadiance } from '../../lighting/sky'
import { LAKE_MIRROR, MIRROR_GROWTH } from '../../water/mirror'
import type { RenderPass } from '../pass'
import { sceneLeftOut } from '../settings'
import { isSky } from '../sky-mask'

/** The least mirror share worth a march; below it the colour channels are too faint to divide back out. */
const LEAST_SHARE = 0.004
const LUMA = vec3(0.2126, 0.7152, 0.0722)

export function lakeReflectionPass(uniforms: FrameUniforms): RenderPass {
  return {
    name: 'lake-reflection',
    enabled: (settings) => settings.antiAliasing !== 'none' && !sceneLeftOut(settings, 'lakeReflection'),
    build(frame) {
      const source = frame.colorTexture
      if (!source) return frame
      const { depth, mirror, camera } = frame
      const projection = uniform(camera.projectionMatrix)
      const projectionInverse = uniform(camera.projectionMatrixInverse)
      const worldToView = uniform(camera.matrixWorldInverse)
      const cameraWorld = uniform(camera.matrixWorld)
      const eye = uniform(camera.position)
      const sky = skyRadiance(uniforms)
      const tint = vec3(...LAKE_MIRROR.tint)

      const onScreen = (uv: Node<'vec2'>): Node<'bool'> => uv.x.greaterThanEqual(0).and(uv.x.lessThanEqual(1)).and(uv.y.greaterThanEqual(0)).and(uv.y.lessThanEqual(1))
      /** Metres the scene lies nearer than the view-space point `q`, along the view axis; negative when `q` is nearer. */
      const behindScene = (q: Node<'vec3'>, uv: Node<'vec2'>): Node<'float'> => getViewPosition(uv, depth.sample(uv).r, projectionInverse).z.sub(q.z)
      // A side fades only as far as the ray came nearer to it than the water it left, so a lake at the screen's side keeps its mirror.
      const sideFade = (to: Node<'float'>, from: Node<'float'>): Node<'float'> =>
        smoothstep(0, LAKE_MIRROR.edge, to.add(LAKE_MIRROR.edge).sub(min(from, LAKE_MIRROR.edge)))
      const edgeFade = (uv: Node<'vec2'>): Node<'float'> =>
        sideFade(uv.x, screenUV.x).mul(sideFade(uv.x.oneMinus(), screenUV.x.oneMinus()))
          .mul(smoothstep(0, LAKE_MIRROR.top, uv.y)).mul(sideFade(uv.y.oneMinus(), screenUV.y.oneMinus()))

      const color = Fn(() => {
        // Read first so the temporal resolve stays in the graph and runs.
        const own = vec4(frame.color).toVar()
        const data = mirror.sample(screenUV).toVar()
        const share = data.a
        If(share.greaterThan(LEAST_SHARE).and(uniforms.underwater.lessThan(0.5)), () => {
          const surface = getViewPosition(screenUV, depth.sample(screenUV).r, projectionInverse).toVar()
          const view = surface.normalize()
          const up = worldToView.mul(vec4(0, 1, 0, 0)).xyz
          const ray = view.sub(up.mul(view.dot(up).mul(2))).toVar()

          const near = float(0).toVar()
          const far = float(-1).toVar()
          Loop(LAKE_MIRROR.steps, ({ i }) => {
            const t = float(LAKE_MIRROR.near).mul(pow(float(MIRROR_GROWTH), float(i)))
            const q = surface.add(ray.mul(t))
            If(q.z.greaterThan(-0.1), () => {
              Break()
            })
            const uv = getScreenPosition(q, projection)
            If(onScreen(uv).not(), () => {
              Break()
            })
            // The first point behind the scene brackets the crossing. Far out a step is hundreds of metres, so
            // a thickness test here would let most rows overshoot a slope and only some hit it, in dashes. Just
            // over far water the depth cannot tell the ray from the lake under it, so a margin keeps it off itself.
            If(behindScene(q, uv).greaterThan(q.z.negate().mul(LAKE_MIRROR.hitDepth)), () => {
              far.assign(t)
              Break()
            })
            near.assign(t)
          })

          const hitUV = vec2(-1).toVar()
          If(far.greaterThan(0), () => {
            Loop(LAKE_MIRROR.refine, () => {
              const mid = near.add(far).mul(0.5)
              const q = surface.add(ray.mul(mid))
              If(behindScene(q, getScreenPosition(q, projection)).greaterThan(0), () => {
                far.assign(mid)
              }).Else(() => {
                near.assign(mid)
              })
            })
            // A true crossing closes in as the refine halves the step; a ray that passed behind a nearer
            // surface stays a depth jump away, and that is no hit.
            const end = surface.add(ray.mul(far))
            const endUV = getScreenPosition(end, projection)
            If(behindScene(end, endUV).lessThan(far.sub(near).mul(LAKE_MIRROR.hitSteps).add(end.z.negate().mul(LAKE_MIRROR.hitDepth))), () => {
              hitUV.assign(endUV)
            })
          }).ElseIf(ray.z.lessThan(0), () => {
            // No surface met: the mirrored sky, clouds and all, where the ray leaves through the sky on screen.
            const skyUV = getScreenPosition(ray.mul(1e6), projection)
            If(onScreen(skyUV).and(isSky(depth.sample(skyUV).r)), () => {
              hitUV.assign(skyUV)
            })
          })

          If(hitUV.x.greaterThanEqual(0), () => {
            const kept = data.rgb.div(share)
            const swayX = sin(screenUV.y.mul(screenSize.y).mul(0.18).add(uniforms.time.mul(1.9))).mul(kept.x).mul(LAKE_MIRROR.dabPixels * 0.55).div(screenSize.x)
            const dab = vec2(swayX, kept.x.mul(LAKE_MIRROR.dabPixels).div(screenSize.y))
            const mirrored = source.sample(clamp(hitUV.add(dab), vec2(0.001), vec2(0.999))).rgb.mul(tint)
            const turn = smoothstep(LAKE_MIRROR.turnFrom, LAKE_MIRROR.turnTo, ray.z.negate())
            const weight = edgeFade(hitUV).mul(turn).mul(float(1).sub(kept.y.mul(LAKE_MIRROR.gustKeepsSky)))
            // The material's sky goes out as a share of this pixel's brightness, dimmed by the lake's haze, keeping
            // its hue: AO and haze have changed it since, so taking it out colour by colour would turn the lake orange.
            // Along a shore the jittered mirror texel can sit on a darker resolved pixel, land or forest, where
            // this share runs far past 1; there the pixel is left as it is, or it would turn black.
            const distance = surface.length()
            const direction = cameraWorld.mul(vec4(view, 0)).xyz
            const { kept: clear } = airAlong(uniforms, sky, distance, eye.y, eye.y.add(direction.y.mul(distance)), direction)
            const skyRatio = data.z.mul(dot(clear, LUMA)).div(max(dot(own.rgb, LUMA), 1e-4))
            const onWater = float(1).sub(smoothstep(LAKE_MIRROR.landRatio, LAKE_MIRROR.landRatio * 2, skyRatio))
            const swapped = own.rgb.mul(float(1).sub(min(skyRatio, 1))).add(mirrored.mul(share))
            own.assign(vec4(mix(own.rgb, swapped, weight.mul(onWater)), own.a))
          })
        })
        return own
      })()
      return { ...frame, color }
    },
    dispose() {},
  }
}
