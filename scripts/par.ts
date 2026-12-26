/**
 * Flies the par bot over every raced leg and prints the par table: the bot
 * drops off the start perch and flies
 * the leg's par line (threading masts and gallery pillars, or cutting
 * straight down) in race-mode flight, in the leg's pinned air, into the
 * finish gate. Gold is the head start plus the drop plus that flight,
 * silver `PAR_RULE.silver` times gold, bronze the race train's run; the
 * head start puts the train's arrival at `PAR_RULE.train` times gold. `--write` saves the table to
 * `app/engine/bird/par.json` and each head start to `legs.json`.
 * `--ground` also flies two lines against the new par: the safe line
 * hugging the ground at 3 m, and the par line kept 12 m off the masts
 * and pillars, and prints the medal each wins.
 *
 *   npx tsx scripts/par.ts [--write] [--ground]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AUTOPILOT, flyLine } from '../app/engine/bird/autopilot'
import { raceCourse, routeLine } from '../app/engine/bird/leg-course'
import { inGate } from '../app/engine/bird/leg-race'
import { LEGS, pinAir } from '../app/engine/bird/legs'
import { PAR_RULE, headStartFor, legPar, medalFor, type LegPar } from '../app/engine/bird/medals'
import { newTakeoffSample, planTakeoff, sampleTakeoff } from '../app/engine/bird/takeoff'
import { lineTimetable } from '../app/engine/train/layout'
import { flightWorld, loadWorld } from './lib/leg-world'
import { parFingerprint } from './lib/par-fingerprint'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const write = process.argv.includes('--write')
const ground = process.argv.includes('--ground')
/** Metres the bot must keep over the ground for the first seconds after the drop off a start perch. */
const DROP_ROOM = 1.5
const DROP_ROOM_SECONDS = 8

const data = await loadWorld({ x: 2000, z: -2000 })
const table = lineTimetable(data.line)
const world = flightWorld(data)
const legs: LegPar[] = []
const headStarts = new Map<string, number>()
for (const leg of LEGS) {
  if (!leg.race) continue
  const course = raceCourse(leg, data.line, table)
  if (!course) throw new Error(`no course for ${leg.race.id}`)
  const p = course.perch
  // The drop as the game flies it off the pole top, in world metres: the pole's top under the feet, the ground round it.
  const floor = (x: number, z: number): number => (Math.hypot(x - p.x, z - p.z) < 0.4 ? p.y : world.floorAt(x, z))
  const plan = planTakeoff([p.x, p.y, p.z], p.heading, floor, false, 0, p.heading)
  if (plan.kind !== 'drop') throw new Error(`${leg.race.id}: the start perch has no clear drop (${plan.kind})`)
  const end = sampleTakeoff(plan, plan.duration, newTakeoffSample())
  pinAir(world, leg.air)
  world.time = leg.air.thermalTime + plan.duration
  const start = { x: end.x, y: end.y, z: end.z, heading: end.heading, airspeed: end.speed, vy: end.vy }
  const line = routeLine(leg.route, data.line)
  // The game's frame steps differ from the bot's, so a drop that skims the ground can come down short in the game.
  let steps = 0
  const opening = flyLine(world, line, true, start, () => ++steps * AUTOPILOT.dt > DROP_ROOM_SECONDS)
  if (opening.outlanded || opening.lowest < DROP_ROOM) throw new Error(`${leg.race.id}: the drop passes ${opening.lowest.toFixed(1)} m over the ground in its first ${DROP_ROOM_SECONDS} s, under ${DROP_ROOM} m`)
  world.time = leg.air.thermalTime + plan.duration
  const flight = flyLine(world, line, true, start, (s) => inGate(course.gate, s.x, s.y, s.z))
  if (!flight.finished) throw new Error(`${leg.race.id}: the bot did not reach the gate${flight.outlanded ? ', it came down short' : ''} in ${flight.seconds.toFixed(0)} s`)
  const round = (v: number): number => Math.round(v * 100) / 100
  // From the times as the table keeps them, so the head start follows the rule from the table alone.
  const headStart = headStartFor(round(course.trainRun), round(plan.duration), round(flight.seconds))
  const par = legPar(leg.race.id, course.trainRun, plan.duration, flight.seconds, headStart)
  legs.push({ id: par.id, flight: round(par.flight), drop: round(par.drop), headStart, gold: round(par.gold), silver: round(par.silver), bronze: round(par.bronze) })
  headStarts.set(par.id, headStart)
  if (ground) {
    const fromDrop = { gold: par.gold - headStart, silver: par.silver - headStart, bronze: par.bronze - headStart }
    const low = leg.line.map((q, i) => ({ ...q, above: i === 0 ? q.above : 3 }))
    const threads = leg.route.some((q) => 'from' in q)
    const other = threads
      ? routeLine(leg.route.map((q) => ('from' in q ? { ...q, side: q.side > 0 ? -12 : 12 } : q)), data.line)
      : routeLine(leg.route.map((q, i) => ('from' in q || i === 0 ? q : { ...q, above: 3 })), data.line)
    for (const [name, line] of [['safe line at 3 m', low], [threads ? 'par line 12 m off the masts' : 'par line at 3 m', other]] as const) {
      world.time = leg.air.thermalTime + plan.duration
      const f = flyLine(world, line, true, start, (s) => inGate(course.gate, s.x, s.y, s.z))
      const time = f.finished ? plan.duration + f.seconds : Infinity
      const medal = medalFor(time, fromDrop) || 'none'
      console.log(`  ${name}: ${f.finished ? `${time.toFixed(1)} s from the drop` : f.outlanded ? `came down short after ${f.seconds.toFixed(0)} s` : 'did not finish'} (${f.threads} threads, ${f.bursts} bursts, ${f.tailwinds} tailwinds, ${f.grazes} grazes): ${medal}; gold ${fromDrop.gold.toFixed(1)}, silver ${fromDrop.silver.toFixed(1)}, bronze ${fromDrop.bronze.toFixed(1)} s from the drop`)
    }
  }
  console.log(`${leg.from} to ${leg.to}: drop ${par.drop.toFixed(2)} s, flight ${par.flight.toFixed(1)} s (${flight.grazes} grazes, ${flight.threads} threads, ${flight.bursts} bursts, ${flight.tailwinds} tailwinds), head start ${headStart} s; gold ${par.gold.toFixed(1)}, silver ${par.silver.toFixed(1)}, bronze (train) ${par.bronze.toFixed(1)} s`)
}

if (write) {
  const about = 'Par times per raced leg, seconds from the race train\'s departure, written by scripts/par.ts from the bot flying each leg; fingerprint covers the flight code and leg data they came from (scripts/lib/par-fingerprint.ts).'
  writeFileSync(join(ROOT, 'app/engine/bird/par.json'), JSON.stringify({ about, rule: PAR_RULE, fingerprint: '', legs }, null, 1) + '\n')
  const legsPath = join(ROOT, 'app/engine/bird/legs.json')
  let text = readFileSync(legsPath, 'utf8')
  for (const [id, h] of headStarts) {
    const at = text.indexOf(`"id": "${id}"`)
    const key = text.indexOf('"headStart": ', at)
    if (at < 0 || key < 0) throw new Error(`no head start for ${id} in legs.json`)
    const close = text.slice(key).search(/[\n,}]/)
    text = text.slice(0, key) + `"headStart": ${h}` + text.slice(key + close)
  }
  writeFileSync(legsPath, text)
  // The fingerprint leaves the head starts out, so it is the same before and after they are written.
  const parPath = join(ROOT, 'app/engine/bird/par.json')
  writeFileSync(parPath, JSON.stringify({ about, rule: PAR_RULE, fingerprint: parFingerprint(), legs }, null, 1) + '\n')
  console.log('wrote app/engine/bird/par.json and the head starts in legs.json')
}
