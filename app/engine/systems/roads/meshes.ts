// The deck follows the road's own profile; the ground was cut to it (`corridor.ts`).
// Only the skirts' and piers' feet read the ground.
import { BufferAttribute, BufferGeometry } from 'three/webgpu'
import type { Heightfield } from '../../terrain/heightfield'
import { galleryRuns, pierPlacements } from '../../roads/furniture'
import { ROAD_FLAG, type RoadNetwork, type RoadPiece } from '../../roads/network'
import { MARK_ATTRIBUTE, ROAD_ATTRIBUTE, ROAD_MARK, ROAD_SURFACE } from '../../materials/nodes/roads'

const SURFACE = ROAD_SURFACE
const MARK = ROAD_MARK

const MARKED_HALF = 2.6
/** Skirt: lowest it stops over the ground and least depth under the deck, in metres. */
const SKIRT_UNDER = 0.8
const SKIRT_DEPTH = 1.2
/** Bridge deck: girder depth, parapet height, curb and parapet widths, in metres. */
export const GIRDER = 1.4
export const PARAPET = 0.95
export const CURB = 0.5
export const PARAPET_WIDTH = 0.25
/** Gallery: clear height, roof thickness, pillar spacing and size, in metres. */
export const GALLERY_HEIGHT = 5.2
export const GALLERY_ROOF = 0.6
export const PILLAR_SPACING = 6
export const PILLAR = 0.5

export interface Run {
  piece: number
  from: number
  to: number
}

class Out {
  readonly position: number[] = []
  readonly road: number[] = []
  readonly mark: number[] = []

  vertex(x: number, y: number, z: number, across: number, along: number, half: number, surface: number, mark: number): void {
    this.position.push(x, y, z)
    this.road.push(across, along, half, surface)
    this.mark.push(mark)
  }

  /** Two triangles over four vertices given as [x, y, z, across, along, half, surface, mark]. */
  quad(a: number[], b: number[], c: number[], d: number[]): void {
    for (const v of [a, b, c, a, c, d]) this.vertex(v[0]!, v[1]!, v[2]!, v[3]!, v[4]!, v[5]!, v[6]!, v[7]!)
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3))
    g.setAttribute(ROAD_ATTRIBUTE, new BufferAttribute(new Float32Array(this.road), 4))
    g.setAttribute(MARK_ATTRIBUTE, new BufferAttribute(new Float32Array(this.mark), 1))
    g.computeVertexNormals()
    return g
  }
}

/** Longest drawn segment, and the most the road may turn along one, in metres and radians. */
const SEGMENT_MAX = 10
const SEGMENT_TURN = 0.06

function nextKept(p: RoadPiece, i: number, last: number): number {
  let j = i + 1
  while (j < last) {
    const next = j + 1
    if (p.flags[j] !== p.flags[i] || p.along[next]! - p.along[i]! > SEGMENT_MAX) break
    const turn = Math.abs(Math.atan2(p.tx[i]! * p.tz[next]! - p.tz[i]! * p.tx[next]!, p.tx[i]! * p.tx[next]! + p.tz[i]! * p.tz[next]!))
    if (turn > SEGMENT_TURN || Math.abs(p.half[next]! - p.half[i]!) > 0.1) break
    // The deck is straight between kept sections, so the profile must be too.
    const t = (p.along[j]! - p.along[i]!) / (p.along[next]! - p.along[i]!)
    if (Math.abs(p.y[i]! + (p.y[next]! - p.y[i]!) * t - p.y[j]!) > 0.03) break
    j = next
  }
  return j
}

function markOf(piece: RoadPiece, i: number): number {
  const f = piece.flags[i]!
  const h = piece.half[i]!
  let m = 0
  if (!(f & ROAD_FLAG.oneway) && !(f & ROAD_FLAG.narrow) && h >= MARKED_HALF) m |= MARK.centre
  if (!(f & ROAD_FLAG.village) && h >= MARKED_HALF) m |= MARK.edges
  if (f & ROAD_FLAG.village) m |= MARK.village
  return m
}

function at(piece: RoadPiece, i: number, o: number, dy: number): [number, number, number] {
  return [piece.x[i]! + piece.tz[i]! * o, piece.y[i]! + dy, piece.z[i]! - piece.tx[i]! * o]
}

export function buildRoadGeometry(pieces: RoadPiece[], runs: Run[], field: Heightfield, offRail: RoadNetwork['offRail'] = () => true): BufferGeometry {
  const out = new Out()
  for (const run of runs) {
    const piece = pieces[run.piece]!
    for (let i = run.from; i < run.to; ) {
      const j = nextKept(piece, i, run.to)
      segment(out, piece, i, j, field)
      i = j
    }
    galleries(out, piece, run)
    piers(out, piece, run, field, offRail)
  }
  return out.geometry()
}

function segment(out: Out, p: RoadPiece, i: number, to: number, field: Heightfield): void {
  const f = p.flags[i]!
  if (f & ROAD_FLAG.tunnel) return
  const j = to
  const s0 = p.along[i]!
  const s1 = p.along[j]!
  const h0 = p.half[i]!
  const h1 = p.half[j]!
  const m0 = markOf(p, i)
  const m1 = markOf(p, j)
  // [offset, dy, surface] across the section, left to right.
  const V = (k: number, o: number, dy: number, surface: number, across: number): number[] => {
    const [x, y, z] = at(p, k, o, dy)
    return [x, y, z, across, k === i ? s0 : s1, k === i ? h0 : h1, surface, k === i ? m0 : m1]
  }
  if (f & ROAD_FLAG.bridge) {
    for (const side of [1, -1]) {
      const e0 = h0 + CURB
      const e1 = h1 + CURB
      const w0 = e0 + PARAPET_WIDTH
      const w1 = e1 + PARAPET_WIDTH
      // Curb top, parapet inner face, top, outer face.
      const strips: [number, number, number, number][] = [
        [h0, 0, e0, 0],
        [e0, 0, e0, PARAPET],
        [e0, PARAPET, w0, PARAPET],
        [w0, PARAPET, w0, -GIRDER],
      ]
      const strips1: [number, number, number, number][] = [
        [h1, 0, e1, 0],
        [e1, 0, e1, PARAPET],
        [e1, PARAPET, w1, PARAPET],
        [w1, PARAPET, w1, -GIRDER],
      ]
      for (let k = 0; k < strips.length; k++) {
        const [oa, da, ob, db] = strips[k]!
        const [pa, ea, pb, eb] = strips1[k]!
        const a = V(i, side * oa, da, SURFACE.concrete, side * oa)
        const b = V(i, side * ob, db, SURFACE.concrete, side * ob)
        const c = V(j, side * pb, eb, SURFACE.concrete, side * pb)
        const d = V(j, side * pa, ea, SURFACE.concrete, side * pa)
        out.quad(a, b, c, d)
      }
    }
    deck(out, V, i, j, h0, h1, 0, 0)
    out.quad(
      V(i, -(h0 + CURB + PARAPET_WIDTH), -GIRDER, SURFACE.concrete, 0),
      V(j, -(h1 + CURB + PARAPET_WIDTH), -GIRDER, SURFACE.concrete, 0),
      V(j, h1 + CURB + PARAPET_WIDTH, -GIRDER, SURFACE.concrete, 0),
      V(i, h0 + CURB + PARAPET_WIDTH, -GIRDER, SURFACE.concrete, 0),
    )
    return
  }
  const e0 = h0 + p.shoulder[i]!
  const e1 = h1 + p.shoulder[j]!
  deck(out, V, i, j, h0, h1, e0, e1)
  for (const side of [1, -1]) {
    const foot0 = at(p, i, side * (e0 + 0.35), 0)
    const foot1 = at(p, j, side * (e1 + 0.35), 0)
    const b0 = Math.min(-SKIRT_DEPTH, field.sampleHeight(foot0[0], foot0[2]) - p.y[i]! - SKIRT_UNDER)
    const b1 = Math.min(-SKIRT_DEPTH, field.sampleHeight(foot1[0], foot1[2]) - p.y[j]! - SKIRT_UNDER)
    const a = V(i, side * e0, -0.03, SURFACE.wall, 0)
    const b = V(i, side * (e0 + 0.35), b0, SURFACE.wall, b0)
    const c = V(j, side * (e1 + 0.35), b1, SURFACE.wall, b1)
    const d = V(j, side * e1, -0.03, SURFACE.wall, 0)
    out.quad(a, b, c, d)
  }
}

function deck(out: Out, V: (k: number, o: number, dy: number, s: number, across: number) => number[], i: number, j: number, h0: number, h1: number, e0: number, e1: number): void {
  const offsets0 = e0 > 0 ? [-e0, -h0, 0, h0, e0] : [-h0, 0, h0]
  const offsets1 = e1 > 0 ? [-e1, -h1, 0, h1, e1] : [-h1, 0, h1]
  const lift = (o: number, h: number) => (Math.abs(o) > h + 1e-3 ? -0.03 : 0)
  for (let k = 0; k + 1 < offsets0.length; k++) {
    const a = V(i, offsets0[k]!, lift(offsets0[k]!, h0), SURFACE.deck, offsets0[k]!)
    const b = V(i, offsets0[k + 1]!, lift(offsets0[k + 1]!, h0), SURFACE.deck, offsets0[k + 1]!)
    const c = V(j, offsets1[k + 1]!, lift(offsets1[k + 1]!, h1), SURFACE.deck, offsets1[k + 1]!)
    const d = V(j, offsets1[k]!, lift(offsets1[k]!, h1), SURFACE.deck, offsets1[k]!)
    out.quad(a, b, c, d)
  }
}

function box(out: Out, cx: number, cy: number, cz: number, ux: number, uz: number, along: number, across: number, height: number): void {
  const vx = -uz
  const vz = ux
  const corner = (a: number, b: number, y: number) => [cx + ux * a + vx * b, y, cz + uz * a + vz * b, y - cy, 0, 0, SURFACE.concrete, 0]
  const ha = along / 2
  const hb = across / 2
  const cs: [number, number][] = [[-ha, -hb], [ha, -hb], [ha, hb], [-ha, hb]]
  for (let k = 0; k < 4; k++) {
    const [a0, b0] = cs[k]!
    const [a1, b1] = cs[(k + 1) % 4]!
    out.quad(corner(a0, b0, cy), corner(a1, b1, cy), corner(a1, b1, cy + height), corner(a0, b0, cy + height))
  }
}

function galleries(out: Out, p: RoadPiece, run: Run): void {
  const from = p.along[run.from]!
  const to = p.along[run.to]!
  for (const g of galleryRuns(p)) {
    if (g.to < from || g.from > to) continue
    const hs = g.hillLeft ? 1 : -1
    for (let i = run.from; i < run.to; i++) {
      const s = p.along[i]!
      if (s < g.from - 1e-3 || s >= g.to) continue
      const j = i + 1
      const e0 = p.half[i]! + p.shoulder[i]!
      const e1 = p.half[j]! + p.shoulder[j]!
      const V = (k: number, o: number, dy: number, across: number): number[] => {
        const [x, y, z] = at(p, k, o, dy)
        return [x, y, z, across, p.along[k]!, 0, SURFACE.concrete, 0]
      }
      out.quad(V(i, hs * (e0 + 0.3), -0.3, 0), V(j, hs * (e1 + 0.3), -0.3, 0), V(j, hs * (e1 + 0.3), GALLERY_HEIGHT, 0), V(i, hs * (e0 + 0.3), GALLERY_HEIGHT, 0))
      const top = GALLERY_HEIGHT + GALLERY_ROOF
      out.quad(V(i, hs * (e0 + 0.9), top, 0), V(i, -hs * (e0 + 0.6), top, 0), V(j, -hs * (e1 + 0.6), top, 0), V(j, hs * (e1 + 0.9), top, 0))
      out.quad(V(i, hs * (e0 + 0.9), GALLERY_HEIGHT, 0), V(j, hs * (e1 + 0.9), GALLERY_HEIGHT, 0), V(j, -hs * (e1 + 0.6), GALLERY_HEIGHT, 0), V(i, -hs * (e0 + 0.6), GALLERY_HEIGHT, 0))
      out.quad(V(i, -hs * (e0 + 0.6), GALLERY_HEIGHT, 0), V(j, -hs * (e1 + 0.6), GALLERY_HEIGHT, 0), V(j, -hs * (e1 + 0.6), top, 0), V(i, -hs * (e0 + 0.6), top, 0))
      const first = Math.ceil((s - g.from) / PILLAR_SPACING) * PILLAR_SPACING + g.from
      for (let q = first; q < p.along[j]!; q += PILLAR_SPACING) {
        const t = (q - s) / (p.along[j]! - s || 1)
        const [x, y, z] = at(p, i, -hs * (e0 + 0.3), 0)
        const [x1, , z1] = at(p, j, -hs * (e1 + 0.3), 0)
        box(out, x + (x1 - x) * t, y - 0.2, z + (z1 - z) * t, p.tx[i]!, p.tz[i]!, PILLAR, PILLAR, GALLERY_HEIGHT + 0.2)
      }
    }
  }
}

export const PIER_HALF = 2.25

function piers(out: Out, p: RoadPiece, run: Run, field: Heightfield, offRail: RoadNetwork['offRail']): void {
  const from = p.along[run.from]!
  const to = p.along[run.to]!
  const clear = (x: number, z: number) => offRail(x, field.sampleHeight(x, z), z, PIER_HALF)
  for (const pl of pierPlacements(p, clear)) {
    const i = sectionIndexAt(p, pl.x, pl.z)
    const s = p.along[i]!
    if (s < from || s >= to) continue
    const bottom = field.sampleHeight(pl.x, pl.z) - 1
    const top = pl.y - GIRDER
    if (top - bottom < 0.5) continue
    box(out, pl.x, bottom, pl.z, Math.cos(pl.yaw), Math.sin(pl.yaw), 1.2, Math.min(p.half[i]! * 1.2, 4.5), top - bottom)
  }
}

function sectionIndexAt(p: RoadPiece, x: number, z: number): number {
  let best = 0
  let d = Infinity
  for (let i = 0; i < p.n; i++) {
    const e = (p.x[i]! - x) ** 2 + (p.z[i]! - z) ** 2
    if (e < d) {
      d = e
      best = i
    }
  }
  return best
}
