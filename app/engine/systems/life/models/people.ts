// 1.75 m tall, +z forward, +x to their left, soles at y = 0. Real proportions:
// hips at 0.92 m, knees at 0.5 m, shoulders 0.4 m across.
// Tint 1 takes the jacket colour, 2 the skin, 3 the hair.
import { BufferAttribute, BufferGeometry, Color, Matrix3, Vector3 } from 'three'
import { HUMAN, HUMAN_HIP } from '../../../animals/gait'
import { LIFE_ATTRIBUTES } from '../../../materials/nodes/life'
import { palette } from '../../../palette'

type V = [number, number, number]

export const TINT = { none: 0, jacket: 1, skin: 2, hair: 3 } as const

type Paint = (p: V) => readonly [number, number]
interface RigVertex {
  chain: number
  a: number
  b: number
  spine: number
  A: V
  B: V
}
type Rigger = (p: V) => RigVertex

const solid = (hex: number, tint: number = TINT.none): Paint => {
  const out = [hex, tint] as const
  return () => out
}

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const scale = (a: V, s: number): V => [a[0] * s, a[1] * s, a[2] * s]
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: V): V => {
  const l = Math.hypot(a[0], a[1], a[2])
  return l < 1e-12 ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l]
}

interface Ring {
  c: V
  a: number
  b: number
}
type Cap = 'round' | 'flat' | 'open'
interface LoftOptions {
  /** Superellipse exponent of the sections: 2 an ellipse, 4 a rounded box. */
  exp?: number
  start?: Cap
  end?: Cap
  vertical?: boolean
  /** Only this arc of each section, radians from the second axis, for open sheets. */
  arc?: [number, number]
}

/** The reach the shader reads from each vertex; a person's legs use the shared constant instead. */
const HUMAN_REACH_LEG = 0

class Mesher {
  private readonly position: number[] = []
  private readonly normal: number[] = []
  private readonly color: number[] = []
  private readonly tint: number[] = []
  private readonly rig: number[] = []
  private readonly jointA: number[] = []
  private readonly jointB: number[] = []
  private readonly c = new Color()

  constructor(
    private readonly capSteps: readonly number[] = [0.6, 1],
    private readonly thin = false,
  ) {}

  get triangles(): number {
    return this.position.length / 9
  }

  /** `outward` points away from the inside at a row; it orients every normal and the poles. */
  surface(grid: V[][], closed: boolean, paint: Paint, rig: Rigger, outward: (i: number, p: V) => V): void {
    const rows = grid.length
    const cols = grid[0]!.length
    const normals: V[][] = []
    for (let i = 0; i < rows; i++) {
      const row: V[] = []
      for (let k = 0; k < cols; k++) {
        const kp = closed ? (k + 1) % cols : Math.min(k + 1, cols - 1)
        const km = closed ? (k - 1 + cols) % cols : Math.max(k - 1, 0)
        const du = sub(grid[i]![kp]!, grid[i]![km]!)
        const dv = sub(grid[Math.min(i + 1, rows - 1)]![k]!, grid[Math.max(i - 1, 0)]![k]!)
        const hint = outward(i, grid[i]![k]!)
        let n = cross(du, dv)
        if (Math.hypot(n[0], n[1], n[2]) < 1e-10) n = hint
        else if (dot(n, hint) < 0) n = scale(n, -1)
        row.push(norm(n))
      }
      normals.push(row)
    }
    const spans = closed ? cols : cols - 1
    for (let i = 0; i + 1 < rows; i++) {
      for (let k = 0; k < spans; k++) {
        const k1 = (k + 1) % cols
        const quad: [number, number][] = [[i, k], [i, k1], [i + 1, k1], [i + 1, k]]
        this.triangle(grid, normals, quad[0]!, quad[1]!, quad[2]!, paint, rig)
        this.triangle(grid, normals, quad[0]!, quad[2]!, quad[3]!, paint, rig)
      }
    }
  }

  private triangle(grid: V[][], normals: V[][], a: [number, number], b: [number, number], c: [number, number], paint: Paint, rig: Rigger): void {
    const pa = grid[a[0]]![a[1]]!
    const pb = grid[b[0]]![b[1]]!
    const pc = grid[c[0]]![c[1]]!
    const face = cross(sub(pb, pa), sub(pc, pa))
    if (Math.hypot(face[0], face[1], face[2]) < 1e-12) return
    const na = normals[a[0]]![a[1]]!
    const nb = normals[b[0]]![b[1]]!
    const nc = normals[c[0]]![c[1]]!
    const order = dot(face, add(add(na, nb), nc)) >= 0 ? [[pa, na], [pb, nb], [pc, nc]] : [[pa, na], [pc, nc], [pb, nb]]
    for (const [p, n] of order as [V, V][]) this.vertex(p, n, paint, rig)
  }

  private vertex(p: V, n: V, paint: Paint, rig: Rigger): void {
    const [hex, tint] = paint(p)
    this.c.setHex(hex)
    this.position.push(p[0], p[1], p[2])
    this.normal.push(n[0], n[1], n[2])
    this.color.push(this.c.r, this.c.g, this.c.b)
    this.tint.push(tint)
    const r = rig(p)
    this.rig.push(r.chain, r.a, r.b, r.spine)
    this.jointA.push(r.A[0], r.A[1], r.A[2])
    this.jointB.push(r.B[0], r.B[1], r.B[2], HUMAN_REACH_LEG)
  }

  /**
   * A tube through the ring centres. Sections lie across the path, their
   * first axis toward +y for a level path and toward +x for a steep one.
   */
  loft(given: Ring[], sides: number, paint: Paint, rig: Rigger, options: LoftOptions = {}): void {
    const rings = this.thin && given.length > 4 ? given.filter((_, i) => i === 0 || i === given.length - 1 || i % 2 === 0) : given
    const n = rings.length
    const tangents: V[] = rings.map((_, i) => norm(sub(rings[Math.min(i + 1, n - 1)]!.c, rings[Math.max(i - 1, 0)]!.c)))
    const all: (Ring & { t: V })[] = rings.map((r, i) => ({ ...r, t: tangents[i]! }))
    const cap = (end: Ring & { t: V }, dir: number, kind: Cap | undefined): (Ring & { t: V })[] => {
      if (!kind || kind === 'open') return []
      if (kind === 'flat') return [{ c: end.c, a: 0, b: 0, t: end.t }]
      const depth = Math.min(end.a, end.b) * 0.9
      const out: (Ring & { t: V })[] = []
      for (const f of this.capSteps) {
        const phi = (f * Math.PI) / 2
        out.push({ c: add(end.c, scale(end.t, dir * depth * Math.sin(phi))), a: end.a * Math.cos(phi), b: end.b * Math.cos(phi), t: end.t })
      }
      return out
    }
    const sections = [...cap(all[0]!, -1, options.start).reverse(), ...all, ...cap(all[n - 1]!, 1, options.end)]
    const exp = options.exp ?? 2
    const arc = options.arc
    const columns = arc ? sides + 1 : sides
    const grid: V[][] = []
    for (const s of sections) {
      let e1: V
      let e2: V
      if (options.vertical) {
        e1 = [1, 0, 0]
        e2 = [0, 0, s.t[1] >= 0 ? 1 : -1]
      } else {
        const ref: V = Math.abs(s.t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
        e1 = norm(sub(ref, scale(s.t, dot(ref, s.t))))
        e2 = cross(s.t, e1)
      }
      const row: V[] = []
      for (let k = 0; k < columns; k++) {
        const theta = arc ? arc[0] + ((arc[1] - arc[0]) * k) / sides : (k / sides) * Math.PI * 2
        const cs = Math.cos(theta)
        const sn = Math.sin(theta)
        const u = Math.sign(sn) * Math.abs(sn) ** (2 / exp)
        const v = Math.sign(cs) * Math.abs(cs) ** (2 / exp)
        row.push(add(add(s.c, scale(e1, s.a * u)), scale(e2, s.b * v)))
      }
      grid.push(row)
    }
    const last = sections.length - 1
    this.surface(grid, !arc, paint, rig, (i, p) => {
      const s = sections[i]!
      const away = sub(p, s.c)
      if (Math.hypot(away[0], away[1], away[2]) > 1e-9) return away
      return scale(s.t, i < last / 2 ? -1 : 1)
    })
  }

  ellipsoid(c: V, rx: number, ry: number, rz: number, around: number, up: number, paint: Paint, rig: Rigger): void {
    const rings: Ring[] = []
    for (let j = 0; j <= up; j++) {
      const lat = -Math.PI / 2 + (j / up) * Math.PI
      rings.push({ c: [c[0], c[1] + Math.sin(lat) * ry, c[2]], a: Math.cos(lat) * rx, b: Math.cos(lat) * rz })
    }
    this.loft(rings, around, paint, rig, { vertical: true })
  }

  build(): BufferGeometry {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3))
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.normal), 3))
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.color), 3))
    g.setAttribute(LIFE_ATTRIBUTES.tint, new BufferAttribute(new Float32Array(this.tint), 1))
    g.setAttribute(LIFE_ATTRIBUTES.chain, new BufferAttribute(new Float32Array(this.rig), 4))
    g.setAttribute(LIFE_ATTRIBUTES.jointA, new BufferAttribute(new Float32Array(this.jointA), 3))
    g.setAttribute(LIFE_ATTRIBUTES.jointB, new BufferAttribute(new Float32Array(this.jointB), 4))
    g.computeBoundingSphere()
    return g
  }
}

type Side = 1 | -1
const HIP = (s: Side): V => [s * 0.095, HUMAN_HIP, 0]
const KNEE = (s: Side): V => [s * 0.1, 0.5, 0.012]
const SHOULDER = (s: Side): V => [s * 0.195, 1.435, -0.012]
const ELBOW = (s: Side): V => [s * 0.212, 1.15, -0.03]
const NECK: V = [0, 1.505, -0.004]
const PELVIS: V = [0, 1, 0]
const HEAD: V = [0, 1.633, 0.008]

const bodyRig: Rigger = (p) => ({ chain: HUMAN.body, a: 0, b: 0, spine: smooth(0.95, 1.32, p[1]), A: PELVIS, B: PELVIS })
const rigidTorso: Rigger = () => ({ chain: HUMAN.body, a: 0, b: 0, spine: 0.75, A: PELVIS, B: PELVIS })
const legRig = (s: Side): Rigger => (p) => ({ chain: s > 0 ? HUMAN.legLeft : HUMAN.legRight, a: smooth(0.99, 0.86, p[1]), b: smooth(0.55, 0.46, p[1]), spine: 0, A: HIP(s), B: KNEE(s) })
const armRig = (s: Side): Rigger => (p) => ({ chain: s > 0 ? HUMAN.armLeft : HUMAN.armRight, a: smooth(1.48, 1.37, p[1]), b: smooth(1.19, 1.11, p[1]), spine: 1, A: SHOULDER(s), B: ELBOW(s) })
const headRig: Rigger = (p) => ({ chain: HUMAN.head, a: smooth(1.49, 1.55, p[1]), b: 0, spine: 1, A: NECK, B: NECK })

/** `lon` 0 is the face, +pi/2 the left ear. */
function headPoint(lat: number, lon: number, grow = 0): V {
  const cl = Math.cos(lat)
  let x = Math.sin(lon) * cl * (0.081 + grow)
  const y = Math.sin(lat) * (0.111 + grow)
  let z = Math.cos(lon) * cl * (0.097 + grow)
  if (lat < 0) {
    const j = Math.sin(-lat) ** 1.3
    x *= 1 - 0.22 * j
    z = z > 0 ? z * (1 - 0.06 * j) + 0.012 * j : z * (1 - 0.18 * j)
  } else if (z < 0) {
    z *= 1.06
  }
  return [HEAD[0] + x, HEAD[1] + y, HEAD[2] + z]
}

function skullPatch(m: Mesher, rows: number, cols: number, low: (lon: number) => number, high: number, grow: (v: number) => number, paint: Paint, rig: Rigger = headRig): void {
  const grid: V[][] = []
  for (let i = 0; i <= rows; i++) {
    const v = i / rows
    const row: V[] = []
    for (let k = 0; k < cols; k++) {
      const lon = (k / cols) * Math.PI * 2
      const lat = high + (low(lon) - high) * v
      row.push(headPoint(lat, lon, grow(v)))
    }
    grid.push(row)
  }
  m.surface(grid, true, paint, rig, (_, p) => sub(p, HEAD))
}

export type Hat = 'none' | 'cap' | 'sunhat' | 'beanie' | 'rhb' | 'helmet'
export type Hair = 'short' | 'long' | 'bun' | 'ponytail' | 'crop'

export interface PersonLook {
  top: 'shell' | 'fleece' | 'uniform'
  legs: 'trousers' | 'shorts'
  trousers: number
  shoes: number
  pack: 'big' | 'day' | 'none'
  packColour: number
  mat: boolean
  hat: Hat
  hatColour: number
  hair: Hair
  vest: boolean
  bag: boolean
}

export const HIKER_LOOKS: readonly PersonLook[] = [
  { top: 'shell', legs: 'trousers', trousers: palette.trousersGrey, shoes: palette.boots, pack: 'big', packColour: palette.backpack, mat: true, hat: 'cap', hatColour: palette.hatCap, hair: 'short', vest: false, bag: false },
  { top: 'shell', legs: 'trousers', trousers: palette.trousersBlack, shoes: palette.boots, pack: 'day', packColour: palette.packBlue, mat: false, hat: 'none', hatColour: 0, hair: 'ponytail', vest: false, bag: false },
  { top: 'fleece', legs: 'shorts', trousers: palette.trousersKhaki, shoes: palette.boots, pack: 'big', packColour: palette.packGreen, mat: true, hat: 'sunhat', hatColour: palette.hatStraw, hair: 'crop', vest: false, bag: false },
  { top: 'shell', legs: 'trousers', trousers: palette.trousersKhaki, shoes: palette.boots, pack: 'day', packColour: palette.packGrey, mat: false, hat: 'beanie', hatColour: palette.hatBeanie, hair: 'long', vest: false, bag: false },
]
export const STAFF_LOOKS: readonly PersonLook[] = [
  { top: 'uniform', legs: 'trousers', trousers: palette.staffNavy, shoes: palette.sole, pack: 'none', packColour: 0, mat: false, hat: 'rhb', hatColour: palette.staffNavy, hair: 'short', vest: false, bag: true },
  { top: 'uniform', legs: 'trousers', trousers: palette.staffNavy, shoes: palette.sole, pack: 'none', packColour: 0, mat: false, hat: 'rhb', hatColour: palette.staffNavy, hair: 'bun', vest: true, bag: false },
]
export const PILOT_LOOK: PersonLook = { top: 'shell', legs: 'trousers', trousers: palette.trousers, shoes: palette.boots, pack: 'none', packColour: 0, mat: false, hat: 'helmet', hatColour: palette.helmet, hair: 'crop', vest: false, bag: false }

function shade(hex: number, f: number): number {
  const r = Math.min(255, Math.round(((hex >> 16) & 255) * f))
  const g = Math.min(255, Math.round(((hex >> 8) & 255) * f))
  const b = Math.min(255, Math.round((hex & 255) * f))
  return (r << 16) | (g << 8) | b
}

/** `tones` false gives the skin and hair fixed colours instead of the instance's. */
export function personGeometry(look: PersonLook, near: boolean, tones = true): BufferGeometry {
  const m = new Mesher(near ? [0.6, 1] : [1], !near)
  const limb = near ? 8 : 5
  const trunk = near ? 14 : 7
  const white = 0xffffff
  const skin: Paint = tones ? solid(white, TINT.skin) : solid(palette.skinLight)
  const skinShade = (f: number): Paint => (tones ? solid(shade(white, f), TINT.skin) : solid(shade(palette.skinLight, f)))
  const hair: Paint = tones ? solid(white, TINT.hair) : solid(palette.hairBrown)
  const uniform = look.top === 'uniform'
  const coat = uniform ? palette.staffNavy : white
  const coatTint = uniform ? TINT.none : TINT.jacket
  const jacket = (f = 1): Paint => solid(shade(coat, f), coatTint)

  m.loft(
    [
      { c: [0, 0.85, 0.0], a: 0.15, b: 0.1 },
      { c: [0, 0.91, 0.0], a: 0.163, b: 0.108 },
      { c: [0, 0.98, 0.0], a: 0.162, b: 0.106 },
      { c: [0, 1.03, 0.0], a: 0.156, b: 0.104 },
    ],
    trunk,
    solid(look.trousers),
    bodyRig,
    { vertical: true, start: 'round', exp: 2.3 },
  )
  const legPaint: Paint =
    look.legs === 'shorts'
      ? (p) => (p[1] > 0.58 ? [look.trousers, TINT.none] : p[1] > 0.19 ? (tones ? [white, TINT.skin] : [palette.skinLight, TINT.none]) : [palette.socks, TINT.none])
      : solid(look.trousers)
  for (const s of [1, -1] as Side[]) {
    const shorts = look.legs === 'shorts'
    const x = (d: number) => s * d
    m.loft(
      [
        { c: [x(0.095), 0.97, 0], a: 0.086, b: 0.09 },
        { c: [x(0.096), 0.86, 0.004], a: 0.083, b: 0.087 },
        { c: [x(0.098), 0.7, 0.01], a: 0.072, b: 0.078 },
        ...(shorts ? [{ c: [x(0.099), 0.6, 0.012] as V, a: 0.068, b: 0.074 }, { c: [x(0.099), 0.575, 0.012] as V, a: 0.058, b: 0.064 }] : []),
        { c: [x(0.1), 0.5, 0.014], a: 0.054, b: 0.06 },
        { c: [x(0.101), 0.35, -0.006], a: 0.056, b: 0.066 },
        { c: [x(0.102), 0.21, -0.008], a: 0.045, b: 0.052 },
        { c: [x(0.102), 0.12, -0.01], a: shorts ? 0.042 : 0.052, b: shorts ? 0.046 : 0.058 },
      ],
      limb,
      legPaint,
      legRig(s),
      { end: 'flat' },
    )
    boot(m, s, look, near)
  }

  const hem = uniform ? 0.8 : 0.88
  m.loft(
    [
      { c: [0, hem, 0.004], a: 0.172, b: 0.12 },
      { c: [0, hem + 0.03, 0.004], a: 0.17, b: 0.118 },
      { c: [0, 0.98, 0.004], a: 0.163, b: 0.112 },
      { c: [0, 1.06, 0.006], a: 0.155, b: 0.106 },
      { c: [0, 1.17, 0.01], a: 0.158, b: 0.11 },
      { c: [0, 1.27, 0.014], a: 0.17, b: 0.118 },
      { c: [0, 1.35, 0.006], a: 0.18, b: 0.114 },
      { c: [0, 1.41, -0.004], a: 0.178, b: 0.104 },
      { c: [0, 1.455, -0.008], a: 0.14, b: 0.088 },
      { c: [0, 1.485, -0.006], a: 0.078, b: 0.066 },
    ],
    trunk,
    (p) => (p[1] < hem + 0.025 ? [shade(coat, 0.78), coatTint] : [coat, coatTint]),
    bodyRig,
    { vertical: true, start: 'flat', end: 'round', exp: 2.4 },
  )
  if (near) m.loft(
    [
      { c: [0, 1.455, -0.008], a: 0.082, b: 0.072 },
      { c: [0, 1.5, -0.01], a: 0.07, b: 0.064 },
      { c: [0, 1.525, -0.012], a: 0.068, b: 0.062 },
    ],
    near ? 12 : 6,
    uniform ? solid(palette.rhbRed) : jacket(0.9),
    bodyRig,
    { vertical: true, end: 'flat' },
  )
  if (near) jacketDetail(m, look, coat, coatTint)
  if (look.vest) vest(m, near)

  for (const s of [1, -1] as Side[]) {
    const x = (d: number) => s * d
    m.loft(
      [
        { c: [x(0.19), 1.49, -0.012], a: 0.03, b: 0.03 },
        { c: [x(0.2), 1.435, -0.012], a: 0.06, b: 0.062 },
        { c: [x(0.207), 1.3, -0.02], a: 0.054, b: 0.056 },
        { c: [x(0.212), 1.15, -0.03], a: 0.045, b: 0.048 },
        { c: [x(0.218), 1.03, -0.02], a: 0.043, b: 0.046 },
        { c: [x(0.222), 0.935, -0.01], a: 0.04, b: 0.042 },
        { c: [x(0.222), 0.915, -0.008], a: 0.037, b: 0.039 },
      ],
      limb,
      (p) => (p[1] < 0.94 ? [uniform ? palette.rhbRed : shade(coat, 0.8), coatTint === TINT.jacket && !uniform ? TINT.jacket : TINT.none] : [coat, coatTint]),
      armRig(s),
      { start: 'round', end: 'flat' },
    )
    hand(m, s, skin, near)
  }

  m.loft(
    [
      { c: [0, 1.43, -0.006], a: 0.05, b: 0.052 },
      { c: [0, 1.5, -0.004], a: 0.047, b: 0.05 },
      { c: [0, 1.57, 0.0], a: 0.045, b: 0.048 },
    ],
    near ? 10 : 5,
    skinShade(0.93),
    headRig,
    { vertical: true },
  )
  skullPatch(m, near ? 10 : 4, near ? 14 : 7, () => -Math.PI / 2, Math.PI / 2, () => 0, skin)
  if (near) face(m, skinShade, hair, tones)
  hairStyle(m, look, hair, near)
  hat(m, look, near)
  if (look.pack !== 'none') pack(m, look, near)
  if (look.bag) bag(m, near)
  return m.build()
}

function boot(m: Mesher, s: Side, look: PersonLook, near: boolean): void {
  const x = s * 0.102
  const rig = legRig(s)
  const staff = look.top === 'uniform'
  const paint: Paint = (p) => [p[1] < 0.018 ? palette.sole : look.shoes, TINT.none]
  if (near) m.loft(
    [
      { c: [x, 0.03, -0.012], a: 0.052, b: 0.058 },
      { c: [x, 0.09, -0.012], a: 0.05, b: 0.056 },
      { c: [x, staff ? 0.11 : 0.16, -0.012], a: 0.047, b: 0.053 },
    ],
    near ? 10 : 5,
    paint,
    rig,
    { vertical: true, end: staff ? 'flat' : 'round', exp: 2.3 },
  )
  const toe = staff ? 0.155 : 0.165
  const foot: Ring[] = near
    ? [
        { c: [x, 0.048, -0.075], a: 0.042, b: 0.044 },
        { c: [x, 0.05, -0.04], a: 0.05, b: 0.05 },
        { c: [x, 0.045, 0.02], a: 0.045, b: 0.051 },
        { c: [x, 0.038, 0.08], a: 0.036, b: 0.05 },
        { c: [x, 0.032, toe - 0.035], a: 0.029, b: 0.044 },
        { c: [x, 0.028, toe], a: 0.024, b: 0.034 },
      ]
    : [
        { c: [x, 0.06, -0.06], a: 0.06, b: 0.05 },
        { c: [x, 0.045, 0.03], a: 0.045, b: 0.05 },
        { c: [x, 0.03, toe - 0.02], a: 0.028, b: 0.04 },
      ]
  m.loft(
    foot,
    near ? 8 : 4,
    paint,
    rig,
    { start: 'round', end: 'round', exp: 2.8 },
  )
}

function hand(m: Mesher, s: Side, skin: Paint, near: boolean): void {
  const rig = armRig(s)
  const x = (d: number) => s * d
  if (!near) {
    m.ellipsoid([x(0.223), 0.85, 0.0], 0.02, 0.055, 0.035, 4, 2, skin, rig)
    return
  }
  m.loft(
    [
      { c: [x(0.222), 0.92, -0.008], a: 0.02, b: 0.026 },
      { c: [x(0.223), 0.88, -0.004], a: 0.02, b: 0.032 },
      { c: [x(0.224), 0.84, 0.002], a: 0.021, b: 0.042 },
      { c: [x(0.223), 0.8, 0.006], a: 0.018, b: 0.041 },
      { c: [x(0.218), 0.77, 0.01], a: 0.015, b: 0.036 },
    ],
    8,
    skin,
    rig,
    { end: 'round' },
  )
  m.loft(
    [
      { c: [x(0.214), 0.885, 0.018], a: 0.012, b: 0.012 },
      { c: [x(0.208), 0.852, 0.038], a: 0.011, b: 0.011 },
      { c: [x(0.205), 0.822, 0.044], a: 0.009, b: 0.009 },
    ],
    6,
    skin,
    rig,
    { start: 'round', end: 'round' },
  )
}

function face(m: Mesher, skinShade: (f: number) => Paint, hair: Paint, tones: boolean): void {
  const at = (lat: number, lon: number, out: number): V => {
    const p = headPoint(lat, lon)
    return add(p, scale(norm(sub(p, HEAD)), out))
  }
  m.loft(
    [
      { c: at(0.1, 0, -0.004), a: 0.008, b: 0.008 },
      { c: at(-0.02, 0, 0.01), a: 0.012, b: 0.012 },
      { c: at(-0.14, 0, 0.016), a: 0.016, b: 0.013 },
    ],
    6,
    skinShade(0.96),
    headRig,
    { start: 'round', end: 'round' },
  )
  for (const s of [1, -1]) {
    m.ellipsoid(at(0.0, s * 1.52, -0.004), 0.012, 0.028, 0.018, 6, 3, skinShade(0.9), headRig)
    m.ellipsoid(at(0.12, s * 0.36, -0.004), 0.011, 0.011, 0.006, 6, 3, solid(palette.eyeDark), headRig)
    m.ellipsoid(at(0.27, s * 0.36, -0.001), 0.019, 0.005, 0.007, 4, 2, tones ? hair : solid(palette.hairBrown), headRig)
  }
  m.ellipsoid(at(-0.34, 0, -0.003), 0.019, 0.0045, 0.006, 6, 2, solid(palette.lips), headRig)
}

function hairStyle(m: Mesher, look: PersonLook, hair: Paint, near: boolean): void {
  const rows = near ? 5 : 2
  const cols = near ? 14 : 7
  const hatted = look.hat !== 'none'
  // Hairline latitude by longitude: high on the forehead, over the ears at the sides, low at the nape.
  const crop = look.hair === 'crop'
  const hairline = (lon: number) => {
    const c = Math.cos(lon)
    return c > 0 ? -0.08 + (crop ? 0.5 : 0.44) * c * c : -0.08 + (crop ? -0.3 : -0.48) * c * c
  }
  const thick = crop ? 0.006 : 0.013
  skullPatch(m, rows, cols, hairline, Math.PI / 2, (v) => thick * (1 - 0.55 * v) + 0.002, hair)
  if (look.hair === 'bun') m.ellipsoid(hatted ? [0, 1.64, -0.118] : [0, 1.7, -0.09], 0.042, 0.038, 0.036, near ? 10 : 5, near ? 6 : 3, hair, headRig)
  if (look.hair === 'ponytail') {
    m.loft(
      [
        { c: [0, 1.665, -0.098], a: 0.028, b: 0.028 },
        { c: [0, 1.61, -0.132], a: 0.03, b: 0.028 },
        { c: [0, 1.53, -0.13], a: 0.024, b: 0.022 },
        { c: [0, 1.46, -0.118], a: 0.014, b: 0.013 },
      ],
      near ? 8 : 4,
      hair,
      headRig,
      { start: 'round', end: 'round' },
    )
  }
  if (look.hair === 'long') {
    const rings: Ring[] = []
    for (const [y, a, b, z] of [[1.64, 0.088, 0.1, -0.005], [1.56, 0.09, 0.092, -0.02], [1.49, 0.1, 0.08, -0.04], [1.42, 0.11, 0.05, -0.07]] as const) {
      rings.push({ c: [0, y, z], a, b })
    }
    m.loft(rings, near ? 10 : 5, hair, headRig, { vertical: true, arc: [Math.PI * 0.58, Math.PI * 1.42] })
  }
}

function hat(m: Mesher, look: PersonLook, near: boolean): void {
  const cols = near ? 14 : 7
  const rows = near ? 4 : 1
  const colour = look.hatColour
  switch (look.hat) {
    case 'none':
      return
    case 'cap': {
      skullPatch(m, rows, cols, (lon) => (Math.cos(lon) > 0 ? 0.22 : 0.02), Math.PI / 2, () => 0.018, solid(colour))
      m.ellipsoid(add(headPoint(0.2, 0, 0.02), [0, -0.004, 0.045]), 0.075, 0.007, 0.055, near ? 12 : 6, 2, solid(shade(colour, 0.85)), headRig)
      if (near) m.ellipsoid(headPoint(Math.PI / 2, 0, 0.02), 0.012, 0.006, 0.012, 6, 2, solid(colour), headRig)
      return
    }
    case 'sunhat': {
      skullPatch(m, rows, cols, () => 0.12, Math.PI / 2, () => 0.024, (p) => [p[1] < HEAD[1] + 0.045 ? shade(colour, 0.55) : colour, TINT.none])
      m.ellipsoid([0, HEAD[1] + 0.035, HEAD[2]], 0.17, 0.008, 0.165, near ? 18 : 8, 2, solid(colour), headRig)
      return
    }
    case 'beanie': {
      skullPatch(m, rows + 1, cols, () => 0.05, Math.PI / 2, (v) => 0.016 + 0.012 * v, (p) => [p[1] < HEAD[1] + 0.035 ? shade(colour, 0.82) : colour, TINT.none])
      if (near) m.ellipsoid(headPoint(Math.PI / 2, 0, 0.03), 0.028, 0.026, 0.028, 8, 5, solid(palette.socks), headRig)
      return
    }
    case 'rhb': {
      m.loft(
        [
          { c: [0, 1.655, 0.004], a: 0.091, b: 0.104 },
          { c: [0, 1.7, 0.002], a: 0.095, b: 0.108 },
          { c: [0, 1.745, 0.0], a: 0.1, b: 0.113 },
        ],
        cols,
        (p) => [p[1] < 1.685 ? palette.rhbRed : colour, TINT.none],
        headRig,
        { vertical: true, end: 'flat', start: 'flat' },
      )
      m.ellipsoid([0, 1.664, 0.1], 0.072, 0.006, 0.046, near ? 12 : 6, 2, solid(palette.trainFrame), headRig)
      if (near) m.ellipsoid([0, 1.705, 0.112], 0.012, 0.012, 0.004, 6, 3, solid(palette.capBadge), headRig)
      return
    }
    case 'helmet': {
      skullPatch(m, rows, cols, (lon) => (Math.cos(lon) > 0 ? 0.25 : -0.25), Math.PI / 2, () => 0.03, solid(colour))
      return
    }
  }
}

function jacketDetail(m: Mesher, look: PersonLook, coat: number, coatTint: number): void {
  const front = (y: number, b: number, zc: number): V => [0, y, zc + b + 0.003]
  if (look.top === 'uniform') {
    m.ellipsoid([0, 1.44, 0.088], 0.035, 0.04, 0.012, 8, 4, solid(palette.staffShirt), bodyRig)
    m.loft([{ c: [0, 1.455, 0.1], a: 0.008, b: 0.004 }, { c: [0, 1.36, 0.118], a: 0.012, b: 0.004 }], 4, solid(palette.rhbRed), bodyRig, { end: 'round' })
    for (const y of [1.3, 1.2, 1.1, 1.0]) m.ellipsoid(front(y, y > 1.25 ? 0.118 : 0.108, 0.01), 0.008, 0.008, 0.004, 6, 3, solid(palette.capBadge), bodyRig)
    return
  }
  m.loft(
    [
      { c: front(0.9, 0.12, 0.004), a: 0.004, b: 0.004 },
      { c: front(1.17, 0.11, 0.01), a: 0.004, b: 0.004 },
      { c: front(1.3, 0.117, 0.013), a: 0.004, b: 0.004 },
      { c: front(1.46, 0.07, 0.0), a: 0.004, b: 0.004 },
    ],
    4,
    solid(shade(coatTint === TINT.jacket ? 0x5a5a5a : coat, 1)),
    bodyRig,
  )
  if (look.top === 'shell') m.ellipsoid([0, 1.475, -0.075], 0.1, 0.04, 0.05, 10, 4, solid(shade(0xffffff, 0.88), coatTint), bodyRig)
}

function vest(m: Mesher, near: boolean): void {
  const rings: Ring[] = []
  for (const [y, a, b, z] of [[0.98, 0.17, 0.118, 0.004], [1.06, 0.163, 0.112, 0.006], [1.17, 0.166, 0.116, 0.01], [1.27, 0.178, 0.124, 0.014], [1.35, 0.186, 0.118, 0.006], [1.42, 0.17, 0.1, -0.004]] as const) {
    rings.push({ c: [0, y, z], a, b })
  }
  const bands = (p: V): readonly [number, number] => [(p[1] > 1.08 && p[1] < 1.11) || (p[1] > 1.2 && p[1] < 1.23) ? 0xd9d9d2 : palette.hiVis, TINT.none]
  m.loft(rings, near ? 16 : 7, bands, bodyRig, { vertical: true, exp: 2.4 })
}

function pack(m: Mesher, look: PersonLook, near: boolean): void {
  const big = look.pack === 'big'
  const colour = look.packColour
  const body: [number, number, number, number][] = big
    ? [[0.97, 0.13, 0.075, -0.2], [1.02, 0.148, 0.086, -0.2], [1.2, 0.156, 0.09, -0.205], [1.36, 0.15, 0.085, -0.2], [1.43, 0.13, 0.078, -0.195]]
    : [[1.06, 0.105, 0.052, -0.168], [1.1, 0.118, 0.062, -0.172], [1.24, 0.122, 0.064, -0.175], [1.36, 0.114, 0.058, -0.17], [1.4, 0.098, 0.05, -0.165]]
  m.loft(body.map(([y, a, b, z]) => ({ c: [0, y, z] as V, a, b })), near ? 12 : 6, solid(colour), rigidTorso, { vertical: true, exp: 3.5, start: 'round', end: 'round' })
  if (!near) return
  const top = body[body.length - 1]!
  m.loft(
    [
      { c: [0, top[0] - 0.05, top[3] - 0.005], a: top[1] + 0.006, b: top[2] + 0.008 },
      { c: [0, top[0] + 0.012, top[3] - 0.005], a: top[1] - 0.005, b: top[2] + 0.002 },
    ],
    10,
    solid(shade(colour, 0.82)),
    rigidTorso,
    { vertical: true, exp: 3.5, end: 'round' },
  )
  const back = body[2]!
  m.loft(
    [
      { c: [0, big ? 1.03 : 1.1, back[3] - back[2] - 0.01], a: back[1] * 0.62, b: 0.028 },
      { c: [0, big ? 1.2 : 1.26, back[3] - back[2] - 0.012], a: back[1] * 0.66, b: 0.032 },
    ],
    8,
    solid(shade(colour, 0.85)),
    rigidTorso,
    { vertical: true, exp: 3.5, start: 'round', end: 'round' },
  )
  const strap = solid(palette.harness)
  for (const s of [1, -1]) {
    const path: V[] = [
      [s * 0.075, 1.42, -0.12],
      [s * 0.1, 1.478, -0.05],
      [s * 0.115, 1.462, 0.035],
      [s * 0.12, 1.36, 0.117],
      [s * 0.124, 1.2, 0.124],
      [s * 0.13, 1.08, 0.12],
      [s * 0.165, 1.03, 0.02],
      [s * 0.15, 1.02, -0.12],
    ]
    m.loft(path.map((c) => ({ c, a: 0.007, b: 0.02 })), 4, strap, rigidTorso, { exp: 3 })
  }
  m.loft([{ c: [-0.124, 1.3, 0.127], a: 0.006, b: 0.006 }, { c: [0.124, 1.3, 0.127], a: 0.006, b: 0.006 }], 4, strap, rigidTorso)
  if (big) {
    const belt: V[] = []
    for (let k = 0; k <= 8; k++) {
      const a = -Math.PI / 2 + (k / 8) * Math.PI
      belt.push([Math.sin(a) * 0.172, 1.02, Math.cos(a) * 0.122 + 0.004])
    }
    m.loft(belt.map((c) => ({ c, a: 0.022, b: 0.006 })), 4, solid(shade(colour, 0.7)), rigidTorso, { exp: 3 })
  }
  if (look.mat) {
    m.loft(
      [
        { c: [-0.17, big ? 0.95 : 1.05, -0.2], a: 0.045, b: 0.045 },
        { c: [0.17, big ? 0.95 : 1.05, -0.2], a: 0.045, b: 0.045 },
      ],
      10,
      solid(palette.sleepingMat),
      rigidTorso,
      { start: 'flat', end: 'flat' },
    )
  }
}

function bag(m: Mesher, near: boolean): void {
  const strap: V[] = [
    [-0.13, 1.47, -0.04],
    [-0.11, 1.4, 0.1],
    [0.0, 1.22, 0.13],
    [0.13, 1.06, 0.12],
    [0.19, 0.98, 0.06],
  ]
  if (near) m.loft(strap.map((c) => ({ c, a: 0.006, b: 0.016 })), 4, solid(palette.sole), rigidTorso, { exp: 3 })
  m.loft(
    [
      { c: [0.2, 0.86, 0.02], a: 0.035, b: 0.09 },
      { c: [0.205, 0.98, 0.02], a: 0.037, b: 0.095 },
    ],
    near ? 10 : 5,
    solid(palette.sole),
    rigidTorso,
    { vertical: true, exp: 4, start: 'round', end: 'round' },
  )
}

/** Joint angles in radians. */
export interface BakedPose {
  thigh: number
  knee: number
  arm: number
  elbow: number
  spread: number
  inward: number
  lean: number
}

/** Poses the body with fixed angles, the shader's joint maths, and drops the rig attributes. */
export function bakePose(geometry: BufferGeometry, pose: BakedPose): BufferGeometry {
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  const rig = geometry.getAttribute(LIFE_ATTRIBUTES.chain)
  const jointA = geometry.getAttribute(LIFE_ATTRIBUTES.jointA)
  const jointB = geometry.getAttribute(LIFE_ATTRIBUTES.jointB)
  const rx = (a: number) => new Matrix3().set(1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a))
  const ry = (a: number) => new Matrix3().set(Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a))
  const rz = (a: number) => new Matrix3().set(Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1)
  const p = new Vector3()
  const n = new Vector3()
  const A = new Vector3()
  const B = new Vector3()
  const pelvis = new Vector3(...PELVIS)
  for (let i = 0; i < position.count; i++) {
    const chain = Math.round(rig.getX(i))
    const wa = rig.getY(i)
    const wb = rig.getZ(i)
    const spine = rig.getW(i)
    A.set(jointA.getX(i), jointA.getY(i), jointA.getZ(i))
    B.set(jointB.getX(i), jointB.getY(i), jointB.getZ(i))
    let upper = new Matrix3()
    let lower = new Matrix3()
    if (chain === HUMAN.legLeft || chain === HUMAN.legRight) {
      upper = rx(-pose.thigh * wa)
      lower = rx(pose.knee * wb)
    } else if (chain === HUMAN.armLeft || chain === HUMAN.armRight) {
      const side = chain === HUMAN.armLeft ? 1 : -1
      upper = rz(side * pose.spread * wa).multiply(rx(-pose.arm * wa))
      lower = ry(-side * pose.inward * wb).multiply(rx(-pose.elbow * wb))
    }
    p.set(position.getX(i), position.getY(i), position.getZ(i))
    n.set(normal.getX(i), normal.getY(i), normal.getZ(i))
    // p' = upper (lower (p - B) + B - A) + A
    p.sub(B).applyMatrix3(lower).add(B).sub(A).applyMatrix3(upper).add(A)
    n.applyMatrix3(lower).applyMatrix3(upper)
    const torso = rx(pose.lean * spine)
    p.sub(pelvis).applyMatrix3(torso).add(pelvis)
    n.applyMatrix3(torso).normalize()
    position.setXYZ(i, p.x, p.y, p.z)
    normal.setXYZ(i, n.x, n.y, n.z)
  }
  for (const name of [LIFE_ATTRIBUTES.chain, LIFE_ATTRIBUTES.jointA, LIFE_ATTRIBUTES.jointB]) geometry.deleteAttribute(name)
  geometry.computeBoundingSphere()
  return geometry
}

export const HIP_JOINT: V = [0, HUMAN_HIP, 0]
