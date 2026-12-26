// `aPaint` marks the body faces the instance colour paints, `aLight` the lamps.
import { BufferAttribute, BufferGeometry, Color } from 'three/webgpu'
import { palette } from '../../palette'
import { VEHICLES, type VehicleType } from '../../roads/traffic'
import { LIGHT_ATTRIBUTE, PAINT_ATTRIBUTE, WHEEL_ATTRIBUTE } from '../../materials/nodes/roads'

/** `side` is glass along the belt band, `top` glass on the top band. */
interface Station {
  x: number
  bottom: number
  belt: number
  top: number
  body: number
  roof: number
  side: boolean
  topGlass: boolean
}

type Row = [number, number, number, number, number, number, number, number]

function stations(t: VehicleType, rows: Row[]): Station[] {
  return rows.map(([x, bottom, belt, top, body, roof, side, glass]) => ({
    x: x * t.length,
    bottom: bottom * t.height,
    belt: belt * t.height,
    top: top * t.height,
    body: body * t.width * 0.5,
    roof: roof * t.width * 0.5,
    side: side === 1,
    topGlass: glass === 1,
  }))
}

/** x, bottom, belt, top (share of height), body and roof half-width (share of half width), side glass, top glass. */
const SHAPES: Record<VehicleType['name'], Row[]> = {
  hatchback: [
    [0, 0.2, 0.52, 0.56, 0.9, 0.86, 0, 0],
    [0.03, 0.18, 0.6, 0.72, 0.98, 0.9, 0, 1],
    [0.1, 0.18, 0.64, 0.97, 1, 0.8, 1, 0],
    [0.62, 0.18, 0.64, 1, 1, 0.82, 0, 1],
    [0.76, 0.18, 0.64, 0.66, 1, 0.94, 0, 0],
    [0.97, 0.18, 0.58, 0.6, 0.96, 0.92, 0, 0],
    [1, 0.22, 0.48, 0.52, 0.9, 0.86, 0, 0],
  ],
  estate: [
    [0, 0.2, 0.52, 0.58, 0.9, 0.86, 0, 0],
    [0.025, 0.18, 0.6, 0.78, 0.98, 0.9, 0, 1],
    [0.07, 0.18, 0.63, 0.96, 1, 0.82, 1, 0],
    [0.64, 0.18, 0.64, 1, 1, 0.82, 0, 1],
    [0.76, 0.18, 0.64, 0.66, 1, 0.94, 0, 0],
    [0.97, 0.18, 0.58, 0.6, 0.96, 0.92, 0, 0],
    [1, 0.22, 0.48, 0.52, 0.9, 0.86, 0, 0],
  ],
  suv: [
    [0, 0.22, 0.54, 0.6, 0.92, 0.88, 0, 0],
    [0.03, 0.2, 0.62, 0.76, 0.98, 0.92, 0, 1],
    [0.08, 0.2, 0.64, 0.97, 1, 0.84, 1, 0],
    [0.66, 0.2, 0.64, 1, 1, 0.84, 0, 1],
    [0.78, 0.2, 0.64, 0.68, 1, 0.96, 0, 0],
    [0.97, 0.2, 0.6, 0.64, 0.97, 0.94, 0, 0],
    [1, 0.24, 0.5, 0.56, 0.92, 0.88, 0, 0],
  ],
  van: [
    [0, 0.14, 0.4, 0.96, 0.98, 0.94, 0, 0],
    [0.02, 0.13, 0.42, 1, 1, 0.94, 0, 0],
    [0.7, 0.13, 0.42, 1, 1, 0.94, 1, 0],
    [0.8, 0.13, 0.45, 0.92, 1, 0.9, 0, 1],
    [0.9, 0.13, 0.45, 0.5, 1, 0.94, 0, 0],
    [0.98, 0.14, 0.42, 0.45, 0.97, 0.92, 0, 0],
    [1, 0.16, 0.36, 0.4, 0.9, 0.86, 0, 0],
  ],
  camper: [
    [0, 0.14, 0.45, 0.94, 0.98, 0.96, 0, 0],
    [0.02, 0.12, 0.46, 1, 1, 0.97, 0, 0],
    [0.3, 0.12, 0.46, 1, 1, 0.97, 1, 0],
    [0.45, 0.12, 0.46, 1, 1, 0.97, 0, 0],
    [0.86, 0.12, 0.46, 1, 1, 0.97, 0, 0],
    // The bed over the cab, then the cab's windscreen under it.
    [0.93, 0.12, 0.42, 0.8, 0.92, 0.88, 0, 1],
    [0.98, 0.13, 0.38, 0.5, 0.9, 0.86, 0, 0],
    [1, 0.15, 0.3, 0.34, 0.86, 0.82, 0, 0],
  ],
  postbus: [
    [0, 0.1, 0.34, 0.95, 0.98, 0.96, 0, 0],
    [0.01, 0.1, 0.36, 1, 1, 0.96, 0, 0],
    [0.08, 0.1, 0.36, 1, 1, 0.96, 1, 0],
    [0.94, 0.1, 0.36, 1, 1, 0.96, 0, 1],
    [0.99, 0.1, 0.3, 0.97, 0.99, 0.95, 0, 0],
    [1, 0.11, 0.26, 0.9, 0.97, 0.93, 0, 0],
  ],
}

export const WHEEL_RADIUS: Record<VehicleType['name'], number> = { hatchback: 0.31, estate: 0.32, suv: 0.36, van: 0.34, camper: 0.36, postbus: 0.5 }

class Builder {
  readonly position: number[] = []
  readonly color: number[] = []
  readonly paint: number[] = []
  readonly light: number[] = []
  private readonly c = new Color()

  tri(a: number[], b: number[], c: number[], hex: number, paint = 0, light = 0): void {
    this.position.push(...a, ...b, ...c)
    this.c.setHex(hex)
    for (let k = 0; k < 3; k++) {
      this.color.push(this.c.r, this.c.g, this.c.b)
      this.paint.push(paint)
      this.light.push(light)
    }
  }

  /** Quad a b c d, counter-clockwise seen from outside. */
  quad(a: number[], b: number[], c: number[], d: number[], hex: number, paint = 0, light = 0): void {
    this.tri(a, b, c, hex, paint, light)
    this.tri(a, c, d, hex, paint, light)
  }

  /** So the lighting never sees an inside. */
  orient(mid: number): void {
    const p = this.position
    for (let t = 0; t < p.length; t += 9) {
      const ux = p[t + 3]! - p[t]!
      const uy = p[t + 4]! - p[t + 1]!
      const uz = p[t + 5]! - p[t + 2]!
      const vx = p[t + 6]! - p[t]!
      const vy = p[t + 7]! - p[t + 1]!
      const vz = p[t + 8]! - p[t + 2]!
      const nx = uy * vz - uz * vy
      const ny = uz * vx - ux * vz
      const nz = ux * vy - uy * vx
      const cy = (p[t + 1]! + p[t + 4]! + p[t + 7]!) / 3
      const cz = (p[t + 2]! + p[t + 5]! + p[t + 8]!) / 3
      const cx = (p[t]! + p[t + 3]! + p[t + 6]!) / 3
      const ground = cy < 0.05 && Math.abs(ny) > 0.9 * Math.hypot(nx, ny, nz)
      // Out from the axis across; along the end caps, out along x.
      const across = Math.abs(nx) > 0.8 * Math.hypot(nx, ny, nz) ? nx * cx : ny * (cy - mid) + nz * cz
      const wrong = ground ? ny < 0 : across < 0
      if (!wrong) continue
      for (let k = 0; k < 3; k++) {
        const a = p[t + 3 + k]!
        p[t + 3 + k] = p[t + 6 + k]!
        p[t + 6 + k] = a
      }
    }
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3))
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.color), 3))
    g.setAttribute(PAINT_ATTRIBUTE, new BufferAttribute(new Float32Array(this.paint), 1))
    g.setAttribute(LIGHT_ATTRIBUTE, new BufferAttribute(new Float32Array(this.light), 1))
    g.setAttribute(WHEEL_ATTRIBUTE, new BufferAttribute(new Float32Array((this.position.length / 3) * 4), 4))
    g.computeVertexNormals()
    return g
  }
}

function profile(s: Station): [number, number][] {
  const c = Math.min(0.08, (s.belt - s.bottom) * 0.3)
  const r = Math.min(0.1, (s.top - s.belt) * 0.25, s.roof * 0.2)
  return [
    [s.body - c, s.bottom],
    [s.body, s.bottom + c],
    [s.body, s.belt],
    [s.roof, s.top - r],
    [s.roof - r, s.top],
    [0, s.top],
  ]
}

export function carGeometry(t: VehicleType): BufferGeometry {
  const b = new Builder()
  const st = stations(t, SHAPES[t.name])
  const x0 = -t.length / 2
  const trim = palette.carTrim
  const glass = palette.carGlass
  const white = 0xffffff
  for (let i = 0; i + 1 < st.length; i++) {
    const s0 = st[i]!
    const s1 = st[i + 1]!
    const p0 = profile(s0)
    const p1 = profile(s1)
    for (const side of [1, -1]) {
      for (let k = 0; k + 1 < p0.length; k++) {
        const a = [x0 + s0.x, p0[k]![1], p0[k]![0] * side]
        const bb = [x0 + s1.x, p1[k]![1], p1[k]![0] * side]
        const c = [x0 + s1.x, p1[k + 1]![1], p1[k + 1]![0] * side]
        const d = [x0 + s0.x, p0[k + 1]![1], p0[k + 1]![0] * side]
        let hex = white
        let paint = 1
        if (k === 0) {
          hex = trim
          paint = 0
        } else if (k === 2 && s0.side) {
          hex = glass
          paint = 0
        } else if (k >= 2 && s0.topGlass) {
          hex = glass
          paint = 0
        }
        const light = hex === glass ? 4 : 0
        if (side === 1) b.quad(a, d, c, bb, hex, paint, light)
        else b.quad(a, bb, c, d, hex, paint, light)
      }
    }
    const l0 = p0[0]!
    const l1 = p1[0]!
    b.quad([x0 + s0.x, l0[1], -l0[0]], [x0 + s1.x, l1[1], -l1[0]], [x0 + s1.x, l1[1], l1[0]], [x0 + s0.x, l0[1], l0[0]], trim)
  }
  for (const [s, facing] of [[st[0]!, -1], [st[st.length - 1]!, 1]] as const) {
    const p = profile(s)
    const x = x0 + s.x
    const ring: number[][] = []
    for (let k = 0; k < p.length; k++) ring.push([x, p[k]![1], p[k]![0]])
    for (let k = p.length - 1; k >= 0; k--) ring.push([x, p[k]![1], -p[k]![0]])
    const centre = [x, (s.bottom + s.top) / 2, 0]
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k]!
      const c = ring[(k + 1) % ring.length]!
      if (facing === 1) b.tri(centre, c, a, white, 1)
      else b.tri(centre, a, c, white, 1)
    }
    const out = x + facing * 0.012
    const ly0 = s.bottom + (s.belt - s.bottom) * 0.62
    const ly1 = s.bottom + (s.belt - s.bottom) * 0.9
    const lz = s.body * 0.88
    const lw = Math.min(0.32, s.body * 0.34)
    for (const zs of [1, -1]) {
      const z0 = zs * lz
      const z1 = zs * (lz - lw)
      const a = [out, ly0, z0]
      const bb = [out, ly0, z1]
      const c = [out, ly1, z1]
      const d = [out, ly1, z0]
      const kind = facing === 1 ? 1 : 2
      const hex = facing === 1 ? palette.carHeadlight : palette.carTailLight
      if ((facing === 1) === (zs === 1)) b.quad(a, d, c, bb, hex, 0, kind)
      else b.quad(a, bb, c, d, hex, 0, kind)
    }
    const by0 = s.bottom + 0.02
    const by1 = s.bottom + (s.belt - s.bottom) * 0.28
    const bz = s.body * 0.95
    if (facing === 1) b.quad([out, by0, bz], [out, by1, bz], [out, by1, -bz], [out, by0, -bz], trim)
    else b.quad([out, by0, bz], [out, by0, -bz], [out, by1, -bz], [out, by1, bz], trim)
  }
  const r = WHEEL_RADIUS[t.name]
  const tyreZ = t.width / 2 - 0.06
  for (const ax of [-t.wheelbase / 2, t.wheelbase / 2]) {
    for (const side of [1, -1]) {
      const pts: number[][] = []
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2 + Math.PI / 6
        pts.push([ax + Math.cos(a) * r, r + Math.sin(a) * r])
      }
      const zo = side * (tyreZ + 0.04)
      const zi = side * (tyreZ - 0.2)
      for (let k = 0; k < 6; k++) {
        const p = pts[k]!
        const q = pts[(k + 1) % 6]!
        const a = [p[0]!, p[1]!, zo]
        const bb = [q[0]!, q[1]!, zo]
        const c = [q[0]!, q[1]!, zi]
        const d = [p[0]!, p[1]!, zi]
        if (side === 1) b.quad(a, d, c, bb, palette.carTyre)
        else b.quad(a, bb, c, d, palette.carTyre)
      }
      const hub = [ax, r, zo]
      for (let k = 0; k < 6; k += 2) {
        const p = pts[k]!
        const q = pts[(k + 2) % 6]!
        if (side === 1) b.tri(hub, [p[0]!, p[1]!, zo], [q[0]!, q[1]!, zo], palette.carSilver)
        else b.tri(hub, [q[0]!, q[1]!, zo], [p[0]!, p[1]!, zo], palette.carSilver)
      }
    }
  }
  const sx = t.length / 2 + 0.15
  const sz = t.width / 2 + 0.1
  b.quad([-sx, 0.03, -sz], [-sx, 0.03, sz], [sx, 0.03, sz], [sx, 0.03, -sz], palette.carTyre)
  b.orient(t.height * 0.5)
  return b.geometry()
}

export function carGeometries(): BufferGeometry[] {
  return VEHICLES.map(carGeometry)
}

export const CAR_PAINTS: Record<VehicleType['name'], number[]> = {
  hatchback: [palette.carWhite, palette.carSilver, palette.carSlate, palette.carBlue, palette.carSage, palette.carBrick],
  estate: [palette.carWhite, palette.carSilver, palette.carSlate, palette.carBlue, palette.carSand],
  suv: [palette.carWhite, palette.carSilver, palette.carSlate, palette.carSage, palette.carSand],
  van: [palette.carWhite, palette.carWhite, palette.carSilver],
  camper: [palette.carWhite, palette.carSand],
  postbus: [palette.postbusYellow],
}
