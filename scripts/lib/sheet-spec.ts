/**
 * Contact sheet specs for `npm run shots -- --sheet=<name or file>`: one run
 * renders every frame of a sheet, each frame with its own place, time and
 * weather, then tiles them into one picture, a row per place.
 *
 * A spec file is JSON: `{ "frames": [{ "preset": "poschiavo", "time":
 * "golden", "weather": "rain" }, ...] }`, or `{ "poses": [...], "moods":
 * [...] }` for every pose in every mood. A frame may also give `pose`
 * (`lat,lon,above,lookLat,lookLon`), `cam` and `lookSet`. Pure, so the specs are
 * checked in Node.
 */
import { readFileSync } from 'node:fs'
import { FLIGHT_PRESETS, START_PRESET, isFlightPreset } from '../../app/engine/flight/presets'
import { WEATHERS } from '../../app/engine/weather/director'

export interface SheetFrame {
  /** A flight preset (`app/engine/flight/presets.ts`). */
  preset: string
  /** A time of day (`app/engine/weather/daylight.ts`). */
  time: string
  /** A weather (`app/engine/weather/director.ts`). */
  weather: string
  /** `lat,lon,above,lookLat,lookLon`, a camera of its own in place of the preset's. */
  pose?: string
  cam?: string
  /** Look numbers set for this frame, as `?lookSet=` takes them: `surfaces.rock.planeBend:0,surfaces.brush.colour:0`. */
  lookSet?: string
}

export interface Mood {
  time: string
  weather: string
}

export interface SheetSpec {
  frames: SheetFrame[]
  /** Frames a row of the sheet holds. */
  columns: number
}

/** The start, then the five review places. */
export const REVIEW_POSES: readonly string[] = [START_PRESET, ...FLIGHT_PRESETS.map((preset) => preset.key)]

/** Noon, sunset and night in clear weather, then rain and snow at noon. */
export const REVIEW_MOODS: readonly Mood[] = [
  { time: 'noon', weather: 'clear' },
  { time: 'golden', weather: 'clear' },
  { time: 'night', weather: 'clear' },
  { time: 'noon', weather: 'rain' },
  { time: 'noon', weather: 'snow' },
]

/** `TIMES_OF_DAY`, which lives in a module that loads three.js. */
const TIMES = new Set(['dawn', 'morning', 'noon', 'golden', 'dusk', 'night'])
const POSE = /^[-\d.]+(,[-\d.]+){4}$/

export function everyPoseInEveryMood(poses: readonly string[], moods: readonly Mood[]): SheetSpec {
  return { frames: poses.flatMap((preset) => moods.map((mood) => ({ preset, ...mood }))), columns: moods.length }
}

export const SHEETS: Record<string, SheetSpec> = {
  review: everyPoseInEveryMood(REVIEW_POSES, REVIEW_MOODS),
}

/** Problems with `spec`, one line each; empty when every frame can be shot. */
export function sheetProblems(spec: SheetSpec): string[] {
  const problems: string[] = []
  if (spec.frames.length === 0) problems.push('no frames')
  spec.frames.forEach((frame, k) => {
    if (!frame.preset && !frame.pose) problems.push(`frame ${k + 1}: no preset or pose`)
    if (frame.preset && !isFlightPreset(frame.preset)) problems.push(`frame ${k + 1}: unknown preset ${frame.preset}`)
    if (!TIMES.has(frame.time)) problems.push(`frame ${k + 1}: unknown time ${frame.time}`)
    if (!(WEATHERS as readonly string[]).includes(frame.weather)) problems.push(`frame ${k + 1}: unknown weather ${frame.weather}`)
    if (frame.pose !== undefined && !POSE.test(frame.pose)) problems.push(`frame ${k + 1}: pose is not lat,lon,above,lookLat,lookLon`)
  })
  return problems
}

/** A built-in sheet by name, or a JSON spec file by path. Throws on an unknown name or a bad file. */
export function readSheet(nameOrPath: string): SheetSpec {
  const known = SHEETS[nameOrPath]
  const spec: SheetSpec = known ?? parseSheet(JSON.parse(readFileSync(nameOrPath, 'utf8')) as unknown)
  const problems = sheetProblems(spec)
  if (problems.length > 0) throw new Error(`sheet ${nameOrPath}:\n  ${problems.join('\n  ')}`)
  return spec
}

function parseSheet(raw: unknown): SheetSpec {
  const data = raw as { frames?: SheetFrame[]; poses?: string[]; moods?: Mood[]; columns?: number }
  if (Array.isArray(data.frames)) return { frames: data.frames, columns: data.columns ?? Math.min(5, data.frames.length) }
  if (Array.isArray(data.poses) && Array.isArray(data.moods)) return everyPoseInEveryMood(data.poses, data.moods)
  throw new Error('a sheet file needs "frames", or "poses" and "moods"')
}
