/**
 * Light the trains give a tunnel wall: each lit coach is a line of light at
 * window height whose pattern along the line and band up the wall sweep past
 * with the car, and each head lamp a cone ahead of its train. Read from the
 * frame uniforms the trains write (`train/tunnel-lamps.ts`).
 */
import { Color, type Node } from 'three/webgpu'
import { If, Loop, abs, clamp, dot, exp, fract, inverseSqrt, length, max, normalize, pow, smoothstep, sqrt, vec3 } from 'three/tsl'
import { palette } from '../../../palette'
import { TUNNEL_CARS, TUNNEL_HEADLIGHTS } from '../../../train/tunnel-lamps'
import type { FrameUniforms } from '../../../lighting/frame-uniforms'

/** Linear light at world point `p` with unit normal `n`, to multiply the wall's albedo by. */
export function trainLampLight(frame: FrameUniforms, p: Node<'vec3'>, n: Node<'vec3'>): Node<'vec3'> {
  const lamp = new Color(palette.tunnelLamp)
  const light = vec3(0).toVar()
  Loop(TUNNEL_CARS, ({ i }) => {
    const a = frame.tunnelCarA.element(i)
    If(a.w.greaterThan(0), () => {
      const ab = frame.tunnelCarB.element(i).sub(a.xyz)
      const len2 = max(dot(ab, ab), 1e-3)
      const h = clamp(dot(p.sub(a.xyz), ab).div(len2), 0, 1)
      const d = a.xyz.add(ab.mul(h)).sub(p)
      const across = length(d.xz)
      const band = exp(pow(d.y.div(across.mul(0.45).add(0.7)), 2).negate())
      const windows = smoothstep(0.15, 0.35, abs(fract(h.mul(sqrt(len2)).div(1.7)).sub(0.5))).mul(0.45).add(0.55)
      const facing = max(dot(n, normalize(d)), 0).mul(0.9).add(0.1)
      light.addAssign(vec3(lamp.r, lamp.g, lamp.b).mul(a.w.mul(band).mul(windows).mul(facing).div(across.mul(across).mul(0.45).add(1))))
    })
  })
  Loop(TUNNEL_HEADLIGHTS, ({ i }) => {
    const head = frame.tunnelHead.element(i)
    If(head.w.greaterThan(0), () => {
      const toLamp = head.xyz.sub(p)
      const d2 = dot(toLamp, toLamp)
      const l = toLamp.mul(inverseSqrt(max(d2, 1e-4)))
      const cone = smoothstep(0.82, 0.97, dot(l.negate(), frame.tunnelHeadDir.element(i)))
      const spill = exp(d2.mul(-0.02)).mul(0.08)
      const reach = cone.mul(14).div(d2.add(4)).add(spill)
      light.addAssign(vec3(1, 0.96, 0.86).mul(head.w.mul(reach).mul(max(dot(n, l), 0).mul(0.8).add(0.2))))
    })
  })
  return light
}
