/**
 * Race-mode flight mechanics: stamina for wingbeats, flow and bursts from
 * close passes, structure threads, tailwind, and non-fatal grazes.
 * Pure, no three.js.
 *
 * Units: metres, seconds, m/s. Shares 0 to 1.
 */

export const EAGLE_RACE = {
  /** Metres kept from the floor, and more per m/s of airspeed, by the look-ahead guard. */
  clearance: 2.5,
  clearancePerSpeed: 0.04,
  /** The guard reads the floor at most this many seconds ahead. */
  lookAhead: 2,
  /** Seconds of full wingbeats a full stamina gives. */
  staminaSeconds: 12,
  /** Stamina refilled a second while gliding, and while flow is above `flowRefillAbove` (gliding or not), so flying low keeps the wings going. */
  refill: 0.02,
  flowRefill: 0.09,
  flowRefillAbove: 0.3,
  /** Once empty, wingbeats come back only at this much stamina, so an empty eagle does not stutter. */
  restartAt: 0.15,
  /** Flow fills over this many metres from a surface, most at `flowNear` and nothing past `flowFar`. */
  flowNear: 1.5,
  flowFar: 12,
  /** Flow a second at `flowNear` metres from an obstacle, flying at `flowSpeed` m/s; faster fills faster. */
  flowRate: 0.22,
  flowSpeed: 20,
  /** Share of `flowRate` each kind of surface gives: things passed close give the most, open flat ground and water the least. */
  surfaceFlow: { object: 1, built: 0.9, rock: 0.8, crowns: 0.7, ground: 0.6, water: 0.6 },
  /** The fullest each kind of surface fills the meter: skimming open ground or water keeps it near 40 %; a full meter needs passes close by. */
  surfaceFill: { object: 1, built: 0.7, rock: 0.6, crowns: 0.6, ground: 0.4, water: 0.4 },
  /** Flow lost a second, always: only flying close keeps the meter up. */
  flowDecay: 0.04,
  /** Ground steeper than this, rise per metre, counts as rock. */
  rockSlope: 0.7,
  /** Metres to each side the eagle reads for a rock face or a wall beside it. */
  sideReach: [2, 4, 6] as readonly number[],
  /** Flow a thread adds at `flowSpeed` m/s, scaled by airspeed between `threadSpeedLeast` and `threadSpeedMost` times. */
  threadFlow: 0.2,
  threadSpeedLeast: 0.5,
  threadSpeedMost: 2,
  /** Metres from a mast, pillar or coach within which passing it is heard as a whoosh. */
  passReach: 6,
  /** Metres from a mast or a gallery pillar that counts as a pass for a thread. */
  threadReach: 3.5,
  /** Beside the train at window height: metres from the coach's side, and from the windows' height, and seconds before the same train counts again. */
  trainReach: 5,
  windowBand: 1.5,
  trainAgain: 4,
  /** A close pass, within `burstReach` metres of a mast, pillar, wall, parapet, vehicle, the train, a roof, a rock face or a tree line: up to `burstSpeed` m/s of airspeed over `burstRise` seconds and `burstFlow` of the meter, all of it at `burstNear` metres or closer (as close as the guard lets the eagle skim a roof at speed), at most one every `burstAgain` seconds. Never from open ground or water. */
  burstReach: 5.5,
  burstNear: 3.5,
  burstSpeed: 3,
  burstRise: 0.4,
  burstFlow: 0.12,
  burstAgain: 0.8,
  /** Tailwind: airspeed it adds, m/s, the seconds it takes to come in and to hold, and the seconds each thread since the last tailwind adds, up to `threadHoldMax`. */
  tailwindBoost: 6,
  /** Most airspeed, m/s, a tailwind holds its boost over: tailwinds in a row stack, up to 36 m/s held. */
  tailwindBaseMost: 30,
  tailwindRise: 0.3,
  tailwindHold: 4,
  threadHold: 0.5,
  threadHoldMax: 2,
  /** A graze: seconds of tumble, the share of airspeed kept, and seconds of grace before another touch counts. */
  tumble: 1.2,
  grazeKeep: 0.65,
  grace: 1.5,
  /** Metres of the body's middle from a solid surface that counts as a touch: a wing or the feet. */
  touch: 0.5,
  /** A touch below this airspeed, m/s, or a second graze within `regraze` seconds of the last, is an outlanding instead of a graze. */
  outlandSpeed: 8,
  regraze: 3,
  /** Seconds a standing eagle takes to refill an empty stamina in race flight outside a race. */
  standRefill: 5,
  /** Water: the guard keeps the eagle this high over it; lower than `splashAt` is a splash that keeps `splashKeep` of the airspeed. Clean skimming between `waterSkimLow` and `waterSkimHigh` trims drag by up to `waterSkimDragCut`. */
  skim: 0.5,
  splashAt: 0.25,
  splashKeep: 0.8,
  waterSkimLow: 0.5,
  waterSkimHigh: 2.5,
  waterSkimDragCut: 0.28,
  /** Tree crowns: a soft graze keeps this share of airspeed and of flow. */
  canopyKeep: 0.9,
  canopyFlowKeep: 0.5,
} as const

/** What a surface is, for the graze and the sound. */
export type ObstacleKind = 'pillar' | 'mast' | 'coach' | 'wall' | 'vehicle'

/** The nearest obstacle to a path, filled by `ObstacleQuery.nearest`. */
export interface Contact {
  /** Metres from the path to the obstacle's surface; negative inside it. */
  distance: number
  /** Unit vector from the obstacle's surface toward the path's nearest point. */
  nx: number
  ny: number
  nz: number
  kind: ObstacleKind
  /** Same for the same obstacle from query to query: a mast, a gallery's pillars, or a train unit. */
  id: number
  /** Metres the nearest point of the path stands over the rail, for a coach; 0 otherwise. */
  overRail: number
  /** True for the leading car of a train, whose front is the cab. */
  lead: boolean
}

/** What the nearest surface is, for the flow it gives: an obstacle, a roof or deck, a rock face, tree crowns, open ground or water. */
export type FlowSource = keyof typeof EAGLE_RACE.surfaceFlow

/** The surfaces the eagle skims: every source but obstacles. */
export type SurfaceKind = Exclude<FlowSource, 'object'>

export function newContact(): Contact {
  return { distance: Infinity, nx: 0, ny: 1, nz: 0, kind: 'pillar', id: -1, overRail: 0, lead: false }
}

/** Obstacles the meshes are built from, as shapes the eagle can touch. */
export interface ObstacleQuery {
  /** The nearest obstacle within `reach` metres of the segment from a to b, written into `out`; false when none. */
  nearest(ax: number, ay: number, az: number, bx: number, by: number, bz: number, reach: number, out: Contact): boolean
}

/** What a race adds to the eagle's state. */
export interface RaceState {
  /** True in race mode: the closer guard, stamina, flow and grazes. False in free flight. */
  race: boolean
  /** 0 to 1; wingbeats spend it in race mode. */
  stamina: number
  /** True from empty until stamina is back to `restartAt`. */
  spent: boolean
  /** 0 to 1, from flying close; full enables the tailwind. */
  flow: number
  /** The kind of the nearest surface last step, or '' when nothing was near. */
  surface: FlowSource | ''
  /** Threads since the last tailwind. */
  threads: number
  /** Seconds of tailwind hold left, and the airspeed it adds now, m/s, over the speed it started at. */
  tailwind: number
  boost: number
  tailwindBase: number
  /** Seconds of tumble and of grace left, and seconds since the last graze. */
  tumble: number
  grace: number
  sinceGraze: number
  /** True once the eagle must come down where it is (an outlanding): its flight stops and the flown eagle lands there. Counts of outlandings. */
  outland: boolean
  outlandings: number
  /** Counts of grazes, splashes and crown touches, for the sound and the tests. */
  grazes: number
  splashes: number
  crowns: number
  /** Counts of threads, and the kind of the last. */
  threaded: number
  lastThread: '' | 'arch' | 'mast' | 'pillar' | 'train'
  /** The obstacle being passed now, so one pass counts one thread; -1 for none. */
  passing: number
  /** True while under a deck, so one arch counts once. */
  underArch: boolean
  /** Seconds since the train last counted as a thread. */
  sinceTrain: number
  /** Metres to the nearest surface, last step. */
  nearest: number
  /** Counts of close passes (within `passReach` of an obstacle, or a burst from a roof, rock face or crowns) and the airspeed of the last, m/s; of passes by a train's leading car and which train. */
  passes: number
  passSpeed: number
  cabPasses: number
  cabTrain: number
  /** The obstacle being passed within `passReach`, the least distance to it so far and whether it counted; -1 for none. With a coach, whether it is a leading car and the train. */
  closeId: number
  closest: number
  closeCounted: boolean
  closeLead: boolean
  closeTrain: number
  /** Least metres to anything that gives a burst since it came within `burstReach`, or Infinity; and whether that was a surface rather than an obstacle. */
  burstClosest: number
  burstSurface: boolean
  /** Airspeed, m/s, still to come from bursts; seconds since the last; count of bursts. */
  burstLeft: number
  sinceBurst: number
  bursts: number
  /** 0 to 1, how cleanly the eagle is skimming over water in ground effect. */
  waterSkim: number
}

export function newRaceState(): RaceState {
  return { race: false, stamina: 1, spent: false, flow: 0, surface: '', threads: 0, tailwind: 0, boost: 0, tailwindBase: 0, tumble: 0, grace: 0, sinceGraze: Infinity, outland: false, outlandings: 0, grazes: 0, splashes: 0, crowns: 0, threaded: 0, lastThread: '', passing: -1, underArch: false, sinceTrain: Infinity, nearest: Infinity, passes: 0, passSpeed: 0, cabPasses: 0, cabTrain: -1, closeId: -1, closest: Infinity, closeCounted: false, closeLead: false, closeTrain: -1, burstClosest: Infinity, burstSurface: false, burstLeft: 0, sinceBurst: Infinity, bursts: 0, waterSkim: 0 }
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/** How close `distance` metres is, 1 at `flowNear` or closer to 0 at `flowFar`. */
export function closeness(distance: number): number {
  return 1 - smoothstep(EAGLE_RACE.flowNear, EAGLE_RACE.flowFar, distance)
}

/** Flow a second gained `distance` metres from a surface of kind `source`, flying at `airspeed` m/s; never negative. */
export function flowGain(distance: number, airspeed: number, source: FlowSource): number {
  const r = EAGLE_RACE
  return r.flowRate * closeness(distance) * r.surfaceFlow[source] * Math.max(airspeed, 0) / r.flowSpeed
}

/** Net flow a second near one surface below its fill: its gain less the steady decay, so negative far from everything. */
export function flowRate(distance: number, airspeed: number, source: FlowSource = 'object'): number {
  return flowGain(distance, airspeed, source) - EAGLE_RACE.flowDecay
}

/** The meter after `dt` seconds of `gain` a second from a source whose fill is `fill`: lifted up to that fill, never pushed down from above it. */
export function fillFlow(flow: number, gain: number, fill: number, dt: number): number {
  return Math.max(flow, Math.min(fill, flow + gain * dt))
}

/**
 * Follows the nearest thing that gives a burst, `distance` metres away
 * (Infinity when none is within `burstReach`), `surface` true for a roof,
 * rock face or crowns. When the eagle leaves its reach the pass is made:
 * a burst as strong as the pass was close. Returns whether one fired.
 */
export function closeBurst(s: RaceState, distance: number, surface: boolean, earns: boolean): boolean {
  const r = EAGLE_RACE
  if (distance < r.burstReach) {
    if (distance < s.burstClosest) {
      s.burstClosest = distance
      s.burstSurface = surface
    }
    return false
  }
  const closest = s.burstClosest
  s.burstClosest = Infinity
  if (!Number.isFinite(closest) || !earns || s.sinceBurst < r.burstAgain) return false
  const share = 1 - smoothstep(r.burstNear, r.burstReach, closest)
  if (share <= 0.02) return false
  s.burstLeft = Math.min(s.burstLeft + r.burstSpeed * share, r.burstSpeed)
  s.flow = Math.min(1, s.flow + r.burstFlow * share)
  s.sinceBurst = 0
  s.bursts++
  return true
}

/** Stamina change a second in race mode at wingbeat amplitude `flap` (0 to 1). */
export function staminaRate(flap: number, flow: number): number {
  const r = EAGLE_RACE
  const refill = flow > r.flowRefillAbove ? r.flowRefill : flap < 0.05 ? r.refill : 0
  return refill - flap / r.staminaSeconds
}

/** Stamina a standing eagle gets back in `dt` seconds in race flight, so an empty one can fly again after about `standRefill` seconds. */
export function standRefill(s: RaceState, dt: number): void {
  s.stamina = Math.min(1, s.stamina + dt / EAGLE_RACE.standRefill)
  if (s.spent && s.stamina >= EAGLE_RACE.restartAt) s.spent = false
}

/** Adds one thread passed at `airspeed` m/s: flow, more the faster, and a longer next tailwind. */
export function addThread(s: RaceState, kind: RaceState['lastThread'], airspeed: number): void {
  const r = EAGLE_RACE
  const speed = Math.min(Math.max(airspeed / r.flowSpeed, r.threadSpeedLeast), r.threadSpeedMost)
  s.flow = Math.min(1, s.flow + r.threadFlow * speed)
  s.threads++
  s.threaded++
  s.lastThread = kind
}

/** Starts the tailwind if the flow meter is full; returns whether it started. The meter is spent. */
export function startTailwind(s: RaceState, airspeed: number): boolean {
  const r = EAGLE_RACE
  if (!s.race || s.flow < 1 || s.tumble > 0) return false
  s.tailwind = r.tailwindHold + Math.min(s.threads * r.threadHold, r.threadHoldMax)
  // From the airspeed now, boost and all, so a tailwind in a tailwind adds to it.
  s.tailwindBase = Math.min(Math.max(airspeed, 0), r.tailwindBaseMost)
  s.boost = 0
  s.flow = 0
  s.threads = 0
  return true
}
