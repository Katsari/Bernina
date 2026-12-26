// Length along +x with the front at +x, width along z with the right side at +z,
// ground at y = 0, as in `vehicles.ts`.
import type { BufferGeometry } from 'three/webgpu'
import { palette } from '../../palette'
import { BodyBuilder, type Finish, type V3 } from './body-builder'
import { VEHICLES, type VehicleType } from '../../roads/traffic'
import { WHEEL_RADIUS } from './vehicles'

/** A polyline over the car's length: share of the length from the rear, then a value. */
type P = [number, number]
type Range = [number, number]

/**
 * One lofted body part. Heights are shares of the vehicle height, widths
 * shares of its half width, x shares of its length from the rear.
 */
interface Loft {
  from: number
  to: number
  roof: P[]
  belt: P[]
  bottom: P[]
  width: P[]
  roofWidth: P[]
  /** Top of the side glass; the roof less `glassDrop` when absent. */
  glassTop?: P[]
  windscreen?: Range
  rearWindow?: Range
  windows?: Range[]
  windowsRight?: Range[]
  doorsRight?: Range[]
  cladding?: boolean
  arches?: boolean
}

interface Design {
  lofts: Loft[]
  front: number
  rear: number
  glassDrop: number
  crown: number
  lit: boolean
  doorLines: number[]
  handles: number[]
  mirror: 'car' | 'van' | 'bus'
  mirrorAt: number
  rails?: Range
  railHex?: number
  extras?: (b: BodyBuilder, k: Kit) => void
}

const CAR_WIDTH: P[] = [[0, 0.9], [0.02, 0.96], [0.06, 0.99], [0.15, 1], [0.85, 1], [0.95, 0.975], [0.99, 0.91], [1, 0.85]]

const DESIGNS: Record<VehicleType['name'], Design> = {
  hatchback: {
    lofts: [{
      from: 0, to: 1,
      roof: [[0, 0.62], [0.012, 0.72], [0.035, 0.88], [0.09, 0.985], [0.14, 1], [0.55, 1], [0.6, 0.98], [0.64, 0.935], [0.76, 0.68], [0.8, 0.665], [0.95, 0.62], [0.985, 0.575], [1, 0.5]],
      belt: [[0, 0.6], [0.03, 0.635], [0.1, 0.655], [0.76, 0.64], [0.95, 0.6], [1, 0.48]],
      bottom: [[0, 0.24], [0.03, 0.14], [0.97, 0.13], [1, 0.2]],
      width: CAR_WIDTH,
      roofWidth: [[0, 0.88], [0.04, 0.8], [0.1, 0.74], [0.6, 0.74], [0.7, 0.8], [0.76, 0.9], [1, 0.86]],
      windscreen: [0.6, 0.76],
      rearWindow: [0.025, 0.1],
      windows: [[0.13, 0.36], [0.38, 0.745]],
    }],
    front: 0, rear: 0, glassDrop: 0.09, crown: 0.02, lit: false,
    doorLines: [0.235, 0.37, 0.7], handles: [0.285, 0.62], mirror: 'car', mirrorAt: 0.735,
  },
  estate: {
    lofts: [{
      from: 0, to: 1,
      roof: [[0, 0.6], [0.01, 0.72], [0.025, 0.92], [0.05, 0.99], [0.08, 1], [0.58, 1], [0.62, 0.97], [0.66, 0.92], [0.77, 0.67], [0.8, 0.655], [0.95, 0.61], [0.985, 0.57], [1, 0.49]],
      belt: [[0, 0.58], [0.03, 0.63], [0.1, 0.65], [0.77, 0.63], [0.95, 0.59], [1, 0.47]],
      bottom: [[0, 0.22], [0.03, 0.13], [0.97, 0.12], [1, 0.19]],
      width: CAR_WIDTH,
      roofWidth: [[0, 0.88], [0.03, 0.8], [0.08, 0.76], [0.62, 0.75], [0.7, 0.8], [0.77, 0.9], [1, 0.86]],
      windscreen: [0.62, 0.77],
      rearWindow: [0.012, 0.05],
      windows: [[0.06, 0.2], [0.215, 0.41], [0.43, 0.755]],
    }],
    front: 0, rear: 0, glassDrop: 0.09, crown: 0.02, lit: false,
    doorLines: [0.25, 0.42, 0.69], handles: [0.3, 0.63], mirror: 'car', mirrorAt: 0.745,
    rails: [0.07, 0.6], railHex: palette.carSilver,
  },
  suv: {
    lofts: [{
      from: 0, to: 1,
      roof: [[0, 0.62], [0.012, 0.74], [0.03, 0.93], [0.06, 0.99], [0.09, 1], [0.6, 1], [0.64, 0.97], [0.67, 0.93], [0.78, 0.69], [0.81, 0.675], [0.95, 0.64], [0.985, 0.6], [1, 0.52]],
      belt: [[0, 0.6], [0.03, 0.64], [0.1, 0.66], [0.78, 0.65], [0.95, 0.62], [1, 0.5]],
      bottom: [[0, 0.26], [0.03, 0.17], [0.97, 0.17], [1, 0.26]],
      width: CAR_WIDTH,
      roofWidth: [[0, 0.88], [0.04, 0.8], [0.1, 0.76], [0.64, 0.76], [0.72, 0.82], [0.78, 0.9], [1, 0.87]],
      windscreen: [0.64, 0.78],
      rearWindow: [0.015, 0.06],
      windows: [[0.07, 0.2], [0.215, 0.42], [0.44, 0.765]],
      cladding: true,
    }],
    front: 0, rear: 0, glassDrop: 0.1, crown: 0.02, lit: false,
    doorLines: [0.25, 0.43, 0.69], handles: [0.3, 0.64], mirror: 'car', mirrorAt: 0.755,
    rails: [0.08, 0.62], railHex: palette.carTrim,
  },
  van: {
    lofts: [{
      from: 0, to: 1,
      roof: [[0, 0.97], [0.005, 0.995], [0.02, 1], [0.72, 1], [0.75, 0.985], [0.77, 0.95], [0.88, 0.52], [0.9, 0.5], [0.97, 0.45], [0.99, 0.41], [1, 0.36]],
      belt: [[0, 0.4], [0.72, 0.42], [0.88, 0.46], [0.97, 0.42], [1, 0.34]],
      bottom: [[0, 0.14], [0.02, 0.1], [0.97, 0.1], [1, 0.16]],
      width: [[0, 0.97], [0.02, 1], [0.9, 1], [0.97, 0.96], [0.995, 0.9], [1, 0.86]],
      roofWidth: [[0, 0.9], [0.02, 0.93], [0.88, 0.93], [1, 0.86]],
      windscreen: [0.77, 0.88],
      windows: [[0.715, 0.875]],
    }],
    front: 0, rear: 0, glassDrop: 0.16, crown: 0.03, lit: false,
    doorLines: [0.5, 0.705, 0.87], handles: [0.53, 0.73], mirror: 'van', mirrorAt: 0.87,
    extras: (b, k) => {
      const s = k.section(0, 0)
      for (const side of [1, -1]) {
        k.cap(s, -1, 0.5 * k.t.height, 0.8 * k.t.height, 0.06 * side, 0.8 * s.w * side, k.glass)
        k.cap(s, -1, s.b + 0.25, s.t + 0.15, 0.85 * s.w * side, 0.97 * s.w * side, k.tail)
      }
      k.cap(s, -1, s.b + 0.05, s.h - 0.06, -0.008, 0.008, k.trim, 0.009)
      const x0 = (0.52 - 0.5) * k.t.length
      const x1 = (0.69 - 0.5) * k.t.length
      b.box(x0, s.b - 0.08, k.t.width / 2 - 0.22, x1, s.b - 0.02, k.t.width / 2 - 0.02, k.trim)
    },
  },
  camper: {
    lofts: [
      {
        from: 0, to: 0.86,
        roof: [[0, 0.955], [0.012, 0.99], [0.03, 1], [0.86, 1]],
        belt: [[0, 0.5], [0.86, 0.5]],
        bottom: [[0, 0.2], [0.02, 0.13], [0.86, 0.13]],
        width: [[0, 0.97], [0.015, 1], [0.86, 1]],
        roofWidth: [[0, 0.95], [0.86, 0.95]],
        glassTop: [[0, 0.76], [0.86, 0.76]],
        windows: [[0.08, 0.24], [0.5, 0.64]],
        windowsRight: [[0.08, 0.24], [0.365, 0.415], [0.5, 0.64]],
      },
      {
        from: 0.8, to: 1,
        roof: [[0.8, 0.72], [0.86, 0.72], [0.88, 0.7], [0.95, 0.42], [0.965, 0.4], [0.99, 0.36], [1, 0.31]],
        belt: [[0.8, 0.37], [0.95, 0.37], [0.99, 0.34], [1, 0.29]],
        bottom: [[0.8, 0.1], [0.97, 0.1], [1, 0.15]],
        width: [[0.8, 0.88], [0.97, 0.86], [0.995, 0.8], [1, 0.76]],
        roofWidth: [[0.8, 0.8], [0.95, 0.82], [1, 0.76]],
        windscreen: [0.875, 0.95],
        windows: [[0.83, 0.945]],
      },
      {
        from: 0.8, to: 0.95, arches: false,
        roof: [[0.8, 0.985], [0.9, 0.975], [0.935, 0.93], [0.95, 0.84]],
        belt: [[0.8, 0.745], [0.95, 0.76]],
        bottom: [[0.8, 0.705], [0.95, 0.745]],
        width: [[0.8, 0.99], [0.9, 0.97], [0.95, 0.88]],
        roofWidth: [[0.8, 0.94], [0.9, 0.92], [0.95, 0.84]],
        glassTop: [[0.8, 0.9], [0.95, 0.9]],
      },
    ],
    front: 1, rear: 0, glassDrop: 0.12, crown: 0.03, lit: true,
    doorLines: [0.34, 0.44, 0.83], handles: [0.42, 0.85], mirror: 'van', mirrorAt: 0.93,
    extras: (b, k) => {
      const t = k.t
      const s = k.section(0, 0)
      const top = s.h + k.design.crown
      for (const side of [1, -1]) {
        k.cap(s, -1, s.b + 0.3, s.t + 0.2, 0.84 * s.w * side, 0.96 * s.w * side, k.tail)
        k.cap(s, -1, 0.62 * t.height, 0.8 * t.height, 0.2 * side, 0.6 * s.w * side, k.glass)
      }
      b.box(-0.9, top - 0.03, -0.35, -0.2, top + 0.14, 0.35, { hex: palette.carWhite, group: 0 })
      b.box(0.9, top - 0.03, -0.3, 1.4, top + 0.09, 0.3, { hex: palette.carGlass, light: 5 })
      const z = -t.width / 2
      b.box(-2.4, 0.9 * t.height, z - 0.12, 1.6, 0.96 * t.height, z + 0.01, { hex: palette.carSilver, group: 0 })
      const xr = -t.length / 2 - 0.04
      for (const zz of [-0.62, -0.3]) b.box(xr - 0.02, 0.45, zz - 0.015, xr + 0.02, t.height - 0.1, zz + 0.015, k.silver)
      for (let y = 0.6; y < t.height - 0.2; y += 0.3) b.box(xr - 0.02, y - 0.012, -0.62, xr + 0.02, y + 0.012, -0.3, k.silver)
    },
  },
  postbus: {
    lofts: [{
      from: 0, to: 1,
      roof: [[0, 0.93], [0.004, 0.975], [0.012, 0.995], [0.025, 1], [0.975, 1], [0.99, 0.985], [1, 0.955]],
      belt: [[0, 0.37], [1, 0.36]],
      bottom: [[0, 0.12], [0.01, 0.095], [0.99, 0.095], [1, 0.12]],
      width: [[0, 0.96], [0.008, 0.995], [0.02, 1], [0.985, 1], [0.996, 0.98], [1, 0.95]],
      roofWidth: [[0, 0.9], [0.02, 0.93], [0.98, 0.93], [1, 0.9]],
      glassTop: [[0, 0.86], [1, 0.87]],
      windows: [...panes(0.03, 0.83, 7), [0.84, 0.978]],
      windowsRight: [...panes(0.03, 0.47, 4), ...panes(0.57, 0.83, 2), [0.94, 0.978]],
      doorsRight: [[0.475, 0.565], [0.84, 0.935]],
    }],
    front: 0, rear: 0, glassDrop: 0.4, crown: 0.04, lit: true,
    doorLines: [], handles: [], mirror: 'bus', mirrorAt: 1,
    extras: postbusExtras,
  },
}

function panes(x0: number, x1: number, n: number): Range[] {
  const gap = 0.011
  const w = (x1 - x0 - gap * (n - 1)) / n
  return Array.from({ length: n }, (_, k) => [x0 + k * (w + gap), x0 + k * (w + gap) + w] as Range)
}

function at(poly: P[], x: number): number {
  if (x <= poly[0]![0]) return poly[0]![1]
  for (let k = 1; k < poly.length; k++) {
    const [x1, y1] = poly[k]!
    if (x <= x1) {
      const [x0, y0] = poly[k - 1]!
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0 || 1)
    }
  }
  return poly[poly.length - 1]![1]
}

const inside = (ranges: Range[] | undefined, x: number) => !!ranges && ranges.some(([a, b]) => x > a && x < b)

/** One cross-section, in metres: centre x, bottom, belt, glass top and roof heights, body and roof half-widths. */
interface Section {
  x: number
  b: number
  t: number
  gt: number
  h: number
  w: number
  wr: number
}

interface Kit {
  t: VehicleType
  design: Design
  section(loft: number, xf: number): Section
  /** A quad on an end cap, just proud of it: `dir` -1 rear, 1 front; z from `z0` to `z1`. */
  cap(s: Section, dir: number, y0: number, y1: number, z0: number, z1: number, f: Finish, lift?: number): void
  /** A patch following the body side of loft 0 from `x0` to `x1` (shares of length). */
  side(x0: number, x1: number, y0: number, y1: number, side: number, f: Finish, nx?: number, lift?: number, loft?: number): void
  glass: Finish
  trim: Finish
  tail: Finish
  silver: Finish
}

function profile(s: Section, crown: number): [number, number][] {
  const lower = s.t - s.b
  const upper = s.h - s.t
  const rr = Math.max(0, Math.min(0.09, 0.4 * (s.h - s.gt), s.wr * 0.2))
  const seal = s.w * 0.965
  return [
    [s.w * 0.9, s.b],
    [s.w * 0.985, s.b + Math.min(0.06, 0.25 * lower)],
    [s.w, s.b + 0.5 * lower],
    [s.w * 0.99, s.t - Math.min(0.04, 0.2 * lower)],
    [seal, s.t],
    [seal + (s.wr - seal) * 0.06, s.t + Math.min(0.025, 0.2 * upper)],
    [s.wr, s.gt],
    [s.wr - rr * 0.35, s.h - rr * 0.55],
    [s.wr - rr, s.h - rr * 0.08],
    [0, s.h + crown * Math.min(1, upper / 0.3)],
  ]
}

function surfaceZ(s: Section, y: number, crown: number): number {
  const p = profile(s, crown)
  for (let k = 0; k + 1 < 7; k++) {
    const [z0, y0] = p[k]!
    const [z1, y1] = p[k + 1]!
    if (y <= y1 || k === 5) {
      const f = Math.min(1, Math.max(0, (y - y0) / (y1 - y0 || 1)))
      return z0 + (z1 - z0) * f
    }
  }
  return s.w
}

/** About 1,500 triangles for a car, 2,500 for the PostBus. */
export function carDetailGeometry(t: VehicleType): BufferGeometry {
  const design = DESIGNS[t.name]
  const b = new BodyBuilder()
  const L = t.length
  const H = t.height
  const hw = t.width / 2
  const r = WHEEL_RADIUS[t.name]
  const axles = [-t.wheelbase / 2, t.wheelbase / 2]
  const archR = r + (t.name === 'postbus' ? 0.08 : 0.06)
  const paint: Finish = { hex: 0xffffff, paint: 1, group: 1 }
  const trim: Finish = { hex: palette.carTrim, group: 1 }
  const glass: Finish = { hex: palette.carGlass, light: design.lit ? 5 : 4, group: 1 }
  const flatTrim: Finish = { hex: palette.carTrim }
  const silver: Finish = { hex: palette.carSilver }
  const head: Finish = { hex: palette.carHeadlight, light: 1 }
  const tail: Finish = { hex: palette.carTailLight, light: 2 }
  const plate: Finish = { hex: palette.carPlate }

  const section = (loftIndex: number, xf: number): Section => {
    const loft = design.lofts[loftIndex]!
    const x = (xf - 0.5) * L
    const belt = at(loft.belt, xf) * H
    const h = Math.max(at(loft.roof, xf) * H, belt + 0.01)
    let bottom = at(loft.bottom, xf) * H
    if (loft.arches !== false) {
      for (const xa of axles) {
        const dx = x - xa
        if (Math.abs(dx) < archR) bottom = Math.max(bottom, r + Math.sqrt(archR * archR - dx * dx))
      }
      bottom = Math.min(bottom, belt - 0.08)
    }
    const upper = h - belt
    let gt = loft.glassTop ? at(loft.glassTop, xf) * H : h - design.glassDrop
    gt = Math.min(Math.max(gt, belt + 0.3 * upper), h - 0.15 * upper)
    return { x, b: bottom, t: belt, gt, h, w: at(loft.width, xf) * hw, wr: at(loft.roofWidth, xf) * hw }
  }

  for (let li = 0; li < design.lofts.length; li++) buildLoft(li)

  function buildLoft(li: number): void {
    const loft = design.lofts[li]!
    const xs = new Set<number>([loft.from, loft.to])
    for (const poly of [loft.roof, loft.belt, loft.bottom, loft.width, loft.roofWidth, loft.glassTop ?? []]) for (const [x] of poly) xs.add(x)
    for (const list of [loft.windows, loft.windowsRight, loft.doorsRight, loft.windscreen && [loft.windscreen], loft.rearWindow && [loft.rearWindow]]) {
      for (const [a, c] of list ?? []) xs.add(a).add(c)
    }
    if (loft.arches !== false) {
      for (const xa of axles) {
        for (let k = 0; k <= 8; k++) xs.add((xa + archR * Math.cos((k * Math.PI) / 8)) / L + 0.5)
        xs.add((xa + archR + 0.04) / L + 0.5).add((xa - archR - 0.04) / L + 0.5)
      }
    }
    const stations = [...xs].filter((x) => x >= loft.from - 1e-9 && x <= loft.to + 1e-9).sort((p, q) => p - q)
    const list: number[] = []
    for (const x of stations) if (list.length === 0 || (x - list[list.length - 1]!) * L > 0.004) list.push(x)
    const sections = list.map((x) => section(li, x))
    const profiles = sections.map((s) => profile(s, design.crown))
    for (const side of [1, -1]) {
      const windows = side === 1 && loft.windowsRight ? loft.windowsRight : loft.windows
      const doors = side === 1 ? loft.doorsRight : undefined
      for (let i = 0; i + 1 < sections.length; i++) {
        const s0 = sections[i]!
        const s1 = sections[i + 1]!
        const p0 = profiles[i]!
        const p1 = profiles[i + 1]!
        const xm = (list[i]! + list[i + 1]!) / 2
        const door = inside(doors, xm)
        const axis: V3 = [(s0.x + s1.x) / 2, (s0.b + s0.h) / 2, 0]
        for (let k = 0; k + 1 < p0.length; k++) {
          let f = paint
          if (k === 0) f = trim
          else if (k <= 3) f = door ? glass : k === 1 && loft.cladding ? trim : paint
          else if (k === 4) f = trim
          else if (k === 5) {
            if (door || inside(windows, xm)) f = glass
            else {
              // Narrow pillars between windows are black, wide ones body colour.
              const near = windows?.some(([a, c]) => Math.abs(xm - a) * L < 0.2 || Math.abs(xm - c) * L < 0.2)
              f = near && (windows?.some(([a]) => a > xm) ?? false) && (windows?.some(([, c]) => c < xm) ?? false) ? trim : paint
            }
          } else if (k === 6) f = inside(loft.windscreen && [loft.windscreen], xm) ? trim : paint
          else f = inside(loft.windscreen && [loft.windscreen], xm) || inside(loft.rearWindow && [loft.rearWindow], xm) ? glass : paint
          const a: V3 = [s0.x, p0[k]![1], p0[k]![0] * side]
          b.quad(a, [s1.x, p1[k]![1], p1[k]![0] * side], [s1.x, p1[k + 1]![1], p1[k + 1]![0] * side], [s0.x, p0[k + 1]![1], p0[k + 1]![0] * side], f, null, [axis[0], axis[1], 0])
        }
        b.quad([s0.x, s0.b, p0[0]![0] * side], [s1.x, s1.b, p1[0]![0] * side], [s1.x, s1.b, 0], [s0.x, s0.b, 0], flatTrim, [0, -1, 0])
      }
    }
    for (const [s, p, dir] of [[sections[0]!, profiles[0]!, -1], [sections[sections.length - 1]!, profiles[profiles.length - 1]!, 1]] as const) {
      const centre: V3 = [s.x, (s.b + s.h) / 2, 0]
      const out: V3 = [dir, 0, 0]
      for (const side of [1, -1]) {
        for (let k = 0; k + 1 < p.length; k++) b.tri(centre, [s.x, p[k]![1], p[k]![0] * side], [s.x, p[k + 1]![1], p[k + 1]![0] * side], paint, out)
      }
      b.tri(centre, [s.x, p[0]![1], p[0]![0]], [s.x, p[0]![1], -p[0]![0]], paint, out)
    }
  }

  const cap = (s: Section, dir: number, y0: number, y1: number, z0: number, z1: number, f: Finish, lift = 0.006) => {
    const x = s.x + dir * lift
    b.quad([x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0], f, [dir, 0, 0])
  }
  const side = (x0: number, x1: number, y0: number, y1: number, sd: number, f: Finish, nx = 1, lift = 0.005, loft = 0) => {
    const ny = 3
    const grid: V3[][] = []
    for (let i = 0; i <= nx; i++) {
      const xf = x0 + ((x1 - x0) * i) / nx
      const s = section(loft, xf)
      const row: V3[] = []
      for (let j = 0; j <= ny; j++) {
        const y = y0 + ((y1 - y0) * j) / ny
        row.push([s.x, y, (surfaceZ(s, y, design.crown) + lift) * sd])
      }
      grid.push(row)
    }
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) b.quad(grid[i]![j]!, grid[i + 1]![j]!, grid[i + 1]![j + 1]!, grid[i]![j + 1]!, f, [0, 0, sd])
    }
  }
  const kit: Kit = { t, design, section, cap, side, glass, trim: flatTrim, tail, silver }

  const frontLoft = design.lofts[design.front]!
  const rearLoft = design.lofts[design.rear]!
  const nose = section(design.front, frontLoft.to)
  const back = section(design.rear, rearLoft.from)
  const car = t.name === 'hatchback' || t.name === 'estate' || t.name === 'suv'
  if (t.name !== 'postbus') {
    const n = nose
    const lower = n.t - n.b
    for (const sd of [1, -1]) {
      cap(n, 1, n.b + 0.03, n.b + 0.3 * lower, 0, 0.66 * n.w * sd, flatTrim)
      cap(n, 1, n.b + 0.45 * lower, n.b + 0.78 * lower, 0, (car ? 0.42 : 0.5) * n.w * sd, flatTrim)
      cap(n, 1, n.b + 0.32 * lower, n.b + 0.32 * lower + 0.11, 0, 0.25 * sd, plate, 0.01)
      cap(n, 1, n.b + 0.62 * lower, Math.min(n.t, n.h) - 0.015, 0.5 * n.w * sd, 0.9 * n.w * sd, head, 0.008)
      const back0 = frontLoft.to - 0.2 / L
      side(back0, frontLoft.to - 0.02 / L, n.b + 0.62 * lower, Math.min(n.t, n.h) - 0.02, sd, head, 2, 0.006, design.front)
      const rb = back
      const rl = rb.t - rb.b
      cap(rb, -1, rb.b + 0.03, rb.b + 0.22 * rl, 0, 0.88 * rb.w * sd, flatTrim)
      cap(rb, -1, rb.b + 0.32 * rl, rb.b + 0.32 * rl + 0.11, 0, 0.25 * sd, plate, 0.01)
      if (car) {
        cap(rb, -1, rb.b + 0.55 * rl, rb.t - 0.01, 0.62 * rb.w * sd, 0.93 * rb.w * sd, tail, 0.008)
        side(rearLoft.from + 0.02 / L, rearLoft.from + 0.16 / L, rb.b + 0.55 * rl, rb.t - 0.015, sd, tail, 2, 0.006, design.rear)
      }
    }
  }

  // Door lines and handles, both sides; the camper's habitation door is on the right only.
  const loftAt = (x: number) => {
    let found = 0
    design.lofts.forEach((l, i) => {
      if (x >= l.from && x <= l.to && l.arches !== false) found = i
    })
    return found
  }
  for (const sd of [1, -1]) {
    for (const x of design.doorLines) {
      if (t.name === 'camper' && x < 0.5 && sd === -1) continue
      const li = loftAt(x)
      const s = section(li, x)
      side(x - 0.006 / L, x + 0.006 / L, s.b + 0.04, s.t - 0.015, sd, flatTrim, 1, 0.004, li)
    }
    for (const x of design.handles) {
      if (t.name === 'camper' && x < 0.5 && sd === -1) continue
      const li = loftAt(x)
      const s = section(li, x)
      side(x - 0.07 / L, x + 0.07 / L, s.t - 0.11, s.t - 0.08, sd, silver, 1, 0.009, li)
    }
  }

  addMirrors(b, kit, design, section)
  if (design.rails) addRails(b, design, section, design.rails, { hex: design.railHex ?? palette.carSilver })
  design.extras?.(b, kit)
  addWheels(b, t, r)

  const sx = L / 2 - 0.12
  const sz = hw - 0.06
  b.quad([-sx, 0.03, -sz], [sx, 0.03, -sz], [sx, 0.03, sz], [-sx, 0.03, sz], { hex: 0x3c3c3a }, [0, 1, 0])
  return b.geometry()
}

function addMirrors(b: BodyBuilder, k: Kit, design: Design, section: Kit['section']): void {
  const t = k.t
  const paintFlat: Finish = { hex: 0xffffff, paint: 1 }
  const mirrorGlass: Finish = { hex: palette.carGlass, light: 4 }
  for (const sd of [1, -1]) {
    if (design.mirror === 'bus') {
      const s = section(0, 1)
      const x = s.x
      const base: V3 = [x - 0.08, 0.86 * t.height, 0.86 * s.w * sd]
      const elbow: V3 = [x + 0.3, 0.84 * t.height, (s.w + 0.16) * sd]
      const foot: V3 = [x + 0.36, 0.76 * t.height, (s.w + 0.2) * sd]
      b.bar(base, elbow, 0.05, k.trim)
      b.bar(elbow, foot, 0.05, k.trim)
      const z0 = (s.w + 0.1) * sd
      const z1 = (s.w + 0.32) * sd
      b.box(x + 0.3, 0.52 * t.height, Math.min(z0, z1), x + 0.44, 0.76 * t.height, Math.max(z0, z1), k.trim)
      b.quad([x + 0.295, 0.53 * t.height, z0], [x + 0.295, 0.53 * t.height, z1], [x + 0.295, 0.75 * t.height, z1], [x + 0.295, 0.75 * t.height, z0], mirrorGlass, [-1, 0, 0])
      continue
    }
    const li = t.name === 'camper' ? 1 : 0
    const s = section(li, design.mirrorAt)
    const x = s.x
    const root = s.w * 0.965
    const big = design.mirror === 'van'
    const y0 = s.t + (big ? 0.1 : 0.05)
    const y1 = s.t + (big ? 0.42 : 0.19)
    const reach = big ? 0.3 : 0.2
    const out0 = (root + (big ? 0.08 : 0.03)) * sd
    const out1 = (s.w + reach) * sd
    const lo = Math.min(out0, out1)
    const hi = Math.max(out0, out1)
    const len = big ? 0.12 : 0.13
    b.hexa([
      [x - len * 0.4, y0, lo], [x + len * 0.6, y0 + 0.02, lo], [x + len * 0.6, y0 + 0.02, hi], [x - len * 0.4, y0, hi],
      [x - len * 0.4, y1, lo], [x + len * 0.6, y1 - 0.02, lo], [x + len * 0.6, y1 - 0.02, hi], [x - len * 0.4, y1, hi],
    ], big ? k.trim : paintFlat)
    const gx = x - len * 0.4 - 0.004
    b.quad([gx, y0 + 0.015, lo + 0.015 * sd], [gx, y0 + 0.015, hi - 0.015 * sd], [gx, y1 - 0.015, hi - 0.015 * sd], [gx, y1 - 0.015, lo + 0.015 * sd], mirrorGlass, [-1, 0, 0])
    b.bar([x, y0 + 0.02, root * sd], [x, y0 + 0.03, (root + 0.06) * sd], big ? 0.05 : 0.035, k.trim)
  }
}

function addRails(b: BodyBuilder, design: Design, section: Kit['section'], [x0, x1]: Range, f: Finish): void {
  const s0 = section(0, x0)
  const s1 = section(0, x1)
  const sm = section(0, (x0 + x1) / 2)
  const top = Math.max(s0.h, s1.h, sm.h) + design.crown * 0.3
  for (const sd of [1, -1]) {
    const z = (Math.min(s0.wr, s1.wr) - 0.1) * sd
    for (const s of [s0, sm, s1]) b.box(s.x - 0.05, s.h - 0.01, z - 0.02, s.x + 0.05, top + 0.05, z + 0.02, f)
    b.box(s0.x, top + 0.035, z - 0.016, s1.x, top + 0.07, z + 0.016, f)
  }
}

function addWheels(b: BodyBuilder, t: VehicleType, r: number): void {
  const bus = t.name === 'postbus'
  const steel = t.name === 'van' || t.name === 'camper' || bus
  const steps = bus ? 20 : steel ? 16 : 15
  const spoke = (k: number) => (steel ? k % 2 === 0 : k % 3 === 0)
  const tyreWidth = bus ? 0.3 : 0.2
  const rim = r * (bus ? 0.62 : 0.64)
  const hub = r * (steel ? 0.3 : 0.2)
  const hw = t.width / 2
  let group = 10
  for (const xa of [-t.wheelbase / 2, t.wheelbase / 2]) {
    for (const sd of [1, -1]) {
      const zo = (hw - 0.03) * sd
      const zi = (hw - 0.03 - tyreWidth) * sd
      const zc = (zo + zi) / 2
      const kind = xa > 0 ? 2 : 1
      const g = group++
      const tyre: Finish = { hex: palette.carTyre, group: g, wheel: [xa, r, zc, kind] }
      const tread: Finish = { ...tyre }
      const rimLip: Finish = { hex: palette.carRim, group: 0, wheel: [xa, r, zc, kind], light: 6 }
      const spokeF: Finish = { hex: palette.carRim, group: 0, wheel: [xa, r, zc, kind], light: 6 }
      const gapF: Finish = { hex: palette.carRimShade, group: 0, wheel: [xa, r, zc, kind], light: 6 }
      const inward = -sd
      const ring = (rad: number, z: number, a: number): V3 => [xa + Math.cos(a) * rad, r + Math.sin(a) * rad, z]
      const hubPoint: V3 = [xa, r, zo + inward * 0.02]
      for (let k = 0; k < steps; k++) {
        const a0 = (k / steps) * Math.PI * 2
        const a1 = ((k + 1) / steps) * Math.PI * 2
        const am = (a0 + a1) / 2
        const radial: V3 = [Math.cos(am), Math.sin(am), 0]
        const profileRings: [number, number][] = [
          [r * 0.93, zo],
          [r * 0.99, zo + inward * 0.03],
          [r, zo + inward * (tyreWidth * 0.5)],
          [r * 0.99, zi - inward * 0.03],
          [r * 0.93, zi],
        ]
        for (let q = 0; q + 1 < profileRings.length; q++) {
          const [ra, za] = profileRings[q]!
          const [rb, zb] = profileRings[q + 1]!
          b.quad(ring(ra, za, a0), ring(ra, za, a1), ring(rb, zb, a1), ring(rb, zb, a0), tread, radial)
        }
        const out: V3 = [0, 0, sd]
        b.quad(ring(r * 0.93, zo, a0), ring(r * 0.93, zo, a1), ring(r * 0.8, zo - inward * 0.008, a1), ring(r * 0.8, zo - inward * 0.008, a0), tyre, out)
        b.quad(ring(r * 0.8, zo - inward * 0.008, a0), ring(r * 0.8, zo - inward * 0.008, a1), ring(rim, zo, a1), ring(rim, zo, a0), tyre, out)
        b.quad(ring(rim, zo, a0), ring(rim, zo, a1), ring(rim * 0.9, zo + inward * 0.012, a1), ring(rim * 0.9, zo + inward * 0.012, a0), rimLip, out)
        const face = spoke(k) ? spokeF : gapF
        const depth = spoke(k) ? 0.02 : 0.045
        b.quad(ring(rim * 0.9, zo + inward * 0.012, a0), ring(rim * 0.9, zo + inward * 0.012, a1), ring(hub, zo + inward * depth, a1), ring(hub, zo + inward * depth, a0), face, out)
        b.tri(ring(hub, zo + inward * depth, a0), ring(hub, zo + inward * depth, a1), hubPoint, rimLip, out)
      }
    }
  }
}

function postbusExtras(b: BodyBuilder, k: Kit): void {
  const t = k.t
  const H = t.height
  const L = t.length
  const front = k.section(0, 1)
  const back = k.section(0, 0)
  const trim = k.trim
  const sign: Finish = { hex: palette.busSign, light: 7 }
  const windscreen: Finish = { hex: palette.carGlass, light: 5 }
  const head: Finish = { hex: palette.carHeadlight, light: 1 }
  const horn: Finish = { hex: palette.postbusHorn }
  const stripe: Finish = { hex: palette.postbusStripe }
  const plate: Finish = { hex: palette.carPlate }
  const w = front.w
  for (const sd of [1, -1]) {
    k.cap(front, 1, 0.31 * H, 0.885 * H, 0, 0.96 * w * sd, trim, 0.004)
    k.cap(front, 1, 0.33 * H, 0.865 * H, 0, 0.93 * w * sd, windscreen, 0.008)
    k.cap(front, 1, 0.878 * H, 0.95 * H, 0, 0.62 * w * sd, sign, 0.011)
    k.cap(front, 1, 0.12 * H, 0.185 * H, 0.62 * w * sd, 0.92 * w * sd, head, 0.008)
    k.cap(front, 1, 0.03, 0.1 * H, 0, 0.98 * w * sd, trim, 0.008)
    k.cap(front, 1, 0.2 * H, 0.245 * H, 0, 0.26 * sd, plate, 0.009)
    k.cap(back, -1, 0.62 * H, 0.9 * H, 0, 0.82 * w * sd, windscreen, 0.008)
    for (let y = 0.2; y < 0.46; y += 0.045) k.cap(back, -1, y * H, (y + 0.022) * H, 0, 0.6 * w * sd, trim, 0.008)
    k.cap(back, -1, 0.14 * H, 0.52 * H, 0.8 * w * sd, 0.95 * w * sd, k.tail, 0.008)
    k.cap(back, -1, 0.03, 0.1 * H, 0, 0.98 * w * sd, trim, 0.008)
    k.cap(back, -1, 0.12 * H, 0.165 * H, 0, 0.26 * sd, plate, 0.009)
    const doors = sd === 1 ? [[0.475, 0.565], [0.84, 0.935]] : []
    let from = 0.012
    for (const [a, c] of [...doors, [0.988, 0.988]]) {
      const segments = Math.max(1, Math.round(((a! - from) * L) / 0.8))
      k.side(from, a!, back.t - 0.2, back.t - 0.12, sd, stripe, segments, 0.006)
      from = c!
    }
    if (sd === 1) {
      for (const [a, c] of doors) {
        for (const x of [a!, (a! + c!) / 2, c!]) k.side(x - 0.012 / L, x + 0.012 / L, back.b + 0.03, back.gt, 1, trim, 1, 0.007)
      }
    }
    postHorn(b, k, 0.35, back.b + 0.55 * (back.t - back.b), sd, horn)
  }
  for (const z of [-0.55, 0.35]) b.bar([front.x + 0.02, 0.35 * H, z], [front.x + 0.02, 0.37 * H, z + 0.75], 0.025, trim)
  const roof = back.h + k.design.crown
  b.box(-1.5, roof - 0.04, -0.85, 1.2, roof + 0.22, 0.85, { hex: palette.carWhite })
  for (const x of [-4, 3.2]) b.box(x - 0.35, roof - 0.03, -0.35, x + 0.35, roof + 0.07, 0.35, { hex: palette.carSilver })
}

function postHorn(b: BodyBuilder, k: Kit, xf: number, y: number, sd: number, f: Finish): void {
  const s = k.section(0, xf)
  const z = (surfaceZ(s, y, k.design.crown) + 0.008) * sd
  const out: V3 = [0, 0, sd]
  const cx = s.x
  const ro = 0.2
  const ri = 0.14
  const p = (dx: number, dy: number): V3 => [cx + dx, y + dy, z]
  const n = 16
  for (let q = 0; q < n; q++) {
    const a0 = (q / n) * Math.PI * 2
    const a1 = ((q + 1) / n) * Math.PI * 2
    b.quad(p(Math.cos(a0) * ro, Math.sin(a0) * ro), p(Math.cos(a1) * ro, Math.sin(a1) * ro), p(Math.cos(a1) * ri, Math.sin(a1) * ri), p(Math.cos(a0) * ri, Math.sin(a0) * ri), f, out)
  }
  b.quad(p(ri, -0.03), p(ro + 0.1, -0.03), p(ro + 0.1, 0.03), p(ri, 0.03), f, out)
  b.quad(p(ro + 0.1, -0.04), p(ro + 0.36, -0.15), p(ro + 0.36, 0.15), p(ro + 0.1, 0.04), f, out)
  b.quad(p(ro + 0.34, -0.17), p(ro + 0.4, -0.17), p(ro + 0.4, 0.17), p(ro + 0.34, 0.17), f, out)
  b.quad(p(-ro - 0.14, -0.018), p(-ri, -0.018), p(-ri, 0.018), p(-ro - 0.14, 0.018), f, out)
  b.quad(p(-ro - 0.17, -0.035), p(-ro - 0.13, -0.035), p(-ro - 0.13, 0.035), p(-ro - 0.17, 0.035), f, out)
}

export function carDetailGeometries(): BufferGeometry[] {
  return VEHICLES.map(carDetailGeometry)
}
