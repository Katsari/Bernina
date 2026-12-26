/** Chaikin corner cutting, so a tarn mapped with 9 to 30 points has curved shores instead of sharp bends. Everything downstream reads the smoothed rings. */
import type { Packed, PolygonHeader } from '../data/unpack'

const ROUNDS = 2
/** Corners closer than this to their neighbours, in metres, are left alone: cutting them gains nothing. */
const MIN_EDGE = 2

/** @returns The smoothed ring, not repeating its first point. */
export function smoothRing(ring: number[]): number[] {
  let points = ring.slice()
  const n0 = points.length / 2
  if (n0 > 3 && Math.hypot(points[0]! - points[n0 * 2 - 2]!, points[1]! - points[n0 * 2 - 1]!) < 0.01) {
    points.length -= 2
  }
  for (let round = 0; round < ROUNDS; round++) {
    const n = points.length / 2
    if (n < 3) break
    const next: number[] = []
    for (let a = 0; a < n; a++) {
      const b = (a + 1) % n
      const ax = points[a * 2]!
      const az = points[a * 2 + 1]!
      const bx = points[b * 2]!
      const bz = points[b * 2 + 1]!
      if (Math.hypot(bx - ax, bz - az) < MIN_EDGE) {
        next.push(ax, az)
        continue
      }
      next.push(ax * 0.75 + bx * 0.25, az * 0.75 + bz * 0.25, ax * 0.25 + bx * 0.75, az * 0.25 + bz * 0.75)
    }
    points = next
  }
  return points
}

function insideRing(coords: Float32Array, start: number, end: number, x: number, z: number): boolean {
  let inside = false
  for (let a = start, b = end - 1; a < end; b = a++) {
    const az = coords[a * 2 + 1]!
    const bz = coords[b * 2 + 1]!
    if (az > z === bz > z) continue
    const cx = coords[a * 2]! + ((z - az) / (bz - az)) * (coords[b * 2]! - coords[a * 2]!)
    if (x < cx) inside = !inside
  }
  return inside
}

/** OSM maps Lago di Lovero twice, a second ring inside the first 9 m higher; the larger ring is kept. */
function nestedRings(coords: Float32Array, offsets: Int32Array): Set<number> {
  const count = offsets.length - 1
  const area = new Float64Array(count)
  for (let p = 0; p < count; p++) {
    let twice = 0
    for (let a = offsets[p]!, b = offsets[p + 1]! - 1; a < offsets[p + 1]!; b = a++) {
      twice += coords[b * 2]! * coords[a * 2 + 1]! - coords[a * 2]! * coords[b * 2 + 1]!
    }
    area[p] = Math.abs(twice) / 2
  }
  const nested = new Set<number>()
  for (let p = 0; p < count; p++) {
    const n = offsets[p + 1]! - offsets[p]!
    if (n < 3) continue
    for (let q = 0; q < count && !nested.has(p); q++) {
      if (q === p || area[q]! <= area[p]! || offsets[q + 1]! - offsets[q]! < 3) continue
      let inside = 0
      for (let v = offsets[p]!; v < offsets[p + 1]!; v++) {
        if (insideRing(coords, offsets[q]!, offsets[q + 1]!, coords[v * 2]!, coords[v * 2 + 1]!)) inside++
      }
      if (inside * 2 > n) nested.add(p)
    }
  }
  return nested
}

/** A ring nested in a larger one is left empty, so indices into the header still match. */
export function smoothLakes(packed: Packed<PolygonHeader>): Packed<PolygonHeader> {
  const coords = packed.metres('coords')
  const offsets = packed.raw.offsets as Int32Array
  const out: number[] = []
  const newOffsets = new Int32Array(offsets.length)
  const nested = nestedRings(coords, offsets)
  for (let p = 0; p + 1 < offsets.length; p++) {
    newOffsets[p] = out.length / 2
    if (nested.has(p)) continue
    const ring = Array.from(coords.subarray(offsets[p]! * 2, offsets[p + 1]! * 2))
    const smooth = ring.length >= 6 ? smoothRing(ring) : ring
    for (const v of smooth) out.push(v)
  }
  newOffsets[offsets.length - 1] = out.length / 2
  const metres = new Float32Array(out)
  return {
    header: packed.header,
    raw: { ...packed.raw, offsets: newOffsets },
    metres(name: string): Float32Array {
      return name === 'coords' ? metres : packed.metres(name)
    },
  }
}
