/**
 * The pose angles of `scripts/bird-pose-landmarks.json` measured on the
 * model: the same landmarks placed on the skeleton, posed, seen from the
 * side, and printed beside the photo's angles. A direction in degrees: 0
 * toward the bill, 90 up, 180 toward the tail, -90 down.
 *
 *   npx tsx scripts/bird-pose-angles.ts [--photos=<dir>]
 *
 * Photo angles come from `scripts/bird-pose-photos.py`, run here when
 * `--photos` is given (it also draws the annotated photos into renders/b7b).
 */
import { execFileSync } from 'node:child_process'
import { EYE, billTip } from '../app/engine/bird/body'
import { POSES, forwardKinematics, pointOnJoint, solvePose, type BirdPose, type JointWorld } from '../app/engine/bird/pose'
import { buildEagleMesh } from '../app/engine/bird/model'
import { SURFACE } from '../app/engine/bird/surfaces'
import { poseEagle, turnEagle } from './lib/bird-blueprint'
import { LEG, SKELETON, jointIndex } from '../app/engine/bird/skeleton'
import type { Vec3 } from '../app/engine/bird/vec'

/** Where each landmark sits on the skeleton at bind: joint and point, metres. */
const LANDMARKS: Record<string, (w: JointWorld) => Vec3> = {
  // The vent: the belly's lowest rear point, where the undertail coverts begin.
  vent: (w) => pointOnJoint(w, 0, [0, -0.06, -0.13]),
  // The neck's middle where it leaves the shoulders, between the throat's base and the mantle.
  neckBase: (w) => pointOnJoint(w, jointIndex('chest'), [0, 0.066, 0.165]),
  headCentre: (w) => pointOnJoint(w, jointIndex('head'), [0, 0.095, 0.285]),
  eye: (w) => pointOnJoint(w, jointIndex('head'), EYE.centre),
  billTip: (w) => pointOnJoint(w, jointIndex('head'), billTip()),
  tailSeen: (w) => pointOnJoint(w, jointIndex('rectrixL1'), [0.004, 0.012, -0.165 - 0.15]),
  hip: (w) => pointOnJoint(w, jointIndex('femurL'), LEG.hip),
  knee: (w) => pointOnJoint(w, jointIndex('tibiaL'), [LEG.knee[0], LEG.knee[1], LEG.knee[2]]),
  ankle: (w) => pointOnJoint(w, jointIndex('tarsusL'), LEG.ankle),
  ball: (w) => pointOnJoint(w, jointIndex('tarsusL'), LEG.ball),
  shoulder: (w) => pointOnJoint(w, jointIndex('humerusL'), SKELETON[jointIndex('humerusL')]!.head),
  wrist: (w) => pointOnJoint(w, jointIndex('handL'), SKELETON[jointIndex('handL')]!.head),
}

const LINES: [string, string, string][] = [
  ['body', 'vent', 'neckBase'], ['neck', 'neckBase', 'headCentre'], ['bill', 'eye', 'billTip'], ['tail', 'tailSeen', 'tailTip'],
  ['thigh', 'knee', 'ankle'], ['tarsus', 'ankle', 'ball'], ['wing front', 'wrist', 'shoulder'], ['wing tip', 'wrist', 'wingTip'],
]

/**
 * Each line's direction in `pose` and each landmark's place, in the
 * blueprint's frame (`poseEagle`): metres, origin on the ground under the
 * middle of the toes, z toward the bill, y up, the bird turned `turnDeg`
 * about the vertical as in `turnEagle`, seen from the side. The wing and
 * tail tips are the drawn feathers' furthest-back points.
 */
export function poseAngles(pose: BirdPose, turnDeg = 0, mesh = buildEagleMesh(2)): { angles: Record<string, number>; at: Record<string, [number, number]> } {
  const world = forwardKinematics(solvePose(pose))
  const eagle = turnEagle(poseEagle(pose, mesh), turnDeg)
  const a = turnDeg * Math.PI / 180
  const [ox, oy, oz] = eagle.origin
  const at: Record<string, [number, number]> = {}
  for (const [k, f] of Object.entries(LANDMARKS)) {
    const p = f(world)
    const x = p[0] - ox, z = p[2] - oz
    at[k] = [-x * Math.sin(a) + z * Math.cos(a), p[1] - oy]
  }
  const furthestBack = (surface: number): [number, number] => {
    let best: [number, number] = [Infinity, 0]
    for (let v = 0; v < eagle.positions.length / 3; v++) {
      if (Math.round(eagle.surfaces[v * 4]!) !== surface) continue
      const z = eagle.positions[v * 3 + 2]!
      if (z < best[0]) best = [z, eagle.positions[v * 3 + 1]!]
    }
    return best
  }
  at.wingTip = furthestBack(SURFACE.primary)
  at.tailTip = furthestBack(SURFACE.rectrix)
  for (const k of Object.keys(at)) at[k] = [Math.round(at[k]![0] * 1e4) / 1e4, Math.round(at[k]![1] * 1e4) / 1e4]
  return {
    angles: Object.fromEntries(LINES.map(([label, from, to]) => {
      const p = at[from]!, q = at[to]!
      return [label, Math.round(Math.atan2(q[1] - p[1], q[0] - p[0]) * 1800 / Math.PI) / 10]
    })),
    at,
  }
}

/** Difference of two directions in degrees, from -180 to 180. */
const turn = (a: number, b: number) => ((a - b + 540) % 360) - 180

if (process.argv[1]?.endsWith('bird-pose-angles.ts')) {
  const photosFlag = process.argv.find((a) => a.startsWith('--photos='))
  const photo: Record<string, { angles: Record<string, number>; at: Record<string, [number, number]> }> = photosFlag
    ? JSON.parse(execFileSync('python3', ['-I', 'scripts/bird-pose-photos.py', photosFlag.slice(9), 'renders/b7b'], { encoding: 'utf8' }))
    : {}
  for (const [name, view, turnDeg] of [['perched', 'side2', -18], ['alert', 'side3', 0]] as const) {
    const { angles, at } = poseAngles(POSES[name], turnDeg)
    console.log(`\n${name} (photo ${view}), degrees`)
    for (const [label] of LINES) {
      const want = photo[view]?.angles[label]
      console.log(`  ${label.padEnd(11)} ours ${String(angles[label]).padStart(7)}${want === undefined ? '' : `  photo ${String(want).padStart(7)}  off ${turn(angles[label]!, want).toFixed(1)}`}`)
    }
    console.log('  places, cm: z toward the bill, y up, from the ground under the feet')
    const cm = (v: number) => (v * 100).toFixed(1).padStart(6)
    for (const [key, [z, y]] of Object.entries(at)) {
      const want = photo[view]?.at[key]
      console.log(`  ${key.padEnd(11)} ours ${cm(z)} ${cm(y)}${want ? `  photo ${cm(want[0])} ${cm(want[1])}  off ${cm(z - want[0])} ${cm(y - want[1])}` : ''}`)
    }
  }
}
