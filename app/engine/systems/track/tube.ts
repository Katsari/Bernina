/**
 * The tube of one tunnel as triangles: walls on a horseshoe profile (bare
 * rock, masonry near the mouths, concrete in galleries), the floor with its
 * ballast bed and rails where the track meshes leave the tunnel empty,
 * refuge niches, a cable run, catenary brackets and the contact wire. No
 * scene; `buildTube` returns plain arrays.
 */
import { Color, Vector3 } from 'three'
import type { TrackLine } from '../../track/line'
import { SURFACE_BALLAST, SURFACE_PLAIN, SURFACE_RING, SURFACE_STONE, TUBE_SURFACE } from '../../materials/nodes/track-surfaces'
import { palette } from '../../palette'
import { CONTACT_HEIGHT } from './catenary'
import {
  BRACKET_SPACING,
  CROWN,
  daylightAt,
  galleryShare,
  LINED_MOUTH,
  NICHE_SPACING,
  openSideAt,
  sideAt,
  TUBE,
  type TunnelPlan,
} from '../../track/tunnel-plan'

/** Metres of track between rings. */
export const RING_STEP = 2
const WALL_POINTS = 3
const ARCH_SEGMENTS = 12
export const PROFILE_POINTS = 2 * WALL_POINTS + ARCH_SEGMENTS + 1
/** Superellipse power of a gallery's squarish section; 2 is the round arch. */
const GALLERY_POWER = 5
/** Metres the rock face stands proud of or back from the smooth profile. */
const ROCK_OUT = 0.3
const ROCK_IN = 0.06
const RAIL_HALF_GAUGE = 0.53
const RAIL_HEAD = 0.035
const RAIL_TOP = 0.2
const RAIL_FOOT = 0.1
const NICHE_HALF_WIDTH = 0.65
const NICHE_HEIGHT = 2.0
/** Metres of wall either side of a niche centre kept smooth, so the niche sits flush. */
const NICHE_CLEAR = 2.2
const CABLE_V = 1.2
const MOUTH_CLEAR = 15

/**
 * The cross-section as (u, v) pairs from the left foot up over the crown to
 * the right foot. `square` 0 is the horseshoe, 1 the gallery section.
 */
export function tubeProfile(square: number, out = new Float32Array(PROFILE_POINTS * 2)): Float32Array {
  const w = TUBE.halfWidth
  const walls: [number, number][] = [
    [w - 0.08, TUBE.floor],
    [w, 1.2],
    [w, 2.4],
  ]
  const power = 2 + (GALLERY_POWER - 2) * square
  let k = 0
  for (const [u, v] of walls) {
    out[k++] = -u
    out[k++] = v
  }
  for (let i = 0; i <= ARCH_SEGMENTS; i++) {
    const a = Math.PI * (1 - i / ARCH_SEGMENTS)
    const c = Math.cos(a)
    const s = Math.sin(a)
    out[k++] = w * Math.sign(c) * Math.pow(Math.abs(c), 2 / power)
    out[k++] = TUBE.springline + TUBE.halfWidth * Math.pow(Math.abs(s), 2 / power)
  }
  for (let i = walls.length - 1; i >= 0; i--) {
    out[k++] = walls[i]![0]
    out[k++] = walls[i]![1]
  }
  return out
}

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}

/** Smooth value noise, 0 to 1. */
function noise(x: number): number {
  const i = Math.floor(x)
  const f = x - i
  const t = f * f * (3 - 2 * f)
  return hash(i) * (1 - t) + hash(i + 1) * t
}

/** 0 bare rock to 1 lined: near the mouths, in galleries, and in stretches of weak rock. */
export function linedAt(plan: TunnelPlan, s: number): number {
  const fromMouth = Math.min(s - plan.start, plan.end - s)
  const mouth = 1 - Math.min(Math.max((fromMouth - LINED_MOUTH) / 3, 0), 1)
  const weak = hash(Math.floor(s / 40) + plan.index * 17) < 0.3 ? 1 : 0
  return Math.max(mouth, weak, galleryShare(plan, s) > 0.5 ? 1 : 0)
}

export interface Niche {
  chainage: number
  /** -1 left, +1 right. */
  side: number
}

export function tubeNiches(plan: TunnelPlan): Niche[] {
  const out: Niche[] = []
  let flip = 1
  for (let s = plan.start + NICHE_SPACING / 2; s < plan.end - MOUTH_CLEAR; s += NICHE_SPACING) {
    flip = -flip
    if (s - plan.start < MOUTH_CLEAR || galleryShare(plan, s) > 0) continue
    out.push({ chainage: s, side: flip })
  }
  return out
}

export interface TubeArrays {
  positions: Float32Array
  normals: Float32Array
  colors: Float32Array
  masonry: Float32Array
  tunnel: Float32Array
  indices: Uint32Array
  /** World position the positions are relative to. */
  origin: Vector3
}

class Builder {
  readonly positions: number[] = []
  readonly normals: number[] = []
  readonly colors: number[] = []
  readonly masonry: number[] = []
  readonly tunnel: number[] = []
  readonly indices: number[] = []
  constructor(readonly origin: Vector3) {}

  vertex(p: Vector3, color: Color, kind: number, day: number, s: number, v: number, mKind = SURFACE_PLAIN, mu = 0, mv = 0, mw = 0): number {
    this.positions.push(p.x - this.origin.x, p.y - this.origin.y, p.z - this.origin.z)
    this.normals.push(0, 1, 0)
    this.colors.push(color.r, color.g, color.b)
    this.masonry.push(mKind, mu, mv, mw)
    this.tunnel.push(day, kind, s, v)
    return this.positions.length / 3 - 1
  }

  /** Two triangles over a, b, c, d in order round the edge, turned to face along `toward`. */
  quad(a: number, b: number, c: number, d: number, toward: Vector3): void {
    const P = this.positions
    const ax = P[a * 3]!
    const ay = P[a * 3 + 1]!
    const az = P[a * 3 + 2]!
    const ux = P[b * 3]! - ax
    const uy = P[b * 3 + 1]! - ay
    const uz = P[b * 3 + 2]! - az
    const vx = P[c * 3]! - ax
    const vy = P[c * 3 + 1]! - ay
    const vz = P[c * 3 + 2]! - az
    const facing = (uy * vz - uz * vy) * toward.x + (uz * vx - ux * vz) * toward.y + (ux * vy - uy * vx) * toward.z
    if (facing >= 0) this.indices.push(a, b, c, a, c, d)
    else this.indices.push(a, c, b, a, d, c)
  }

  /** A box along the track from ring point `p0` to `p1`, all four long faces, facing out. */
  bar(p0: Vector3, p1: Vector3, side: Vector3, halfU: number, halfV: number, color: Color, kind: number, day0: number, day1: number, s0: number, s1: number, faces = 15, up = Bar.up): void {
    const corners: [number, number][] = [
      [-halfU, -halfV],
      [halfU, -halfV],
      [halfU, halfV],
      [-halfU, halfV],
    ]
    const ids: number[] = []
    for (const [p, day, s] of [
      [p0, day0, s0],
      [p1, day1, s1],
    ] as const) {
      for (const [cu, cv] of corners) {
        Bar.point.copy(p).addScaledVector(side, cu).addScaledVector(up, cv)
        ids.push(this.vertex(Bar.point, color, kind, day, s, cv))
      }
    }
    for (let f = 0; f < 4; f++) {
      if (!(faces & (1 << f))) continue
      const g = (f + 1) % 4
      const [cu, cv] = corners[f]!
      const [gu, gv] = corners[g]!
      Bar.toward.copy(side).multiplyScalar(cu + gu).addScaledVector(up, cv + gv)
      this.quad(ids[f]!, ids[g]!, ids[4 + g]!, ids[4 + f]!, Bar.toward)
    }
  }

  arrays(): TubeArrays {
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      colors: new Float32Array(this.colors),
      masonry: new Float32Array(this.masonry),
      tunnel: new Float32Array(this.tunnel),
      indices: new Uint32Array(this.indices),
      origin: this.origin.clone(),
    }
  }
}

const Bar = { up: new Vector3(0, 1, 0), point: new Vector3(), toward: new Vector3() }

/** Face normals averaged per vertex, since the rock displacement bends the profile. */
function computeNormals(arrays: TubeArrays): void {
  const { positions: P, indices: I, normals: N } = arrays
  N.fill(0)
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i]! * 3
    const b = I[i + 1]! * 3
    const c = I[i + 2]! * 3
    const ux = P[b]! - P[a]!
    const uy = P[b + 1]! - P[a + 1]!
    const uz = P[b + 2]! - P[a + 2]!
    const vx = P[c]! - P[a]!
    const vy = P[c + 1]! - P[a + 1]!
    const vz = P[c + 2]! - P[a + 2]!
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    for (const k of [a, b, c]) {
      N[k] = N[k]! + nx
      N[k + 1] = N[k + 1]! + ny
      N[k + 2] = N[k + 2]! + nz
    }
  }
  for (let k = 0; k < N.length; k += 3) {
    const l = Math.hypot(N[k]!, N[k + 1]!, N[k + 2]!) || 1
    N[k] = N[k]! / l
    N[k + 1] = N[k + 1]! / l
    N[k + 2] = N[k + 2]! / l
  }
}

/** Half widths of the ballast bed across the track, in metres: its top and its foot. */
export interface BedShape {
  half: number
  foot: number
}

/**
 * @param trackDrawn Whether the track meshes draw their own ballast and rails at a chainage.
 * @param step Metres between rings.
 * @param bed The track meshes' ballast bed, so the tube's own bed matches it.
 */
export function buildTube(line: TrackLine, plan: TunnelPlan, trackDrawn: (s: number) => boolean, step = RING_STEP, bed: BedShape = { half: 1.25, foot: 2.05 }): TubeArrays {
  const b = new Builder(plan.centre)
  const rock = new Color(palette.tunnelRock)
  const stone = new Color(palette.portalStone)
  const concrete = new Color(palette.tunnelConcrete)
  const ballast = new Color(palette.ballast)
  const railSide = new Color(palette.railSide)
  const cable = new Color(palette.tunnelCable)
  const steel = new Color(palette.tunnelSteel)
  const niche = new Color(palette.tunnelNiche)
  const tint = new Color()
  const p = new Vector3()
  const t = new Vector3()
  const side = new Vector3()
  const point = new Vector3()
  const toward = new Vector3()
  const up = new Vector3(0, 1, 0)
  const niches = tubeNiches(plan)
  const profile = new Float32Array(PROFILE_POINTS * 2)
  const round = tubeProfile(0)

  const rings = Math.max(1, Math.ceil((plan.end - plan.start) / step))
  let previousWall: number[] | null = null
  let previousFloor: number[] | null = null
  let previousRing: { p: Vector3; side: Vector3; s: number; day: number; hidden: boolean; wall: Vector3[] } | null = null
  // Arc length round the profile, for the masonry courses.
  const arc = new Float32Array(PROFILE_POINTS)
  for (let i = 1; i < PROFILE_POINTS; i++) arc[i] = arc[i - 1]! + Math.hypot(round[i * 2]! - round[i * 2 - 2]!, round[i * 2 + 1]! - round[i * 2 - 1]!)

  for (let r = 0; r <= rings; r++) {
    const s = Math.min(plan.start + r * step, plan.end)
    line.pointAtChainage(s, p)
    sideAt(line, s, t, side)
    const day = daylightAt(plan, s)
    const lined = linedAt(plan, s)
    const open = openSideAt(plan, s)
    const square = Math.min(galleryShare(plan, s) * 1.4, 1) * Math.min(Math.min(s - plan.start, plan.end - s) / 6, 1)
    tubeProfile(square, profile)
    const inGallery = galleryShare(plan, s) > 0.5
    let smoothSide = 0
    for (const n of niches) if (Math.abs(n.chainage - s) < NICHE_CLEAR) smoothSide = n.side

    const wall: number[] = []
    const wallPoints: Vector3[] = []
    for (let i = 0; i < PROFILE_POINTS; i++) {
      let u = profile[i * 2]!
      let v = profile[i * 2 + 1]!
      const onSide = Math.sign(u)
      const kept = smoothSide !== 0 && onSide === smoothSide && v < NICHE_HEIGHT + 0.6
      if (lined < 1 && !kept && i > 0 && i < PROFILE_POINTS - 1) {
        const n = noise(s / 3.1 + i * 5.3) * 0.65 + noise(s / 1.3 + i * 11.7) * 0.35
        const out = (-ROCK_IN + (ROCK_OUT + ROCK_IN) * n) * (1 - lined)
        const du = u
        const dv = v - 1.8
        const l = Math.hypot(du, dv) || 1
        u += (du / l) * out
        v += (dv / l) * out
      }
      point.copy(p).addScaledVector(side, u)
      point.y += v
      let kind: number = TUBE_SURFACE.rock
      let color = rock
      let mKind = SURFACE_PLAIN
      if (inGallery) {
        kind = open !== 0 && onSide === open && v > 0.3 && v < TUBE.springline + 1.2 ? TUBE_SURFACE.opening : TUBE_SURFACE.concrete
        color = concrete
      } else if (lined >= 0.5) {
        kind = TUBE_SURFACE.masonry
        color = stone
        mKind = SURFACE_STONE
      }
      // Each vertex a little lighter or darker, so the rock breaks up in blocks.
      tint.copy(color).multiplyScalar(0.88 + 0.24 * hash(Math.round(s * 3) + i * 31))
      wall.push(b.vertex(point, tint, kind, day, s, v, mKind, s, arc[i]!))
      wallPoints.push(point.clone())
    }

    const hidden = !trackDrawn(s)
    // The floor: walkways, and the ballast bed where the track meshes leave it out.
    const top = hidden ? TUBE.ballastTop : TUBE.floor - 0.03
    const floorShape: [number, number][] = [
      [profile[0]!, TUBE.floor],
      [-bed.foot, TUBE.floor],
      [-bed.half, top],
      [bed.half, top],
      [bed.foot, TUBE.floor],
      [profile[(PROFILE_POINTS - 1) * 2]!, TUBE.floor],
    ]
    const floor: number[] = []
    for (let i = 0; i < floorShape.length; i++) {
      const [u, v] = floorShape[i]!
      point.copy(p).addScaledVector(side, u)
      point.y += v
      const onBed = i === 2 || i === 3
      floor.push(b.vertex(point, ballast, onBed ? TUBE_SURFACE.bed : TUBE_SURFACE.walkway, day, s, u, SURFACE_BALLAST))
    }

    if (previousWall && previousFloor && previousRing) {
      for (let i = 0; i + 1 < PROFILE_POINTS; i++) {
        // Toward the tube's axis, a little above the floor.
        toward.copy(p).addScaledVector(up, 2).sub(wallPoints[i]!)
        b.quad(previousWall[i]!, previousWall[i + 1]!, wall[i + 1]!, wall[i]!, toward)
      }
      for (let i = 0; i + 1 < floor.length; i++) b.quad(previousFloor[i]!, previousFloor[i + 1]!, floor[i + 1]!, floor[i]!, up)

      const p0 = previousRing.p
      const s0 = previousRing.s
      const d0 = previousRing.day
      if (hidden && previousRing.hidden) {
        for (const g of [-1, 1]) {
          const a = point.copy(p0).addScaledVector(previousRing.side, g * RAIL_HALF_GAUGE)
          a.y += (RAIL_TOP + RAIL_FOOT) / 2
          const c = toward.copy(p).addScaledVector(side, g * RAIL_HALF_GAUGE)
          c.y += (RAIL_TOP + RAIL_FOOT) / 2
          b.bar(a.clone(), c.clone(), side, RAIL_HEAD, (RAIL_TOP - RAIL_FOOT) / 2, railSide, TUBE_SURFACE.rail, d0, day, s0, s, 0b1110)
        }
      }
      // The cable run on the mountain side, hung on the wall at `CABLE_V`.
      const cableSide = open !== 0 ? -open : -1
      const wallIndex = cableSide < 0 ? 1 : PROFILE_POINTS - 2
      const c0 = previousRing.wall[wallIndex]!.clone().addScaledVector(previousRing.side, -cableSide * 0.08)
      const c1 = wallPoints[wallIndex]!.clone().addScaledVector(side, -cableSide * 0.08)
      c0.y = p0.y + CABLE_V
      c1.y = p.y + CABLE_V
      b.bar(c0, c1, side, 0.05, 0.06, cable, TUBE_SURFACE.cable, d0, day, s0, s)
      // Contact wire.
      const w0 = p0.clone()
      w0.y += CONTACT_HEIGHT
      const w1 = p.clone()
      w1.y += CONTACT_HEIGHT
      b.bar(w0, w1, side, 0.012, 0.012, steel, TUBE_SURFACE.steel, d0, day, s0, s)
    }
    previousWall = wall
    previousFloor = floor
    previousRing = { p: p.clone(), side: side.clone(), s, day, hidden, wall: wallPoints }
  }

  // Brackets: a drop from the crown and a short arm holding the wire.
  for (let s = plan.start + BRACKET_SPACING / 2; s < plan.end; s += BRACKET_SPACING) {
    line.pointAtChainage(s, p)
    line.tangentAtChainage(s, t)
    sideAt(line, s, t, side)
    const along = new Vector3(side.z, 0, -side.x)
    const day = daylightAt(plan, s)
    const top = p.clone()
    top.y += CROWN - 0.05
    const low = p.clone()
    low.y += CONTACT_HEIGHT + 0.12
    b.bar(top, low, along, 0.05, 0.05, steel, TUBE_SURFACE.steel, day, day, s, s, 15, side)
    const left = low.clone().addScaledVector(side, -0.45)
    const right = low.clone().addScaledVector(side, 0.45)
    b.bar(left, right, along, 0.04, 0.04, steel, TUBE_SURFACE.steel, day, day, s, s)
  }

  // Niches: a dark recess framed in stone, flush with the smoothed wall.
  for (const n of niches) {
    line.pointAtChainage(n.chainage, p)
    sideAt(line, n.chainage, t, side)
    const along = new Vector3(side.z, 0, -side.x)
    const day = daylightAt(plan, n.chainage)
    const inward = side.clone().multiplyScalar(-n.side)
    const face = p.clone().addScaledVector(side, n.side * (TUBE.halfWidth - 0.03))
    const corner = (a: number, v: number, depth = 0) => {
      const q = face.clone().addScaledVector(along, a).addScaledVector(inward, depth)
      q.y += v
      return q
    }
    const ring = [
      corner(-NICHE_HALF_WIDTH, TUBE.floor),
      corner(NICHE_HALF_WIDTH, TUBE.floor),
      corner(NICHE_HALF_WIDTH, NICHE_HEIGHT - 0.3),
      corner(0, NICHE_HEIGHT),
      corner(-NICHE_HALF_WIDTH, NICHE_HEIGHT - 0.3),
    ]
    const ids = ring.map((q, k) => b.vertex(q, niche, TUBE_SURFACE.niche, day, n.chainage, k === 3 ? 1 : 0))
    b.quad(ids[0]!, ids[1]!, ids[2]!, ids[4]!, inward)
    const top = [ids[4]!, ids[2]!, ids[3]!]
    b.quad(top[0]!, top[1]!, top[2]!, top[2]!, inward)
    // The stone surround, 0.25 m wide, standing 3 cm off the wall.
    const frame = (a: number, v: number) => b.vertex(corner(a, v, 0.03), stone, TUBE_SURFACE.masonry, day, n.chainage, v, SURFACE_RING, a * 3, v, 0.25)
    const inner = [corner(-NICHE_HALF_WIDTH, TUBE.floor), corner(-NICHE_HALF_WIDTH, NICHE_HEIGHT - 0.3), corner(0, NICHE_HEIGHT), corner(NICHE_HALF_WIDTH, NICHE_HEIGHT - 0.3), corner(NICHE_HALF_WIDTH, TUBE.floor)]
    const pad = 0.25
    const outerAt: [number, number][] = [
      [-NICHE_HALF_WIDTH - pad, TUBE.floor],
      [-NICHE_HALF_WIDTH - pad, NICHE_HEIGHT - 0.3],
      [0, NICHE_HEIGHT + pad],
      [NICHE_HALF_WIDTH + pad, NICHE_HEIGHT - 0.3],
      [NICHE_HALF_WIDTH + pad, TUBE.floor],
    ]
    const innerIds = inner.map((q) => {
      const local = q.clone().sub(face)
      return frame(local.dot(along), local.y)
    })
    const outerIds = outerAt.map(([a, v]) => frame(a, v))
    for (let k = 0; k + 1 < innerIds.length; k++) b.quad(innerIds[k]!, innerIds[k + 1]!, outerIds[k + 1]!, outerIds[k]!, inward)
  }

  const arrays = b.arrays()
  computeNormals(arrays)
  return arrays
}
