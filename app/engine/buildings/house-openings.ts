/**
 * Windows, doors and belfry openings cut into a wall face: the frame round
 * the hole, the wall that fills the corners round an arch, the reveal into
 * the wall's thickness, and at the back the glass with its sash and bars, a
 * door leaf, closed shutters or the dark of a belfry. Open shutters, iron
 * grilles and timber lintels sit on the wall in front.
 */
import { FaceFrame, glassCode, SURF, type HouseKit, type Rect, type RGB, type UV, type V3 } from './house-kit'

export type Shape = 'rect' | 'arch' | 'round' | 'pointed'
export type FrameKind = 'none' | 'paint' | 'stone' | 'timber'
export type Back = 'glass' | 'wood' | 'void' | 'shutters'

export interface Opening {
  /** The opening in the wall face, metres along and up the face; an arch's head and a round window lie inside it. */
  a0: number
  a1: number
  v0: number
  v1: number
  shape: Shape
  /** A door: its frame stops at the floor. */
  door: boolean
  /** Metres from the wall face to the back. */
  depth: number
  /** Metres the back is narrower than the opening at each side and the top. */
  splay: number
  /** Metres the back's bottom stands above the opening's. */
  sill: number
  frame: FrameKind
  /** Width of the frame round the hole, metres; 0 for none. */
  band: number
  back: Back
  lit: boolean
  shutters: boolean
  grille: boolean
  lintel: boolean
  bars: boolean
  revealKind: number
  colors: { wall: RGB; frame: RGB; reveal: RGB; back: RGB; sash: RGB; shutter: RGB }
}

const ARCH_STEPS = 8
const ROUND_STEPS = 16
const SASH = 0.06
const BAR = 0.025
/** Metres the sash reaches past the reveal's back outline, hidden in the reveal. */
const SASH_TUCK = 0.03
/** Stone frames stand this far proud of the wall, metres. */
const PROUD = 0.04
const SHUTTER_FRONT = 0.045
const SHUTTER_BACK = 0.012

/** The wall hole an opening needs: the opening and its frame band. */
export function holeOf(o: Opening): Rect {
  return { a0: o.a0 - o.band, a1: o.a1 + o.band, v0: o.door ? o.v0 : o.v0 - o.band, v1: o.v1 + o.band }
}

/** Wall space the open shutters cover beside the hole; null without shutters. */
export function shutterSpan(o: Opening): Rect | null {
  if (!o.shutters) return null
  const leaf = (o.a1 - o.a0) / 2 + 0.02
  const hole = holeOf(o)
  return { a0: hole.a0 - leaf, a1: hole.a1 + leaf, v0: o.v0 - 0.02, v1: o.v1 + 0.02 }
}

interface Outline {
  points: UV[]
  /** Per point, the way its frame band grows outward. */
  grow: UV[]
  /** Per point, the centre its spandrel ray leaves from. */
  centres: UV[]
}

/** The opening's outline counter-clockwise from its bottom left, shrunk by `inset` at the sides and top and raised by `rise` at the bottom. */
function outline(o: Opening, inset: number, rise: number): Outline {
  const points: UV[] = []
  const grow: UV[] = []
  const centres: UV[] = []
  const ac = (o.a0 + o.a1) / 2
  const r = (o.a1 - o.a0) / 2
  if (o.shape === 'round') {
    const vc = (o.v0 + o.v1) / 2
    for (let k = 0; k < ROUND_STEPS; k++) {
      const t = (k / ROUND_STEPS) * Math.PI * 2 - Math.PI * 0.75
      points.push([ac + Math.cos(t) * (r - inset), vc + Math.sin(t) * (r - inset)])
      grow.push([Math.cos(t), Math.sin(t)])
      centres.push([ac, vc])
    }
    return { points, grow, centres }
  }
  const bottom = o.v0 + rise
  const low = o.door ? 0 : -1
  if (o.shape === 'rect') {
    const vc = (o.v0 + o.v1) / 2
    points.push([o.a0 + inset, bottom], [o.a1 - inset, bottom], [o.a1 - inset, o.v1 - inset], [o.a0 + inset, o.v1 - inset])
    grow.push([-1, low], [1, low], [1, 1], [-1, 1])
    for (let k = 0; k < 4; k++) centres.push([ac, vc])
    return { points, grow, centres }
  }
  if (o.shape === 'pointed') {
    // An equilateral Gothic arch: each side an arc centred on the opposite jamb.
    const w = o.a1 - o.a0
    const spring = o.v1 - w * Math.sin(Math.PI / 3)
    points.push([o.a0 + inset, bottom], [o.a1 - inset, bottom])
    grow.push([-1, low], [1, low])
    centres.push([ac, spring], [ac, spring])
    for (let k = 0; k <= ARCH_STEPS; k++) {
      const left = k > ARCH_STEPS / 2
      const t = ((left ? ARCH_STEPS - k : k) / ARCH_STEPS) * (Math.PI / 3) * 2
      const cx = left ? o.a1 : o.a0
      const dir = left ? -1 : 1
      points.push([cx + dir * Math.cos(t) * (w - inset), spring + Math.sin(t) * (w - inset)])
      grow.push([dir * Math.cos(t), Math.sin(t)])
      centres.push([cx, spring])
    }
    return { points, grow, centres }
  }
  const spring = o.v1 - r
  points.push([o.a0 + inset, bottom], [o.a1 - inset, bottom])
  grow.push([-1, low], [1, low])
  centres.push([ac, spring], [ac, spring])
  for (let k = 0; k <= ARCH_STEPS; k++) {
    const t = (k / ARCH_STEPS) * Math.PI
    points.push([ac + Math.cos(t) * (r - inset), spring + Math.sin(t) * (r - inset)])
    grow.push([Math.cos(t), Math.sin(t)])
    centres.push([ac, spring])
  }
  return { points, grow, centres }
}

/** Where a ray from `c` through `q` meets the rectangle's edge. */
function toEdge(c: UV, q: UV, rect: Rect): UV {
  const dx = q[0] - c[0]
  const dy = q[1] - c[1]
  let t = Infinity
  if (dx > 1e-9) t = Math.min(t, (rect.a1 - c[0]) / dx)
  if (dx < -1e-9) t = Math.min(t, (rect.a0 - c[0]) / dx)
  if (dy > 1e-9) t = Math.min(t, (rect.v1 - c[1]) / dy)
  if (dy < -1e-9) t = Math.min(t, (rect.v0 - c[1]) / dy)
  if (!Number.isFinite(t)) return q
  return [c[0] + dx * t, c[1] + dy * t]
}

function same(p: UV, q: UV): boolean {
  return Math.abs(p[0] - q[0]) < 1e-5 && Math.abs(p[1] - q[1]) < 1e-5
}

/** A box on the wall face, its back against the wall: from `front` to `back` metres out. */
export function wallBox(kit: HouseKit, face: FaceFrame, r: Rect, front: number, back: number, rgb: RGB, kind: number): void {
  const n = face.normal
  const p = (a: number, v: number, out: number) => face.at(a, v, -out)
  kit.poly([p(r.a0, r.v0, front), p(r.a1, r.v0, front), p(r.a1, r.v1, front), p(r.a0, r.v1, front)], n, rgb, kind, [[r.a0, r.v0], [r.a1, r.v0], [r.a1, r.v1], [r.a0, r.v1]])
  const up: V3 = [0, 1, 0]
  const down: V3 = [0, -1, 0]
  const left: V3 = [-face.ax, 0, -face.az]
  const right: V3 = [face.ax, 0, face.az]
  kit.poly([p(r.a0, r.v1, back), p(r.a1, r.v1, back), p(r.a1, r.v1, front), p(r.a0, r.v1, front)], up, rgb, kind, [[r.a0, back], [r.a1, back], [r.a1, front], [r.a0, front]])
  kit.poly([p(r.a0, r.v0, back), p(r.a1, r.v0, back), p(r.a1, r.v0, front), p(r.a0, r.v0, front)], down, rgb, kind, [[r.a0, back], [r.a1, back], [r.a1, front], [r.a0, front]])
  kit.poly([p(r.a0, r.v0, back), p(r.a0, r.v1, back), p(r.a0, r.v1, front), p(r.a0, r.v0, front)], left, rgb, kind, [[back, r.v0], [back, r.v1], [front, r.v1], [front, r.v0]])
  kit.poly([p(r.a1, r.v0, back), p(r.a1, r.v1, back), p(r.a1, r.v1, front), p(r.a1, r.v0, front)], right, rgb, kind, [[back, r.v0], [back, r.v1], [front, r.v1], [front, r.v0]])
}

export function drawOpening(kit: HouseKit, face: FaceFrame, o: Opening): void {
  const n = face.normal
  const hole = holeOf(o)
  const outer = outline(o, 0, 0)
  const count = outer.points.length
  const proud = o.frame === 'stone' ? PROUD : 0
  const ring = outer.points.map((p, k) => [p[0] + outer.grow[k]![0] * o.band, p[1] + outer.grow[k]![1] * o.band] as UV)
  const edge = ring.map((q, k) => toEdge(outer.centres[k]!, q, hole))
  const at = (p: UV, depth: number) => face.at(p[0], p[1], depth)
  const ac = (o.a0 + o.a1) / 2
  const mid = (o.v0 + o.v1) / 2

  // Corners of wall round an arch or a round window.
  for (let k = 0; k < count; k++) {
    const j = (k + 1) % count
    if (same(ring[k]!, edge[k]!) && same(ring[j]!, edge[j]!)) continue
    const quad = [ring[k]!, ring[j]!, edge[j]!, edge[k]!]
    kit.poly(quad.map((p) => at(p, 0)), n, o.colors.wall, o.revealKind === SURF.rubble ? SURF.rubble : SURF.plaster, quad, face.length)
  }
  // The frame band, flush or proud.
  if (o.band > 0) {
    const kind = o.frame === 'paint' ? SURF.paintFrame : o.frame === 'stone' ? SURF.dressed : SURF.wood
    let perimeter = 0
    for (let k = 0; k < count; k++) {
      const j = (k + 1) % count
      const step = Math.hypot(outer.points[j]![0] - outer.points[k]![0], outer.points[j]![1] - outer.points[k]![1])
      const uv: UV[] =
        kind === SURF.paintFrame
          ? [[0, perimeter], [0, perimeter + step], [1, perimeter + step], [1, perimeter]]
          : [outer.points[k]!, outer.points[j]!, ring[j]!, ring[k]!]
      kit.poly([at(outer.points[k]!, -proud), at(outer.points[j]!, -proud), at(ring[j]!, -proud), at(ring[k]!, -proud)], n, o.colors.frame, kind, uv)
      if (proud > 0) {
        const side = [ring[k]!, ring[j]!]
        const centre = face.at(ac, mid, 0)
        // Bevelled out to the wall at 45 degrees: a square side seen edge-on is a dark sliver under a pixel, which shimmers.
        const foot = (q: UV, i: number): UV => [q[0] + outer.grow[i]![0] * proud, q[1] + outer.grow[i]![1] * proud]
        const a = at(foot(side[0]!, k), 0)
        const b = at(foot(side[1]!, j), 0)
        const away: V3 = [(a[0] + b[0]) / 2 - centre[0], (a[1] + b[1]) / 2 - centre[1], (a[2] + b[2]) / 2 - centre[2]]
        kit.quad(a, b, at(side[1]!, -proud), at(side[0]!, -proud), o.colors.frame, kind, [[0, 0], [step, 0], [step, proud], [0, proud]], 0, away)
      }
      perimeter += step
    }
  }
  // The reveal through the wall's thickness.
  const back = outline(o, o.splay, o.sill)
  const centreBack = face.at(ac, (o.v0 + o.sill + o.v1 - o.splay) / 2, o.depth)
  for (let k = 0; k < count; k++) {
    const j = (k + 1) % count
    const a = at(outer.points[k]!, -proud)
    const b = at(outer.points[j]!, -proud)
    const c = at(back.points[j]!, o.depth)
    const d = at(back.points[k]!, o.depth)
    const middle: V3 = [(a[0] + b[0] + c[0] + d[0]) / 4, (a[1] + b[1] + c[1] + d[1]) / 4, (a[2] + b[2] + c[2] + d[2]) / 4]
    const toward: V3 = [centreBack[0] - middle[0] + n[0], centreBack[1] - middle[1], centreBack[2] - middle[2] + n[2]]
    const ka = outer.points[k]!
    const kb = outer.points[j]!
    kit.quad(a, b, c, d, o.colors.reveal, o.revealKind, [ka, kb, [kb[0], kb[1] - o.depth], [ka[0], ka[1] - o.depth]], face.length, toward)
  }
  drawBack(kit, face, o, back.points)
  if (o.shutters) drawShutters(kit, face, o, hole)
  if (o.grille) drawGrille(kit, face, o)
  if (o.lintel) wallBox(kit, face, { a0: hole.a0 - 0.18, a1: hole.a1 + 0.18, v0: hole.v1, v1: hole.v1 + 0.18 }, 0.04, 0, o.colors.frame, SURF.wood)
}

function drawBack(kit: HouseKit, face: FaceFrame, o: Opening, inner: readonly UV[]): void {
  const n = face.normal
  const at = (p: UV, depth: number) => face.at(p[0], p[1], depth)
  const bottom = Math.min(...inner.map((p) => p[1]))
  const ac = (o.a0 + o.a1) / 2
  const local = (p: UV): UV => [p[0] - ac, p[1] - bottom]
  if (o.back === 'wood' || o.back === 'void') {
    kit.poly(inner.map((p) => at(p, o.depth)), n, o.colors.back, o.back === 'wood' ? SURF.wood : SURF.void, inner.map(local))
    return
  }
  if (o.back === 'shutters') {
    kit.poly(inner.map((p) => at(p, o.depth - 0.06)), n, o.colors.shutter, SURF.shutter, inner.map(local))
    return
  }
  // Sash round the glass, a little in front of it.
  const cx = inner.reduce((s, p) => s + p[0], 0) / inner.length
  const cy = inner.reduce((s, p) => s + p[1], 0) / inner.length
  // Corners of a rectangle move by the same amount along both axes; other shapes move toward the centre.
  const inset = (amount: number) => inner.map((p) => {
    const dx = p[0] - cx
    const dy = p[1] - cy
    const l = Math.hypot(dx, dy) || 1
    const rect = o.shape === 'rect'
    return [p[0] - (rect ? Math.sign(dx) * amount : (dx / l) * amount), p[1] - (rect ? Math.sign(dy) * amount : (dy / l) * amount)] as UV
  })
  const glass = inset(SASH)
  // The sash stands in front of the back, where the splayed reveal is a little wider: tucked into the reveal, it leaves no sliver to sparkle.
  const tucked = inset(-SASH_TUCK)
  for (let k = 0; k < inner.length; k++) {
    const j = (k + 1) % inner.length
    kit.poly([at(tucked[k]!, o.depth - 0.02), at(tucked[j]!, o.depth - 0.02), at(glass[j]!, o.depth - 0.02), at(glass[k]!, o.depth - 0.02)], n, o.colors.sash, SURF.sash, [tucked[k]!, tucked[j]!, glass[j]!, glass[k]!])
  }
  const gw = Math.max(...glass.map((p) => p[0])) - Math.min(...glass.map((p) => p[0]))
  const gb = Math.min(...glass.map((p) => p[1]))
  const gh = Math.max(...glass.map((p) => p[1])) - gb
  kit.poly(glass.map((p) => at(p, o.depth)), n, o.colors.back, SURF.glass, glass.map((p) => [p[0] - ac, p[1] - gb] as UV), glassCode(gw, gh, o.lit))
  if (!o.bars || o.shape !== 'rect') return
  const g0 = Math.min(...glass.map((p) => p[0]))
  const transom = gb + gh * 0.62
  const bars: [number, number, number, number][] = [[ac - BAR, ac + BAR, gb, gb + gh], [g0, g0 + gw, transom - BAR, transom + BAR]]
  for (const [a0, a1, v0, v1] of bars) {
    kit.poly([face.at(a0, v0, o.depth - 0.03), face.at(a1, v0, o.depth - 0.03), face.at(a1, v1, o.depth - 0.03), face.at(a0, v1, o.depth - 0.03)], n, o.colors.sash, SURF.sash, [[a0, v0], [a1, v0], [a1, v1], [a0, v1]])
  }
}

function drawShutters(kit: HouseKit, face: FaceFrame, o: Opening, hole: Rect): void {
  const leaf = (o.a1 - o.a0) / 2 + 0.02
  const v0 = o.v0 - 0.02
  const v1 = o.v1 + 0.02
  wallBox(kit, face, { a0: hole.a0 - leaf, a1: hole.a0 - 0.01, v0, v1 }, SHUTTER_FRONT, SHUTTER_BACK, o.colors.shutter, SURF.shutter)
  wallBox(kit, face, { a0: hole.a1 + 0.01, a1: hole.a1 + leaf, v0, v1 }, SHUTTER_FRONT, SHUTTER_BACK, o.colors.shutter, SURF.shutter)
}

/** Wrought iron bars across the outer part of a ground-floor window. */
function drawGrille(kit: HouseKit, face: FaceFrame, o: Opening): void {
  const depth = Math.min(0.12, o.depth * 0.3)
  const share = depth / o.depth
  const a0 = o.a0 + o.splay * share
  const a1 = o.a1 - o.splay * share
  const v0 = o.v0 + o.sill * share
  const v1 = o.v1 - o.splay * share
  const iron = [0.05, 0.05, 0.055] as const
  const n = face.normal
  const bar = (b0: number, b1: number, c0: number, c1: number) =>
    kit.poly([face.at(b0, c0, depth), face.at(b1, c0, depth), face.at(b1, c1, depth), face.at(b0, c1, depth)], n, iron, SURF.iron, [[b0, c0], [b1, c0], [b1, c1], [b0, c1]])
  for (let k = 1; k <= 3; k++) {
    const a = a0 + ((a1 - a0) * k) / 4
    bar(a - 0.012, a + 0.012, v0, v1)
  }
  for (const t of [0.3, 0.7]) {
    const v = v0 + (v1 - v0) * t
    bar(a0, a1, v - 0.012, v + 0.012)
  }
}
