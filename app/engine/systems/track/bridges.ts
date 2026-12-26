// Built in the track frame: chainage `s`, lateral `u` to the right facing Tirano,
// and world Y, so a viaduct on the Brusio spiral curves with the track. The stone
// viaducts follow the reference photos (Brusio, Val da Pila, Ova da Bernina).
import { Color, Vector3 } from 'three'
import { toWorld } from '../../geo'
import { SURFACE_BALLAST, SURFACE_PLAIN, SURFACE_RING, SURFACE_STONE } from '../../materials/nodes/track-surfaces'
import { palette } from '../../palette'
import type { Heightfield } from '../../terrain/heightfield'
import type { Span } from '../../data/unpack'
import type { MeshBuilder } from '../mesh-builder'
import type { TrackLine } from '../../track/line'

/** Half-width of the viaduct at its side faces, in metres. RhB metre-gauge viaducts are about 4.6 m wide. */
export const BRIDGE_HALF_WIDTH = 2.3
export const PARAPET_INNER = 1.75
/** Parapet top over the track curve, in metres. The car floor is at 0.52 m, its body clears 1.61 m either side. */
export const PARAPET_TOP = 0.6
/** Parapet top down to the deck's underside, in metres: an eye lower than that is under the viaduct, not on it. Every arch crown is lower still. */
export const DECK_DEPTH = 1.5
const CORNICE_PROJECTION = 0.12
const CORNICE_BELOW = 0.3
export const BALLAST_TOP_V = 0.05
const RAILING_TOP = 1.2
const RAILING_POST = 2.4
/** Abutment half-length, in metres: it reaches this far into the span and this far under the embankment. */
const ABUTMENT = 2.5
/** Pier batter: how much each face leans out per metre of height. */
const BATTER = 0.035
const ARCH_MIN_HEIGHT = 2.5
const ARCH_MIN = 5
const ARCH_CLEAR_MIN = 8
const ARCH_CLEAR_MAX = 18
const ARCH_SEGMENTS = 16
const FACE_STEP = 2
const FOOTING = 1.2
/** Rail head plus contact wire plus a margin: the height another pass needs under an arch, in metres. */
export const UNDER_CLEARANCE = 6.4
const UNDER_HALF_WIDTH = 2.6
const RIVER_PIER_CLEAR = 2
const STEEL_SPAN = 22
/** The impost course at each pier's springing, as on the Brusio and Landwasser piers: depth and projection, metres. */
const IMPOST_DEPTH = 0.32
const IMPOST_OUT = 0.08
/** The keystone at each arch's crown stands proud of the ring: width along the face, rise over the extrados, projection. */
const KEYSTONE_WIDTH = 0.5
const KEYSTONE_RISE = 0.14
const KEYSTONE_OUT = 0.05
/** Height of the railing's middle bar over the curve, metres. */
const RAILING_MID = 0.85

/**
 * Bridges of the line that are steel. OpenStreetMap tags the four
 * Berninabach and Val Minor bridges `bridge:material=steel`; the photo of the
 * bridge at the south end of Lago Bianco ("RhB ABe 4-4 III Am See Brücke",
 * Wikimedia Commons) shows a steel girder deck on stone piers.
 */
const STEEL_BRIDGES: readonly { lat: number; lon: number }[] = [
  { lat: 46.4242711, lon: 9.9986612 },
  { lat: 46.4321035, lon: 9.9961282 },
  { lat: 46.4355214, lon: 9.9919535 },
  { lat: 46.427025, lon: 9.9950802 },
  { lat: 46.4049825, lon: 10.0246606 },
]
/** Arch counts OpenStreetMap gives (`bridge:spans`). */
const ARCH_COUNTS: readonly { lat: number; lon: number; arches: number }[] = [
  { lat: 46.2538732, lon: 10.1279388, arches: 9 },
]
const TAG_REACH = 60

export interface Arch {
  s0: number
  s1: number
  centre: number
  radius: number
  spring: number
  ring: number
}

export interface Pier {
  s: number
  half: number
  top: number
  foot: number
  ground: number
  end: -1 | 0 | 1
  solid: boolean
}

export interface BridgeDesign {
  start: number
  end: number
  steel: boolean
  arches: Arch[]
  piers: Pier[]
  girder: number
  under: { s: number; y: number }[]
}

class Frame {
  private readonly p = new Vector3()
  private readonly t = new Vector3()
  x = 0
  y = 0
  z = 0
  rx = 0
  rz = 0
  tx = 0
  tz = 0

  constructor(private readonly line: TrackLine) {}

  at(s: number): this {
    this.line.pointAtChainage(s, this.p)
    this.line.tangentAtChainage(s, this.t)
    const l = Math.hypot(this.t.x, this.t.z) || 1
    this.x = this.p.x
    this.y = this.p.y
    this.z = this.p.z
    this.tx = this.t.x / l
    this.tz = this.t.z / l
    this.rx = -this.tz
    this.rz = this.tx
    return this
  }
}

function tagged<T extends { lat: number; lon: number }>(line: TrackLine, span: Span, list: readonly T[]): T | null {
  const p = line.pointAtChainage((span.start + span.end) / 2, new Vector3())
  for (const item of list) {
    const w = toWorld(item.lat, item.lon)
    if (Math.hypot(w.x - p.x, w.z - p.z) < TAG_REACH) return item
  }
  return null
}

function lowestGround(field: Heightfield, frame: Frame, s0: number, s1: number, halfWidth: number): number {
  let low = Infinity
  const steps = Math.max(1, Math.ceil((s1 - s0) / 1))
  for (let k = 0; k <= steps; k++) {
    frame.at(s0 + ((s1 - s0) * k) / steps)
    for (const u of [-halfWidth, 0, halfWidth]) {
      low = Math.min(low, field.sampleHeight(frame.x + frame.rx * u, frame.z + frame.rz * u))
    }
  }
  return low
}

/** `passesUnder` reads the line alone, so it is kept across the rebuilds each arriving tile triggers. */
const underCache = new WeakMap<Span, { s: number; y: number }[]>()

function passesUnder(line: TrackLine, span: Span, frame: Frame): { s: number; y: number }[] {
  const cached = underCache.get(span)
  if (cached) return cached
  const along: number[] = []
  let x0 = Infinity
  let z0 = Infinity
  let x1 = -Infinity
  let z1 = -Infinity
  for (let s = span.start; s <= span.end; s += 1) {
    frame.at(s)
    along.push(s, frame.x, frame.y, frame.z)
    x0 = Math.min(x0, frame.x)
    z0 = Math.min(z0, frame.z)
    x1 = Math.max(x1, frame.x)
    z1 = Math.max(z1, frame.z)
  }
  const found: { s: number; y: number; d: number }[] = []
  const points = line.points
  const chainages = line.chainages
  const mid = (span.start + span.end) / 2
  const reach = BRIDGE_HALF_WIDTH + 3
  let lastIndex = -10
  for (let i = 0; i < chainages.length; i++) {
    if (Math.abs(chainages[i]! - mid) < (span.end - span.start) / 2 + 60) continue
    const x = points[i * 3]!
    const y = points[i * 3 + 1]!
    const z = points[i * 3 + 2]!
    if (x < x0 - reach || x > x1 + reach || z < z0 - reach || z > z1 + reach) continue
    let best = Infinity
    let k = 0
    for (let j = 0; j < along.length; j += 4) {
      const d = Math.hypot(x - along[j + 1]!, z - along[j + 3]!)
      if (d < best) {
        best = d
        k = j
      }
    }
    if (best > reach || along[k + 2]! < y) continue
    // One crossing is several points 5 m apart: keep the one nearest the axis.
    const last = found[found.length - 1]
    if (last && i - lastIndex <= 2) {
      if (best < last.d) Object.assign(last, { s: along[k]!, y, d: best })
    } else {
      found.push({ s: along[k]!, y, d: best })
    }
    lastIndex = i
  }
  const result = found.map(({ s, y }) => ({ s, y }))
  underCache.set(span, result)
  return result
}

// Each arch is level, its crown under the string course's lowest point: the line
// climbs up to 7 % and the real viaducts have no sloping arches. When another pass
// runs under the bridge, the arches shift until it goes through one.
export function designBridge(line: TrackLine, field: Heightfield, span: Span): BridgeDesign {
  const frame = new Frame(line)
  const start = span.start
  const end = span.end
  const length = end - start
  const steel = tagged(line, span, STEEL_BRIDGES) !== null
  const under = passesUnder(line, span, frame)

  // Clear heights under the axis, every metre. A gully under a viaduct is
  // narrow, so the arch test reads the upper quarter and the sizing the
  // deepest point.
  const heights: number[] = []
  for (let s = start; s <= end; s += 1) {
    frame.at(s)
    heights.push(frame.y - field.sampleHeight(frame.x, frame.z))
  }
  heights.sort((a, b) => a - b)
  const upperQuarter = heights[Math.floor(heights.length * 0.75)] ?? 0
  const deepest = heights[heights.length - 1] ?? 0

  const pier = (s: number, half: number, top: number, end: -1 | 0 | 1, halfWidth: number): Pier => {
    const g = lowestGround(field, frame, s - half - 1, s + half + 1, halfWidth + 1)
    return { s, half, top, foot: g - FOOTING, ground: g, end, solid: g < top }
  }

  // A bridge over a river or stream with no room for an arch is a steel
  // girder span, so the water passes under it.
  if (steel || (span.river !== undefined && (upperQuarter < ARCH_MIN_HEIGHT || length < 2 * ABUTMENT + ARCH_MIN))) {
    const girder = Math.min(Math.max(length / 14, 1.0), 2.2)
    let spans = Math.max(1, Math.ceil(length / STEEL_SPAN))
    const river = span.river
    const inRiver = (n: number) =>
      river !== undefined && Array.from({ length: n - 1 }, (_, k) => start + (length * (k + 1)) / n).some((s) => Math.abs(s - river) < 1 + RIVER_PIER_CLEAR)
    for (let extra = 0; extra < 3 && inRiver(spans); extra++) spans++
    const piers: Pier[] = []
    for (let k = 0; k <= spans; k++) {
      const s = start + (length * k) / spans
      const top = frame.at(s).y - CORNICE_BELOW - girder
      const endFlag: -1 | 0 | 1 = k === 0 ? -1 : k === spans ? 1 : 0
      piers.push(pier(s, endFlag === 0 ? 1.0 : ABUTMENT, top, endFlag, BRIDGE_HALF_WIDTH - 0.4))
    }
    return { start, end, steel: true, arches: [], piers, girder, under }
  }

  if (upperQuarter < ARCH_MIN_HEIGHT || length < 2 * ABUTMENT + ARCH_MIN) {
    const g = lowestGround(field, frame, start - ABUTMENT, end + ABUTMENT, BRIDGE_HALF_WIDTH)
    const block: Pier = { s: (start + end) / 2, half: length / 2 + ABUTMENT, top: g - FOOTING, foot: g - FOOTING, ground: g, end: 0, solid: false }
    return { start, end, steel, arches: [], piers: [block], girder: 0, under }
  }

  const inner = length - 2 * ABUTMENT
  const target = Math.min(Math.max(0.8 * deepest + 4, ARCH_CLEAR_MIN), ARCH_CLEAR_MAX)
  const half = Math.min(Math.max(0.06 * target + 0.45, 0.8), 1.6)
  let count = Math.max(1, Math.round((inner + 2 * half) / (target + 2 * half)))
  // Never below the smallest span the photos show, unless one arch is all there is room for.
  while (count > 1 && (inner - (count - 1) * 2 * half) / count < ARCH_CLEAR_MIN) count--
  count = tagged(line, span, ARCH_COUNTS)?.arches ?? count
  let arches: Arch[] = []
  let piers: Pier[] = []
  const layout = (left: number, right: number): boolean => {
    const rough = (inner - (count - 1) * 2 * half) / count
    const ring = Math.min(Math.max(0.35 + 0.035 * rough, 0.5), 1.0)
    const pierHalf = Math.max(half, ring + 0.15)
    const clearSpan = (length - left - right - (count - 1) * 2 * pierHalf) / count
    if (clearSpan < ARCH_MIN) return false
    const centres = [start]
    for (let k = 1; k < count; k++) centres.push(start + left + k * (clearSpan + 2 * pierHalf) - pierHalf)
    centres.push(end)
    arches = []
    for (let k = 0; k < count; k++) {
      const s0 = centres[k]! + (k === 0 ? left : pierHalf)
      const s1 = centres[k + 1]! - (k + 1 === count ? right : pierHalf)
      let top = Infinity
      for (let s = s0 - ring; s <= s1 + ring; s += 0.5) top = Math.min(top, frame.at(s).y)
      const radius = (s1 - s0) / 2
      const crown = top - CORNICE_BELOW - 0.15 - ring
      arches.push({ s0, s1, centre: (s0 + s1) / 2, radius, spring: crown - radius, ring })
    }
    piers = centres.map((s, k) => {
      const top = Math.min(arches[k - 1]?.spring ?? Infinity, arches[k]?.spring ?? Infinity)
      const flag: -1 | 0 | 1 = k === 0 ? -1 : k === count ? 1 : 0
      return pier(s, flag === -1 ? left : flag === 1 ? right : pierHalf, top, flag, BRIDGE_HALF_WIDTH)
    })
    const river = span.river
    if (river !== undefined && !arches.some((a) => river > a.s0 + RIVER_PIER_CLEAR && river < a.s1 - RIVER_PIER_CLEAR)) return false
    return under.every(({ s, y }) =>
      arches.some((a) => {
        const d = s - a.centre
        if (Math.abs(d) > a.radius - UNDER_HALF_WIDTH) return false
        return a.spring + Math.sqrt(a.radius * a.radius - d * d) >= y + UNDER_CLEARANCE
      }),
    )
  }
  let placed = layout(ABUTMENT, ABUTMENT)
  for (let extra = 0.5; !placed && extra <= target + 2 * half; extra += 0.5) {
    placed = layout(ABUTMENT + extra, ABUTMENT) || layout(ABUTMENT, ABUTMENT + extra)
  }
  // Otherwise keep the even layout; the test reports the pass it blocks.
  if (!placed) layout(ABUTMENT, ABUTMENT)
  return { start, end, steel, arches, piers, girder: 0, under }
}

export class BridgeColors {
  readonly stone = new Color(palette.viaductStone)
  readonly ring = new Color(palette.viaductRing)
  readonly ballast = new Color(palette.ballast)
  readonly steel = new Color(palette.bridgeSteel)
  readonly railing = new Color(palette.catenaryMast)
  readonly moss = new Color(palette.moss)
  private readonly scratch = new Color()

  /** Darker in the splash zone low on a pier, a little moss on north faces. `north` is 0 to 1. */
  weathered(base: Color, above: number, north: number): Color {
    const low = 1 - Math.min(Math.max(above / 4, 0), 1)
    const c = this.scratch.copy(base).multiplyScalar(1 - 0.24 * low)
    return c.lerp(this.moss, Math.min(0.35, (0.15 + 0.3 * low) * north))
  }
}

/** Far chunks leave out the railing posts, since they are under a pixel there. */
export function writeBridge(
  builder: MeshBuilder,
  line: TrackLine,
  design: BridgeDesign,
  colors: BridgeColors,
  railing: boolean,
): void {
  const frame = new Frame(line)
  const w = BRIDGE_HALF_WIDTH
  const start = design.start
  const end = design.end

  const cuts: number[] = []
  for (let s = start; s < end; s += FACE_STEP) cuts.push(s)
  cuts.push(end)
  for (const a of design.arches) {
    cuts.push(a.s0 - a.ring, a.s1 + a.ring)
    for (let k = 0; k <= ARCH_SEGMENTS; k++) cuts.push(a.centre - a.radius * Math.cos((Math.PI * k) / ARCH_SEGMENTS))
  }
  cuts.sort((a, b) => a - b)
  const sections = cuts.filter((s, i) => s >= start && s <= end && (i === 0 || s - cuts[i - 1]! > 0.05))

  const archAt = (s: number): Arch | null => design.arches.find((a) => s >= a.s0 - a.ring - 1e-6 && s <= a.s1 + a.ring + 1e-6) ?? null
  const pierAt = (s: number): Pier => {
    let best = design.piers[0]!
    for (const p of design.piers) if (Math.abs(p.s - s) < Math.abs(best.s - s)) best = p
    return best
  }
  const intrados = (a: Arch, s: number) => a.spring + Math.sqrt(Math.max(a.radius * a.radius - (s - a.centre) ** 2, 0))
  const extrados = (a: Arch, s: number) => a.spring + Math.sqrt(Math.max((a.radius + a.ring) ** 2 - (s - a.centre) ** 2, 0))

  const steel = design.steel

  const sideQuad = (
    sign: number,
    s0: number,
    s1: number,
    top0: number,
    bottom0: number,
    top1: number,
    bottom1: number,
    kind: number,
    arch: Arch | null,
    ground: number,
  ) => {
    const u = sign * w
    const f0 = frame.at(s0)
    const x0 = f0.x + f0.rx * u
    const z0 = f0.z + f0.rz * u
    const n0x = f0.rx * sign
    const n0z = f0.rz * sign
    const f1 = frame.at(s1)
    const x1 = f1.x + f1.rx * u
    const z1 = f1.z + f1.rz * u
    const n1x = f1.rx * sign
    const n1z = f1.rz * sign
    const coords = (s: number, y: number): [number, number, number] => {
      if (kind !== SURFACE_RING || !arch) return [s * sign, y, 0]
      const dx = s - arch.centre
      const dy = y - arch.spring
      const angle = Math.atan2(Math.max(dy, 0), dx)
      return [arch.radius * (Math.PI - angle), Math.max(Math.hypot(dx, dy) - arch.radius, 0), arch.ring]
    }
    const base = kind === SURFACE_RING ? colors.ring : kind === SURFACE_PLAIN ? colors.steel : colors.stone
    const vert = (x: number, y: number, z: number, nx: number, nz: number, s: number) => {
      const [cu, cv, cw] = coords(s, y)
      return builder.vertex(x, y, z, nx, 0, nz, colors.weathered(base, y - ground, Math.max(-nz, 0)), kind, cu, cv, cw)
    }
    const a0 = vert(x0, top0, z0, n0x, n0z, s0)
    const b0 = vert(x0, bottom0, z0, n0x, n0z, s0)
    const a1 = vert(x1, top1, z1, n1x, n1z, s1)
    const b1 = vert(x1, bottom1, z1, n1x, n1z, s1)
    // Facing +right on the right side: (a0, b0, a1) runs down then along,
    // whose normal is along x forward cross down, which is +right.
    if (sign > 0) {
      builder.triangle(a0, b0, a1)
      builder.triangle(b0, b1, a1)
    } else {
      builder.triangle(a0, a1, b0)
      builder.triangle(b0, a1, b1)
    }
  }

  for (let k = 0; k + 1 < sections.length; k++) {
    const s0 = sections[k]!
    const s1 = sections[k + 1]!
    const m = (s0 + s1) / 2
    const top0 = frame.at(s0).y - CORNICE_BELOW
    const top1 = frame.at(s1).y - CORNICE_BELOW
    const arch = archAt(m)
    const pier = pierAt(m)
    const ground = pier.ground
    for (const sign of [-1, 1]) {
      if (steel) {
        sideQuad(sign, s0, s1, top0 + CORNICE_BELOW - 0.02, top0 - 0.35, top1 + CORNICE_BELOW - 0.02, top1 - 0.35, SURFACE_PLAIN, null, ground)
        continue
      }
      if (arch && m > arch.s0 && m < arch.s1) {
        const e0 = extrados(arch, s0)
        const e1 = extrados(arch, s1)
        sideQuad(sign, s0, s1, top0, e0, top1, e1, SURFACE_STONE, arch, ground)
        sideQuad(sign, s0, s1, e0, intrados(arch, s0), e1, intrados(arch, s1), SURFACE_RING, arch, ground)
      } else if (arch) {
        const e0 = extrados(arch, s0)
        const e1 = extrados(arch, s1)
        sideQuad(sign, s0, s1, top0, e0, top1, e1, SURFACE_STONE, arch, ground)
        sideQuad(sign, s0, s1, e0, arch.spring, e1, arch.spring, SURFACE_RING, arch, ground)
        if (arch.spring > pier.top) {
          sideQuad(sign, s0, s1, arch.spring, pier.top, arch.spring, pier.top, SURFACE_STONE, null, ground)
        }
      } else {
        sideQuad(sign, s0, s1, top0, pier.top, top1, pier.top, SURFACE_STONE, null, ground)
      }
    }
  }

  if (!steel) {
    for (const a of design.arches) {
      const start2 = builder.vertexCount
      for (let k = 0; k <= ARCH_SEGMENTS; k++) {
        const theta = Math.PI - (Math.PI * k) / ARCH_SEGMENTS
        const s = a.centre + a.radius * Math.cos(theta)
        const y = a.spring + a.radius * Math.sin(theta)
        const f = frame.at(s)
        const cx = -Math.cos(theta)
        const cy = -Math.sin(theta)
        const arc = a.radius * (Math.PI - theta)
        for (const sign of [-1, 1]) {
          const u = sign * w
          const color = colors.weathered(colors.stone, y - a.spring + 1, 0.5)
          builder.vertex(f.x + f.rx * u, y, f.z + f.rz * u, f.tx * cx, cy, f.tz * cx, color, SURFACE_STONE, u, arc, 0)
        }
      }
      for (let k = 0; k < ARCH_SEGMENTS; k++) {
        const l0 = start2 + k * 2
        const r0 = l0 + 1
        const l1 = l0 + 2
        const r1 = l0 + 3
        // The barrel faces its own axis: at the first springing that is
        // forward along the line, and (right, left, next left) turns the other way.
        builder.triangle(l0, l1, r0)
        builder.triangle(r0, l1, r1)
      }
      for (const [s, facing, pierS] of [
        [a.s0, 1, a.s0 - 0.01],
        [a.s1, -1, a.s1 + 0.01],
      ] as const) {
        const p = pierAt(pierS)
        if (a.spring <= p.top + 0.01) continue
        const f = frame.at(s)
        const l = [f.x - f.rx * w, 0, f.z - f.rz * w]
        const r = [f.x + f.rx * w, 0, f.z + f.rz * w]
        builder.quad(
          [l[0]!, p.top, l[2]!],
          [r[0]!, p.top, r[2]!],
          [r[0]!, a.spring, r[2]!],
          [l[0]!, a.spring, l[2]!],
          [f.tx * facing, 0, f.tz * facing],
          colors.stone,
          SURFACE_STONE,
        )
      }
    }
  } else {
    const run = runOf(start, end)
    const bottom = -CORNICE_BELOW - design.girder
    for (const u0 of [-1.1, 1.1]) {
      for (const sign of [-1, 1]) {
        sweep(builder, frame, run, u0 + sign * 0.15, -0.35, u0 + sign * 0.15, bottom, sign, 0, colors.steel, SURFACE_PLAIN)
      }
      sweep(builder, frame, run, u0 - 0.3, bottom, u0 + 0.3, bottom, 0, -1, colors.steel, SURFACE_PLAIN)
    }
    sweep(builder, frame, run, -w, -0.35, w, -0.35, 0, -1, colors.steel, SURFACE_PLAIN)
  }

  for (const p of design.piers) {
    if (!p.solid) continue
    writePier(builder, frame, p, steel ? BRIDGE_HALF_WIDTH - 0.4 : w, colors)
    if (!steel && p.end === 0 && design.arches.length > 0) writeImpost(builder, frame, p, w, colors)
  }
  if (!steel) for (const a of design.arches) writeKeystone(builder, frame, a, w, colors)

  writeDeck(builder, frame, start, end, steel, colors, railing)
}

function writePier(builder: MeshBuilder, frame: Frame, p: Pier, halfWidth: number, colors: BridgeColors): void {
  const f = frame.at(p.s)
  const { x, z, tx, tz, rx, rz } = f
  const rows = [p.top]
  if (p.ground + 3 < p.top) rows.push(p.ground + 3)
  if (p.ground < p.top) rows.push(p.ground)
  rows.push(p.foot)
  const half = (y: number) => p.half + BATTER * (p.top - y)
  const wide = (y: number) => halfWidth + BATTER * (p.top - y)
  const corner = (along: number, across: number, y: number): number[] => [x + tx * along + rx * across, y, z + tz * along + rz * across]
  // The top shows only where an abutment runs out under the embankment and the ground falls away.
  if (p.end !== 0) {
    builder.quad(corner(-p.half, -halfWidth, p.top), corner(p.half, -halfWidth, p.top), corner(p.half, halfWidth, p.top), corner(-p.half, halfWidth, p.top), [0, 1, 0], colors.stone, SURFACE_STONE)
  }
  for (let r = 0; r + 1 < rows.length; r++) {
    const ya = rows[r]!
    const yb = rows[r + 1]!
    const colorFor = (nz: number) => colors.weathered(colors.stone, (ya + yb) / 2 - p.ground, Math.max(-nz, 0))
    // Faces toward +along, -along, +across, -across. The batter tilts each
    // normal slightly up; flat normals keep the toon ramp even on the face.
    for (const [a, c, nx, nz] of [
      [1, 0, tx, tz],
      [-1, 0, -tx, -tz],
      [0, 1, rx, rz],
      [0, -1, -rx, -rz],
    ] as const) {
      const color = colorFor(nz)
      if (a !== 0) {
        const qa = corner(a * half(ya), -wide(ya), ya)
        const qb = corner(a * half(ya), wide(ya), ya)
        const qc = corner(a * half(yb), wide(yb), yb)
        const qd = corner(a * half(yb), -wide(yb), yb)
        builder.quad(qa, qb, qc, qd, [nx, BATTER, nz], color, SURFACE_STONE)
      } else {
        const qa = corner(-half(ya), c * wide(ya), ya)
        const qb = corner(half(ya), c * wide(ya), ya)
        const qc = corner(half(yb), c * wide(yb), yb)
        const qd = corner(-half(yb), c * wide(yb), yb)
        builder.quad(qa, qb, qc, qd, [nx, BATTER, nz], color, SURFACE_STONE)
      }
    }
  }
}

/** A block round the pier's top at the springing, proud of every face. */
function writeImpost(builder: MeshBuilder, frame: Frame, p: Pier, halfWidth: number, colors: BridgeColors): void {
  const { x, z, tx, tz, rx, rz } = frame.at(p.s)
  const corner = (along: number, across: number, y: number): number[] => [x + tx * along + rx * across, y, z + tz * along + rz * across]
  const a = p.half + IMPOST_OUT
  const c = halfWidth + IMPOST_OUT
  writeBlock(builder, corner, a, c, p.top - IMPOST_DEPTH, p.top, colors.weathered(colors.ring, p.top - p.ground, 0.3), { tx, tz, rx, rz })
}

/** The keystone at the crown of an arch, on both faces of the viaduct. */
function writeKeystone(builder: MeshBuilder, frame: Frame, a: Arch, halfWidth: number, colors: BridgeColors): void {
  const { x, z, tx, tz, rx, rz } = frame.at(a.centre)
  const crown = a.spring + a.radius
  for (const side of [-1, 1]) {
    const u = side * (halfWidth + KEYSTONE_OUT / 2)
    const corner = (along: number, across: number, y: number): number[] => [x + tx * along + rx * (u + across), y, z + tz * along + rz * (u + across)]
    writeBlock(builder, corner, KEYSTONE_WIDTH / 2, KEYSTONE_OUT / 2, crown - 0.02, crown + a.ring + KEYSTONE_RISE, colors.ring, { tx, tz, rx, rz })
  }
}

/** A box of half sizes `along` and `across` round a local corner function, from y0 to y1, all six faces. */
function writeBlock(
  builder: MeshBuilder,
  corner: (along: number, across: number, y: number) => number[],
  along: number,
  across: number,
  y0: number,
  y1: number,
  color: Color,
  axes: { tx: number; tz: number; rx: number; rz: number },
): void {
  const { tx, tz, rx, rz } = axes
  for (const s of [-1, 1]) {
    builder.quad(corner(s * along, -across, y1), corner(s * along, across, y1), corner(s * along, across, y0), corner(s * along, -across, y0), [s * tx, 0, s * tz], color, SURFACE_STONE)
    builder.quad(corner(-along, s * across, y1), corner(along, s * across, y1), corner(along, s * across, y0), corner(-along, s * across, y0), [s * rx, 0, s * rz], color, SURFACE_STONE)
  }
  builder.quad(corner(-along, -across, y1), corner(along, -across, y1), corner(along, across, y1), corner(-along, across, y1), [0, 1, 0], color, SURFACE_STONE)
  builder.quad(corner(-along, -across, y0), corner(along, -across, y0), corner(along, across, y0), corner(-along, across, y0), [0, -1, 0], color, SURFACE_STONE)
}

function writeDeck(
  builder: MeshBuilder,
  frame: Frame,
  start: number,
  end: number,
  steel: boolean,
  colors: BridgeColors,
  railing: boolean,
): void {
  const run = runOf(start, end)
  const w = BRIDGE_HALF_WIDTH
  const outer = steel ? w : w + CORNICE_PROJECTION
  const parapetTop = steel ? BALLAST_TOP_V + 0.25 : PARAPET_TOP
  const edgeColor = steel ? colors.steel : colors.stone
  const kind = steel ? SURFACE_PLAIN : SURFACE_STONE

  const strip = (ua: number, va: number, ub: number, vb: number, nu: number, nv: number, color: Color, surface: number) =>
    sweep(builder, frame, run, ua, va, ub, vb, nu, nv, color, surface)

  strip(-PARAPET_INNER, BALLAST_TOP_V, PARAPET_INNER, BALLAST_TOP_V, 0, 1, colors.ballast, SURFACE_BALLAST)
  for (const sign of [-1, 1]) {
    strip(sign * PARAPET_INNER, parapetTop, sign * PARAPET_INNER, BALLAST_TOP_V, -sign, 0, edgeColor, kind)
    strip(sign * PARAPET_INNER, parapetTop, sign * outer, parapetTop, 0, 1, edgeColor, kind)
    strip(sign * outer, parapetTop, sign * outer, -CORNICE_BELOW, sign, 0, edgeColor, kind)
    if (!steel) strip(sign * outer, -CORNICE_BELOW, sign * w, -CORNICE_BELOW, 0, -1, edgeColor, kind)
  }

  for (const sign of [-1, 1]) {
    const u = sign * (w - 0.1)
    strip(u - 0.03, RAILING_TOP, u + 0.03, RAILING_TOP, 0, 1, colors.railing, SURFACE_PLAIN)
    strip(u + 0.02 * sign, RAILING_MID + 0.02, u + 0.02 * sign, RAILING_MID - 0.02, sign, 0, colors.railing, SURFACE_PLAIN)
    strip(u - 0.02 * sign, RAILING_MID + 0.02, u - 0.02 * sign, RAILING_MID - 0.02, -sign, 0, colors.railing, SURFACE_PLAIN)
    strip(u + 0.03 * sign, RAILING_TOP, u + 0.03 * sign, RAILING_TOP - 0.06, sign, 0, colors.railing, SURFACE_PLAIN)
    strip(u - 0.03 * sign, RAILING_TOP, u - 0.03 * sign, RAILING_TOP - 0.06, -sign, 0, colors.railing, SURFACE_PLAIN)
    if (!railing) continue
    for (let s = start + RAILING_POST / 2; s < end; s += RAILING_POST) {
      const f = frame.at(s)
      const cx = f.x + f.rx * u
      const cz = f.z + f.rz * u
      const y0 = f.y + parapetTop
      const y1 = f.y + RAILING_TOP
      const c = (a: number, b: number, y: number) => [cx + f.tx * a + f.rx * b, y, cz + f.tz * a + f.rz * b]
      const d = 0.03
      builder.quad(c(d, -d, y0), c(d, d, y0), c(d, d, y1), c(d, -d, y1), [f.tx, 0, f.tz], colors.railing)
      builder.quad(c(-d, -d, y0), c(-d, d, y0), c(-d, d, y1), c(-d, -d, y1), [-f.tx, 0, -f.tz], colors.railing)
      builder.quad(c(-d, d, y0), c(d, d, y0), c(d, d, y1), c(-d, d, y1), [f.rx, 0, f.rz], colors.railing)
      builder.quad(c(-d, -d, y0), c(d, -d, y0), c(d, -d, y1), c(-d, -d, y1), [-f.rx, 0, -f.rz], colors.railing)
    }
  }
}

function runOf(start: number, end: number): number[] {
  const run: number[] = []
  for (let s = start; s < end - 0.05; s += FACE_STEP) run.push(s)
  run.push(end)
  return run
}

function sweep(
  builder: MeshBuilder,
  frame: Frame,
  run: number[],
  ua: number,
  va: number,
  ub: number,
  vb: number,
  nu: number,
  nv: number,
  color: Color,
  surface: number,
): void {
  const first = builder.vertexCount
  // Walls get courses along the chainage and up; flat faces across and along.
  const flat = Math.abs(nv) > 0.7
  for (const s of run) {
    const f = frame.at(s)
    const nx = f.rx * nu
    const nz = f.rz * nu
    builder.vertex(f.x + f.rx * ua, f.y + va, f.z + f.rz * ua, nx, nv, nz, color, surface, flat ? ua : s, flat ? s : f.y + va)
    builder.vertex(f.x + f.rx * ub, f.y + vb, f.z + f.rz * ub, nx, nv, nz, color, surface, flat ? ub : s, flat ? s : f.y + vb)
  }
  // Winding from the first quad, as in `TrackMeshes.writeStrip`: the frame
  // turns smoothly, so it holds for the whole strip.
  const f0 = frame.at(run[0]!)
  const x0 = f0.x
  const y0 = f0.y
  const z0 = f0.z
  const rx = f0.rx
  const rz = f0.rz
  const f1 = frame.at(run[1] ?? run[0]! + 1)
  const px = f1.x - x0
  const py = f1.y - y0
  const pz = f1.z - z0
  const ex = rx * (ub - ua)
  const ey = vb - va
  const ez = rz * (ub - ua)
  const cx = ey * pz - ez * py
  const cy = ez * px - ex * pz
  const cz = ex * py - ey * px
  const forward = cx * rx * nu + cy * nv + cz * rz * nu > 0
  for (let k = 0; k + 1 < run.length; k++) {
    const a0 = first + k * 2
    if (forward) {
      builder.triangle(a0, a0 + 1, a0 + 2)
      builder.triangle(a0 + 1, a0 + 3, a0 + 2)
    } else {
      builder.triangle(a0, a0 + 2, a0 + 1)
      builder.triangle(a0 + 1, a0 + 2, a0 + 3)
    }
  }
}
