/**
 * The eagle's modes in Node, on a test world: a spot on offer, the
 * approach committed and flown to touchdown with no jump in place, the
 * feet on the surface, walking, hopping, the take-off back into flight
 * with its speed kept, cancelling an approach, and a landing on a moving
 * train that rides along and leaves before a tunnel.
 * Run with `npm run test:bird`.
 */
import { BIRD_DT as DT, testPlay as makePlay, type TestWorld } from '../lib/bird-world'
import type { PerchSpot } from '../../app/engine/bird/perch'
import { STAND_HEIGHT } from '../../app/engine/bird/pose'
import { roofSpan, roofSpotAlong } from '../../app/engine/systems/bird/perch-world'
import { CAR_LENGTHS, CAR_MODELS, PANTOGRAPH_ALONG } from '../../app/engine/train/layout'
import { NOSE, ROOF_TOP } from '../../app/engine/train/cars'
import { onCover, roofHeightAt } from '../../app/engine/train/roof'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

/** Runs until `done` or `seconds` pass; returns the worst jump of the body beyond its own motion, metres, and the time taken. */
function runUntil(p: ReturnType<typeof makePlay>, done: () => boolean, seconds: number): { jump: number; time: number } {
  let worst = 0
  let t = 0
  let last = { x: p.play.frame.x, y: p.play.frame.y, z: p.play.frame.z, vx: p.play.state.vx, vy: p.play.state.vy, vz: p.play.state.vz }
  while (t < seconds && !done()) {
    p.step()
    t += DT
    const f = p.play.frame
    const s = p.play.state
    const jump = Math.hypot(f.x - last.x - (last.vx + s.vx) * 0.5 * DT, f.y - last.y - (last.vy + s.vy) * 0.5 * DT, f.z - last.z - (last.vz + s.vz) * 0.5 * DT)
    if (process.env.BIRD_DEBUG && jump > 0.03) console.log(`  jump ${(jump * 100).toFixed(1)} cm at ${t.toFixed(2)} s in ${p.play.mode} ${p.play.takeoffKind} dy ${(f.y - last.y).toFixed(3)} vy ${s.vy.toFixed(2)} v ${Math.hypot(s.vx, s.vz).toFixed(2)} was ${Math.hypot(last.vx, last.vz).toFixed(2)}`)
    worst = Math.max(worst, jump)
    last = { x: f.x, y: f.y, z: f.z, vx: s.vx, vy: s.vy, vz: s.vz }
  }
  return { jump: worst, time: t }
}

// A meadow: offered, committed, flown in and landed.
{
  const w: TestWorld = { height: () => 0, spots: [], train: null, time: 0 }
  const p = makePlay(w)
  p.play.place(0, 25, 0, 0)
  p.step(30)
  check('flying low over a meadow, open ground is offered', p.play.offered?.kind === 'ground', p.play.offered?.kind ?? 'none')
  p.controls.actionPresses++
  p.step()
  check('a press commits to it', p.play.mode === 'approach')
  const spot = { ...p.play.spot! }
  const flight = runUntil(p, () => p.play.mode !== 'approach', 20)
  check('it flies in and lands', p.play.mode === 'ground', `${flight.time.toFixed(1)} s`)
  check('no jump in place through the approach (under 6 cm a frame)', flight.jump < 0.06, `${(flight.jump * 100).toFixed(1)} cm`)
  const settle = runUntil(p, () => false, 1.5)
  check('no jump settling onto its feet (under 3 cm a frame)', settle.jump < 0.03, `${(settle.jump * 100).toFixed(1)} cm`)
  check('it stands on the spot', Math.hypot(p.play.walker.x - spot.x, p.play.walker.z - spot.z) < 0.15 && Math.abs(p.play.frame.y - STAND_HEIGHT) < 0.05, `${p.play.frame.y.toFixed(2)} m up`)
  const feet = p.play.walker.feet.every((f) => Math.abs(f.y) < 0.002)
  check('its feet are on the ground', feet)

  // Walking, then a hop, then a take-off.
  p.play.scriptedWalk = { x: 0, z: 1, space: false }
  const start = { x: p.play.walker.x, z: p.play.walker.z }
  runUntil(p, () => false, 2)
  const walked = Math.hypot(p.play.walker.x - start.x, p.play.walker.z - start.z)
  check('it walks forward when asked, about 1 m/s', walked > 1.4 && walked < 2.2, `${walked.toFixed(2)} m in 2 s`)
  p.play.scriptedWalk = { x: 0, z: 0, space: true }
  p.step(5)
  p.play.scriptedWalk = { x: 0, z: 0, space: false }
  p.step(2)
  check('a tap of Space hops', p.play.walker.hop >= 0, `hop ${p.play.walker.hop.toFixed(2)}`)
  runUntil(p, () => false, 1)
  p.play.scriptedWalk = { x: 0, z: 0, space: true }
  runUntil(p, () => p.play.mode !== 'ground', 1)
  check('holding Space takes off from flat ground with a run', p.play.mode === 'takeoff' && p.play.takeoffKind === 'run', `${p.play.mode} ${p.play.takeoffKind}`)
  p.play.scriptedWalk = null
  const lift = runUntil(p, () => p.play.mode !== 'takeoff', 6)
  check('then flies again', p.play.mode === 'flight', `${lift.time.toFixed(1)} s`)
  check('no jump in place through the take-off (under 6 cm a frame)', lift.jump < 0.06, `${(lift.jump * 100).toFixed(1)} cm`)
  const before = p.play.state.airspeed
  const after = runUntil(p, () => false, 0.5)
  check('flight takes over at flying speed with no jump', p.play.state.airspeed > 9 && Math.abs(p.play.state.airspeed - before) < 2 && after.jump < 0.06, `${before.toFixed(1)} to ${p.play.state.airspeed.toFixed(1)} m/s`)
}

// A second press cancels an approach.
{
  const w: TestWorld = { height: () => 0, spots: [], train: null, time: 0 }
  const p = makePlay(w)
  p.play.place(0, 25, 0, 0)
  p.step(30)
  p.controls.actionPresses++
  p.step(30)
  p.controls.actionPresses++
  const cancel = runUntil(p, () => false, 1)
  check('a second press flies on', p.play.mode === 'flight' && cancel.jump < 0.06, `${p.play.mode}, ${(cancel.jump * 100).toFixed(1)} cm`)
}

// A crag on a slope: landed facing out over the drop, and left with a drop take-off.
{
  const knob = (x: number, z: number): number => -z * 0.4 + 12 * Math.exp(-((x * x + (z - 70) ** 2) / (2 * 8 ** 2)))
  const top = knob(0, 70)
  const crag: PerchSpot = { kind: 'crag', x: 0, y: top, z: 70, vx: 0, vz: 0, approach: Math.PI, carrier: -1, room: 1 }
  const w: TestWorld = { height: knob, spots: [crag], train: null, time: 0 }
  const p = makePlay(w)
  // Flying south toward the crag from its downhill, open side.
  p.play.place(0, top + 14, 160, Math.PI)
  p.step(20)
  check('a crag ahead is offered over open ground', p.play.offered?.kind === 'crag', p.play.offered?.kind ?? 'none')
  p.controls.actionPresses++
  const r = runUntil(p, () => p.play.mode === 'ground', 20)
  check('it lands on the crag', p.play.mode === 'ground' && Math.abs(p.play.walker.y - top) < 0.3, `${r.time.toFixed(1)} s, y ${p.play.walker.y.toFixed(2)} of ${top.toFixed(2)}`)
  runUntil(p, () => false, 4)
  check('it turns to face out over the drop', Math.abs(Math.cos(p.play.walker.heading)) > 0.9 && Math.cos(p.play.walker.heading) > 0, `${(p.play.walker.heading * 180 / Math.PI).toFixed(0)} degrees`)
  p.play.takeOff()
  check('from the crag it drops off', p.play.takeoffKind === 'drop', p.play.takeoffKind)
}

// A train running at 12 m/s: landed on in its frame, ridden, and left before a tunnel.
{
  const w: TestWorld = { height: () => 0, spots: [], train: { z0: 60, speed: 12, tunnelAt: 1000 }, time: 0 }
  const p = makePlay(w)
  p.play.place(-40, 14, 55, 0.85)
  p.step(10)
  check('a train ahead is offered', p.play.offered?.kind === 'train', p.play.offered?.kind ?? 'none')
  p.controls.actionPresses++
  p.step()
  const r = runUntil(p, () => p.play.mode !== 'approach', 25)
  check('it lands on the roof', p.play.mode === 'ground' && Math.abs(p.play.walker.y - 3.6) < 0.01, `${p.play.mode} after ${r.time.toFixed(1)} s`)
  check('no jump in place flying in to the moving train', r.jump < 0.08, `${(r.jump * 100).toFixed(1)} cm`)
  const z0 = p.play.frame.z
  const ride = runUntil(p, () => p.play.mode !== 'ground', 3)
  check('it rides along at the train\'s speed', Math.abs((p.play.frame.z - z0) / ride.time - 12) < 0.6 && ride.jump < 0.03, `${((p.play.frame.z - z0) / ride.time).toFixed(1)} m/s`)
  check('it faces the way the train runs', Math.abs(p.play.walker.heading) < 0.3, `${(p.play.walker.heading * 180 / Math.PI).toFixed(0)} degrees`)
  w.train!.tunnelAt = p.play.frame.z + 15
  p.step(2)
  check('before a tunnel it takes off', p.play.mode === 'takeoff' && p.play.takeoffKind === 'carrier', `${p.play.mode} ${p.play.takeoffKind}`)
  const off = runUntil(p, () => p.play.mode === 'flight', 5)
  check('keeping the train\'s speed', p.play.state.airspeed > 11, `${p.play.state.airspeed.toFixed(1)} m/s after ${off.time.toFixed(1)} s`)
}

// Placed far off for review, the eagle stays there: the flyer still holds where it was last frame.
{
  const w: TestWorld = { height: () => 0, spots: [], train: null, time: 0 }
  const p = makePlay(w)
  p.play.place(0, 30, 0, 0)
  p.step(3)
  const flyerAt = { x: p.play.position.x, y: p.play.position.y, z: p.play.position.z }
  p.play.place(500, 40, 500, 0)
  p.play.followFlyer(flyerAt.x, flyerAt.y, flyerAt.z, 0)
  check('a review placement is not undone by the flyer of the frame before', Math.hypot(p.play.state.x - 500, p.play.state.z - 500) < 1)
  p.play.followFlyer(-900, 50, -900, 0)
  check('a flyer moved elsewhere (a preset, the map) takes the eagle there', Math.hypot(p.play.state.x + 900, p.play.state.z + 900) < 1)
}

// Switched to the eagle and placed before its first frame, it stays placed.
{
  const w: TestWorld = { height: () => 0, spots: [], train: null, time: 0 }
  const p = makePlay(w)
  p.camera.position.set(10, 50, 10)
  p.camera.lookAt(10, 50, 100)
  p.play.placeBefore(p.camera)
  p.play.place(0, 450, 0, 0)
  p.play.followFlyer(10, 50, 10, 0)
  check('placed right after the switch, the eagle stays placed', Math.abs(p.play.state.y - 450) < 1, `${p.play.state.y.toFixed(0)} m`)
}

// Train roofs: the spot stays on the flat roof, clear of a cab's nose and the pantograph.
{
  const end = { model: CAR_MODELS.indexOf('allegra-end'), length: CAR_LENGTHS['allegra-end'], pantograph: true, pantographAt: PANTOGRAPH_ALONG['allegra-end']! }
  const along = roofSpotAlong(end)
  const [, hi] = roofSpan(end)
  check('on an Allegra end car the spot keeps off the cab\'s nose', along <= end.length / 2 - NOSE - 1 && along <= hi, `${along.toFixed(1)} m along, nose from ${(end.length / 2 - NOSE).toFixed(1)}`)
  check('and 2.4 m or more from the pantograph', Math.abs(along - end.pantographAt) >= 2.4, `${Math.abs(along - end.pantographAt).toFixed(1)} m`)
  const coach = { model: CAR_MODELS.indexOf('coach'), length: CAR_LENGTHS.coach, pantograph: false, pantographAt: 0 }
  check('on a coach the spot is the middle of the roof', Math.abs(roofSpotAlong(coach)) < 0.05)
  const middle = { model: CAR_MODELS.indexOf('allegra-middle'), length: CAR_LENGTHS['allegra-middle'], pantograph: false, pantographAt: 0 }
  const m = roofSpotAlong(middle)
  check('on an Allegra middle car it lands between its two covers', !onCover('allegra-middle', 0, m), `${m.toFixed(1)} m`)
  check('and a spot on a cover stands on the cover\'s top', roofHeightAt('allegra-end', 0, along) > ROOF_TOP + 0.15, `${(roofHeightAt('allegra-end', 0, along) - ROOF_TOP).toFixed(2)} m over the roof`)
}

if (failures > 0) {
  console.log(`\n${failures} play check(s) failed`)
  process.exit(1)
}
console.log('\nall play checks passed')
