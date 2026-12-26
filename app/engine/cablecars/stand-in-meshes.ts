/**
 * Procedural cable car geometry: station halls on OSM footprints, pylons
 * with rope saddles, and cabins.
 */
import { BufferAttribute, BufferGeometry, Color } from 'three'
import { palette } from '../palette'
import { cabinPlan, type RingPoint } from './cabin-plan'
import { ROPE_TO_CABIN_FLOOR, ropeSlope, type CableSpec, type LinePlan } from './layout'
import { lineFrame, ROOF_OVER_ROPE, type StationBox } from './stations'
import { CABLE_FINISH_ATTRIBUTE, CABLE_GLASS_ATTRIBUTE, CABLE_PART_ATTRIBUTE, FINISH } from './surfaces'

/** How each stand-in colour takes light; anything not listed is painted. */
const FINISH_OF = new Map<number, number>([
  [palette.bridgeSteel, FINISH.steel],
  [palette.bogie, FINISH.rubber],
  [palette.wallPaleGrey, FINISH.concrete],
  [palette.wallStoneGrey, FINISH.concrete],
  [palette.pierStone, FINISH.concrete],
  [palette.roofDarkGrey, FINISH.roof],
])

export class SolidBuilder {
  readonly positions: number[] = []
  readonly normals: number[] = []
  readonly colors: number[] = []
  readonly finishes: number[] = []
  /** 0 for parts that hang with the cabin, 1 for parts that tilt with the rope. */
  readonly parts: number[] = []
  /** 0 solid, 1 glass, 2 glass lit inside at night, per vertex. */
  readonly glass: number[] = []
  part = 0
  glassKind = 0
  private readonly colour = new Color()

  private push(p: number[], n: number[], hex: number): void {
    this.colour.setHex(hex)
    this.positions.push(p[0]!, p[1]!, p[2]!)
    this.normals.push(n[0]!, n[1]!, n[2]!)
    this.colors.push(this.colour.r, this.colour.g, this.colour.b)
    this.finishes.push(FINISH_OF.get(hex) ?? FINISH.paint)
    this.parts.push(this.part)
    this.glass.push(this.glassKind)
  }

  /** Non-indexed, with `aCablePart` only when `parts` is set. */
  build(parts = false): BufferGeometry {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3))
    geometry.setAttribute('normal', new BufferAttribute(new Float32Array(this.normals), 3))
    geometry.setAttribute('color', new BufferAttribute(new Float32Array(this.colors), 3))
    geometry.setAttribute(CABLE_GLASS_ATTRIBUTE, new BufferAttribute(new Float32Array(this.glass), 1))
    geometry.setAttribute(CABLE_FINISH_ATTRIBUTE, new BufferAttribute(new Float32Array(this.finishes), 1))
    if (parts) geometry.setAttribute(CABLE_PART_ATTRIBUTE, new BufferAttribute(new Float32Array(this.parts), 1))
    geometry.computeBoundingSphere()
    return geometry
  }

  /** Wound so the face agrees with the corner normals. */
  smoothQuad(a: number[], b: number[], c: number[], d: number[], na: number[], nb: number[], nc: number[], nd: number[], colour: number): void {
    const fx = (b[1]! - a[1]!) * (d[2]! - a[2]!) - (b[2]! - a[2]!) * (d[1]! - a[1]!)
    const fy = (b[2]! - a[2]!) * (d[0]! - a[0]!) - (b[0]! - a[0]!) * (d[2]! - a[2]!)
    const fz = (b[0]! - a[0]!) * (d[1]! - a[1]!) - (b[1]! - a[1]!) * (d[0]! - a[0]!)
    const flip = fx * (na[0]! + nc[0]!) + fy * (na[1]! + nc[1]!) + fz * (na[2]! + nc[2]!) < 0
    const pts = flip ? [[a, na], [d, nd], [c, nc], [a, na], [c, nc], [b, nb]] : [[a, na], [b, nb], [c, nc], [a, na], [c, nc], [d, nd]]
    for (const [p, n] of pts) this.push(p!, n!, colour)
  }

  cylinderZ(cx: number, cy: number, z0: number, z1: number, radius: number, sides: number, colour: number): void {
    for (let k = 0; k < sides; k++) {
      const a0 = (k / sides) * Math.PI * 2
      const a1 = ((k + 1) / sides) * Math.PI * 2
      const p0 = [cx + Math.cos(a0) * radius, cy + Math.sin(a0) * radius]
      const p1 = [cx + Math.cos(a1) * radius, cy + Math.sin(a1) * radius]
      const n0 = [Math.cos(a0), Math.sin(a0), 0]
      const n1 = [Math.cos(a1), Math.sin(a1), 0]
      this.smoothQuad([p0[0]!, p0[1]!, z0], [p1[0]!, p1[1]!, z0], [p1[0]!, p1[1]!, z1], [p0[0]!, p0[1]!, z1], n0, n1, n1, n0, colour)
      for (const [z, nz] of [[z0, -1], [z1, 1]] as const) {
        const n = [0, 0, nz]
        this.smoothQuad([cx, cy, z], [p0[0]!, p0[1]!, z], [p1[0]!, p1[1]!, z], [cx, cy, z], n, n, n, n, colour)
      }
    }
  }

  private face(a: number[], b: number[], c: number[], d: number[], colour: number, cx: number, cy: number, cz: number): void {
    let nx = (b[1]! - a[1]!) * (d[2]! - a[2]!) - (b[2]! - a[2]!) * (d[1]! - a[1]!)
    let ny = (b[2]! - a[2]!) * (d[0]! - a[0]!) - (b[0]! - a[0]!) * (d[2]! - a[2]!)
    let nz = (b[0]! - a[0]!) * (d[1]! - a[1]!) - (b[1]! - a[1]!) * (d[0]! - a[0]!)
    const n = Math.hypot(nx, ny, nz)
    if (n < 1e-9) return
    nx /= n
    ny /= n
    nz /= n
    const mx = (a[0]! + c[0]!) / 2 - cx
    const my = (a[1]! + c[1]!) / 2 - cy
    const mz = (a[2]! + c[2]!) / 2 - cz
    const flip = nx * mx + ny * my + nz * mz < 0
    const order = flip ? [a, d, c, a, c, b] : [a, b, c, a, c, d]
    const normal = flip ? [-nx, -ny, -nz] : [nx, ny, nz]
    for (const p of order) this.push(p, normal, colour)
  }

  /** The bottom four corners in order round the base, then the top four in the same order. */
  hexa(c: number[][], colour: number): void {
    let cx = 0
    let cy = 0
    let cz = 0
    for (const p of c) {
      cx += p[0]! / 8
      cy += p[1]! / 8
      cz += p[2]! / 8
    }
    const [b0, b1, b2, b3, t0, t1, t2, t3] = c as [number[], number[], number[], number[], number[], number[], number[], number[]]
    this.face(b0, b1, b2, b3, colour, cx, cy, cz)
    this.face(t0, t1, t2, t3, colour, cx, cy, cz)
    this.face(b0, b1, t1, t0, colour, cx, cy, cz)
    this.face(b1, b2, t2, t1, colour, cx, cy, cz)
    this.face(b2, b3, t3, t2, colour, cx, cy, cz)
    this.face(b3, b0, t0, t3, colour, cx, cy, cz)
  }

  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, colour: number): void {
    this.hexa(
      [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
      colour,
    )
  }

  beam(a: number[], b: number[], wa: number, wb: number, colour: number): void {
    const dx = b[0]! - a[0]!
    const dy = b[1]! - a[1]!
    const dz = b[2]! - a[2]!
    const len = Math.hypot(dx, dy, dz)
    if (len < 1e-6) return
    const t = [dx / len, dy / len, dz / len]
    // Any vector not along the beam gives the first side; the second is square to both.
    const ref = Math.abs(t[1]!) < 0.9 ? [0, 1, 0] : [1, 0, 0]
    let s1 = [t[1]! * ref[2]! - t[2]! * ref[1]!, t[2]! * ref[0]! - t[0]! * ref[2]!, t[0]! * ref[1]! - t[1]! * ref[0]!]
    const n1 = Math.hypot(s1[0]!, s1[1]!, s1[2]!)
    s1 = s1.map((v) => v / n1)
    const s2 = [t[1]! * s1[2]! - t[2]! * s1[1]!, t[2]! * s1[0]! - t[0]! * s1[2]!, t[0]! * s1[1]! - t[1]! * s1[0]!]
    const ring = (p: number[], w: number) =>
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [
        p[0]! + (s1[0]! * i! + s2[0]! * j!) * w / 2,
        p[1]! + (s1[1]! * i! + s2[1]! * j!) * w / 2,
        p[2]! + (s1[2]! * i! + s2[2]! * j!) * w / 2,
      ])
    this.hexa([...ring(a, wa), ...ring(b, wb)], colour)
  }
}

function addStation(out: SolidBuilder, plan: LinePlan, box: StationBox): void {
  const f = lineFrame(plan, box.x, box.z)
  const { a0, a1, b0, b1, base, floor, top } = box
  const wall = 0.5
  const concrete = palette.wallPaleGrey
  const stone = palette.wallStoneGrey
  const glass = palette.coachWindow
  const roof = palette.roofDarkGrey
  const steel = palette.bridgeSteel
  const hex = (a: number[], b: number[], y0: number, y1: number, colour: number) =>
    out.hexa([f(a[0]!, y0, a[1]!), f(b[0]!, y0, a[1]!), f(b[0]!, y0, b[1]!), f(a[0]!, y0, b[1]!),
      f(a[0]!, y1, a[1]!), f(b[0]!, y1, a[1]!), f(b[0]!, y1, b[1]!), f(a[0]!, y1, b[1]!)], colour)
  hex([a0, b0], [a1, b1], base, floor, stone)
  const portalA = box.portal > 0 ? a1 : a0
  const backA = box.portal > 0 ? a0 : a1
  const inner = (v: number) => v - box.portal * wall
  const band0 = floor + 3.2
  const band1 = top - 1.4
  for (const [c0, c1] of [[b0, b0 + wall], [b1 - wall, b1]] as const) {
    hex([a0, c0], [a1, c1], floor, band0, concrete)
    out.glassKind = 1
    hex([a0 + 0.3, c0 + 0.08], [a1 - 0.3, c1 - 0.08], band0, band1, glass)
    out.glassKind = 0
    for (let a = a0; a <= a1 + 0.01; a += Math.max(3, (a1 - a0) / Math.round((a1 - a0) / 4))) {
      const m = Math.min(Math.max(a, a0 + 0.2), a1 - 0.2)
      hex([m - 0.2, c0], [m + 0.2, c1], band0, band1, concrete)
    }
    hex([a0, c0], [a1, c1], band1, top, concrete)
  }
  hex([Math.min(backA, backA + box.portal * wall), b0], [Math.max(backA, backA + box.portal * wall), b1], floor, top, concrete)
  const opening = plan.spec.trackGap / 2 + plan.spec.cabin.width / 2 + 0.9
  const pa0 = Math.min(portalA, inner(portalA))
  const pa1 = Math.max(portalA, inner(portalA))
  hex([pa0, b0], [pa1, -opening], floor, top, concrete)
  hex([pa0, opening], [pa1, b1], floor, top, concrete)
  const lintel = top - ROOF_OVER_ROPE + 1.2
  hex([pa0, -opening], [pa1, opening], lintel, top, concrete)
  // Dark interior floor and back, so the open portal reads as a deep hall.
  hex([a0 + wall, b0 + wall], [a1 - wall, b1 - wall], floor, floor + 0.05, roof)
  const over = 2.2
  hex(
    [Math.min(a0, portalA === a0 ? a0 - over : a0) - 0.4, b0 - 0.4],
    [Math.max(a1, portalA === a1 ? a1 + over : a1) + 0.4, b1 + 0.4],
    top, top + 0.45, roof,
  )
  const ra = backA + box.portal * Math.min(6, (a1 - a0) * 0.3)
  hex([Math.min(backA, ra), b0 + 1.5], [Math.max(backA, ra), b1 - 1.5], top + 0.45, top + 2.4, concrete)
  hex([Math.min(backA, ra) - 0.2, b0 + 1.3], [Math.max(backA, ra) + 0.2, b1 - 1.3], top + 2.4, top + 2.7, roof)
  const rope = floor + ROPE_TO_CABIN_FLOOR
  const anchorA = backA + box.portal * (wall + 0.6)
  hex([anchorA - 0.3, b0 + wall], [anchorA + 0.3, b1 - wall], rope - 0.6, rope + 0.3, steel)
}

export const FOOTING = { half: 0.65, under: 1, over: 0.3 }

export function legSpread(height: number): number {
  return Math.max(2.2, 0.09 * height + 1.2)
}

function addPylon(out: SolidBuilder, plan: LinePlan, i: number, ground: (x: number, z: number) => number): void {
  const s = plan.supports[i]!
  const f = lineFrame(plan, s.x, s.z)
  const steel = palette.bridgeSteel
  const rope = s.rope
  const armBottom = rope - 1.9
  const armTop = rope - 0.5
  const baseHalf = legSpread(armBottom - s.ground)
  const topHalf = 0.9
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const
  // The braces start at the highest footing, so none runs into the slope.
  let braceBase = -Infinity
  for (const [i1, j1] of corners) {
    const at = f(i1 * baseHalf, 0, j1 * baseHalf)
    const g = ground(at[0]!, at[2]!)
    braceBase = Math.max(braceBase, g + FOOTING.over)
    const h = FOOTING.half
    const y0 = g - FOOTING.under
    const y1 = g + FOOTING.over
    out.hexa(
      [
        f(i1 * baseHalf - h, y0, j1 * baseHalf - h), f(i1 * baseHalf + h, y0, j1 * baseHalf - h),
        f(i1 * baseHalf + h, y0, j1 * baseHalf + h), f(i1 * baseHalf - h, y0, j1 * baseHalf + h),
        f(i1 * baseHalf - h, y1, j1 * baseHalf - h), f(i1 * baseHalf + h, y1, j1 * baseHalf - h),
        f(i1 * baseHalf + h, y1, j1 * baseHalf + h), f(i1 * baseHalf - h, y1, j1 * baseHalf + h),
      ],
      palette.pierStone,
    )
    out.beam(f(i1 * baseHalf, y1 - 0.3, j1 * baseHalf), f(i1 * topHalf, armBottom, j1 * topHalf), 0.55, 0.35, steel)
  }
  const levels = Math.max(2, Math.round((armBottom - braceBase) / 9))
  const at = (k: number) => {
    const t = k / levels
    const y = braceBase + (armBottom - braceBase) * t
    // Legs are straight from the ground to the arm, so the ring follows their taper at this height.
    const share = (y - s.ground) / (armBottom - s.ground)
    return { y, h: baseHalf + (topHalf - baseHalf) * share }
  }
  for (let k = 0; k < levels; k++) {
    const lo = at(k)
    const hi = at(k + 1)
    for (let c = 0; c < 4; c++) {
      const [i1, j1] = corners[c]!
      const [i2, j2] = corners[(c + 1) % 4]!
      if (k > 0) out.beam(f(i1 * lo.h, lo.y, j1 * lo.h), f(i2 * lo.h, lo.y, j2 * lo.h), 0.22, 0.22, steel)
      out.beam(f(i1 * lo.h, lo.y, j1 * lo.h), f(i2 * hi.h, hi.y, j2 * hi.h), 0.16, 0.16, steel)
    }
  }
  const reach = plan.spec.trackGap / 2 + 0.7
  out.hexa(
    [f(-0.9, armBottom, -reach), f(0.9, armBottom, -reach), f(0.9, armBottom, reach), f(-0.9, armBottom, reach),
      f(-0.9, armTop, -reach), f(0.9, armTop, -reach), f(0.9, armTop, reach), f(-0.9, armTop, reach)],
    steel,
  )
  const slope = (ropeSlope(plan, s.u - 1) + ropeSlope(plan, s.u + 1)) / 2
  const half = 3.2
  for (const side of [-1, 1]) {
    const b = (side * plan.spec.trackGap) / 2
    const y0 = rope - half * slope
    const y1 = rope + half * slope
    out.hexa(
      [f(-half, y0 - 0.55, b - 0.25), f(half, y1 - 0.55, b - 0.25), f(half, y1 - 0.55, b + 0.25), f(-half, y0 - 0.55, b + 0.25),
        f(-half, y0 - 0.05, b - 0.25), f(half, y1 - 0.05, b - 0.25), f(half, y1 - 0.05, b + 0.25), f(-half, y0 - 0.05, b + 0.25)],
      steel,
    )
    out.beam(f(0, armTop, b), f(0, rope - 0.5, b), 0.4, 0.4, steel)
  }
}

export function buildStatics(plans: readonly LinePlan[], stations: readonly StationBox[], ground: (x: number, z: number) => number): BufferGeometry {
  const solid = new SolidBuilder()
  plans.forEach((plan, i) => {
    for (const end of [0, 1] as const) addStation(solid, plan, stations[i * 2 + end]!)
    for (let k = 1; k + 1 < plan.supports.length; k++) addPylon(solid, plan, k, ground)
  })
  return solid.build()
}

// Origin on the track rope, +x toward the top, +z right of the line.
// Parts tagged 1 (the carriage) tilt with the rope; the rest hangs.
export function buildCabin(spec: CableSpec, side: -1 | 1): BufferGeometry {
  const out = new SolidBuilder()
  const { length: L, height: H } = spec.cabin
  const floor = -ROPE_TO_CABIN_FLOOR
  const red = spec.paint === 'red'
  const body = red ? palette.rhbRed : palette.coachRoof
  const band = red ? palette.wallWhite : palette.rhbRed
  const glass = palette.coachWindow
  const dark = palette.bogie
  const steel = palette.bridgeSteel
  const roof = red ? palette.coachRoof : palette.wallPaleGrey

  out.part = 1
  for (const z of [-0.2, 0.14]) {
    out.hexa([[-2.2, 0.02, z], [2.2, 0.02, z], [2.2, 0.02, z + 0.06], [-2.2, 0.02, z + 0.06],
      [-2.5, 0.72, z], [2.5, 0.72, z], [2.5, 0.72, z + 0.06], [-2.5, 0.72, z + 0.06]], steel)
  }
  out.box(-2.35, 0.72, -0.24, 2.35, 0.84, 0.24, steel)
  for (const bogie of [-1.8, -0.6, 0.6, 1.8]) {
    for (const dx of [-0.32, 0.32]) out.cylinderZ(bogie + dx, 0.17, -0.1, 0.1, 0.17, 10, dark)
    out.box(bogie - 0.08, 0.3, -0.14, bogie + 0.08, 0.5, 0.14, dark)
  }
  out.box(-0.3, 0.2, -0.26, 0.3, 0.62, 0.26, steel)

  out.part = 0
  const o = side * 1.7
  const top = floor + H
  const path = [
    [0, 0.35, 0], [0, -0.25, o * 0.45], [0, -0.9, o * 0.9], [0, -1.7, o],
    [0, top + 1.5, o], [0, top + 0.9, o * 0.65], [0, top + 0.55, o * 0.2], [0, top + 0.42, 0],
  ]
  for (let k = 0; k + 1 < path.length; k++) out.beam(path[k]!, path[k + 1]!, k === 0 ? 0.36 : 0.32, 0.32, steel)
  out.box(-L * 0.28, top + 0.36, -0.16, L * 0.28, top + 0.52, 0.16, steel)
  for (const x of [-L * 0.28, L * 0.28]) out.beam([x, top + 0.4, 0], [x, top + 0.1, 0], 0.18, 0.22, steel)

  const { a, c, ring, levels, glassTop, door, kind: segmentKind } = cabinPlan(spec.cabin, side)
  const at = (p: RingPoint, level: number): number[] => {
    const [y, inset] = levels[level]!
    return [p.x - p.nx * inset, floor + y, p.z - p.nz * inset]
  }
  for (let li = 0; li + 1 < levels.length; li++) {
    const [y0, i0] = levels[li]!
    const [y1, i1] = levels[li + 1]!
    // One normal per band across its height, round the plan: crisp bands, round corners.
    const len = Math.hypot(i0 - i1, y1 - y0) || 1
    const up = (i1 - i0) / len
    const outward = (y1 - y0) / len
    const n = (r: RingPoint) => [r.nx * outward, up, r.nz * outward]
    for (let k = 0; k < ring.length; k++) {
      const p = ring[k]!
      const q = ring[(k + 1) % ring.length]!
      const kind = segmentKind(p, q)
      let colour: number = body
      out.glassKind = 0
      if (li === 0) colour = steel
      else if (li === 2) colour = band
      else if (li === 3 || li === 4) {
        if (kind === 'door' || (li === 4 && kind === 'glass')) {
          colour = glass
          out.glassKind = 2
        } else if (kind === 'frame') colour = dark
      } else if (li >= 7) colour = roof
      out.smoothQuad(at(p, li), at(q, li), at(q, li + 1), at(p, li + 1), n(p), n(q), n(q), n(p), colour)
    }
  }
  out.glassKind = 0
  const last = levels.length - 1
  const peak = [0, floor + H + 0.17, 0]
  const bottom = [0, floor - 0.52, 0]
  const upN = [0, 1, 0]
  const downN = [0, -1, 0]
  for (let k = 0; k < ring.length; k++) {
    const p = ring[k]!
    const q = ring[(k + 1) % ring.length]!
    out.smoothQuad(at(p, last), at(q, last), peak, peak, upN, upN, upN, upN, roof)
    out.smoothQuad(at(p, 0), at(q, 0), bottom, bottom, downN, downN, downN, downN, steel)
  }
  const dz = side * (c + 0.07)
  out.box(-door - 0.1, floor + glassTop + 0.02, Math.min(dz, dz + side * 0.06), door + 0.1, floor + glassTop + 0.12, Math.max(dz, dz + side * 0.06), dark)
  const ra = a - 0.45
  const rz = c - 0.4
  const railY = floor + H + 1.05
  const posts = [[-ra, -rz], [0, -rz], [ra, -rz], [ra, rz], [0, rz], [-ra, rz]]
  for (const [x, z] of posts) out.beam([x!, floor + H + 0.08, z!], [x!, railY, z!], 0.05, 0.05, steel)
  for (let k = 0; k < posts.length; k++) {
    const [x0, z0] = posts[k]!
    const [x1, z1] = posts[(k + 1) % posts.length]!
    out.beam([x0!, railY, z0!], [x1!, railY, z1!], 0.05, 0.05, steel)
    out.beam([x0!, railY - 0.45, z0!], [x1!, railY - 0.45, z1!], 0.035, 0.035, steel)
  }
  return out.build(true)
}
