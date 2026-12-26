/**
 * The running gear and roof gear every car shares, built in code after
 * photos of the Allegra's Stadler bogies and the RhB coach bogies: bogie
 * frames with air and coil springs, wheelsets with a real tread and flange,
 * the single-arm pantograph and the gangway bellows. Each has a full
 * version for cars close to the eye and a light one further out.
 *
 * Frames, metres: a bogie's origin is on the track's centre line at the rail
 * heads, +z along the track; a wheelset's origin is on its axle; the
 * pantograph's on its base, its head `PANTOGRAPH_HEIGHT` above; the
 * gangway's in the middle of the gap, at the body frame's height.
 */
import { palette } from '../palette'
import { TrainMeshBuilder } from './builder'

export const WHEEL_RADIUS = 0.38
/** Half the bogie wheelbase. */
export const AXLE = 0.9
export const PANTOGRAPH_HEIGHT = 1.9
/** The gangway model's length along z, centred on its origin; each instance stretches it to its gap. */
export const GANGWAY_MODEL_LENGTH = 1.2
/** Middle of the central buffer coupler over the body frame. */
export const COUPLER_Y = 0.38

const DARK = palette.bogie
const STEEL = palette.wheelSteel
const RUBBER = palette.trainFrame
const GREY = palette.coachRoof
const CERAMIC = palette.insulator

type Profile = readonly (readonly [number, number])[]

/** The right-hand wheel as (x, radius): hub, dished web, rim, the conical tread and the flange on the inner side. */
const WHEEL: Profile = [
  [0.4, 0.075],
  [0.58, 0.075],
  [0.58, 0.13],
  [0.535, 0.15],
  [0.545, 0.31],
  [0.595, 0.325],
  [0.595, 0.362],
  [0.588, 0.372],
  [0.535, 0.38],
  [0.49, 0.383],
  [0.483, 0.392],
  [0.475, 0.405],
  [0.465, 0.408],
  [0.455, 0.4],
  [0.452, 0.385],
  [0.455, 0.32],
  [0.505, 0.3],
  [0.495, 0.15],
  [0.43, 0.13],
  [0.4, 0.12],
]
const WHEEL_LIGHT: Profile = [
  [0.44, 0.07],
  [0.59, 0.07],
  [0.59, 0.375],
  [0.49, 0.383],
  [0.468, 0.405],
  [0.455, 0.38],
  [0.455, 0.3],
  [0.44, 0.12],
]
const AXLE_BODY: Profile = [
  [-0.75, 0],
  [-0.75, 0.06],
  [-0.62, 0.06],
  [-0.6, 0.075],
  [0.6, 0.075],
  [0.62, 0.06],
  [0.75, 0.06],
  [0.75, 0],
]
/** One axle-mounted brake disc, off-centre so the gear case has room on the other side. */
const DISC_X = -0.24
const DISC: Profile = [
  [DISC_X - 0.05, 0.08],
  [DISC_X + 0.05, 0.08],
  [DISC_X + 0.05, 0.275],
  [DISC_X + 0.04, 0.29],
  [DISC_X - 0.04, 0.29],
  [DISC_X - 0.05, 0.275],
]

function mirrored(profile: Profile): Profile {
  return profile.map(([a, r]) => [-a, r] as const)
}

/** One axle with its two wheels and brake disc, its origin on the axle. */
export function wheelset(detail: boolean): TrainMeshBuilder {
  const b = new TrainMeshBuilder()
  const around = detail ? 20 : 10
  const wheel = detail ? WHEEL : WHEEL_LIGHT
  b.lathe(wheel, 'x', 0, 0, 0, around, STEEL)
  b.lathe(mirrored(wheel), 'x', 0, 0, 0, around, STEEL)
  b.lathe(AXLE_BODY, 'x', 0, 0, 0, detail ? 12 : 6, DARK)
  if (detail) b.lathe(DISC, 'x', 0, 0, 0, 20, STEEL)
  return b
}

/**
 * The side frame's section (z, y): high over the axle boxes, where the coil
 * springs carry it, and cranked down in the middle to cradle the air spring.
 */
const SIDE_FRAME: Profile = [
  [-1.3, 0.76],
  [-0.66, 0.76],
  [-0.46, 0.5],
  [0.46, 0.5],
  [0.66, 0.76],
  [1.3, 0.76],
  [1.3, 0.64],
  [1.14, 0.6],
  [0.66, 0.6],
  [0.48, 0.36],
  [-0.48, 0.36],
  [-0.66, 0.6],
  [-1.14, 0.6],
  [-1.3, 0.64],
]
const FRAME_IN = 0.7
const FRAME_OUT = 0.84
/** Air spring bellows as (y, radius), standing on the frame's cranked middle. */
const AIR_SPRING: Profile = [
  [0.5, 0],
  [0.5, 0.17],
  [0.52, 0.17],
  [0.535, 0.2],
  [0.565, 0.205],
  [0.595, 0.19],
  [0.61, 0.17],
  [0.62, 0.17],
  [0.62, 0],
]
/** An axle box's housing round the journal, as (x, radius) on the right side. */
const AXLE_BOX: Profile = [
  [0.63, 0],
  [0.63, 0.12],
  [0.84, 0.12],
  [0.865, 0.1],
  [0.865, 0],
]

/** A bogie's frame, springs, dampers, axle boxes, motor and brakes, without its wheelsets. */
export function bogie(detail: boolean): TrainMeshBuilder {
  const b = new TrainMeshBuilder()
  const bevel = detail ? 0.02 : 0
  const mid = (FRAME_IN + FRAME_OUT) / 2
  for (const s of [-1, 1] as const) {
    b.prismX(SIDE_FRAME, Math.min(s * FRAME_IN, s * FRAME_OUT), Math.max(s * FRAME_IN, s * FRAME_OUT), DARK)
    b.lathe(AIR_SPRING, 'y', s * mid, 0, 0, detail ? 16 : 6, RUBBER)
    for (const az of [-AXLE, AXLE]) {
      b.lathe(s > 0 ? AXLE_BOX : mirrored(AXLE_BOX), 'x', 0, WHEEL_RADIUS, az, detail ? 14 : 6, DARK)
      // The spring seat on top of the box, then the coil up to the frame.
      b.box(Math.min(s * 0.68, s * 0.86), Math.max(s * 0.68, s * 0.86), 0.46, 0.52, az - 0.14, az + 0.14, DARK, undefined, bevel)
      if (!detail) continue
      b.spring(s * mid, 0.52, 0.6, az, 0.075, 0.016, 3, STEEL)
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2
        b.rivet(s * 0.866, WHEEL_RADIUS + Math.cos(a) * 0.07, az + Math.sin(a) * 0.07, s, 0, 0, 0.014, STEEL)
      }
      // The vertical damper beside each box, outboard of the frame.
      const zd = az + Math.sign(az) * 0.24
      b.rod(s * 0.9, 0.42, zd, s * 0.9, 0.58, zd, 0.032, 8, DARK)
      b.rod(s * 0.9, 0.58, zd, s * 0.9, 0.7, zd, 0.016, 6, STEEL)
      // The disc brake caliper, on the inboard side of the disc.
      const zc = az - Math.sign(az) * 0.3
      b.box(DISC_X - 0.08, DISC_X + 0.08, 0.3, 0.46, Math.min(zc - 0.06, zc + 0.06), Math.max(zc - 0.06, zc + 0.06), DARK, undefined, 0.015)
    }
    if (!detail) continue
    // The yaw damper along the frame's outside, one each way.
    const z0 = s * -0.15
    const z1 = s * 0.55
    b.rod(s * 0.93, 0.53, z0, s * 0.93, 0.53, (z0 + z1) / 2, 0.04, 8, DARK)
    b.rod(s * 0.93, 0.53, (z0 + z1) / 2, s * 0.93, 0.53, z1, 0.018, 6, STEEL)
    for (let k = -2; k <= 2; k++) b.rivet(s * FRAME_OUT, 0.43, k * 0.16, s, 0, 0, 0.012, DARK)
    for (const az of [-AXLE, AXLE]) for (const dz of [-0.3, 0.3]) b.rivet(s * FRAME_OUT, 0.68, az + dz, s, 0, 0, 0.012, DARK)
    // Sand pipe and rail guard in front of each end wheel.
    for (const e of [-1, 1] as const) {
      b.box(Math.min(s * 0.5, s * 0.62), Math.max(s * 0.5, s * 0.62), 0.5, 0.62, Math.min(e * 1.16, e * 1.28), Math.max(e * 1.16, e * 1.28), DARK, undefined, 0.012)
      b.rod(s * 0.56, 0.5, e * 1.24, s * 0.56, 0.12, e * 1.34, 0.014, 5, DARK)
      b.box(Math.min(s * 0.45, s * 0.6), Math.max(s * 0.45, s * 0.6), 0.07, 0.32, Math.min(e * 1.28, e * 1.33), Math.max(e * 1.28, e * 1.33), DARK, undefined, 0.01)
    }
  }
  // Transoms, the centre pivot and, on one axle, the gear case and motor.
  for (const zt of [-0.3, 0.3]) b.box(-FRAME_IN, FRAME_IN, 0.4, 0.5, zt - 0.08, zt + 0.08, DARK, undefined, bevel)
  b.box(-0.22, 0.22, 0.46, 0.62, -0.2, 0.2, DARK, undefined, bevel)
  b.box(0.28, 0.42, 0.22, 0.56, AXLE - 0.24, AXLE + 0.24, DARK, undefined, detail ? 0.03 : 0)
  b.box(-0.12, 0.26, 0.26, 0.6, 0.3, 0.68, DARK, undefined, detail ? 0.04 : 0)
  if (detail) {
    for (let k = 0; k < 4; k++) b.box(-0.14, -0.12, 0.3 + k * 0.08, 0.33 + k * 0.08, 0.34, 0.64, DARK)
  }
  return b
}

/** A post insulator as (y, radius): five sheds on a core. */
const INSULATOR: Profile = [
  [0, 0],
  [0, 0.07],
  [0.03, 0.07],
  [0.04, 0.045],
  [0.06, 0.08],
  [0.075, 0.045],
  [0.095, 0.08],
  [0.11, 0.045],
  [0.13, 0.08],
  [0.145, 0.05],
  [0.2, 0.05],
  [0.2, 0],
]

/**
 * The single-arm pantograph, raised: base frame on four post insulators,
 * the lower arm from its hinge to the knee, the upper arm's A-frame to the
 * head with two carbon strips and the horns either side.
 */
export function pantograph(detail: boolean): TrainMeshBuilder {
  const b = new TrainMeshBuilder()
  const H = PANTOGRAPH_HEIGHT
  const knee = [0, H * 0.52, 0.85] as const
  const headZ = -0.1
  const sides = detail ? 8 : 4
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      if (detail) b.lathe(INSULATOR, 'y', sx * 0.42, 0, sz * 0.55, 10, CERAMIC)
      else b.box(sx * 0.42 - 0.07, sx * 0.42 + 0.07, 0, 0.2, sz * 0.55 - 0.07, sz * 0.55 + 0.07, CERAMIC)
    }
    b.box(sx * 0.42 - 0.05, sx * 0.42 + 0.05, 0.2, 0.27, -0.7, 0.7, DARK, undefined, detail ? 0.015 : 0)
  }
  for (const z of [-0.55, 0.55]) b.box(-0.46, 0.46, 0.2, 0.25, z - 0.04, z + 0.04, DARK)
  // The hinge shaft, the lifting cylinder and the lower arm.
  b.cylinderX(-0.3, 0.3, 0.32, -0.55, 0.035, sides, DARK)
  if (detail) {
    b.lathe([[-0.5, 0], [-0.5, 0.06], [-0.12, 0.06], [-0.12, 0]], 'z', 0, 0.32, 0, 10, GREY)
    b.rod(0, 0.32, -0.12, 0, 0.32, 0.1, 0.018, 6, STEEL)
  }
  b.rod(0, 0.32, -0.55, knee[0], knee[1], knee[2], detail ? 0.045 : 0.04, sides, GREY)
  b.rod(0.08, 0.3, -0.45, 0.06, knee[1] - 0.06, knee[2] - 0.08, 0.012, 4, DARK)
  // The upper arm's two tubes, braced, meeting the head.
  for (const s of [-1, 1]) b.rod(s * 0.05, knee[1], knee[2], s * 0.3, H - 0.07, headZ, detail ? 0.022 : 0.026, sides, GREY)
  if (detail) {
    for (const f of [0.35, 0.7]) {
      const y = knee[1] + (H - 0.07 - knee[1]) * f
      const z = knee[2] + (headZ - knee[2]) * f
      const x = 0.05 + 0.25 * f
      b.rod(-x, y, z, x, y, z, 0.012, 4, GREY)
    }
  }
  b.rod(-0.32, H - 0.07, headZ, 0.32, H - 0.07, headZ, 0.02, sides, GREY)
  // The head: two aluminium collector strips with carbon on top, horns curving down.
  for (const dz of [-0.14, 0.14]) {
    const z = headZ + dz
    b.box(-0.62, 0.62, H - 0.045, H - 0.008, z - 0.03, z + 0.03, GREY, undefined, detail ? 0.008 : 0)
    if (detail) b.box(-0.6, 0.6, H - 0.008, H, z - 0.018, z + 0.018, DARK)
    for (const s of [-1, 1]) {
      b.rod(s * 0.62, H - 0.025, z, s * 0.82, H - 0.1, z, 0.016, 4, GREY)
      b.rod(s * 0.82, H - 0.1, z, s * 0.95, H - 0.22, z, 0.016, 4, GREY)
    }
  }
  for (const s of [-1, 1]) b.box(s * 0.3 - 0.04, s * 0.3 + 0.04, H - 0.11, H - 0.045, headZ - 0.17, headZ + 0.17, DARK)
  return b
}

/** Rounded rectangle across the gangway, (x, y) points round its outline. */
function bellowsRing(half: number, y0: number, y1: number, radius: number, segments: number): [number, number][] {
  const out: [number, number][] = []
  const corners: [number, number, number][] = [
    [half - radius, y0 + radius, -Math.PI / 2],
    [half - radius, y1 - radius, 0],
    [-half + radius, y1 - radius, Math.PI / 2],
    [-half + radius, y0 + radius, Math.PI],
  ]
  for (const [cx, cy, start] of corners) {
    for (let k = 0; k <= segments; k++) {
      const a = start + (k / segments) * (Math.PI / 2)
      out.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius])
    }
  }
  return out
}

/** The bellows between two cars: rubber folds round the passage and the coupler under it. */
export function gangway(detail: boolean): TrainMeshBuilder {
  const b = new TrainMeshBuilder()
  const half = GANGWAY_MODEL_LENGTH / 2
  const folds = detail ? 10 : 1
  const segments = detail ? 3 : 1
  const rings: { z: number; points: [number, number][] }[] = []
  for (let k = 0; k <= folds; k++) {
    const peak = k % 2 === 0
    const grow = detail ? (peak ? 0.03 : -0.01) : 0.02
    rings.push({ z: -half + (GANGWAY_MODEL_LENGTH * k) / folds, points: bellowsRing(0.6 + grow, 0.55 - grow, 2.62 + grow, 0.18 + grow, segments) })
  }
  for (let k = 0; k + 1 < rings.length; k++) {
    const a = rings[k]!
    const c = rings[k + 1]!
    const n = a.points.length
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const mx = (a.points[i]![0] + a.points[j]![0]) / 2
      const my = (a.points[i]![1] + a.points[j]![1]) / 2 - 1.58
      const slope = (a.points[i]![0] ** 2 + a.points[i]![1] ** 2 > c.points[i]![0] ** 2 + c.points[i]![1] ** 2 ? 1 : -1) * (detail ? 0.6 : 0)
      b.flat(
        [
          [a.points[i]![0], a.points[i]![1], a.z],
          [c.points[i]![0], c.points[i]![1], c.z],
          [c.points[j]![0], c.points[j]![1], c.z],
          [a.points[j]![0], a.points[j]![1], a.z],
        ],
        [mx, my, slope * Math.hypot(mx, my)],
        RUBBER,
      )
    }
  }
  b.box(-0.12, 0.12, COUPLER_Y - 0.1, COUPLER_Y + 0.1, -half, half, DARK)
  return b
}

/**
 * A central buffer coupler standing out of a car end at `z` along `s`
 * (-1 or 1): the shank, the buffer head with its side links and the hook.
 */
export function coupler(b: TrainMeshBuilder, z: number, s: number, reach: number, detail: boolean): void {
  const at = (d: number) => z + s * d
  const span = (d0: number, d1: number): [number, number] => [Math.min(at(d0), at(d1)), Math.max(at(d0), at(d1))]
  const bevel = detail ? 0.02 : 0
  b.box(-0.1, 0.1, COUPLER_Y - 0.09, COUPLER_Y + 0.09, ...span(0, reach - 0.06), DARK, undefined, bevel)
  b.box(-0.18, 0.18, COUPLER_Y - 0.13, COUPLER_Y + 0.13, ...span(reach - 0.08, reach), DARK, undefined, bevel)
  if (!detail) return
  for (const x of [-0.24, 0.24]) b.box(x - 0.03, x + 0.03, COUPLER_Y - 0.05, COUPLER_Y + 0.05, ...span(reach - 0.14, reach - 0.02), STEEL, undefined, 0.01)
  b.box(-0.04, 0.04, COUPLER_Y - 0.03, COUPLER_Y + 0.17, ...span(reach - 0.02, reach + 0.04), STEEL, undefined, 0.01)
}
