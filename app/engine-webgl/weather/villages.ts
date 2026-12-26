/** Drawn only past the building draw distance; the shader hides nearer points, so the CPU does nothing per frame. */
import { BufferAttribute, BufferGeometry, Color, NormalBlending, Points, ShaderMaterial, UniformsLib, UniformsUtils } from 'three'
import { palette } from '../../engine/palette'

/** Side of the cells houses are grouped in, in metres. */
const CELL = 220
/** A cell with fewer houses than this stays dark: a farm, not a village. */
const MIN_HOUSES = 5
/** One light per this many houses in a cell, and at most `MAX_LIGHTS`. */
const HOUSES_PER_LIGHT = 9
const MAX_LIGHTS = 6
/** Height of a light over the house's wall base, in metres. */
const LIFT = 3

function hash(i: number): number {
  let h = Math.imul(i ^ 0x7f4a7c15, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

export class VillageLights {
  readonly points: Points
  readonly uniforms: VillageLightUniforms = createVillageLightUniforms()
  readonly count: number

  /** @param matrices Wall instance matrices, 16 floats per building, for the base height. */
  constructor(positions: Float32Array, matrices: Float32Array) {
    const cells = new Map<number, number[]>()
    const n = positions.length / 2
    for (let i = 0; i < n; i++) {
      const key = Math.floor(positions[i * 2]! / CELL) * 65536 + Math.floor(positions[i * 2 + 1]! / CELL)
      let list = cells.get(key)
      if (!list) cells.set(key, (list = []))
      list.push(i)
    }
    const out: number[] = []
    const strength: number[] = []
    for (const list of cells.values()) {
      if (list.length < MIN_HOUSES) continue
      const lights = Math.min(MAX_LIGHTS, Math.ceil(list.length / HOUSES_PER_LIGHT))
      for (let k = 0; k < lights; k++) {
        // Houses picked by hash, so the pattern is the same on every visit.
        const i = list[Math.floor(hash(list[0]! * 31 + k) * list.length)]!
        out.push(positions[i * 2]!, matrices[i * 16 + 13]! + LIFT, positions[i * 2 + 1]!)
        strength.push(0.55 + 0.45 * hash(i + 977))
      }
    }
    this.count = strength.length
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(out), 3))
    geometry.setAttribute('aStrength', new BufferAttribute(new Float32Array(strength), 1))
    this.points = new Points(geometry, createVillageLightMaterial(this.uniforms))
    this.points.name = 'village-lights'
    this.points.frustumCulled = false
    this.points.visible = false
  }

  setNight(amount: number, pixelRatio: number): void {
    this.uniforms.uNight.value = amount
    this.uniforms.uSize.value = 3 * pixelRatio
    this.points.visible = amount > 0.01
  }

  dispose(): void {
    this.points.geometry.dispose()
    ;(this.points.material as { dispose(): void }).dispose()
    this.points.removeFromParent()
  }
}

type VillageLightUniforms = ReturnType<typeof createVillageLightUniforms>

function createVillageLightUniforms() {
  return {
    uNight: { value: 0 },
    /** Points closer than this are drawn by the lit windows instead, in metres. */
    uNear: { value: 2000 },
    /** Size of a light, in device pixels. */
    uSize: { value: 3 },
    uColor: { value: new Color(palette.litWindow) },
  }
}

const VILLAGE_VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>

attribute float aStrength;
uniform float uNight;
uniform float uNear;
uniform float uSize;
varying float vStrength;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  float dist = distance(world.xyz, cameraPosition);
  vStrength = aStrength * uNight * smoothstep(uNear * 0.9, uNear * 1.1, dist);
  vec4 mvPosition = viewMatrix * world;
  gl_Position = projectionMatrix * mvPosition;
  gl_PointSize = vStrength > 0.02 ? uSize * (0.7 + 0.5 * aStrength) : 0.0;
  #include <fog_vertex>
}
`

const VILLAGE_FRAGMENT = /* glsl */ `
#include <common>
#include <fog_pars_fragment>

uniform vec3 uColor;
varying float vStrength;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  if (dot(p, p) > 1.0 || vStrength <= 0.02) discard;
  gl_FragColor = vec4(uColor * min(vStrength * 1.2, 1.0), 1.0);
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`

/** Opaque, cut round with `discard`, so it needs no sorting. */
function createVillageLightMaterial(shared: VillageLightUniforms): ShaderMaterial {
  const material = new ShaderMaterial({
    name: 'village-lights',
    uniforms: UniformsUtils.merge([UniformsLib.fog]),
    vertexShader: VILLAGE_VERTEX,
    fragmentShader: VILLAGE_FRAGMENT,
    fog: true,
    blending: NormalBlending,
  })
  Object.assign(material.uniforms, shared)
  return material
}
