/**
 * The parts every car body is built from, in the body frame: +z toward the
 * cab end, +y up, x to the right, origin on the centre line at the
 * underframe, metres. The section bands, the skin lofted along them with a
 * cab nose at either end, windows, doors, livery lines, lettering, lamps,
 * roof covers and underframe boxes. The car models in `cars.ts` and
 * `abe44.ts` assemble them.
 */
import { ShapeUtils, Vector2 } from 'three'
import { palette } from '../palette'
import { KIND, TrainMeshBuilder, type Kind, type WallOpening } from './builder'
import { DECALS, decalAspect, type DecalName } from './lettering'
import { coupler } from './running-gear'

/** Half the body width, in metres: the Allegra, the ABe 4/4 III and the coaches are 2.65 m wide. */
export const HALF_WIDTH = 1.325
/** Top of the roof, in the body frame, in metres: 3.57 m over the rail head. */
export const ROOF_TOP = 3.25
export const PANTOGRAPH_BASE = 3.2

export const COLOUR = {
  red: palette.rhbRed,
  roof: palette.coachRoof,
  dark: palette.bogie,
  frame: palette.trainFrame,
  glass: palette.coachWindow,
  door: palette.trainDoor,
  white: palette.liveryWhite,
  yellow: palette.liveryYellow,
  steel: palette.wheelSteel,
  lamp: palette.lampLens,
  tail: palette.tailLens,
  insulator: palette.insulator,
  grille: palette.trainGrille,
  grey: palette.liveryGrey,
}

export interface Band {
  points: readonly (readonly [number, number])[]
  hex: number
  kind: Kind
  zoneHex?: number
  zoneKind?: Kind
}

export const SECTION_BANDS: Band[] = [
  {
    points: [
      [1.2, 0.3],
      [1.29, 0.36],
      [1.325, 0.48],
      [1.325, 1.0],
      [1.325, 1.6],
      [1.325, 2.2],
      [1.315, 2.4],
      [1.29, 2.56],
      [1.25, 2.7],
    ],
    hex: COLOUR.red,
    kind: KIND.paint,
  },
  {
    points: [
      [1.25, 2.7],
      [1.18, 2.85],
      [1.07, 2.98],
      [0.9, 3.09],
      [0.66, 3.17],
      [0.4, 3.22],
      [0, 3.25],
    ],
    hex: COLOUR.roof,
    kind: KIND.paint,
  },
]

export const PANORAMA_BANDS: Band[] = [
  {
    points: [
      [1.2, 0.3],
      [1.29, 0.36],
      [1.325, 0.48],
      [1.325, 0.8],
      [1.325, 1.08],
    ],
    hex: COLOUR.red,
    kind: KIND.paint,
  },
  {
    points: [
      [1.325, 1.08],
      [1.315, 1.5],
      [1.285, 1.95],
      [1.225, 2.35],
      [1.13, 2.68],
      [0.99, 2.93],
      [0.8, 3.1],
    ],
    hex: COLOUR.red,
    kind: KIND.paint,
    zoneHex: COLOUR.glass,
    zoneKind: KIND.panorama,
  },
  {
    // Over the saloon's ceiling band the roof is solid, as wide as the band.
    points: [
      [0.8, 3.1],
      [0.56, 3.21],
      [0.34, 3.26],
      [0.17, 3.28],
      [0, 3.285],
    ],
    hex: COLOUR.roof,
    kind: KIND.paint,
  },
]

export function halfWidthAt(bands: readonly Band[], y: number): number {
  const points = bands.flatMap((b) => b.points)
  if (y <= points[0]![1]) return points[0]![0]
  for (let k = 0; k + 1 < points.length; k++) {
    const [x0, y0] = points[k]!
    const [x1, y1] = points[k + 1]!
    if (y >= y0 && y <= y1 && y1 > y0) return x0 + ((x1 - x0) * (y - y0)) / (y1 - y0)
  }
  return 0
}

/** The panorama coach's glazed band, outer section points (x, y), from the sill up to the roof. */
export const PANORAMA_GLASS_SECTION: readonly (readonly [number, number])[] = PANORAMA_BANDS[1]!.points

export function smoothCurve(keys: readonly (readonly [number, number])[]): (x: number) => number {
  return (x: number) => {
    if (x <= keys[0]![0]) return keys[0]![1]
    const last = keys[keys.length - 1]!
    if (x >= last[0]) return last[1]
    let k = 0
    while (x > keys[k + 1]![0]) k++
    const [x0, y0] = keys[k]!
    const [x1, y1] = keys[k + 1]!
    const m0 = k > 0 ? (y1 - keys[k - 1]![1]) / (x1 - keys[k - 1]![0]) : (y1 - y0) / (x1 - x0)
    const m1 = k + 2 < keys.length ? (keys[k + 2]![1] - y0) / (keys[k + 2]![0] - x0) : (y1 - y0) / (x1 - x0)
    const h = x1 - x0
    const t = (x - x0) / h
    const t2 = t * t
    const t3 = t2 * t
    return (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * h * m0 + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * h * m1
  }
}

/**
 * A cab nose: how far the front stands back from the body's end at each
 * height on the centre line (`setback`), how much more it curves back at
 * the outer edge (`corner`), and how long along z the nose is lofted.
 */
export interface NoseShape {
  setback: (y: number) => number
  corner: (y: number) => number
  length: number
}

/** The Allegra's windscreen rakes back about 24 degrees and wraps round the sides. */
const ALLEGRA_SETBACK = smoothCurve([
  [0.3, 0.16],
  [0.42, 0.06],
  [0.62, 0.015],
  [0.9, 0],
  [1.25, 0.03],
  [1.5, 0.12],
  [2.08, 0.37],
  [2.65, 0.62],
  [2.85, 0.82],
  [3.02, 1.08],
  [3.15, 1.4],
  [3.25, 1.85],
])
export const ALLEGRA_NOSE: NoseShape = {
  setback: ALLEGRA_SETBACK,
  corner: smoothCurve([
    [0.3, 0.62],
    [1.3, 0.68],
    [1.6, 0.92],
    [2.6, 1.0],
    [3.25, 0.4],
  ]),
  length: 2.5,
}

/** The ABe 4/4 III's front: upright, the windscreen leaning back a little, the roof and the vertical corners rounded. */
export const ABE_NOSE: NoseShape = {
  setback: smoothCurve([
    [0.3, 0.05],
    [0.62, 0],
    [1.4, 0],
    [2.45, 0.08],
    [2.75, 0.15],
    [3.02, 0.3],
    [3.25, 0.6],
  ]),
  corner: smoothCurve([
    [0.3, 0.14],
    [2.5, 0.16],
    [3.25, 0.3],
  ]),
  length: 0.8,
}

export const NOSE = ALLEGRA_NOSE.length

export function frontZ(end: number, x: number, y: number, nose: NoseShape = ALLEGRA_NOSE): number {
  const hw = Math.max(halfWidthAt(SECTION_BANDS, y), 1e-3)
  const t = Math.min(1, Math.abs(x) / hw)
  return end - nose.setback(y) - nose.corner(y) * t * t * (1.6 - 0.6 * t)
}

export function frontPoint(end: number, y: number, t: number, nose: NoseShape = ALLEGRA_NOSE): { p: [number, number, number]; n: [number, number, number] } {
  const x = t * halfWidthAt(SECTION_BANDS, y)
  const z = frontZ(end, x, y, nose)
  const e = 0.01
  const dzdx = (frontZ(end, x + e, y, nose) - frontZ(end, x - e, y, nose)) / (2 * e)
  const dzdy = (frontZ(end, x, y + e, nose) - frontZ(end, x, y - e, nose)) / (2 * e)
  // The surface z = f(x, y) faces +z: its normal is (-dz/dx, -dz/dy, 1).
  const l = Math.hypot(dzdx, dzdy, 1)
  return { p: [x, y, z], n: [-dzdx / l, -dzdy / l, 1 / l] }
}

export interface BodySpec {
  length: number
  bands: Band[]
  cab: boolean
  zone?: [number, number]
  detail: boolean
  /** The cab's nose shape, when `cab` is set. */
  nose?: NoseShape
  /** The -z end is left open, for a body built as two halves joined there. */
  rearOpen?: boolean
  /** Cut through both side walls where the panes are, so the saloon shows through them. Only with `detail`. */
  openings?: readonly WallOpening[]
}

/** `points` with a point added at each height in `ys` that falls inside a segment, x on the segment. */
function withHeights(points: readonly (readonly [number, number])[], ys: readonly number[]): (readonly [number, number])[] {
  const out: (readonly [number, number])[] = [points[0]!]
  for (let k = 1; k < points.length; k++) {
    const [x0, y0] = points[k - 1]!
    const [x1, y1] = points[k]!
    for (const y of [...ys].sort((a, b) => a - b)) {
      if (y > y0 + 1e-6 && y < y1 - 1e-6) out.push([x0 + ((x1 - x0) * (y - y0)) / (y1 - y0), y])
    }
    out.push(points[k]!)
  }
  return out
}

function isOpen(openings: readonly WallOpening[], za: number, zb: number, ya: number, yb: number): boolean {
  const e = 1e-6
  return openings.some((o) => Math.min(za, zb) >= o.z0 - e && Math.max(za, zb) <= o.z1 + e && Math.min(ya, yb) >= o.y0 - e && Math.max(ya, yb) <= o.y1 + e)
}

export function body(b: TrainMeshBuilder, spec: BodySpec): void {
  const half = spec.length / 2
  const firstVertex = b.count
  const firstIndex = b.indices.length
  interface Column {
    z: number
    inset: number
    zone: boolean
    inward: number
  }
  const columns: Column[] = []
  const nose = spec.nose ?? ALLEGRA_NOSE
  const bevel = spec.detail ? [[0, 0.955], [0.07, 0.985], [0.2, 1]] : [[0, 0.96], [0.12, 1]]
  if (spec.rearOpen) columns.push({ z: -half, inset: 1, zone: false, inward: 0 })
  else for (const [d, inset] of bevel) columns.push({ z: -half + d!, inset: inset!, zone: false, inward: 0 })
  const openings = spec.detail ? spec.openings ?? [] : []
  const straight: number[] = [...new Set(openings.flatMap((o) => [o.z0, o.z1]))]
  if (spec.zone) straight.push(spec.zone[0], spec.zone[0], spec.zone[1], spec.zone[1])
  const noseStart = half - nose.length
  const steps = spec.detail ? 12 : 4
  if (spec.cab) for (let k = 0; k <= steps; k++) straight.push(noseStart + (nose.length * k) / steps)
  straight.sort((p, q) => p - q)
  let seenZone = 0
  for (const z of straight) {
    // A zone edge is two columns at one z: the first outside the zone, the second in it, or the reverse.
    const zone = spec.zone !== undefined && (z === spec.zone[0] ? seenZone++ % 2 === 1 : z === spec.zone[1] ? seenZone++ % 2 === 0 : z > spec.zone[0] && z < spec.zone[1])
    columns.push({ z, inset: 1, zone, inward: 0 })
  }
  if (spec.cab) {
    const across = spec.detail ? 10 : 3
    for (let k = 1; k <= across; k++) columns.push({ z: half, inset: 1, zone: false, inward: k / across })
  } else {
    for (const [d, inset] of [...bevel].reverse()) columns.push({ z: half - d!, inset: inset!, zone: false, inward: 0 })
  }

  for (const side of [1, -1] as const) {
    for (const band of spec.bands) {
      // Far away every other point of the section is enough; both ends stay, so the bands still meet.
      const rows = spec.detail ? withHeights(band.points, openings.flatMap((o) => [o.y0, o.y1])) : band.points.filter((_, k, all) => k % 2 === 0 || k === all.length - 1)
      const grid: number[][] = []
      for (let r = 0; r < rows.length; r++) {
        const [x0, y] = rows[r]!
        const row: number[] = []
        for (let c = 0; c < columns.length; c++) {
          const col = columns[c]!
          let x = x0 * col.inset
          const yy = 1.75 + (y - 1.75) * (col.inset === 1 ? 1 : 1 - (1 - col.inset) * 0.4)
          let z = col.z
          if (spec.cab && col.z > noseStart) {
            if (col.inward > 0) x = x0 * (1 - col.inward)
            z = Math.min(z, frontZ(half, x, yy, nose))
          }
          // A rough outward normal for the winding; `smooth` replaces it.
          const nx = x0
          const ny = yy - 1.6
          const nz = spec.cab && col.z > noseStart ? 1.5 : col.z < 0 && col.inset < 1 ? -1 : 0
          const hex = col.zone ? band.zoneHex ?? band.hex : band.hex
          const kind = col.zone ? band.zoneKind ?? band.kind : band.kind
          row.push(b.vertex(x * side, yy, z, nx * side, ny, nz, hex, kind))
        }
        grid.push(row)
      }
      for (let r = 0; r + 1 < rows.length; r++) {
        for (let c = 0; c + 1 < columns.length; c++) {
          const a = columns[c]!
          const d = columns[c + 1]!
          // Zone edges are two columns at one z; nothing lies between them.
          if (a.z === d.z && a.inward === d.inward) continue
          if (a.inset === 1 && d.inset === 1 && isOpen(openings, a.z, d.z, rows[r]![1], rows[r + 1]![1])) continue
          b.quad(grid[r]![c]!, grid[r + 1]![c]!, grid[r + 1]![c + 1]!, grid[r]![c + 1]!)
        }
      }
    }
  }
  b.smooth(firstVertex, firstIndex)

  const ends = [...(spec.rearOpen ? [] : [-1]), ...(spec.cab ? [] : [1])]
  for (const s of ends) {
    const outline: [number, number][] = []
    const right = spec.bands.flatMap((band) => band.points.map(([x, y]) => [x * bevel[0]![1]!, 1.75 + (y - 1.75) * (1 - (1 - bevel[0]![1]!) * 0.4)] as [number, number]))
    for (const p of right) outline.push(p)
    for (let k = right.length - 1; k >= 0; k--) outline.push([-right[k]![0], right[k]![1]])
    const z = s * half
    // Two closed panels, red below the roof line and roof grey above it, so
    // no triangle spans both colours and the outline closes along the bottom.
    const roofLine = Math.max(...spec.bands.filter((band) => band.hex === COLOUR.red).flatMap((band) => band.points.map(([, y]) => 1.75 + (y - 1.75) * (1 - (1 - bevel[0]![1]!) * 0.4))))
    const lower = outline.filter(([, y]) => y <= roofLine + 1e-6)
    const upper = outline.filter(([, y]) => y >= roofLine - 1e-6)
    for (const [points, hex] of [[lower, COLOUR.red], [upper, COLOUR.roof]] as const) {
      const shape = points.map(([x, y]) => new Vector2(x, y))
      const first = b.count
      for (const [x, y] of points) b.vertex(x, y, z, 0, 0, s, hex)
      for (const [i, j, k] of ShapeUtils.triangulateShape(shape, [])) b.triangle(first + i!, first + j!, first + k!)
    }
    if (spec.detail) endDetail(b, z, s)
  }
  // The underside, dark, so the body reads closed from below.
  const bottom = spec.bands[0]!.points[0]!
  b.flat(
    [
      [-bottom[0], bottom[1], -half],
      [bottom[0], bottom[1], -half],
      [bottom[0], bottom[1], half - (spec.cab ? 0.2 : 0)],
      [-bottom[0], bottom[1], half - (spec.cab ? 0.2 : 0)],
    ],
    [0, -1, 0],
    COLOUR.dark,
  )
}

/**
 * The fittings on a coach end without a cab: the gangway's rubber frame and
 * its door, the tail lamps and the coupler, just proud of the end panel.
 */
export function endDetail(b: TrainMeshBuilder, z: number, s: number): void {
  const out = (d: number) => z + s * d
  const frameOuter = roundedRect(-0.66, 0.66, 0.5, 2.62, 0.16, 3)
  const frameInner = roundedRect(-0.5, 0.5, 0.56, 2.46, 0.1, 3)
  const o = frameOuter.map(([x, y]) => b.vertex(x, y, out(0.05), 0, 0, s, COLOUR.dark))
  const i = frameInner.map(([x, y]) => b.vertex(x, y, out(0.05), 0, 0, s, COLOUR.dark))
  for (let k = 0; k < o.length; k++) b.quad(o[k]!, o[(k + 1) % o.length]!, i[(k + 1) % i.length]!, i[k]!)
  // The bellows' side, from the panel out to the frame.
  const back = frameOuter.map(([x, y]) => b.vertex(x, y, out(0.005), x, y - 1.5, 0, COLOUR.dark))
  const front = frameOuter.map(([x, y]) => b.vertex(x, y, out(0.05), x, y - 1.5, 0, COLOUR.dark))
  for (let k = 0; k < back.length; k++) b.quad(back[k]!, back[(k + 1) % back.length]!, front[(k + 1) % front.length]!, front[k]!)
  // The door, set back in the frame, with its window.
  b.flat([[-0.4, 0.6, out(0.02)], [0.4, 0.6, out(0.02)], [0.4, 2.4, out(0.02)], [-0.4, 2.4, out(0.02)]], [0, 0, s], COLOUR.door)
  b.flat([[-0.26, 1.45, out(0.024)], [0.26, 1.45, out(0.024)], [0.26, 2.2, out(0.024)], [-0.26, 2.2, out(0.024)]], [0, 0, s], COLOUR.glass, KIND.glass)
  b.box(0.28, 0.34, 1.2, 1.26, Math.min(out(0.02), out(0.06)), Math.max(out(0.02), out(0.06)), COLOUR.steel)
  // Tail lamps each side, and the central coupler below the frame.
  for (const x of [-0.95, 0.95]) {
    b.box(x - 0.09, x + 0.09, 0.84, 1.0, Math.min(out(0.005), out(0.04)), Math.max(out(0.005), out(0.04)), COLOUR.dark, KIND.paint, 0.01)
    b.flat([[x - 0.06, 0.87, out(0.042)], [x + 0.06, 0.87, out(0.042)], [x + 0.06, 0.97, out(0.042)], [x - 0.06, 0.97, out(0.042)]], [0, 0, s], COLOUR.tail)
  }
  coupler(b, z, s, 0.34, true)
}

export function roundedRect(z0: number, z1: number, y0: number, y1: number, radius: number, segments: number): [number, number][] {
  const r = Math.min(radius, (z1 - z0) / 2, (y1 - y0) / 2)
  const corners: [number, number, number][] = [
    [z1 - r, y0 + r, -Math.PI / 2],
    [z1 - r, y1 - r, 0],
    [z0 + r, y1 - r, Math.PI / 2],
    [z0 + r, y0 + r, Math.PI],
  ]
  const out: [number, number][] = []
  for (const [cz, cy, start] of corners) {
    for (let k = 0; k <= segments; k++) {
      const a = start + (k / segments) * (Math.PI / 2)
      out.push([cz + Math.cos(a) * r, cy + Math.sin(a) * r])
    }
  }
  return out
}

export function sideWindow(b: TrainMeshBuilder, z0: number, z1: number, y0: number, y1: number, kind: Kind, detail: boolean, frame = 0.055, radius = 0.13): void {
  if (!detail) {
    for (const side of [1, -1] as const) {
      const x = side * (HALF_WIDTH + 0.02)
      b.flat([[x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]], [side, 0, 0], COLOUR.frame, kind)
    }
    return
  }
  b.openings.push({ z0, z1, y0, y1 })
  const segments = 4
  const outer = roundedRect(z0 - frame, z1 + frame, y0 - frame, y1 + frame, radius + frame, segments)
  const inner = roundedRect(z0, z1, y0, y1, radius, segments)
  for (const side of [1, -1] as const) {
    const xf = side * (HALF_WIDTH + 0.022)
    const xg = side * (HALF_WIDTH + 0.014)
    const n = [side, 0, 0] as const
    if (detail) {
      const o = outer.map(([z, y]) => b.vertex(xf, y, z, n[0], 0, 0, COLOUR.frame))
      const i = inner.map(([z, y]) => b.vertex(xf, y, z, n[0], 0, 0, COLOUR.frame))
      for (let k = 0; k < o.length; k++) b.quad(o[k]!, o[(k + 1) % o.length]!, i[(k + 1) % i.length]!, i[k]!)
    }
    const centre = b.vertex(xg, (y0 + y1) / 2, (z0 + z1) / 2, n[0], 0, 0, COLOUR.glass, kind)
    const pane = (detail ? inner : outer).map(([z, y]) => b.vertex(xg, y, z, n[0], 0, 0, detail ? COLOUR.glass : COLOUR.frame, kind))
    for (let k = 0; k < pane.length; k++) b.triangle(centre, pane[k]!, pane[(k + 1) % pane.length]!)
  }
}

/** The window in a side door leaf, from the leaf's centre, width, bottom and top. */
export function doorWindow(zc: number, width: number, y0: number, y1: number): WallOpening {
  return { z0: zc - width / 2 + 0.2, z1: zc + width / 2 - 0.2, y0: y0 + 0.95, y1: y1 - 0.28 }
}

export function sideDoor(b: TrainMeshBuilder, zc: number, width: number, y0: number, y1: number, detail: boolean): void {
  if (!detail) {
    for (const side of [1, -1] as const) {
      const x = side * (HALF_WIDTH + 0.01)
      b.flat([[x, y0, zc - width / 2], [x, y0, zc + width / 2], [x, y1, zc + width / 2], [x, y1, zc - width / 2]], [side, 0, 0], COLOUR.door)
    }
    return
  }
  const z0 = zc - width / 2
  const z1 = zc + width / 2
  const pane = doorWindow(zc, width, y0, y1)
  for (const side of [1, -1] as const) {
    const x = side * (HALF_WIDTH + 0.008)
    const leaf = roundedRect(z0, z1, y0, y1, 0.08, detail ? 3 : 1)
    const hole: [number, number][] = [[pane.z0, pane.y0], [pane.z1, pane.y0], [pane.z1, pane.y1], [pane.z0, pane.y1]]
    const first = b.count
    for (const [z, y] of [...leaf, ...hole]) b.vertex(x, y, z, side, 0, 0, COLOUR.door)
    const shape = (points: [number, number][]) => points.map(([z, y]) => new Vector2(z, y))
    for (const [i, j, k] of ShapeUtils.triangulateShape(shape(leaf), [shape(hole)])) b.triangle(first + i!, first + j!, first + k!)
    if (detail) {
      const gap = roundedRect(z0 - 0.03, z1 + 0.03, y0 - 0.03, y1 + 0.03, 0.11, 3)
      const xo = side * (HALF_WIDTH + 0.006)
      const o = gap.map(([z, y]) => b.vertex(xo, y, z, side, 0, 0, COLOUR.dark))
      const i = leaf.map(([z, y]) => b.vertex(xo, y, z, side, 0, 0, COLOUR.dark))
      for (let k = 0; k < o.length; k++) b.quad(o[k]!, o[(k + 1) % o.length]!, i[(k + 1) % i.length]!, i[k]!)
      b.box(side > 0 ? HALF_WIDTH + 0.01 : -HALF_WIDTH - 0.05, side > 0 ? HALF_WIDTH + 0.05 : -HALF_WIDTH - 0.01, y0 + 0.9, y0 + 1.5, z1 + 0.08, z1 + 0.12, COLOUR.dark)
    }
    b.box(side > 0 ? HALF_WIDTH - 0.25 : -HALF_WIDTH - 0.06, side > 0 ? HALF_WIDTH + 0.06 : -HALF_WIDTH + 0.25, 0.14, 0.24, z0 + 0.05, z1 - 0.05, COLOUR.dark)
  }
  sideWindow(b, pane.z0, pane.z1, pane.y0, pane.y1, KIND.glass, detail, 0.04, 0.08)
}

export function sideLine(b: TrainMeshBuilder, z0: number, z1: number, y0: number, y1: number, hex: number): void {
  for (const side of [1, -1] as const) {
    const x = side * (HALF_WIDTH + 0.005)
    b.flat([[x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]], [side, 0, 0], hex)
  }
}

export function sideDecal(b: TrainMeshBuilder, name: DecalName, zc: number, yc: number, height: number, background: number, left: DecalName = name): void {
  for (const side of [1, -1] as const) {
    const piece = side > 0 ? name : left
    const [u0, v0, u1, v1] = DECALS[piece]
    const w = height * decalAspect(piece)
    const x = side * (HALF_WIDTH + 0.01)
    // Seen from +x the reader's right is -z; seen from -x it is +z.
    const za = zc + (side * w) / 2
    const zb = zc - (side * w) / 2
    b.flat(
      [
        [x, yc - height / 2, za],
        [x, yc - height / 2, zb],
        [x, yc + height / 2, zb],
        [x, yc + height / 2, za],
      ],
      [side, 0, 0],
      background,
      KIND.decal,
      [
        [u0, v0],
        [u1, v0],
        [u1, v1],
        [u0, v1],
      ],
    )
  }
}

export function frontPatch(b: TrainMeshBuilder, end: number, y0: number, y1: number, t0: number, t1: number, lift: number, rows: number, cols: number, hex: number, kind: Kind, uv?: [number, number, number, number], nose: NoseShape = ALLEGRA_NOSE): void {
  const grid: number[][] = []
  for (let r = 0; r <= rows; r++) {
    const y = y0 + ((y1 - y0) * r) / rows
    const row: number[] = []
    for (let c = 0; c <= cols; c++) {
      const t = t0 + ((t1 - t0) * c) / cols
      const { p, n } = frontPoint(end, y, t, nose)
      const u = uv ? uv[0] + ((uv[2] - uv[0]) * c) / cols : 0
      const v = uv ? uv[1] + ((uv[3] - uv[1]) * r) / rows : 0
      row.push(b.vertex(p[0] + n[0] * lift, p[1] + n[1] * lift, p[2] + n[2] * lift, n[0], n[1], n[2], hex, kind, u, v))
    }
    grid.push(row)
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) b.quad(grid[r]![c]!, grid[r + 1]![c]!, grid[r + 1]![c + 1]!, grid[r]![c + 1]!)
}

export function frontLamp(b: TrainMeshBuilder, end: number, t: number, y: number, w: number, h: number, kind: Kind, hex: number, detail: boolean, nose: NoseShape = ALLEGRA_NOSE): void {
  const hw = halfWidthAt(SECTION_BANDS, y)
  const dt = w / 2 / hw
  if (detail) frontPatch(b, end, y - h / 2 - 0.035, y + h / 2 + 0.035, t - dt - 0.035 / hw, t + dt + 0.035 / hw, 0.01, 1, 2, COLOUR.dark, KIND.paint, undefined, nose)
  frontPatch(b, end, y - h / 2, y + h / 2, t - dt, t + dt, 0.018, 1, 2, hex, kind, undefined, nose)
}

export function underfloor(b: TrainMeshBuilder, length: number, detail: boolean): void {
  const clear = 0.3 * length - 1.55
  if (clear < 0.6) return
  const pieces = detail ? [[-1, -0.35, 0.95, 0.22], [-0.3, 0.3, 0.8, 0.28], [0.35, 1, 1.0, 0.18]] : [[-1, 1, 0.95, 0.2]]
  for (const [a, c, w, depth] of pieces) {
    b.box(-w!, w!, 0.3 - depth!, 0.31, a! * clear, c! * clear, COLOUR.dark, KIND.paint, detail ? 0.03 : 0)
  }
}

/** A roof equipment cover: bevelled, sloped at its ends, its sides louvred where it vents (`grille`). */
export function roofCover(b: TrainMeshBuilder, z0: number, z1: number, halfWidth: number, height: number, detail: boolean, grille = true): void {
  const base = ROOF_TOP - 0.06
  const top = ROOF_TOP + height
  const section: [number, number][] = detail
    ? [[halfWidth, base], [halfWidth, top - 0.08], [halfWidth - 0.05, top - 0.02], [halfWidth - 0.14, top], [0, top + 0.01]]
    : [[halfWidth, base], [halfWidth - 0.1, top], [0, top]]
  const first = b.count
  const firstIndex = b.indices.length
  const slope = 0.35
  const stations: [number, number][] = [[z0, 0.5], [z0 + slope, 1], [z1 - slope, 1], [z1, 0.5]]
  for (const side of [1, -1] as const) {
    const grid = section.map(([x, y]) =>
      stations.map(([z, f]) => b.vertex(side * x * (0.7 + 0.3 * f), base + (y - base) * f, z, side * x, y - base + 0.2, z < 0 ? -0.2 : 0.2, COLOUR.roof)),
    )
    for (let r = 0; r + 1 < section.length; r++) for (let c = 0; c + 1 < stations.length; c++) b.quad(grid[r]![c]!, grid[r + 1]![c]!, grid[r + 1]![c + 1]!, grid[r]![c + 1]!)
  }
  b.smooth(first, firstIndex)
  for (const [z, s] of [[z0, -1], [z1, 1]] as const) {
    const pts = section.map(([x, y]) => [x * 0.85, base + (y - base) * 0.5] as [number, number])
    const ring = [...pts, ...[...pts].reverse().map(([x, y]) => [-x, y] as [number, number])]
    const c = b.vertex(0, base + height * 0.2, z, 0, 0.3, s, COLOUR.roof)
    const r = ring.map(([x, y]) => b.vertex(x, y, z, 0, 0.3, s, COLOUR.roof))
    for (let k = 0; k + 1 < r.length; k++) b.triangle(c, r[k]!, r[k + 1]!)
  }
  if (!detail || !grille || z1 - z0 < 1.4) return
  for (const side of [1, -1] as const) {
    const x = side * (halfWidth + 0.004)
    b.flat([[x, base + 0.05, z0 + 0.5], [x, base + 0.05, z1 - 0.5], [x, top - 0.1, z1 - 0.5], [x, top - 0.1, z0 + 0.5]], [side, 0, 0], COLOUR.grille)
  }
}

/** The Allegra's middle car carries the 11 kV pantograph for the rest of the network, down on the Bernina line. */
export function foldedPantograph(b: TrainMeshBuilder, zc: number): void {
  const y = PANTOGRAPH_BASE
  for (const s of [-1, 1]) b.box(s * 0.45 - 0.05, s * 0.45 + 0.05, y, y + 0.22, zc - 0.7, zc + 0.7, COLOUR.insulator)
  b.box(-0.55, 0.55, y + 0.22, y + 0.28, zc - 0.8, zc + 0.8, COLOUR.dark)
  b.rod(0, y + 0.3, zc - 0.7, 0, y + 0.42, zc + 0.9, 0.035, 6, COLOUR.dark)
  b.rod(0, y + 0.42, zc + 0.9, 0, y + 0.46, zc - 0.5, 0.03, 6, COLOUR.dark)
  b.box(-0.8, 0.8, y + 0.45, y + 0.5, zc - 0.62, zc - 0.5, COLOUR.dark)
}

