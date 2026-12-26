/**
 * The geometry every code-made plant is built from: round tubes for trunks
 * and branches, ribbons for needle and leaf sprays, small cards for flower
 * heads, painted clump cards (the kit's canopy and meadow pictures) that
 * turn to face the viewer, and foliage masses: low-poly blobs lit as one
 * ball, whose outline the shader breaks with brush-stroke cuts. A plant is a list of triangles, three vertices each, in the
 * vertex layout `plants/pack.ts` writes for the shader. No three.js, so the
 * tests run it in Node.
 */

import { SURFACES_LOOK } from '../../painterly/look/surfaces'

export type Vec = [number, number, number]

/** What a vertex belongs to; the shader lights and cuts each differently. */
export const SURFACE = { bark: 0, needles: 1, leaves: 2, petals: 3 } as const
export type Surface = (typeof SURFACE)[keyof typeof SURFACE]

/**
 * The drawn pattern a spray, leaf or petal ribbon is cut to in the shader
 * (`materials/nodes/lib/plant-patterns.ts`), numbered to fit five bits.
 */
export const PATTERN = {
  /** Norway spruce: a dense mass of shoots with a ragged, needled edge. */
  spruce: 0,
  /** Larch: star-shaped needle tufts in a soft cloud. */
  larch: 1,
  /** Stone pine and mountain pine: long needles radiating in a brush from a twig's end. */
  pine: 2,
  /** Broad leaves along a twig: chestnut, ash, walnut, hazel, birch. */
  leaf: 3,
  /** Green alder: ovate, finely toothed leaves. */
  alder: 4,
  /** Alpine rose: narrow glossy leaves in rosettes. */
  rose: 5,
  /** Juniper: short prickly needles in whorls of three. */
  juniper: 6,
  /** Dwarf willow: small rounded grey-green leaves. */
  willow: 7,
  /** A grass blade, cut to a tapering point. */
  blade: 8,
  /** A grass seed head: a spike or an open panicle. */
  seed: 9,
  /** A round flower head: daisy, arnica, buttercup; the petals ray out. */
  ray: 10,
  /** A bell or cup: harebell, gentian. */
  bell: 11,
  /** A dense spike or ball: bistort, clover, rampion. */
  spike: 12,
  /** A flat umbel or a cotton tuft: yarrow, cotton grass. */
  umbel: 13,
  /** Spruce branchlets hanging from a branch in a curtain, the Alpine comb form. */
  hang: 14,
  /** Broad round leaves in a clump at a twig's end, as green alder carries them. */
  clump: 15,
  /** A painted clump of foliage from the kit, on a card the shader turns to face the viewer. */
  card: 16,
  /** A foliage mass (`PlantMesh.mass`): a closed blob whose outline is cut to brush strokes. */
  mass: 17,
} as const
export type Pattern = (typeof PATTERN)[keyof typeof PATTERN]

/**
 * Floats per vertex: position, colour, normal, flags, then u, v, sway and
 * light, then on a foliage mass the mass's own surface normal (before it
 * turns toward the crown's) and its radius in metres at scale 1, all 0 off
 * a mass (`plants/index.ts` packs them). Bark keeps its tube's radius at
 * that point in the last float, 0 at a closed tip.
 */
export const VERTEX_FLOATS = 16

/** The plant shader carries a vertex's surface plus its variant's sub-kind times this in one interpolated float. */
export const SUBKIND_STEP = 4

/**
 * Splits the plant shader's interpolated `surface + subKind * SUBKIND_STEP`
 * back into its whole numbers, reading each half a step off its edge: the
 * interpolation can land a hair under a whole number, and a plain floor
 * would then turn bark (surface 0) into a leaf surface and cut it to a
 * needle pattern, pixel by pixel. The shader decodes the same way.
 *
 * @returns The surface, within the interpolation error of a whole number, and the sub-kind.
 */
export function decodeSurface(packed: number): { surface: number; subKind: number } {
  const flags = packed + 0.5
  const subKind = Math.floor(flags / SUBKIND_STEP)
  return { surface: flags - subKind * SUBKIND_STEP - 0.5, subKind }
}

/**
 * Output pixels a trunk or limb is at least as wide on screen. Thinner, the
 * temporal resolve's jitter covers and uncovers it from frame to frame, so
 * it reads as a flickering, see-through line.
 */
export const TRUNK_MIN_PIXELS = 2
/** Tubes at least this thick, metres at scale 1, keep their width on screen; twigs may thin out. */
export const TRUNK_MIN_RADIUS = 0.07
/** Most a tube grows, in its own radii, so a far trunk stays a line and not a post. */
export const TRUNK_MAX_GROWTH = 2

/**
 * Metres a bark tube grows round its axis so it is `TRUNK_MIN_PIXELS` wide
 * on screen. The plant shader does the same in the camera pass; shadows
 * keep the true radius.
 *
 * @param distance Metres from the eye.
 * @param pixel Radians one output pixel spans.
 * @param radius The tube's radius at scale 1, metres.
 * @param scale The tree's own scale.
 */
export function trunkGrowth(distance: number, pixel: number, radius: number, scale = 1): number {
  if (radius < TRUNK_MIN_RADIUS) return 0
  const r = radius * scale
  return Math.min(Math.max((distance * pixel * TRUNK_MIN_PIXELS) / 2 - r, 0), r * TRUNK_MAX_GROWTH)
}

export const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const scale = (a: Vec, s: number): Vec => [a[0] * s, a[1] * s, a[2] * s]
export const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const lerp = (a: Vec, b: Vec, t: number): Vec => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
export const length = (a: Vec): number => Math.hypot(a[0], a[1], a[2])
export function unit(a: Vec): Vec {
  const l = length(a) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}
export function smooth(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
export const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))

/** A unit vector at `yaw` radians about Y from +x, tipped `pitch` radians above the horizontal. */
export function direction(yaw: number, pitch: number): Vec {
  const c = Math.cos(pitch)
  return [Math.cos(yaw) * c, Math.sin(pitch), Math.sin(yaw) * c]
}

/** Any unit vector square to `d`. */
export function across(d: Vec): Vec {
  return unit(Math.abs(d[1]) < 0.95 ? cross(d, [0, 1, 0]) : cross(d, [1, 0, 0]))
}

/** sRGB hex to linear RGB. */
export function linear(hex: number): Vec {
  const f = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
  return [f(((hex >> 16) & 255) / 255), f(((hex >> 8) & 255) / 255), f((hex & 255) / 255)]
}

export const tint = (c: Vec, s: number): Vec => [c[0] * s, c[1] * s, c[2] * s]

/** A small seeded random, 0 to 1. */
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

/**
 * How a point of the plant moves in the wind and how open it is to the sky.
 * `sway` is 0 on the trunk and grows toward a branch tip, so branches swing
 * on the trunk's own sway; `light` is 1 at the open outside of a crown and
 * falls toward its heart, where the shader deepens the colour instead of
 * darkening it to black.
 */
export interface Tone {
  sway: number
  light: number
}

/** The build of a foliage mass (`PlantMesh.mass`). */
export interface MassShape {
  sides: number
  rings: number
  /** 0 an even blob to 1 a point at the axis's far end. */
  taper: number
  /** 0 round below to 1 a flat underside. */
  flat: number
  /** 0 to 0.3: how far each ring vertex moves in or out. */
  lumps: number
}

/** Everything a species builder emits into. */
export class PlantMesh {
  private readonly data: number[] = []
  /** Draws each spray's pick, which sets its wind phase and when it drops its needles. */
  private readonly rand: () => number
  /** Per drawn trunk, branch or stem: axis start x, y, z and end x, y, z, for the tests. */
  readonly axes: number[] = []
  /** Per foliage ribbon, card or mass: its centre, for the tests. */
  readonly sprays: number[] = []
  /** Foliage masses emitted so far. */
  masses = 0
  /** Bends every emitted point, as a whole tree leans or a bent pine is blown over. */
  bend: (p: Vec) => Vec = (p) => p

  constructor(seed: number) {
    this.rand = random(seed ^ 0x2c1b3c6d)
  }

  /** Vertices emitted so far. */
  get vertices(): number {
    return this.data.length / VERTEX_FLOATS
  }

  private vertex(p: Vec, n: Vec, c: Vec, surface: Surface, snow: number, pick: number, pattern: Pattern, u: number, v: number, tone: Tone, mass?: { normal: Vec; radius: number }, barkRadius = 0): void {
    const q = this.bend(p)
    const m = mass?.normal ?? [0, 0, 0]
    this.data.push(q[0], q[1], q[2], 0, n[0], n[1], n[2], 0, u, v, tone.sway, tone.light, m[0], m[1], m[2], mass ? mass.radius : barkRadius)
    this.colours.push(c[0], c[1], c[2])
    this.flags.push(surface, snow, Math.min(63, Math.floor(pick * 64)), pattern)
  }

  /** Per vertex: linear r, g, b. Kept apart so the packer can encode them. */
  readonly colours: number[] = []
  /** Per vertex: surface, snow, pick step (0 to 63) and pattern. */
  readonly flags: number[] = []

  /** A random 0 to 1 for a spray's phase and season pick. */
  pick(): number {
    return this.rand()
  }

  /**
   * A round tube along `path`, `radii` per point, with smooth normals.
   * `u` runs round the tube 0 to 1 and `v` along it in metres, for the bark
   * pattern. A zero last radius closes the tip to a point.
   */
  tube(path: Vec[], radii: number[], sides: number, colour: Vec, tones: Tone[], snow = 0): void {
    if (path.length < 2) return
    this.axes.push(...path[0]!, ...path[path.length - 1]!)
    const frames: { u: Vec; w: Vec }[] = []
    let prevU: Vec | null = null
    for (let k = 0; k < path.length; k++) {
      const d = unit(sub(path[Math.min(k + 1, path.length - 1)]!, path[Math.max(k - 1, 0)]!))
      // Carry the ring's frame along the path, so a curving branch does not twist.
      let u: Vec = prevU ? unit(sub(prevU, scale(d, dot(prevU, d)))) : across(d)
      if (length(u) < 0.5) u = across(d)
      frames.push({ u, w: cross(d, u) })
      prevU = u
    }
    const turn = this.rand() * Math.PI * 2
    let along = 0
    const rings: { p: Vec; n: Vec; u: number; v: number; r: number }[][] = []
    for (let k = 0; k < path.length; k++) {
      if (k > 0) along += length(sub(path[k]!, path[k - 1]!))
      const { u, w } = frames[k]!
      const ring: { p: Vec; n: Vec; u: number; v: number; r: number }[] = []
      for (let s = 0; s <= sides; s++) {
        const t = turn + (s / sides) * Math.PI * 2
        const n = add(scale(u, Math.cos(t)), scale(w, Math.sin(t)))
        ring.push({ p: add(path[k]!, scale(n, radii[k]!)), n, u: s / sides, v: along, r: radii[k]! })
      }
      rings.push(ring)
    }
    const pick = this.rand()
    for (let k = 0; k + 1 < rings.length; k++) {
      const a = rings[k]!
      const b = rings[k + 1]!
      const ta = tones[Math.min(k, tones.length - 1)]!
      const tb = tones[Math.min(k + 1, tones.length - 1)]!
      const tip = radii[k + 1]! <= 1e-4
      for (let s = 0; s < sides; s++) {
        const shade = tint(colour, 0.94 + ((s * 7919 + k * 104729) % 97) / 97 * 0.12)
        const emit = (r: typeof a[number], tone: Tone) => this.vertex(r.p, r.n, shade, SURFACE.bark, snow && r.n[1] > 0.3 ? 1 : 0, pick, 0, r.u, r.v, tone, undefined, r.r)
        if (tip) {
          emit(a[s]!, ta)
          emit(a[s + 1]!, ta)
          emit({ p: path[k + 1]!, n: unit(sub(path[k + 1]!, path[k]!)), u: (s + 0.5) / sides, v: b[s]!.v, r: 0 }, tb)
        } else {
          emit(a[s]!, ta)
          emit(a[s + 1]!, ta)
          emit(b[s + 1]!, tb)
          emit(a[s]!, ta)
          emit(b[s + 1]!, tb)
          emit(b[s]!, tb)
        }
      }
    }
  }

  /**
   * A foliage ribbon along `path`: `widths` per point across `side`, one
   * unit vector per point. `u` runs 0 to 1 along it and `v` -1 to 1 across,
   * for the pattern the shader cuts. `normals` per point are the light
   * normals, usually leaning out of the crown, shared by both faces.
   */
  ribbon(path: Vec[], widths: number[], sides: Vec[], normals: Vec[], colour: Vec, surface: Surface, pattern: Pattern, tones: Tone[], snow = 0, colourTip?: Vec): void {
    if (path.length < 2) return
    const pick = this.rand()
    const mid = path[Math.floor(path.length / 2)]!
    this.sprays.push(mid[0], mid[1], mid[2])
    const n = path.length - 1
    for (let k = 0; k < n; k++) {
      const u0 = k / n
      const u1 = (k + 1) / n
      const at = (i: number, v: number): Vec => add(path[i]!, scale(sides[i]!, widths[i]! * v))
      const c0 = colourTip ? lerp(colour, colourTip, u0) : colour
      const c1 = colourTip ? lerp(colour, colourTip, u1) : colour
      const t0 = tones[Math.min(k, tones.length - 1)]!
      const t1 = tones[Math.min(k + 1, tones.length - 1)]!
      const s0 = snow && normals[k]![1] > 0.4 ? 1 : 0
      const s1 = snow && normals[k + 1]![1] > 0.4 ? 1 : 0
      const e = (i: number, v: number, u: number, c: Vec, t: Tone, s: number) => this.vertex(at(i, v), normals[i]!, c, surface, s, pick, pattern, u, v, t)
      if (widths[k + 1]! <= 1e-4) {
        e(k, -1, u0, c0, t0, s0)
        e(k, 1, u0, c0, t0, s0)
        e(k + 1, 0, u1, c1, t1, s1)
        continue
      }
      e(k, -1, u0, c0, t0, s0)
      e(k, 1, u0, c0, t0, s0)
      e(k + 1, 1, u1, c1, t1, s1)
      e(k, -1, u0, c0, t0, s0)
      e(k + 1, 1, u1, c1, t1, s1)
      e(k + 1, -1, u1, c1, t1, s1)
    }
  }

  /** A flat card centred on `centre`, spanned by `right` and `up` (half sizes), for a flower head or a seed head. */
  card(centre: Vec, right: Vec, up: Vec, normal: Vec, colour: Vec, surface: Surface, pattern: Pattern, tone: Tone): void {
    const pick = this.rand()
    const corner = (x: number, y: number): Vec => add(centre, add(scale(right, x), scale(up, y)))
    const e = (x: number, y: number) => this.vertex(corner(x, y), normal, colour, surface, 0, pick, pattern, (x + 1) / 2, y, tone)
    e(-1, -1)
    e(1, -1)
    e(1, 1)
    e(-1, -1)
    e(1, 1)
    e(-1, 1)
  }

  /**
   * A painted clump card: a square of half size `half` metres centred on
   * `centre`, which the shader turns to face the viewer. Each vertex holds
   * the centre, and its corner's offset in metres as u (right) and v (up).
   * `normal` is the light normal at the centre, usually the crown's ball.
   * `layer` names the kit picture outright, for meadow cards.
   */
  clumpCard(centre: Vec, half: number, normal: Vec, colour: Vec, surface: Surface, snow: number, tone: Tone, layer?: number): void {
    // A meadow card names its picture outright, in the pick's 64 steps; a crown's cards pick theirs at random.
    const pick = layer === undefined ? this.rand() : (layer + 0.5) / 64
    this.sprays.push(...this.bend(centre))
    const e = (x: number, y: number) => this.vertex(centre, normal, colour, surface, snow, pick, PATTERN.card, x * half, y * half, tone)
    e(-1, -1)
    e(1, -1)
    e(1, 1)
    e(-1, -1)
    e(1, 1)
    e(-1, 1)
  }

  /**
   * A foliage mass: a lumpy blob round `centre`, its poles at the two ends
   * of `axis` (a unit vector, such as a branch's line), `sides` round and
   * `rings` long, with half sizes along the axis, across it in the
   * horizontal, and square to both (`up`), in metres. `shape.taper` (0 to
   * 1) narrows it toward the axis's far end, to a point at 1, as a spruce
   * frond ends; `shape.flat` (0 to 1) flattens its underside, as a leaf pad
   * does. Its light normal is its own surface normal turned `bend` of the
   * way toward `crown`, the crown's normal at the centre, so a mass shades
   * as one ball within the crown's. `light(p, out)` gives the openness to
   * the sky at a vertex (`Tone.light`), where `out` is its unit direction
   * from the centre; the whole mass shares one `sway`, so it moves in the
   * wind as one piece. `shape.lumps` (0 to 0.3) moves each ring vertex in
   * or out by up to that share.
   */
  mass(centre: Vec, axis: Vec, half: { along: number; across: number; up: number }, shape: MassShape, crown: Vec, bend: number,
    colour: Vec, surface: Surface, snow: number, sway: number, light: (p: Vec, out: Vec) => number): void {
    const pick = this.rand()
    this.sprays.push(...this.bend(centre))
    this.masses++
    const a = unit(axis)
    const b = unit(Math.abs(a[1]) < 0.95 ? cross([0, 1, 0], a) : [1, 0, 0])
    const c = cross(a, b)
    const { sides, rings, taper, flat, lumps } = shape
    const radius = Math.max(half.along, half.across, half.up)
    const turn = (this.rand() - 0.5) * 0.4
    type Point = { p: Vec; n: Vec; own: Vec; out: Vec }
    // Rows from the near pole to the far one; the poles are single points.
    const rows: Point[][] = []
    for (let r = 0; r <= rings + 1; r++) {
      const theta = (r / (rings + 1)) * Math.PI
      const x = Math.cos(theta)
      // Narrower toward the far end; the near half keeps its full width.
      const profile = 1 - taper * smooth(-0.2, 1, -x)
      const row: Point[] = []
      const count = r === 0 || r === rings + 1 ? 1 : sides
      for (let k = 0; k < count; k++) {
        // The first vertex of a ring is underneath, so a three-sided mass has a flat top and a keel.
        const phi = turn - Math.PI / 2 + ((k + (r % 2) * 0.5) / sides) * Math.PI * 2
        const sy = Math.sin(theta) * Math.sin(phi)
        const sz = Math.sin(theta) * Math.cos(phi)
        const lump = count === 1 ? 1 : 1 + (this.rand() * 2 - 1) * lumps
        const under = sy < 0 ? 1 - flat : 1
        // x runs to -1 at the far pole; the axis points to the far end.
        const local: Vec = [-x * half.along, sy * half.up * profile * under * lump, sz * half.across * profile * lump]
        const offset = add(add(scale(a, local[0]), scale(c, local[1])), scale(b, local[2]))
        const own = unit(add(add(scale(a, -x / half.along), scale(c, sy / Math.max(half.up * profile * under, 1e-3))), scale(b, sz / Math.max(half.across * profile, 1e-3))))
        row.push({ p: add(centre, offset), n: unit(add(scale(own, 1 - bend), scale(crown, bend))), own, out: unit(offset) })
      }
      rows.push(row)
    }
    const e = (q: Point) => this.vertex(q.p, q.n, colour, surface, snow && q.n[1] > 0.3 ? 1 : 0, pick, PATTERN.mass, 0, 0, { sway, light: light(q.p, q.out) }, { normal: q.own, radius })
    // Wound to face out, so a mass draws its front faces only; where a thin taper folds a facet, the facet turns.
    const tri = (p0: Point, p1: Point, p2: Point) => {
      const facing = dot(cross(sub(p1.p, p0.p), sub(p2.p, p0.p)), add(add(p0.own, p1.own), p2.own))
      e(p0)
      if (facing >= 0) {
        e(p1)
        e(p2)
      } else {
        e(p2)
        e(p1)
      }
    }
    for (let r = 0; r <= rings; r++) {
      const top = rows[r]!
      const bottom = rows[r + 1]!
      for (let k = 0; k < sides; k++) {
        const k1 = (k + 1) % sides
        if (top.length === 1) {
          tri(top[0]!, bottom[k1]!, bottom[k]!)
        } else if (bottom.length === 1) {
          tri(top[k]!, top[k1]!, bottom[0]!)
        } else {
          // Each row is turned half a step from the one before, so a band is a strip of even triangles.
          const odd = r % 2 === 1
          const b0 = bottom[odd ? k1 : k]!
          tri(top[k]!, top[k1]!, b0)
          tri(top[k1]!, bottom[odd ? (k + 2) % sides : k1]!, b0)
        }
      }
    }
  }

  /** The raw vertex data: position, then 0 for the colour, normal, 0 for the flags, u, v, sway, light, mass centre and radius. */
  floats(): Float32Array {
    return new Float32Array(this.data)
  }
}

/** One built plant: its triangles in the pack layout, and the measures the tests and the draws read. */
export interface PlantShape {
  name: string
  group: string
  variant: number
  /** `VERTEX_FLOATS` per vertex; colour and flags slots are 0 until packed. */
  data: Float32Array
  /** Linear r, g, b per vertex. */
  colours: Float32Array
  /** Surface, snow, pick step and pattern per vertex. */
  flags: Uint8Array
  triangles: number
  /** Metres at scale 1: the top over the base and the widest reach from the trunk axis. */
  height: number
  reach: number
  /** Metres at scale 1: the lowest foliage. */
  crownBase: number
  axes: Float32Array
  sprays: Float32Array
  /** Foliage masses in the crown. */
  masses: number
}

/**
 * Turns the light normals of needles, leaves and petals toward those of the
 * ellipsoid round the crown, so a crown shades as one soft mass, as a
 * painter models it, instead of as many small cards. Bark keeps its own.
 */
function roundCrown(data: Float32Array, flags: ArrayLike<number>, crownBase: number, height: number, reach: number): void {
  const share = SURFACES_LOOK.foliage.crownRoundness
  const centreY = (crownBase + height) / 2
  const halfY = Math.max((height - crownBase) / 2, 0.05)
  const halfXZ = Math.max(reach, 0.05)
  for (let v = 0; v < flags.length / 4; v++) {
    // A mass is already lit as its own ball within the crown's.
    if (flags[v * 4] === SURFACE.bark || flags[v * 4 + 3] === PATTERN.mass) continue
    const o = v * VERTEX_FLOATS
    const round = unit([data[o]! / (halfXZ * halfXZ), (data[o + 1]! - centreY) / (halfY * halfY), data[o + 2]! / (halfXZ * halfXZ)])
    const n = unit([
      data[o + 4]! * (1 - share) + round[0] * share,
      data[o + 5]! * (1 - share) + round[1] * share,
      data[o + 6]! * (1 - share) + round[2] * share,
    ])
    data.set(n, o + 4)
  }
}

export function finishShape(mesh: PlantMesh, name: string, group: string, variant: number): PlantShape {
  const data = mesh.floats()
  let height = 0
  let reach = 0
  let crownBase = Infinity
  for (let i = 0; i < data.length; i += VERTEX_FLOATS) {
    // A clump card turns to face the viewer, so its corner may reach out its half size any way.
    const card = mesh.flags[(i / VERTEX_FLOATS) * 4 + 3] === PATTERN.card ? Math.abs(data[i + 8]!) : 0
    height = Math.max(height, data[i + 1]! + card)
    reach = Math.max(reach, Math.hypot(data[i]!, data[i + 2]!) + card)
  }
  for (let v = 0; v < mesh.flags.length / 4; v++) {
    if (mesh.flags[v * 4] !== SURFACE.bark) crownBase = Math.min(crownBase, data[v * VERTEX_FLOATS + 1]!)
  }
  if (Number.isFinite(crownBase)) roundCrown(data, mesh.flags, crownBase, height, reach)
  return {
    name,
    group,
    variant,
    data,
    colours: new Float32Array(mesh.colours),
    flags: new Uint8Array(mesh.flags),
    triangles: data.length / VERTEX_FLOATS / 3,
    height,
    reach,
    crownBase: Number.isFinite(crownBase) ? crownBase : 0,
    axes: new Float32Array(mesh.axes),
    sprays: new Float32Array(mesh.sprays),
    masses: mesh.masses,
  }
}
