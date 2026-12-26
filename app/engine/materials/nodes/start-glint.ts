/**
 * The golden glint over a race's start perch: a soft four-pointed sparkle
 * with a warm halo, and a faint column of light rising from it, both
 * pulsing gently. Unlit, unfogged and blended over the scene rather than
 * added to it, so the gold reads against a bright sky and through the
 * valley haze from about 2 km. The sparkle is drawn on a unit square that
 * faces the camera, UV 0 to 1 across; the column on a unit square standing
 * on its bottom edge, UV y 0 at the perch to 1 at its top.
 */
import { Color, DoubleSide, MeshBasicNodeMaterial, NormalBlending, type Node, type UniformNode } from 'three/webgpu'
import { abs, cameraPosition, float, length, max, min, mix, positionWorld, pow, sin, smoothstep, uniform, uv, vec2 } from 'three/tsl'
import type { FrameUniforms } from '../../lighting/frame-uniforms'

export interface StartGlintHandle {
  sparkle: MeshBasicNodeMaterial
  column: MeshBasicNodeMaterial
  /** 0 hidden to 1 shown, eased by the owner. */
  opacity: UniformNode<'float', number>
  dispose(): void
}

type Float = Node<'float'>

/** Linear colours: the sparkle's warm gold and its paler heart; brighter than this, tone mapping turns the gold white. */
const GOLD = new Color(1, 0.55, 0.12)
const HEART = new Color(1, 0.82, 0.45)

function glintMaterial(name: string): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial()
  material.name = name
  material.transparent = true
  material.depthWrite = false
  material.blending = NormalBlending
  material.side = DoubleSide
  material.fog = false
  return material
}

export function createStartGlintMaterials(uniforms: FrameUniforms): StartGlintHandle {
  const opacity = uniform(0)
  const pulse = sin(uniforms.time.mul(2.1)).mul(0.5).add(0.5)
  // Metres from the eye: the column fades out close by, so a perch the eagle is about to land on is not wrapped in light.
  const near = length(cameraPosition.sub(positionWorld))

  const sparkle = glintMaterial('start-glint')
  const p = uv().sub(vec2(0.5)).mul(2)
  const r = length(p)
  const heart = pow(float(1).sub(smoothstep(0, 0.3, r)), 1.5)
  const halo = pow(float(1).sub(smoothstep(0, 1, r)), 2.5).mul(0.45)
  // Four long points and four short ones between them, each tapering to its tip; the long ones breathe with the pulse.
  const reach = pulse.mul(0.25).add(0.7)
  const point = (x: Float, y: Float, tip: Float): Float =>
    float(1).sub(smoothstep(0, tip, x)).mul(float(1).sub(smoothstep(0, float(0.12).mul(float(1).sub(x.div(tip))).add(0.01), y)))
  const ax = abs(p.x)
  const ay = abs(p.y)
  const dx = abs(p.x.add(p.y)).mul(0.7071)
  const dy = abs(p.x.sub(p.y)).mul(0.7071)
  const long = max(point(ax, ay, reach), point(ay, ax, reach))
  const short = max(point(dx, dy, reach.mul(0.45)), point(dy, dx, reach.mul(0.45))).mul(0.6)
  const shape = min(heart.add(halo).add(long).add(short), 1).mul(pulse.mul(0.3).add(0.7))
  sparkle.colorNode = mix(uniform(GOLD), uniform(HEART), heart).mul(1.6)
  sparkle.opacityNode = shape.mul(opacity).mul(smoothstep(4, 25, near).mul(0.4).add(0.6))

  const column = glintMaterial('start-glint-column')
  const c = uv()
  const across = pow(float(1).sub(smoothstep(0, 0.5, abs(c.x.sub(0.5)))), 2)
  const up = pow(float(1).sub(c.y), 1.6).mul(smoothstep(0, 0.04, c.y))
  column.colorNode = uniform(GOLD).mul(1.4)
  column.opacityNode = across.mul(up).mul(pulse.mul(0.15).add(0.6)).mul(opacity).mul(smoothstep(20, 90, near))

  return {
    sparkle,
    column,
    opacity,
    dispose: () => {
      sparkle.dispose()
      column.dispose()
    },
  }
}
