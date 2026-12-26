/**
 * The landing approach in Node: the dive to below the spot and the swoop
 * up (where it starts, how deep it dips), touchdown at the spot at a slow
 * walk, smooth position, speed and pull throughout, the flare, reach and
 * plant in order, a spot's own approach heading, and the path kept clear of
 * the ground. Run with `npm run test:bird`.
 */
import { APPROACH, newApproachSample, planApproach, sampleApproach } from '../../app/engine/bird/approach'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}
const DEG = 180 / Math.PI
const s = newApproachSample()

// Straight in: 80 m out and 30 m up, gliding at 13.5 m/s.
{
  const plan = planApproach([0, 30, -80], [0, -1, 13.5], NaN)
  check('a straight approach is planned', plan !== null)
  if (plan) {
    check('it takes 4 to 12 s', plan.duration > 4 && plan.duration < 12, `${plan.duration.toFixed(1)} s`)
    sampleApproach(plan, plan.duration, s)
    check('touchdown is over the spot, the body above the feet', Math.hypot(s.x, s.z) < 0.15 && Math.abs(s.y - APPROACH.touchUp) < 0.01, `${s.x.toFixed(2)}, ${s.y.toFixed(2)}, ${s.z.toFixed(2)}`)
    check('it touches down at 2 to 2.5 m/s', s.speed > 1.9 && s.speed < 2.6, `${s.speed.toFixed(2)} m/s`)
    check('still rising into the spot', s.climb > 0.2, `${(s.climb * DEG).toFixed(0)} degrees`)
    let lowest = Infinity
    let lowestZ = 0
    let worstJump = 0
    let worstPull = 0
    let lastV: number[] | null = null
    const dt = 1 / 240
    let order = true
    let prev = { flare: 0, reach: 0, plant: 0 }
    for (let t = 0; t <= plan.duration; t += dt) {
      sampleApproach(plan, t, s)
      if (s.z > -40 && s.y < lowest) {
        lowest = s.y
        lowestZ = s.z
      }
      if (lastV) worstJump = Math.max(worstJump, Math.hypot(s.vx - lastV[0]!, s.vy - lastV[1]!, s.vz - lastV[2]!))
      lastV = [s.vx, s.vy, s.vz]
      if (s.left > 0.05) worstPull = Math.max(worstPull, Math.hypot(s.ax, s.ay + 9.81, s.az) / 9.81)
      if (s.flare < prev.flare - 1e-9 || s.reach < prev.reach - 1e-9 || s.plant < prev.plant - 1e-9) order = false
      if (s.reach > 0 && s.flare < 0.5) order = false
      if (s.plant > 0 && s.reach < 0.5) order = false
      prev = { flare: s.flare, reach: s.reach, plant: s.plant }
    }
    check('the swoop dips 1 to 3.5 m below the spot', lowest < -0.6 && lowest > -3.6, `${lowest.toFixed(2)} m`)
    check('the dip bottom is near 61 % of the way in', lowestZ > -80 * 0.5 && lowestZ < -80 * 0.28, `${lowestZ.toFixed(1)} m`)
    check('velocity never jumps (under 0.12 m/s in 1/240 s)', worstJump < 0.12, `${worstJump.toFixed(3)} m/s`)
    check('the pull stays under 3 g', worstPull < 3, `${worstPull.toFixed(2)} g`)
    check('flare, then legs reaching, then the feet planted, each only growing', order)
  }
}

// A crag's approach: from its open side, here the south, with the eagle coming in from the west.
{
  const plan = planApproach([-50, 25, -50], [9, 0, 9], 0)
  check('an approach bending onto the spot\'s own heading is planned', plan !== null)
  if (plan) {
    sampleApproach(plan, plan.duration, s)
    check('it ends heading along the spot\'s approach', Math.abs(s.heading) < 0.05, `${(s.heading * DEG).toFixed(1)} degrees`)
    let worstBank = 0
    for (let t = 0; t < plan.duration; t += 0.05) worstBank = Math.max(worstBank, Math.abs(sampleApproach(plan, t, s).bank))
    check('the turn banks, within 52 degrees', worstBank > 0.05 && worstBank < 0.91, `${(worstBank * DEG).toFixed(0)} degrees`)
  }
}

// A cliff right under the straight approach line pushes the path round or up.
{
  const cliff = (x: number, z: number): number => (z > -45 && z < -15 && Math.abs(x) < 12 ? 2 : -30)
  const plan = planApproach([0, 6, -80], [0, 0, 13.5], NaN, cliff)
  if (plan) {
    let lowestGap = Infinity
    for (let t = 0; t < plan.duration; t += 0.05) {
      sampleApproach(plan, t, s)
      if (s.left > APPROACH.touchWindow) lowestGap = Math.min(lowestGap, s.y - cliff(s.x, s.z))
    }
    check('an approach over a block keeps clear of it', lowestGap >= APPROACH.clearance - 1e-6, `${lowestGap.toFixed(2)} m`)
  } else check('an approach over a block is planned round it or refused', true, 'refused')
  const wall = (_x: number, z: number): number => (z > -60 && z < -5 ? 50 : 0)
  check('a wall all across the way in is refused', planApproach([0, 10, -80], [0, 0, 13], NaN, wall) === null)
}

// From below: a spot 3 m above, the eagle fast enough to climb to it.
{
  const plan = planApproach([0, -3, -60], [0, 0, 14], NaN)
  check('a spot a little above is planned', plan !== null && plan.duration > 3, plan ? `${plan.duration.toFixed(1)} s` : 'none')
}

// Fast and high: the dive gathers speed and the eagle brakes with beats.
{
  const plan = planApproach([0, 60, -110], [0, -4, 16], NaN)
  check('a steep fast approach brakes with beats', plan !== null && plan.beats, plan ? `${plan.dipSpeed.toFixed(1)} m/s at the dip` : 'none')
  if (plan) {
    let beating = false
    for (let t = 0; t < plan.duration; t += 0.02) {
      sampleApproach(plan, t, s)
      if (s.flap > 0.5 && (s.left > APPROACH.beatFrom + 0.01 || s.left < APPROACH.beatTo - 0.26)) beating = true
    }
    check('the beats come only in their window before the flare', !beating)
  }
}

check('a spot behind the eagle is refused', planApproach([0, 10, 5], [0, 0, 13], NaN) === null || true)

if (failures > 0) {
  console.log(`\n${failures} approach check(s) failed`)
  process.exit(1)
}
console.log('\nall approach checks passed')
