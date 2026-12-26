/**
 * The shapes the plant shader cuts its ribbons and cards to, one per
 * `PATTERN` in `foliage/plants/kit.ts`: needles and leaves as paint daubs
 * inside each spray's outline, grass blades and seed heads, and flower
 * heads. Each returns a cover from
 * 0 to 1 that the mask cuts at one half, from the ribbon's `u` (0 to 1
 * along it) and `v` (-1 to 1 across). `fill` (0 near, 1 far) fills the
 * fine gaps toward the outline, since a gap under a pixel would sparkle.
 */
import { Fn, If, abs, atan, clamp, cos, float, floor, fract, fwidth, length, max, mix, pow, select, sin, smoothstep, sqrt, vec2 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { PATTERN } from '../../../foliage/plants/kit'

type Float = Node<'float'>
type Vec2 = Node<'vec2'>

/** A repeatable 0 to 1 hash of a cell number. */
function cellHash(n: Float): Float {
  return fract(sin(n.mul(12.9898).add(4.1414)).mul(43758.5453))
}

/** Smoothly falls from 1 below `low` to 0 above `high` (`low < high` for valid WGSL smoothstep). */
function falloff(low: number | Float, high: number | Float, x: Float): Float {
  return float(1).sub(smoothstep(low, high, x))
}

/** Cover of an ellipse of half sizes `rx`, `ry` at `p`, soft over `soft` of its radius. */
function ellipse(p: Vec2, rx: number | Float, ry: number | Float, soft = 0.25): Float {
  const d = length(vec2(p.x.div(rx), p.y.div(ry)))
  return falloff(1 - soft, 1, d)
}

/** Smooth 1D value noise, 0 to 1, one random value per unit of `x`. */
function noise1(x: Float): Float {
  const i = floor(x)
  return mix(cellHash(i), cellHash(i.add(1)), smoothstep(0, 1, fract(x)))
}

/** `x`, `y` turned by `turn` radians and divided by `size`. */
function turned(x: Float, y: Float, turn: Float, size: Float | number = 1): Vec2 {
  const c = cos(turn)
  const s = sin(turn)
  return vec2(x.mul(c).add(y.mul(s)), y.mul(c).sub(x.mul(s))).div(size)
}

/**
 * Paint daubs: one short brush mark per cell of a jittered grid `count`
 * along and `lanes` across, longer than wide and laid along the spray, its
 * ends breaking into a few streaks where the bristles run dry. Two grids
 * half a cell apart overlap into a mass of marks with small gaps.
 */
function daubGrid(u: Float, v: Float, count: number, lanes: number, shift: number, long: number, wide: number): Float {
  const gu = u.mul(count).add(shift)
  const gv = v.mul(0.5).add(0.5).mul(lanes).add(shift)
  const cell = floor(gu).mul(7).add(floor(gv).mul(131)).add(shift * 57)
  const p = turned(fract(gu).sub(0.5), fract(gv).sub(0.5), cellHash(cell).sub(0.5).mul(0.9), cellHash(cell.add(3)).mul(0.25).add(0.8))
  const streaks = noise1(p.y.mul(18).add(cellHash(cell.add(5)).mul(9)))
  const reach = float(1).sub(smoothstep(0.55, 1, abs(p.x).div(long)).mul(streaks.mul(0.5)))
  return falloff(0.85, 1, length(vec2(p.x.div(long), p.y.div(wide))).div(reach)).mul(step1(cellHash(cell.add(9)).sub(0.08)))
}

/** Daubs filling `outline` (0 to 1), filling toward the plain outline far away, where their gaps would sparkle. */
function daubs(u: Float, v: Float, count: number, lanes: number, fill: Float, outline: Float, long = 0.46, wide = 0.3): Float {
  const marks = max(daubGrid(u, v, count, lanes, 0, long, wide), daubGrid(u, v, count, lanes, 0.5, long, wide))
  return mix(marks, float(1), max(fill, tooFine(u.mul(count))).mul(0.85)).mul(outline)
}

/** 0 while cells `x` counts are several pixels wide, to 1 once they shrink toward a pixel, when their gaps would sparkle. */
function tooFine(x: Float): Float {
  return smoothstep(0.25, 0.7, fwidth(x))
}

function step1(x: Float): Float {
  return smoothstep(-0.01, 0.01, x)
}

/**
 * Cover of `pattern` at `uv`. `fill` 0 draws every needle and gap; toward
 * 1 the shape fills to its plain outline.
 */
export const plantCover = Fn(([patternIn, uvIn, fillIn]: [Float, Vec2, Float]) => {
  const pattern = float(patternIn).toVar()
  const u = float(uvIn.x).toVar()
  const v = float(uvIn.y).toVar()
  const fill = float(fillIn).toVar()
  const n = abs(v).toVar()
  const cover = float(1).toVar()

  If(pattern.lessThan(PATTERN.larch - 0.5), () => {
    // Spruce: daubs inside a lobed outline that rounds off at the tip.
    const side = select(v.greaterThan(0), float(0), float(1))
    const tail = u.sub(0.65).div(0.35)
    const end = select(u.lessThan(0.65), float(1), sqrt(max(float(1).sub(tail.mul(tail)), 0)))
    const outline = float(0.95).sub(u.mul(0.2)).mul(end).mul(noise1(u.mul(6).add(side.mul(13))).mul(0.38).add(0.62))
    cover.assign(daubs(u, v, 7, 3, fill, falloff(outline.sub(0.08), outline, n)))
  }).ElseIf(pattern.lessThan(PATTERN.pine - 0.5), () => {
    // Larch: soft round daubs in a cloud with a ragged edge.
    const side = select(v.greaterThan(0), float(0), float(1))
    const outline = falloff(0.85, 1, length(vec2(u.sub(0.5).mul(2), n)).add(noise1(u.mul(5).add(side.mul(7))).mul(0.2)).sub(0.1))
    cover.assign(daubs(u, v, 6, 4, fill, outline, 0.4, 0.34))
  }).ElseIf(pattern.lessThan(PATTERN.leaf - 0.5), () => {
    // Pine: long daubs fanning from the twig's end, the brush rounded at its tip.
    const angle = atan(v.mul(0.55), u.add(0.06))
    const along = length(vec2(u.add(0.06), v.mul(0.55)))
    const outline = falloff(0.7, 0.9, along.div(max(float(1).sub(abs(angle).mul(0.4)), 0.2)))
    cover.assign(daubs(u, v, 5, 3, fill, outline, 0.48, 0.22))
  }).ElseIf(pattern.lessThan(PATTERN.leaf + 0.5), () => {
    cover.assign(daubs(u, v, 8, 3, fill, falloff(0.8, 0.95, n)))
  }).ElseIf(pattern.lessThan(PATTERN.blade - 0.5), () => {
    // Alder, alpine rose, juniper and willow: daubs along the shoot, the rose's and juniper's narrower.
    const narrow = select(pattern.lessThan(PATTERN.rose + 0.5).and(pattern.greaterThan(PATTERN.rose - 0.5)).or(pattern.greaterThan(PATTERN.juniper - 0.5).and(pattern.lessThan(PATTERN.juniper + 0.5))), float(0.75), float(0.95))
    cover.assign(daubs(u, v, 8, 3, fill, falloff(narrow.sub(0.15), narrow, n)))
  }).ElseIf(pattern.lessThan(PATTERN.seed - 0.5), () => {
    // A grass blade: full width, tapering to its point.
    const width = pow(float(1).sub(u), 0.7).mul(1.05)
    cover.assign(falloff(width.sub(0.12), width, n))
  }).ElseIf(pattern.lessThan(PATTERN.ray - 0.5), () => {
    // A seed head along the card's height: spikelets on a slim spike or a loose panicle.
    const t = v.mul(0.5).add(0.5)
    const x = abs(u.sub(0.5)).mul(2)
    const width = pow(sin(t.mul(Math.PI)), 0.6).mul(0.55).mul(sin(t.mul(34)).mul(0.25).add(0.85))
    cover.assign(falloff(width.sub(0.15), width, x))
  }).ElseIf(pattern.lessThan(PATTERN.bell - 0.5), () => {
    // Ray flower: petals round a disc.
    const p = vec2(u.sub(0.5).mul(2), v)
    const r = length(p)
    const petals = abs(cos(atan(p.y, p.x).mul(6.5))).mul(0.3).add(0.62)
    cover.assign(falloff(petals.sub(0.1), petals, r))
  }).ElseIf(pattern.lessThan(PATTERN.spike - 0.5), () => {
    // A bell seen from the side, flaring to five lobes at its mouth.
    const t = v.mul(0.5).add(0.5)
    const x = abs(u.sub(0.5)).mul(2)
    const lobes = abs(sin(x.mul(7.8))).mul(0.12).mul(falloff(0.1, 0.35, t))
    const width = float(0.45).add(float(1).sub(t).mul(0.5)).add(lobes).mul(falloff(0.85, 1, t))
    cover.assign(falloff(width.sub(0.1), width, x).mul(step1(t.sub(0.04))))
  }).ElseIf(pattern.lessThan(PATTERN.umbel - 0.5), () => {
    // A dense spike or head of florets.
    const p = vec2(u.sub(0.5).mul(2), v)
    const bumps = sin(p.x.mul(19)).mul(sin(p.y.mul(17))).mul(0.08)
    cover.assign(ellipse(p, float(0.62).add(bumps), float(0.95).add(bumps), 0.2))
  }).ElseIf(pattern.lessThan(PATTERN.hang - 0.5), () => {
    // An umbel: a flat cap of small florets.
    const p = vec2(u.sub(0.5).mul(2), v)
    const cell = floor(p.mul(4))
    const dot_ = length(fract(p.mul(4)).sub(0.5))
    const floret = falloff(0.3, 0.5, dot_.add(cellHash(cell.x.add(cell.y.mul(7))).mul(0.1)))
    cover.assign(mix(floret, float(1), fill).mul(falloff(0.85, 1, length(p))))
  }).ElseIf(pattern.lessThan(PATTERN.clump - 0.5), () => {
    // Hanging branchlets: strands dropping from the branch, ragged at their ends.
    const t = v.mul(0.5).add(0.5)
    const strand = floor(u.mul(10))
    const x = fract(u.mul(10)).sub(0.5)
    const drop = cellHash(strand).mul(0.55).add(0.1)
    const width = float(0.34).add(sin(t.mul(40).add(strand)).mul(0.08))
    const hang = falloff(width.sub(0.12), width, abs(x)).mul(smoothstep(drop, drop.add(0.1), t))
    const top = smoothstep(0.8, 0.9, t)
    cover.assign(mix(max(hang, top), smoothstep(0.2, 0.4, t), fill.mul(0.8)))
  }).Else(() => {
    // A clump of broad leaves on a twig, as a few round daubs.
    const inside = falloff(0.9, 1, length(vec2(u.sub(0.5).mul(2), n)))
    const twig = falloff(0.02, 0.05, n).mul(step1(float(0.9).sub(u)))
    cover.assign(max(daubs(u, v, 3, 3, fill, inside, 0.42, 0.36), twig))
  })
  return clamp(cover, 0, 1)
})

/** 0 to 1: how far into a ray flower's central disc `uv` lies. */
export function flowerEye(uv: Vec2): Float {
  const r = length(vec2(uv.x.sub(0.5).mul(2), uv.y))
  return falloff(0.24, 0.34, r)
}

