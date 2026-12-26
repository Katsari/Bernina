/**
 * A raced leg's start and finish in Node: the Lagalb to Ospizio course on
 * the real track and timetable (the perch on its mast's pole top beside
 * the line, the gate round the Ospizio stop, the split's track times), and
 * on a test world the start perch winning the landing offer within 150 m,
 * standing the eagle on it at once, the drop along the asked heading, and
 * no train roofs offered in a race. Run with `npm run test:bird`.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Vector3 } from 'three'
import { BIRD_DT, testPlay, type TestWorld } from '../lib/bird-world'
import { fromPlatform, inGate, LEG_RACE, LegRace } from '../../app/engine/bird/leg-race'
import { toWorld } from '../../app/engine/geo'
import { nextLegIndex, openLegs } from '../../app/engine/bird/leg-chain'
import { mastTop, raceCourse } from '../../app/engine/bird/leg-course'
import { LEGS } from '../../app/engine/bird/legs'
import type { PerchSpot } from '../../app/engine/bird/perch'
import { unpack, type TrackHeader } from '../../app/engine/data/unpack'
import { poleTopSpot } from '../../app/engine/systems/bird/perch-world'
import { buildTrackLine } from '../../app/engine/track/line'
import { arcOfChainage, lineTimetable } from '../../app/engine/train/layout'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const bytes = readFileSync(join(ROOT, 'public/data/track.bin'))
const line = buildTrackLine(unpack<TrackHeader>(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer))
const table = lineTimetable(line)

{
  const leg = LEGS.find((l) => l.race?.id === 'lagalb-ospizio')
  check('Lagalb to Ospizio is a raced leg', leg !== undefined)
  const course = leg ? raceCourse(leg, line, table) : null
  check('its course builds', course !== null)
  if (course) {
    const lagalb = line.stations.find((s) => s.name === 'Bernina Lagalb')!
    const ospizio = line.stations.find((s) => s.name === 'Ospizio Bernina')!
    const station = line.pointAtChainage(lagalb.chainage, new Vector3())
    const p = course.perch
    const fromStation = Math.hypot(p.x - station.x, p.z - station.z)
    check('the start perch is within 150 m of Bernina Lagalb', fromStation < 150, `${fromStation.toFixed(0)} m`)
    check('it stands 7.25 m over the track, on the pole top', Math.abs(p.y - station.y - 7.25) < 1, `${(p.y - station.y).toFixed(2)} m`)
    const along = line.tangentAtChainage(lagalb.chainage, new Vector3())
    const towardTirano = Math.sin(p.heading) * along.x + Math.cos(p.heading) * along.z
    check('its drop aims down the line toward Ospizio', towardTirano > 0.7, `${towardTirano.toFixed(2)}`)
    const mast = mastTop(line, leg!.race!.mastChainage)
    check('it is the mast at that chainage', Math.hypot(mast.x - p.x, mast.z - p.z) < 1e-6)
    const platform = line.pointAt(arcOfChainage(line, ospizio.chainage), new Vector3())
    check('the gate holds the Ospizio platform 3 m up', inGate(course.gate, platform.x, platform.y + 3, platform.z))
    check('and not 40 m up', !inGate(course.gate, platform.x, platform.y + 40, platform.z))
    check('the train runs the leg in 6:03', Math.abs(course.trainRun - 363) < 1.5, `${course.trainRun.toFixed(1)} s`)
    const s = course.trackSeconds
    let rising = true
    for (let i = 1; i < s.length; i++) if (s[i]! < s[i - 1]! - 1e-6) rising = false
    check('the train\'s time along the track never falls', rising && s[0]! <= 0.5, `${s[0]!.toFixed(2)} to ${s[s.length - 1]!.toFixed(1)} s`)
    // The station building beside the Ospizio platform (OSM way 308896964, building=train_station) and the house across the road (way 338070274).
    const building = toWorld(46.40877, 10.01990)
    const house = toWorld(46.40975, 10.01868)
    const landOn = (roof: { x: number; z: number }) => {
      const race = new LegRace()
      race.onPerch(course)
      race.ready(0, 0)
      const perch = { x: course.perch.x, y: course.perch.y, z: course.perch.z, landed: true }
      race.update(course.headStart + 0.1, perch)
      race.update(200, { x: roof.x, y: platform.y + 40, z: roof.z, landed: false })
      // The approach starts 90 m out, so the eagle is not over the roof yet when it counts as landed.
      return race.update(201, { x: roof.x + 90, y: platform.y + 20, z: roof.z, landed: true, spot: { x: roof.x, y: platform.y + 8, z: roof.z, roof: true } })
    }
    const near = fromPlatform(course.gate, building.x, building.z)
    check('landing on the station building beside the Ospizio platform finishes', near <= LEG_RACE.roofReach && landOn(building) === 'finish', `${near.toFixed(0)} m from the platform`)
    const far = fromPlatform(course.gate, house.x, house.z)
    check('landing on a roof farther off is short', far > LEG_RACE.roofReach && landOn(house) === 'fail', `${far.toFixed(0)} m from the platform`)
  }
}

// The south ramp's legs and Valposchiavo, as raced legs.
{
  const raced = LEGS.filter((l) => l.race !== null)
  check('four raced legs, Lagalb to Cavaglia plus Miralago to Brusio', raced.length === 4 && raced[0]!.from === 'Bernina Lagalb' && raced[1]!.from === raced[0]!.to && raced[2]!.from === raced[1]!.to && raced[3]!.race!.id === 'miralago-brusio', raced.map((l) => l.race!.id).join(', '))
  const courses = raced.map((l) => raceCourse(l, line, table))
  const chain = courses.filter((c) => c !== null)
  check('Continue goes from each chained leg to the next and ends at Cavaglia and Brusio', chain.length === 4 && nextLegIndex(chain, chain[0]!) === 1 && nextLegIndex(chain, chain[1]!) === 2 && nextLegIndex(chain, chain[2]!) === -1 && nextLegIndex(chain, chain[3]!) === -1)
  for (const id of ['ospizio-alpgruem', 'alpgruem-cavaglia', 'miralago-brusio']) {
    const leg = raced.find((l) => l.race!.id === id)
    const course = leg ? raceCourse(leg, line, table) : null
    check(`${id}: its course builds`, course !== null)
    if (!leg || !course) continue
    const from = line.stations.find((s) => s.name === leg.from)!
    const to = line.stations.find((s) => s.name === leg.to)!
    const station = line.pointAtChainage(from.chainage, new Vector3())
    const p = course.perch
    const fromStation = Math.hypot(p.x - station.x, p.z - station.z)
    check(`${id}: the start perch is a mast top within 150 m of ${leg.from}, past its platform`, fromStation < 150 && leg.race!.mastChainage > from.chainage && Math.hypot(mastTop(line, leg.race!.mastChainage).x - p.x, mastTop(line, leg.race!.mastChainage).z - p.z) < 1e-6, `${fromStation.toFixed(0)} m`)
    // Below Alp Grüm the line turns in a hairpin past the mast, so the drop aims at the track farther on, not along it,
    // and off the flat track bed toward the falling ground, where the eagle keeps room under it as it pulls out.
    const on = line.pointAtChainage(leg.race!.mastChainage + 250, new Vector3())
    const l = Math.hypot(on.x - p.x, on.z - p.z)
    const towardTrack = (Math.sin(p.heading) * (on.x - p.x) + Math.cos(p.heading) * (on.z - p.z)) / l
    check(`${id}: its drop aims within 30° of the track 250 m on`, towardTrack > Math.cos(Math.PI / 6), towardTrack.toFixed(2))
    // Where the train stands: at Cavaglia the mapped station point is 110 m from the stop.
    const stop = table.stops.find((s) => s.name === to.name)!
    const platform = line.pointAt(stop.arc, new Vector3())
    check(`${id}: the gate holds the ${leg.to} stop 3 m up`, inGate(course.gate, platform.x, platform.y + 3, platform.z))
    const s = course.trackSeconds
    let rising = true
    for (let i = 1; i < s.length; i++) if (s[i]! < s[i - 1]! - 1e-6) rising = false
    check(`${id}: the train's time along the track never falls`, rising && course.trainRun > 200, `${course.trainRun.toFixed(1)} s`)
    const before = courses[raced.indexOf(leg) - 1]
    check(`${id}: its start perch stands outside the previous leg's gate`, before != null && !inGate(before.gate, p.x, p.y, p.z))
  }
}

// Which legs are open: the first always, the next once the one before has a bronze.
{
  const legs = [{ id: 'a', from: 'A', to: 'B' }, { id: 'b', from: 'B', to: 'C' }, { id: 'c', from: 'C', to: 'D' }]
  const par = () => ({ gold: 100, silver: 110, bronze: 120 })
  const times: Record<string, number> = {}
  const open = () => openLegs(legs, (id) => times[id] ?? NaN, par).join(',')
  check('with no times, only the first leg is open', open() === 'true,false,false', open())
  times.a = 125
  check('a time slower than the train opens nothing', open() === 'true,false,false', open())
  times.a = 119
  check('a bronze on the first opens the second', open() === 'true,true,false', open())
  times.b = 90
  check('gold on the second opens the third', open() === 'true,true,true', open())
  check('a leg with no par does not open the next', openLegs(legs, () => 90, () => null).join(',') === 'true,false,false')
}

// A pole top 60 m ahead over a meadow, with a crag beside it.
{
  const pole = poleTopSpot(0, 7.25, 80, 0, 1)
  const crag: PerchSpot = { kind: 'crag', x: 6, y: 0, z: 70, vx: 0, vz: 0, approach: NaN, carrier: -1, room: 1 }
  const w: TestWorld = { height: () => 0, spots: [crag], train: null, time: 0, across: 0.4 }
  const p = testPlay(w)
  p.play.startPerches = [pole]
  p.play.place(0, 30, -100, 0)
  p.step(12)
  check('180 m off, the start perch does not force the offer', p.play.offered !== pole, p.play.offered?.kind ?? 'none')
  p.play.place(0, 30, -50, 0)
  p.step(12)
  check('within 150 m the start perch wins the offer over everything nearer', p.play.offered === pole, p.play.offered?.kind ?? 'none')
  p.controls.actionPresses++
  let t = 0
  while (t < 20 && p.play.mode !== 'ground') {
    p.step()
    t += BIRD_DT
  }
  check('landing with E puts it on the start perch', p.play.mode === 'ground' && p.play.spot === pole, `${p.play.mode} after ${t.toFixed(1)} s`)

  p.play.place(300, 40, 300, 0)
  p.step()
  const flyerAt = { x: p.play.position.x, y: p.play.position.y, z: p.play.position.z }
  check('standing on the perch at once, from anywhere', p.play.standOn(pole, Math.PI / 2) && p.play.mode === 'ground' && p.play.spot === pole)
  p.play.followFlyer(flyerAt.x, flyerAt.y, flyerAt.z, 0)
  check('the flyer of the frame before does not pull it back', p.play.mode === 'ground' && Math.hypot(p.play.state.x - pole.x, p.play.state.z - pole.z) < 0.5, `${p.play.mode} at ${p.play.state.x.toFixed(0)}, ${p.play.state.z.toFixed(0)}`)
  p.step(30)
  check('it stands on the pole top', Math.abs(p.play.walker.y - pole.y) < 0.01 && Math.hypot(p.play.walker.x - pole.x, p.play.walker.z - pole.z) < 0.3, `y ${p.play.walker.y.toFixed(2)}`)
  p.play.takeOff(Math.PI / 2)
  check('the drop goes off along the asked heading', p.play.takeoffKind === 'drop', p.play.takeoffKind)
  t = 0
  while (t < 5 && p.play.mode !== 'flight') {
    p.step()
    t += BIRD_DT
  }
  const s = p.play.state
  check('within 2.5 s it flies at speed toward +X', p.play.mode === 'flight' && t < 2.5 && s.airspeed > 10 && s.vx > Math.abs(s.vz), `${t.toFixed(2)} s, ${s.airspeed.toFixed(1)} m/s, v ${s.vx.toFixed(1)}, ${s.vz.toFixed(1)}`)
}

// Train roofs in a race.
{
  const w: TestWorld = { height: () => 0, spots: [], train: { z0: 60, speed: 12, tunnelAt: 1000 }, time: 0 }
  const p = testPlay(w)
  p.play.trainPerches = false
  p.play.place(-40, 14, 55, 0.85)
  p.step(10)
  check('in a race a train ahead is not offered', p.play.offered?.kind !== 'train', p.play.offered?.kind ?? 'none')
}

if (failures) {
  console.log(`\n${failures} failed`)
  process.exit(1)
}
console.log('\nall passed')
