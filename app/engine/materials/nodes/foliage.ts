/**
 * The rocks as gouache node materials: a few big planes coloured by where
 * each faces, the cliffs' strata, warm ochre lichen, moss, and the
 * world-fixed brush.
 * Every draw reads its instances through a page table (`lib/instances.ts`)
 * and follows the season and fresh snow from the frame uniforms. The
 * plants are in `foliage-plants.ts` and the far trees in `foliage-impostors.ts`.
 *
 * The meshes have the identity matrix, so the position a factory returns is
 * in world space.
 */
import { FrontSide } from 'three/webgpu'
import type { GouacheMaterial } from './lib/gouache-light'
import { abs, attribute, color, cos, float, floor, Fn, fract, mix, normalGeometry, normalize, positionGeometry, positionWorld, round, select, sin, smoothstep, varying, vec2, vec3 } from 'three/tsl'
import { palette } from '../../palette'
import { ROCK_MODELS } from '../../foliage/rock-shapes'
import { ROCK_STRETCHES, ROCK_TILT_STEP, ROCK_TILT_STEPS, ROCK_YAW_STEPS } from '../../foliage/placement'
import type { MaterialHandle } from './handle'
import { instanceLife, readInstance } from './lib/instances'
import { TAU, linear, snowOn, gouache, toView, yawTurn, type FoliageDrawInputs, type Vec3 } from './foliage-common'
import { brushMark } from './lib/brush'
import { SURFACES_LOOK } from '../../painterly/look/surfaces'
import { lookColours, lookNumbers } from './lib/look-uniforms'
import { facedColour, strataNormal, strataTone } from './lib/rock-planes'
import { WORLD } from '../../geo'
import { STRATA_NOISE_METRES } from '../../terrain/rock-planes'

const ROCK = lookNumbers(SURFACES_LOOK.rock)
const COLOURS = lookColours(SURFACES_LOOK.colours)
import { keepMotion } from './lib/motion'

export type { FoliageDrawInputs, Motion } from './foliage-common'

/** Boulders, shore stones and whalebacks: yaw, tilt and stretch come from the kind (`rockKind` in `foliage/placement.ts`). */
export function createRockMaterial(options: FoliageDrawInputs): MaterialHandle<GouacheMaterial> {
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
  // A stretched shape's normals scale by the inverse stretch.
  const normal = normalize(yawTurn(tip(normalGeometry.div(stretch)), yaw))
  const local = tip(positionGeometry.mul(stretch)).mul(life.scale)

  material.positionNode = mix(read.base, read.base.add(yawTurn(local, yaw)), life.shown)
  keepMotion(material)

  const vShown = varying(life.shown)
  const vHue = varying(life.hue)
  const vAge = varying(life.age)
  const vLichenShare = varying(fract(life.seed.mul(91.3).add(0.2)))
  const vNormal = varying(normal)
  const vLift = varying(local.y)
  const vertexColour = attribute<'vec3'>('color', 'vec3')

  // The noise is read on the face's own plane, so patches and stains do not smear down steep sides.
  const onFace = (scale: number, offset: number) => {
    const p = positionWorld
    const side = vec2(p.x.add(p.z).mul(0.7071), p.y)
    const top = smoothstep(0.45, 0.75, abs(vNormal.y))
    return mix(frame.noise.sample(side.div(scale).add(offset)).level(float(0)), frame.noise.sample(p.xz.div(scale).add(offset)).level(float(0)), top)
  }
  // Crusts of warm ochre lichen in patches with clear edges on the faces open to the sky.
  const patchNoise = onFace(SURFACES_LOOK.rock.lichenMetres, 0.31)
  // Each rock carries its own share of lichen, from a few spots to crusts over most of its top.
  const lichenEdge = float(0.78).sub(vLichenShare.mul(0.34))
  const lichenCover = smoothstep(lichenEdge, lichenEdge.add(0.06), patchNoise.g.add(vHue.mul(0.2))).mul(smoothstep(-0.2, 0.5, vNormal.y))
  // Rain runs down the steep faces in dark stains.
  const stain = smoothstep(0.55, 0.8, frame.noise.sample(vec2(positionWorld.x.add(positionWorld.z).mul(0.45), positionWorld.y.mul(0.04)).add(0.17)).r)
    .mul(float(1).sub(smoothstep(0.35, 0.7, abs(vNormal.y))))

  // A few big planes: the normal snapped to facets in the rock's own turned frame, as a painter blocks in a boulder.
  const turn = vHue.mul(TAU)
  const snapped = yawTurn(normalize(round(yawTurn(vNormal, turn).mul(ROCK.facets))), turn.negate())
  const planes = normalize(mix(vNormal, snapped, ROCK.planes))
  const mark = brushMark(frame, positionWorld, planes)

  material.colorNode = Fn(() => {
    const stone = mix(vec3(vertexColour), COLOURS.rock, ROCK.palettePull).mul(vHue.add(0.5).mul(0.2).add(0.9))
    // The same strata and facing colours as the cliffs, so a boulder reads as fallen from the face above it.
    const broad = frame.noise.sample(positionWorld.xz.div(STRATA_NOISE_METRES)).level(float(0))
    const elevation = positionWorld.y.add(WORLD.elevationOffset)
    const strata = stone.mul(strataTone(positionWorld, strataNormal(broad)))
    const c = facedColour(strata, planes.y, float(0.5), elevation, frame.snowLineY.add(WORLD.elevationOffset), fract(vHue.mul(5.3).add(vLichenShare))).toVar()
    c.mulAssign(float(1).sub(stain.mul(0.28)))
    c.assign(mix(c, COLOURS.lichen.mul(patchNoise.a.mul(0.2).add(0.9)), lichenCover.mul(ROCK.lichen)))
    // Moss on the crown and grass at the foot tie a rock into the ground, below the high scree.
    const noise = frame.noise.sample(positionWorld.xz.div(2.3).add(vHue)).g
    const green = float(1).sub(smoothstep(2450, 2750, vAge.y))
    // Some rocks are bare and some wear a cushion of moss down their sides.
    const mossShare = vAge.x.mul(vAge.x)
    const moss = smoothstep(float(0.92).sub(mossShare.mul(0.62)), float(1.15).sub(mossShare.mul(0.45)), vNormal.y.add(noise.sub(0.5).mul(0.6))).mul(green).mul(mossShare.mul(0.3).add(0.6))
    c.assign(mix(c, linear(palette.rockMoss).mul(noise.mul(0.4).add(0.8)), moss))
    const foot = float(1).sub(smoothstep(0.06, 0.4, vLift.add(noise.sub(0.5).mul(0.3)))).mul(green)
    c.assign(mix(c, linear(palette.rockSkirt).mul(noise.mul(0.3).add(0.85)), foot.mul(0.85)))
    c.mulAssign(vec3(0.18, 0.07, -0.16).mul(vHue).add(1))
    c.mulAssign(mark.value.add(1))
    return mix(c, color(palette.snow), snowOn(frame, vNormal.y))
  })()
  material.maskNode = vShown.greaterThan(0.5)
  material.normalNode = toView(normalize(planes.add(mark.tilt)))
  return { material, dispose: () => material.dispose() }
}
