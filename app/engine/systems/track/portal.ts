/**
 * A tunnel portal in local coordinates: +z out of the hill, y up from the
 * curve, x across. A coursed stone face wall with a horseshoe opening a
 * little inside the tube's own profile, a voussoir ring round the arch, a
 * reveal back into the hill, and a coping on top. The near version adds
 * what the photos of the Bernina line's masonry portals show: dressed
 * quoins at the wall ends, impost blocks and a keystone in pale granite, a
 * cornice under the coping, and wing walls splaying out along the cutting.
 */
import { Color } from 'three'
import { palette } from '../../palette'
import { SURFACE_RING, SURFACE_STONE } from '../../materials/nodes/track-surfaces'
import { CROWN, TUBE } from '../../track/tunnel-plan'
import { MeshBuilder } from '../mesh-builder'
import { PROFILE_POINTS, tubeProfile } from './tube'

const HALF = 4.6
const FOOT = -0.8
const TOP = CROWN + 1.3
const DEPTH = 0.8
const RING = 0.55
/** The opening is this much inside the tube, so the tube's first ring hides behind the wall. */
const INSET = 0.1
const WALL_POINTS = 3

/** The opening's outline, (u, v) from the left foot over the crown to the right foot. */
export function portalOpening(): Float32Array {
  const hole = tubeProfile(0)
  const scaleU = 1 - INSET / TUBE.halfWidth
  const scaleV = 1 - INSET / (CROWN - TUBE.floor)
  for (let i = 0; i < PROFILE_POINTS; i++) {
    hole[i * 2] = hole[i * 2]! * scaleU
    hole[i * 2 + 1] = TUBE.floor + (hole[i * 2 + 1]! - TUBE.floor) * scaleV
  }
  return hole
}

/** Wing walls: how far they reach across and out of the hill, their thickness, and the height their top falls to. */
const WING_ACROSS = 2.6
const WING_OUT = 3.2
const WING_THICK = 0.6
const WING_END_TOP = 2
const BURIED = 2.5

export function portalBuilder(stone: Color, detail = false): MeshBuilder {
  const b = new MeshBuilder()
  const hole = portalOpening()
  const u = (i: number) => hole[i * 2]!
  const v = (i: number) => hole[i * 2 + 1]!
  const last = PROFILE_POINTS - 1
  const out = [0, 0, 1]

  // Piers either side, below the springline.
  for (const side of [-1, 1]) {
    const at = (k: number) => (side < 0 ? k : last - k)
    for (let k = 0; k < WALL_POINTS; k++) {
      const a = at(k)
      const c = at(k + 1)
      b.quad([u(a), v(a), 0], [side * HALF, v(a), 0], [side * HALF, v(c), 0], [u(c), v(c), 0], out, stone, SURFACE_STONE)
    }
    b.quad([u(at(0)), FOOT, 0], [side * HALF, FOOT, 0], [side * HALF, v(at(0)), 0], [u(at(0)), v(at(0)), 0], out, stone, SURFACE_STONE)
  }

  // The voussoir ring and the spandrel wall over it.
  const springline = TUBE.springline
  const outer: [number, number][] = []
  let along = 0
  const ringIds: [number, number][] = []
  for (let i = WALL_POINTS; i <= last - WALL_POINTS; i++) {
    if (i > WALL_POINTS) along += Math.hypot(u(i) - u(i - 1), v(i) - v(i - 1))
    const du = u(i)
    const dv = v(i) - springline
    const l = Math.hypot(du, dv) || 1
    const ou = u(i) + (du / l) * RING
    const ov = v(i) + (dv / l) * RING
    outer.push([ou, ov])
    ringIds.push([
      b.vertex(u(i), v(i), 0.04, 0, 0, 1, stone, SURFACE_RING, along, 0, RING),
      b.vertex(ou, ov, 0.04, 0, 0, 1, stone, SURFACE_RING, along, RING, RING),
    ])
  }
  for (let k = 0; k + 1 < ringIds.length; k++) {
    const [a, a2] = ringIds[k]!
    const [c, c2] = ringIds[k + 1]!
    b.triangle(a, c2, a2)
    b.triangle(a, c, c2)
  }
  for (let k = 0; k + 1 < outer.length; k++) {
    const [u0, v0] = outer[k]!
    const [u1, v1] = outer[k + 1]!
    b.quad([u0, v0, 0], [u1, v1, 0], [u1, TOP, 0], [u0, TOP, 0], out, stone, SURFACE_STONE)
  }
  const [leftU] = outer[0]!
  const [rightU] = outer[outer.length - 1]!
  b.quad([-HALF, springline, 0], [leftU, springline, 0], [leftU, TOP, 0], [-HALF, TOP, 0], out, stone, SURFACE_STONE)
  b.quad([rightU, springline, 0], [HALF, springline, 0], [HALF, TOP, 0], [rightU, TOP, 0], out, stone, SURFACE_STONE)

  // The reveal, facing the tunnel's axis, and the wall's back round the tube.
  const tube = tubeProfile(0)
  for (let i = 0; i < last; i++) {
    const mu = (u(i) + u(i + 1)) / 2
    const mv = (v(i) + v(i + 1)) / 2 - 1.8
    const l = Math.hypot(mu, mv) || 1
    b.quad([u(i), v(i), 0], [u(i + 1), v(i + 1), 0], [u(i + 1), v(i + 1), -DEPTH], [u(i), v(i), -DEPTH], [-mu / l, -mv / l, 0], stone, SURFACE_STONE)
    const grow = 1.06
    b.quad(
      [u(i), v(i), -DEPTH],
      [u(i + 1), v(i + 1), -DEPTH],
      [tube[(i + 1) * 2]! * grow, TUBE.floor + (tube[(i + 1) * 2 + 1]! - TUBE.floor) * grow, -DEPTH],
      [tube[i * 2]! * grow, TUBE.floor + (tube[i * 2 + 1]! - TUBE.floor) * grow, -DEPTH],
      [0, 0, -1],
      stone,
      SURFACE_STONE,
    )
  }

  // Wall ends and the coping.
  for (const side of [-1, 1]) {
    b.quad([side * HALF, FOOT, 0], [side * HALF, FOOT, -DEPTH], [side * HALF, TOP, -DEPTH], [side * HALF, TOP, 0], [side, 0, 0], stone, SURFACE_STONE)
  }
  b.box(-HALF - 0.2, HALF + 0.2, TOP, TOP + 0.3, -DEPTH - 0.1, 0.2, stone, stone, false, SURFACE_STONE)
  if (detail) portalDetail(b, stone, u(WALL_POINTS), v(WALL_POINTS))
  return b
}

function portalDetail(b: MeshBuilder, stone: Color, openingU: number, springline: number): void {
  const dressed = new Color(palette.viaductRing)
  for (const side of [-1, 1]) {
    // Quoins: alternate long and short dressed blocks up each wall end.
    const course = 0.55
    for (let y = FOOT, k = 0; y < TOP - 0.45; y += course, k++) {
      const width = k % 2 === 0 ? 0.85 : 0.55
      const x0 = side > 0 ? HALF - width : -HALF - 0.04
      const x1 = side > 0 ? HALF + 0.04 : -HALF + width
      b.box(x0, x1, y + 0.015, Math.min(y + course, TOP - 0.45) - 0.015, -0.02, 0.1, dressed, dressed, false, SURFACE_STONE)
    }
    // The impost block where the arch springs.
    const xi = Math.abs(openingU)
    b.box(Math.min(side * (xi - 0.06), side * (xi + 0.65)), Math.max(side * (xi - 0.06), side * (xi + 0.65)), springline - 0.32, springline, -0.02, 0.1, dressed, dressed, false, SURFACE_STONE)
    // The wing wall, its face toward the track, its top falling with the cutting.
    const len = Math.hypot(WING_ACROSS, WING_OUT)
    const nx = (-side * WING_OUT) / len
    const nz = WING_ACROSS / len
    const a = [side * HALF, 0]
    const c = [side * (HALF + WING_ACROSS), WING_OUT]
    const back = (p: number[]) => [p[0]! - nx * WING_THICK, p[1]! - nz * WING_THICK]
    const top0 = TOP - 0.45
    const foot = FOOT - BURIED
    b.quad([a[0]!, foot, a[1]!], [c[0]!, foot, c[1]!], [c[0]!, WING_END_TOP, c[1]!], [a[0]!, top0, a[1]!], [nx, 0, nz], stone, SURFACE_STONE)
    const ab = back(a)
    const cb = back(c)
    const slope = (top0 - WING_END_TOP) / len
    b.quad([a[0]!, top0, a[1]!], [c[0]!, WING_END_TOP, c[1]!], [cb[0]!, WING_END_TOP, cb[1]!], [ab[0]!, top0, ab[1]!], [0, 1, slope], dressed, SURFACE_STONE)
    const ex = (c[0]! - a[0]!) / len
    const ez = (c[1]! - a[1]!) / len
    b.quad([c[0]!, foot, c[1]!], [cb[0]!, foot, cb[1]!], [cb[0]!, WING_END_TOP, cb[1]!], [c[0]!, WING_END_TOP, c[1]!], [ex, 0, ez], stone, SURFACE_STONE)
  }
  // The keystone at the crown and the cornice under the coping.
  const crown = CROWN - INSET
  b.box(-0.32, 0.32, crown - 0.05, crown + RING + 0.22, -0.02, 0.12, dressed, dressed, false, SURFACE_STONE)
  b.box(-HALF - 0.18, HALF + 0.18, TOP - 0.42, TOP - 0.12, -0.02, 0.2, dressed, dressed, false, SURFACE_STONE)
}
