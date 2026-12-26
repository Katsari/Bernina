/**
 * Where valley fog lies: a coarse grid of each place's valley floor, the
 * lowest ground within `VALLEY_FLOOR.reach` metres, smoothed, so the fog's
 * flat top sits a few hundred metres over the floor of whichever valley a
 * point looks into, and slopes and passes above it stay in clear air. Fog
 * gathers in deep valleys, so it thins out over high floors. No three.js;
 * `npm run test:painterly` checks it in Node.
 */

/** Metres between grid points, metres searched round each for the floor, metres the floor is smoothed over. */
export const VALLEY_FLOOR = {
  cell: 250,
  reach: 2500,
  smooth: 1000,
  /** Floor heights, metres above sea level, where the fog starts to thin and where it is gone. */
  thinFrom: 1500,
  goneAt: 2150,
} as const

export interface ValleyFloorGrid {
  /** Points along each side. */
  cells: number
  /** World metres from the grid's first point to its last, along x and along z. */
  span: number
  /** World X and Z of the grid's middle. */
  centreX: number
  centreZ: number
  /** Per point, row by row along x then z: the floor's world Y, then the fog's share there, 0 to 1. */
  data: Float32Array
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/** Running minimum or mean along rows (`stride` 1) or columns (`stride` n), over `radius` points either side. */
function filterLines(values: Float32Array, n: number, radius: number, stride: number, kind: 'min' | 'mean'): Float32Array {
  const out = new Float32Array(values.length)
  const step = stride === 1 ? n : 1
  for (let line = 0; line < n; line++) {
    const base = line * step
    for (let i = 0; i < n; i++) {
      let acc = kind === 'min' ? Infinity : 0
      let count = 0
      for (let k = Math.max(0, i - radius); k <= Math.min(n - 1, i + radius); k++) {
        const v = values[base + k * stride]!
        if (kind === 'min') acc = Math.min(acc, v)
        else acc += v
        count++
      }
      out[base + i * stride] = kind === 'min' ? acc : acc / count
    }
  }
  return out
}

/**
 * Builds the grid over a square of `size` metres centred on (`centreX`,
 * `centreZ`). `heightAt` gives world Y at world (x, z); `elevationOffset`
 * is metres above sea level at world Y 0. Allocates; call once.
 */
export function buildValleyFloor(heightAt: (x: number, z: number) => number, centreX: number, centreZ: number, size: number, elevationOffset: number): ValleyFloorGrid {
  const cells = Math.max(2, Math.round(size / VALLEY_FLOOR.cell) + 1)
  const span = (cells - 1) * VALLEY_FLOOR.cell
  const heights = new Float32Array(cells * cells)
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) heights[j * cells + i] = heightAt(centreX - span / 2 + i * VALLEY_FLOOR.cell, centreZ - span / 2 + j * VALLEY_FLOOR.cell)
  }
  const reach = Math.round(VALLEY_FLOOR.reach / VALLEY_FLOOR.cell)
  const smooth = Math.round(VALLEY_FLOOR.smooth / VALLEY_FLOOR.cell)
  let floor = filterLines(filterLines(heights, cells, reach, 1, 'min'), cells, reach, cells, 'min')
  for (let pass = 0; pass < 2; pass++) floor = filterLines(filterLines(floor, cells, smooth, 1, 'mean'), cells, smooth, cells, 'mean')
  const data = new Float32Array(cells * cells * 2)
  for (let k = 0; k < cells * cells; k++) {
    data[k * 2] = floor[k]!
    data[k * 2 + 1] = 1 - smoothstep(VALLEY_FLOOR.thinFrom, VALLEY_FLOOR.goneAt, floor[k]! + elevationOffset)
  }
  return { cells, span, centreX, centreZ, data }
}

/** The floor's world Y and the fog's share at world (x, z), bilinear, as the GPU reads the grid. */
export function valleyFloorAt(grid: ValleyFloorGrid, x: number, z: number): { floorY: number; share: number } {
  const n = grid.cells
  const fx = Math.min(Math.max(((x - grid.centreX) / grid.span + 0.5) * (n - 1), 0), n - 1)
  const fz = Math.min(Math.max(((z - grid.centreZ) / grid.span + 0.5) * (n - 1), 0), n - 1)
  const i = Math.min(Math.floor(fx), n - 2)
  const j = Math.min(Math.floor(fz), n - 2)
  const tx = fx - i
  const tz = fz - j
  const at = (c: number) => {
    const v = (a: number, b: number) => grid.data[((j + b) * n + i + a) * 2 + c]!
    return (v(0, 0) * (1 - tx) + v(1, 0) * tx) * (1 - tz) + (v(0, 1) * (1 - tx) + v(1, 1) * tx) * tz
  }
  return { floorY: at(0), share: at(1) }
}

/**
 * How thick a day's valley fog is at clock `hour`, 0 to 1: full from before
 * dawn through the early morning, thinning from 9:00 to half by 13:00 and
 * to a fifth in the afternoon, as the sun warms the valleys.
 */
export function fogOfHour(hour: number): number {
  const h = ((hour % 24) + 24) % 24
  if (h < 9) return 1
  if (h < 13) return 1 - 0.5 * smoothstep(9, 13, h)
  return 0.5 - 0.3 * smoothstep(13, 16, h)
}

/** Metres the fog's top stands over the valley floor: higher when it is thick. */
export function fogTopAbove(thickness: number): number {
  return 120 + 280 * Math.min(Math.max(thickness, 0), 1)
}
