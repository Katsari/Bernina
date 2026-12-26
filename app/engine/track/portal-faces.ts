/**
 * Where each tunnel's portal face stands. The corridor raises the hill behind
 * the mapped portal, and on a 20 m grid the rise falls somewhere near it, so
 * the face is searched for inward from 40 m outside.
 */
import { Vector3 } from 'three'
import { portalMarks, TRAIN_CLEARANCE_HALF_WIDTH } from '../terrain/corridor'
import type { Heightfield } from '../terrain/heightfield'
import type { TrackLine } from './line'
import { atGalleryEnd } from './tunnel-plan'

/** The rail head is at 0.2 m, so the track is never seen going into the ground in front of the mouth. */
const FACE_RISE = 0.25
const FACE_SEARCH = 40

export interface PortalFace {
  chainage: number
  /** +1 when the tunnel runs toward Tirano from this face, -1 toward St. Moritz. */
  inward: 1 | -1
  mapped: number
}

/** Two faces per tunnel, in line order: the St. Moritz end first. */
export function portalFaces(line: TrackLine, field: Heightfield): PortalFace[] {
  const p = new Vector3()
  const t = new Vector3()
  return portalMarks(line).map((mark, index) => {
    const inward: 1 | -1 = index % 2 === 0 ? 1 : -1
    let face = mark.chainage
    // A gallery stands on a bed, so no rise in the ground marks its mouth.
    if (atGalleryEnd(face)) return { chainage: face, inward, mapped: mark.chainage }
    for (let d = -FACE_SEARCH; d <= FACE_SEARCH; d++) {
      const s = mark.chainage + inward * d
      // Only open track or the tunnel itself; a bridge that runs straight
      // into the hill keeps the mapped portal.
      if (line.kindAt(s) === 'bridge') continue
      line.pointAtChainage(s, p)
      line.tangentAtChainage(s, t)
      const l = Math.hypot(t.x, t.z) || 1
      let ground = -Infinity
      // Across the car's whole width, so no part of a car outside the face
      // is ever in the ground.
      for (let side = -1; side <= 1; side += 0.5) {
        const o = side * TRAIN_CLEARANCE_HALF_WIDTH
        ground = Math.max(ground, field.sampleHeight(p.x - (t.z / l) * o, p.z + (t.x / l) * o))
      }
      if (ground > p.y + FACE_RISE) {
        face = s - inward * 0.5
        break
      }
    }
    return { chainage: face, inward, mapped: mark.chainage }
  })
}
