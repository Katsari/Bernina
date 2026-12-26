/**
 * The plan of a large tramway cabin's body, shared by the outside shell, the
 * interior and the walk inside it: a rounded rectangle with a point at every
 * pane and door edge, in the cabin's body frame (x along the line, z across
 * it, metres).
 */

export interface RingPoint {
  x: number
  z: number
  nx: number
  nz: number
}

/** Extra points at every pane and door edge so each segment is one pane or one pillar. */
export function cabinRing(a: number, c: number, rc: number, longBreaks: number[], endBreaks: number[]): RingPoint[] {
  const ring: RingPoint[] = []
  const arc = (cx: number, cz: number, from: number) => {
    for (let k = 1; k < 6; k++) {
      const t = from + (k / 6) * (Math.PI / 2)
      ring.push({ x: cx + Math.cos(t) * rc, z: cz + Math.sin(t) * rc, nx: Math.cos(t), nz: Math.sin(t) })
    }
  }
  const sx = a - rc
  const sz = c - rc
  for (const z of [-sz, ...endBreaks, sz]) ring.push({ x: a, z, nx: 1, nz: 0 })
  arc(sx, sz, 0)
  for (const x of [sx, ...[...longBreaks].reverse(), -sx]) ring.push({ x, z: c, nx: 0, nz: 1 })
  arc(-sx, sz, Math.PI / 2)
  for (const z of [sz, ...[...endBreaks].reverse(), -sz]) ring.push({ x: -a, z, nx: -1, nz: 0 })
  arc(-sx, -sz, Math.PI)
  for (const x of [-sx, ...longBreaks, sx]) ring.push({ x, z: -c, nx: 0, nz: -1 })
  arc(sx, -sz, Math.PI * 1.5)
  return ring
}

export type CabinSegment = 'glass' | 'pillar' | 'door' | 'frame'

export interface CabinPlan {
  /** Half length and half width of the body plan, in metres. */
  a: number
  c: number
  rc: number
  ring: RingPoint[]
  /** Height over the floor and inset from the plan, per ring; negative insets lean out. */
  levels: [number, number][]
  glassTop: number
  door: number
  pillar: number
  /** What the ring segment from point `k` to `k + 1` is between the window sill and head. */
  kind(p: RingPoint, q: RingPoint): CabinSegment
}

/** The body plan of a cabin of `size` metres, its door on the `side` face. */
export function cabinPlan(size: { length: number; width: number; height: number }, side: -1 | 1): CabinPlan {
  const { length: L, width: W, height: H } = size
  const a = L / 2
  const c = W / 2
  const rc = Math.min(0.85, c * 0.45)
  const straight = a - rc
  const pillar = 0.06
  const door = 0.8
  const longBreaks = [-straight + 2 * pillar, -2 - pillar, -2 + pillar, -door - 0.12, -door, -0.02, 0.02, door, door + 0.12, 2 - pillar, 2 + pillar, straight - 2 * pillar]
  const endBreaks = [-c + rc + 2 * pillar, -0.05, 0.05, c - rc - 2 * pillar]
  const ring = cabinRing(a, c, rc, longBreaks, endBreaks)
  const glassTop = H - 0.42
  const levels: [number, number][] = [
    [-0.5, 0.42], [-0.22, 0.12], [0, 0], [0.3, 0], [0.95, 0], [glassTop, -0.07], [H - 0.2, -0.07], [H - 0.02, 0.05], [H + 0.1, 0.3], [H + 0.15, 0.62],
  ]
  const segmentKind = (p: RingPoint, q: RingPoint): CabinSegment => {
    if (p.nx !== q.nx || p.nz !== q.nz || (Math.abs(p.nx) < 0.999 && Math.abs(p.nz) < 0.999)) return 'glass'
    const along = p.nz !== 0 ? [p.x, q.x] : [p.z, q.z]
    const m = (along[0]! + along[1]!) / 2
    const w = Math.abs(along[1]! - along[0]!)
    if (w < 2 * pillar + 0.05) {
      if (p.nz === side && Math.abs(m) <= door + 0.12) return 'frame'
      return 'pillar'
    }
    if (p.nz === side && Math.abs(m) < door) return 'door'
    return 'glass'
  }
  return { a, c, rc, ring, levels, glassTop, door, pillar, kind: segmentKind }
}
