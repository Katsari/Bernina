/**
 * The line's retaining walls (`systems/track/meshes.ts`) as solid boxes a
 * flyer grazes: where the ground falls away under the ballast bed's foot,
 * one box per section from the wall's footing up to the bed's foot, across
 * the whole bed, so nothing passes through the wall or under the ballast.
 * The ground is read when asked, so the boxes follow it as the walls do.
 */
import { Vector3 } from 'three'
import { CellIndex, SOLID_WALL, type BoxSink, type SolidLayer } from '../solid-boxes'
import { BALLAST_FOOT_V, BALLAST_SLOPE_RUN, BED_HALF, WALL_FOOTING, WALL_MIN_GAP } from './ballast'
import type { TrackLine } from './line'

/**
 * @param step Metres between the drawn sections.
 * @param drawsTrackAt True where the track chunks draw ballast at a chainage.
 * @param sideAt Metres to the right of a passing loop's track at a chainage, 0 where there is none.
 * @param heightAt Height of the drawn ground at world (x, z), metres.
 */
export function lineWallSolids(line: TrackLine, step: number, drawsTrackAt: (chainage: number) => boolean, sideAt: (chainage: number) => number, heightAt: (x: number, z: number) => number): SolidLayer {
  const n = Math.floor(line.chainageLength / step) + 1
  // Per section: x, y, z and the unit vector to the right, x and z.
  const sections = new Float32Array(n * 5)
  const index = new CellIndex()
  const p = new Vector3()
  const t = new Vector3()
  for (let k = 0; k < n; k++) {
    const s = k * step
    const kind = line.kindAt(s)
    if (kind === 'bridge' || kind === 'tunnel') continue
    line.pointAtChainage(s, p)
    line.tangentAtChainage(s, t)
    const l = Math.hypot(t.x, t.z) || 1
    sections.set([p.x, p.y, p.z, -t.z / l, t.x / l], k * 5)
    const r = BED_HALF + BALLAST_SLOPE_RUN + Math.abs(sideAt(s)) + step
    index.add(k, p.x - r, p.z - r, p.x + r, p.z + r)
  }
  let out: BoxSink | null = null
  const emit = (k: number): void => {
    const s = k * step
    if (!drawsTrackAt(s)) return
    const o = k * 5
    const x = sections[o]!
    const y = sections[o + 1]!
    const z = sections[o + 2]!
    const sx = sections[o + 3]!
    const sz = sections[o + 4]!
    const side = sideAt(s)
    const foot = y + BALLAST_FOOT_V
    const right = BED_HALF + BALLAST_SLOPE_RUN + (side > 0 ? side : 0)
    const left = -(BED_HALF + BALLAST_SLOPE_RUN) + (side < 0 ? side : 0)
    const groundRight = heightAt(x + sx * right, z + sz * right)
    const groundLeft = heightAt(x + sx * left, z + sz * left)
    if (foot - Math.min(groundRight, groundLeft) < WALL_MIN_GAP) return
    const bottom = Math.min(groundRight, groundLeft) - WALL_FOOTING
    const middle = (right + left) / 2
    // Box length runs along the track, which is the right vector turned a quarter.
    out!.box(SOLID_WALL, k, x + sx * middle, bottom, z + sz * middle, sz, -sx, step / 2, (right - left) / 2, foot - bottom)
  }
  return (x, z, reach, sink) => {
    out = sink
    index.near(x, z, reach, emit)
    out = null
  }
}
