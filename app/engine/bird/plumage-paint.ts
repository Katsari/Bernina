/**
 * The eagle's contour plumage and wing coverts painted feather by feather
 * into one texture atlas, as plain bytes (tested in Node). The body and the
 * wing's covert shell are smooth surfaces; this is what lies on them: rows
 * of overlapping feathers in their tracts, each with its own size, shape
 * and tone, a dark shaft streak, a pale fringe at the exposed tip, fine
 * barbs, a shaded root and a soft shadow on the feathers under its edge.
 *
 * Five regions share the atlas, each in the surface's own metres
 * (`aFeatherUv`): the trunk and the neck and head along the spine and round
 * it from the back's midline, the covert shell along the span and across
 * the chord (upper side positive, lower side negative), and the thigh and
 * the feathered tarsus (the stocking) down the leg and round it. A feather
 * near a region's edge is painted into every region it touches, so the
 * regions meet without a seam. RGB is sRGB colour; A is relief, 0 low to 1
 * high, for the material's bump.
 */
import { bodyChart, type BodyRing } from './body'
import { hash01 } from './mesh-writer'
import { palette } from '../palette'

/** A rectangle of the atlas, in texels, and the surface metres it covers: `along` and `around` on the body, span and chord on the wing. */
export interface AtlasRegion {
  x: number
  y: number
  width: number
  height: number
  along0: number
  along1: number
  around0: number
  around1: number
}

export const ATLAS_WIDTH = 2048
export const ATLAS_HEIGHT = 1280
// Each region covers its surface with a margin, so no texel lookup wraps into the next region.
export const TRUNK_REGION: AtlasRegion = { x: 0, y: 0, width: 1024, height: 512, along0: 0, along1: 0.4, around0: 0, around1: 0.45 }
export const HEAD_REGION: AtlasRegion = { x: 0, y: 512, width: 1024, height: 512, along0: 0.37, along1: 0.58, around0: 0, around1: 0.22 }
export const WING_REGION: AtlasRegion = { x: 1024, y: 0, width: 1024, height: 1024, along0: 0.025, along1: 0.54, around0: -0.225, around1: 0.225 }
/** The leg tubes: along runs down the leg from its top, around both ways from one line. */
export const THIGH_REGION: AtlasRegion = { x: 0, y: 1024, width: 1024, height: 256, along0: 0, along1: 0.2, around0: 0, around1: 0.18 }
export const STOCKING_REGION: AtlasRegion = { x: 1024, y: 1024, width: 1024, height: 256, along0: 0, along1: 0.11, around0: 0, around1: 0.095 }
/** Metres along the spine where the material reads the head region instead of the trunk; both hold the same feathers round it. */
export const HEAD_SPLIT = 0.39

type Rgb = [number, number, number]

function linearOf(hex: number): Rgb {
  const channel = (c: number) => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return [channel((hex >> 16) & 255), channel((hex >> 8) & 255), channel(hex & 255)]
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

/** One feather on a surface, in that surface's metres. */
interface Feather {
  /** Root. */
  along: number
  around: number
  /** Unit direction from root to tip. */
  dirAlong: number
  dirAround: number
  length: number
  width: number
  /** 0 a rounded tip, 1 the lance tip of a hackle. */
  lance: number
  dark: Rgb
  mid: Rgb
  light: Rgb
  /** Strength of the dark streak along the shaft, and of the pale fringe round the tip. */
  streak: number
  fringe: number
  /** Metres over which the outline fades: downy body feathers are soft, coverts crisp. */
  soft: number
  seed: number
}

class Canvas {
  readonly colour: Float32Array
  readonly relief: Float32Array
  /** Per texel, the deepest shadow cast on it by the edge of a feather lying over it, 0 to 1; applied once at the end, so shadows never stack toward black. */
  readonly shadow: Float32Array
  readonly metresPerTexelAlong: number
  readonly metresPerTexelAround: number

  constructor(readonly region: AtlasRegion, fill: Rgb) {
    const n = region.width * region.height
    this.colour = new Float32Array(n * 3)
    this.relief = new Float32Array(n).fill(0.3)
    this.shadow = new Float32Array(n)
    for (let i = 0; i < n; i++) this.colour.set(fill, i * 3)
    this.metresPerTexelAlong = (region.along1 - region.along0) / region.width
    this.metresPerTexelAround = (region.around1 - region.around0) / region.height
  }

  touches(f: Feather): boolean {
    const reach = f.length * 1.2 + f.width
    const r = this.region
    return f.along + reach > r.along0 && f.along - reach < r.along1 && f.around + reach > r.around0 && f.around - reach < r.around1
  }

  stamp(f: Feather): void {
    const r = this.region
    const half = f.width / 2
    const texel = Math.max(this.metresPerTexelAlong, this.metresPerTexelAround)
    const soft = Math.max(f.soft, texel * 0.9)
    // The box round the feather and its shadow: from just behind the root to past the tip, and a little wider than the vane.
    const reach = half * 1.3 + soft * 2
    let minAlong = Infinity
    let maxAlong = -Infinity
    let minAround = Infinity
    let maxAround = -Infinity
    for (const t of [-0.06, 1.12]) {
      for (const s of [-1, 1]) {
        const a = f.along + f.dirAlong * f.length * t - f.dirAround * reach * s
        const b = f.around + f.dirAround * f.length * t + f.dirAlong * reach * s
        minAlong = Math.min(minAlong, a)
        maxAlong = Math.max(maxAlong, a)
        minAround = Math.min(minAround, b)
        maxAround = Math.max(maxAround, b)
      }
    }
    const x0 = Math.max(0, Math.floor((minAlong - r.along0) / this.metresPerTexelAlong))
    const x1 = Math.min(r.width - 1, Math.ceil((maxAlong - r.along0) / this.metresPerTexelAlong))
    const y0 = Math.max(0, Math.floor((minAround - r.around0) / this.metresPerTexelAround))
    const y1 = Math.min(r.height - 1, Math.ceil((maxAround - r.around0) / this.metresPerTexelAround))
    if (x0 > x1 || y0 > y1) return
    fillProfile(f, half, soft)
    const colour = this.colour
    const relief = this.relief
    const shadow = this.shadow
    const invLength = STEPS / f.length
    const invSoft = 1 / soft
    const invShadowSoft = 1 / (soft * 2.5)
    const barbScale = BARB_TABLE / 0.0011
    const barbPhase = Math.floor(f.seed * 997)
    const [mr, mg, mb] = f.mid
    const [dr, dg, db] = f.dark
    const [lr, lg, lb] = f.light
    for (let y = y0; y <= y1; y++) {
      const around = r.around0 + (y + 0.5) * this.metresPerTexelAround - f.around
      for (let x = x0; x <= x1; x++) {
        const along = r.along0 + (x + 0.5) * this.metresPerTexelAlong - f.along
        const step = Math.round((along * f.dirAlong + around * f.dirAround) * invLength)
        if (step <= 0 || step >= PROFILE_LENGTH) continue
        const across = Math.abs(around * f.dirAlong - along * f.dirAround)
        const width = WIDTH[step]!
        let cover = (width - across) * invSoft + 0.5
        cover = cover < 0 ? 0 : cover > 1 ? 1 : cover
        let shade = (SHADOW[step]! - across) * invShadowSoft + 0.5
        shade = (shade < 0 ? 0 : shade > 1 ? 1 : shade) - cover
        if (cover <= 0 && shade <= 0) continue
        const k = y * r.width + x
        const k3 = k * 3
        if (shade > 0) {
          // The feather's edge lies a little over the one below and shades it.
          if (shade > shadow[k]!) shadow[k] = shade
          relief[k] = Math.max(0, relief[k]! - 0.2 * shade)
        }
        if (cover <= 0) continue
        const e = width > 1e-7 ? Math.min(EDGE_STEPS, Math.round((across / width) * EDGE_STEPS)) : EDGE_STEPS
        const streak = f.streak * CENTRE[e]! * STREAK[step]!
        const rim = (RIM_EDGE[e]! > RIM_TIP[step]! ? RIM_EDGE[e]! : RIM_TIP[step]!) * RIM_GATE[step]! * f.fringe
        // Barbs run out from the shaft toward the tip at a slant; the texture's mip levels average them away at a distance.
        const barb = SINE[(Math.round((step / invLength - across * 1.25) * barbScale) + barbPhase) & (BARB_TABLE - 1)]!
        const lit = (0.96 + 0.04 * barb) * ROOT[step]!
        let cr = mr + (dr - mr) * streak
        let cg = mg + (dg - mg) * streak
        let cb = mb + (db - mb) * streak
        cr = (cr + (lr - cr) * rim) * lit
        cg = (cg + (lg - cg) * rim) * lit
        cb = (cb + (lb - cb) * rim) * lit
        colour[k3] = colour[k3]! + (cr - colour[k3]!) * cover
        colour[k3 + 1] = colour[k3 + 1]! + (cg - colour[k3 + 1]!) * cover
        colour[k3 + 2] = colour[k3 + 2]! + (cb - colour[k3 + 2]!) * cover
        // A feather lying on top hides the shadows cast on the one beneath it.
        shadow[k] = shadow[k]! * (1 - cover)
        const height = HEIGHT[step]! - EDGE_DROP[e]!
        relief[k] = relief[k]! + (height - relief[k]!) * cover
      }
    }
  }
}

/** Samples per feather length in the profile tables; a profile runs to 1.2 lengths so the shadow can pass the tip. */
const STEPS = 128
const PROFILE_LENGTH = Math.ceil(STEPS * 1.2)
const EDGE_STEPS = 64
const BARB_TABLE = 256
/** Per feather, filled by `fillProfile`, indexed by the step along it: half width of the vane and of its shadow (metres), then shares of the streak, tip fringe, its gate, the root's shade and the relief. */
const WIDTH = new Float32Array(PROFILE_LENGTH)
const SHADOW = new Float32Array(PROFILE_LENGTH)
const STREAK = new Float32Array(PROFILE_LENGTH)
const RIM_TIP = new Float32Array(PROFILE_LENGTH)
const RIM_GATE = new Float32Array(PROFILE_LENGTH)
const ROOT = new Float32Array(PROFILE_LENGTH)
const HEIGHT = new Float32Array(PROFILE_LENGTH)
/** Shared, indexed by the share of the half width out from the shaft: the streak's falloff, the fringe at the edge and the relief's fall to the edge. */
const CENTRE = Float32Array.from({ length: EDGE_STEPS + 1 }, (_, i) => 1 - smooth(0.1, 0.45, i / EDGE_STEPS))
const RIM_EDGE = Float32Array.from({ length: EDGE_STEPS + 1 }, (_, i) => smooth(0.62, 1, i / EDGE_STEPS))
const EDGE_DROP = Float32Array.from({ length: EDGE_STEPS + 1 }, (_, i) => 0.18 * (i / EDGE_STEPS) ** 2)
const SINE = Float32Array.from({ length: BARB_TABLE }, (_, i) => Math.sin((i / BARB_TABLE) * Math.PI * 2))

function fillProfile(f: Feather, half: number, soft: number): void {
  for (let i = 0; i < PROFILE_LENGTH; i++) {
    const t = i / STEPS
    WIDTH[i] = outline(t, f) * half
    SHADOW[i] = outline(t / 1.1, f) * half * 1.25 + soft
    STREAK[i] = smooth(0.18, 0.6, t) * (1 - smooth(0.92, 1, t))
    RIM_TIP[i] = smooth(0.8, 1, t)
    RIM_GATE[i] = smooth(0.42, 0.78, t)
    ROOT[i] = 0.7 + 0.3 * smooth(0.05, 0.5, t)
    HEIGHT[i] = 0.3 + 0.7 * smooth(0, 1, Math.min(t, 1))
  }
}

/** Half width of a feather at `t` along it, as a share of its widest; the outline wavers where barb tips end. */
function outline(t: number, f: Feather): number {
  if (t <= 0 || t >= 1) return 0
  const ramp = smooth(0, 0.2, t)
  const rounded = t < 0.5 ? 1 : Math.sqrt(Math.max(0, 1 - ((t - 0.5) / 0.5) ** 2))
  const lance = Math.min(1, smooth(0, 0.1, t) * 1.2) * (1 - t) ** 0.7
  const ragged = 1 + 0.06 * Math.sin(t * 29 + f.seed * 17) + 0.04 * Math.sin(t * 71 + f.seed * 5)
  return ramp * (rounded + (lance - rounded) * f.lance) * ragged
}

const C = {
  contour: [linearOf(palette.eagleContourDark), linearOf(palette.eagleContourMid), linearOf(palette.eagleContourLight)],
  gold: [linearOf(palette.eagleGoldDark), linearOf(palette.eagleGoldMid), linearOf(palette.eagleGoldLight)],
  // The throat, chin, cheeks and lower breast: a deep chocolate brown with almost no gold, as in the head close-up and perched.png; the throat keeps some of its feathers' lighter brown, so it never reads as a hole under the jaw.
  chocolate: [linearOf(palette.eagleContourDark), linearOf(palette.eagleChocolate), linearOf(palette.eagleContourMid)],
  belly: [linearOf(palette.eagleUndertailDark), linearOf(palette.eagleUndertailMid), linearOf(palette.eagleUndertailLight)],
  lesser: [linearOf(palette.eagleLesserDark), linearOf(palette.eagleLesserMid), linearOf(palette.eagleLesserLight)],
  median: [linearOf(palette.eagleMedianDark), linearOf(palette.eagleMedianMid), linearOf(palette.eagleMedianLight)],
  greater: [linearOf(palette.eagleGreaterDark), linearOf(palette.eagleGreaterMid), linearOf(palette.eagleGreaterLight)],
  thigh: [linearOf(palette.eagleThighDark), linearOf(palette.eagleThighMid), linearOf(palette.eagleThighLight)],
  stocking: [linearOf(palette.eagleStockingDark), linearOf(palette.eagleStockingMid), linearOf(palette.eagleStockingLight)],
} as const satisfies Record<string, readonly [Rgb, Rgb, Rgb]>
/** The tawny to rufous-gold edge of the upper breast's feathers, and the pale buff blotch some of them carry. */
const C_EDGE = { rufousGold: linearOf(palette.eagleRufousGold), buff: linearOf(palette.eagleBreastBuff) }

type Triple = readonly [Rgb, Rgb, Rgb]

function mixTriple(a: Triple, b: Triple, t: number): [Rgb, Rgb, Rgb] {
  return [mixRgb(a[0], b[0], t), mixRgb(a[1], b[1], t), mixRgb(a[2], b[2], t)]
}

/** A feather's own tone: some lighter, darker or greyer than their neighbours, as in the photos. */
function vary(colours: Triple, seed: number): [Rgb, Rgb, Rgb] {
  const gain = 0.86 + 0.28 * hash01(Math.floor(seed * 1e6), 3)
  const grey = 0.22 * hash01(Math.floor(seed * 1e6), 5)
  const tone = (c: Rgb): Rgb => {
    const y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
    return [(c[0] + (y - c[0]) * grey) * gain, (c[1] + (y - c[1]) * grey) * gain, (c[2] + (y - c[2]) * grey) * gain]
  }
  return [tone(colours[0]), tone(mixRgb(colours[1], colours[2], 0.12 + 0.22 * hash01(Math.floor(seed * 1e6), 7))), tone(colours[2])]
}

/** Where on the body a point of its surface lies: the ring's place along the bird and the angle round from the back's midline (0) to the belly's (pi). */
function bodyPlace(chart: BodyRing[], along: number, around: number): { z: number; theta: number } {
  let i = 1
  while (i < chart.length - 1 && chart[i]!.along < along) i++
  const a = chart[i - 1]!
  const b = chart[i]!
  const t = Math.min(1, Math.max(0, (along - a.along) / Math.max(1e-6, b.along - a.along)))
  const ring = (key: 'z' | 'halfWidth' | 'top' | 'bottom') => a[key] + (b[key] - a[key]) * t
  const scale = (ring('halfWidth') + (ring('top') + ring('bottom')) / 2) / 2
  return { z: ring('z'), theta: Math.min(Math.PI, Math.max(0, around / scale)) }
}

/** The contour feather that grows at a place on the body: its tract's size, shape and colours. */
function bodyFeather(chart: BodyRing[], along: number, around: number, seed: number): Feather {
  const { z, theta } = bodyPlace(chart, along, around)
  const head = smooth(0.235, 0.29, z)
  const neck = smooth(0.145, 0.175, z) * (1 - head)
  const dorsal = 1 - smooth(1.3, 1.9, theta)
  const belly = smooth(0.04, -0.06, z) * smooth(1.1, 1.6, theta)
  // Gold lies on the tips and edges of brown feathers, never as a flat tint: brightest at the nape and thinning down the hind neck, mixed with more brown down the neck's sides and gone toward the throat; on the crown a warm tint, more golden toward its back; near the neck the mantle's feathers are edged golden-tawny, fading down the back.
  const throat = Math.max(neck, head) * smooth(1.9, 2.5, theta)
  const napeGold = neck * (1 - smooth(1.5, 2.55, theta)) * (0.45 + 0.55 * smooth(0.15, 0.235, z))
  const crownGold = head * (1 - smooth(0.75, 1.55, theta)) * (0.35 + 0.45 * (1 - smooth(0.255, 0.31, z)))
  const mantle = (1 - smooth(1.0, 1.7, theta)) * smooth(0.03, 0.15, z) * (1 - neck) * (1 - head)
  const goldZone = Math.max(napeGold, crownGold) * (1 - throat)
  // Each feather takes its own share of gold, so the gold breaks into the brown in streaks, never along a line.
  const gold = Math.max(0, Math.min(1, goldZone + (hash01(Math.floor(seed * 1e6), 59) - 0.5) * 0.5 * goldZone))
  // The upper breast: dark brown edged tawny to rufous gold, a few feathers with a pale buff blotch in the middle; the lower breast and belly a deeper, even chocolate.
  const front = smooth(1.8, 2.3, theta) * (1 - neck) * (1 - head)
  const upperBreast = front * smooth(0.02, 0.08, z) * (1 - smooth(0.13, 0.17, z))
  const lowerBreast = front * (1 - smooth(0.0, 0.06, z))
  const blotch = upperBreast > 0.4 && hash01(Math.floor(seed * 1e6), 67) < 0.28 ? 1 : 0
  const face = head * smooth(0.9, 1.3, theta)
  let length = 0.032 + 0.01 * belly
  length += (mixNum(0.028, 0.017, 1 - dorsal) - length) * neck
  length += (0.0055 - length) * head
  // The hackles of the nape and hind neck are long and lance-shaped, as in the photos.
  length += (0.04 - length) * napeGold * (1 - head)
  // Lance-shaped and streaky toward the nape, finer and rounder over the face.
  const lance = neck * dorsal * 0.9 + head * (0.35 + 0.4 * dorsal)
  const base: [Rgb, Rgb, Rgb] = mixTriple(C.contour, C.belly, belly * 0.3)
  // Overlapping feathers show mostly their tips, so on the golden parts the vane is gold and the dark brown shows as the shaft streak and the base between them.
  const dark = mixRgb(base[0], C.chocolate[0], (throat + lowerBreast) * 0.5)
  let mid = mixRgb(mixRgb(base[1], C.gold[1], gold * 0.85), C.gold[2], gold * 0.35)
  mid = mixRgb(mid, C.gold[0], crownGold * 0.3 * (1 - gold) + mantle * 0.3)
  mid = mixRgb(mid, C_EDGE.rufousGold, upperBreast * 0.6)
  mid = mixRgb(mid, C.chocolate[1], Math.max(throat * 0.7, face * (1 - gold), lowerBreast * 0.6))
  let light = mixRgb(base[2], C.gold[2], gold)
  light = mixRgb(light, C.gold[1], mantle * 0.7 * (1 - gold))
  light = mixRgb(light, C.gold[2], upperBreast * 0.6)
  light = mixRgb(light, C.chocolate[2], Math.max(throat * 0.6, lowerBreast * 0.5))
  const colours: [Rgb, Rgb, Rgb] = [blotch ? C_EDGE.buff : dark, mid, light]
  const streak = blotch ? 0.75 : 0.4 + 0.45 * gold - 0.15 * belly
  const fringe = 0.13 + 0.5 * gold + 0.45 * mantle * (1 - gold) + 0.6 * upperBreast + 0.08 * head * (1 - gold) - 0.08 * Math.max(throat, lowerBreast)
  // Contour feathers point back toward the tail, and down a little on the flanks; each lies a few degrees off its neighbours.
  const down = 0.14 * Math.sin(theta) + (hash01(Math.floor(seed * 1e6), 31) - 0.5) * 0.36
  const norm = Math.hypot(1, down)
  return {
    along, around, dirAlong: -1 / norm, dirAround: down / norm,
    length: length * (0.75 + 0.5 * hash01(Math.floor(seed * 1e6), 11)),
    width: length * (0.52 + (0.3 - 0.52) * lance),
    lance, ...split(vary(colours, seed)), streak, fringe,
    soft: mixNum(0.0018, 0.0005, Math.max(head, gold)),
    seed,
  }
}

function mixNum(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function split(c: [Rgb, Rgb, Rgb]): { dark: Rgb; mid: Rgb; light: Rgb } {
  return { dark: c[0], mid: c[1], light: c[2] }
}

/** The covert at a place on the wing's shell: `chord` metres back from the leading edge on the upper side, negative on the lower side. */
function wingFeather(span: number, chord: number, seed: number): Feather {
  const r = hash01(Math.floor(seed * 1e6), 13)
  if (chord < 0) {
    // Underwing coverts: small, dark brown, pointing back over the lower surface.
    const length = 0.022 + 0.02 * smooth(-0.03, -0.15, chord)
    return {
      along: span, around: chord, dirAlong: 0.12, dirAround: -0.99, length: length * (0.85 + 0.3 * r), width: length * 0.66, lance: 0,
      ...split(vary(C.contour, seed)), streak: 0.25, fringe: 0.22, soft: 0.0008, seed,
    }
  }
  // Rows from the leading edge back: the small marginal and lesser coverts, the median row with its pale tawny tips (the covert bar), the long greater coverts.
  const lesser = smooth(0.012, 0.03, chord)
  const median = smooth(0.036, 0.068, chord)
  const greater = smooth(0.08, 0.114, chord)
  const length = mixNum(mixNum(mixNum(0.014, 0.032, lesser), 0.046, median), 0.085, greater)
  const width = mixNum(mixNum(0.56, 0.58, median), 0.38, greater) * length
  let colours: [Rgb, Rgb, Rgb] = mixTriple(C.lesser, C.median, median)
  colours = mixTriple(colours, C.greater, greater)
  const slant = 0.12 + (hash01(Math.floor(seed * 1e6), 53) - 0.5) * 0.3
  // The pale covert bar is broken: some feathers carry a wide tawny tip, some a thin one, as in the photos.
  const fringe = mixNum(mixNum(0.3 + 0.35 * hash01(Math.floor(seed * 1e6), 61), 0.3 + 0.45 * hash01(Math.floor(seed * 1e6), 41), median), 0.3 + 0.4 * hash01(Math.floor(seed * 1e6), 43), greater)
  const streak = mixNum(0.42, 0.3, greater)
  return {
    along: span, around: chord, dirAlong: slant, dirAround: Math.sqrt(1 - slant * slant), length: length * (0.8 + 0.4 * r), width, lance: 0,
    ...split(vary(colours, seed)), streak, fringe, soft: mixNum(0.0007, 0.0005, greater), seed,
  }
}

function encode(canvases: Canvas[]): Uint8Array {
  const out = new Uint8Array(ATLAS_WIDTH * ATLAS_HEIGHT * 4)
  const lut = new Uint8Array(4096)
  for (let i = 0; i < 4096; i++) {
    const l = i / 4095
    lut[i] = Math.round(255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055))
  }
  const toByte = (l: number) => lut[Math.min(4095, Math.max(0, Math.round(l * 4095)))]!
  for (const c of canvases) {
    const r = c.region
    for (let y = 0; y < r.height; y++) {
      for (let x = 0; x < r.width; x++) {
        const k = y * r.width + x
        const o = ((r.y + y) * ATLAS_WIDTH + r.x + x) * 4
        const lit = 1 - 0.35 * c.shadow[k]!
        out[o] = toByte(c.colour[k * 3]! * lit)
        out[o + 1] = toByte(c.colour[k * 3 + 1]! * lit)
        out[o + 2] = toByte(c.colour[k * 3 + 2]! * lit)
        out[o + 3] = Math.round(255 * Math.min(1, Math.max(0, c.relief[k]!)))
      }
    }
  }
  return out
}

/** The painted atlas, `ATLAS_WIDTH` by `ATLAS_HEIGHT` RGBA bytes, rows from the top; the same every call. */
export function paintPlumageAtlas(): Uint8Array {
  const chart = bodyChart()
  const trunk = new Canvas(TRUNK_REGION, mixRgb(C.contour[0], C.contour[1], 0.6))
  const neckAndHead = new Canvas(HEAD_REGION, mixRgb(C.contour[0], C.contour[1], 0.6))
  const body = [trunk, neckAndHead]
  // Rows from the tail forward, so each row lies over the one behind it; each row shifted half a feather from the last.
  let row = 0
  for (let along = -0.02; along < HEAD_REGION.along1 + 0.02; row++) {
    const side = bodyFeather(chart, along, 0.12, row + 0.5)
    for (let around = -side.width; around < TRUNK_REGION.around1 + side.width;) {
      const seed = hash01(row * 4099 + Math.floor(around * 1e4), 17)
      // Jittered well off the row, so the rows never read as a lattice of scales.
      const jitterAlong = (hash01(row * 131 + Math.floor(around * 1e4), 19) - 0.5) * side.length * 0.6
      const jitterAround = (hash01(row * 137 + Math.floor(around * 1e4), 37) - 0.5) * side.width * 0.6
      const f = bodyFeather(chart, along + jitterAlong, around + jitterAround + (row % 2) * side.width * 0.31, seed)
      for (const c of body) if (c.touches(f)) c.stamp(f)
      around += f.width * 0.62
    }
    along += side.length * 0.36
  }
  // A mid brown under the coverts, so any gap between them reads as plumage, never as a dark line.
  const wing = new Canvas(WING_REGION, mixRgb(C.lesser[1], C.greater[1], 0.5))
  // Upper side from the trailing edge forward, so the rows nearer the leading edge lie on top; the lower side the same way from its trailing edge.
  row = 0
  for (const upper of [true, false]) {
    for (let chord = upper ? WING_REGION.around1 : WING_REGION.around0; upper ? chord > -0.005 : chord < 0.005; row++) {
      const probe = wingFeather(0.3, chord, row + 0.5)
      for (let span = WING_REGION.along0 - probe.width; span < WING_REGION.along1 + probe.width;) {
        const seed = hash01(row * 8191 + Math.floor(span * 1e4), 23)
        const jitter = (hash01(row * 257 + Math.floor(span * 1e4), 29) - 0.5) * probe.length * 0.5
        const jitterSpan = (hash01(row * 263 + Math.floor(span * 1e4), 47) - 0.5) * probe.width * 0.5
        const f = wingFeather(span + jitterSpan + (row % 2) * probe.width * 0.31, chord + jitter, seed)
        wing.stamp(f)
        span += f.width * 0.66
      }
      chord += (upper ? -1 : 1) * probe.length * 0.42
    }
  }
  // The legs: short, soft, rounded feathers lying down the leg, each row over the one below; rufous-brown on the thigh, small golden buff ones with pale streaks on the tarsus, as in the leg photos.
  const legs: [Canvas, Triple, number, number, number][] = [
    [new Canvas(THIGH_REGION, C.thigh[0]), C.thigh, 0.022, 0.3, 0.32],
    // Buff feathers edged darker, so each row of the stocking shows: the 'light' of this triple is its darker edge.
    [new Canvas(STOCKING_REGION, C.stocking[0]), [C.stocking[1], C.stocking[2], C.stocking[0]], 0.012, 0.6, 0.2],
  ]
  for (const [canvas, colours, size, fringe, streak] of legs) {
    const r = canvas.region
    row = 0
    for (let along = r.along1 + size * 0.5; along > r.along0 - size; along -= size * 0.42, row++) {
      for (let around = r.around0 - size; around < r.around1 + size; around += size * 0.34) {
        const seed = hash01(row * 2053 + Math.floor(around * 1e5), 79)
        const length = size * (0.8 + 0.4 * hash01(row * 31 + Math.floor(around * 1e5), 83))
        const slant = (hash01(row * 37 + Math.floor(around * 1e5), 89) - 0.5) * 0.3
        canvas.stamp({
          along: along + (hash01(row * 41 + Math.floor(around * 1e5), 97) - 0.5) * size * 0.3,
          around: around + (row % 2) * size * 0.25,
          dirAlong: Math.sqrt(1 - slant * slant), dirAround: slant,
          length, width: length * 0.5, lance: 0.45,
          ...split(vary(colours, seed)), streak, fringe, soft: size * 0.1, seed,
        })
      }
    }
  }
  return encode([trunk, neckAndHead, wing, legs[0]![0], legs[1]![0]])
}
