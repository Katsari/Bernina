/**
 * The wing's flight feathers stay under the covert shell over the arm
 * through gliding, soaring, a full wingbeat and the landing poses, at the
 * near and follow-distance levels: no card's root stands out as a comb of
 * spikes, no tertial as a triangle at the wing's root. Folded poses are not
 * measured, as the folded primaries lie over the coverts there by design.
 * Run with `npm run test:bird`.
 */
import { strokeWing } from '../../app/engine/bird/animator'
import { POSES, clonePose, type BirdPose } from '../../app/engine/bird/pose'
import { PlumageCheck } from '../lib/plumage-check'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const NAMES: Record<number, string> = { 1: 'primary', 2: 'secondary', 3: 'tertial' }
/** Metres a card may stand out: flat poses and the downstroke, and the take-off, landing and upstroke, where the hand folds over the outer secondaries. */
const TIGHT = 0.0035
const LOOSE = 0.012

const poses: [string, BirdPose, number][] = []
for (const name of ['glide', 'soar', 'lookDown', 'flapping', 'preLand'] as const) poses.push([name, POSES[name], TIGHT])
for (const name of ['takeOff', 'landing'] as const) poses.push([name, POSES[name], LOOSE])
for (let k = 0; k < 8; k++) {
  const pose = clonePose(POSES.glide)
  strokeWing(k / 8, pose.wingL)
  strokeWing(k / 8, pose.wingR)
  poses.push([`wingbeat at ${(k / 8).toFixed(3)}`, pose, k / 8 <= 0.5 ? TIGHT : LOOSE])
}

for (const detail of [2, 1] as const) {
  const plumage = new PlumageCheck(detail)
  for (const [name, pose, limit] of poses) {
    const poke = plumage.measure(pose)
    check(`level ${2 - detail} ${name}: flight feathers under the covert shell (out under ${(limit * 1000).toFixed(1)} mm)`, poke.depth < limit, poke.depth > 0 ? `${(poke.depth * 1000).toFixed(1)} mm, ${NAMES[poke.surface] ?? poke.surface} at ${poke.along.toFixed(2)} along` : 'none out')
  }
}

if (failures > 0) {
  console.log(`\n${failures} plumage check(s) failed`)
  process.exit(1)
}
console.log('\nall plumage checks passed')
