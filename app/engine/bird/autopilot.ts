/**
 * A bot that flies the eagle along a drawn line through the pure flight
 * model, for the leg measurements and the par times. It steers by bank
 * toward a point ahead on the line and asks for a climb or a descent to
 * hold each point's height over the floor. It beats its wings only while
 * stamina lasts and flow keeps it refilled, or when well under the line,
 * stoops when well over it and pulls out in time to level at its height,
 * and in race flight rides the tailwind whenever the flow meter is full.
 * Pure, no three.js, so it runs in Node.
 *
 * Units: metres, seconds, radians. World axes as in `flight.ts`.
 */
import { NO_INPUT, createEagleState, stepEagle, type EagleInput, type EagleState, type FlightWorld } from './flight'
import { EAGLE_RACE, startTailwind } from './race'

/** A point of a drawn line: world x and z, and metres over the floor to fly there, or world `y` when given. */
export interface LinePoint {
  x: number
  z: number
  above: number
  y?: number
}

export const AUTOPILOT = {
  /** Metres ahead of the nearest point of the line the bot steers at, and more per m/s. */
  aim: 22,
  aimPerSpeed: 0.8,
  /** Bank input per radian of heading error. */
  turnGain: 2.2,
  /** Climb input per metre of height error and per m/s of climb, and the most it pushes or pulls. */
  pitchGain: 1 / 10,
  pitchDamp: 0.08,
  pitchMost: 0.9,
  /** Metres under the line from which the bot beats its wings, and over it from which it stops, and the stamina it keeps in hand. */
  flapBelow: 4,
  flapStamina: 0.3,
  /** Wingbeats asked when only under the line, without the flow that refills stamina: below 0.75 they come in bursts with glides between. */
  flapLow: 1,
  /** Metres over the line from which the bot stoops; it pulls out `diveOut` metres over it, plus the room a pull-out at its speed needs (speed² / `diveRoom`). */
  diveAbove: 30,
  diveOut: 8,
  diveRoom: 80,
  /** The leg ends within this many metres of the last point, no higher than `finishAbove` over the floor. */
  finishReach: 40,
  finishAbove: 30,
  /** Step, seconds, and the longest flight before the bot gives up. */
  dt: 1 / 60,
  longest: 900,
} as const

export interface BotFlight {
  /** Seconds from the start to the finish, or to giving up. */
  seconds: number
  finished: boolean
  /** True when it came down short (an outlanding) instead. */
  outlanded: boolean
  /** Metres flown over the ground. */
  distance: number
  grazes: number
  splashes: number
  crowns: number
  /** Threads flown, bursts from close passes, and tailwinds ridden. */
  threads: number
  bursts: number
  tailwinds: number
  /** Share of the time the wings beat, and the stamina left at the end. */
  flapShare: number
  stamina: number
  /** Least height over the floor on the way, metres. */
  lowest: number
  /** Every second: x, y, z, airspeed. */
  track: number[]
}

function wrap(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a))
}

/** Index of the segment of `line` nearest (x, z) and how far along it, 0 to 1, from segment `from` on. */
function nearestOnLine(line: readonly LinePoint[], x: number, z: number, from: number): { i: number; t: number } {
  let best = { i: from, t: 0 }
  let bestD = Infinity
  // Only a little way ahead, so a line that doubles back never jumps to its far side.
  for (let i = from; i < Math.min(line.length - 1, from + 4); i++) {
    const a = line[i]!
    const b = line[i + 1]!
    const dx = b.x - a.x
    const dz = b.z - a.z
    const l2 = dx * dx + dz * dz || 1
    const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / l2))
    const d = (a.x + dx * t - x) ** 2 + (a.z + dz * t - z) ** 2
    if (d < bestD) {
      bestD = d
      best = { i, t }
    }
  }
  return best
}

/** The point `ahead` metres along `line` from segment `i` at share `t`, with its height over the floor. */
function alongLine(line: readonly LinePoint[], i: number, t: number, ahead: number): LinePoint {
  let left = ahead
  let k = i
  let s = t
  while (k < line.length - 1) {
    const a = line[k]!
    const b = line[k + 1]!
    const length = Math.hypot(b.x - a.x, b.z - a.z)
    const rest = length * (1 - s)
    if (rest >= left) {
      const u = s + left / Math.max(length, 1e-6)
      const y = a.y !== undefined && b.y !== undefined ? a.y + (b.y - a.y) * u : undefined
      return { x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u, above: a.above + (b.above - a.above) * u, y }
    }
    left -= rest
    k++
    s = 0
  }
  return line[line.length - 1]!
}

/** The bot's input to follow `line` from `state`; `progress` holds the segment it has reached and is advanced. */
export function steer(state: EagleState, line: readonly LinePoint[], world: FlightWorld, progress: { segment: number }, out: EagleInput): EagleInput {
  const a = AUTOPILOT
  const near = nearestOnLine(line, state.x, state.z, progress.segment)
  progress.segment = near.i
  const target = alongLine(line, near.i, near.t, a.aim + a.aimPerSpeed * state.airspeed)
  const want = Math.atan2(target.x - state.x, target.z - state.z)
  // Steering the track over the ground, not the heading, crabs into a crosswind so the drift does not carry the bot off the line.
  const track = Math.hypot(state.vx, state.vz) > 1 ? Math.atan2(state.vx, state.vz) : state.heading
  // A larger heading is a left turn, and a positive turn input banks right.
  out.turn = Math.max(-1, Math.min(1, -wrap(want - track) * a.turnGain))
  const here = alongLine(line, near.i, near.t, 0)
  // Over a lake the line's height counts from the water, not the lake bed.
  const floor = Math.max(world.floorAt(state.x, state.z, state.y), world.waterAt ? world.waterAt(state.x, state.z) : -Infinity)
  const height = here.y ?? floor + here.above
  out.pitch = Math.max(-a.pitchMost, Math.min(a.pitchMost, (height - state.y) * a.pitchGain - state.vy * a.pitchDamp))
  // Beats only while stamina lasts and flying close keeps it refilled, unless well over the line, or when well under the line.
  const low = height - state.y > AUTOPILOT.flapBelow
  const high = state.y - height > AUTOPILOT.flapBelow
  out.flap = state.stamina > a.flapStamina && state.flow > EAGLE_RACE.flowRefillAbove && !high ? 1 : state.stamina > a.flapStamina && low ? a.flapLow : 0
  out.brake = 0
  const over = state.y - height
  out.dive = over > (state.dive > 0.1 ? a.diveOut + state.airspeed * state.airspeed / a.diveRoom : a.diveAbove)
  if (out.dive) {
    out.pitch = 0
    out.flap = 0
  }
  if (state.race && state.flow >= 1 && state.tailwind <= 0) startTailwind(state, state.airspeed)
  return out
}

/** Where a flight starts instead of the line's first point: world metres, heading radians, airspeed m/s along the motion. */
export interface BotStart {
  x: number
  y: number
  z: number
  heading: number
  airspeed: number
  /** Vertical speed, m/s, up positive; level when left out. A drop off a perch hands over to flight already sinking. */
  vy?: number
}

/**
 * Flies `line` from its first point, at that point's height over the floor
 * and trim speed, facing the second point, or from `start` when given,
 * until `done` says so, by default within `AUTOPILOT.finishReach` metres
 * of the last point and no higher than `finishAbove` over the floor, or
 * `longest` seconds pass. `race` sets race-mode flight.
 */
export function flyLine(world: FlightWorld, line: readonly LinePoint[], race: boolean, start?: BotStart, done?: (s: EagleState) => boolean): BotFlight {
  const a = AUTOPILOT
  const first = line[0]!
  const second = line[1] ?? first
  const s = start
    ? createEagleState(start.x, start.y, start.z, start.heading, start.airspeed)
    : createEagleState(first.x, world.floorAt(first.x, first.z) + first.above, first.z, Math.atan2(second.x - first.x, second.z - first.z))
  if (start?.vy) {
    const ground = Math.sqrt(Math.max(start.airspeed * start.airspeed - start.vy * start.vy, 0))
    s.vx = Math.sin(start.heading) * ground
    s.vy = start.vy
    s.vz = Math.cos(start.heading) * ground
    s.climbAngle = Math.atan2(start.vy, ground)
  }
  s.race = race
  const last = line[line.length - 1]!
  const input: EagleInput = { ...NO_INPUT }
  const progress = { segment: 0 }
  const out: BotFlight = { seconds: 0, finished: false, outlanded: false, distance: 0, grazes: 0, splashes: 0, crowns: 0, threads: 0, bursts: 0, tailwinds: 0, flapShare: 0, stamina: 1, lowest: Infinity, track: [] }
  let beating = 0
  let nextSample = 0
  const startTime = world.time
  for (let t = 0; t < a.longest; t += a.dt) {
    world.time = startTime + t
    const x = s.x
    const z = s.z
    const hold = s.tailwind
    stepEagle(s, steer(s, line, world, progress, input), world, a.dt)
    if (s.tailwind > hold + 0.5) out.tailwinds++
    out.distance += Math.hypot(s.x - x, s.z - z)
    if (s.flap > 0.1) beating += a.dt
    const above = s.y - world.floorAt(s.x, s.z, s.y)
    out.lowest = Math.min(out.lowest, above)
    if (t >= nextSample) {
      out.track.push(s.x, s.y, s.z, s.airspeed)
      nextSample += 1
    }
    out.seconds = t + a.dt
    if (s.outland) {
      out.outlanded = true
      break
    }
    if (done ? done(s) : Math.hypot(s.x - last.x, s.z - last.z) < a.finishReach && above < a.finishAbove) {
      out.finished = true
      break
    }
  }
  world.time = startTime
  out.grazes = s.grazes
  out.splashes = s.splashes
  out.crowns = s.crowns
  out.threads = s.threaded
  out.bursts = s.bursts
  out.flapShare = beating / Math.max(out.seconds, 1e-6)
  out.stamina = s.stamina
  return out
}
