/**
 * The wind of a dive: long straight currents of air in a soft white,
 * each a ribbon facing the eye along a line in the air,
 * brightest at its head and fading to its tail, fading in and out over its
 * short life and away from the middle of the view, so the eagle itself
 * stays clear. The CPU places a current when it starts; the eagle rushing
 * past them is what makes them stream.
 */
import { AdditiveBlending, Color, DoubleSide, MeshBasicNodeMaterial, type UniformNode } from 'three/webgpu'
import { abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cross, float, length, max, mix, normalize, positionGeometry, select, smoothstep, step, uniform, varying, vec2, vec3, vec4 } from 'three/tsl'
import type { MaterialHandle } from './handle'
import { keepMotion } from './lib/motion'
import { skipOcclusion } from './lib/skip-occlusion'

/** Per current: where its head starts (xyz) and its birth time; its unit direction (xyz) and length in metres; its life in seconds and width as a share. */
export const DIVE_WIND_START = 'aStart'
export const DIVE_WIND_RUN = 'aRun'
export const DIVE_WIND_LIFE = 'aLife'

export interface DiveWindHandle extends MaterialHandle<MeshBasicNodeMaterial> {
  time: UniformNode<'float', number>
  /** Radians one screen pixel spans, and the view's width over height. */
  pixel: UniformNode<'float', number>
  aspect: UniformNode<'float', number>
  color: UniformNode<'color', Color>
  /** 0 to 1, how strongly the currents show. */
  strength: UniformNode<'float', number>
}

export function createDiveWindMaterial(): DiveWindHandle {
  const material = new MeshBasicNodeMaterial()
  material.name = 'dive-wind'
  material.transparent = true
  material.depthWrite = false
  // Additive, so the wind only ever lightens what lies behind it, as the eye reads moving air.
  material.blending = AdditiveBlending
  material.side = DoubleSide
  material.fog = false
  const time = uniform(0)
  const pixel = uniform(0.001)
  const aspect = uniform(16 / 9)
  const color = uniform(new Color(1, 1, 1))
  const strength = uniform(0)
  const start = attribute<'vec4'>(DIVE_WIND_START, 'vec4')
  const run = attribute<'vec4'>(DIVE_WIND_RUN, 'vec4')
  const life = attribute<'vec4'>(DIVE_WIND_LIFE, 'vec4')
  const s = positionGeometry.x
  const acrossSign = positionGeometry.y
  const age = time.sub(start.w)
  const alive = step(0, age).mul(step(age, life.x))
  const k = age.div(max(life.x, 1e-3))
  // From the head back along the current.
  const centre = start.xyz.sub(run.xyz.mul(s.mul(run.w)))
  const toCamera = cameraPosition.sub(centre)
  const dist = length(toCamera)
  const acrossRaw = cross(run.xyz, toCamera)
  const acrossLength = length(acrossRaw)
  const across = select(acrossLength.greaterThan(1e-5), acrossRaw.div(max(acrossLength, 1e-5)), normalize(cross(run.xyz, vec3(0, 1, 0))))
  const taper = smoothstep(0, 0.12, s).mul(float(1).sub(smoothstep(0.55, 1, s))).mul(0.6).add(0.4)
  // Half-width, at least 2.5 screen pixels: thinner, the upscaled and sharpened image keeps only the dark fringes of the line.
  const width = max(0.04, dist.mul(pixel).mul(2.5)).mul(life.y).mul(taper)
  const world = centre.add(across.mul(acrossSign.mul(width)))
  // A dead current folds to its head, which draws nothing.
  material.positionNode = mix(start.xyz, world, alive)
  keepMotion(material)
  const clip = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(world, 1)))
  const ndc = clip.xy.div(max(clip.w, 1e-3)).mul(vec2(aspect, 1))
  const centreFade = smoothstep(0.18, 0.55, length(ndc))
  const lifeFade = smoothstep(0, 0.2, k).mul(float(1).sub(smoothstep(0.55, 1, k)))
  const near = smoothstep(1.5, 5, dist).mul(float(1).sub(smoothstep(45, 70, dist)))
  const head = float(1).sub(s.mul(0.7))
  const vAlpha = varying(strength.mul(0.45).mul(lifeFade).mul(centreFade).mul(near).mul(head).mul(alive))
  const vAcross = varying(acrossSign)
  material.colorNode = color
  skipOcclusion(material)
  material.opacityNode = vAlpha.mul(float(1).sub(abs(vAcross).mul(abs(vAcross))))
  return { material, time, pixel, aspect, color, strength, dispose: () => material.dispose() }
}
