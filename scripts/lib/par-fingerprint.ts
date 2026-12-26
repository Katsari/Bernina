/**
 * The fingerprint of everything the par bot's times depend on: the flight
 * model, rising air, race-mode rules, the bot, the drop, the leg data
 * without the head starts it sets, the course and the timetable. The par
 * table keeps the one it was made with, so `test:bird` sees when the
 * flight changed and par must be flown again (`npm run par -- --write`).
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')

export const PAR_SOURCES = [
  'app/engine/bird/flight.ts',
  'app/engine/bird/lift.ts',
  'app/engine/bird/race.ts',
  'app/engine/bird/autopilot.ts',
  'app/engine/bird/takeoff.ts',
  'app/engine/bird/leg-course.ts',
  'app/engine/bird/leg-race.ts',
  'app/engine/train/timetable.ts',
  'app/engine/train/departures.ts',
  'app/engine/bird/legs.json',
] as const

/** Hex SHA-256 over the sources, with each leg's `headStart` left out of `legs.json`, since par sets it. */
export function parFingerprint(): string {
  const hash = createHash('sha256')
  for (const path of PAR_SOURCES) {
    let text = readFileSync(join(ROOT, path), 'utf8')
    if (path.endsWith('legs.json')) {
      const data = JSON.parse(text) as { legs: Record<string, unknown>[] }
      for (const leg of data.legs) delete leg.headStart
      text = JSON.stringify(data)
    }
    hash.update(path).update('\0').update(text).update('\0')
  }
  return hash.digest('hex')
}
