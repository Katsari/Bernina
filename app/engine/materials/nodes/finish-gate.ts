/**
 * A race's finish gate made visible: a soft gold pillar of light and a
 * round glow at each end of the gate box, and a faint curtain of light
 * across it between them. Unlit, unfogged and blended over the scene as the
 * start glint is, so the gold reads against a bright sky from about 1.5 km;
 * each grows brighter as the eye nears it, and the curtain thins away within
 * 30 m so flying through it never washes out the view.
 *
 * The pillar is drawn on a unit square standing on its bottom edge, UV y 0
 * at the ground to 1 at its top; the glow on a unit square facing the
 * camera; the curtain on a unit square along the platform, UV x 0 to 1 from
 * end to end and y 0 at the ground to 1 at the top of the gate.
 */
import { Color, DoubleSide, MeshBasicNodeMaterial, NormalBlending, type UniformNode } from 'three/webgpu'
import { abs, cameraPosition, float, length, max, min, mix, positionWorld, pow, sin, smoothstep, uniform, uv, vec2 } from 'three/tsl'
import type { FrameUniforms } from '../../lighting/frame-uniforms'

export interface FinishGateHandle {
  pillar: MeshBasicNodeMaterial
  glow: MeshBasicNodeMaterial
  curtain: MeshBasicNodeMaterial
  /** 0 hidden to 1 shown, eased by the owner. */
  opacity: UniformNode<'float', number>
  /** Metres of the gate along the platform, for the curtain's streaks. */
  length: UniformNode<'float', number>
  dispose(): void
}

/** Linear colours, as the start glint's: the warm gold and its paler heart. */
const GOLD = new Color(1, 0.55, 0.12)
const HEART = new Color(1, 0.82, 0.45)

function gateMaterial(name: string): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial()
  material.name = name
  material.transparent = true
  material.depthWrite = false
  material.blending = NormalBlending
  material.side = DoubleSide
  material.fog = false
  return material
}

export function createFinishGateMaterials(uniforms: FrameUniforms): FinishGateHandle {
  const opacity = uniform(0)
  const gateLength = uniform(140)
  const pulse = sin(uniforms.time.mul(1.7)).mul(0.5).add(0.5)
  const near = length(cameraPosition.sub(positionWorld))
  // Three quarters strength from 1.5 km, full from 150 m.
  const nearer = float(1).sub(smoothstep(150, 1500, near).mul(0.25))

  const pillar = gateMaterial('finish-gate-pillar')
  const c = uv()
  const across = pow(float(1).sub(smoothstep(0, 0.5, abs(c.x.sub(0.5)))), 2)
  const up = float(1).sub(c.y).mul(smoothstep(0, 0.03, c.y))
  pillar.colorNode = uniform(GOLD).mul(1.5)
  pillar.opacityNode = across.mul(up).mul(pulse.mul(0.1).add(0.9)).mul(nearer).mul(opacity).mul(smoothstep(8, 40, near))

  const glow = gateMaterial('finish-gate-glow')
  const r = length(uv().sub(vec2(0.5)).mul(2))
  const heart = pow(float(1).sub(smoothstep(0, 0.35, r)), 1.5)
  const halo = pow(float(1).sub(smoothstep(0, 1, r)), 2).mul(0.7)
  glow.colorNode = mix(uniform(GOLD), uniform(HEART), heart).mul(1.6)
  glow.opacityNode = min(heart.add(halo), 1).mul(pulse.mul(0.25).add(0.75)).mul(nearer).mul(opacity).mul(smoothstep(6, 30, near).mul(0.6).add(0.4))

  const curtain = gateMaterial('finish-gate-curtain')
  const k = uv()
  // Slow vertical streaks drifting along the gate, metres apart along it.
  const along = k.x.mul(gateLength)
  const t = uniforms.time
  const streaks = sin(along.mul(0.9).add(t.mul(0.8))).mul(sin(along.mul(0.37).sub(t.mul(0.5)))).mul(0.5).add(0.5)
  const ends = smoothstep(0, 0.06, k.x).mul(smoothstep(0, 0.06, float(1).sub(k.x)))
  const rise = pow(float(1).sub(k.y), 1.4).mul(smoothstep(0, 0.04, k.y))
  curtain.colorNode = mix(uniform(GOLD), uniform(HEART), streaks.mul(0.4)).mul(1.3)
  curtain.opacityNode = max(streaks, 0.35).mul(ends).mul(rise).mul(0.16).mul(nearer).mul(opacity).mul(smoothstep(6, 30, near))

  return {
    pillar,
    glow,
    curtain,
    opacity,
    length: gateLength,
    dispose: () => {
      pillar.dispose()
      glow.dispose()
      curtain.dispose()
    },
  }
}
