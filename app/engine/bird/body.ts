/**
 * The eagle's sculpted body as one loft along the spine, from the vent over
 * the trunk and neck to the head, with the brow ridge over each eye, plus
 * the hooked bill with its cere and gape, and the eyes.
 */
import { EAGLE } from './anatomy'
import { writeFeather } from './feather-card'
import { hash01, type MeshWriter, type Skin } from './mesh-writer'
import { jointIndex, SKELETON } from './skeleton'
import { SURFACE } from './surfaces'
import { DEG, cross, normalize, sub, type Vec3 } from './vec'

/** Spine stations, vent to bill base: the centre line, the half width, the height over and depth under it, metres, and the joint that carries it. */
const SPINE: { at: Vec3; halfWidth: number; top: number; bottom: number; joint: string }[] = [
  { at: [0, 0.004, -0.222], halfWidth: 0.024, top: 0.016, bottom: 0.018, joint: 'tail' },
  { at: [0, 0.01, -0.16], halfWidth: 0.058, top: 0.03, bottom: 0.06, joint: 'tail' },
  { at: [0, 0.008, -0.075], halfWidth: 0.088, top: 0.07, bottom: 0.1, joint: 'root' },
  { at: [0, 0.008, 0], halfWidth: 0.106, top: 0.088, bottom: 0.118, joint: 'root' },
  // Broad shoulders and a chest that is full high up, under the neck, and runs back flat into the belly: an eagle has no paunch.
  { at: [0, 0.022, 0.07], halfWidth: 0.112, top: 0.092, bottom: 0.14, joint: 'chest' },
  { at: [0, 0.045, 0.128], halfWidth: 0.096, top: 0.08, bottom: 0.13, joint: 'chest' },
  { at: [0, 0.06, 0.155], halfWidth: 0.068, top: 0.068, bottom: 0.082, joint: 'neck3' },
  // The foreneck narrows between the breast and the chin, so the front of the neck curves in; the hind neck runs in one smooth line from the back to the crown.
  { at: [0, 0.072, 0.182], halfWidth: 0.062, top: 0.064, bottom: 0.058, joint: 'neck3' },
  { at: [0, 0.081, 0.208], halfWidth: 0.06, top: 0.06, bottom: 0.048, joint: 'neck4' },
  { at: [0, 0.087, 0.234], halfWidth: 0.05, top: 0.04, bottom: 0.046, joint: 'neck5' },
  // The head's underside is deep below the eye and runs smoothly forward into the lower mandible, as in the profile photo.
  // Seen from the side the crown is an oval: from the forehead, which rises from the cere's top, up to its highest point about 1.8 cm over the eye's centre just behind the eye, and down round the back into the nape, as in the head close-up.
  { at: [0, 0.0855, 0.259], halfWidth: 0.041, top: 0.0265, bottom: 0.05, joint: 'head' },
  { at: [0, 0.088, 0.274], halfWidth: 0.039, top: 0.026, bottom: 0.049, joint: 'head' },
  { at: [0, 0.0886, 0.288], halfWidth: 0.0365, top: 0.025, bottom: 0.046, joint: 'head' },
  { at: [0, 0.089, 0.3], halfWidth: 0.0335, top: 0.022, bottom: 0.042, joint: 'head' },
  { at: [0, 0.088, 0.312], halfWidth: 0.0265, top: 0.019, bottom: 0.036, joint: 'head' },
  { at: [0, 0.086, 0.324], halfWidth: 0.0195, top: 0.017, bottom: 0.034, joint: 'head' },
  // The face's front closes inside the bill's root, so the feathers run onto the cere and the chin into the lower mandible, with no rim.
  { at: [0, 0.085, 0.332], halfWidth: 0.016, top: 0.014, bottom: 0.031, joint: 'head' },
]

/**
 * A resting eagle fluffs its plumage: each spine station's half width,
 * height over and depth under the spine grow by these factors when the
 * wings fold (`model.ts` adds the difference to the fold morph), so the
 * perched bird has the bulk of the photos and the flying one stays sleek.
 * One entry per `SPINE` station, vent to bill; 1 is no change. The neck
 * is a column of feathers about as wide as the head, widening only at the
 * shoulders, and the throat fills down from the chin with no hollow under
 * the jaw: feathers under the lower bill keep the chin in line with the
 * front of the neck, as in the photos. Under the head the throat is one
 * line from the chin back down to the neck, with no lobe hanging under the
 * eye. The upper breast is full enough
 * that the breast's front is one convex curve from the throat to the belly,
 * as in side3 and the perched photo. Fitted to the blueprint's perched and leaning views together
 * (`scripts/bird-blueprint.json`, `npm run bird-fit -- --blueprint`).
 */
export const PERCHED_FLUFF: readonly { halfWidth: number; top: number; bottom: number }[] = [
  { halfWidth: 1, top: 1, bottom: 1 },
  { halfWidth: 1.25, top: 0.9, bottom: 0.9 },
  { halfWidth: 1.25, top: 0.9, bottom: 0.84 },
  { halfWidth: 1.18, top: 0.9, bottom: 0.8 },
  { halfWidth: 1.18, top: 0.9, bottom: 0.85 },
  { halfWidth: 1.18, top: 0.9, bottom: 0.95 },
  { halfWidth: 1.1, top: 0.85, bottom: 1.22 },
  { halfWidth: 0.95, top: 0.8, bottom: 1.29 },
  { halfWidth: 0.9, top: 0.72, bottom: 1.3 },
  { halfWidth: 1.04, top: 0.75, bottom: 1.35 },
  { halfWidth: 1.12, top: 1, bottom: 1.23 },
  { halfWidth: 1.06, top: 1, bottom: 1.2 },
  { halfWidth: 1, top: 1, bottom: 1.24 },
  { halfWidth: 1, top: 1, bottom: 1.22 },
  { halfWidth: 1, top: 1, bottom: 1.2 },
  { halfWidth: 1, top: 1, bottom: 1.05 },
  { halfWidth: 1, top: 1, bottom: 1 },
]

/**
 * A neck drawn in between the shoulders bunches its feathers forward into a
 * full throat that falls almost straight from the chin to the breast;
 * stretched up, it is slim. Factors on the fluffed stations'
 * depth under the spine (the foreneck and throat) for a neck fully drawn
 * in, by `SPINE` station index; `model.ts` stores the difference as a morph
 * weighted by `neckFullness`. Fitted to the blueprint's perched side2 view,
 * whose neck is drawn in, while the stretched neck fits side3.
 */
export const NECK_FULL: Readonly<Record<number, number>> = { 6: 1.1, 7: 1.27, 8: 1.34, 9: 1.25, 10: 1.05, 11: 1.05 }


/**
 * The head's feathers stand off the skull: factors on the crown's height,
 * the throat's depth and the cheeks' width of the head and upper neck
 * stations, full behind the eye and fading out before it, so the eye, the
 * brow and the bill keep their traced places.
 */
export const HEAD_FEATHERS = { crown: 1, throat: 1, cheek: 1 }

/** Share of `HEAD_FEATHERS` each spine station takes, by its place along the bird (z, metres): from the upper neck to just behind the eye. */
function headFeatherShare(z: number): number {
  return Math.min(1, Math.max(0, (z - 0.19) / 0.04)) * (1 - Math.min(1, Math.max(0, (z - 0.27) / 0.025)))
}

/** Eye centre on the left side and the way the eye looks: about 35 degrees forward of straight out. */
export const EYE = {
  centre: [0.031, 0.096, 0.299] as Vec3,
  look: normalize([0.8, 0.1, 0.59]),
}

/**
 * Bill profile in the bird's frame as (y, z) metre pairs. The first point of
 * each line sits inside the head so the bill joins cleanly into the face.
 */
const RIDGE_TRACE: [number, number][] = [[0.1135, 0.329], [0.1083, 0.3367], [0.1032, 0.3435], [0.0993, 0.3494], [0.0948, 0.3554], [0.0877, 0.3607], [0.0782, 0.3646], [0.0695, 0.3665], [0.0587, 0.3662], [0.0495, 0.3643], [0.0449, 0.3624], [0.0404, 0.3605], [0.0368, 0.3584]]
const EDGE_TRACE: [number, number][] = [[0.0655, 0.335], [0.0644, 0.3428], [0.064, 0.3479], [0.0639, 0.3526], [0.0638, 0.3566], [0.061, 0.3595], [0.0562, 0.3616], [0.051, 0.3623], [0.0452, 0.3612], [0.0405, 0.3597], [0.0368, 0.3584]]
const LOWER_TRACE: [number, number][] = [[0.059, 0.336], [0.058, 0.3437], [0.0544, 0.3486], [0.0508, 0.3534], [0.0478, 0.3574], [0.0452, 0.3592], [0.0418, 0.3600]]
/** Where the gape (the corner of the mouth) meets the bill, and the end of the gape line under the front of the eye, as in the head close-up: (y, z). */
export const GAPE = { corner: [0.0644, 0.3428] as [number, number], end: [0.0749, 0.3044] as [number, number] }
/**
 * Scale traces around the gape so the hook tip sits 6.4 cm ahead of the eye
 * while the cere stays below the forehead line.
 */
const BILL_LENGTH_SCALE = 1.3
const BILL_DEPTH_SCALE = 0.95
const scaled = (line: [number, number][]): [number, number][] => line.map(([y, z]) => [GAPE.corner[0] + (y - GAPE.corner[0]) * BILL_DEPTH_SCALE, GAPE.corner[1] + (z - GAPE.corner[1]) * BILL_LENGTH_SCALE])
/** Metres the culmen is lowered at its root, fading to none at the hook: the bill is about 3 cm deep where it meets the forehead, which rises above it to the crown, as measured in side3 and the head close-up. */
const RIDGE_ROOT_DROP = 0.016
const RIDGE = scaled(RIDGE_TRACE).map(([y, z], i, line): [number, number] => [y - RIDGE_ROOT_DROP * (1 - i / (line.length - 1)) ** 2, z])
const EDGE = scaled(EDGE_TRACE)
const LOWER = scaled(LOWER_TRACE)
/** The hook's tip in the bird's frame at bind, metres. */
export function billTip(): Vec3 {
  const [y, z] = RIDGE[RIDGE.length - 1]!
  return [0, y, z]
}
/** Share of the upper mandible from its base that is cere on the ridge; the cere reaches a little further forward low on the side. */
export const CERE_SHARE = 0.31

interface Station {
  at: Vec3
  halfWidth: number
  top: number
  bottom: number
  skin: Skin
  along: number
}

function catmull(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t
  const t3 = t2 * t
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
}

/** How the body loft is shaped: sleek in flight, fluffed at rest, and at rest with the neck drawn in. */
export type BodyShape = 'sleek' | 'fluffed' | 'fullNeck'

/**
 * The neck's bones in chain order, each with where it starts and ends along
 * the bird (z, metres, bind pose): from the first neck joint deep in the
 * shoulders to the head.
 */
const NECK_BONES: readonly { joint: number; from: number; to: number }[] = (() => {
  const names = ['neck0', 'neck1', 'neck2', 'neck3', 'neck4', 'neck5', 'head']
  const z = names.map((n) => SKELETON[jointIndex(n)]!.head[2])
  return names.map((n, i) => ({ joint: jointIndex(n), from: z[i]!, to: i + 1 < z.length ? z[i + 1]! : z[i]! + 0.06 }))
})()

/**
 * Skin weights for a body ring at `z` along the neck: each neck bone carries
 * the rings over its own length, fading into its neighbours across the joint
 * between them, so every joint's bend spreads over the skin around it. Over
 * the shoulders (`NECK_HANDOVER`) the ring blends in from `back`, the chest's
 * weights.
 */
/** Where along the bird (z, metres) the skin passes from the chest to the neck's bones: from the top of the breast to past the shoulders. */
const NECK_HANDOVER = [0.1, 0.17] as const

function neckSkin(z: number, back: Map<number, number>): Map<number, number> {
  const out = new Map<number, number>()
  let total = 0
  for (const bone of NECK_BONES) {
    const mid = (bone.from + bone.to) / 2
    const reach = bone.to - bone.from
    const w = Math.max(0, 1 - Math.abs(z - mid) / reach)
    if (w > 0) { out.set(bone.joint, w); total += w }
  }
  if (total === 0) return back
  for (const [k, w] of out) out.set(k, w / total)
  // The breast stays on the chest; the skin hands over to the neck's bones
  // smoothly across the shoulders, where the neck leaves the body.
  const share = smoothstep01((z - NECK_HANDOVER[0]) / (NECK_HANDOVER[1] - NECK_HANDOVER[0]))
  const mixed = new Map<number, number>()
  for (const [k, w] of back) mixed.set(k, w * (1 - share))
  for (const [k, w] of out) mixed.set(k, (mixed.get(k) ?? 0) + w * share)
  return mixed
}

/** The spine sampled into `count` stations with smooth widths and blended joints, in the given shape. */
function spineStations(count: number, shape: BodyShape = 'sleek'): Station[] {
  const spine = SPINE.map((s, i) => {
    const f = shape === 'sleek' ? { halfWidth: 1, top: 1, bottom: 1 } : { ...PERCHED_FLUFF[i]!, bottom: PERCHED_FLUFF[i]!.bottom * (shape === 'fullNeck' ? NECK_FULL[i] ?? 1 : 1) }
    const h = headFeatherShare(s.at[2])
    const grow = (k: number) => 1 + (k - 1) * h
    return { ...s, halfWidth: s.halfWidth * f.halfWidth * grow(HEAD_FEATHERS.cheek), top: s.top * f.top * grow(HEAD_FEATHERS.crown), bottom: s.bottom * f.bottom * grow(HEAD_FEATHERS.throat) }
  })
  const n = spine.length
  const key = (i: number) => spine[Math.min(n - 1, Math.max(0, i))]!
  const stations: Station[] = []
  let along = 0
  let last: Vec3 | null = null
  for (let k = 0; k < count; k++) {
    const f = (k / (count - 1)) * (n - 1)
    const i = Math.min(n - 2, Math.floor(f))
    const t = f - i
    const pick = (get: (s: (typeof spine)[number]) => number) => catmull(get(key(i - 1)), get(key(i)), get(key(i + 1)), get(key(i + 2)), t)
    const at: Vec3 = [pick((s) => s.at[0]), pick((s) => s.at[1]), pick((s) => s.at[2])]
    if (last) along += Math.hypot(at[0] - last[0], at[1] - last[1], at[2] - last[2])
    last = at
    // Weights spread over the neighbouring stations' joints, so a bent neck curves smoothly instead of creasing at each joint.
    const weights = new Map<number, number>()
    for (let j = 0; j < n; j++) {
      const w = Math.exp(-(((f - j) / 0.75) ** 2))
      if (w < 0.02) continue
      const joint = jointIndex(spine[j]!.joint)
      weights.set(joint, (weights.get(joint) ?? 0) + w)
    }
    // Along the neck the bones themselves decide, so a bent neck has no rigid piece hinged inside the chest.
    const bound = at[2] > NECK_HANDOVER[0] ? neckSkin(at[2], weights) : weights
    const top4 = [...bound.entries()].filter(([, w]) => w > 0.01).sort((x, y) => y[1] - x[1]).slice(0, 4)
    const sum = top4.reduce((a, [, w]) => a + w, 0)
    const skin: Skin = top4.map(([j, w]) => [j, w / sum] as [number, number])
    stations.push({ at, halfWidth: pick((s) => s.halfWidth), top: pick((s) => s.top), bottom: pick((s) => s.bottom), skin, along })
  }
  return stations
}

function smoothstep01(t: number): number {
  const c = Math.min(1, Math.max(0, t))
  return c * c * (3 - 2 * c)
}

function superellipse(t: number, power: number): number {
  return Math.sign(t) * Math.abs(t) ** (2 / power)
}

interface Frame {
  tangent: Vec3
  up: Vec3
  side: Vec3
}

/**
 * Metres of spine over which a frame's tangent is averaged, by place along
 * the bird (z, metres). The breast and foreneck hang 11 cm under a spine that
 * bends sharply at the neck's base; with the bare tangent their underside
 * swings back there and creases. The head keeps its own frames.
 */
function tangentReach(z: number): number {
  return 0.03 - (0.03 - 0.02) * smoothstep01((z - 0.26) / 0.04)
}

function stationFrames(stations: Station[]): Frame[] {
  const last = stations.length - 1
  const chord = (i: number) => sub(stations[Math.min(last, i + 1)]!.at, stations[Math.max(0, i - 1)]!.at)
  return stations.map((s, i) => {
    const reach = tangentReach(s.at[2])
    let sum = chord(i)
    if (reach > 1e-4) {
      sum = [0, 0, 0]
      for (let j = 0; j <= last; j++) {
        const w = Math.exp(-(((stations[j]!.along - s.along) / reach) ** 2))
        if (w < 1e-3) continue
        const c = chord(j)
        sum = [sum[0] + c[0] * w, sum[1] + c[1] * w, sum[2] + c[2] * w]
      }
    }
    const tangent = normalize(sum)
    const up = normalize(sub([0, 1, 0], tangent.map((c) => c * tangent[1]) as Vec3))
    return { tangent, up, side: cross(up, tangent) }
  })
}

const HEAD_Z = 0.298

/** The sculpted surface at station `s` and angle `theta` round the spine (0 on top, rising toward the left), with the brow ridges, flat crown and eye sockets. */
function bodyPoint(s: Station, f: Frame, theta: number): Vec3 {
  const sin = Math.sin(theta)
  const cos = Math.cos(theta)
  // The trunk's sections are a little square, as a plumaged body is; the head's are round.
  // The neck and head are round in section; only the trunk is a little square.
  const round = Math.min(1, Math.max(0, (s.at[2] - 0.11) / 0.07))
  let x = s.halfWidth * superellipse(sin, 2.35 - 0.5 * round)
  let y = (cos >= 0 ? s.top : s.bottom) * superellipse(cos, 2.2 - 0.3 * round)
  const wrapped = ((theta % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
  const fromTop = wrapped > Math.PI ? 2 * Math.PI - wrapped : wrapped
  // Brow ridge: a shelf over each eye that gives the eagle its frown, strongest just ahead of the eye.
  // A ledge over the eye that juts out sideways and forward and drops away sharply below, so it overhangs and shades the eye: the eagle's frown.
  const browBelow = fromTop > 1.1 ? Math.exp(-(((fromTop - 1.1) / 0.06) ** 2)) : Math.exp(-(((fromTop - 1.1) / 0.3) ** 2))
  const brow = Math.exp(-(((s.at[2] - HEAD_Z - 0.004) / 0.02) ** 2)) * browBelow
  // Flat crown between the ridges, and a shallow socket under each ridge where the eye sits.
  const crown = Math.exp(-(((s.at[2] - HEAD_Z) / 0.03) ** 2)) * Math.exp(-((fromTop / 0.45) ** 2))
  const socket = Math.exp(-(((s.at[2] - HEAD_Z + 0.002) / 0.012) ** 2)) * Math.exp(-(((fromTop - 1.42) / 0.22) ** 2))
  // A heavy flat shelf: the eagle's frown, which shades the eye from above.
  const out = 1 + brow * 0.6 - socket * 0.12
  // The keel: the breastbone's ridge under the breast feathers, a soft crease down the middle of the chest.
  const keel = Math.exp(-(((fromTop - Math.PI) / 0.32) ** 2)) * Math.exp(-(((s.at[2] - 0.06) / 0.06) ** 2))
  // The brow juts out sideways over the eye and rises on the head's side enough to cover the eye's top; the crown's middle line is left to the stations.
  x *= out * (1 - keel * 0.05)
  y = y * (1 + brow * 0.5 - socket * 0.12) * (cos < 0 ? 1 + keel * 0.06 : 1) - crown * 0.001
  return [s.at[0] + f.side[0] * x + f.up[0] * y, s.at[1] + f.side[1] * x + f.up[1] * y, s.at[2] + f.side[2] * x + f.up[2] * y]
}

/** Writes the trunk, neck and head in the given shape. `rings` along the spine and `segments` round it set the detail. */
export function writeBody(writer: MeshWriter, rings: number, segments: number, shape: BodyShape = 'sleek'): void {
  const stations = spineStations(rings, shape)
  const frames = stationFrames(stations)
  const first = writer.grid(rings, segments, (r, c) => {
    const s = stations[r]!
    const theta = (c / segments) * Math.PI * 2
    // Measured from the back's midline both ways, so the pattern has no seam down the back.
    const around = (Math.PI - Math.abs(theta - Math.PI)) * (s.halfWidth + (s.top + s.bottom) / 2) / 2
    return { position: bodyPoint(s, frames[r]!, theta), skin: s.skin, surface: [SURFACE.body, 0, 0, 0], uv: [s.along, around, 0] }
  }, { wrap: true })
  const tail = stations[0]!
  writer.cap(first, segments, { position: [tail.at[0], tail.at[1], tail.at[2] - 0.01], skin: tail.skin, surface: [SURFACE.body, 0, 0, 0], uv: [0, 0, 0] })
  const front = stations[rings - 1]!
  writer.cap(first + (rings - 1) * segments, segments, { position: [front.at[0], front.at[1], front.at[2] + 0.001], skin: front.skin, surface: [SURFACE.body, 0, 0, 0], uv: [front.along, 0, 0] }, true)
}

/** The point a share `t` (0 to 1) along a polyline of (y, z) pairs, by arc length. */
function along(line: [number, number][], t: number): [number, number] {
  const lengths = [0]
  for (let i = 1; i < line.length; i++) lengths.push(lengths[i - 1]! + Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1]))
  const target = Math.min(1, Math.max(0, t)) * lengths[lengths.length - 1]!
  let i = 1
  while (i < line.length - 1 && lengths[i]! < target) i++
  const f = (target - lengths[i - 1]!) / Math.max(1e-9, lengths[i]! - lengths[i - 1]!)
  return [line[i - 1]![0] + (line[i]![0] - line[i - 1]![0]) * f, line[i - 1]![1] + (line[i]![1] - line[i - 1]![1]) * f]
}

/** 1 in the middle of the nostril, falling to 0 at its rim, for a point `t` along the upper mandible and `cos` round it (1 on the ridge). */
export function nostrilShape(t: number, cos: number): number {
  const d = Math.hypot((t - NOSTRIL.along) / NOSTRIL.halfLength, (cos - NOSTRIL.round) / NOSTRIL.halfHeight)
  return d >= 1 ? 0 : (1 - d * d) ** 2
}

/** Where the nostril sits on the upper mandible: share along it, cosine round it, and its half sizes in those units. */
export const NOSTRIL = { along: 0.17, round: 0.45, halfLength: 0.07, halfHeight: 0.26 }

/**
 * Writes the bill: the upper mandible as an arch between the traced ridge
 * and cutting edge, rounded over the ridge and falling to the edges, with
 * the nostril pressed into its base; the lower mandible tucked under it.
 * uv x is the share along the mandible, z the cosine round it (1 on the
 * ridge, -1 under it); `aSurface` y is 0 on the upper mandible, 1 on the lower.
 */
export function writeBill(writer: MeshWriter, rows: number, segments: number): void {
  const head: Skin = [[jointIndex('head'), 1]]
  const headIndex = jointIndex('head')
  const jawIndex = jointIndex('jaw')
  // The lower mandible opens on the jaw; near the gape it blends into the head, so the corner of the mouth never tears.
  const lowerSkin = (t: number): Skin => {
    const w = Math.min(1, Math.max(0, t / 0.2))
    return w >= 1 ? [[jawIndex, 1]] : [[headIndex, 1 - w], [jawIndex, w]]
  }
  // The lower mandible's top follows the upper's cutting edge to just inside the hook, and its tip tucks under the hook, so the two close with no opening between them.
  const lowerShare = 0.78
  // The lower mandible starts well inside the chin (t below 0), so the face covers its root and no view or opening of the beak shows a gap between them.
  const ROOT = 0.35
  // The upper mandible's root runs back into the face and narrows there, so the face's sides cover it and meet the cere along a curved line, with no cut edge or step.
  const UPPER_ROOT = 0.2
  for (const upper of [true, false]) {
    const extra = Math.max(2, Math.round(rows * 0.3))
    const depth = upper ? UPPER_ROOT : ROOT
    const first = writer.grid(rows + 1 + extra, segments, (r, c) => {
      const t = r < extra ? -depth * (1 - r / extra) : (r - extra) / rows
      const theta = (c / segments) * Math.PI * 2
      const sin = Math.sin(theta)
      const cos = Math.cos(theta)
      let y: number
      let z: number
      let halfWidth: number
      if (upper) {
        const back = Math.max(0, -t)
        const top = along(RIDGE, Math.max(0, t))
        const edge = along(EDGE, Math.max(0, t))
        top[1] -= back * 0.04
        edge[1] -= back * 0.04
        // Root as wide as the face where it sinks into the head, so the feathered face meets the bill along a curved line, not a cut face.
        halfWidth = t >= 0 ? (0.0128 + 0.0058 * Math.max(0, 1 - t / 0.16) ** 1.5) * (1 - t) ** 0.6 + 0.0007 : 0.0193 * (1 - 0.5 * Math.sqrt(back / UPPER_ROOT))
        const nostril = nostrilShape(t, cos)
        // The cere swells over the bill's base, a soft waxy cushion round the nostril.
        const cere = Math.sin(Math.PI * Math.min(1, Math.max(0, t) / CERE_SHARE)) * (t < CERE_SHARE ? 1 : 0)
        // The side walls reach a little below the cutting edge along the bill, so they overlap the lower mandible as in the photo; the overlap closes toward the hook.
        const overlap = 0.0024 * (1 - smoothstep01(t / 0.85))
        if (cos >= 0) {
          // Over the top: the arch from the cutting edge up to the ridge, round on the ridge.
          y = edge[0] + (top[0] - edge[0]) * cos ** 0.8 - overlap * (1 - cos) ** 3 + 0.0016 * cere * cos
          z = edge[1] + (top[1] - edge[1]) * cos ** 0.8
          halfWidth *= (0.55 + 0.45 * Math.sqrt(1 - cos)) * (1 - 0.3 * nostril) * (1 + 0.12 * cere)
        } else {
          // The palate, rising inside from the side walls' lower edge.
          y = edge[0] - overlap - cos * 0.004
          z = edge[1]
          halfWidth *= 0.9
        }
      } else {
        const back = Math.max(0, -t)
        const top = along(EDGE, Math.max(0, t) * lowerShare)
        const bottom = along(LOWER, Math.max(0, t))
        // Deeper than the trace toward its base, so it shows as a solid jaw under the upper mandible's edge.
        bottom[0] -= 0.004 * (1 - smoothstep01(Math.max(0, t) / 0.85))
        // Inside the chin the root runs back and down.
        top[1] -= back * 0.045
        bottom[1] -= back * 0.045
        bottom[0] -= back * 0.006
        // Buried in the chin the root narrows, since the face is narrow toward its underside.
        halfWidth = t >= 0 ? 0.0112 * (1 - t) ** 0.7 + 0.0007 : 0.0112 - 0.008 * Math.sqrt(back / ROOT)
        const s = cos >= 0 ? -0.001 : -cos
        // The top tucks up inside the upper mandible's cutting edges, so no light shows between the two.
        y = top[0] + 0.0012 - (top[0] + 0.0012 - bottom[0]) * s
        z = top[1] + (bottom[1] - top[1]) * s
      }
      return { position: [halfWidth * sin, y, z] as Vec3, skin: upper ? head : lowerSkin(t), surface: [SURFACE.bill, upper ? 0 : 1, 0, Math.max(0, t)], uv: [Math.max(0, t), theta * halfWidth, cos] }
    }, { wrap: true })
    const tip = upper ? RIDGE[RIDGE.length - 1]! : LOWER[LOWER.length - 1]!
    writer.cap(first + (rows + extra) * segments, segments, { position: [0, tip[0], tip[1]], skin: upper ? head : lowerSkin(1), surface: [SURFACE.bill, upper ? 0 : 1, 0, 1], uv: [1, 0, 0] }, true)
  }
}

/**
 * The gape: the yellow of the bill carried on from the cere along the mouth
 * line, from where the line leaves the bill and meets the face back to under
 * the front of the eye, on both sides. A thin band of skin lying on the face
 * of `shape`, so it can be the fold morph's target like the body; part of the
 * bill and drawn as its cere (`aSurface` and uv set where the cere colour is
 * full and no nostril, lore or cutting edge shows; `aSurface` z is 1 on the
 * gape, 0 on the mandibles; uv y runs from -1 at its lower edge to 1 at its
 * upper). Its vertex count does not depend on `shape`.
 */
/** The share along the upper mandible and the cosine round it at which the gape takes the bill's colour: inside the cere, behind the nostril, below the lores and above the cutting edge. */
const GAPE_SHARE = 0.05
const GAPE_COS = 0.2

export function writeGape(writer: MeshWriter, rows: number, shape: BodyShape = 'sleek'): void {
  const head: Skin = [[jointIndex('head'), 1]]
  const run: [number, number] = [GAPE.end[0] - GAPE.corner[0], GAPE.end[1] - GAPE.corner[1]]
  const length = Math.hypot(run[0], run[1])
  // Across the line in the face's plane, pointing up toward the eye.
  const flip = run[1] < 0 ? -1 : 1
  const acrossYz: [number, number] = [(flip * run[1]) / length, (-flip * run[0]) / length]
  const START_HALF_WIDTH = 0.0027
  // Ahead of the face the gape is painted on the bill's own corner; the band starts where it first lies wholly on the face, the same for every shape.
  const onFace = (at: number) => [-1, 0, 1].every((k) => faceSideAt(GAPE.corner[0] + run[0] * at + acrossYz[0] * START_HALF_WIDTH * k, GAPE.corner[1] + run[1] * at + acrossYz[1] * START_HALF_WIDTH * k) > 0)
  let from = 0
  while (from < 1 && !onFace(from)) from += 0.01
  const columns = 7
  for (const side of [1, -1] as const) {
    writer.grid(rows + 1, columns, (r, c) => {
      const t = r / rows
      const at = from + (1 - from) * t
      const phi = (c / (columns - 1)) * Math.PI
      // About 5 mm deep where it leaves the bill, narrowing to a rounded end under the eye.
      const halfWidth = (START_HALF_WIDTH - 0.0013 * t) * Math.sqrt(1 - Math.max(0, (t - 0.8) / 0.2) ** 2)
      const across = Math.cos(phi) * halfWidth
      const y = GAPE.corner[0] + run[0] * at + acrossYz[0] * across
      const z = GAPE.corner[1] + run[1] * at + acrossYz[1] * across
      // Clear of the coarsest face's chords and of depth precision a metre away, so the face never shows through it.
      const out = faceSideAt(y, z, shape) + 0.0008 + Math.sin(phi) * 0.0004 * (1 - t)
      return {
        position: [side * out, y, z] as Vec3,
        skin: head,
        surface: [SURFACE.bill, 0, 1, GAPE_SHARE],
        uv: [GAPE_SHARE, Math.cos(phi), GAPE_COS],
      }
    }, { flip: side < 0 })
  }
}

/**
 * Eye opening between the lids in cornea disc coordinates (-1 to 1,
 * `forward` toward the bill, `up` vertical).
 */
export const EYE_OPENING = { top: 0.3, topSlant: 0.05, bottom: 0.86, bottomSlant: 0.05, front: 0.84, back: 0.97, frontPinch: 0.6, backPinch: 0.22 }
/** The tear duct: a dark notch running on from the front corner toward the bill, to this share of the disc. */
export const TEAR_DUCT = { reach: 1, halfHeight: 0.07 }

export function eyeLidEdges(forward: number): { top: number; bottom: number } {
  const o = EYE_OPENING
  const front = forward >= 0
  const f = Math.min(1, Math.abs(forward) / (front ? o.front : o.back))
  const open = 1 - f * f
  const pinch = front ? o.frontPinch : o.backPinch
  return {
    top: (o.top + o.topSlant * forward) * open ** pinch,
    bottom: -(o.bottom * open ** (pinch * 1.3)) - o.bottomSlant * forward,
  }
}

/** Writes both eyes as domed corneas set under the brow, with their lids when `lids`; uv xy is the place on the eye's disc, -1 to 1, and past 1 on the lids. */
export function writeEyes(writer: MeshWriter, rings: number, segments: number, lids: boolean): void {
  const head: Skin = [[jointIndex('head'), 1]]
  for (const side of [1, -1] as const) {
    const look: Vec3 = [EYE.look[0] * side, EYE.look[1], EYE.look[2]]
    const centre: Vec3 = [EYE.centre[0] * side, EYE.centre[1], EYE.centre[2]]
    const e1 = normalize(cross(look, [0, 1, 0]))
    const e2 = cross(e1, look)
    const radius = EAGLE.eye
    // The cornea is a dome over a disc; the disc's edge sits in the head's surface.
    const reach = 74 * DEG
    writer.grid(rings + 1, segments, (r, c) => {
      const phi = (r / rings) * reach
      const psi = (c / segments) * Math.PI * 2
      const ring = Math.sin(phi)
      const position: Vec3 = [0, 1, 2].map((k) => centre[k]! + radius * (Math.cos(phi) - 0.35) * look[k]! + radius * ring * (Math.cos(psi) * e1[k]! + Math.sin(psi) * e2[k]!)) as Vec3
      const disc = ring / Math.sin(reach)
      return { position, skin: head, surface: [SURFACE.eye, 0, 0, 0], uv: [disc * Math.cos(psi), disc * Math.sin(psi), 0] }
    }, { wrap: true, flip: true })
    if (!lids) continue
    // The lids: a soft dark rim lying on the cornea along the almond-shaped opening, the upper one heavier under the brow. e1 points forward on the left eye and back on the right.
    const around = segments + 1
    const tube = 6
    const inside = (u: number, v: number) => {
      const { top, bottom } = eyeLidEdges(u * side)
      return u * side < EYE_OPENING.front && -u * side < EYE_OPENING.back && v < top && v > bottom
    }
    writer.grid(around, tube, (r, c) => {
      const psi = (r / segments) * Math.PI * 2
      // The opening's edge along this direction, by bisection in the disc.
      let lo = 0
      let hi = 1
      for (let i = 0; i < 20; i++) {
        const t = (lo + hi) / 2
        if (inside(t * Math.cos(psi), t * Math.sin(psi))) lo = t
        else hi = t
      }
      const phi = Math.asin(lo * Math.sin(reach))
      const radial: Vec3 = [0, 1, 2].map((k) => Math.cos(psi) * e1[k]! + Math.sin(psi) * e2[k]!) as Vec3
      const normal: Vec3 = [0, 1, 2].map((k) => Math.cos(phi) * look[k]! + Math.sin(phi) * radial[k]!) as Vec3
      const onDome: Vec3 = [0, 1, 2].map((k) => centre[k]! + radius * (Math.cos(phi) - 0.35) * look[k]! + radius * Math.sin(phi) * radial[k]!) as Vec3
      const upper = Math.max(0, Math.sin(psi))
      const thick = 0.0006 + 0.0005 * upper
      const a = (c / tube) * Math.PI * 2
      const position: Vec3 = [0, 1, 2].map((k) => onDome[k]! + radial[k]! * Math.cos(a) * thick + normal[k]! * (Math.sin(a) * thick + 0.0003)) as Vec3
      return { position, skin: head, surface: [SURFACE.eye, 1, 0, 0], uv: [1.1 * Math.cos(psi), 1.1 * Math.sin(psi), 0] }
    }, { wrap: true, flip: side > 0 })
  }
}

/**
 * The golden hackles: long lance-shaped feathers on the nape and hind neck
 * that lie back down the neck with their tips a little raised, giving the
 * head its shaggy outline. Only the near model has them.
 */
export function writeHackles(writer: MeshWriter, shape: BodyShape = 'sleek'): void {
  const stations = spineStations(120, shape)
  const frames = stationFrames(stations)
  let row = 0
  for (let k = 0; k < stations.length; k++) {
    const s = stations[k]!
    // Over the nape and hind neck only; the crown stays smooth and round.
    if (s.at[2] < 0.17 || s.at[2] > 0.25) continue
    if (k % 4 !== 0) continue
    const f = frames[k]!
    const t = (s.at[2] - 0.17) / 0.115
    const count = 11
    for (let i = 0; i < count; i++) {
      // Over the back half of the neck and the crown, from one side round the top to the other.
      const theta = ((i + (row % 2) * 0.5) / (count - 0.5) - 0.5) * 2.6 + (hash01(row * 31 + i, 61) - 0.5) * 0.12
      const root = bodyPoint(s, f, theta)
      const kb = Math.max(0, k - 10)
      const behind = bodyPoint(stations[kb]!, frames[kb]!, theta)
      const axis = normalize(sub(behind, root))
      const across = normalize(sub(bodyPoint(s, f, theta + 0.01), root))
      const out = normalize(cross(axis, across))
      // Longest on the hind neck, where they lie close and only their tips break the outline.
      const length = (0.05 - 0.026 * t) * (0.75 + 0.5 * hash01(row * 17 + i, 63))
      const lift = 0.05 + 0.08 * hash01(row * 13 + i, 67) * (1 - t)
      writeFeather(writer,
        { length, width: length * 0.34, leadShare: 0.5, tip: 'pointed', tipStart: 0.35, quill: 0.02, notch: 0, notchAt: 0.6, finger: 1, ragged: 0.25 },
        { droop: -length * 0.06, cup: length * 0.05, twist: (hash01(row * 7 + i, 69) - 0.5) * 0.3, sweep: (hash01(row * 5 + i, 71) - 0.5) * length * 0.3, lean: 0 },
        { root: [root[0] - out[0] * 0.002, root[1] - out[1] * 0.002, root[2] - out[2] * 0.002], axis: normalize([axis[0] + out[0] * lift, axis[1] + out[1] * lift, axis[2] + out[2] * lift]), up: out, hand: 1, shadeAs: out },
        { surface: SURFACE.hackle, seed: hash01(row * 41 + i, 73), share: t, skin: s.skin }, 1)
    }
    row++
  }
}

/** The sculpted head's left side sampled finely, as triangles listed by the millimetre of z they cross, for `faceSideAt`. */
const faceGrids = new Map<BodyShape, Map<number, [Vec3, Vec3, Vec3][]>>()
const FACE_BIN = 0.001

/**
 * How far the sculpted head reaches out to the left at height `y` and `z`
 * along the bird (bind frame, metres) in `shape`, brow and socket included;
 * 0 where the head has no side there, such as ahead of the face. Sampled
 * finer than any level's mesh, which lies within half a millimetre inside it.
 */
export function faceSideAt(y: number, z: number, shape: BodyShape = 'sleek'): number {
  let bins = faceGrids.get(shape)
  if (!bins) {
    bins = new Map()
    const stations = spineStations(200, shape)
    const frames = stationFrames(stations)
    const rows = stations.flatMap((s, i) => (s.at[2] < 0.24 ? [] : [Array.from({ length: 121 }, (_, c) => bodyPoint(s, frames[i]!, (c / 120) * Math.PI))]))
    for (let r = 0; r + 1 < rows.length; r++) {
      for (let c = 0; c + 1 < rows[r]!.length; c++) {
        const a = rows[r]![c]!, b = rows[r + 1]![c]!, d = rows[r + 1]![c + 1]!, e = rows[r]![c + 1]!
        for (const tri of [[a, b, d], [a, d, e]] as [Vec3, Vec3, Vec3][]) {
          const zs = tri.map((p) => p[2])
          for (let k = Math.floor(Math.min(...zs) / FACE_BIN); k <= Math.floor(Math.max(...zs) / FACE_BIN); k++) {
            const list = bins.get(k)
            if (list) list.push(tri)
            else bins.set(k, [tri])
          }
        }
      }
    }
    faceGrids.set(shape, bins)
  }
  let best = 0
  for (const [p, q, w] of bins.get(Math.floor(z / FACE_BIN)) ?? []) {
    const det = (q[1] - p[1]) * (w[2] - p[2]) - (w[1] - p[1]) * (q[2] - p[2])
    if (Math.abs(det) < 1e-14) continue
    const u = ((y - p[1]) * (w[2] - p[2]) - (w[1] - p[1]) * (z - p[2])) / det
    const v = ((q[1] - p[1]) * (z - p[2]) - (y - p[1]) * (q[2] - p[2])) / det
    if (u < 0 || v < 0 || u + v > 1) continue
    best = Math.max(best, p[0] + u * (q[0] - p[0]) + v * (w[0] - p[0]))
  }
  return best
}

const flankStations = new Map<string, Station[]>()

/**
 * How far the body's surface reaches out to the side at height `y` and
 * `z` along the bird (bind frame, metres), before any pose, sleek or
 * fluffed; 0 past the vent, the bill, or over or under the body.
 */
export function bodySideAt(y: number, z: number, fluffed = false): number {
  const key = `${JSON.stringify(HEAD_FEATHERS)}${fluffed ? JSON.stringify(PERCHED_FLUFF) : ''}`
  let stations = flankStations.get(key)
  if (!stations) flankStations.set(key, (stations = spineStations(80, fluffed ? 'fluffed' : 'sleek')))
  return sideAt(stations, y, z)
}

function sideAt(stations: Station[], y: number, z: number): number {
  if (z <= stations[0]!.at[2] || z >= stations[stations.length - 1]!.at[2]) return 0
  let i = 1
  while (stations[i]!.at[2] < z) i++
  const a = stations[i - 1]!
  const b = stations[i]!
  const t = (z - a.at[2]) / (b.at[2] - a.at[2])
  const mix = (p: number, q: number) => p + (q - p) * t
  const dy = y - mix(a.at[1], b.at[1])
  const reach = dy >= 0 ? mix(a.top, b.top) : mix(a.bottom, b.bottom)
  const c = Math.abs(dy) / reach
  if (c >= 1) return 0
  // The inverse of `bodyPoint`'s superellipse, without the brow and crown, which lie far from the flank.
  const cos = c ** 1.1
  return mix(a.halfWidth, b.halfWidth) * Math.sqrt(1 - cos * cos) ** (2 / 2.35)
}

/** A ring of the body's loft for mapping its painted plumage: metres along the spine from the vent, the ring's place along the bird (z), its half width, and its height over and depth under the spine. */
export interface BodyRing {
  along: number
  z: number
  halfWidth: number
  top: number
  bottom: number
}

/** The spine sampled finely, vent to bill; `along` matches the body's `aFeatherUv.x` on every level within a few millimetres. */
export function bodyChart(): BodyRing[] {
  return spineStations(72).map((s) => ({ along: s.along, z: s.at[2], halfWidth: s.halfWidth, top: s.top, bottom: s.bottom }))
}
