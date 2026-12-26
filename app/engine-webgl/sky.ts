import { BufferAttribute, Color, Mesh, SphereGeometry } from 'three'
import { createSkyMaterial } from './materials'
import { palette } from '../engine/palette'

/** Radius of the sky dome in metres. Larger than the 45 km padded world box. */
const SKY_RADIUS = 60000

/** The gradient is in vertex colours, so the sun and weather can rewrite it without recompiling. */
export function createSky(zenith: number = palette.skyZenithNoon, horizon: number = palette.skyHorizonNoon, below: number = palette.fogNoon): Mesh {
  const geometry = new SphereGeometry(SKY_RADIUS, 32, 20)
  const position = geometry.getAttribute('position') as BufferAttribute
  const colors = new Float32Array(position.count * 3)
  const color = new BufferAttribute(colors, 3)
  geometry.setAttribute('color', color)

  const mesh = new Mesh(geometry, createSkyMaterial({ name: 'sky' }))
  mesh.name = 'sky'
  mesh.frustumCulled = false
  // The dome never writes depth and is drawn after the rest of the opaque
  // scene, so the depth test skips its clouds wherever terrain or trees
  // already cover the sky. Transparent water and particles still draw after it.
  mesh.renderOrder = 1000
  paintSky(mesh, zenith, horizon, below)
  return mesh
}

const scratchZenith = new Color()
const scratchHorizon = new Color()
const scratchMix = new Color()
const scratchBelow = new Color()

/** `below` is the fog colour: only the fully fogged far rim can have the dome behind it there. */
export function paintSky(sky: Mesh, zenith: number, horizon: number, below: number): void {
  const geometry = sky.geometry
  const position = geometry.getAttribute('position') as BufferAttribute
  const color = geometry.getAttribute('color') as BufferAttribute

  scratchZenith.setHex(zenith)
  scratchHorizon.setHex(horizon)
  scratchBelow.setHex(below)

  for (let i = 0; i < position.count; i++) {
    const height = position.getY(i) / SKY_RADIUS
    // Bias the blend upward so the horizon band stays thin and the dome reads
    // as a sky rather than a two-tone ball.
    const t = Math.pow(Math.max(height, 0), 0.45)
    if (height < -0.01) scratchMix.copy(scratchBelow)
    else scratchMix.copy(scratchHorizon).lerp(scratchZenith, t)
    color.setXYZ(i, scratchMix.r, scratchMix.g, scratchMix.b)
  }
  color.needsUpdate = true
}
