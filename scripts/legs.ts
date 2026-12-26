/**
 * Measures the race legs: track distance, straight-line distance, elevation
 * drop, timetable train duration, and par-bot flight time in pinned air.
 *
 *   npx tsx scripts/legs.ts [--json]
 */
import { Vector3 } from 'three'
import { flyLine, type BotFlight } from '../app/engine/bird/autopilot'
import { LEGS, pinAir } from '../app/engine/bird/legs'
import { arcOfChainage, lineTimetable } from '../app/engine/train/layout'
import { newPosition, ROUND_TRIP, trainAt, type Timetable } from '../app/engine/train/timetable'
import type { TrackLine } from '../app/engine/track/line'
import { flightWorld, loadWorld } from './lib/leg-world'

/** Seconds between train clock samples while finding a run. */
const CLOCK_STEP = 0.25

/** The first southbound regional run from `from` to `to`: seconds from leaving `from` to standing at `to`. */
function trainRun(table: Timetable, from: string, to: string): number {
  const pos = newPosition()
  const start = 10 * 3600
  for (let unit = 0; unit < table.units.length; unit++) {
    if (table.units[unit]!.shuttle === null) continue
    let left = NaN
    let wasAt = false
    for (let t = start; t < start + ROUND_TRIP; t += CLOCK_STEP) {
      trainAt(table, unit, t, pos)
      if (pos.direction !== 1) {
        wasAt = false
        left = NaN
        continue
      }
      const at = pos.stoppedAt === from
      if (wasAt && !at) left = t
      wasAt = at
      if (!Number.isNaN(left) && pos.stoppedAt === to) return t - left
    }
  }
  return NaN
}

function stationPoint(line: TrackLine, name: string, out: Vector3): { chainage: number; point: Vector3 } {
  const station = line.stations.find((s) => s.name === name)
  if (!station) throw new Error(`no station ${name}`)
  line.pointAtChainage(station.chainage, out)
  return { chainage: station.chainage, point: out }
}

function clock(seconds: number): string {
  if (!Number.isFinite(seconds)) return '-'
  const m = Math.floor(Math.round(seconds) / 60)
  const s = Math.round(seconds) - m * 60
  return `${m}:${String(s).padStart(2, '0')}`
}

const data = await loadWorld({ x: 2000, z: -2000 })
const line = data.line
const table = lineTimetable(line)
const world = flightWorld(data)
const rows: Record<string, number | string | boolean>[] = []
for (const leg of LEGS) {
  const a = stationPoint(line, leg.from, new Vector3())
  const b = stationPoint(line, leg.to, new Vector3())
  const track = arcOfChainage(line, b.chainage) - arcOfChainage(line, a.chainage)
  const straight = Math.hypot(b.point.x - a.point.x, b.point.z - a.point.z)
  const drop = a.point.y - b.point.y
  const run = trainRun(table, leg.from, leg.to)
  const flights: Record<'race' | 'free', BotFlight> = { race: null!, free: null! }
  for (const mode of ['race', 'free'] as const) {
    pinAir(world, leg.air)
    flights[mode] = flyLine(world, leg.line, mode === 'race')
  }
  const bot = flights.race
  rows.push({
    leg: `${leg.from} to ${leg.to}`,
    trackM: Math.round(track),
    straightM: Math.round(straight),
    dropM: Math.round(drop),
    trainS: Math.round(run),
    botS: Math.round(bot.seconds),
    botFinished: bot.finished,
    botFreeS: Math.round(flights.free.seconds),
    botLineM: Math.round(bot.distance),
    botMeanKmh: Math.round((bot.distance / bot.seconds) * 3.6),
    grazes: bot.grazes,
    crowns: bot.crowns,
    flapShare: Number(bot.flapShare.toFixed(2)),
    lowestM: Number(bot.lowest.toFixed(1)),
    headStartS: Math.round(run - bot.seconds),
  })
}
if (process.argv.includes('--json')) console.log(JSON.stringify(rows, null, 2))
else {
  console.log('| Leg | Track | Straight | Drop | Train | Bot, race mode | Bot, free flight | Head start H |')
  console.log('|---|---|---|---|---|---|---|---|')
  for (const r of rows) {
    console.log(`| ${r.leg} | ${(Number(r.trackM) / 1000).toFixed(2)} km | ${(Number(r.straightM) / 1000).toFixed(2)} km | ${r.dropM} m | ${clock(Number(r.trainS))} | ${clock(Number(r.botS))}${r.botFinished ? '' : ' (not finished)'} | ${clock(Number(r.botFreeS))} | ${clock(Number(r.headStartS))} |`)
  }
  for (const r of rows) console.log(`${r.leg}: bot line ${r.botLineM} m at ${r.botMeanKmh} km/h, grazes ${r.grazes}, crowns ${r.crowns}, beating ${Math.round(Number(r.flapShare) * 100)} %, lowest ${r.lowestM} m over the floor`)
}
