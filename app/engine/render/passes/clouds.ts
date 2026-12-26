/**
 * The painted clouds over the ground and the god rays. The sky behind
 * everything already shows the clouds (`lighting/sky.ts`), so rain and snow
 * stay in front of them. This pass lays the clouds over the
 * ground nearer than they are, after the ground's own haze, and adds the
 * rays of sun through gaps in the volumetric clouds' buffer
 * (`cloud-buffer.ts`), past ridges and through trees, strongest when the
 * sun is low.
 */
import { Fn, clamp, exp, float, getViewPosition, max, screenSize, screenUV, select, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl'
import type { PerspectiveCamera, RenderTarget } from 'three/webgpu'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { RenderPass } from '../pass'
import { sceneLeftOut } from '../settings'
import { AIR_LOOK } from '../../painterly/look/air'
import { CloudBufferNode } from './cloud-buffer'

/** Share of the rays taken away by night, when the moon is the key light. */
const RAY_NIGHT_CUT = 0.6

export function cloudsPass(uniforms: FrameUniforms): RenderPass {
  let node: CloudBufferNode | null = null
  return {
    name: 'clouds',
    enabled: (settings) => !sceneLeftOut(settings, 'clouds'),
    build(frame, settings) {
      const camera = frame.camera as PerspectiveCamera
      const buffer = new CloudBufferNode(uniforms, frame.depth, camera, settings)
      node = buffer
      const { clouds, rays } = buffer.textures()
      const projectionInverse = uniform(camera.projectionMatrixInverse)
      const color = Fn(() => {
        const base = frame.color.toVar()
        const bufferUV = buffer.bufferAt(getViewPosition(screenUV, float(0.5), projectionInverse))
        const cloud = clouds.sample(bufferUV)
        const cloudRgb = max(cloud.rgb, vec3(0))
        const cloudA = clamp(cloud.a, 0, 1)
        const clouded = base.rgb.mul(cloudA).add(cloudRgb)

        const sun = buffer.sunOnScreen()
        const away = screenUV.sub(sun.xy).mul(vec2(screenSize.x.div(screenSize.y), 1)).length()
        const low = float(1).sub(smoothstep(0.08, 0.5, uniforms.sunDirection.y))
        // A closed deck lets no shafts through, and the moon's are faint; the gloom alone stays low at night.
        const deck = float(1).sub(smoothstep(0.5, 1, uniforms.cloudCover))
        const moonlit = float(1).sub(uniforms.night.mul(RAY_NIGHT_CUT))
        const strength = sun.z.mul(low.mul(0.7).add(0.3)).mul(float(1).sub(uniforms.cloudGloom)).mul(deck).mul(moonlit).mul(AIR_LOOK.clouds.rays)
        const shafts = vec3(1).mul(uniforms.paintLightTint).mul(uniforms.sunColor).mul(rays.sample(bufferUV).r.mul(exp(away.mul(-AIR_LOOK.clouds.rayFalloff))).mul(strength))
        const lit = settings.godRayTaps > 0 ? clouded.add(shafts) : clouded
        return vec4(select(uniforms.underwater.greaterThan(0.5), base.rgb, lit), base.a)
      })()
      return { ...frame, color }
    },
    targets(): Record<string, RenderTarget> {
      return node?.targets() ?? {}
    },
    show(shown) {
      if (node) node.shown = shown
    },
    dispose() {
      node?.dispose()
      node = null
    },
  }
}
