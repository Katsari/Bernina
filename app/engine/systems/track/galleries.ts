/**
 * The outside of the avalanche galleries, after the photos of the Alp Grüm,
 * Palü and Pila galleries: square stone pillars on the valley side, one
 * every `PILLAR_SPACING` metres where the tube material leaves its wall
 * open, a sill wall between their feet, a lintel over the openings and a
 * roof slab that overhangs the valley side. World coordinates; `u` is
 * across the track toward `sideAt`, `v` up from the curve.
 */
import { Color, Vector3 } from 'three'
import { SURFACE_STONE } from '../../materials/nodes/track-surfaces'
import { palette } from '../../palette'
import type { TrackLine } from '../../track/line'
import { GALLERY_PILLAR, GALLERY_SLAB, PILLAR_SPACING, sideAt, TUBE, type GallerySpan, type TunnelPlan } from '../../track/tunnel-plan'
import { MeshBuilder } from '../mesh-builder'

/** Half a pillar along the track; the tube material's openings leave a third of each bay closed. */
const PILLAR_HALF = GALLERY_PILLAR.half
const WALL = TUBE.halfWidth
const PILLAR_OUT = GALLERY_PILLAR.out
const SILL_OUT = 0.35
const SILL_TOP = 0.65
const LINTEL_BOTTOM = GALLERY_PILLAR.lintel
const SLAB_TOP = GALLERY_PILLAR.slabTop
const SLAB_BOTTOM = SLAB_TOP - GALLERY_SLAB.depth
const OVERHANG = 1.0
/** The slab reaches this far into the hill on the far side. */
const SLAB_BACK = 0.6
/** Deep enough to reach the ground where a gallery stands over the line's lower pass below a hairpin. */
const FOOT = -12
const STEP = 2

function runOf(g: GallerySpan): number[] {
  const run: number[] = []
  for (let s = g.start; s < g.end - 0.05; s += STEP) run.push(s)
  run.push(g.end)
  return run
}

class Along {
  readonly p = new Vector3()
  private readonly t = new Vector3()
  readonly side = new Vector3()
  readonly along = new Vector3()

  constructor(private readonly line: TrackLine) {}

  at(s: number): this {
    this.line.pointAtChainage(s, this.p)
    sideAt(this.line, s, this.t, this.side)
    this.along.set(this.side.z, 0, -this.side.x)
    return this
  }

  point(u: number, v: number, a = 0): number[] {
    return [this.p.x + this.side.x * u + this.along.x * a, this.p.y + v, this.p.z + this.side.z * u + this.along.z * a]
  }
}

/** The stone outside of every gallery of one tunnel, or null when it has none. */
export function galleryExterior(line: TrackLine, plan: TunnelPlan): MeshBuilder | null {
  if (plan.galleries.length === 0) return null
  const b = new MeshBuilder()
  const stone = new Color(palette.portalStone)
  const dressed = new Color(palette.viaductRing)
  const f = new Along(line)
  const g0 = new Along(line)
  for (const g of plan.galleries) {
    const o = g.open
    // Pillars, each on its own square footing below the ground line.
    for (let k = Math.ceil(g.start / PILLAR_SPACING); k * PILLAR_SPACING <= g.end; k++) {
      const s = k * PILLAR_SPACING
      if (s - g.start < PILLAR_HALF || g.end - s < PILLAR_HALF) continue
      f.at(s)
      const u0 = o * (WALL - 0.05)
      const u1 = o * (WALL + PILLAR_OUT)
      const n = (x: number, z: number) => [f.side.x * x + f.along.x * z, 0, f.side.z * x + f.along.z * z]
      b.quad(f.point(u1, FOOT, -PILLAR_HALF), f.point(u1, FOOT, PILLAR_HALF), f.point(u1, LINTEL_BOTTOM, PILLAR_HALF), f.point(u1, LINTEL_BOTTOM, -PILLAR_HALF), n(o, 0), stone, SURFACE_STONE)
      for (const e of [-1, 1]) {
        b.quad(f.point(u0, SILL_TOP, e * PILLAR_HALF), f.point(u1, SILL_TOP, e * PILLAR_HALF), f.point(u1, LINTEL_BOTTOM, e * PILLAR_HALF), f.point(u0, LINTEL_BOTTOM, e * PILLAR_HALF), n(0, e), stone, SURFACE_STONE)
      }
      // A dressed cap where the pillar meets the lintel.
      const c0 = o * (WALL - 0.05)
      const c1 = o * (WALL + PILLAR_OUT + 0.06)
      b.quad(f.point(c1, LINTEL_BOTTOM - 0.3, -PILLAR_HALF - 0.06), f.point(c1, LINTEL_BOTTOM - 0.3, PILLAR_HALF + 0.06), f.point(c1, LINTEL_BOTTOM, PILLAR_HALF + 0.06), f.point(c1, LINTEL_BOTTOM, -PILLAR_HALF - 0.06), n(o, 0), dressed, SURFACE_STONE)
      b.quad(f.point(c0, LINTEL_BOTTOM - 0.3, -PILLAR_HALF - 0.06), f.point(c1, LINTEL_BOTTOM - 0.3, -PILLAR_HALF - 0.06), f.point(c1, LINTEL_BOTTOM - 0.3, PILLAR_HALF + 0.06), f.point(c0, LINTEL_BOTTOM - 0.3, PILLAR_HALF + 0.06), [0, -1, 0], dressed, SURFACE_STONE)
    }
    // The long faces, swept along the gallery: (u, v) to (u, v) with an outward normal across and up.
    const run = runOf(g)
    const strip = (ua: number, va: number, ub: number, vb: number, nu: number, nv: number, color: Color) => {
      const first = b.vertexCount
      for (const s of run) {
        f.at(s)
        const nx = f.side.x * nu
        const nz = f.side.z * nu
        const pa = f.point(ua, va)
        const pb = f.point(ub, vb)
        const flat = Math.abs(nv) > 0.7
        b.vertex(pa[0]!, pa[1]!, pa[2]!, nx, nv, nz, color, SURFACE_STONE, flat ? ua : s, flat ? s : pa[1]!)
        b.vertex(pb[0]!, pb[1]!, pb[2]!, nx, nv, nz, color, SURFACE_STONE, flat ? ub : s, flat ? s : pb[1]!)
      }
      // Winding from the first quad against the wanted normal.
      g0.at(run[0]!)
      const a0 = g0.point(ua, va)
      const b0 = g0.point(ub, vb)
      g0.at(run[1] ?? run[0]! + 1)
      const a1 = g0.point(ua, va)
      const ex = b0[0]! - a0[0]!
      const ey = b0[1]! - a0[1]!
      const ez = b0[2]! - a0[2]!
      const px = a1[0]! - a0[0]!
      const py = a1[1]! - a0[1]!
      const pz = a1[2]! - a0[2]!
      const cx = ey * pz - ez * py
      const cy = ez * px - ex * pz
      const cz = ex * py - ey * px
      f.at(run[0]!)
      const forward = cx * f.side.x * nu + cy * nv + cz * f.side.z * nu > 0
      for (let k = 0; k + 1 < run.length; k++) {
        const i = first + k * 2
        if (forward) {
          b.triangle(i, i + 1, i + 2)
          b.triangle(i + 1, i + 3, i + 2)
        } else {
          b.triangle(i, i + 2, i + 1)
          b.triangle(i + 1, i + 2, i + 3)
        }
      }
    }
    const w = WALL
    strip(o * (w + SILL_OUT), SILL_TOP, o * (w + SILL_OUT), FOOT, o, 0, stone)
    strip(o * (w - 0.05), SILL_TOP, o * (w + SILL_OUT), SILL_TOP, 0, 1, dressed)
    strip(o * (w + PILLAR_OUT), SLAB_BOTTOM, o * (w + PILLAR_OUT), LINTEL_BOTTOM, o, 0, stone)
    strip(o * (w - 0.05), LINTEL_BOTTOM, o * (w + PILLAR_OUT), LINTEL_BOTTOM, 0, -1, stone)
    strip(o * (w + PILLAR_OUT), SLAB_BOTTOM, o * (w + OVERHANG), SLAB_BOTTOM, 0, -1, dressed)
    strip(o * (w + OVERHANG), SLAB_TOP, o * (w + OVERHANG), SLAB_BOTTOM, o, 0, dressed)
    strip(-o * (w + SLAB_BACK), SLAB_TOP, o * (w + OVERHANG), SLAB_TOP, 0, 1, stone)
    // The retaining wall on the uphill side, where the slope stands back from the gallery on the 20 m terrain grid.
    strip(-o * (w + SLAB_BACK), FOOT, -o * (w + SLAB_BACK), SLAB_TOP, -o, 0, stone)
    // The slab's two ends.
    for (const [s, e] of [[g.start, -1], [g.end, 1]] as const) {
      f.at(s)
      b.quad(f.point(-o * (w + SLAB_BACK), SLAB_BOTTOM), f.point(o * (w + OVERHANG), SLAB_BOTTOM), f.point(o * (w + OVERHANG), SLAB_TOP), f.point(-o * (w + SLAB_BACK), SLAB_TOP), [f.along.x * e, 0, f.along.z * e], dressed, SURFACE_STONE)
    }
  }
  return b
}
