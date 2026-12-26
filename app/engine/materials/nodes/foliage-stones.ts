/**
 * The scree stones as a gouache node material. A stone takes the colour of
 * the loose stone the terrain paints at its foot, with the same broad
 * value fields, so the stones read as the scree itself, lit by the sun
 * and turned to it plane by plane. Each shrinks to nothing toward the end
 * of its reach, and stones under the snow line sink under the snow.
 *
 * Instances carry their pose in the kind as the rocks do (`rockKind` in
 * `foliage/placement.ts`). The meshes have the identity matrix, so the
 * position is in world space.
 */
import { FrontSide, type Vector2 } from 'three/webgpu'
import type { UniformNode } from 'three/webgpu'
import { color, cos, float, floor, Fn, mix, normalGeometry, normalize, positionGeometry, positionWorld, select, sin, smoothstep, varying, vec3 } from 'three/tsl'
import type { GouacheMaterial } from './lib/gouache-light'
import { palette } from '../../palette'
import { WORLD } from '../../geo'
import { ROCK_MODELS } from '../../foliage/rock-shapes'
import { ROCK_STRETCHES, ROCK_TILT_STEP, ROCK_TILT_STEPS, ROCK_YAW_STEPS } from '../../foliage/placement'
import type { MaterialHandle } from './handle'
import { instanceLife, readInstance } from './lib/instances'
import { TAU, linear, snowOn, gouache, toView, yawTurn, type FoliageDrawInputs, type Vec3 } from './foliage-common'
import { brushMark } from './lib/brush'
import { SURFACES_LOOK } from '../../painterly/look/surfaces'
import { lookColours, lookNumbers } from './lib/look-uniforms'
import { keepMotion } from './lib/motion'

const TERRAIN = lookNumbers(SURFACES_LOOK.terrain)
/** Share of its slope a stone's tilt takes (`foliage/stones.ts` lays it at 0.85 to 1 of it). */
const STONE_TILT_SHARE = 0.92
const STONE_SHADE = vec3(1.08, 1.0, 0.88)
const COLOURS = lookColours(SURFACES_LOOK.colours)

export interface StoneDrawInputs extends FoliageDrawInputs {
  /** Metres from the eye where stones start to shrink, and where they are gone. */
  shrink: UniformNode<'vec2', Vector2>
}

export function createStoneMaterial(options: StoneDrawInputs): MaterialHandle<GouacheMaterial> {
  const { frame, eye } = options
  const material = gouache(frame, options.name, FrontSide)
  const read = readInstance(options.pages)
  const life = instanceLife(read, eye, options.fade)
  const pose = floor(read.kind.add(0.5).div(ROCK_MODELS))
  const poseRest = floor(pose.add(0.5).div(ROCK_YAW_STEPS))
  const yaw = pose.sub(poseRest.mul(ROCK_YAW_STEPS)).mul(TAU / ROCK_YAW_STEPS)
  const stretchIndex = floor(poseRest.add(0.5).div(ROCK_TILT_STEPS))
  const tilt = poseRest.sub(stretchIndex.mul(ROCK_TILT_STEPS)).mul(ROCK_TILT_STEP)
  let stretch: Vec3 = vec3(...ROCK_STRETCHES[ROCK_STRETCHES.length - 1]!)
  for (let k = ROCK_STRETCHES.length - 2; k >= 0; k--) stretch = select(stretchIndex.lessThan(k + 0.5), vec3(...ROCK_STRETCHES[k]!), stretch)
  const tc = cos(tilt)
  const ts = sin(tilt)
  // The tilt tips the +z end down, the side the placement turned downhill.
  const tip = (v: Vec3): Vec3 => vec3(v.x, v.y.mul(tc).sub(v.z.mul(ts)), v.y.mul(ts).add(v.z.mul(tc)))
  const normal = normalize(yawTurn(tip(normalGeometry.div(stretch)), yaw))

  const elevation = read.base.y.add(WORLD.elevationOffset)
  const snowLine = frame.snowLineY.add(WORLD.elevationOffset)
  const buried = smoothstep(snowLine.sub(40), snowLine, elevation).max(frame.season.y)
  const size = float(1).sub(smoothstep(options.shrink.x, options.shrink.y, life.distance)).mul(float(1).sub(buried))
  const local = tip(positionGeometry.mul(stretch)).mul(life.scale.mul(size))
  material.positionNode = mix(read.base, read.base.add(yawTurn(local, yaw)), life.shown)
  keepMotion(material)

  // The terrain's broad value fields at the stone's foot, read once per vertex.
  const lookup = (metres: number) => frame.noise.sample(read.base.xz.div(metres)).level(float(0))
  const value = lookup(1520).r.mul(2).sub(1).mul(TERRAIN.fieldBroad)
    .add(lookup(760).g.mul(2).sub(1).mul(TERRAIN.fieldMid))
    .add(lookup(SURFACES_LOOK.terrain.patchMetres * 16).a.mul(2).sub(1).mul(TERRAIN.fieldSmall))
    .add(1)
  // On gentle slopes the terrain mixes dry turf into the scree; the stone's tilt follows its slope, so it gives the same share.
  const up = cos(tilt.div(STONE_TILT_SHARE))
  const turfed = smoothstep(0.8, 0.95, up).mul(0.25)
  const scree = mix(COLOURS.scree, linear(palette.dryGrass), turfed).mul(value)
  // Each stone a little lighter or darker than the scree round it, never another hue.
  const vGround = varying(scree.mul(life.hue.mul(0.3).add(1)))
  const vShown = varying(life.shown.mul(smoothstep(0.04, 0.05, size)))
  const vNormal = varying(normal)
  const vLift = varying(local.y)

  const mark = brushMark(frame, positionWorld, vNormal)
  material.colorNode = Fn(() => {
    // Earth and damp darken the foot, which seats the stone in the scree.
    const c = vGround.mul(smoothstep(0, 0.05, vLift).mul(0.3).add(0.7)).toVar()
    c.mulAssign(mark.value.add(1))
    return mix(c, color(palette.snow), snowOn(frame, vNormal.y))
  })()
  material.maskNode = vShown.greaterThan(0.5)
  // The shade stays in the scree's own warm grey, as on the ground round it, instead of turning to the sky's blue.
  material.surface.shade = STONE_SHADE
  material.normalNode = toView(normalize(vNormal.add(mark.tilt)))
  return { material, dispose: () => material.dispose() }
}
