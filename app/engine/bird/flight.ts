/**
 * The golden eagle's flight as a point mass with lift and drag: the player
 * banks and asks for a climb or a descent, and speed, sink and turn rate
 * follow from the bird's weight, wing and air. Pure, no three.js, so it is
 * tested in Node (`npm run test:bird`).
 *
 * Units: metres, seconds, radians, m/s. World axes: Y up. Heading 0 faces
 * world +Z and grows toward +X, the bird's own left (`anatomy.ts`), so a
 * right bank turns it to smaller headings.
 */
import { WIND_PROFILE, ridgeLift, thermalLift, windShare, type AirWorld } from './lift'
import { gustAt, type Gust } from './turbulence'
import { EAGLE_RACE, addThread, closeBurst, closeness, flowGain, newContact, newRaceState, staminaRate, fillFlow, type Contact, type ObstacleQuery, type RaceState, type SurfaceKind } from './race'

export const EAGLE_FLIGHT = {
  /** kg, an adult female (Lish et al. 2016: 5.10 kg). */
  mass: 5.1,
  /** m², the wings (0.588 m², Lish et al. 2016) plus the body between them. */
  wingArea: 0.64,
  /** m² the fanned tail adds in slow flight. */
  tailArea: 0.07,
  aspectRatio: 7,
  /** Span efficiency; the slotted wingtips cut induced drag (Tucker 1993). */
  efficiency: 1,
  /** Profile and body drag coefficient on the wing area, so the best glide is about 15 to 1 near 14.7 m/s. */
  cd0: 0.024,
  /** Highest lift coefficient, with the alula raised and the tail fanned. */
  clMax: 1.75,
  /** Lift coefficient per radian of angle of attack. */
  liftSlope: 4.6,
  /** m² of drag the folded bird adds at a full tuck, so the stoop tops out near 80 m/s. */
  tuckDragArea: 0.0125,
  /** Share of the wing area left lifting at a full tuck. */
  tuckArea: 0.12,
  /** Drag coefficient a full brake adds on the wing area: spread tail, lowered legs, raised coverts. */
  brakeDrag: 0.04,
  /** Strongest flapping thrust as a share of weight; it falls to nothing at `thrustFade` m/s. */
  thrust: 0.36,
  thrustFade: 28,
  /** Airspeed held with no input, m/s: between the slowest sink and the best glide. */
  trimSpeed: 13.5,
  /** Airspeed held braking, m/s, as when circling in a thermal. */
  slowSpeed: 10.5,
  /** Airspeed held flapping hard, m/s. */
  fastSpeed: 19,
  /** Seconds the flight path takes to follow the asked climb or descent. */
  pathTau: 0.45,
  /** Radians of climb a full pull asks for, and of descent a full push. */
  pullAngle: 0.45,
  pushAngle: 0.6,
  /** How strongly the path trades height for speed to hold the trim speed, radians per share of speed. */
  speedHold: 0.6,
  /** Steepest climb, radians, that speed above the trim speed asks for. */
  swoopAngle: 0.35,
  /** Largest load factor the eagle pulls, in g. */
  maxLoad: 3.6,
  /** Largest bank, radians, and the roll's time constant and fastest rate. */
  maxBank: 52 * (Math.PI / 180),
  rollTau: 0.32,
  rollRate: 150 * (Math.PI / 180),
  /** Seconds the wings take to fold into the dive and to open out of it. */
  foldTau: 0.5,
  openTau: 0.32,
  /** Flight path in a dive with no pitch input, radians: a long low-angled stoop (Watson, via Wikipedia). */
  diveAngle: -0.65,
  /** Wingbeats a second, in a calm burst and climbing hard (Gupta et al. 2024: 2.2 to 2.8 Hz). */
  beatRate: 2.2,
  beatRateHard: 2.8,
  /** Holding height: beats a burst, then seconds of glide before the next; golden eagles flap about 2 % of their flight time (Gupta et al. 2024). */
  burstBeats: 4,
  burstGlide: 11,
  /** Asked to climb, slow or pulling up from the ground: beats a burst and seconds of glide between (Watson, via Wikipedia: 6 to 8 deep beats, 2 to 3 s glides). */
  workBeats: 7,
  workGlide: 2.5,
  /** Holding height with no rising air: metres the eagle sinks below the height it keeps before a burst, and m/s that height then sags, so height drains slowly instead of being flapped back. */
  holdSag: 6,
  holdDrift: 0.45,
  /** Seconds ahead the floor is read along the motion, as far as `EAGLE_RACE.lookAhead`. */
  lookAhead: [0.4, 0.8, 1.3, 1.9, 2.7, 3.6] as readonly number[],
  /** Past `half - edgeTurn` metres from the middle the eagle turns back; it never passes `half - edgeLimit`. */
  edgeTurn: 3000,
  edgeLimit: 1800,
  /** Longest simulation step, s. */
  step: 1 / 120,
} as const

const G = 9.81

/**
 * The share of the wind the eagle drifts with at the wind's reference
 * height, and the most drift there, m/s. Near the ground the log profile
 * (`windShare`) leaves about a third of the wind, as E4 tuned it for the
 * whole sky; higher up the eagle drifts with more.
 */
export const WIND_DRIFT = { share: 0.6, max: 4.5 } as const

/** Metres a second the eagle drifts downwind at the reference height in a wind of `windSpeed`. */
export function driftSpeed(windSpeed: number): number {
  return Math.min(windSpeed * WIND_DRIFT.share, WIND_DRIFT.max)
}

/** Metres a second the eagle in `s` drifts downwind now: the drift at the reference height times the wind's share at its height. */
export function driftOf(s: Pick<EagleState, 'windShare'>, world: Pick<AirWorld, 'windSpeed'>): number {
  return driftSpeed(world.windSpeed) * s.windShare
}

/** What the player asks for this frame. */
export interface EagleInput {
  /** Bank right (+) or left (-), -1 to 1. */
  turn: number
  /** Climb (+) or descend (-), -1 to 1. */
  pitch: number
  /** Flap harder for speed and climb, 0 to 1. */
  flap: number
  /** Slow down: spread wings and tail, lower the legs, 0 to 1. */
  brake: number
  /** Dive boost held: the wings fold and the eagle stoops. */
  dive: boolean
}

export const NO_INPUT: Readonly<EagleInput> = { turn: 0, pitch: 0, flap: 0, brake: 0, dive: false }

/** The world the eagle flies in. */
export interface FlightWorld extends AirWorld {
  /**
   * Highest solid surface at (x, z), metres: ground and roofs, and water
   * where `waterAt` is absent. With `y`, the eagle's height, a deck it is
   * under is left out.
   */
  floorAt(x: number, z: number, y?: number): number
  /** World y of a lake or river surface at (x, z), or -Infinity; the eagle skims it at `EAGLE_RACE.skim`. */
  waterAt?(x: number, z: number): number
  /** World y of the forest's crowns at (x, z), or -Infinity, which the eagle grazes. */
  canopyAt?(x: number, z: number): number
  /** Gallery pillars, masts and coaches, which the eagle grazes and threads. */
  obstacles?: ObstacleQuery
  /** Metres to add to world y for height above sea level, for the air's density. */
  elevationOffset: number
  /** Half the world's width, metres. */
  half: number
}

/** The eagle's flight at one moment. Angles in radians. */
export interface EagleState extends RaceState {
  x: number
  y: number
  z: number
  /** Ground velocity, m/s. */
  vx: number
  vy: number
  vz: number
  /** Speed through the air, m/s. */
  airspeed: number
  heading: number
  /** Flight path through the air above the horizontal. */
  climbAngle: number
  /** Right wing down (+). */
  bank: number
  /** Heading change, rad/s; + turns left. */
  turnRate: number
  /** Lift over weight, g. */
  load: number
  /** Lift coefficient over its largest: how hard the wing works, 0 to 1. */
  effort: number
  /** Angle of attack: body nose above the flight path. */
  attack: number
  /** 0 wings open to 1 folded for a full stoop. */
  dive: number
  /** Brake held, eased, 0 to 1. */
  brake: number
  /** Wingbeat amplitude now, 0 gliding to 1 full beats. */
  flap: number
  /** Where in the wingbeat the wings are, 0 to 1: 0 top of the stroke, 0.5 about the bottom. */
  flapPhase: number
  /** Wingbeats a second now. */
  beatRate: number
  /** Rising air at the eagle, m/s: ridge lift and thermals. */
  rising: number
  /** Turbulence at the eagle: the vertical gust now, m/s (up +), and how rough the air is, 0 to 1. */
  gust: number
  bumps: number
  /** 0 to 1, how hard the terrain guard is pulling up. */
  guard: number
  /** True while the edge of the world turns the eagle back. */
  turningBack: boolean
  /** Beats in the current burst, and seconds of glide left before the next. */
  burstBeats: number
  burstRest: number
  /** True from the first beat of a height-keeping burst to its last. */
  bursting: boolean
  /** World y the eagle keeps with no pitch input; rising air carries it up. */
  holdY: number
  /** Share of the reference wind at the eagle's height over the surface under it (`windShare`). */
  windShare: number
}

export function createEagleState(x: number, y: number, z: number, heading: number, airspeed: number = EAGLE_FLIGHT.trimSpeed): EagleState {
  return {
    x, y, z, vx: Math.sin(heading) * airspeed, vy: 0, vz: Math.cos(heading) * airspeed,
    airspeed, heading, climbAngle: 0, bank: 0, turnRate: 0, load: 1, effort: 0.5, attack: 0.1,
    dive: 0, brake: 0, flap: 0, flapPhase: 0.25, beatRate: EAGLE_FLIGHT.beatRate, rising: 0, gust: 0, bumps: 0, guard: 0, turningBack: false, burstBeats: 0, burstRest: 0, bursting: false, holdY: y, windShare: 1,
    ...newRaceState(),
  }
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

/** Moves `value` toward `target` with time constant `tau`, seconds. */
function ease(value: number, target: number, tau: number, dt: number): number {
  return value + (target - value) * (1 - Math.exp(-dt / tau))
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a))
}

/** Air density at `elevation` metres above sea level, kg/m³. */
export function airDensity(elevation: number): number {
  return 1.225 * Math.exp(-elevation / 8500)
}

const INDUCED = 1 / (Math.PI * EAGLE_FLIGHT.efficiency * EAGLE_FLIGHT.aspectRatio)

/** Steady glide angle (negative, radians) at `airspeed` in still air of `density`, wings open. */
export function glideAngle(airspeed: number, density: number): number {
  const f = EAGLE_FLIGHT
  const q = 0.5 * density * airspeed * airspeed
  const cl = (f.mass * G) / (q * f.wingArea)
  const cd = f.cd0 + INDUCED * cl * cl
  return -Math.atan(cd / cl)
}

/**
 * Steps the eagle by `dt` seconds: reads the floor ahead and the rising air,
 * turns the input into bank and flight path, then integrates speed, path
 * and heading. Writes `state` and returns it.
 */
export function stepEagle(state: EagleState, input: EagleInput, world: FlightWorld, dt: number): EagleState {
  if (dt <= 0 || state.outland) return state
  // A tumbling eagle rides no rising air, so a graze never lifts it.
  const ridge = ridgeLift(world, state.x, state.y, state.z)
  state.rising = state.tumble > 0 ? 0 : ridge + thermalLift(world, state.x, state.y, state.z)
  gustAt(world, state.x, state.y, state.z, ridge, gust)
  state.gust = state.tumble > 0 ? 0 : gust.w
  state.bumps = gust.strength
  state.windShare = windAtHeight(state, world)
  if (state.race && state.spent && groundOverGlide(state, world)) {
    outland(state)
    return state
  }
  const guard = terrainGuard(state, world)
  const edge = edgeTurn(state, world)
  // A tumbling eagle does not answer the controls.
  const used = state.tumble > 0 ? NO_INPUT : input
  const x0 = state.x
  const y0 = state.y
  const z0 = state.z
  const steps = Math.ceil(dt / EAGLE_FLIGHT.step)
  for (let i = 0; i < steps && !state.outland; i++) integrate(state, used, world, dt / steps, guard, edge)
  if (!state.outland) raceSurroundings(state, world, x0, y0, z0, dt)
  return state
}

const gust: Gust = { w: 0, strength: 0 }

/**
 * True when the floor ahead, within the race look-ahead, rises above the
 * path an eagle with no wingbeats left can still glide: its glide slope
 * plus the height its speed over the slow speed can still buy.
 */
function groundOverGlide(s: EagleState, world: FlightWorld): boolean {
  const ground = Math.hypot(s.vx, s.vz)
  if (ground < 1) return false
  const sink = s.airspeed * Math.sin(-glideAngle(clamp(s.airspeed, 8, 40), airDensity(s.y + world.elevationOffset)))
  const spare = Math.max(s.airspeed * s.airspeed - EAGLE_FLIGHT.slowSpeed * EAGLE_FLIGHT.slowSpeed, 0) / (2 * G)
  for (const t of EAGLE_FLIGHT.lookAhead) {
    if (t > EAGLE_RACE.lookAhead) break
    const path = s.y + spare + (s.rising + Math.min(s.gust, 0) - sink) * t
    if (world.floorAt(s.x + s.vx * t, s.z + s.vz * t, path) + EAGLE_RACE.touch > path) return true
  }
  return false
}

/** Share of the reference wind at the eagle: its height over the floor, water or crowns under it, with that surface's roughness. */
function windAtHeight(s: EagleState, world: FlightWorld): number {
  const floor = world.floorAt(s.x, s.z, s.y)
  const water = world.waterAt ? world.waterAt(s.x, s.z) : -Infinity
  const crowns = world.canopyAt ? world.canopyAt(s.x, s.z) : -Infinity
  const p = WIND_PROFILE
  if (crowns > floor && crowns >= water) return windShare(s.y - crowns, p.crowns)
  if (water > floor) return windShare(s.y - water, p.water)
  return windShare(s.y - floor, floor - world.heightAt(s.x, s.z) > BUILT_ABOVE ? p.built : p.ground)
}

/** An outlanding: the flight stops here, and the flown eagle (`EaglePlay`) lands where it is. */
function outland(s: EagleState): void {
  s.outland = true
  s.outlandings++
  s.tumble = 0
  s.tailwind = 0
  s.boost = 0
  s.burstLeft = 0
}

/** What the eagle keeps `clear` metres above at (x, z) and height `y`, under a deck it is below; over water only `EAGLE_RACE.skim`. */
function keepAbove(world: FlightWorld, x: number, z: number, y: number, clear: number): number {
  const water = world.waterAt ? world.waterAt(x, z) : -Infinity
  return Math.max(world.floorAt(x, z, y) + clear, water + EAGLE_RACE.skim)
}

interface Guard {
  /** Least flight path angle that clears the floor ahead, radians. */
  angle: number
  /** 0 to 1, how far that angle is above what the player asks. */
  urgency: number
}

const guardOut: Guard = { angle: -Math.PI / 2, urgency: 0 }

/**
 * Reads the floor along the motion, at most `EAGLE_RACE.lookAhead` seconds
 * ahead, and says how steeply the eagle must climb to stay clear. It never
 * turns the eagle away, so it can be flown low past rock and masts in free
 * flight as in a race.
 */
function terrainGuard(s: EagleState, world: FlightWorld): Guard {
  const f = EAGLE_FLIGHT
  const ground = Math.hypot(s.vx, s.vz)
  const r = EAGLE_RACE
  const clear = r.clearance + r.clearancePerSpeed * s.airspeed
  let angle = -Math.PI / 2
  for (const t of f.lookAhead) {
    if (t > r.lookAhead) break
    const px = s.x + s.vx * t
    const pz = s.z + s.vz * t
    const top = keepAbove(world, px, pz, s.y + s.vy * t, clear)
    const distance = Math.max(ground * t, 2)
    // Sinking air carries the eagle down on top of its own path, so the path must climb that much more.
    angle = Math.max(angle, Math.atan2(top - s.y - (s.rising + Math.min(s.gust, 0)) * t, distance))
  }
  const here = keepAbove(world, s.x, s.z, s.y, clear * 0.5)
  angle = Math.max(angle, Math.atan2(here - s.y, Math.max(ground * 0.3, 2)))
  guardOut.angle = angle
  guardOut.urgency = smoothstep(-0.25, 0.1, angle - s.climbAngle)
  return guardOut
}

/** Bank, -1 to 1, that turns the eagle back toward the middle near the world's edge. */
function edgeTurn(s: EagleState, world: FlightWorld): number {
  const f = EAGLE_FLIGHT
  const out = Math.max(Math.abs(s.x), Math.abs(s.z))
  const strength = smoothstep(world.half - f.edgeTurn, world.half - f.edgeLimit, out)
  s.turningBack = strength > 0.05
  if (strength <= 0) return 0
  const home = Math.atan2(-s.x, -s.z)
  const off = wrapAngle(home - s.heading)
  // Home to the left needs a larger heading, so a left (negative) bank.
  return -clamp(off * 1.5, -1, 1) * strength
}

function integrate(s: EagleState, input: EagleInput, world: FlightWorld, dt: number, guard: Guard, edge: number): void {
  const f = EAGLE_FLIGHT
  const density = airDensity(s.y + world.elevationOffset)
  const V = s.airspeed

  // Wings fold while the dive is held and open as soon as it is let go, or when the ground comes up.
  const wantDive = input.dive && guard.urgency < 0.2 ? 1 : 0
  s.dive = ease(s.dive, wantDive, wantDive > s.dive ? f.foldTau : f.openTau, dt)
  if (s.dive < 1e-4) s.dive = 0
  s.brake = ease(s.brake, clamp(input.brake, 0, 1) * (1 - s.dive), 0.3, dt)
  const d = s.dive

  // The path asked for: hold a trim speed, pull or push on top, or stoop.
  const flapAsk = clamp(input.flap, 0, 1)
  const trim = f.trimSpeed + (f.slowSpeed - f.trimSpeed) * s.brake + (f.fastSpeed - f.trimSpeed) * flapAsk
  const pitch = clamp(input.pitch, -1, 1)
  // Left alone, the eagle keeps its height mostly by gliding and riding rising air: rising air lifts the height it keeps, it sinks a little between rare short bursts of wingbeats, and the height it keeps sags slowly while it sinks.
  const holding = Math.abs(pitch) < 0.05 && d < 0.05 && s.airspeed < trim + 4
  if (!holding || (s.y > s.holdY && s.rising > 0.3)) s.holdY = s.y
  else if (s.holdY - s.y > f.holdSag) s.holdY -= f.holdDrift * dt
  const deficit = holding ? s.holdY - s.y : 0
  const glide = glideAngle(clamp(V, 8, trim), density)
  // Fast after a stoop, the eagle swoops up and trades the speed for height.
  let path = (holding ? glide + (s.bursting ? 0.12 : 0) : glide) + clamp(f.speedHold * (V - trim) / trim, -0.3, f.swoopAngle)
  path += pitch > 0 ? pitch * f.pullAngle : pitch * f.pushAngle
  const stoop = f.diveAngle + (pitch < 0 ? pitch * 0.8 : pitch * 0.45)
  path += (stoop - path) * d
  path = Math.max(path, guard.angle)
  path = clamp(path, -1.45, 0.75)

  // Bank toward the asked turn and the edge turn.
  const turn = clamp(input.turn + edge, -1, 1)
  const bankAsk = turn * f.maxBank * (1 - 0.45 * d)
  const roll = clamp((bankAsk - s.bank) / f.rollTau, -f.rollRate, f.rollRate)
  s.bank += roll * dt

  // Lift: what the asked path needs, limited by the wing and the load the eagle accepts.
  const fanned = smoothstep(f.trimSpeed, f.slowSpeed - 1, V) * 0.6 + s.brake * 0.4
  const area = f.wingArea * (1 - (1 - f.tuckArea) * d) + f.tailArea * fanned * (1 - d)
  const q = 0.5 * density * V * V
  const pathRate = (path - s.climbAngle) / (f.pathTau * (1 + d))
  const cosBank = Math.cos(s.bank)
  const needed = (f.mass * (V * pathRate + G * Math.cos(s.climbAngle))) / Math.max(cosBank, 0.2)
  const maxLoad = f.maxLoad + guard.urgency
  const lift = clamp(needed, -0.5 * f.mass * G, Math.min(q * area * f.clMax, maxLoad * f.mass * G))
  const cl = lift / Math.max(q * area, 1e-6)
  s.load = lift / (f.mass * G)
  s.effort = clamp(cl / f.clMax, -1, 1)
  s.attack = cl / f.liftSlope

  // Flapping: when slow, when asked to climb without rising air, when asked, or to escape the ground; never folded.
  const slow = smoothstep(f.slowSpeed - 0.6, f.slowSpeed - 2.2, V)
  const climb = pitch > 0 ? pitch * clamp(1 - s.rising / 2.2, 0, 1) : 0
  // A burst starts once the eagle has sunk well below the height it keeps, and runs its few beats; rising air that carries it takes it away.
  const keep = holding && (s.bursting || deficit > f.holdSag) && s.rising < 0.8 ? 0.3 : 0
  const work = Math.max(flapAsk, slow, climb * 0.9, guard.urgency > 0.3 ? guard.urgency : 0)
  // The wings lock in a tumble; racing, also when empty or in a tailwind.
  const grounded = s.tumble > 0 || (s.race && (s.spent || s.tailwind > 0))
  const want = grounded ? 0 : Math.max(work, keep) * (1 - smoothstep(0.05, 0.3, d))
  advanceBeat(s, want, keep > work, dt)
  const thrust = f.thrust * f.mass * G * s.flap * Math.max(0, 1 - V / f.thrustFade)
  raceClocks(s, dt)

  const r = EAGLE_RACE
  let skim = 0
  if (world.waterAt && s.tumble <= 0) {
    const water = world.waterAt(s.x, s.z)
    if (water > world.floorAt(s.x, s.z, s.y)) {
      const above = s.y - water
      if (above >= r.waterSkimLow && above <= r.waterSkimHigh) {
        skim = (1 - smoothstep(r.waterSkimLow, r.waterSkimHigh, above)) * smoothstep(10, 18, V)
      }
    }
  }
  s.waterSkim = skim
  const drag = q * (area * (f.cd0 + INDUCED * cl * cl) + f.tuckDragArea * d + f.wingArea * f.brakeDrag * s.brake) * (1 - r.waterSkimDragCut * skim)
  let accel = (thrust - drag) / f.mass - G * Math.sin(s.climbAngle)
  // The tailwind holds the airspeed it started at plus its boost, whatever the drag.
  const carried = s.tailwindBase + s.boost
  if (s.boost > 0.05 && V < carried) accel += (carried - V) / TAILWIND_GRIP
  // A burst rides on top of everything else; drag takes it back.
  const burst = Math.min(s.burstLeft, (EAGLE_RACE.burstSpeed / EAGLE_RACE.burstRise) * dt)
  s.burstLeft -= burst
  s.airspeed = Math.max(V + accel * dt + burst, 4)
  s.climbAngle = clamp(s.climbAngle + ((lift * cosBank) / f.mass - G * Math.cos(s.climbAngle)) / V * dt, -1.5, 1.2)
  s.turnRate = -(lift * Math.sin(s.bank)) / (f.mass * V * Math.max(Math.cos(s.climbAngle), 0.2))
  s.heading = wrapAngle(s.heading + s.turnRate * dt)

  const along = s.airspeed * Math.cos(s.climbAngle)
  const drift = driftOf(s, world)
  const before = s.y
  s.vx = Math.sin(s.heading) * along + world.windDirection.x * drift
  s.vy = s.airspeed * Math.sin(s.climbAngle) + s.rising + s.gust
  s.vz = Math.cos(s.heading) * along + world.windDirection.z * drift
  s.x += s.vx * dt
  s.y += s.vy * dt
  s.z += s.vz * dt
  s.guard = guard.urgency
  raceTouch(s, world, before)
  clampToWorld(s, world)
}

function clampToWorld(s: EagleState, world: FlightWorld): void {
  const limit = world.half - EAGLE_FLIGHT.edgeLimit
  s.x = clamp(s.x, -limit, limit)
  s.z = clamp(s.z, -limit, limit)
}

/** m/s a graze off a pole or a pillar pushes the eagle sideways, so the next step does not touch again. */
const BOUNCE = 1.5
/** Seconds the tailwind takes to bring the airspeed up to what it carries. */
const TAILWIND_GRIP = 0.12
/** Metres over the rail of a coach's windows. */
const WINDOW_HEIGHT = 2.1
/** Metres under a deck's top, below what it would be without the eagle's height, that count as flying under an arch. */
const UNDER_ARCH = 2
/** Metres a floor stands over the terrain to count as a roof, deck or wall. */
const BUILT_ABOVE = 1
/** Metres either side the terrain's slope is read over, for rock. */
const SLOPE_STEP = 3

/** Stamina (racing only), the tailwind's boost and the tumble and grace clocks, for one step of `dt` seconds. */
function raceClocks(s: EagleState, dt: number): void {
  const r = EAGLE_RACE
  if (s.race) {
    s.stamina = clamp(s.stamina + staminaRate(s.flap, s.flow) * dt, 0, 1)
    if (s.stamina <= 0) s.spent = true
    else if (s.spent && s.stamina >= r.restartAt) s.spent = false
  }
  if (s.tailwind > 0) {
    s.tailwind = Math.max(0, s.tailwind - dt)
    s.boost = ease(s.boost, r.tailwindBoost, r.tailwindRise / 3, dt)
  } else s.boost = s.boost > 0.01 ? ease(s.boost, 0, 0.5, dt) : 0
  s.tumble = Math.max(0, s.tumble - dt)
  s.grace = Math.max(0, s.grace - dt)
  s.sinceGraze += dt
  s.sinceTrain += dt
  s.sinceBurst += dt
}

/**
 * A touch on the surface whose outward normal is `n`: a graze, or an
 * outlanding when the eagle is too slow or grazed again soon after the
 * last graze's grace.
 */
function touchSurface(s: EagleState, nx: number, ny: number, nz: number): void {
  const r = EAGLE_RACE
  if (s.airspeed < r.outlandSpeed || (s.grace <= 0 && s.sinceGraze < r.regraze)) {
    slide(s, nx, ny, nz)
    outland(s)
  } else graze(s, nx, ny, nz)
}

/** Takes out the velocity into the surface whose outward normal is `n`; never adds a climb the eagle did not have. */
function slide(s: EagleState, nx: number, ny: number, nz: number): void {
  const climb = Math.max(s.vy, 0)
  const into = s.vx * nx + s.vy * ny + s.vz * nz
  if (into < 0) {
    s.vx -= nx * into
    s.vy -= ny * into
    s.vz -= nz * into
  }
  if (s.vy > climb) s.vy = climb
}

/**
 * A graze: the eagle slides off the surface whose outward normal is `n`,
 * keeping its speed along it but never lifted by it, loses
 * `EAGLE_RACE.grazeKeep` of its airspeed and its flow, and tumbles. Within
 * the grace after one, it only slides off.
 */
function graze(s: EagleState, nx: number, ny: number, nz: number): void {
  const r = EAGLE_RACE
  const level = Math.hypot(s.vx, s.vz)
  slide(s, nx, ny, nz)
  // Square on to a pole or a pillar there is no speed along it, so the eagle glances off to the side it leaned toward.
  if (Math.abs(ny) < 0.7 && Math.hypot(s.vx, s.vz) < 0.5 * level) {
    let tx = -nz
    let tz = nx
    if (tx * s.vx + tz * s.vz < 0) {
      tx = -tx
      tz = -tz
    }
    const t = 1 / (Math.hypot(tx, tz) || 1)
    s.vx = tx * t * level + nx * BOUNCE
    s.vz = tz * t * level + nz * BOUNCE
  }
  const counts = s.grace <= 0
  const keep = counts ? r.grazeKeep : 1
  const along = Math.hypot(s.vx, s.vz)
  s.heading = along > 0.1 ? Math.atan2(s.vx, s.vz) : s.heading
  s.climbAngle = clamp(Math.atan2(s.vy, Math.max(along, 0.1)), -1.5, 1.2)
  s.airspeed = Math.max(Math.hypot(s.vx, s.vy, s.vz) * keep, 4)
  if (!counts) return
  s.grazes++
  s.sinceGraze = 0
  s.flow = 0
  s.tumble = r.tumble
  s.grace = r.grace
  s.boost = 0
  s.tailwind = 0
  s.burstLeft = 0
  s.burstClosest = Infinity
}

/** Touches with the floor and the water after a step that started at height `before`. */
function raceTouch(s: EagleState, world: FlightWorld, before: number): void {
  const r = EAGLE_RACE
  const solid = world.floorAt(s.x, s.z, s.y)
  const water = world.waterAt ? world.waterAt(s.x, s.z) : -Infinity
  if (water > solid) {
    if (s.y >= water + r.splashAt) return
    if (s.grace <= 0) {
      s.splashes++
      s.airspeed *= r.splashKeep
      s.grace = r.grace
    }
    s.y = water + r.splashAt
    if (s.vy < 0) {
      s.vy = 0
      s.climbAngle = Math.max(s.climbAngle, 0)
    }
    return
  }
  if (s.y >= solid + r.touch) return
  // A deck counts only from just under it up, so an eagle climbing into it from below meets its underside.
  if (s.y > before && world.floorAt(s.x, s.z, before) + r.touch < solid) {
    s.y = before
    touchSurface(s, 0, -1, 0)
    return
  }
  // The slope's normal from the floor a metre round, so the bounce follows the ground.
  const dx = world.floorAt(s.x + 1, s.z, s.y) - world.floorAt(s.x - 1, s.z, s.y)
  const dz = world.floorAt(s.x, s.z + 1, s.y) - world.floorAt(s.x, s.z - 1, s.y)
  const n = 1 / Math.hypot(dx * 0.5, 1, dz * 0.5)
  s.y = solid + r.touch
  touchSurface(s, -dx * 0.5 * n, n, -dz * 0.5 * n)
}

const contact = newContact()
/** Metres the distance must grow past the closest for a pass to count as made. */
const PASS_TURN = 0.4

/** Counts one pass per obstacle passed within `passReach`, when the distance starts to grow or it leaves the reach; a train's leading car also counts as a cab pass. */
function closePass(s: EagleState, near: Contact | null): void {
  const id = near ? (near.kind === 'coach' ? -2 - near.id : near.id) : -1
  if (id !== s.closeId) {
    if (s.closeId !== -1 && !s.closeCounted) countPass(s)
    s.closeId = id
    s.closest = near ? near.distance : Infinity
    s.closeCounted = false
    s.closeLead = near?.lead ?? false
    s.closeTrain = near?.kind === 'coach' ? near.id : -1
    return
  }
  if (!near) return
  if (near.lead) s.closeLead = true
  if (near.distance < s.closest) s.closest = near.distance
  else if (!s.closeCounted && near.distance > s.closest + PASS_TURN) countPass(s)
}

function countPass(s: EagleState): void {
  s.closeCounted = true
  s.passes++
  s.passSpeed = s.airspeed
  if (s.closeLead && s.closeTrain >= 0) {
    s.cabPasses++
    s.cabTrain = s.closeTrain
  }
}

const surfaceOut: { distance: number; source: SurfaceKind } = { distance: Infinity, source: 'ground' }

function builtOrRock(world: FlightWorld, x: number, z: number, floor: number): SurfaceKind {
  if (floor - world.heightAt(x, z) > BUILT_ABOVE) return 'built'
  const dx = world.heightAt(x + SLOPE_STEP, z) - world.heightAt(x - SLOPE_STEP, z)
  const dz = world.heightAt(x, z + SLOPE_STEP) - world.heightAt(x, z - SLOPE_STEP)
  return Math.hypot(dx, dz) / (2 * SLOPE_STEP) > EAGLE_RACE.rockSlope ? 'rock' : 'ground'
}

/**
 * The nearest surface that is not an obstacle and its kind: the floor
 * under the eagle, water, the forest's crowns, or a rock face or wall
 * rising beside it across its heading.
 */
function nearestSurface(s: EagleState, world: FlightWorld): typeof surfaceOut {
  const floor = world.floorAt(s.x, s.z, s.y)
  let distance = Math.max(s.y - floor, 0)
  let source = builtOrRock(world, s.x, s.z, floor)
  if (world.waterAt) {
    const water = Math.max(s.y - world.waterAt(s.x, s.z), 0)
    if (water < distance) {
      distance = water
      source = 'water'
    }
  }
  const crowns = world.canopyAt ? world.canopyAt(s.x, s.z) : -Infinity
  if (crowns > floor && Math.max(s.y - crowns, 0) < distance) {
    distance = Math.max(s.y - crowns, 0)
    source = 'crowns'
  }
  const acrossX = Math.cos(s.heading)
  const acrossZ = -Math.sin(s.heading)
  for (const d of EAGLE_RACE.sideReach) {
    if (d >= distance) break
    let found = false
    for (let side = -1; side <= 1 && !found; side += 2) {
      const x = s.x + acrossX * d * side
      const z = s.z + acrossZ * d * side
      const beside = world.floorAt(x, z, s.y)
      if (beside < s.y) continue
      distance = d
      source = builtOrRock(world, x, z, beside) === 'built' ? 'built' : 'rock'
      found = true
    }
    if (found) break
  }
  surfaceOut.distance = distance
  surfaceOut.source = source
  return surfaceOut
}

/**
 * After a step from (x0, y0, z0): grazes on gallery pillars, masts, coaches
 * and tree crowns, threads past them and under arches, bursts from close
 * passes, and flow: the most from obstacles passed close, less from roofs,
 * rock and crowns, least from open ground and water, each kind filling the
 * meter only up to its own fill, all of it faster the faster the eagle
 * flies.
 */
function raceSurroundings(s: EagleState, world: FlightWorld, x0: number, y0: number, z0: number, dt: number): void {
  const r = EAGLE_RACE
  const surface = nearestSurface(s, world)
  let skimmed: SurfaceKind = surface.source
  let skim = surface.distance
  // Under a deck: the floor with the eagle's height is well below the floor without it.
  const under = world.floorAt(s.x, s.z) - world.floorAt(s.x, s.z, s.y) > UNDER_ARCH
  // A tumbling eagle earns nothing from what it passes.
  const earns = s.tumble <= 0
  if (under && !s.underArch && earns) {
    addThread(s, 'arch', s.airspeed)
    s.passes++
    s.passSpeed = s.airspeed
  }
  s.underArch = under
  let object = Infinity
  const reach = Math.max(r.threadReach, r.trainReach, r.flowFar)
  if (world.obstacles?.nearest(x0, y0, z0, s.x, s.y, s.z, reach, contact)) {
    object = Math.max(contact.distance, 0)
    if (contact.distance < r.touch) {
      const push = r.touch - contact.distance
      s.x += contact.nx * push
      s.y += contact.ny * push
      s.z += contact.nz * push
      touchSurface(s, contact.nx, contact.ny, contact.nz)
      if (s.outland) return
    }
    if (contact.kind === 'coach') {
      if (contact.distance < r.trainReach && Math.abs(contact.overRail - WINDOW_HEIGHT) < r.windowBand && s.sinceTrain > r.trainAgain && earns) {
        addThread(s, 'train', s.airspeed)
        s.sinceTrain = 0
      }
    } else if (contact.kind !== 'pillar' && contact.kind !== 'mast') {
      s.passing = -1
    } else if (contact.distance < r.threadReach) {
      if (s.passing !== contact.id && earns) addThread(s, contact.kind, s.airspeed)
      s.passing = contact.id
    } else s.passing = -1
    closePass(s, contact.distance < r.passReach ? contact : null)
  } else {
    s.passing = -1
    closePass(s, null)
  }
  const crowns = world.canopyAt ? world.canopyAt(s.x, s.z) : -Infinity
  if (s.y < crowns) {
    skim = 0
    skimmed = 'crowns'
    if (s.grace <= 0) {
      s.crowns++
      s.airspeed *= r.canopyKeep
      s.flow *= r.canopyFlowKeep
      s.grace = r.grace
    }
  }
  s.nearest = Math.min(skim, object)
  const open = skimmed === 'ground' || skimmed === 'water'
  const passed = open ? object : Math.min(skim, object)
  if (closeBurst(s, passed < r.burstReach ? passed : Infinity, !open && skim < object, earns) && s.burstSurface) {
    s.passes++
    s.passSpeed = s.airspeed
  }
  const close = closeness(skim)
  const fromSurface = close > 0.02 ? flowGain(skim, s.airspeed, skimmed) : 0
  const fromObject = Number.isFinite(object) ? flowGain(object, s.airspeed, 'object') : 0
  s.surface = object < skim && closeness(object) > 0.02 ? 'object' : close > 0.02 ? skimmed : ''
  if (s.tumble > 0) {
    s.flow = 0
    return
  }
  // Each source lifts the meter only to its own fill, so open ground alone never fills it.
  const drained = Math.max(s.flow - r.flowDecay * dt, 0)
  s.flow = Math.min(1, fillFlow(fillFlow(drained, fromObject, r.surfaceFill.object, dt), fromSurface, r.surfaceFill[skimmed], dt))
}

/**
 * Wingbeats come in bursts of a few deep beats with glides between them,
 * as golden eagles fly; asked hard enough they beat without a pause. The
 * amplitude eases in and out, so a burst never starts or stops at once.
 */
function advanceBeat(s: EagleState, want: number, calm: boolean, dt: number): void {
  const f = EAGLE_FLIGHT
  // The glide after a burst runs out whether or not more beats are wanted, so bursts stay apart.
  if (s.burstRest > 0) s.burstRest -= dt
  const on = want > 0.12 && (s.burstRest <= 0 || want >= 0.75)
  if (!on) s.burstBeats = 0
  s.bursting = on && want < 0.75
  // Every beat is deep; the burst's few beats ease in over the first and out over the last.
  const target = on ? 0.85 + 0.15 * want : 0
  s.flap = ease(s.flap, target, target > s.flap ? 0.22 : 0.4, dt)
  if (s.flap < 1e-3 && !on) {
    s.flap = 0
    return
  }
  // Calm bursts beat slowly; only a hard climb or a fast ask speeds the beat.
  s.beatRate = f.beatRate + (f.beatRateHard - f.beatRate) * smoothstep(0.5, 1, want)
  const before = s.flapPhase
  s.flapPhase = (s.flapPhase + s.beatRate * dt) % 1
  if (s.flapPhase < before && on) {
    s.burstBeats++
    if (s.burstBeats >= (calm ? f.burstBeats : f.workBeats) && want < 0.75) {
      s.burstBeats = 0
      s.burstRest = calm ? f.burstGlide * (1.3 - want) : f.workGlide * (1.2 - want)
      s.bursting = false
    }
  }
}

/** Puts the eagle at (x, y, z) facing `heading`, flying level at trim speed, wings open. */
export function teleportEagle(s: EagleState, x: number, y: number, z: number, heading: number): EagleState {
  const race = s.race
  Object.assign(s, createEagleState(x, y, z, heading))
  s.race = race
  return s
}

/** Body pitch, nose up (+): the flight path plus the angle of attack, radians. */
export function bodyPitch(s: EagleState): number {
  return s.climbAngle + s.attack * (1 - s.dive)
}
