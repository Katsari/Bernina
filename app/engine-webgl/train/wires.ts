/**
 * The reference engine's loop-track helpers: the passing loops' wire mesh
 * and the repaint of the kit track tile the loops are laid from.
 */
import { Color, Mesh, Vector2, type BufferAttribute, type BufferGeometry, type Camera, type InterleavedBufferAttribute, type PerspectiveCamera, type WebGLRenderer } from 'three'
import { createWireMaterial } from '../materials'
import { palette } from '../../engine/palette'

const drawingBuffer = new Vector2()

/** At the world origin, as the wire material needs. */
export function createWireMesh(geometry: BufferGeometry, name: string): Mesh {
  const material = createWireMaterial({ name, color: palette.catenaryWire })
  const mesh = new Mesh(geometry, material)
  mesh.name = name
  mesh.matrixAutoUpdate = false
  // The shader drops everything past 420 m itself; one bounding sphere for a
  // long line would never cull anything anyway.
  mesh.frustumCulled = false
  const pixel = material.userData.pixel as { value: number }
  mesh.onBeforeRender = (renderer: WebGLRenderer, _scene, camera: Camera) => {
    renderer.getDrawingBufferSize(drawingBuffer)
    const fov = (camera as PerspectiveCamera).fov ?? 60
    pixel.value = (2 * Math.tan((fov * Math.PI) / 360)) / Math.max(drawingBuffer.y, 1)
  }
  return mesh
}

function isSleeper(color: BufferAttribute | InterleavedBufferAttribute, i: number): boolean {
  return color.getX(i) >= color.getZ(i) * 1.8
}

/**
 * Repaints the kit tile in the track colours: its sleepers are its only
 * reddish vertices, and its rail heads are lighter than the rail sides.
 */
export function paintTrackTile(tile: BufferGeometry): void {
  const position = tile.getAttribute('position')
  const color = tile.getAttribute('color')
  let top = 0
  for (let i = 0; i < position.count; i++) if (isSleeper(color, i)) top = Math.max(top, position.getY(i))
  const sleeper = new Color(palette.sleeper)
  const sleeperShade = new Color(palette.sleeperShade)
  const head = new Color(palette.railHead)
  const side = new Color(palette.railSide)
  for (let i = 0; i < position.count; i++) {
    let c = color.getX(i) + color.getY(i) + color.getZ(i) > 1 ? head : side
    if (isSleeper(color, i)) c = position.getY(i) >= top - 1e-4 ? sleeper : sleeperShade
    color.setXYZ(i, c.r, c.g, c.b)
  }
  color.needsUpdate = true
}
