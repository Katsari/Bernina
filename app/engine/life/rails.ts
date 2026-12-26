import type { TrackLine } from '../track/line'
import { arcOfChainage, type TrackFrame } from '../train/layout'

/** No person stands nearer than this to the centre of any track, in metres: the 2.65 m car body and a wide margin. */
export const RAIL_KEEP_OUT = 3
/** Ballast shoulder half width and the run of its sloped side, as `track/meshes.ts` draws them, in metres. */
const BED_HALF = 1.35
const BED_SLOPE_RUN = 0.8
const BED_TOP = 0.05
const BED_FOOT = -0.45
const CELL = 40

/**
 * Distances to the main track and to the passing loops beside it, and the
 * ballast top under a point. Tunnels count too: a person never stands in a
 * tunnel mouth.
 */
export class RailClearance {
  private readonly cells = new Map<number, number[]>()
  private readonly points: Float32Array
  /** Loop centre at each line point, in metres to the right facing Tirano; 0 where there is none. */
  private readonly loops: Float32Array
  private readonly columns: number
  private readonly half: number
  /** Filled by `measure`. */
  readonly at = { distance: Infinity, lateral: 0, loop: 0, y: 0, rx: 0, rz: 0 }

  constructor(line: TrackLine, frame: TrackFrame, half: number) {
    this.points = line.points
    this.half = half
    this.columns = Math.ceil((half * 2) / CELL)
    const n = line.chainages.length
    this.loops = new Float32Array(n)
    for (let i = 0; i < n; i++) this.loops[i] = frame.lateral(arcOfChainage(line, line.chainages[i]!), -1)
    const p = this.points
    for (let i = 0; i + 1 < n; i++) {
      const x0 = Math.min(p[i * 3]!, p[i * 3 + 3]!) - CELL / 2
      const x1 = Math.max(p[i * 3]!, p[i * 3 + 3]!) + CELL / 2
      const z0 = Math.min(p[i * 3 + 2]!, p[i * 3 + 5]!) - CELL / 2
      const z1 = Math.max(p[i * 3 + 2]!, p[i * 3 + 5]!) + CELL / 2
      for (let cz = this.cell(z0); cz <= this.cell(z1); cz++) {
        for (let cx = this.cell(x0); cx <= this.cell(x1); cx++) {
          const key = cz * this.columns + cx
          let list = this.cells.get(key)
          if (!list) this.cells.set(key, (list = []))
          list.push(i)
        }
      }
    }
  }

  private cell(v: number): number {
    return Math.floor((v + this.half) / CELL)
  }

  /**
   * Distance from (x, z) to the nearest track centre, main or loop, into
   * `at.distance`, Infinity past `CELL / 2`. Also the signed offset to the
   * right of the main track, the loop offset there, the track height and
   * the unit right vector, for the segment nearest the main track.
   */
  measure(x: number, z: number): number {
    const at = this.at
    at.distance = Infinity
    const list = this.cells.get(this.cell(z) * this.columns + this.cell(x))
    if (!list) return Infinity
    const p = this.points
    let mainBest = Infinity
    for (let k = 0; k < list.length; k++) {
      const i = list[k]!
      const ax = p[i * 3]!
      const az = p[i * 3 + 2]!
      const dx = p[i * 3 + 3]! - ax
      const dz = p[i * 3 + 5]! - az
      const len = Math.hypot(dx, dz) || 1
      const tx = dx / len
      const tz = dz / len
      const along = (x - ax) * tx + (z - az) * tz
      const t = along < 0 ? 0 : along > len ? 1 : along / len
      const past = along < 0 ? -along : along > len ? along - len : 0
      // Right of increasing chainage, as `TrackFrame.lateral` measures it.
      const lateral = (x - ax) * -tz + (z - az) * tx
      const main = Math.hypot(past, lateral)
      const loop = this.loops[i]! + (this.loops[i + 1]! - this.loops[i]!) * t
      const d = loop === 0 ? main : Math.min(main, Math.hypot(past, lateral - loop))
      if (d < at.distance) at.distance = d
      if (main < mainBest) {
        mainBest = main
        at.lateral = lateral
        at.loop = loop
        at.y = p[i * 3 + 1]! + (p[i * 3 + 4]! - p[i * 3 + 1]!) * t
        at.rx = -tz
        at.rz = tx
      }
    }
    if (at.distance > CELL / 2) at.distance = Infinity
    return at.distance
  }

  /** The ballast surface under (x, z), or -Infinity off the bed. */
  bedTop(x: number, z: number): number {
    if (this.measure(x, z) > BED_HALF + BED_SLOPE_RUN + Math.abs(this.at.loop)) return -Infinity
    const { lateral, loop, y } = this.at
    const left = -BED_HALF + Math.min(loop, 0)
    const right = BED_HALF + Math.max(loop, 0)
    const out = lateral < left ? left - lateral : lateral > right ? lateral - right : 0
    if (out > BED_SLOPE_RUN) return -Infinity
    return y + BED_TOP + (BED_FOOT - BED_TOP) * (out / BED_SLOPE_RUN)
  }
}
