/**
 * The village streets' garden and retaining walls (`props.ts`) as solid
 * boxes a flyer grazes, and their coping as a surface to stand on. Each
 * wall span stands on the ground at its two ends, read when asked, so it
 * follows the ground as the props do when real heights arrive.
 */
import { CellIndex, SOLID_WALL, type BoxSink } from '../solid-boxes'
import { STREET_WALLS, WALL_COPING, WALL_SINK } from './prop-models'
import { MODE_SPAN, R, type LifePlan } from './props'

/** Metres the coping stands out from the wall's faces on each side. */
const COPING_OUT = 0.04

export class StreetWalls {
  /** Per span: x0, z0, x1, z1, lift, height, half thickness. */
  private readonly spans: Float32Array
  private readonly index = new CellIndex()
  private out: BoxSink | null = null
  private readonly emit = (k: number): void => {
    const s = this.spans
    const o = k * 7
    const x0 = s[o]!
    const z0 = s[o + 1]!
    const x1 = s[o + 2]!
    const z1 = s[o + 3]!
    const lift = s[o + 4]!
    const y0 = this.heightAt(x0, z0) + lift
    const y1 = this.heightAt(x1, z1) + lift
    const length = Math.hypot(x1 - x0, z1 - z0) || 1
    const bottom = Math.min(y0, y1) - WALL_SINK
    const top = Math.max(y0, y1) + s[o + 5]! + WALL_COPING
    this.out!.box(SOLID_WALL, k, (x0 + x1) / 2, bottom, (z0 + z1) / 2, (x1 - x0) / length, (z1 - z0) / length, length / 2, s[o + 6]! + COPING_OUT, top - bottom)
  }
  private readonly query = { x: 0, z: 0, top: -Infinity }
  private readonly onTop = (k: number): void => {
    const s = this.spans
    const o = k * 7
    const x0 = s[o]!
    const z0 = s[o + 1]!
    const dx = s[o + 2]! - x0
    const dz = s[o + 3]! - z0
    const l2 = dx * dx + dz * dz || 1
    const q = this.query
    const t = ((q.x - x0) * dx + (q.z - z0) * dz) / l2
    if (t < 0 || t > 1) return
    const across = Math.abs((q.z - z0) * dx - (q.x - x0) * dz) / Math.sqrt(l2)
    if (across > s[o + 6]! + COPING_OUT) return
    const y0 = this.heightAt(x0, z0)
    const y1 = this.heightAt(x0 + dx, z0 + dz)
    const y = y0 + (y1 - y0) * t + s[o + 4]! + s[o + 5]! + WALL_COPING
    if (y > q.top) q.top = y
  }

  /** @param heightAt Height of the drawn ground at world (x, z), metres. */
  constructor(plan: LifePlan, private readonly heightAt: (x: number, z: number) => number) {
    const spans: number[] = []
    const n = plan.boxes.length / R
    for (let k = 0; k < n; k++) {
      const o = k * R
      const wall = STREET_WALLS[plan.kinds[k * 2]!]
      if (plan.boxes[o] !== MODE_SPAN || !wall) continue
      const [x0, z0, x1, z1, lift] = [plan.boxes[o + 1]!, plan.boxes[o + 2]!, plan.boxes[o + 3]!, plan.boxes[o + 4]!, plan.boxes[o + 5]!]
      const id = spans.length / 7
      spans.push(x0, z0, x1, z1, lift, wall.height, wall.thickness / 2)
      const r = wall.thickness
      this.index.add(id, Math.min(x0, x1) - r, Math.min(z0, z1) - r, Math.max(x0, x1) + r, Math.max(z0, z1) + r)
    }
    this.spans = Float32Array.from(spans)
  }

  /** Wall spans. */
  get size(): number {
    return this.spans.length / 7
  }

  /** Writes the walls within `reach` metres of (x, z) into `out` as upright boxes round their lean. */
  solids(x: number, z: number, reach: number, out: BoxSink): void {
    this.out = out
    this.index.near(x, z, reach, this.emit)
    this.out = null
  }

  /** World y of a wall's coping at (x, z), or -Infinity off every wall. */
  topAt(x: number, z: number): number {
    const q = this.query
    q.x = x
    q.z = z
    q.top = -Infinity
    this.index.near(x, z, 1, this.onTop)
    return q.top
  }
}
