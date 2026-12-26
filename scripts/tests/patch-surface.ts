/** Heights read off a built detail patch's own triangles, for the tests that check what a patch draws. */
import type { Heightfield } from '../../app/engine/terrain/heightfield'

/**
 * The drawn patch height at world (x, z) with full relief, from the patch
 * positions `pos` built at `step` samples for tile (tr, tc) around a centre
 * at the origin; -Infinity when (x, z) is off the patch.
 */
export function patchHeight(field: Heightfield, tilePixels: number, perPixel: number, pos: ArrayLike<number>, step: number, tr: number, tc: number, x: number, z: number): number {
  const quads = (tilePixels * perPixel) / step
  const k = Math.min(Math.max(Math.floor(((field.pixelX(x) - tc * tilePixels) * perPixel) / step), 0), quads - 1)
  const l = Math.min(Math.max(Math.floor(((field.pixelZ(z) - tr * tilePixels) * perPixel) / step), 0), quads - 1)
  let best = -Infinity
  for (let f = 0; f < 2; f++) {
    const v = ((l * quads + k) * 2 + f) * 9
    const ax = pos[v]!, ay = pos[v + 1]!, az = pos[v + 2]!
    const bx = pos[v + 3]!, by = pos[v + 4]!, bz = pos[v + 5]!
    const cx = pos[v + 6]!, cy = pos[v + 7]!, cz = pos[v + 8]!
    const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
    const wa = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / det
    const wb = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / det
    const wc = 1 - wa - wb
    if (wa >= -1e-4 && wb >= -1e-4 && wc >= -1e-4) best = Math.max(best, wa * ay + wb * by + wc * cy)
  }
  return best
}
