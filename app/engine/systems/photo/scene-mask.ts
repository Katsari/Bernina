/**
 * The view's water and depth for the poster filter's shore and silhouette
 * lines, packed into one RGBA image (see `SceneMask`). The depth is the
 * frame's own scene depth, read right after the frame is drawn; the water is
 * found on the CPU, where the depth lands on a lake's surface.
 */
import { clamp, float, floor, log, perspectiveDepthToViewZ, screenUV, select, texture, uniform, vec4 } from 'three/tsl'
import { Vector3, type Matrix4, type PerspectiveCamera, type Texture, type WebGPURenderer } from 'three/webgpu'
import { SKY_DEPTH } from '../../photo/poster-map'
import type { SceneMask } from '../../photo/finish'
import { drawImage } from './image-pass'

/** Metres a point may sit above or below a lake's surface and still be its water. */
const ON_SURFACE = 0.6

/**
 * Packs `depth`, the scene depth drawn from `camera`, at `width` by
 * `height`, and resolves the mask once read back. `lakeAt` gives the world Y
 * of a lake's surface at (x, z), -Infinity off the lakes. Call it in the
 * frame the depth was drawn, before the next one overwrites it.
 */
export async function renderSceneMask(
  renderer: WebGPURenderer,
  depth: Texture,
  camera: PerspectiveCamera,
  width: number,
  height: number,
  lakeAt: (x: number, z: number) => number,
): Promise<SceneMask> {
  const near = camera.near
  const far = camera.far
  const logRange = Math.log(far / near)
  const d = texture(depth, screenUV).x
  const viewZ = perspectiveDepthToViewZ(d, uniform(near), uniform(far)).negate()
  const logDepth = floor(clamp(log(viewZ.div(near)).div(logRange), 0, 1).mul(65534).add(0.5))
  const v = select(d.lessThan(1), logDepth, float(SKY_DEPTH))
  const hi = floor(v.div(256))
  // The camera moves on while the pixels come back, so the view that drew them is kept now.
  const eye = camera.position.clone()
  const inverse = camera.projectionMatrixInverse.clone()
  const world = camera.matrixWorld.clone()
  const rgba = await drawImage(renderer, vec4(0, hi.div(255), v.sub(hi.mul(256)).div(255), 1), width, height)
  markWater(rgba, width, height, near, logRange, eye, inverse, world, lakeAt)
  return { rgba, near, logRange }
}

function markWater(
  rgba: Uint8Array,
  width: number,
  height: number,
  near: number,
  logRange: number,
  eye: Vector3,
  projectionInverse: Matrix4,
  cameraWorld: Matrix4,
  lakeAt: (x: number, z: number) => number,
): void {
  const ray = new Vector3()
  const forward = new Vector3(0, 0, -1).transformDirection(cameraWorld)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      const packed = rgba[o + 1]! * 256 + rgba[o + 2]!
      if (packed >= SKY_DEPTH) continue
      const metres = near * Math.exp((packed / 65534) * logRange)
      ray.set(((x + 0.5) / width) * 2 - 1, 1 - ((y + 0.5) / height) * 2, 0.5).applyMatrix4(projectionInverse).transformDirection(cameraWorld)
      const along = metres / Math.max(ray.dot(forward), 1e-3)
      if (Math.abs(eye.y + ray.y * along - lakeAt(eye.x + ray.x * along, eye.z + ray.z * along)) < ON_SURFACE) rgba[o] = 255
    }
  }
}
