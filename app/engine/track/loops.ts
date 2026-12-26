/**
 * The passing loops beside the single track, where trains running toward
 * St. Moritz wait for the ones coming down (`train/timetable.ts`): the loop
 * track's offset from the main track and each loop's extent. No three.js
 * beyond its math.
 */
import { arcOfChainage, lineTimetable, TrackFrame } from '../train/layout'
import { TURNOUT_LENGTH } from '../train/timetable'
import type { TrackLine } from './line'

/** Offsets under this, in metres, still lie on the main track's own rails at the turnout. */
export const LOOP_CLEAR = 0.3

export interface PassingLoop {
  /** Arc length of the loop's middle from St. Moritz, metres. */
  crossing: number
  /** Half the straight stretch alongside the main track, metres. */
  half: number
  /** Half the loop with its turnouts, metres. */
  reach: number
  /** Which side of the main track, facing Tirano: 1 right, -1 left. */
  side: 1 | -1
}

export interface PassingLoops {
  readonly frame: TrackFrame
  readonly loops: readonly PassingLoop[]
  /** Metres to the right facing Tirano of the loop track at `chainage`; 0 where there is none. */
  sideAt(chainage: number): number
}

export function passingLoops(line: TrackLine): PassingLoops {
  const table = lineTimetable(line)
  const frame = new TrackFrame(line, table)
  const loops = table.crossings.map((crossing, k) => ({
    crossing,
    half: table.loopHalf,
    reach: table.loopHalf + TURNOUT_LENGTH,
    side: (frame.sides[k]! > 0 ? 1 : -1) as 1 | -1,
  }))
  return {
    frame,
    loops,
    sideAt: (chainage) => frame.lateral(arcOfChainage(line, chainage), -1),
  }
}
