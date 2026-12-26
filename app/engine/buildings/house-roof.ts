/**
 * The parts of a near house model above and beside its walls: the roof as a
 * slab with eaves, verges, ridge cap, rafter tails and purlin ends;
 * chimneys with a cover slab on posts; larch balconies on knee braces; and
 * a station's platform canopy. Drawn in the house frame of `house-kit.ts`.
 */
import { SURF, type HouseKit, type RGB, type V3 } from './house-kit'
import { wallBox } from './house-openings'
import type { FaceFrame } from './house-kit'
import { ROOF } from './styles'

/** Slab thickness per covering (`ROOF`), metres. */
const THICKNESS = [0.12, 0.12, 0.2, 0.14, 0.16, 0.08] as const
const RAFTER_SPACING = 0.85
const RAFTER_WIDTH = 0.1
const RAFTER_DEPTH = 0.15
const MAX_RAFTERS = 30

export interface RoofSpec {
  /** Middle of the roof along x, in the house frame. */
  x: number
  /** Height of the eaves edge above the house base. */
  y: number
  /** Length along x, rise from eaves edge to ridge, and width across z, eaves included. */
  length: number
  rise: number
  width: number
  /** 0 gable, 1 pyramid. */
  hip: number
  covering: number
  seed: number
  color: RGB
  /** The walls' width and depth, for rafters and purlins under the overhang. */
  wallWidth: number
  wallDepth: number
  /** Wooden eaves with rafter tails and purlin ends. */
  timber: boolean
  soffit: RGB
  fascia: RGB
}

/**
 * The ridge cap of a near roof, metres: half its width across the ridge, its
 * edges' drop under the ridge and its top's rise over it, how far it runs
 * past a gable roof's ends, and the shortest half ridge that gets one.
 */
export const RIDGE_CAP = { half: 0.17, below: 0.02, above: 0.08, past: 0.03, minRidge: 0.2 } as const

/** Metres the fascia's top edge leans out past the roof's edge. */
const FASCIA_PROUD = 0.02

function darker(c: RGB, k: number): RGB {
  return [c[0] * k, c[1] * k, c[2] * k]
}

export function drawRoof(kit: HouseKit, r: RoofSpec): void {
  const t = THICKNESS[r.covering] ?? 0.12
  const x0 = r.x - r.length / 2
  const x1 = r.x + r.length / 2
  const half = r.width / 2
  const y0 = r.y
  const y1 = r.y + r.rise
  const ridge = (r.length / 2) * (1 - r.hip)
  const kind = SURF.roof + r.covering
  const offset = r.seed * 50
  const slope = Math.hypot(half, r.rise) / Math.max(r.rise, 1e-3)
  const hipSlope = Math.hypot(r.length / 2 - ridge, r.rise) / Math.max(r.rise, 1e-3)
  const down = (y: number, k = slope) => (y1 - y) * k
  const front: V3[] = [[x0, y0, half], [x1, y0, half], [r.x + ridge, y1, 0], [r.x - ridge, y1, 0]]
  const back: V3[] = [[x1, y0, -half], [x0, y0, -half], [r.x - ridge, y1, 0], [r.x + ridge, y1, 0]]
  const slopeUv = (p: readonly V3[]) => p.map((q) => [q[0] + offset, down(q[1])] as const)
  const lower = (p: readonly V3[]) => p.map((q) => [q[0], q[1] - t, q[2]] as V3)
  const underKind = r.covering === ROOF.metal && !r.timber ? SURF.fascia : SURF.soffit
  for (const [poly, nz] of [[front, 1], [back, -1]] as const) {
    kit.poly(poly, [0, half, nz * r.rise], r.color, kind, slopeUv(poly))
    kit.poly(lower(poly), [0, -half, -nz * r.rise], r.soffit, underKind, poly.map((q) => [q[0], q[2]] as const))
  }
  if (r.hip > 0.01) {
    for (const s of [1, -1]) {
      const xe = s > 0 ? x1 : x0
      const end: V3[] = [[xe, y0, half], [xe, y0, -half], [r.x + s * ridge, y1, 0]]
      const uv = end.map((q) => [q[2] + offset, down(q[1], hipSlope)] as const)
      kit.poly(end, [s * r.rise, r.length / 2 - ridge, 0], r.color, kind, uv)
      kit.poly(lower(end), [-s, -1, 0], r.soffit, underKind, end.map((q) => [q[2], q[0]] as const))
      const xo = xe + s * FASCIA_PROUD
      kit.poly([[xe, y0 - t, half], [xe, y0 - t, -half], [xo, y0, -half], [xo, y0, half]], [s, 0, 0], r.fascia, SURF.fascia, [[half, 0], [-half, 0], [-half, t], [half, t]])
    }
  } else {
    // Verges: the slab's edge along each gable slope.
    for (const s of [1, -1]) {
      const xe = s > 0 ? x1 : x0
      for (const zs of [1, -1]) {
        const e = zs * half
        const xo = xe + s * FASCIA_PROUD
        kit.poly([[xe, y0 - t, e], [xe, y1 - t, 0], [xo, y1, 0], [xo, y0, e]], [s, 0, 0], r.fascia, SURF.fascia, [[e, 0], [0, 0], [0, t], [e, t]])
      }
    }
  }
  // Leaned out at the top: a roof with no overhang would otherwise put the fascia in the wall's plane, where the two fight for the same pixels.
  const out = half + FASCIA_PROUD
  for (const zs of [1, -1]) {
    kit.poly([[x0, y0 - t, zs * half], [x1, y0 - t, zs * half], [x1, y0, zs * out], [x0, y0, zs * out]], [0, 0, zs], r.fascia, SURF.fascia, [[x0, 0], [x1, 0], [x1, t], [x0, t]])
  }
  if (ridge > RIDGE_CAP.minRidge) {
    const cap = darker(r.color, 0.72)
    const e = r.hip > 0.01 ? 0 : RIDGE_CAP.past
    const low = y1 - RIDGE_CAP.below
    const high = y1 + RIDGE_CAP.above
    for (const zs of [1, -1]) {
      kit.poly([[r.x - ridge - e, low, zs * RIDGE_CAP.half], [r.x + ridge + e, low, zs * RIDGE_CAP.half], [r.x + ridge + e, high, 0], [r.x - ridge - e, high, 0]], [0, 1, zs], cap, kind, [[0, 0], [1, 0], [1, 0.02], [0, 0.02]])
    }
  } else if (r.hip > 0.99) {
    // A finial on a pyramid or spire.
    kit.box(r.x - 0.04, r.x + 0.04, y1 - 0.2, y1 + 1.1, -0.04, 0.04, [0.12, 0.1, 0.06], SURF.iron, 'b')
    kit.box(r.x - 0.12, r.x + 0.12, y1 - 0.05, y1 + 0.12, -0.12, 0.12, [0.25, 0.2, 0.08], SURF.iron, 'b')
  }
  if (r.timber) drawRafters(kit, r, t, x0, x1, half, y0)
}

function drawRafters(kit: HouseKit, r: RoofSpec, t: number, x0: number, x1: number, half: number, y0: number): void {
  const under = (z: number) => y0 + r.rise * (1 - Math.abs(z) / half) - t
  const overhang = half - r.wallDepth / 2
  if (overhang >= 0.4) {
    const count = Math.min(MAX_RAFTERS, Math.floor((r.wallWidth - 0.4) / RAFTER_SPACING) + 1)
    const span = (count - 1) * RAFTER_SPACING
    for (let j = 0; j < count; j++) {
      const x = r.x - span / 2 + j * RAFTER_SPACING
      if (x < x0 + 0.15 || x > x1 - 0.15) continue
      for (const zs of [1, -1]) {
        const za = (zs * r.wallDepth) / 2
        const zb = zs * (half - 0.05)
        const ya = under(za)
        const yb = under(zb)
        const xl = x - RAFTER_WIDTH / 2
        const xr = x + RAFTER_WIDTH / 2
        const d = RAFTER_DEPTH
        kit.poly([[xl, ya, za], [xl, yb, zb], [xl, yb - d, zb], [xl, ya - d, za]], [-1, 0, 0], r.soffit, SURF.wood, [[za, 0], [zb, 0], [zb, d], [za, d]])
        kit.poly([[xr, ya, za], [xr, yb, zb], [xr, yb - d, zb], [xr, ya - d, za]], [1, 0, 0], r.soffit, SURF.wood, [[za, 0], [zb, 0], [zb, d], [za, d]])
        kit.poly([[xl, ya - d, za], [xr, ya - d, za], [xr, yb - d, zb], [xl, yb - d, zb]], [0, -1, zs * 0.3], r.soffit, SURF.wood, [[xl, za], [xr, za], [xr, zb], [xl, zb]])
        kit.poly([[xl, yb, zb], [xr, yb, zb], [xr, yb - d, zb], [xl, yb - d, zb]], [0, 0, zs], darker(r.soffit, 0.8), SURF.wood, [[0, 0], [0.1, 0], [0.1, d], [0, d]])
      }
    }
  }
  // Purlin ends under each gable verge.
  const verge = r.length / 2 - r.wallWidth / 2
  if (r.hip > 0.01 || verge < 0.35) return
  for (const s of [1, -1]) {
    const xa = r.x + (s * r.wallWidth) / 2
    const xb = r.x + s * (r.length / 2 - 0.04)
    for (const z of [0, r.wallDepth / 4, -r.wallDepth / 4]) {
      const top = under(z)
      kit.box(Math.min(xa, xb), Math.max(xa, xb), top - 0.2, top, z - 0.08, z + 0.08, r.soffit, SURF.wood, 't')
    }
  }
}

export interface ChimneySpec {
  side: number
  height: number
  color: RGB
  /** A small pitched cover of stone slabs instead of a flat one. */
  pitched: boolean
}

/** `frame`: world centre of the chimney's base and its turn. */
export function drawChimney(kit: HouseKit, frame: { x: number; y: number; z: number; angle: number }, c: ChimneySpec): void {
  kit.place(frame.x, frame.y, frame.z, frame.angle)
  const h = c.height
  const s = c.side / 2 - 0.05
  const shaftTop = h - 0.28
  kit.box(-s, s, 0, shaftTop, -s, s, c.color, SURF.chimney, 'bt', h)
  kit.box(-s - 0.05, s + 0.05, shaftTop - 0.12, shaftTop, -s - 0.05, s + 0.05, c.color, SURF.chimney, 'b', h)
  const slab: RGB = [0.3, 0.29, 0.27]
  for (const [px, pz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    kit.box(px * s - 0.06, px * s + 0.06, shaftTop, h - 0.08, pz * s - 0.06, pz * s + 0.06, c.color, SURF.chimney, 'bt', h)
  }
  const e = s + 0.14
  if (!c.pitched) {
    kit.box(-e, e, h - 0.08, h, -e, e, slab, SURF.slab)
    return
  }
  kit.box(-e, e, h - 0.08, h - 0.04, -e, e, slab, SURF.slab, 't')
  for (const zs of [1, -1]) {
    kit.poly([[-e, h - 0.04, zs * e], [e, h - 0.04, zs * e], [e, h + 0.16, 0], [-e, h + 0.16, 0]], [0, 1, zs], slab, SURF.slab, [[-e, e], [e, e], [e, 0], [-e, 0]])
  }
  for (const xs of [1, -1]) kit.poly([[xs * e, h - 0.04, e], [xs * e, h - 0.04, -e], [xs * e, h + 0.16, 0]], [xs, 0, 0], slab, SURF.slab, [[e, 0], [-e, 0], [0, 0.2]])
}

/** A balcony reaching out along +z of its own frame from the wall at z 0. */
export function drawBalcony(kit: HouseKit, frame: { x: number; y: number; z: number; angle: number }, width: number, depth: number, wood: RGB): void {
  kit.place(frame.x, frame.y, frame.z, frame.angle)
  const w = width / 2
  const rail = 1.02
  const dark = darker(wood, 0.75)
  kit.box(-w, w, 0, 0.12, 0, depth, wood, SURF.wood)
  kit.box(-w, w, 0.12, rail, depth - 0.05, depth, wood, SURF.boards, 'b')
  kit.box(-w, -w + 0.05, 0.12, rail, 0, depth - 0.05, wood, SURF.boards, 'bZ')
  kit.box(w - 0.05, w, 0.12, rail, 0, depth - 0.05, wood, SURF.boards, 'bZ')
  kit.box(-w - 0.03, w + 0.03, rail, rail + 0.07, depth - 0.08, depth + 0.02, dark, SURF.wood)
  for (const x of [-w * 0.7, w * 0.7]) {
    const a: V3 = [x, -0.75, 0]
    const b: V3 = [x, 0, depth * 0.8]
    for (const side of [-0.05, 0.05]) {
      kit.poly([[x + side, a[1], 0], [x + side, b[1], b[2]], [x + side, b[1] - 0.12, b[2] - 0.05], [x + side, a[1] - 0.12, 0]], [side, 0, 0], dark, SURF.wood, [[0, 0], [1, 0], [1, 0.12], [0, 0.12]])
    }
    kit.poly([[x - 0.05, a[1] - 0.12, 0], [x + 0.05, a[1] - 0.12, 0], [x + 0.05, b[1] - 0.12, b[2] - 0.05], [x - 0.05, b[1] - 0.12, b[2] - 0.05]], [0, -1, 1], dark, SURF.wood, [[0, 0], [0.1, 0], [0.1, 1], [0, 1]])
  }
}

/** A platform canopy on a station wall: posts and a sloping metal roof, from `floor` up. */
export function drawCanopy(kit: HouseKit, face: FaceFrame, floor: number, roof: RGB): void {
  const a0 = 0.6
  const a1 = face.length - 0.6
  const reach = 2.6
  const front = floor + 3.1
  const back = floor + 3.5
  const p = (a: number, v: number, out: number) => face.at(a, v, -out)
  const post: RGB = [0.07, 0.11, 0.09]
  kit.quad(p(a0, front, reach), p(a1, front, reach), p(a1, back, 0), p(a0, back, 0), roof, SURF.roof + ROOF.metal, [[a0, reach], [a1, reach], [a1, 0], [a0, 0]], 0, [0, 1, 0])
  kit.quad(p(a0, front - 0.06, reach), p(a1, front - 0.06, reach), p(a1, back - 0.06, 0), p(a0, back - 0.06, 0), darker(roof, 0.8), SURF.soffit, [[a0, 0], [a1, 0], [a1, reach], [a0, reach]], 0, [0, -1, 0])
  kit.poly([p(a0, front - 0.3, reach), p(a1, front - 0.3, reach), p(a1, front, reach), p(a0, front, reach)], face.normal, darker(roof, 0.9), SURF.fascia, [[a0, 0], [a1, 0], [a1, 0.3], [a0, 0.3]])
  const posts = Math.max(2, Math.ceil((a1 - a0) / 4.5) + 1)
  for (let k = 0; k < posts; k++) {
    const a = a0 + 0.3 + ((a1 - a0 - 0.6) * k) / (posts - 1)
    wallBox(kit, face, { a0: a - 0.07, a1: a + 0.07, v0: floor, v1: front - 0.28 }, reach - 0.2, reach - 0.34, post, SURF.iron)
  }
}
