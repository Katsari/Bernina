/**
 * Outlandings in Node on a test world: an eagle with no stamina left
 * meets a rising slope, lands on it with the usual approach and stands;
 * in a race the leg fails; in race flight outside a race it refills and
 * takes off again. Run with `npm run test:bird`.
 */
import { BIRD_DT as DT, testPlay, type TestWorld } from '../lib/bird-world'
import { EAGLE_RACE } from '../../app/engine/bird/race'
import { LegRace, racerLanded, type RaceCourse } from '../../app/engine/bird/leg-race'
import { STAND_HEIGHT } from '../../app/engine/bird/pose'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

/** A straight leg down +Z from a perch at the origin; the train runs it at 10 m/s. */
function course(): RaceCourse {
  const n = 101
  const trackX = new Float64Array(n)
  const trackZ = new Float64Array(n)
  const trackSeconds = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    trackZ[i] = i * 10
    trackSeconds[i] = i
  }
  return {
    id: 'test', from: 'A', to: 'B', headStart: 0, trainRun: 100,
    perch: { x: 0, y: 10, z: 0, heading: 0 },
    gate: { x: 0, z: 1000, ground: 0, alongX: 0, alongZ: 1, halfLength: 60, halfWidth: 10, height: 30 },
    trackX, trackZ, trackSeconds,
  }
}

// A meadow that rises at 31 degrees from 80 m ahead.
const slope = (_x: number, z: number): number => (z > 80 ? (z - 80) * 0.6 : 0)
const w: TestWorld = { height: slope, spots: [], train: null, time: 0 }
const p = testPlay(w)
const play = p.play
play.setRace(true)
play.place(0, 9, 0, 0)
play.state.stamina = 0
play.state.spent = true

const race = new LegRace()
const DEPART = 1000
race.onPerch(course())
race.ready(DEPART, 0)
race.update(DEPART, { x: 0, y: 10, z: 0, landed: true })

let t = 0
let downAt: { x: number; z: number; speed: number } | null = null
let flewAgain = false
let worstRise = 0
let lastY = NaN
let failed = ''
while (t < 30 && play.mode !== 'ground') {
  p.step()
  t += DT
  if (play.mode === 'approach' && !downAt) downAt = { x: play.state.x, z: play.state.z, speed: play.state.airspeed }
  if (downAt && play.mode === 'flight') flewAgain = true
  // Only flight answers to contact; a rise there would be the ground pushing the eagle up.
  if (play.mode === 'flight' && !Number.isNaN(lastY)) worstRise = Math.max(worstRise, play.frame.y - lastY)
  lastY = play.frame.y
  const s = play.state
  if (race.update(DEPART + 1 + t, { x: s.x, y: s.y, z: s.z, landed: racerLanded(play.mode) }) === 'fail') failed = race.end
}
const spot = play.spot
check('empty into a rising slope: an outlanding, no graze', play.state.outlandings === 1 && play.state.grazes === 0, `outlandings ${play.state.outlandings}, grazes ${play.state.grazes}`)
check('it lands with the approach and stands', downAt !== null && play.mode === 'ground' && !flewAgain, `${play.mode} after ${t.toFixed(1)} s`)
const reach = EAGLE_RACE.lookAhead * (downAt?.speed ?? 0) + 2
const went = downAt && spot ? Math.hypot(spot.x - downAt.x, spot.z - downAt.z) : Infinity
check('it comes down within the look-ahead', went <= reach, `${went.toFixed(1)} m, look-ahead ${reach.toFixed(1)} m`)
check('no bounce: flight never rose by contact', worstRise < 0.05, `${(worstRise * 100).toFixed(1)} cm a frame`)
p.step(90)
const ground = slope(play.walker.x, play.walker.z)
check('it stands on the ground', Math.abs(play.frame.y - ground - STAND_HEIGHT) < 0.35, `${(play.frame.y - ground).toFixed(2)} m over the ground`)
check('in a race, the outlanding fails the leg', failed === 'landed', failed || 'not failed')

// Race flight outside a race: the stamina comes back in about 5 s and it takes off as from any perch.
const before = play.state.stamina
p.step(Math.round(5 / DT))
check('standing, the stamina refills in about 5 s', before < 0.5 && play.state.stamina > 0.99 && !play.state.spent, `${before.toFixed(2)} to ${play.state.stamina.toFixed(2)}`)
play.scriptedWalk = { x: 0, z: 0, space: true }
t = 0
while (t < 2 && play.mode === 'ground') {
  p.step()
  t += DT
}
play.scriptedWalk = null
t = 0
while (t < 8 && play.mode === 'takeoff') {
  p.step()
  t += DT
}
check('then it takes off and flies again', play.mode === 'flight' && play.state.race && play.state.stamina > 0.9, `${play.mode}, stamina ${play.state.stamina.toFixed(2)}`)

// An outlanding cannot be called off with E.
{
  const q = testPlay({ height: slope, spots: [], train: null, time: 0 })
  q.play.setRace(true)
  q.play.place(0, 9, 0, 0)
  q.play.state.stamina = 0
  q.play.state.spent = true
  let s = 0
  while (s < 30 && q.play.mode === 'flight') {
    q.step()
    s += DT
  }
  q.controls.actionPresses++
  q.step()
  check('E does not call an outlanding off', q.play.mode !== 'flight', q.play.mode)
}

if (failures > 0) {
  console.log(`\n${failures} outlanding check(s) failed`)
  process.exit(1)
}
console.log('\nall outlanding checks passed')
