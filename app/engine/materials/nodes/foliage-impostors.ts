import { DoubleSide, MeshBasicNodeMaterial, Vector4, type Texture } from 'three/webgpu'
import type { GouacheMaterial } from './lib/gouache-light'
import {
  Fn, abs, attribute, clamp, cos, cross, dot, float, floor, max, min, mix, normalize, positionGeometry, pow,
  select, sin, smoothstep, sqrt, step, texture, uniformArray, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { palette } from '../../palette'
import { IMPOSTOR_CELLS, IMPOSTOR_FRAMES } from '../../foliage/impostor-grid'
import type { MaterialHandle } from './handle'
import { instanceLife, readInstance } from './lib/instances'
import { plantCover } from './lib/plant-patterns'
import {
  BARE_SNOW_SHARE, TAU, WINTER_NEEDLE_DARK, bareTwigs, broadleafAutumn, broadleafLate, forestMass, larchLate, gouache, linear, snowCap, snowOn, toView, winterCrownSnow, yawTurn,
  type Float, type FoliageDrawInputs, type Vec2, type Vec3,
} from './foliage-common'
import { deepen } from './foliage-plants'
import { PATTERN } from '../../foliage/plants/kit'
import { keepMotion } from './lib/motion'
import { cloudShadowAt } from '../../lighting/cloud-shadow'

export type ImpostorSpecies = 'spruce' | 'larch' | 'stonepine' | 'broadleaf'

export function createImpostorBakeMaterial(output: 'albedo' | 'normal', name: string): MaterialHandle<MeshBasicNodeMaterial> {
  const material = new MeshBasicNodeMaterial()
  material.name = name
  material.side = DoubleSide
  material.toneMapped = false
  const shape = attribute<'vec4'>('aShape', 'vec4')
  const surface = shape.w
  const mass = step(PATTERN.mass - 0.5, shape.z)
  const cover = max(plantCover(shape.z, shape.xy, float(0.28)), mass)
  material.maskNode = surface.lessThan(0.5).or(cover.greaterThan(0.45))
  const light = attribute<'float'>('aLight', 'float')
  const c = attribute<'vec3'>('color', 'vec3')
  if (output === 'albedo') {
    const shaded = select(surface.lessThan(0.5), c.mul(light.mul(0.45).add(0.5)), deepen(c, light))
    material.colorNode = vec4(sqrt(max(shaded, vec3(0))), 1)
  } else {
    const n = normalize(attribute<'vec3'>('normal', 'vec3'))
    material.colorNode = vec4(n.mul(0.5).add(0.5), step(0.5, surface))
  }
  return { material, dispose: () => material.dispose() }
}

function hemiOctEncode(d: Vec3): Vec2 {
  const up = max(d.y, 0)
  const sum = max(abs(d.x).add(up).add(abs(d.z)), 1e-5)
  const p = vec2(d.x, d.z).div(sum)
  return vec2(p.x.add(p.y), p.x.sub(p.y))
}

export interface ImpostorOptions extends FoliageDrawInputs {
  species: ImpostorSpecies
  albedo: Texture
  normal: Texture
  cells: number
  frames: Vector4[]
  growFrom: number
}

const SHADOW_BELOW = 0.3
const SHADOW_WIDTH = 0.75
const SHADOW_SHIFT = 0.3
const SHADOW_SHADE = vec3(0.74, 0.84, 1.08)
const BARE_SHADOW = 0.7

export function createImpostorMaterial(options: ImpostorOptions): MaterialHandle<GouacheMaterial> {
  const { frame, eye, species } = options
  const material = gouache(frame, options.name, DoubleSide)
  const read = readInstance(options.pages)
  const life = instanceLife(read, eye, options.fade)
  const frames = uniformArray<'vec4'>(options.frames, 'vec4')
  const variant = floor(read.kind.add(0.5)).mod(16).mod(options.cells)
  const view = frames.element(variant.toInt())
  const yaw: Float = species === 'stonepine'
    ? select(floor(read.kind.add(0.5)).mod(4).equal(3), life.seed.sub(0.5).mul(0.6).add(0.785), life.seed.mul(TAU))
    : life.seed.mul(TAU)

  // Far coarse terrain can sit below the true elevation, so far trees sink gradually with distance.
  const sink = max(life.distance.sub(1800), 0).mul(0.004)
  const grow = pow(max(life.distance.div(options.growFrom), 1), 0.35)
  const size = view.y.mul(life.scale).mul(grow)
  const centre = read.base.add(vec3(0, view.x.mul(life.scale).sub(sink), 0))
  const toEye = normalize(eye.sub(centre))
  const local = yawTurn(toEye, yaw.negate())

  // 3-view barycentric hemi-octahedral triangle lookup prevents 22-degree snaps when orbiting.
  const grid = hemiOctEncode(normalize(vec3(local.x, max(local.y, 0.02), local.z)))
  const cont = clamp(grid.add(1).mul(0.5 * IMPOSTOR_FRAMES).sub(0.5), 0, IMPOSTOR_FRAMES - 1.0001)
  const c0 = floor(cont)
  const frac = cont.sub(c0)
  const lowerTri = frac.x.greaterThanEqual(frac.y)
  const c1 = clamp(c0.add(select(lowerTri, vec2(1, 0), vec2(0, 1))), 0, IMPOSTOR_FRAMES - 1)
  const c2 = clamp(c0.add(vec2(1, 1)), 0, IMPOSTOR_FRAMES - 1)
  const w0 = select(lowerTri, float(1).sub(frac.x), float(1).sub(frac.y))
  const w1 = select(lowerTri, frac.x.sub(frac.y), frac.y.sub(frac.x))
  const w2 = select(lowerTri, frac.y, frac.x)

  const right = normalize(cross(vec3(0, 1, 0), toEye).add(vec3(1e-4, 0, 0)))
  const up = cross(toEye, right)
  const elevation = clamp(toEye.y, 0, 1)
  const tall = min(view.w.mul(sqrt(float(1).sub(elevation.mul(elevation)))).add(view.z.mul(elevation)), 1)
  const below = frame.season.y.mul(SHADOW_BELOW)
  const p = vec2(positionGeometry.x.mul(2).mul(view.z), mix(tall.add(below).negate(), tall, positionGeometry.y))
  const footY = view.x.negate().mul(sqrt(float(1).sub(elevation.mul(elevation)))).div(view.y.mul(grow))
  const sunFlat = normalize(vec3(frame.sunDirection.x, 0, frame.sunDirection.z).add(vec3(1e-4, 0, 0)))
  const shadowX = dot(sunFlat, right).negate().mul(view.z).mul(SHADOW_SHIFT)
  const shadowRadius = view.z.mul(SHADOW_WIDTH * (species === 'spruce' || species === 'stonepine' ? 1 : BARE_SHADOW))
  const vShadow = varying(vec4(p, shadowX, footY))
  const vShadowSize = varying(vec2(shadowRadius, shadowRadius.mul(elevation.mul(0.6).add(0.25))))

  material.positionNode = Fn(() => {
    const placed = centre.add(right.mul(p.x.mul(size))).add(up.mul(p.y.mul(size)))
    return mix(read.base, placed, life.shown)
  })()
  keepMotion(material)

  const cellX = variant.mod(IMPOSTOR_CELLS[0])
  const cellY = floor(variant.div(IMPOSTOR_CELLS[0]))
  const localUv = vec2(p.x.mul(0.5).add(0.5), float(0.5).sub(p.y.mul(0.5)))
  const uvFor = (cell: Vec2) =>
    vec2(
      cellX.mul(IMPOSTOR_FRAMES).add(cell.x).add(localUv.x).div(IMPOSTOR_CELLS[0] * IMPOSTOR_FRAMES),
      cellY.mul(IMPOSTOR_FRAMES).add(cell.y).add(localUv.y).div(IMPOSTOR_CELLS[1] * IMPOSTOR_FRAMES),
    )

  const vUv01 = varying(vec4(uvFor(c0), uvFor(c1)))
  const vUv2W = varying(vec4(uvFor(c2), w0, w1))
  const vWeightsElev = varying(vec2(w2, life.age.y))
  const vYawHue = varying(vec4(cos(yaw), sin(yaw), life.hue, life.age.x))
  const footUv = read.base.xz.mul(frame.mountainShadowScale).add(0.5)
  const shade = frame.mountainShadow.sample(footUv).level(float(0))
  const edge = abs(footUv.sub(0.5))
  const inMap = float(1).sub(smoothstep(0.485, 0.5, max(edge.x, edge.y)))
  const vSunLit = varying(float(1).sub(mix(shade.r, shade.g, frame.mountainShadowBlend).mul(inMap)).mul(cloudShadowAt(frame, read.base)))
  const kindOf = varying(variant.mod(5))

  const bw0 = vUv2W.z
  const bw1 = vUv2W.w
  const bw2 = vWeightsElev.x
  const albedoTexel = texture(options.albedo, vUv01.xy).mul(bw0)
    .add(texture(options.albedo, vUv01.zw).mul(bw1))
    .add(texture(options.albedo, vUv2W.xy).mul(bw2))
  const normalTexel = texture(options.normal, vUv01.xy).mul(bw0)
    .add(texture(options.normal, vUv01.zw).mul(bw1))
    .add(texture(options.normal, vUv2W.xy).mul(bw2))

  const inView = step(-1, vShadow.y)
  const tree = albedoTexel.a.mul(inView).greaterThan(0.38)
  const offset = vShadow.xy.sub(vec2(vShadow.z, vShadow.w)).div(vShadowSize)
  const shadow = frame.season.y.greaterThan(0.05).and(dot(offset, offset).lessThan(1))
  material.maskNode = tree.or(shadow)

  const cover = max(albedoTexel.a, 0.05)
  const normalWorld = Fn(() => {
    const n = normalTexel.xyz.div(cover).mul(2).sub(1)
    const c = vYawHue.x
    const s = vYawHue.y
    return normalize(vec3(c.mul(n.x).add(s.mul(n.z)), n.y, s.negate().mul(n.x).add(c.mul(n.z))))
  })()
  const leaf = smoothstep(0.3, 0.7, normalTexel.a.div(cover))
  const vElevation = vWeightsElev.y

  const albedo = Fn(() => {
    const encoded = albedoTexel.rgb.div(cover)
    const c = encoded.mul(encoded).toVar()
    c.mulAssign(vec3(0.24, 0.1, -0.18).mul(vYawHue.z).add(1))
    const season = frame.season
    c.mulAssign(mix(vec3(1), vec3(1.12, 1.09, 0.86), smoothstep(0.25, 0.85, normalWorld.y).mul(leaf).mul(float(1).sub(season.y)).mul(0.5)))
    if (species === 'larch') {
      const late = larchLate(vYawHue.w, vElevation).mul(0.5)
      c.assign(forestMass(frame, c, 'larch', leaf, season.x.mul(float(1).sub(late))))
      c.assign(mix(c, bareTwigs(c), season.y.mul(leaf).mul(0.9)))
    }
    if (species === 'spruce' || species === 'stonepine') c.assign(forestMass(frame, c, species, leaf, float(0)))
    if (species === 'broadleaf') {
      c.mulAssign(mix(vec3(1), broadleafAutumn(kindOf, vYawHue.w), season.x.mul(leaf).mul(float(1).sub(broadleafLate(vYawHue.w, vElevation).mul(0.5)))))
      c.assign(mix(c, bareTwigs(c), season.y.mul(leaf).mul(0.9)))
    }
    const conifer = species === 'spruce' || species === 'stonepine'
    if (conifer) c.mulAssign(mix(float(1), WINTER_NEEDLE_DARK, season.y.mul(leaf)))
    const snowy = max(snowOn(frame, normalWorld.y), winterCrownSnow(frame, normalWorld.y).mul(leaf).mul(conifer ? 1 : BARE_SNOW_SHARE))
    return mix(c, snowCap(), snowy)
  })()

  const conifer = species === 'spruce' || species === 'stonepine'
  const shadowColour = conifer ? linear(palette.snow) : mix(linear(palette.snow), snowCap(), 0.5)
  material.colorNode = select(tree, albedo, shadowColour)
  material.normalNode = toView(select(tree, normalWorld, vec3(0, 1, 0)))
  material.surface.translucency = select(tree, leaf.mul(conifer ? 0.68 : 1), float(0))
  material.surface.sunVisibility = select(tree, vSunLit, float(conifer ? 0 : 0.45))
  material.surface.shade = select(tree, vec3(1), SHADOW_SHADE)
  return { material, dispose: () => material.dispose() }
}
