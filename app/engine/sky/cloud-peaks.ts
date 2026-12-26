/**
 * The high summits round the eye that catch clouds: the clouds pass heaps
 * cloud over them, trailing a little downwind. Found from the terrain, so
 * no peak list is needed: the highest local tops on a coarse grid. No
 * three.js, so Node tests check it.
 */
import { AIR_LOOK } from '../painterly/look/air'

/** How many summits the clouds read. */
export const CLOUD_PEAKS = 6

let heights = new Float32Array(0)

export interface CloudPeak {
  /** World metres of the summit. */
  x: number
  y: number
  z: number
  /** 0 to 1: how strongly it gathers cloud, rising with its height. */
  hold: number
}

/**
 * The `CLOUD_PEAKS` highest tops within `AIR_LOOK.clouds.peakReach` metres of
 * (`eyeX`, `eyeZ`), highest first; the rest of `out` is filled with zero
 * holds. The grid is fixed to the world, so a moving eye finds the same tops.
 * @param heightAt World Y of the ground at world (x, z).
 * @param elevationOffset Metres above sea level at world Y 0.
 */
export function pickCloudPeaks(heightAt: (x: number, z: number) => number, eyeX: number, eyeZ: number, elevationOffset: number, out: CloudPeak[]): CloudPeak[] {
  const look = AIR_LOOK.clouds
  const step = look.peakGrid
  const cells = Math.ceil(look.peakReach / step)
  const x0 = Math.round(eyeX / step) * step
  const z0 = Math.round(eyeZ / step) * step
  const side = cells * 2 + 1
  if (heights.length !== side * side) heights = new Float32Array(side * side)
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) heights[j * side + i] = heightAt(x0 + (i - cells) * step, z0 + (j - cells) * step)
  const lowest = look.peakFrom - elevationOffset
  const found: CloudPeak[] = []
  for (let j = 1; j < side - 1; j++) {
    for (let i = 1; i < side - 1; i++) {
      const h = heights[j * side + i]!
      if (h < lowest) continue
      let top = true
      for (let dj = -1; dj <= 1 && top; dj++) for (let di = -1; di <= 1; di++) if ((di || dj) && heights[(j + dj) * side + i + di]! > h) top = false
      if (!top) continue
      const hold = Math.min(1, (h - lowest) / (look.peakFull - look.peakFrom))
      found.push({ x: x0 + (i - cells) * step, y: h, z: z0 + (j - cells) * step, hold })
    }
  }
  found.sort((a, b) => b.y - a.y)
  for (let k = 0; k < out.length; k++) {
    const peak = found[k]
    const slot = out[k]!
    slot.x = peak?.x ?? 0
    slot.y = peak?.y ?? 0
    slot.z = peak?.z ?? 0
    slot.hold = peak?.hold ?? 0
  }
  return out
}
