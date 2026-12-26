/**
 * Bare rock read by its planes, the numbers and the reference sums. A cliff
 * is cut into cells a few metres to tens of metres across, each with one flat
 * normal turned from the true slope; its colour follows where that plane
 * faces (ledges light and warm, walls the rock colour, overhangs dark and
 * cool), crossed by broad strata along a tilted plane that turns from massif
 * to massif. The terrain and boulder materials build the same sums in TSL
 * (`materials/nodes/lib/rock-planes.ts`); the Node checks call them here.
 *
 * Pure data and arithmetic, no three.js.
 */

export type Vec3 = readonly [number, number, number]

/** The largest turn of a plane from the true slope, degrees, so the shading never disagrees with the shadows and the ground's height. */
export const PLANE_MAX_DEGREES = 30
export const PLANE_MAX_TAN = Math.tan((PLANE_MAX_DEGREES * Math.PI) / 180)
/** Share of the turn the smaller planes add over the big ones. */
export const PLANE_FINE_SHARE = 0.3
/** Metres from the eye over which the smaller planes fade out. */
export const PLANE_FINE_EYE = [100, 150] as const
/** A slope's normal y over which the planes fade in: none on ground gentler than 35 degrees, all of them from 45 degrees. */
export const PLANE_STEEP_UP = [Math.cos((35 * Math.PI) / 180), Math.cos((45 * Math.PI) / 180)] as const
/** Loose stone share (scree, gravel, moraine) over which the planes fade out, so loose ground stays calm paint. */
export const PLANE_LOOSE = [0.1, 0.5] as const
/** Distance of the curvature channel from 0.5 over which a face goes from smooth (`rock.planeBendSmooth`) to a full ridge or gully. */
export const PLANE_RELIEF_CURVATURE = [0.03, 0.14] as const

/** A plane's normal y (up) past which it reads as a ledge: soft from the first to the second. */
export const LEDGE_FROM_UP = [0.62, 0.7] as const
/** A plane's normal y under which it reads as an overhang: soft from the first to the second. */
export const OVERHANG_FROM_UP = [0.14, 0.04] as const
/** The curvature channel (0.5 flat, toward 0 in a gully) over which a gully wall turns dark. */
export const GULLY_FROM_CURVATURE = [0.38, 0.22] as const
/** How much of the overhang's darkness a gully wall takes. */
export const GULLY_SHARE = 0.7

/** Metres per tile of the look noise the strata read, whose features are about 400 m; the terrain's broad noise. */
export const STRATA_NOISE_METRES = 1520
/** Dip of the strata planes, degrees from level, across the look noise's range; flatter beds follow a face's contours and read as wood grain. */
export const STRATA_DIP_DEGREES = [22, 55] as const
/** Turns of the strata's dip direction across the look noise's range, so neighbouring massifs dip different ways. */
export const STRATA_TURNS = 2

/** 0 to 1 from a number (Dave Hoskins' hash without sine, as the GPU computes it). */
export function hash1(x: number): number {
  let p = fract(x * 0.1031)
  p *= p + 33.33
  p *= p + p
  return fract(p)
}

function fract(x: number): number {
  return x - Math.floor(x)
}

function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/** Two directions across the slope at unit normal `n`: along the contour, and up the face. */
export function slopeFrame(n: Vec3): { along: Vec3; upFace: Vec3 } {
  const along = normalize([n[2] + 1e-4, 0, -n[0]])
  return { along, upFace: cross(n, along) }
}

/**
 * The turn a plane cell adds to the true normal `n`, perpendicular to it, so
 * the plane's normal is `normalize(n + tilt)` and lies `atan(|tilt|)` from `n`.
 *
 * @param big Two hash values 0 to 1 of the big cell: direction and strength.
 * @param fine The same for the small cell inside it.
 * @param fineShown 0 to 1: how much the small cells show (they fade with distance).
 * @param bend 0 to 1: `rock.planeBend`.
 */
export function planeTilt(n: Vec3, big: readonly [number, number], fine: readonly [number, number], fineShown: number, bend: number): Vec3 {
  const { along, upFace } = slopeFrame(n)
  const part = (h: readonly [number, number], share: number): Vec3 => {
    const a = h[0] * Math.PI * 2
    const m = (0.35 + 0.65 * h[1]) * share * bend * PLANE_MAX_TAN
    return [(along[0] * Math.cos(a) + upFace[0] * Math.sin(a)) * m, (along[1] * Math.cos(a) + upFace[1] * Math.sin(a)) * m, (along[2] * Math.cos(a) + upFace[2] * Math.sin(a)) * m]
  }
  const b = part(big, 1)
  const f = part(fine, PLANE_FINE_SHARE * fineShown)
  const t: Vec3 = [b[0] + f[0], b[1] + f[1], b[2] + f[2]]
  const cap = Math.min(1, PLANE_MAX_TAN / Math.max(Math.hypot(t[0], t[1], t[2]), 1e-6))
  return [t[0] * cap, t[1] * cap, t[2] * cap]
}

/** Relative luminance of a linear colour. */
export function luminance(c: Vec3): number {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/** How much a plane facing `up` (its normal's y) is a ledge and an overhang; `curvature` the terrain's curvature channel. */
export function facing(up: number, curvature: number): { ledge: number; overhang: number } {
  const gully = smoothstep(GULLY_FROM_CURVATURE[0], GULLY_FROM_CURVATURE[1], curvature)
  return {
    ledge: smoothstep(LEDGE_FROM_UP[0], LEDGE_FROM_UP[1], up),
    overhang: Math.max(smoothstep(OVERHANG_FROM_UP[0], OVERHANG_FROM_UP[1], up), gully * GULLY_SHARE),
  }
}

/** The look numbers and linear colours `facedColour` reads. */
export interface FacingLook {
  ledgeValue: number
  ledgeWarmth: number
  ledgeCover: number
  ledgeGrassTo: number
  overhangValue: number
  overhangCool: number
  lichen: Vec3
  grass: Vec3
  snow: Vec3
}

/** Share of lichen's ochre a covered ledge takes over the bare wall; full lichen at a ledge's value reads as rust. */
export const LEDGE_LICHEN = 0.4
/** Blue shift of an overhang per unit of `overhangCool`. */
export const OVERHANG_TINT: Vec3 = [-0.6, -0.2, 0.7]

/**
 * The rock colour a plane shows from where it faces, in a few value steps.
 *
 * @param wall Linear colour of the rock wall.
 * @param elevation Metres above sea level.
 * @param snowLine Elevation of the snow line, metres.
 * @param patch 0 to 1, the look noise at a few metres: which ledges carry snow, grass or lichen.
 */
export function facedColour(wall: Vec3, up: number, curvature: number, elevation: number, snowLine: number, patch: number, look: FacingLook): Vec3 {
  const { ledge, overhang } = facing(up, curvature)
  const lift = elevation + (patch - 0.5) * 120
  const snowShare = smoothstep(snowLine - 20, snowLine + 20, lift)
  const grassShare = 1 - smoothstep(look.ledgeGrassTo - 80, look.ledgeGrassTo + 80, lift)
  const covered = look.ledgeCover * smoothstep(0.38, 0.46, patch)
  const each = (f: (k: 0 | 1 | 2) => number): Vec3 => [f(0), f(1), f(2)]
  const lit = each((k) => (wall[k] + (look.lichen[k] - wall[k]) * look.ledgeWarmth) * look.ledgeValue)
  const growth = each((k) => wall[k] + (look.lichen[k] - wall[k]) * LEDGE_LICHEN + (look.grass[k] - wall[k] - (look.lichen[k] - wall[k]) * LEDGE_LICHEN) * grassShare)
  // Grass and lichen take the bare ledge's value, so a ledge changes hue under them but stays one light step.
  const match = luminance(lit) / Math.max(luminance(growth), 1e-4)
  const out: number[] = []
  for (let k = 0; k < 3; k++) {
    const cover = growth[k]! * match + (look.snow[k]! - growth[k]! * match) * snowShare
    const top = lit[k]! + (cover - lit[k]!) * covered
    const under = wall[k]! * look.overhangValue * (1 + OVERHANG_TINT[k]! * look.overhangCool)
    const side = wall[k]! + (top - wall[k]!) * ledge
    out.push(side + (under - side) * overhang)
  }
  return [out[0]!, out[1]!, out[2]!]
}

/** The unit normal of the strata planes from two channels of the look noise at about 400 m, 0 to 1 each. */
export function strataNormal(dipNoise: number, turnNoise: number): Vec3 {
  const dip = ((STRATA_DIP_DEGREES[0] + (STRATA_DIP_DEGREES[1] - STRATA_DIP_DEGREES[0]) * dipNoise) * Math.PI) / 180
  const azimuth = turnNoise * STRATA_TURNS * Math.PI * 2
  return [Math.sin(dip) * Math.cos(azimuth), Math.cos(dip), Math.sin(dip) * Math.sin(azimuth)]
}

/** The strata band at world point `p`. */
export function strataBand(p: Vec3, normal: Vec3, metres: number): number {
  return Math.floor((p[0] * normal[0] + p[1] * normal[1] + p[2] * normal[2]) / metres)
}

/** The bend share at a point: `planeBend` on ridges and in gullies, `planeBendSmooth` of it on a smooth face; `curvature` the terrain's channel, 0.5 flat. */
export function bendAt(curvature: number, planeBend: number, planeBendSmooth: number): number {
  const relief = smoothstep(PLANE_RELIEF_CURVATURE[0], PLANE_RELIEF_CURVATURE[1], Math.abs(curvature - 0.5))
  return planeBend * (planeBendSmooth + (1 - planeBendSmooth) * relief)
}

/**
 * Share of the plane bend a point keeps: only steep rock is cut into planes.
 *
 * @param up The true normal's y.
 * @param loose 0 to 1: the loose stone cover at the point.
 */
export function planeShare(up: number, loose: number): number {
  return smoothstep(PLANE_STEEP_UP[0], PLANE_STEEP_UP[1], up) * (1 - smoothstep(PLANE_LOOSE[0], PLANE_LOOSE[1], loose))
}

/**
 * The 2D coordinates the plane cells are laid in: the world plane the normal
 * faces most, never turned with the normal. Turning them by a direction that
 * changes over curved ground moves a far point by its distance from the
 * origin times the turn, so the cells would fall into fine contour bands.
 */
export function planeCoords(p: Vec3, n: Vec3): readonly [number, number] {
  const [ax, ay, az] = n.map(Math.abs) as [number, number, number]
  if (ax > ay && ax > az) return [p[2], p[1]]
  if (az > ay && az >= ax) return [p[0], p[1]]
  return [p[0], p[2]]
}

/** Which of the three strata tones a band takes: -1 darker, 0 middle, 1 lighter. */
export function strataStep(band: number): -1 | 0 | 1 {
  const h = hash1(band + 0.5)
  return h < 0.34 ? -1 : h < 0.67 ? 0 : 1
}
