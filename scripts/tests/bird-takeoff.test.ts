/**
 * The take-off in Node: a drop from a high place toward its open side, a
 * run with steps, a bound and hard beats on flat ground, a spring up on a
 * moving train that adds only the speed it lacks; smooth paths with no jump
 * in place or speed, flying speed at the end, and clear of the ground.
 * Run with `npm run test:bird`.
 */
import { TAKEOFF, newTakeoffSample, planTakeoff, sampleTakeoff, type TakeoffPlan } from '../../app/engine/bird/takeoff'
import type { FrameFloor } from '../../app/engine/bird/approach'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}
const s = newTakeoffSample()

function fly(plan: TakeoffPlan, floor: FrameFloor): { jump: number; speedJump: number; lowest: number; beats: number; endSpeed: number; airborneAt: number } {
  const dt = 1 / 240
  let jump = 0
  let speedJump = 0
  let lowest = Infinity
  let beats = 0
  let last = { x: NaN, y: 0, z: 0, vx: 0, vy: 0, vz: 0, phase: 0 }
  for (let t = 0; t <= plan.duration + 1e-9; t += dt) {
    sampleTakeoff(plan, t, s)
    if (!Number.isNaN(last.x)) {
      jump = Math.max(jump, Math.hypot(s.x - last.x, s.y - last.y, s.z - last.z) - Math.hypot(last.vx, last.vy, last.vz) * dt)
      speedJump = Math.max(speedJump, Math.hypot(s.vx - last.vx, s.vy - last.vy, s.vz - last.vz))
      if (s.flap > 0.5 && s.flapPhase < last.phase) beats++
    }
    if (t > plan.push + 0.5) lowest = Math.min(lowest, s.y - floor(s.x, s.z))
    last = { x: s.x, y: s.y, z: s.z, vx: s.vx, vy: s.vy, vz: s.vz, phase: s.flapPhase }
  }
  return { jump, speedJump, lowest, beats, endSpeed: s.speed, airborneAt: plan.push }
}

// A crag top: the ground falls 40 m to the south (-Z), and rises behind.
{
  const crag: FrameFloor = (_x, z) => (z < -1.5 ? -40 : z * 0.2)
  const plan = planTakeoff([0, 0, 0], 0, crag, false)
  check('from a crag top it drops off', plan.kind === 'drop', plan.kind)
  check('toward the open side, turning round', Math.cos(plan.heading) < -0.5, `${(plan.heading * 180 / Math.PI).toFixed(0)} degrees`)
  const r = fly(plan, crag)
  check('no jump in place (under 5 mm a frame beyond the motion)', r.jump < 0.005, `${(r.jump * 1000).toFixed(1)} mm`)
  check('no jump in speed (under 0.15 m/s a frame)', r.speedJump < 0.15, `${r.speedJump.toFixed(3)} m/s`)
  check('reaches flying speed, 11 to 13 m/s', r.endSpeed > 11 && r.endSpeed < 13, `${r.endSpeed.toFixed(1)} m/s`)
  check('clear of the cliff', r.lowest > TAKEOFF.clearance - 1e-6, `${r.lowest.toFixed(1)} m`)
  check('with a couple of beats', r.beats >= 1 && r.beats <= 3, `${r.beats}`)
}

// Flat meadow: a run.
{
  const meadow: FrameFloor = () => 0
  const plan = planTakeoff([0, 0, 0], 0.5, meadow, false)
  check('on flat ground it runs out', plan.kind === 'run' && plan.heading === 0.5)
  const r = fly(plan, meadow)
  check('steps, then leaves the ground after about a second', plan.push > 0.7 && plan.push < 1.2, `${plan.push.toFixed(2)} s`)
  check('no jump in place', r.jump < 0.005, `${(r.jump * 1000).toFixed(1)} mm`)
  check('no jump in speed (under 0.2 m/s a frame)', r.speedJump < 0.2, `${r.speedJump.toFixed(3)} m/s`)
  check('hard beats, 5 to 9 of them', r.beats >= 5 && r.beats <= 9, `${r.beats}`)
  check('reaches 10 to 11 m/s climbing', r.endSpeed > 10 && r.endSpeed < 11.5 && s.climb > 0.1, `${r.endSpeed.toFixed(1)} m/s`)
  let steps = 0
  let lastFoot = -1
  for (let t = 0; t < plan.push; t += 1 / 240) {
    sampleTakeoff(plan, t, s)
    if (s.stepFoot >= 0 && s.stepFoot !== lastFoot) steps++
    lastFoot = s.stepFoot
  }
  check('two or three steps before the bound', steps >= 2 && steps <= 3, `${steps}`)
}

// A slope rising steeply ahead: the run turns to the open side.
{
  const slope: FrameFloor = (_x, z) => Math.max(0, z) * 0.5
  const plan = planTakeoff([0, 0, 0], 0, slope, false)
  check('with a slope rising ahead it runs out another way', plan.heading !== 0, `${(plan.heading * 180 / Math.PI).toFixed(0)} degrees`)
  check('and clears the ground', fly(plan, slope).lowest > TAKEOFF.clearance - 1e-6)
}

// On a train roof running at 15 m/s: a spring with beats that keeps the train's speed.
{
  const roof: FrameFloor = () => -3.6
  const plan = planTakeoff([0, 0, 0], 0, roof, true, 15)
  check('on a moving train it springs off', plan.kind === 'carrier')
  const r = fly(plan, roof)
  check('it adds only a little speed to the train\'s', r.endSpeed < 7, `${r.endSpeed.toFixed(1)} m/s relative`)
  check('no jump in place', r.jump < 0.005)
  const still = planTakeoff([0, 0, 0], 0, roof, true, 0)
  check('on a stopped train it climbs out to flying speed', fly(still, roof).endSpeed > 10, `${s.speed.toFixed(1)} m/s`)
}

if (failures > 0) {
  console.log(`\n${failures} take-off check(s) failed`)
  process.exit(1)
}
console.log('\nall take-off checks passed')
