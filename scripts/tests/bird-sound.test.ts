/**
 * The eagle's sound rules in Node: a whoosh on every downstroke at the
 * beat's own rate and phase, wind rising and brightening with speed, and
 * rare short whistled calls. Run with `npm run test:bird`.
 */
import { EagleCall, CALL_POSE } from '../../app/engine/bird/call'
import { POSES, clonePose } from '../../app/engine/bird/pose'
import { BEAT_SOUND_PHASE, CALL_EVERY, LIFT_ENTER, beatTimes, callShape, flutterLevel, liftLevel, nextCallGap, passHertz, rumbleLevel, windLevel } from '../../app/engine/bird/sound'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const out: number[] = []
beatTimes(0, 2.5, 1, out)
check('at 2.5 beats a second, a whoosh every 0.4 s', out.length === 3 && Math.abs(out[1]! - out[0]! - 0.4) < 1e-9, out.map((t) => t.toFixed(3)).join(', '))
check('the first falls at the downstroke\'s phase', Math.abs(out[0]! - BEAT_SOUND_PHASE / 2.5) < 1e-9)
beatTimes(0.5, 2.2, 0.13, out)
check('none when no downstroke comes within the window', out.length === 0)
beatTimes(0.9, 2, 0.2, out)
check('one just after the stroke wraps', out.length === 1 && Math.abs(out[0]! - (0.1 + BEAT_SOUND_PHASE) / 2) < 1e-9, out.join(', '))

const slow = windLevel(10)
const glide = windLevel(14)
const stoop = windLevel(70)
check('wind follows the plan: 0.15 at 10 m/s, 0.3 at 13.5, 0.45 at 19, 0.7 at 40, 1 at 75', [[10, 0.15], [13.5, 0.3], [19, 0.45], [40, 0.7], [75, 1]].every(([v, g]) => Math.abs(windLevel(v!).gain - g!) < 1e-9), `${slow.gain.toFixed(3)}, ${glide.gain.toFixed(3)}, ${stoop.gain.toFixed(3)}`)
let rising = true
for (let v = 4; v < 80; v += 0.5) if (windLevel(v + 0.5).gain < windLevel(v).gain - 1e-9) rising = false
check('and never falls as the eagle speeds up', rising)
check('the rumble is loud close over a surface and gone past 14 m', rumbleLevel(1, 40) > 0.95 && rumbleLevel(14, 40) === 0 && rumbleLevel(3, 25) > rumbleLevel(6, 25))
check('the rumble keeps growing with speed past a glide, never over 1', rumbleLevel(2, 35) > rumbleLevel(2, 25) && rumbleLevel(2, 25) > rumbleLevel(2, 15) && rumbleLevel(1, 80) <= 1)
check('feathers flutter only fast and folded', flutterLevel(30, 1) === 0 && flutterLevel(60, 1) > 0.9 && flutterLevel(60, 0.2) === 0)
check('a pass whoosh rises with speed and spreads 6 % at most', passHertz(30, 0.5) > passHertz(15, 0.5) && Math.abs(passHertz(20, 1) / passHertz(20, 0.5) - 1.06) < 1e-9)
check('and brighter as it speeds up', stoop.hertz > glide.hertz && glide.hertz > slow.hertz)
check('lift cue is silent below 0.5 m/s and rises cleanly in rising air', liftLevel(0.2).gain === 0 && liftLevel(LIFT_ENTER).gain > 0 && liftLevel(2.5).gain === 1 && liftLevel(2.5).hertz > liftLevel(1).hertz)

let shortest = Infinity
let longest = 0
for (let k = 0; k < 100; k++) {
  const gap = nextCallGap(k / 100)
  shortest = Math.min(shortest, gap)
  longest = Math.max(longest, gap)
}
check('calls are rare: 45 s to 150 s apart', shortest >= CALL_EVERY[0] && longest <= CALL_EVERY[1])
const call = callShape(0.5)
check('a call is a few short high notes falling in pitch', call.notes >= 2 && call.notes <= 5 && call.length < 0.2 && call.high > call.low && call.low > 1500 && call.high < 3500, JSON.stringify(call))

// The call: on demand, the head lifts and the beak opens on each note, then all settles back.
{
  const call = new EagleCall()
  call.call()
  check('a call counts up for the sound', call.count === 1)
  let widest = 0
  let lift = 0
  let opens = 0
  let wasOpen = false
  for (let t = 0; t < call.length + 0.2; t += 1 / 120) {
    call.update(1 / 120, false)
    const pose = clonePose(POSES.standing)
    call.apply(pose)
    widest = Math.max(widest, pose.beak)
    lift = Math.max(lift, pose.headPitch - POSES.standing.headPitch)
    const open = pose.beak > CALL_POSE.beak * 0.5
    if (open && !wasOpen) opens++
    wasOpen = open
  }
  check('the beak opens wide on the notes', widest > 18 && widest <= CALL_POSE.beak + 1e-9, `${widest.toFixed(1)} degrees`)
  check('it opens once a note', opens >= 2 && opens <= 5, `${opens}`)
  check('the head lifts for it', lift > 15, `${lift.toFixed(0)} degrees`)
  const after = clonePose(POSES.standing)
  call.apply(after)
  check('and all settles back after', after.beak === 0 && after.headPitch === POSES.standing.headPitch)
  const quiet = new EagleCall()
  for (let t = 0; t < 600; t += 0.1) quiet.update(0.1, true)
  check('no call of its own in a stoop', quiet.count === 0)
  const free = new EagleCall()
  for (let t = 0; t < 600; t += 0.1) free.update(0.1, false)
  check('by itself it calls now and then: 3 to 14 times in 10 minutes', free.count >= 3 && free.count <= 14, `${free.count}`)
}

if (failures > 0) {
  console.log(`\n${failures} sound check(s) failed`)
  process.exit(1)
}
console.log('\nall sound checks passed')
