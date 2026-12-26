// Metres, +z forward, +y up, feet at y = 0; birds and wings centred.
import { BufferAttribute, BufferGeometry, Color, Vector3 } from 'three'
import { LIFE_ATTRIBUTES } from '../../../materials/nodes/life'
import { palette } from '../../../palette'
import { bakePose, HIP_JOINT, personGeometry, PILOT_LOOK, type BakedPose } from './people'

type V = [number, number, number]

class Shape {
  private readonly position: number[] = []
  private readonly normal: number[] = []
  private readonly color: number[] = []
  private readonly tint: number[] = []
  private readonly c = new Color()
  private readonly a = new Vector3()
  private readonly b = new Vector3()
  private readonly n = new Vector3()

  /**
   * @param linear Colours are converted to linear once. Without it they are
   *   converted twice, which darkens them; the people's colours expect that.
   */
  constructor(private readonly linear = false) {}

  /** One triangle, counter-clockwise seen from its front. */
  tri(p: V, q: V, r: V, hex: number, tint = 0): void {
    this.a.set(q[0] - p[0], q[1] - p[1], q[2] - p[2])
    this.b.set(r[0] - p[0], r[1] - p[1], r[2] - p[2])
    this.n.crossVectors(this.a, this.b)
    if (this.n.lengthSq() < 1e-16) return
    this.n.normalize()
    this.c.setHex(hex)
    if (!this.linear) this.c.convertSRGBToLinear()
    for (const v of [p, q, r]) {
      this.position.push(v[0], v[1], v[2])
      this.normal.push(this.n.x, this.n.y, this.n.z)
      this.color.push(this.c.r, this.c.g, this.c.b)
      this.tint.push(tint)
    }
  }

  quad(p: V, q: V, r: V, s: V, hex: number, tint = 0): void {
    this.tri(p, q, r, hex, tint)
    this.tri(p, r, s, hex, tint)
  }

  triFacing(p: V, q: V, r: V, dir: V, hex: number, tint = 0): void {
    const ux = q[0] - p[0]
    const uy = q[1] - p[1]
    const uz = q[2] - p[2]
    const vx = r[0] - p[0]
    const vy = r[1] - p[1]
    const vz = r[2] - p[2]
    const dot = (uy * vz - uz * vy) * dir[0] + (uz * vx - ux * vz) * dir[1] + (ux * vy - uy * vx) * dir[2]
    if (dot >= 0) this.tri(p, q, r, hex, tint)
    else this.tri(p, r, q, hex, tint)
  }

  quadFacing(p: V, q: V, r: V, s: V, dir: V, hex: number, tint = 0): void {
    this.triFacing(p, q, r, dir, hex, tint)
    this.triFacing(p, r, s, dir, hex, tint)
  }

  tube(p: V, q: V, rp: number, rq: number, sides: number, hex: number, tint = 0): void {
    const axis = new Vector3(q[0] - p[0], q[1] - p[1], q[2] - p[2])
    if (axis.lengthSq() < 1e-12) return
    axis.normalize()
    const ref = Math.abs(axis.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0)
    const e1 = new Vector3().crossVectors(axis, ref).normalize()
    const e2 = new Vector3().crossVectors(axis, e1)
    const at = (c: V, r: number, k: number): V => {
      const a = (k / sides) * Math.PI * 2
      const x = Math.cos(a) * r
      const y = Math.sin(a) * r
      return [c[0] + e1.x * x + e2.x * y, c[1] + e1.y * x + e2.y * y, c[2] + e1.z * x + e2.z * y]
    }
    for (let k = 0; k < sides; k++) {
      const a = (k + 0.5) / sides * Math.PI * 2
      const out: V = [e1.x * Math.cos(a) + e2.x * Math.sin(a), e1.y * Math.cos(a) + e2.y * Math.sin(a), e1.z * Math.cos(a) + e2.z * Math.sin(a)]
      this.quadFacing(at(p, rp, k), at(p, rp, k + 1), at(q, rq, k + 1), at(q, rq, k), out, hex, tint)
    }
  }

  line(p: V, q: V, width: number, hex: number): void {
    this.tube(p, q, width / 2, width / 2, 3, hex)
  }

  ball(c: V, rx: number, ry: number, rz: number, segments: number, rings: number, hex: number, dome = false): void {
    const point = (i: number, j: number): V => {
      const lat = dome ? (j / rings) * (Math.PI / 2) : (j / rings) * Math.PI - Math.PI / 2
      const lon = (i / segments) * Math.PI * 2
      return [c[0] + Math.cos(lat) * Math.cos(lon) * rx, c[1] + Math.sin(lat) * ry, c[2] + Math.cos(lat) * Math.sin(lon) * rz]
    }
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < segments; i++) {
        const a = point(i, j)
        const b = point(i + 1, j)
        const d = point(i + 1, j + 1)
        const e = point(i, j + 1)
        const m: V = [(a[0] + d[0]) / 2 - c[0], (a[1] + d[1]) / 2 - c[1], (a[2] + d[2]) / 2 - c[2]]
        this.quadFacing(a, b, d, e, m, hex)
      }
    }
  }

  sheet(p: V, q: V, r: V, s: V, hex: number, tint = 0): void {
    this.quad(p, q, r, s, hex, tint)
    this.quad(p, s, r, q, hex, tint)
  }

  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, hex: number, tint = 0, top = 1): void {
    const cx = (x0 + x1) / 2
    const cz = (z0 + z1) / 2
    const tx = (x: number) => cx + (x - cx) * top
    const tz = (z: number) => cz + (z - cz) * top
    const b: V[] = [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]]
    const t: V[] = [[tx(x0), y1, tz(z0)], [tx(x1), y1, tz(z0)], [tx(x1), y1, tz(z1)], [tx(x0), y1, tz(z1)]]
    this.quad(t[0]!, t[3]!, t[2]!, t[1]!, hex, tint)
    this.quad(b[0]!, b[1]!, b[2]!, b[3]!, hex, tint)
    this.quad(b[3]!, b[2]!, t[2]!, t[3]!, hex, tint)
    this.quad(b[1]!, b[0]!, t[0]!, t[1]!, hex, tint)
    this.quad(b[2]!, b[1]!, t[1]!, t[2]!, hex, tint)
    this.quad(b[0]!, b[3]!, t[3]!, t[0]!, hex, tint)
  }

  merge(geometry: BufferGeometry, offset: V): void {
    const position = geometry.getAttribute('position')
    const normal = geometry.getAttribute('normal')
    const color = geometry.getAttribute('color')
    const tint = geometry.getAttribute(LIFE_ATTRIBUTES.tint)
    for (let i = 0; i < position.count; i++) {
      this.position.push(position.getX(i) + offset[0], position.getY(i) + offset[1], position.getZ(i) + offset[2])
      this.normal.push(normal.getX(i), normal.getY(i), normal.getZ(i))
      this.color.push(color.getX(i), color.getY(i), color.getZ(i))
      this.tint.push(tint.getX(i))
    }
  }

  build(): BufferGeometry {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3))
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.normal), 3))
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.color), 3))
    g.setAttribute(LIFE_ATTRIBUTES.tint, new BufferAttribute(new Float32Array(this.tint), 1))
    g.computeBoundingSphere()
    return g
  }
}

/** Canopy arc radius and half its angle, in metres and radians: 8.8 m projected span, the tips 1.8 m below the middle. */
const ARC_RADIUS = 6.2
const ARC_HALF = 0.78
const ROOT_CHORD = 2.6
const TIP_SHARE = 0.42
export const PILOT_DROP = 6.6

/** `u` 0 to 1 across the span, `s` 0 at the leading edge to 1 at the trailing edge, `h` metres out from the chord line. */
function canopyPoint(u: number, s: number, h: number): V {
  const t = 2 * u - 1
  const a = t * ARC_HALF
  const chord = chordAt(u)
  // Quarter chord straight across, so the leading edge sweeps back at the tips.
  const z = chord * (0.25 - s)
  // A little trailing edge droop, as a wing trimmed with light brake.
  const droop = -0.12 * chord * s * s * s
  const r = ARC_RADIUS + h + droop
  return [Math.sin(a) * r, Math.cos(a) * r - ARC_RADIUS, z]
}

/** Half thickness of the airfoil at `s`, as a share of the chord (a NACA 4-digit profile, 17 percent thick). */
function thickness(s: number): number {
  return 5 * 0.17 * (0.2969 * Math.sqrt(s) - 0.126 * s - 0.3516 * s * s + 0.2843 * s ** 3 - 0.1036 * s ** 4)
}

function radial(u: number, sign = 1): V {
  const a = (2 * u - 1) * ARC_HALF
  return [Math.sin(a) * sign, Math.cos(a) * sign, 0]
}

function chordAt(u: number): number {
  const t = 2 * u - 1
  return ROOT_CHORD * Math.sqrt(1 - (1 - TIP_SHARE * TIP_SHARE) * t * t)
}

function cellColour(i: number, cells: number): [number, number] {
  const fromTip = Math.min(i, cells - 1 - i)
  if (fromTip < 2) return [palette.wingAccent, 0]
  const band = Math.round(cells * 0.22)
  if (fromTip === band || fromTip === band + 1) return [palette.wingEdge, 0]
  return [0xffffff, 1]
}

/** 8.8 m across in plan. Origin at the canopy's middle, the pilot `PILOT_DROP` below. */
export function paragliderGeometry(near = true): BufferGeometry {
  const s = new Shape(true)
  const cells = near ? 30 : 10
  const upper = near ? [0, 0.025, 0.08, 0.17, 0.3, 0.45, 0.62, 0.8, 1] : [0, 0.12, 0.35, 0.65, 1]
  const lower = near ? [1, 0.7, 0.4, 0.18, 0.1] : [1, 0.5, 0.1]
  const t = (sv: number, u: number) => thickness(sv) * chordAt(u)
  for (let i = 0; i < cells; i++) {
    const [hex, tint] = cellColour(i, cells)
    const cuts = near ? [i / cells, (i + 0.5) / cells, (i + 1) / cells] : [i / cells, (i + 1) / cells]
    for (let k = 0; k + 1 < cuts.length; k++) {
      const u0 = cuts[k]!
      const u1 = cuts[k + 1]!
      const bulge = (u: number) => (near && Math.abs(u - (i + 0.5) / cells) < 1e-6 ? 1 : 0)
      const top = (u: number, sv: number): V => canopyPoint(u, sv, t(sv, u) * (1 + 0.1 * bulge(u)) + 0.035 * bulge(u) * Math.sin(Math.PI * Math.min(1, sv * 1.2)))
      const bottom = (u: number, sv: number): V => canopyPoint(u, sv, -t(sv, u) * 0.45 - 0.02 * bulge(u) * Math.sin(Math.PI * sv))
      for (let q = 0; q + 1 < upper.length; q++) {
        const a = upper[q]!
        const b = upper[q + 1]!
        const edge = a < 0.1 && tint === 1
        s.quadFacing(top(u0, a), top(u0, b), top(u1, b), top(u1, a), radial((u0 + u1) / 2), edge ? palette.wingEdge : hex, edge ? 0 : tint)
      }
      for (let q = 0; q + 1 < lower.length; q++) {
        const a = lower[q]!
        const b = lower[q + 1]!
        s.quadFacing(bottom(u0, a), bottom(u0, b), bottom(u1, b), bottom(u1, a), radial((u0 + u1) / 2, -1), tint ? 0xb4b4b4 : hex, tint)
      }
      const m = lower[lower.length - 1]!
      const inward = radial((u0 + u1) / 2, -0.4)
      const forward: V = [inward[0], inward[1], 1]
      s.quadFacing(bottom(u0, m), top(u0, 0.012), top(u1, 0.012), bottom(u1, m), forward, 0x3a3a3a, tint)
      s.quadFacing(top(u0, 0.012), top(u0, 0), top(u1, 0), top(u1, 0.012), [0, 0, 1], tint ? 0xd0d0d0 : hex, tint)
    }
  }
  for (const u of [0, 1]) {
    const rib: V[] = []
    for (const sv of upper) rib.push(canopyPoint(u, sv, t(sv, u)))
    for (const sv of lower) rib.push(canopyPoint(u, sv, -t(sv, u) * 0.45))
    const centre = canopyPoint(u, 0.35, 0)
    const a = (2 * u - 1) * ARC_HALF
    const outward: V = [Math.cos(a) * (u === 0 ? -1 : 1), -Math.sin(a) * (u === 0 ? -1 : 1), 0]
    for (let q = 0; q < rib.length; q++) s.triFacing(centre, rib[q]!, rib[(q + 1) % rib.length]!, outward, palette.wingAccent)
  }

  const seat = -PILOT_DROP
  const riser = (side: number, row: number): V => [side * 0.22, seat + 0.62, 0.1 - row * 0.05]
  if (near) {
    // Lines in rows A to D and the brake lines to the trailing edge; the top
    // lines meet in threes at a cascade, the cascades run to the risers.
    const rows = [0.08, 0.3, 0.55, 0.78]
    for (const side of [-1, 1]) {
      for (let row = 0; row < rows.length; row++) {
        for (let g = 0; g < 4; g++) {
          const tops: V[] = []
          for (let j = 0; j < 3; j++) {
            const rib = Math.min(cells / 2 - 1, g * 4 + j + 1)
            const u = 0.5 + (side * (rib + 0.5)) / cells
            tops.push(canopyPoint(u, rows[row]!, -t(rows[row]!, u) * 0.45))
          }
          const r = riser(side, row)
          const mid = tops[1]!
          const cascade: V = [r[0] + (mid[0] - r[0]) * 0.62, r[1] + (mid[1] - r[1]) * 0.62, r[2] + (mid[2] - r[2]) * 0.62]
          for (const p of tops) s.line(cascade, p, 0.012, palette.paragliderLine)
          s.line(r, cascade, 0.018, row === 0 ? palette.jacketOrange : palette.paragliderLine)
        }
      }
      const hand: V = [side * 0.3, seat + 1.02, 0.02]
      const fan: V = [side * 1.5, -2.6, -1.6]
      s.line(hand, fan, 0.014, palette.paragliderLine)
      for (let j = 0; j < 5; j++) {
        const u = 0.5 + (side * (3 + j * 3)) / cells
        s.line(fan, canopyPoint(u, 1, 0), 0.01, palette.paragliderLine)
      }
      s.line([side * 0.22, seat + 0.5, 0.05], riser(side, 1), 0.035, palette.harness)
    }
    pilot(s, seat)
  } else {
    for (const side of [-1, 1]) {
      const tip = canopyPoint(side < 0 ? 0.1 : 0.9, 0.3, 0)
      const mid = canopyPoint(side < 0 ? 0.35 : 0.65, 0.3, 0)
      const r: V = [side * 0.2, seat + 0.6, 0]
      s.tri(r, tip, mid, palette.paragliderLine)
      s.tri(r, mid, tip, palette.paragliderLine)
    }
    s.box(-0.22, 0.22, seat - 0.25, seat + 0.5, -0.3, 0.35, palette.harness)
    s.box(-0.13, 0.13, seat + 0.5, seat + 0.8, -0.1, 0.14, palette.helmet)
  }
  return s.build()
}

const PILOT_POSE: BakedPose = { thigh: 1.42, knee: 1.25, arm: 1.9, elbow: 1.1, spread: -0.2, inward: 0, lean: -0.22 }

function pilot(s: Shape, seat: number): void {
  const harness = palette.harness
  const body = bakePose(personGeometry(PILOT_LOOK, true, false), PILOT_POSE)
  s.merge(body, [-HIP_JOINT[0], seat + 0.1 - HIP_JOINT[1], -0.08 - HIP_JOINT[2]])
  body.dispose()
  s.box(-0.24, 0.24, seat - 0.12, seat + 0.02, -0.3, 0.24, harness)
  s.box(-0.25, 0.25, seat - 0.05, seat + 0.58, -0.44, -0.24, harness, 0, 0.9)
  s.box(-0.18, 0.18, seat - 0.24, seat - 0.1, -0.32, 0.12, palette.jacketOrange)
  for (const side of [-1, 1]) s.line([side * 0.2, seat + 0.02, 0.1], [side * 0.22, seat + 0.55, -0.05], 0.04, harness)
}

/** 2.1 m across. Origin at the body's centre. */
export function soaringEagleGeometry(): BufferGeometry {
  const s = new Shape()
  const dark = palette.eagleBrown
  const nose: V = [0, 0, 0.5]
  const tail: V = [0, 0.02, -0.35]
  const ring: V[] = [[0.09, 0, 0.05], [0, 0.08, 0.05], [-0.09, 0, 0.05], [0, -0.08, 0.05]]
  for (let k = 0; k < 4; k++) {
    const a = ring[k]!
    const b = ring[(k + 1) % 4]!
    s.tri(nose, a, b, k === 1 || k === 0 ? palette.eagleGold : dark)
    s.tri(tail, b, a, dark)
  }
  s.tri([0, -0.01, 0.52], [0.025, -0.02, 0.44], [-0.025, -0.02, 0.44], palette.eagleGold)
  s.tri([0, -0.01, 0.52], [-0.025, -0.02, 0.44], [0.025, -0.02, 0.44], palette.eagleGold)
  for (const side of [-1, 1]) {
    const lift = 0.14
    const root0: V = [side * 0.06, 0.02, 0.14]
    const root1: V = [side * 0.06, 0.02, -0.18]
    const elbow0: V = [side * 0.55, 0.02 + lift * 0.5, 0.16]
    const elbow1: V = [side * 0.55, 0.02 + lift * 0.5, -0.24]
    const hand0: V = [side * 0.92, 0.02 + lift, 0.08]
    const hand1: V = [side * 0.92, 0.02 + lift, -0.2]
    s.sheet(root0, elbow0, elbow1, root1, dark)
    s.sheet(elbow0, hand0, hand1, elbow1, dark)
    for (let f = 0; f < 5; f++) {
      const z = 0.06 - f * 0.065
      const spread = (f - 2) * 0.09
      const base0: V = [hand0[0], hand0[1], z]
      const base1: V = [hand0[0], hand0[1], z - 0.05]
      const tip: V = [side * (1.05 + 0.03 * Math.cos(spread)), hand0[1] + 0.03, z - 0.02 + spread * 0.5]
      s.tri(base0, tip, base1, dark)
      s.tri(base0, base1, tip, dark)
    }
  }
  s.sheet([-0.06, 0.02, -0.3], [0.06, 0.02, -0.3], [0.13, 0.03, -0.62], [-0.13, 0.03, -0.62], palette.eagleTail)
  return s.build()
}

/** 0.75 m across. */
export function choughGeometry(): BufferGeometry {
  const s = new Shape()
  const black = palette.chough
  s.quad([0, 0.04, 0.2], [0.05, 0, 0], [0, -0.04, -0.12], [-0.05, 0, 0], black)
  s.quad([0, 0.04, 0.2], [-0.05, 0, 0], [0, -0.04, -0.12], [0.05, 0, 0], black)
  s.tri([0, 0.01, 0.28], [0.015, 0.0, 0.2], [-0.015, 0.0, 0.2], palette.choughBill)
  s.tri([0, 0.01, 0.28], [-0.015, 0.0, 0.2], [0.015, 0.0, 0.2], palette.choughBill)
  for (const side of [-1, 1]) {
    s.sheet([side * 0.03, 0.01, 0.08], [side * 0.37, 0.05, 0.02], [side * 0.36, 0.05, -0.08], [side * 0.03, 0.01, -0.06], black)
  }
  s.sheet([-0.03, 0, -0.1], [0.03, 0, -0.1], [0.06, 0, -0.24], [-0.06, 0, -0.24], black)
  s.tri([0.01, -0.03, -0.02], [0.02, -0.05, -0.1], [0.0, -0.05, -0.1], palette.choughLeg)
  return s.build()
}
