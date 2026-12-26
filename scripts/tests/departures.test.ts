// Run with `npm run test:trains`.
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unpack, type TrackHeader } from '../../app/engine/data/unpack'
import { buildTrackLine } from '../../app/engine/track/line'
import { arcOfChainage, lineTimetable } from '../../app/engine/train/layout'
import { laterDeparture, nextDeparture, runBetween, secondsFromStop } from '../../app/engine/train/departures'
import { HEADWAY, newPosition, trainAt, type Timetable } from '../../app/engine/train/timetable'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const bytes = readFileSync(join(ROOT, 'public/data/track.bin'))
const line = buildTrackLine(unpack<TrackHeader>(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer))
const table = lineTimetable(line)
const pos = newPosition()

/** Every regional departure from `station` running `direction` in (from, to], found by stepping the clock. */
function scanDepartures(t: Timetable, station: string, direction: 1 | -1, from: number, to: number): { unit: number; time: number }[] {
  const found: { unit: number; time: number }[] = []
  for (let unit = 0; unit < t.units.length; unit++) {
    if (t.units[unit]!.shuttle === null) continue
    let wasAt = false
    for (let s = from - 1; s <= to + 1; s += 0.25) {
      trainAt(t, unit, s, pos)
      const at = pos.stoppedAt === station && pos.direction === direction
      if (wasAt && !at && pos.speed > 0 && s > from) found.push({ unit, time: s })
      wasAt = at
    }
  }
  return found.sort((a, b) => a.time - b.time)
}

for (const [station, direction] of [['Bernina Lagalb', 1], ['Ospizio Bernina', 1], ['Alp Grüm', -1], ['Poschiavo', 1]] as const) {
  const after = 11 * 3600 + 17
  const next = nextDeparture(table, station, direction, after)
  const scanned = scanDepartures(table, station, direction, after, after + HEADWAY + 60)[0]
  check(
    `${station} ${direction > 0 ? 'south' : 'north'}bound: the next regional departure matches the stepped clock`,
    next !== null && scanned !== undefined && next.unit === scanned.unit && Math.abs(next.time - scanned.time) <= 0.5,
    next && scanned ? `unit ${next.unit} at ${next.time.toFixed(1)} s, stepped unit ${scanned.unit} at ${scanned.time.toFixed(2)} s` : 'none',
  )
  if (next) {
    check(`${station}: the unit is regional, not an express`, table.units[next.unit]!.shuttle !== null && !table.units[next.unit]!.express)
    trainAt(table, next.unit, next.time - 1, pos)
    const standing = pos.stoppedAt === station && pos.speed === 0
    trainAt(table, next.unit, next.time + 2, pos)
    check(`${station}: the unit stands there a second before and moves two seconds after`, standing && pos.speed > 0 && pos.direction === direction)
  }
}

{
  const first = nextDeparture(table, 'Bernina Lagalb', 1, 40000)!
  const again = nextDeparture(table, 'Bernina Lagalb', 1, first.time)!
  check('a departure at exactly `after` is left out: the next is an hour on', Math.abs(again.time - first.time - HEADWAY) < 1e-6, `${(again.time - first.time).toFixed(1)} s`)
  const dayLater = nextDeparture(table, 'Bernina Lagalb', 1, 40000 + 86400 * 3)!
  check('the clock never wraps: three days later still gives a departure after it', dayLater.time > 40000 + 86400 * 3 && dayLater.time - (40000 + 86400 * 3) <= HEADWAY)
}

check('an unknown station gives no departure', nextDeparture(table, 'Zermatt', 1, 0) === null)

// The race's Continue: the same train, after its stop at each later station.
{
  const first = nextDeparture(table, 'Bernina Lagalb', 1, 11 * 3600)!
  for (const station of ['Ospizio Bernina', 'Alp Grüm', 'Cavaglia']) {
    const at = laterDeparture(table, 'Bernina Lagalb', first.time, station, 1)
    let standing = false
    let moving = false
    if (at !== null) {
      trainAt(table, first.unit, at - 1, pos)
      standing = pos.stoppedAt === station && pos.speed === 0
      trainAt(table, first.unit, at + 2, pos)
      moving = pos.speed > 0 && pos.direction === 1
    }
    check(`the train that left Bernina Lagalb leaves ${station} at the later departure: standing a second before, moving two after`, standing && moving, at === null ? 'none' : `${(at - first.time).toFixed(1)} s on`)
  }
  check('a later departure from an unknown station is null', laterDeparture(table, 'Bernina Lagalb', first.time, 'Zermatt', 1) === null)
}

{
  const run = runBetween(table, 'Bernina Lagalb', 'Ospizio Bernina', 1)!
  // Timetable baseline for Lagalb to Ospizio is 6:03.
  check('Lagalb to Ospizio runs 6:03, as measured', Math.abs(run - 363) <= 1.5, `${run.toFixed(1)} s`)
  const dep = nextDeparture(table, 'Bernina Lagalb', 1, 40000)!
  let arrived = NaN
  for (let s = dep.time; s < dep.time + 900; s += 0.25) {
    trainAt(table, dep.unit, s, pos)
    if (pos.stoppedAt === 'Ospizio Bernina') {
      arrived = s - dep.time
      break
    }
  }
  check('the run matches the stepped clock', Math.abs(arrived - run) <= 0.5, `${arrived.toFixed(2)} s`)
  const ospizio = line.stations.find((s) => s.name === 'Ospizio Bernina')!
  const lagalb = line.stations.find((s) => s.name === 'Bernina Lagalb')!
  const atStop = table.stops.find((s) => s.name === 'Ospizio Bernina')!.arc
  const toStop = secondsFromStop(table, 'Bernina Lagalb', 1, atStop)!
  check('seconds from the stop to the next stop equals the run', Math.abs(toStop - run) < 0.5, `${toStop.toFixed(1)} s`)
  const mid = (arcOfChainage(line, lagalb.chainage) + arcOfChainage(line, ospizio.chainage)) / 2
  const toMid = secondsFromStop(table, 'Bernina Lagalb', 1, mid)!
  trainAt(table, dep.unit, dep.time + toMid, pos)
  check('at the seconds given for a point, the train is at that point', Math.abs(pos.middle - mid) < 2, `${(pos.middle - mid).toFixed(2)} m`)
  const behind = secondsFromStop(table, 'Bernina Lagalb', 1, arcOfChainage(line, lagalb.chainage) - 500)!
  check('a point behind the start gives negative seconds', behind < 0, `${behind.toFixed(1)} s`)
  const north = runBetween(table, 'Ospizio Bernina', 'Bernina Lagalb', -1)!
  check('northbound Ospizio to Lagalb has a positive run', north > 200 && north < 900, `${north.toFixed(1)} s`)
}

if (failures) {
  console.log(`\n${failures} failed`)
  process.exit(1)
}
console.log('\nall passed')
