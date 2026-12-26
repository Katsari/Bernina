/**
 * The flyer's body against the floor (terrain and roofs): the eye keeps
 * `radius` metres from it, rides up a slope it moves into, and slides along
 * a face too steep to ride. Moves are swept, so no step skips over a ridge
 * or a wall however long the frame. Allocates nothing.
 */

/**
 * World Y of whatever the flyer must stay above at (x, z): terrain, a roof,
 * a bridge deck. `y` is the eye's world Y where it is known: a deck the eye
 * is under is left out, so the flyer passes beneath an arch.
 */
export type FloorAt = (x: number, z: number, y?: number) => number

/** Steepest floor, as rise over run, that a move rides up; on a steeper one it slides along instead. */
const RIDE_SLOPE = 2
/** At 240 m/s in 20 ms steps a move is 4.8 m, 20 sweep steps. */
const MAX_STEPS = 64
/** Ring directions round the eye: the four axes and the four diagonals. */
const RING_X = [1, -1, 0, 0, Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2, -Math.SQRT1_2]
const RING_Z = [0, 0, 1, -1, Math.SQRT1_2, -Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2]

export interface Point3 {
  x: number
  y: number
  z: number
}

export class FloorContact {
  /** True when the last `move` met the floor. */
  touching = false

  constructor(
    private readonly floorAt: FloorAt,
    readonly radius: number,
  ) {}

  /** Lowest the eye at height `y` may be at (x, z): the highest floor within `radius` of it, plus `radius`. */
  lowest(x: number, z: number, y?: number): number {
    const r = this.radius
    const at = this.floorAt
    let h = at(x, z, y)
    for (let k = 0; k < 8; k++) {
      const v = at(x + RING_X[k]! * r, z + RING_Z[k]! * r, y)
      if (v > h) h = v
    }
    return h + r
  }

  /**
   * Moves `p` by (dx, dy, dz), in steps of at most half the radius where the
   * floor is near. Where a step would go under the floor it rides up onto it
   * when the rise is no steeper than `RIDE_SLOPE`, and otherwise keeps its
   * place and slides along the face in the steps after. `motion` loses its
   * part into the floor: its fall on landing, its push into a face.
   */
  move(p: Point3, dx: number, dy: number, dz: number, motion: Point3): void {
    this.touching = false
    const start = this.lowest(p.x, p.z, p.y)
    if (p.y < start) {
      p.y = start
      this.touching = true
    }
    const run = Math.sqrt(dx * dx + dz * dz)
    const steps = Math.min(MAX_STEPS, Math.max(1, Math.ceil(Math.max(run, Math.abs(dy)) / (this.radius * 0.5))))
    let sx = dx / steps
    let sy = dy / steps
    let sz = dz / steps
    let retry = true
    for (let i = 0; i < steps; i++) {
      const nx = p.x + sx
      const ny = p.y + sy
      const nz = p.z + sz
      const floor = this.lowest(nx, nz, ny)
      if (ny >= floor) {
        p.x = nx
        p.y = ny
        p.z = nz
        retry = true
        continue
      }
      this.touching = true
      // The floor's slope where the step met it: gentle enough, the step rides up onto it.
      const h = this.radius
      let gx = (this.lowest(nx + h, nz, ny) - this.lowest(nx - h, nz, ny)) / (2 * h)
      let gz = (this.lowest(nx, nz + h, ny) - this.lowest(nx, nz - h, ny)) / (2 * h)
      let g = Math.sqrt(gx * gx + gz * gz)
      // Undoing the step's own fall is always allowed, so a landing settles on
      // the floor. The rise is bounded as well as the slope, so a thin spike
      // whose top reads flat is not ridden over.
      const fall = Math.max(-sy, 0)
      const rise = floor - ny
      if (rise <= fall + 1e-9 || (g <= RIDE_SLOPE && rise <= Math.sqrt(sx * sx + sz * sz) * RIDE_SLOPE + fall)) {
        p.x = nx
        p.y = floor
        p.z = nz
        if (motion.y < 0) motion.y = 0
        if (sy < 0) sy = 0
        retry = true
        continue
      }
      p.y = Math.max(ny, this.lowest(p.x, p.z, p.y))
      if (motion.y < 0 && sy < 0) motion.y = 0
      if (sy < 0) sy = 0
      if (g < 1e-6) {
        gx = sx
        gz = sz
        g = Math.sqrt(sx * sx + sz * sz)
      }
      if (g < 1e-9) continue
      const ox = -gx / g
      const oz = -gz / g
      const into = motion.x * ox + motion.z * oz
      if (into < 0) {
        motion.x -= into * ox
        motion.z -= into * oz
      }
      const stepInto = sx * ox + sz * oz
      if (stepInto < 0) {
        sx -= stepInto * ox
        sz -= stepInto * oz
      }
      // The same step once more, now along the face.
      if (retry) {
        retry = false
        i--
      }
    }
  }

  /**
   * Metres from the eye at `p` to the nearest floor it can see close by,
   * read on rings of 0.5, 1 and 2 m and straight down; Infinity past 4 m.
   */
  nearestFloor(p: Point3): number {
    const at = this.floorAt
    let best = p.y - at(p.x, p.z, p.y)
    for (let r = 0.5; r <= 2; r *= 2) {
      for (let k = 0; k < 8; k++) {
        const below = Math.max(p.y - at(p.x + RING_X[k]! * r, p.z + RING_Z[k]! * r, p.y), 0)
        const d = Math.sqrt(r * r + below * below)
        if (d < best) best = d
      }
    }
    return best > 4 ? Infinity : Math.max(best, 0)
  }
}
