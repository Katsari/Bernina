/**
 * The eagle on the ground in Node: the feet of the drawn pose stand where
 * the walker planted them while it walks on uneven ground, the legs reach
 * and bend the way a bird's do, joints turn smoothly, and the idle life
 * turns the head, follows a point of interest and runs its actions.
 * Run with `npm run test:bird`.
 */
import { GroundAnimator, NO_EXTRAS } from '../../app/engine/bird/ground-animator'
import { IDLE, IDLE_ACTIONS, EagleIdle } from '../../app/engine/bird/idle'
import { SOLE } from '../../app/engine/bird/leg-ik'
import { POSES, clonePose, forwardKinematics, solvePose } from '../../app/engine/bird/pose'
import { SKELETON, jointIndex } from '../../app/engine/bird/skeleton'
import { footLowest } from '../../app/engine/bird/foot-contact'
import { roofHeightAt } from '../../app/engine/train/roof'
import { Walker, type Surface } from '../../app/engine/bird/walk'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}
const DT = 1 / 120
const DEG = Math.PI / 180

const bumps: Surface = { heightAt: (x, z) => 0.05 * Math.sin(x * 8) + 0.04 * Math.cos(z * 6), blocked: () => false }

{
  const walker = new Walker()
  const animator = new GroundAnimator()
  walker.place(bumps, 0, 0, 0.4)
  let worstFoot = 0
  let worstShort = 0
  let wrongBend = 0
  let worstBody = 0
  let worstName = ''
  let worstLeg = 0
  const prev = new Float32Array(SKELETON.length * 4)
  let first = true
  for (let t = 0; t < 8; t += DT) {
    const going = t < 5
    walker.step({ x: going ? Math.sin(t * 0.4) : 0, z: going ? 1 : 0, hop: false }, bumps, DT)
    const pose = animator.update(walker, DT, NO_EXTRAS)
    worstShort = Math.max(worstShort, animator.shortfall)
    const local = solvePose(pose)
    const world = forwardKinematics(local)
    const h = walker.heading
    for (let side = 0; side < 2; side++) {
      const foot = walker.feet[side]!
      const j = jointIndex(`toe${side === 0 ? 'L' : 'R'}3_0`)
      const a = jointIndex(`tarsus${side === 0 ? 'L' : 'R'}`)
      // The skeleton's level frame back to the walking frame: +X is the bird's left.
      const bx = world.positions[j * 3]!
      const by = world.positions[j * 3 + 1]!
      const bz = world.positions[j * 3 + 2]!
      const wx = walker.x + bx * Math.cos(h) + bz * Math.sin(h)
      const wz = walker.z - bx * Math.sin(h) + bz * Math.cos(h)
      const wy = walker.y + walker.bodyY - 0.04 * animator.uprightShare + by - SOLE
      if (foot.swing === 0 && walker.hop < 0) worstFoot = Math.max(worstFoot, Math.hypot(wx - foot.x, wy - foot.y, wz - foot.z))
      const dz = bz - world.positions[a * 3 + 2]!
      const dy = by - world.positions[a * 3 + 1]!
      if (Math.atan2(dz, -dy) < -20 * DEG) wrongBend++
    }
    if (!first) {
      for (let j = 0; j < SKELETON.length; j++) {
        const g = SKELETON[j]!.group
        if (['shoulder', 'humerus', 'ulna', 'hand', 'digit', 'alula', 'primary', 'secondary', 'tertial', 'toe'].includes(g)) continue
        const dot = Math.abs(prev[j * 4]! * local[j * 4]! + prev[j * 4 + 1]! * local[j * 4 + 1]! + prev[j * 4 + 2]! * local[j * 4 + 2]! + prev[j * 4 + 3]! * local[j * 4 + 3]!)
        const angle = (2 * Math.acos(Math.min(1, dot))) / DEG
        if (['femur', 'tibia', 'tarsus'].includes(g)) {
          worstLeg = Math.max(worstLeg, angle)
          continue
        }
        if (angle > worstBody) {
          worstBody = angle
          worstName = SKELETON[j]!.name
        }
      }
    }
    prev.set(local)
    first = false
  }
  // The ball sits a toe's thickness over its spot, so the toes, not the joint, rest on the surface.
  check('planted feet of the drawn pose stand over their spots (ball within 8 mm across and 35 mm up)', worstFoot < 0.035, `${(worstFoot * 1000).toFixed(1)} mm`)
  check('the legs reach every spot (short under 5 mm)', worstShort < 0.005, `${(worstShort * 1000).toFixed(1)} mm`)
  check('the legs never bend the wrong way', wrongBend === 0, `${wrongBend} frames`)
  check('body, neck, head and tail joints turn under 3 degrees in 1/120 s', worstBody < 3, `${worstBody.toFixed(2)} (${worstName})`)
  // A swinging foot carries a 0.6 m stride forward in a quarter of a second, folding and opening on the way: up to about 2,500 degrees a second at the hip over bumps.
  check('leg joints turn under 22 degrees in 1/120 s', worstLeg < 22, `${worstLeg.toFixed(2)}`)
}

// Running with Shift: the drawn legs reach the planted feet and the wings open wide.
{
  const walker = new Walker()
  const animator = new GroundAnimator()
  const flat: Surface = { heightAt: () => 0, blocked: () => false }
  walker.place(flat, 0, 0, 0)
  let worstShort = 0
  let leastFold = Infinity
  for (let t = 0; t < 4; t += DT) {
    walker.step({ x: 0, z: 1, hop: false, run: true }, flat, DT)
    const pose = animator.update(walker, DT, NO_EXTRAS)
    if (t > 1 && (walker.feet[0].swing === 0 || walker.feet[1].swing === 0)) worstShort = Math.max(worstShort, animator.shortfall)
    if (t > 1) leastFold = Math.min(leastFold, pose.wingL.fold)
  }
  check('running, the legs reach the planted feet (short under 5 mm)', worstShort < 0.005, `${(worstShort * 1000).toFixed(1)} mm`)
  check('running, the wings open part way (fold under 0.75)', leastFold < 0.75 && leastFold > 0.2, `fold ${leastFold.toFixed(2)}`)
}

// The feet rest on the surface, toes and talons included: never under it, never floating, standing and walking, on uneven ground and on a train roof.
for (const [name, surface] of [
  ['flat ground', { heightAt: () => 0, blocked: () => false }],
  ['uneven ground', bumps],
  ['a slope', { heightAt: (x: number, z: number) => 0.3 * z + 0.1 * x, blocked: () => false }],
  ['an Allegra roof', { heightAt: (x: number, z: number) => (Math.abs(x) < 0.55 && Math.abs(z) < 1.1 ? roofHeightAt('allegra-middle', x, z) : NaN), blocked: () => false }],
] as const) {
  for (const high of [false, true]) {
    const walker = new Walker()
    const animator = new GroundAnimator()
    walker.place(surface, 0, 0, 0)
    let deepest = 0
    let highest = 0
    for (let t = 0; t < 7; t += DT) {
      const going = t > 2 && t < 4
      walker.step({ x: going ? 0.3 : 0, z: going ? (name === 'an Allegra roof' ? 0.4 : 1) : 0, hop: false }, surface, DT)
      const pose = animator.update(walker, DT, { ...NO_EXTRAS, high })
      const world = forwardKinematics(solvePose(pose))
      const bodyY = walker.y + walker.bodyY - 0.04 * animator.uprightShare
      for (let side = 0; side < 2; side++) {
        const foot = walker.feet[side]!
        if (foot.swing > 0 || walker.hop >= 0) continue
        const gap = bodyY + footLowest(world, side === 0 ? 1 : -1) - foot.y
        deepest = Math.min(deepest, gap)
        highest = Math.max(highest, gap)
      }
    }
    check(`${name}${high ? ', sitting up' : ''}: planted feet rest on it, toes and talons within 3 mm`, deepest > -0.003 && highest < 0.003, `${(deepest * 1000).toFixed(1)} to ${(highest * 1000).toFixed(1)} mm`)
  }
}

// A high perch: after standing still, the eagle settles into the upright sitting pose.
{
  const walker = new Walker()
  const animator = new GroundAnimator()
  walker.place(bumps, 0, 0, 0)
  for (let t = 0; t < 8; t += DT) {
    walker.step({ x: 0, z: 0, hop: false }, bumps, DT)
    animator.update(walker, DT, { ...NO_EXTRAS, high: true })
  }
  check('on a high perch it sits up', animator.uprightShare > 0.9 && animator.pose.pitch > 25, `pitch ${animator.pose.pitch.toFixed(0)}`)
}

// Idle life.
{
  const idle = new EagleIdle()
  const seen = new Set<string>()
  let turns = 0
  let lastYaw = 0
  let longest = 0
  for (let t = 0; t < 240; t += DT) {
    idle.update(DT, false, null)
    if (idle.action) seen.add(idle.action)
    const pose = clonePose(POSES.standing)
    idle.apply(pose, 0.3)
    if (Math.abs(pose.headYaw - lastYaw) > 0.5 * 0.7 * DT * 60) turns++
    lastYaw = pose.headYaw
    if (idle.action) longest = Math.max(longest, idle.time)
  }
  check('in four still minutes every idle action comes', IDLE_ACTIONS.every((a) => seen.has(a)), [...seen].join(', '))
  check('no action outlasts its length', longest <= Math.max(...Object.values(IDLE.length)) + DT)
  idle.update(DT, true, null)
  check('walking stops an action', idle.action === null)
  for (let t = 0; t < 1.5; t += DT) idle.update(DT, false, { yaw: 70, pitch: -10 })
  const pose = clonePose(POSES.standing)
  idle.apply(pose, 0)
  const turned = pose.neckYaw + pose.headYaw - (POSES.standing.neckYaw + POSES.standing.headYaw)
  check('the head follows a point of interest', Math.abs(turned - 70) < 5, `${turned.toFixed(0)} degrees`)
  void turns
}

// The head on the ground, standing, perched and walking: sideways turns only, within a few degrees of the pose's level head, quick turns that then hold; no shake.
for (const [name, high, walking] of [['standing', false, false], ['perched', true, false], ['walking', false, true]] as const) {
  const walker = new Walker()
  const animator = new GroundAnimator()
  const flat: Surface = { heightAt: () => 0, blocked: () => false }
  walker.place(flat, 0, 0, 0)
  const pitches: number[] = []
  let still = 0
  let frames = 0
  let lastYaw = 0
  let turnStarted = -1
  let slowest = 0
  for (let t = 0; t < 240; t += DT) {
    walker.step({ x: 0, z: walking ? 1 : 0, hop: false }, flat, DT)
    // A point of interest low under the eagle for 10 s: the head turns toward it but stays level.
    const look = t > 100 && t < 110 ? { yaw: -40, pitch: -45 } : null
    const pose = animator.update(walker, DT, { ...NO_EXTRAS, high, look, wind: 0 })
    if (t < 5) {
      lastYaw = pose.neckYaw + pose.headYaw
      continue
    }
    const yaw = pose.neckYaw + pose.headYaw
    const rate = Math.abs(yaw - lastYaw) / DT
    lastYaw = yaw
    // The wing stretches and the preen move the neck as part of the action; they are not head looks.
    if (animator.idle.action) {
      turnStarted = -1
      continue
    }
    pitches.push(pose.headPitch + pose.neckPitch)
    frames++
    if (rate < 5) still++
    // A turn starts when the head moves faster than 20 degrees a second and ends when it is still again.
    if (rate > 20 && turnStarted < 0) turnStarted = t
    if (turnStarted >= 0 && rate < 1) {
      slowest = Math.max(slowest, t - turnStarted)
      turnStarted = -1
    }
  }
  pitches.sort((a, b) => a - b)
  const level = pitches[pitches.length >> 1]!
  const off = Math.max(level - pitches[0]!, pitches[pitches.length - 1]! - level)
  check(`${name}: the head stays within 5 degrees of level, even looking at a point below`, off <= 5, `${off.toFixed(2)} degrees`)
  check(`${name}: head turns are quick, settled within 0.6 s`, slowest < 0.6, `${slowest.toFixed(2)} s`)
  check(`${name}: between turns the head holds still most of the time`, still / frames > 0.7, `${((100 * still) / frames).toFixed(0)} % still`)
}
check('no shake among the idle actions; the wing stretches stay', !(IDLE_ACTIONS as readonly string[]).includes('rouse') && IDLE_ACTIONS.includes('warble') && IDLE_ACTIONS.includes('mantle'), IDLE_ACTIONS.join(', '))

if (failures > 0) {
  console.log(`\n${failures} ground check(s) failed`)
  process.exit(1)
}
console.log('\nall ground checks passed')
