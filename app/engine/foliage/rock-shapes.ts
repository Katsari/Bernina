/**
 * Each rock is one or more convex hulls of a seeded point cloud, cut by
 * fracture planes into flat faces like split granite. Coplanar faces are
 * merged before triangulation, so a fracture face never holds two
 * overlapping triangles that flicker.
 */
import { palette } from '../palette'

export interface RockShape {
  name: string
  /** Non-indexed triangles: x, y, z per vertex, three vertices per triangle. */
  position: Float32Array
  normal: Float32Array
  color: Float32Array
  triangles: number
  /** Half width along x and half depth along z around the origin, and height over the base, in metres at scale 1. */
  halfX: number
  halfZ: number
  height: number
}

type Vec = [number, number, number]

/** A small seeded generator, so every page and the test build the same rocks. */
export function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
function unit(a: Vec): Vec {
  const l = Math.hypot(a[0], a[1], a[2]) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}

interface Face {
  normal: Vec
  /** Polygon corners, counter-clockwise seen from outside. */
  corners: Vec[]
}

/** Brute force over every triple: a hull has a few dozen points and this runs once per model. */
function hull(points: Vec[]): Face[] {
  // Points pushed onto the same plane can land on each other.
  const pts: Vec[] = []
  for (const p of points) if (!pts.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-4)) pts.push(p)
  const size = Math.max(...pts.map((p) => Math.hypot(p[0], p[1], p[2])))
  const eps = 1e-5 * size
  const planes: { n: Vec; d: number }[] = []
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      for (let k = j + 1; k < pts.length; k++) {
        const c = cross(sub(pts[j]!, pts[i]!), sub(pts[k]!, pts[i]!))
        if (Math.hypot(c[0], c[1], c[2]) < 1e-9 * size * size) continue
        let n = unit(c)
        let d = dot(n, pts[i]!)
        let above = false
        let below = false
        for (const p of pts) {
          const s = dot(n, p) - d
          if (s > eps) above = true
          else if (s < -eps) below = true
          if (above && below) break
        }
        if (above && below) continue
        if (above) {
          n = [-n[0], -n[1], -n[2]]
          d = -d
        }
        if (planes.some((q) => Math.abs(dot(q.n, n) - 1) < 1e-6 && Math.abs(q.d - d) < eps * 10)) continue
        planes.push({ n, d })
      }
    }
  }
  return planes.map(({ n, d }) => {
    const on = pts.filter((p) => Math.abs(dot(n, p) - d) < eps * 10)
    // A basis in the plane with (u, v, n) right-handed, so counter-clockwise
    // in (u, v) is counter-clockwise seen from outside.
    const u = unit(Math.abs(n[1]) < 0.9 ? cross([0, 1, 0], n) : cross([1, 0, 0], n))
    const v = cross(n, u)
    const flat = on.map((p) => ({ p, x: dot(p, u), y: dot(p, v) })).sort((a, b) => a.x - b.x || a.y - b.y)
    // Andrew's monotone chain, dropping points on an edge.
    const turn = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
      (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
    const lower: typeof flat = []
    for (const q of flat) {
      while (lower.length >= 2 && turn(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= eps * eps) lower.pop()
      lower.push(q)
    }
    const upper: typeof flat = []
    for (let i = flat.length - 1; i >= 0; i--) {
      const q = flat[i]!
      while (upper.length >= 2 && turn(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= eps * eps) upper.pop()
      upper.push(q)
    }
    const ring = [...lower.slice(0, -1), ...upper.slice(0, -1)].map((q) => q.p)
    return { normal: n, corners: ring }
  }).filter((f) => f.corners.length >= 3)
}

interface HullSpec {
  seed: number
  count: number
  axes: Vec
  /** Radial lumpiness, 0 to about 0.3. */
  lumps: number
  /**
   * Fracture planes: an outward direction and how far out the plane lies,
   * as a share of the ellipsoid's reach that way. Points past it move onto it.
   */
  cuts: [Vec, number][]
  /** The base plane, as a share of the y half axis below the centre. */
  base: number
  /** Where the hull's base centre goes, and a turn about y then a lean about z, in radians. */
  at: Vec
  yaw?: number
  lean?: number
}

function hullPoints(spec: HullSpec): Vec[] {
  const rand = random(spec.seed)
  const lobes: [Vec, number][] = Array.from({ length: 4 }, () => [unit([rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1]), (rand() * 2 - 1) * spec.lumps])
  const [ax, ay, az] = spec.axes
  const points: Vec[] = []
  for (let i = 0; i < spec.count; i++) {
    // A Fibonacci sphere, jittered, so the points cover it evenly without a grid.
    const y = 1 - ((i + 0.5 + (rand() - 0.5) * 0.6) / spec.count) * 2
    const r = Math.sqrt(Math.max(0, 1 - y * y))
    const a = i * 2.39996 + (rand() - 0.5) * 0.5
    const dir: Vec = [Math.cos(a) * r, y, Math.sin(a) * r]
    let radius = 1
    for (const [axis, amount] of lobes) radius += amount * dot(dir, axis) * dot(dir, axis)
    points.push([dir[0] * ax * radius, dir[1] * ay * radius, dir[2] * az * radius])
  }
  for (const [direction, share] of spec.cuts) {
    const n = unit(direction)
    const reach = Math.hypot(n[0] * ax, n[1] * ay, n[2] * az)
    const d = share * reach
    for (const p of points) {
      const s = dot(n, p) - d
      if (s > 0) {
        p[0] -= s * n[0]
        p[1] -= s * n[1]
        p[2] -= s * n[2]
      }
    }
  }
  const floor = -spec.base * ay
  for (const p of points) p[1] = Math.max(p[1], floor) - floor
  const cy = Math.cos(spec.yaw ?? 0)
  const sy = Math.sin(spec.yaw ?? 0)
  const cl = Math.cos(spec.lean ?? 0)
  const sl = Math.sin(spec.lean ?? 0)
  return points.map(([x, y, z]) => {
    // Lean about z first, then turn about y.
    const lx = x * cl - y * sl
    const ly = x * sl + y * cl
    return [lx * cy + z * sy + spec.at[0], ly + spec.at[1], -lx * sy + z * cy + spec.at[2]] as Vec
  })
}

export function linear(hex: number): [number, number, number] {
  const f = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
  return [f(((hex >> 16) & 255) / 255), f(((hex >> 8) & 255) / 255), f((hex & 255) / 255)]
}

const GRANITE = linear(palette.granite)
const ROCK = linear(palette.rock)
const LICHENS = [linear(palette.lichenYellow), linear(palette.lichenYellow), linear(palette.lichenRust), linear(palette.lichenDark)]

/** Area-weighted mean normal per corner. The base is left out: never seen, its large area would bend every side face down. */
function smoothNormals(faces: Face[]): Map<string, Vec> {
  const key = (p: Vec) => `${p[0].toFixed(4)},${p[1].toFixed(4)},${p[2].toFixed(4)}`
  const sums = new Map<string, Vec>()
  for (const f of faces) {
    if (f.normal[1] < -0.95) continue
    let area = 0
    for (let k = 1; k + 1 < f.corners.length; k++) {
      const c = cross(sub(f.corners[k]!, f.corners[0]!), sub(f.corners[k + 1]!, f.corners[0]!))
      area += Math.hypot(c[0], c[1], c[2]) / 2
    }
    for (const p of f.corners) {
      const sum = sums.get(key(p)) ?? [0, 0, 0]
      sums.set(key(p), [sum[0] + f.normal[0] * area, sum[1] + f.normal[1] * area, sum[2] + f.normal[2] * area])
    }
  }
  return new Map([...sums].map(([k, v]) => [k, unit(v)]))
}

/** A smooth 3D value noise, -1 to 1, repeatable for a seed. */
function valueNoise(p: Vec, seed: number): number {
  const hash = (x: number, y: number, z: number) => {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ Math.imul(seed, 144665)
    h = Math.imul(h ^ (h >>> 13), 1274126177)
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296
  }
  const i = p.map(Math.floor) as Vec
  const f = p.map((v, k) => v - i[k]!) as Vec
  const w = f.map((t) => t * t * (3 - 2 * t))
  let total = 0
  for (let c = 0; c < 8; c++) {
    const dx = c & 1
    const dy = (c >> 1) & 1
    const dz = (c >> 2) & 1
    total += hash(i[0] + dx, i[1] + dy, i[2] + dz) * (dx ? w[0]! : 1 - w[0]!) * (dy ? w[1]! : 1 - w[1]!) * (dz ? w[2]! : 1 - w[2]!)
  }
  return total * 2 - 1
}

const key = (p: Vec) => `${p[0].toFixed(4)},${p[1].toFixed(4)},${p[2].toFixed(4)}`

/**
 * Splits every face into triangles and moves each corner along the smooth
 * surface normal by a noise of its position, so the flat fracture faces
 * tilt a little against each other and the rock loses its cut-crystal
 * look. A corner shared by faces moves once, so the rock stays closed;
 * the base under the ground stays flat. Corners only, not new points, as
 * rocks are many and every triangle is drawn again in each shadow cascade.
 */
function weather(faces: Face[], seed: number, size: number, top: number, amount: number): (Face & { origin: number })[] {
  const tris: Vec[][] = []
  const origins: number[] = []
  for (const [origin, f] of faces.entries()) {
    for (let k = 1; k + 1 < f.corners.length; k++) {
      tris.push([f.corners[0]!, f.corners[k]!, f.corners[k + 1]!])
      origins.push(origin)
    }
  }
  const normals = smoothNormals(faces)
  const moved = new Map<string, Vec>()
  const move = (p: Vec): Vec => {
    const k = key(p)
    const done = moved.get(k)
    if (done) return done
    const n = normals.get(k) ?? [0, 1, 0]
    const q: Vec = [p[0] / size, p[1] / size, p[2] / size]
    const d = (valueNoise([q[0] * 2.2, q[1] * 2.2, q[2] * 2.2], seed) * 0.7 + valueNoise([q[0] * 5.1, q[1] * 5.1, q[2] * 5.1], seed + 7) * 0.3) * amount * size
    const keep = Math.min(1, p[1] / Math.max(top * 0.12, 1e-3))
    const out: Vec = [p[0] + n[0] * d * keep, p[1] + n[1] * d * keep, p[2] + n[2] * d * keep]
    moved.set(k, out)
    return out
  }
  return tris.map((corners, k) => {
    const c = corners.map(move)
    return { normal: unit(cross(sub(c[1]!, c[0]!), sub(c[2]!, c[0]!))), corners: c, origin: origins[k]! }
  }).filter((f) => Number.isFinite(f.normal[0]) && Math.hypot(...f.normal) > 0.5)
}

/** Metres of weathering relief per metre of rock. */
const WEATHERING = 0.045
/** How far every corner's normal bends toward the smooth surface, so weathered edges read round. */
const EDGE_SOFT = 0.4

/** @param soft 0 for flat facets; up to 1 bends each corner's normal toward the smooth surface. */
function build(name: string, seed: number, parts: HullSpec[], pale = [0.35, 0.85], lichenShare = 0.55, soft = 0): RockShape {
  const rand = random(seed * 7919 + 13)
  const hulls = parts.flatMap((part) => hull(hullPoints(part)))
  let top = 0
  let hx = 0
  let hz = 0
  for (const f of hulls) {
    for (const p of f.corners) {
      top = Math.max(top, p[1])
      hx = Math.max(hx, Math.abs(p[0]))
      hz = Math.max(hz, Math.abs(p[2]))
    }
  }
  // Faces under the ground are never seen.
  const seen = hulls.filter((f) => !(f.normal[1] < -0.95 && f.corners.every((p) => p[1] < top * 0.02)))
  const faces = weather(seen, seed, Math.max(hx, hz, top), top, WEATHERING)
  const bend = Math.max(soft, EDGE_SOFT)
  const smooth = smoothNormals(faces)
  const position: number[] = []
  const normal: number[] = []
  const color: number[] = []
  // Each fracture face of the hull keeps one tone; its weathered pieces share it.
  const tones = seen.map(() => {
    const share = pale[0]! + rand() * (pale[1]! - pale[0]!)
    const warm = (rand() - 0.5) * 0.08
    const lichen = rand() < lichenShare ? LICHENS[Math.floor(rand() * LICHENS.length)]! : null
    return { share, warm, lichen, amount: 0.15 + rand() * 0.2 }
  })
  faces.forEach((f) => {
    const t = tones[f.origin]!
    let c: Vec = [
      (GRANITE[0] * t.share + ROCK[0] * (1 - t.share)) * (1 + t.warm),
      GRANITE[1] * t.share + ROCK[1] * (1 - t.share),
      (GRANITE[2] * t.share + ROCK[2] * (1 - t.share)) * (1 - t.warm),
    ]
    // A faint tint of the face's lichen; the patches themselves are drawn per pixel.
    const up = f.normal[1]
    if (t.lichen && up > 0.5) {
      const amount = t.amount * Math.min(1, (up - 0.5) * 3)
      c = [c[0] + (t.lichen[0] - c[0]) * amount, c[1] + (t.lichen[1] - c[1]) * amount, c[2] + (t.lichen[2] - c[2]) * amount]
    }
    for (const p of f.corners) {
      position.push(p[0], p[1], p[2])
      const s = smooth.get(key(p))
      const n = f.normal
      const soft = s ? unit([n[0] * (1 - bend) + s[0] * bend, n[1] * (1 - bend) + s[1] * bend, n[2] * (1 - bend) + s[2] * bend]) : n
      // A sliver of a weathered face can lie across the smooth surface; its corners keep its own side.
      const m = dot(soft, n) > 0.2 ? soft : n
      normal.push(m[0], m[1], m[2])
      // Earth and damp darken the foot of the rock, which also seats it
      // in the ground instead of standing on it.
      const foot = 0.74 + 0.26 * Math.min(1, p[1] / (top * 0.3))
      color.push(c[0] * foot, c[1] * foot, c[2] * foot)
    }
  })
  return {
    name,
    position: new Float32Array(position),
    normal: new Float32Array(normal),
    color: new Float32Array(color),
    triangles: position.length / 9,
    halfX: hx,
    halfZ: hz,
    height: top,
  }
}

const X: Vec = [1, 0, 0]
const Z: Vec = [0, 0, 1]

function boulders(): RockShape[] {
  return [
    build('boulder-round', 1, [{
      seed: 11, count: 18, axes: [0.85, 0.62, 0.72], lumps: 0.22, base: 0.35, at: [0, 0, 0],
      cuts: [[[0.3, 0.9, 0.2], 0.78], [[-0.9, 0.1, 0.4], 0.8]],
    }]),
    build('boulder-block', 2, [{
      seed: 21, count: 16, axes: [0.9, 0.6, 0.7], lumps: 0.12, base: 0.3, at: [0, 0, 0],
      cuts: [[[0.1, 1, -0.2], 0.7], [X, 0.72], [[-1, 0.1, 0.2], 0.75], [Z, 0.7], [[0.2, 0.2, -1], 0.78]],
    }]),
    build('boulder-split', 3, [
      {
        seed: 31, count: 14, axes: [0.45, 0.62, 0.72], lumps: 0.15, base: 0.3, at: [-0.44, 0, 0], lean: 0.12,
        cuts: [[[1, 0, 0.1], 0.55], [[-0.4, 0.9, 0], 0.8]],
      },
      {
        seed: 32, count: 14, axes: [0.42, 0.55, 0.7], lumps: 0.15, base: 0.3, at: [0.44, 0, 0.05], lean: -0.1,
        cuts: [[[-1, 0, -0.1], 0.55], [[0.5, 0.9, 0.2], 0.78]],
      },
    ]),
    build('boulder-slab', 4, [{
      seed: 41, count: 18, axes: [0.95, 0.4, 0.8], lumps: 0.18, base: 0.2, at: [0, 0, 0],
      cuts: [[[0.15, 1, 0.1], 0.62], [[-1, 0.3, 0.2], 0.8], [[0.3, 0.2, 1], 0.82]],
    }]),
    build('boulder-stack', 5, [
      {
        seed: 51, count: 16, axes: [0.85, 0.45, 0.72], lumps: 0.12, base: 0.3, at: [0, 0, 0],
        cuts: [[[0, 1, 0.1], 0.7], [[0.9, 0.2, -0.3], 0.8]],
      },
      {
        seed: 52, count: 14, axes: [0.5, 0.38, 0.45], lumps: 0.15, base: 0.2, at: [0.15, 0.52, -0.05], yaw: 0.7, lean: 0.15,
        cuts: [[[-0.2, 1, 0.3], 0.7], [X, 0.75]],
      },
    ]),
    // A block with one steep fresh face, split off a cliff.
    build('boulder-wedge', 12, [{
      seed: 121, count: 16, axes: [0.9, 0.62, 0.68], lumps: 0.1, base: 0.3, at: [0, 0, 0],
      cuts: [[[0.2, 0.35, 1], 0.5], [[-0.6, 1, 0], 0.66], [[-1, 0, 0.2], 0.78], [[0.4, 0.1, -1], 0.8]],
    }], [0.3, 0.7]),
    build('boulder-table', 13, [{
      seed: 131, count: 18, axes: [1, 0.52, 0.85], lumps: 0.1, base: 0.25, at: [0, 0, 0],
      cuts: [[[0.05, 1, 0.08], 0.58], [X, 0.8], [[-1, 0.1, 0], 0.76], [Z, 0.8], [[0.1, 0, -1], 0.74]],
    }], [0.45, 0.9], 0.7),
    // A tall erratic, left by the ice, weathered round.
    build('boulder-erratic', 14, [{
      seed: 141, count: 22, axes: [0.62, 0.9, 0.55], lumps: 0.24, base: 0.3, at: [0, 0, 0],
      cuts: [[[0.4, 1, 0.2], 0.86], [[-1, 0.2, 0.3], 0.84]],
    }], [0.4, 0.8], 0.6, 0.5),
    // Water-worn: no fresh faces left.
    build('boulder-cobble', 15, [{
      seed: 151, count: 24, axes: [0.82, 0.5, 0.62], lumps: 0.1, base: 0.25, at: [0, 0, 0],
      cuts: [[[0, 1, 0.1], 0.9]],
    }], [0.5, 0.95], 0.35, 0.8),
    // One block split by frost into three, the gaps a hand wide.
    build('boulder-cracked', 16, [
      {
        seed: 161, count: 12, axes: [0.42, 0.6, 0.72], lumps: 0.1, base: 0.3, at: [-0.5, 0, 0],
        cuts: [[X, 0.6], [[0, 1, 0.1], 0.74], [[-1, 0.2, 0], 0.8]],
      },
      {
        seed: 162, count: 10, axes: [0.3, 0.6, 0.7], lumps: 0.08, base: 0.3, at: [0.04, 0, 0.02],
        cuts: [[X, 0.62], [[-1, 0, 0], 0.62], [[0.1, 1, 0], 0.72]],
      },
      {
        seed: 163, count: 12, axes: [0.4, 0.55, 0.66], lumps: 0.1, base: 0.3, at: [0.54, 0, -0.03], lean: -0.08,
        cuts: [[[-1, 0, 0], 0.6], [[0.3, 1, 0.1], 0.72], [X, 0.8]],
      },
    ], [0.35, 0.8]),
    // A big stone with a smaller one fallen against it.
    build('boulder-pair', 17, [
      {
        seed: 171, count: 16, axes: [0.72, 0.6, 0.66], lumps: 0.16, base: 0.3, at: [-0.25, 0, 0],
        cuts: [[[0.2, 1, 0], 0.76], [[1, 0.1, 0.2], 0.78]],
      },
      {
        seed: 172, count: 12, axes: [0.34, 0.36, 0.4], lumps: 0.15, base: 0.2, at: [0.62, 0, 0.18], yaw: 0.9, lean: -0.3,
        cuts: [[[0.1, 1, 0.3], 0.74], [[-1, 0, 0], 0.7]],
      },
    ], [0.3, 0.85]),
    // A thin upright flake, bedded in the ground on edge.
    build('boulder-flake', 18, [{
      seed: 181, count: 16, axes: [0.85, 0.72, 0.3], lumps: 0.14, base: 0.3, at: [0, 0, 0], lean: 0.12,
      cuts: [[Z, 0.72], [[0, 0.1, -1], 0.72], [[0.3, 1, 0], 0.8], [[-1, 0.4, 0], 0.82]],
    }], [0.25, 0.7], 0.6),
  ]
}

const WHALEBACK_PALE = [0.6, 0.95]
const WHALEBACK_LICHEN = 0.35
const WHALEBACK_SOFT = 0.6

function whalebacks(): RockShape[] {
  return [
    build('whaleback-dome', 9, [{
      seed: 91, count: 30, axes: [5, 2.1, 3.3], lumps: 0.08, base: 0.05, at: [0, 0, 0],
      cuts: [[[1, 0.45, 0], 0.82], [[0, 1, 0.1], 0.92]],
    }], WHALEBACK_PALE, WHALEBACK_LICHEN, WHALEBACK_SOFT),
    build('whaleback-twin', 10, [
      {
        seed: 101, count: 26, axes: [3.4, 2, 2.9], lumps: 0.08, base: 0.05, at: [-1.6, 0, -0.2],
        cuts: [[[-1, 0.4, 0], 0.85]],
      },
      {
        seed: 102, count: 22, axes: [2.8, 1.5, 2.3], lumps: 0.1, base: 0.05, at: [2.3, 0, 0.5], yaw: 0.3,
        cuts: [[[1, 0.5, 0.1], 0.8]],
      },
    ], WHALEBACK_PALE, WHALEBACK_LICHEN, WHALEBACK_SOFT),
    build('whaleback-long', 11, [
      {
        seed: 111, count: 30, axes: [5.2, 1.5, 2.4], lumps: 0.1, base: 0.08, at: [-0.3, 0, 0],
        cuts: [[[1, 0.3, 0.1], 0.78]],
      },
      {
        seed: 112, count: 16, axes: [1.9, 1.2, 1.5], lumps: 0.12, base: 0.1, at: [1.2, 0.5, -0.3], yaw: 0.6,
        cuts: [[[0.2, 1, 0], 0.85]],
      },
    ], WHALEBACK_PALE, WHALEBACK_LICHEN, WHALEBACK_SOFT),
  ]
}

/**
 * Scree stones, about 1 m across at scale 1 and few faces each, since
 * thousands lie within reach. Every one is a slab or a block lying on a
 * broad face, with a flat top, never taller than half its width. Pebbles
 * first: drawn under 0.3 m, they cast no shadow. Then the stones: platy
 * gneiss, blocks and split wedges off the cliff above.
 */
function stones(): RockShape[] {
  const top: Vec = [0.05, 1, 0.08]
  return [
    build('pebble-slab', 201, [{
      seed: 2011, count: 10, axes: [0.5, 0.24, 0.42], lumps: 0.12, base: 0.3, at: [0, 0, 0],
      cuts: [[top, 0.6], [[-1, 0.2, 0.3], 0.78]],
    }], [0.4, 0.8], 0),
    build('pebble-flat', 202, [{
      seed: 2021, count: 10, axes: [0.5, 0.2, 0.4], lumps: 0.1, base: 0.25, at: [0, 0, 0],
      cuts: [[top, 0.7]],
    }], [0.45, 0.85], 0),
    build('pebble-cobble', 203, [{
      seed: 2031, count: 10, axes: [0.48, 0.28, 0.4], lumps: 0.08, base: 0.3, at: [0, 0, 0],
      cuts: [[top, 0.8]],
    }], [0.5, 0.9], 0, 0.5),
    build('pebble-chip', 204, [{
      seed: 2041, count: 10, axes: [0.5, 0.24, 0.34], lumps: 0.14, base: 0.3, at: [0, 0, 0],
      cuts: [[top, 0.62], [[1, 0.3, 0], 0.72], [[0.2, 0.3, 1], 0.7]],
    }], [0.35, 0.75], 0),
    build('stone-block', 205, [{
      seed: 2051, count: 12, axes: [0.5, 0.36, 0.42], lumps: 0.08, base: 0.3, at: [0, 0, 0],
      cuts: [[top, 0.66], [X, 0.78], [[-1, 0, 0.2], 0.76], [Z, 0.78]],
    }], [0.4, 0.85], 0.1),
    build('stone-slab', 206, [{
      seed: 2061, count: 12, axes: [0.5, 0.2, 0.42], lumps: 0.1, base: 0.2, at: [0, 0, 0],
      cuts: [[top, 0.72], [X, 0.84], [[-0.3, 0.1, -1], 0.82]],
    }], [0.4, 0.85], 0.15),
    build('stone-wedge', 207, [{
      seed: 2071, count: 12, axes: [0.5, 0.34, 0.4], lumps: 0.1, base: 0.3, at: [0, 0, 0],
      cuts: [[[0.1, 1, 0.35], 0.6], [[-1, 0.2, 0], 0.8], [[0.3, 0.1, -1], 0.8]],
    }], [0.3, 0.75], 0.1),
    build('stone-plate', 208, [{
      seed: 2081, count: 12, axes: [0.5, 0.28, 0.46], lumps: 0.12, base: 0.25, at: [0, 0, 0],
      cuts: [[top, 0.66], [[0.7, 0.2, 0.7], 0.8], [[-0.7, 0.2, -0.5], 0.82]],
    }], [0.4, 0.85], 0.1),
  ]
}

let shapes: RockShape[] | null = null

/** Built on first use and kept: boulders, whalebacks, then stones. */
export function rockShapes(): RockShape[] {
  if (!shapes) shapes = [...boulders(), ...whalebacks(), ...stones()]
  return shapes
}

export const BOULDER_MODELS = 12
export const WHALEBACK_MODELS = 3
export const FIRST_WHALEBACK = BOULDER_MODELS
export const PEBBLE_MODELS = 4
export const STONE_MODELS = 8
export const FIRST_STONE = BOULDER_MODELS + WHALEBACK_MODELS
/** The first stone model that casts a shadow: the pebbles before it are drawn under 0.3 m. */
export const FIRST_CASTING_STONE = FIRST_STONE + PEBBLE_MODELS
export const ROCK_MODELS = FIRST_STONE + STONE_MODELS
