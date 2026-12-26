/**
 * The river current along a ribbon, baked per cross-section. The shader moves
 * its patterns at one fixed rate through a flow coordinate that is stretched
 * where the water runs fast, so the current speeds up in narrows and rapids
 * without the pattern tearing or stretching over time.
 */

/** River current in m/s from the reach's steepness, 0 to 1: calm in the valley, near 3 m/s in a steep stream. */
export const RIVER_FLOW_FLAT = 0.8
export const RIVER_FLOW_STEEP = 2.0
/** Metres of flow coordinate the river patterns move per second. */
export const FLOW_REF = 1
export function riverFlowSpeed(steep: number): number {
  return RIVER_FLOW_FLAT + RIVER_FLOW_STEEP * steep
}

/** Cross-sections either side whose widths make the reach's mean width. */
const MEAN_REACH = 10
/** The water speeds up where the channel narrows, as the same flow passes a smaller section. */
const NARROW_MIN = 0.7
const NARROW_MAX = 1.8

/** Current in m/s per cross-section, from the reach's steepness (0 to 1) and how much narrower it is than its neighbours. */
export function channelSpeeds(halves: ArrayLike<number>, steeps: ArrayLike<number>): Float32Array {
  const n = halves.length
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let sum = 0
    let count = 0
    for (let k = Math.max(0, i - MEAN_REACH); k <= Math.min(n - 1, i + MEAN_REACH); k++) {
      sum += halves[k]!
      count++
    }
    const narrow = Math.min(NARROW_MAX, Math.max(NARROW_MIN, sum / count / Math.max(halves[i]!, 0.1)))
    out[i] = riverFlowSpeed(steeps[i]!) * narrow
  }
  return out
}

/** The flow coordinate in metres per cross-section: `FLOW_REF` over the speed, summed along the flow, so a pattern at a fixed rate in it runs at the local speed. */
export function flowCoordinates(along: ArrayLike<number>, speeds: ArrayLike<number>): Float32Array {
  const n = along.length
  const out = new Float32Array(n)
  for (let i = 1; i < n; i++) {
    const v = (speeds[i]! + speeds[i - 1]!) / 2
    out[i] = out[i - 1]! + ((along[i]! - along[i - 1]!) * FLOW_REF) / v
  }
  return out
}

/** Meltwater rivers that carry glacial flour, milky turquoise; the others run clear. */
const GLACIAL: Record<string, number> = {
  'Ova da Bernina': 0.85,
  'Ova da Morteratsch': 1,
  'Ova da Roseg': 1,
  'Ova da Pers': 1,
  Flaz: 0.8,
  Cavagliasch: 0.7,
  Poschiavino: 0.35,
}

/** 0 for clear water to 1 for a river straight off a glacier. */
export function glacialShare(name: string): number {
  return GLACIAL[name] ?? 0
}
