/**
 * The legs and feet: the feathered drumstick and leg (golden eagles are
 * feathered down to the toes), the yellow scaled toes with their pads, and
 * the black talons, the hind one the largest.
 */
import { writeFeather } from './feather-card'
import { hash01, type MeshWriter, type Skin } from './mesh-writer'
import { LEG, SIDES, TALON, TOES, jointIndex, sideName, type Side } from './skeleton'
import { SURFACE } from './surfaces'
import { DEG, cross, normalize, sub, type Vec3 } from './vec'

interface TubePoint {
  at: Vec3
  radius: number
  skin: Skin
}

/** A tube through `points`, with a frame that keeps `hint` as its up where it can. */
function writeTube(writer: MeshWriter, points: TubePoint[], segments: number, surface: number, seed: number, hint: Vec3, flatten = 1): number {
  let along = 0
  return writer.grid(points.length, segments, (r, c) => {
    const p = points[r]!
    const next = points[Math.min(points.length - 1, r + 1)]!.at
    const prev = points[Math.max(0, r - 1)]!.at
    if (r > 0 && c === 0) along += Math.hypot(...sub(p.at, prev))
    const tangent = normalize(sub(next, prev))
    const side = normalize(cross(hint, tangent))
    const up = cross(tangent, side)
    const theta = (c / segments) * Math.PI * 2
    const x = Math.sin(theta) * p.radius
    const y = Math.cos(theta) * p.radius * (Math.cos(theta) < 0 ? flatten : 1)
    const position: Vec3 = [0, 1, 2].map((k) => p.at[k]! + side[k]! * x + up[k]! * y) as Vec3
    // Round the tube measured both ways from one line, so its painted feathers have no seam.
    return { position, skin: p.skin, surface: [surface, seed, 0, 0], uv: [along, (Math.PI - Math.abs(theta - Math.PI)) * p.radius, 0] }
  }, { wrap: true })
}

/**
 * Writes both legs and feet. `segments` round each tube; `toeRows` rings per
 * toe phalanx; `talons` adds the talons.
 */
export function writeLegs(writer: MeshWriter, segments: number, toeRows: number, talons: boolean, detail: 0 | 1 | 2): void {
  for (const side of SIDES) {
    const s = sideName(side)
    const mirror = (p: Vec3): Vec3 => [side * p[0], p[1], p[2]]
    const tibia = jointIndex(`tibia${s}`)
    const tarsus = jointIndex(`tarsus${s}`)
    const ankle = mirror(LEG.ankle)
    const ball = mirror(LEG.ball)
    const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
    writeThigh(writer, side, segments, detail)
    const leg: TubePoint[] = [0, 0.2, 0.45, 0.7, 0.9, 1].map((t) => ({
      at: lerp3(ankle, ball, t),
      // The stocking: a smooth, slender feathered tarsus, a little thicker at the top and flaring onto the toes.
      radius: 0.026 - 0.007 * t + (t > 0.85 ? 0.003 * (t - 0.85) / 0.15 : 0),
      skin: t < 0.1 ? [[tibia, 0.5 - t * 5], [tarsus, 0.5 + t * 5]] : [[tarsus, 1]],
    }))
    writeTube(writer, leg, segments, SURFACE.trouser, STOCKING_SEED, [0, 0, 1])
    for (const toe of TOES) {
      const heading = toe.heading * DEG
      const dir: Vec3 = [side * Math.sin(heading), 0, Math.cos(heading)]
      const points: TubePoint[] = []
      let at: Vec3 = [ball[0], ball[1], ball[2]]
      const joints = toe.segments.map((_, i) => jointIndex(`toe${s}${toe.index}_${i}`))
      const total = toe.segments.reduce((a, b) => a + b, 0)
      let done = 0
      toe.segments.forEach((length, i) => {
        for (let k = 0; k < toeRows; k++) {
          const t = k / toeRows
          const share = (done + t * length) / total
          // Thick fleshy toes with a knobbly pad under each joint, fused into one broad sole at the base, narrowing to the talon.
          const pad = 1 + 0.3 * Math.exp(-(((t - 0.12) / 0.16) ** 2))
          const sole = i === 0 ? 1 + 0.45 * Math.exp(-((t / 0.25) ** 2)) : 1
          const skin: Skin = i > 0 && t < 0.25 ? [[joints[i - 1]!, 0.5 - t * 2], [joints[i]!, 0.5 + t * 2]] : [[joints[i]!, 1]]
          points.push({ at: [at[0] + dir[0] * t * length, at[1], at[2] + dir[2] * t * length], radius: (0.0098 - 0.0034 * share) * pad * sole * (toe.index === 1 ? 1.08 : 1), skin })
        }
        at = [at[0] + dir[0] * length, at[1], at[2] + dir[2] * length]
        done += length
      })
      const last = joints[joints.length - 1]!
      points.push({ at, radius: 0.0058, skin: [[last, 1]] })
      writeTube(writer, points, Math.max(6, segments - 2), SURFACE.foot, toe.index / 4, [0, 1, 0], 0.8)
      if (talons) writeTalon(writer, at, dir, TALON[toe.index - 1]!, last, segments, detail === 2 ? 8 : 4)
    }
  }
}

/**
 * Rounded rufous-brown thigh feathers blending into the belly and ending just
 * below the ankle over the buff feathered tarsus (`writeLegs`).
 */
function writeThigh(writer: MeshWriter, side: Side, segments: number, detail: 0 | 1 | 2): void {
  const s = sideName(side)
  const root = jointIndex('root')
  const femur = jointIndex(`femur${s}`)
  const tibia = jointIndex(`tibia${s}`)
  const tarsus = jointIndex(`tarsus${s}`)
  const mirror = (p: Vec3): Vec3 => [side * p[0], p[1], p[2]]
  const ankle = mirror(LEG.ankle)
  const ball = mirror(LEG.ball)
  const down = normalize(sub(ball, ankle))
  const mid = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
  // A straight column from inside the belly down to just below the ankle: the knee sits inside the body, so the thigh never bends forward round it.
  // The thigh's top sits back under the belly, so from the side the front slopes back from the chest to the legs, with no bulge.
  const top: Vec3 = [ankle[0] * 0.35, -0.1, ankle[2] - 0.06]
  const end: Vec3 = [ankle[0] + down[0] * 0.025, ankle[1] + down[1] * 0.025, ankle[2] + down[2] * 0.025]
  const line: TubePoint[] = [
    { at: top, radius: 0.046, skin: [[root, 0.75], [femur, 0.25]] },
    { at: mid(top, ankle, 0.3), radius: 0.048, skin: [[root, 0.3], [femur, 0.4], [tibia, 0.3]] },
    { at: mid(top, ankle, 0.6), radius: 0.052, skin: [[femur, 0.2], [tibia, 0.8]] },
    { at: mid(top, ankle, 0.85), radius: 0.044, skin: [[tibia, 1]] },
    { at: ankle, radius: 0.04, skin: [[tibia, 0.6], [tarsus, 0.4]] },
    { at: end, radius: 0.03, skin: [[tarsus, 1]] },
  ]
  writeTube(writer, line, segments + 2, SURFACE.trouser, THIGH_SEED, [0, 0, 1])
  if (detail === 0) return
  // Rounded feathers lying flat on the thigh in overlapping rows from the belly down, large and soft; the last row hangs a little past the end as the fringe over the stocking.
  const rows = detail === 2 ? 9 : 3
  const along: number[] = [0]
  for (let i = 1; i < line.length; i++) along.push(along[i - 1]! + Math.hypot(...sub(line[i]!.at, line[i - 1]!.at)))
  const total = along[along.length - 1]!
  const sample = (d: number): { at: Vec3; radius: number; skin: Skin; dir: Vec3 } => {
    let i = 1
    while (i < line.length - 1 && along[i]! < d) i++
    const t = Math.min(1, Math.max(0, (d - along[i - 1]!) / (along[i]! - along[i - 1]!)))
    const a = line[i - 1]!
    const b = line[i]!
    return { at: mid(a.at, b.at, t), radius: a.radius + (b.radius - a.radius) * t, skin: t < 0.5 ? a.skin : b.skin, dir: normalize(sub(b.at, a.at)) }
  }
  for (let r = 0; r < rows; r++) {
    const d = total * (0.1 + (r / (rows - 1)) * 0.78)
    const p = sample(d)
    // The last row is slender and longer: the soft fringe the thigh lets fall over the buff stocking.
    const fringeRow = r === rows - 1 && detail === 2
    const length = detail === 2 ? (fringeRow ? 0.05 : 0.04 + 0.012 * (r / (rows - 1))) : 0.085
    const width = length * (fringeRow ? 0.4 : 0.78)
    const count = Math.max(5, Math.round((2 * Math.PI * p.radius) / (width * 0.62)))
    const e1 = normalize(cross(p.dir, [1, 0, 0]))
    const e2 = cross(p.dir, e1)
    for (let k = 0; k < count; k++) {
      const a = ((k + (r % 2) * 0.5) / count) * Math.PI * 2 + (hash01(r * 50 + k, side + 9) - 0.5) * 0.25
      const out: Vec3 = normalize([e1[0] * Math.cos(a) + e2[0] * Math.sin(a), e1[1] * Math.cos(a) + e2[1] * Math.sin(a), e1[2] * Math.cos(a) + e2[2] * Math.sin(a)])
      const rootAt: Vec3 = [0, 1, 2].map((i) => p.at[i]! + out[i]! * (p.radius - 0.004)) as Vec3
      // Lying close along the thigh and curving onto it, so no sky shows between feathers and the outline stays round.
      const axis = normalize([p.dir[0] + out[0] * 0.015, p.dir[1] + out[1] * 0.015, p.dir[2] + out[2] * 0.015])
      writeFeather(writer,
        { length: length * (0.88 + 0.24 * hash01(r * 50 + k, side + 21)), width, leadShare: 0.5, tip: fringeRow ? 'pointed' : 'round', tipStart: fringeRow ? 0.3 : 0.5, quill: 0.02, notch: 0, notchAt: 0.6, finger: 1, ragged: fringeRow ? 0.3 : 0.12 },
        { droop: length * 0.16, cup: length * 0.07, twist: (hash01(r * 50 + k, side + 33) - 0.5) * 0.2, sweep: 0, lean: 0 },
        { root: rootAt, axis, up: out, hand: 1, shadeAs: out },
        { surface: SURFACE.trouser, seed: hash01(r * 50 + k, side + 45) * 0.4, share: d / total, skin: p.skin },
        detail)
    }
  }
}

/** `aSurface` seed of the leg tubes: below 0.45 the rufous thigh, above it the buff tarsus stocking. */
const THIGH_SEED = 0.3
const STOCKING_SEED = 0.6

function writeTalon(writer: MeshWriter, base: Vec3, dir: Vec3, length: number, joint: number, segments: number, rows: number): void {
  // A heavy hook: it starts inside the toe's tip, as thick as the tip, runs on along the toe and curls down through about 135 degrees to a fine point.
  const sweep = 135 * DEG
  const bendRadius = length / sweep
  const side = normalize(cross(dir, [0, 1, 0]))
  const start: Vec3 = [base[0] - dir[0] * 0.004, base[1] + 0.0012, base[2] - dir[2] * 0.004]
  const points: TubePoint[] = []
  for (let r = 0; r <= rows; r++) {
    const t = r / rows
    const a = t * sweep
    const forward = Math.sin(a) * bendRadius
    const down = (1 - Math.cos(a)) * bendRadius
    points.push({ at: [start[0] + dir[0] * forward, start[1] - down, start[2] + dir[2] * forward], radius: 0.0057 * (1 - t) ** 0.85 + 0.0002, skin: [[joint, 1]] })
  }
  writeTube(writer, points, Math.max(5, segments - 3), SURFACE.talon, 0, side.map((c) => -c) as Vec3, 0.72)
}
