/**
 * Analytic sky and horizon reflection for glossy surfaces when no cubemap is
 * bound: sky dome gradient, twilight sun glow, drifting cloud streaks, and a
 * muted alpine ridge band below the horizon.
 */
import type { Node } from 'three/webgpu'
import { abs, dot, exp, float, max, mix, pow, sin, smoothstep, vec2 } from 'three/tsl'
import type { FrameUniforms } from '../../../lighting/frame-uniforms'

export function skyMirror(frame: FrameUniforms, ray: Node<'vec3'>): Node<'vec3'> {
  const up = ray.y
  const sky = mix(frame.skyHorizon, frame.skyZenith, smoothstep(0, 0.7, up))
  const sunAlign = max(dot(ray, frame.sunDirection), 0)
  const twilight = frame.skyGlow.mul(pow(sunAlign, 5).mul(0.55).add(exp(abs(up).mul(-12)).mul(0.25)))
  const domeUV = ray.xz.div(max(up, 0.14)).mul(0.28).sub(frame.cloudDrift.xy.mul(0.00004))
  const streak = frame.noise.sample(domeUV).r.mul(0.65).add(frame.noise.sample(domeUV.mul(2.4).add(vec2(0.31, 0.17))).g.mul(0.35))
  const cloudMask = smoothstep(float(0.62).sub(frame.cloudCoverage.mul(0.32)), float(0.86).sub(frame.cloudCoverage.mul(0.24)), streak)
    .mul(smoothstep(0.04, 0.24, up)).mul(frame.cloudCoverage)
  const cloudLit = frame.skyLight.mul(0.75).add(frame.sunColor.mul(pow(sunAlign, 3).mul(0.45).add(0.25))).mul(float(1).sub(frame.cloudGloom.mul(0.55)))
  const dome = mix(sky.add(twilight), cloudLit, cloudMask.mul(0.65))
  const ridgeLine = sin(ray.x.mul(5.2).add(ray.z.mul(3.7))).mul(0.035).add(0.04)
  const ground = frame.groundLight.mul(0.6).add(frame.hazeColor.mul(0.22))
  const below = float(1).sub(smoothstep(ridgeLine.sub(0.08), ridgeLine.add(0.05), up))
  const band = frame.skyHorizon.mul(exp(abs(up).mul(-24)).mul(0.26))
  return mix(dome, ground, below).add(band)
}

export function fresnel(facing: Node<'float'>, f0: number): Node<'float'> {
  return pow(float(1).sub(facing), 5).mul(1 - f0).add(f0)
}
