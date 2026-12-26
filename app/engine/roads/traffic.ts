// Each car route is a closed loop; cars never overtake, and follow the one ahead
// with the intelligent driver model. A stretch too narrow for two vehicles is a
// single-lane zone run like the real traffic lights at narrow passages. Each
// direction goes round a roundabout counterclockwise, the out lane by one side
// of the island and the way back by the other.
import { HIDDEN, ROAD_FLAG, type RoadNetwork, type RouteDef } from './network'

export interface VehicleType {
  name: 'hatchback' | 'estate' | 'suv' | 'van' | 'camper' | 'postbus'
  /** Body length, width and height, and the distance between the axles, in metres. */
  length: number
  width: number
  height: number
  wheelbase: number
  share: number
  /** Top speed as a share of the limit, and the acceleration, m/s². */
  pace: number
  accel: number
}

/** The six body types. Sizes of a VW Golf, a Skoda Octavia estate, a mid SUV, a Sprinter, a coachbuilt camper and a PostAuto coach. */
export const VEHICLES: readonly VehicleType[] = [
  { name: 'hatchback', length: 4.25, width: 1.8, height: 1.46, wheelbase: 2.62, share: 0.27, pace: 1, accel: 1.5 },
  { name: 'estate', length: 4.7, width: 1.83, height: 1.48, wheelbase: 2.7, share: 0.22, pace: 1, accel: 1.4 },
  { name: 'suv', length: 4.55, width: 1.86, height: 1.68, wheelbase: 2.68, share: 0.2, pace: 0.97, accel: 1.4 },
  { name: 'van', length: 5.9, width: 2.02, height: 2.55, wheelbase: 3.66, share: 0.13, pace: 0.92, accel: 1.1 },
  { name: 'camper', length: 6.6, width: 2.3, height: 3.0, wheelbase: 3.8, share: 0.09, pace: 0.85, accel: 0.9 },
  { name: 'postbus', length: 12, width: 2.55, height: 3.3, wheelbase: 6.3, share: 0.09, pace: 0.9, accel: 0.9 },
]

const STEP = 2
/** Speed limits: open road and villages, in m/s (80 and 50 km/h). */
const OPEN_LIMIT = 22.2
const VILLAGE_LIMIT = 13.9
const ZONE_LIMIT = 8
const TUNNEL_LIMIT = 16
const TURN_LIMIT = 3
const TURN_HIDE = 4
/** Sideways acceleration a driver accepts in a curve, m/s². */
const CORNERING = 2.2
/** Braking for the limit ahead, m/s². */
const BRAKE = 1.8
/** Intelligent driver model: comfortable braking, gap at rest, time headway. */
const COMFORT = 2
const S0 = 2.5
const HEADWAY = 1.3
export const MIN_GAP = 1
const PASS_LANE = 1.4
const MERGE = 25
const ZONE_JOIN = 150
const GREEN = 20
const QUEUE = 80
const DENSITY = 1 / 260
/** The world starts this many seconds into the traffic, so the first frame shows it flowing. */
const WARM_UP = 120

export interface Loop {
  n: number
  length: number
  x: Float32Array
  y: Float32Array
  z: Float32Array
  u: Float64Array
  limit: Float32Array
  hidden: Uint8Array
  half: Float32Array
  lane: Float32Array
  cx: Float32Array
  cz: Float32Array
  gates: Gate[]
}

export interface Gate {
  enter: number
  exit: number
  zone: number
  /** 1 for the out lane, -1 for the way back. */
  dir: number
}

interface Zone {
  /** 1 or -1: that direction has green. 0: clearing, then `next` gets green. */
  phase: number
  next: number
  timer: number
  inside: [number, number]
  waiting: [number, number]
}

/** So a test and the page see the same traffic. */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Centre {
  x: number[]
  y: number[]
  z: number[]
  tx: number[]
  tz: number[]
  half: number[]
  lane: number[]
  flags: number[]
  /** Index into `RoadNetwork.rings`, or -1 off a roundabout. */
  ring: number[]
  s: number[]
}

function routeCentre(network: RoadNetwork, route: RouteDef): Centre {
  const c: Centre = { x: [], y: [], z: [], tx: [], tz: [], half: [], lane: [], flags: [], ring: [], s: [] }
  for (const part of route.parts) {
    const p = network.pieces[part.piece]!
    for (let k = 0; k < p.n; k++) {
      const i = part.reversed ? p.n - 1 - k : k
      if (c.x.length > 0 && k === 0) continue
      const sign = part.reversed ? -1 : 1
      c.x.push(p.x[i]!)
      c.y.push(p.y[i]!)
      c.z.push(p.z[i]!)
      c.tx.push(p.tx[i]! * sign)
      c.tz.push(p.tz[i]! * sign)
      c.half.push(p.half[i]!)
      c.lane.push(p.lane[i]!)
      // A segment's flags are its start vertex's; driven backward, the next vertex's.
      c.flags.push(p.flags[part.reversed ? Math.max(i - 1, 0) : i]!)
      c.ring.push(p.ring)
      const last = c.s.length - 1
      c.s.push(last < 0 ? 0 : c.s[last]! + Math.hypot(c.x[last + 1]! - c.x[last]!, c.z[last + 1]! - c.z[last]!))
    }
  }
  return c
}

function at(c: Centre, s: number): number {
  let lo = 0
  let hi = c.s.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (c.s[mid]! <= s) lo = mid
    else hi = mid
  }
  return lo
}

/** Centre samples from the node a route joins a roundabout at to the node it leaves by. */
interface RingRun {
  ring: number
  ka: number
  kb: number
}

export function buildLoop(network: RoadNetwork, route: RouteDef): Loop | null {
  const c = routeCentre(network, route)
  const total = c.s[c.s.length - 1]!
  const s0 = route.trimStart
  const s1 = total - route.trimEnd
  if (s1 - s0 < 100) return null

  // The lane each sample drives: merged into the middle near a single-lane
  // stretch, so the merge lies inside the zone.
  const count = c.s.length
  const lane = Float32Array.from(c.lane)
  const narrow: number[] = []
  for (let k = 0; k < count; k++) if (c.ring[k]! < 0 && (c.lane[k]! < PASS_LANE || c.flags[k]! & ROAD_FLAG.narrow)) narrow.push(c.s[k]!)
  if (narrow.length > 0) {
    let q = 0
    for (let k = 0; k < count; k++) {
      while (q + 1 < narrow.length && narrow[q + 1]! <= c.s[k]!) q++
      const d = Math.min(Math.abs(c.s[k]! - narrow[q]!), q + 1 < narrow.length ? Math.abs(narrow[q + 1]! - c.s[k]!) : Infinity)
      const t = Math.min(1, d / MERGE)
      if (c.ring[k]! >= 0) continue
      lane[k] = Math.min(lane[k]!, c.lane[k]! * t * t * (3 - 2 * t))
      if (c.flags[k]! & ROAD_FLAG.narrow) lane[k] = 0
    }
  }

  const xs: number[] = []
  const ys: number[] = []
  const zs: number[] = []
  const hid: number[] = []
  const lim: number[] = []
  const halves: number[] = []
  const lanes: number[] = []
  const cxs: number[] = []
  const czs: number[] = []
  const ss: number[] = []
  const dirs: number[] = []
  const sample = (s: number, side: number) => {
    const k = at(c, s)
    const k1 = Math.min(k + 1, count - 1)
    const span = c.s[k1]! - c.s[k]! || 1
    const t = Math.min(1, Math.max(0, (s - c.s[k]!) / span))
    const x = c.x[k]! + (c.x[k1]! - c.x[k]!) * t
    const z = c.z[k]! + (c.z[k1]! - c.z[k]!) * t
    const tx = c.tx[k]! + (c.tx[k1]! - c.tx[k]!) * t
    const tz = c.tz[k]! + (c.tz[k1]! - c.tz[k]!) * t
    const l = Math.hypot(tx, tz) || 1
    const o = (lane[k]! + (lane[k1]! - lane[k]!) * t) * side
    // Right of the direction of travel, x east and z south.
    xs.push(x - (tz / l) * o)
    zs.push(z + (tx / l) * o)
    ys.push(c.y[k]! + (c.y[k1]! - c.y[k]!) * t)
    const f = c.flags[k]!
    hid.push(f & HIDDEN ? 1 : 0)
    lim.push(f & (ROAD_FLAG.tunnel | ROAD_FLAG.passage) ? TUNNEL_LIMIT : f & ROAD_FLAG.village ? VILLAGE_LIMIT : OPEN_LIMIT)
    halves.push(c.half[k]! + (c.half[k1]! - c.half[k]!) * t)
    lanes.push(Math.abs(o))
    cxs.push(x)
    czs.push(z)
    ss.push(s)
    dirs.push(side)
  }
  const turn = (s: number, from: number) => {
    const k = at(c, s)
    const r = Math.max(lane[k]!, 1.5)
    const steps = Math.max(2, Math.ceil((Math.PI * r) / STEP))
    const tx = c.tx[k]! * from
    const tz = c.tz[k]! * from
    for (let q = 1; q < steps; q++) {
      const a = (Math.PI * q) / steps
      const rx = -tz
      const rz = tx
      xs.push(c.x[k]! + r * (Math.cos(a) * rx + Math.sin(a) * tx))
      zs.push(c.z[k]! + r * (Math.cos(a) * rz + Math.sin(a) * tz))
      ys.push(c.y[k]!)
      hid.push(1)
      lim.push(TURN_LIMIT)
      halves.push(c.half[k]!)
      lanes.push(r)
      cxs.push(c.x[k]!)
      czs.push(c.z[k]!)
      ss.push(s)
      dirs.push(0)
    }
  }
  const rounds: RingRun[] = []
  for (let k = 0; k < count; k++) {
    const r = c.ring[k]!
    if (r < 0) continue
    const last = rounds[rounds.length - 1]
    if (last && last.ring === r && last.kb === k - 1) last.kb = k
    // A part's first sample is the last of the part before, so the run starts at the node the road joins the ring.
    else rounds.push({ ring: r, ka: Math.max(k - 1, 0), kb: k })
  }
  /** Round the island from the run's end `side` enters by to the one it leaves by, starting and ending in the lanes of the roads either side. */
  const roundabout = (run: RingRun, side: number) => {
    const ring = network.rings[run.ring]!
    const a = run.ka
    const b = run.kb
    const from = side === 1 ? a : b
    const to = side === 1 ? b : a
    const laneIn = lane[side === 1 ? a : Math.min(b + 1, count - 1)]!
    const laneOut = lane[side === 1 ? Math.min(b + 1, count - 1) : a]!
    // Angles grow from +x toward +z, which is clockwise seen from above, so counterclockwise is decreasing.
    const start = Math.atan2(c.z[from]! - ring.z, c.x[from]! - ring.x) - laneIn / ring.radius
    const end = Math.atan2(c.z[to]! - ring.z, c.x[to]! - ring.x) + laneOut / ring.radius
    const sweep = (((start - end) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
    const steps = Math.max(2, Math.ceil((ring.radius * sweep) / STEP))
    for (let q = 0; q <= steps; q++) {
      const t = q / steps
      const a = start - sweep * t
      const x = ring.x + ring.radius * Math.cos(a)
      const z = ring.z + ring.radius * Math.sin(a)
      xs.push(x)
      zs.push(z)
      ys.push(c.y[from]! + (c.y[to]! - c.y[from]!) * t)
      hid.push(c.flags[from]! & HIDDEN ? 1 : 0)
      lim.push(VILLAGE_LIMIT)
      halves.push(c.half[from]!)
      lanes.push(0)
      cxs.push(x)
      czs.push(z)
      ss.push(c.s[from]! + (c.s[to]! - c.s[from]!) * t)
      dirs.push(side)
    }
  }
  /** Samples from `a` to `b` on the `side` lane; a roundabout on the way is driven round once. */
  const drive = (a: number, b: number, side: number) => {
    const steps = Math.ceil(Math.abs(b - a) / STEP)
    let done = -1
    for (let q = 0; q <= steps; q++) {
      const s = a + ((b - a) * q) / steps
      const r = rounds.findIndex((run) => s > c.s[run.ka]! && s < c.s[run.kb]!)
      if (r < 0) sample(s, side)
      else if (r !== done) {
        roundabout(rounds[r]!, side)
        done = r
      }
    }
  }
  drive(s0, s1, 1)
  turn(s1, 1)
  drive(s1, s0, -1)
  turn(s0, -1)

  const n = xs.length
  // Rounds the kinks where a route joins the next piece at a junction, so a
  // bus does not cut the corner; the turns keep their own shape.
  for (let pass = 0; pass < 3; pass++) {
    const sx = xs.slice()
    const sz = zs.slice()
    for (let q = 0; q < n; q++) {
      if (dirs[q] === 0 || dirs[(q + 2) % n] === 0 || dirs[(q - 2 + n) % n] === 0) continue
      let ax = 0
      let az = 0
      for (let d = -2; d <= 2; d++) {
        ax += sx[(q + d + n) % n]!
        az += sz[(q + d + n) % n]!
      }
      xs[q] = ax / 5
      zs[q] = az / 5
    }
  }
  // A car is out of sight a little before and after a turn too, so its body
  // never shows swinging across the road end.
  const hiddenNearTurn = hid.slice()
  for (let q = 0; q < n; q++) {
    if (dirs[q] !== 0) continue
    for (let d = -TURN_HIDE; d <= TURN_HIDE; d++) hiddenNearTurn[(q + d + n) % n] = 1
  }
  for (let q = 0; q < n; q++) hid[q] = hiddenNearTurn[q]!
  const u = new Float64Array(n + 1)
  for (let q = 1; q <= n; q++) {
    const p = q % n
    u[q] = u[q - 1]! + Math.hypot(xs[p]! - xs[q - 1]!, zs[p]! - zs[q - 1]!)
  }
  const length = u[n]!
  const limit = Float32Array.from(lim)
  for (let q = 0; q < n; q++) {
    const a = (q - 2 + n) % n
    const b = (q + 2) % n
    const h0 = Math.atan2(zs[q]! - zs[a]!, xs[q]! - xs[a]!)
    const h1 = Math.atan2(zs[b]! - zs[q]!, xs[b]! - xs[q]!)
    let dh = Math.abs(h1 - h0)
    if (dh > Math.PI) dh = 2 * Math.PI - dh
    const arc = Math.hypot(xs[b]! - xs[a]!, zs[b]! - zs[a]!) / 2 || 1
    if (dh > 1e-4) limit[q] = Math.min(limit[q]!, Math.sqrt((CORNERING * arc) / dh))
  }

  const zoneOf = new Int32Array(n).fill(-1)
  const runs: [number, number][] = []
  for (let k = 0; k < count; k++) {
    if (lane[k]! >= PASS_LANE || c.ring[k]! >= 0) continue
    const s = c.s[k]!
    if (s < s0 || s > s1) continue
    const last = runs[runs.length - 1]
    if (last && s - last[1] < ZONE_JOIN) last[1] = s
    else runs.push([s, s])
  }
  const gates: Gate[] = []
  runs.forEach(([a, b], z) => {
    let fromF = -1
    let toF = -1
    let fromB = -1
    let toB = -1
    for (let q = 0; q < n; q++) {
      if (dirs[q] === 0 || ss[q]! < a - 1 || ss[q]! > b + 1) continue
      zoneOf[q] = z
      limit[q] = Math.min(limit[q]!, ZONE_LIMIT)
      if (dirs[q] === 1) {
        if (fromF < 0) fromF = q
        toF = q
      } else {
        if (fromB < 0) fromB = q
        toB = q
      }
    }
    if (fromF >= 0) gates.push({ enter: u[fromF]!, exit: u[toF]!, zone: z, dir: 1 })
    if (fromB >= 0) gates.push({ enter: u[fromB]!, exit: u[toB]!, zone: z, dir: -1 })
  })
  gates.sort((g, h) => g.enter - h.enter)

  for (let pass = 0; pass < 2; pass++) {
    for (let q = n - 1; q >= 0; q--) {
      const next = (q + 1) % n
      const du = u[q + 1]! - u[q]!
      limit[q] = Math.min(limit[q]!, Math.sqrt(limit[next]! ** 2 + 2 * BRAKE * du))
    }
  }

  return {
    n,
    length,
    x: Float32Array.from(xs),
    y: Float32Array.from(ys),
    z: Float32Array.from(zs),
    u,
    limit,
    hidden: Uint8Array.from(hid),
    half: Float32Array.from(halves),
    lane: Float32Array.from(lanes),
    cx: Float32Array.from(cxs),
    cz: Float32Array.from(czs),
    gates,
  }
}

export function sampleAt(loop: Loop, u: number, guess: number): number {
  let k = guess
  if (k < 0 || k >= loop.n) k = 0
  if (loop.u[k]! > u) {
    let lo = 0
    let hi = loop.n
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (loop.u[mid]! <= u) lo = mid
      else hi = mid
    }
    return lo
  }
  while (k + 1 < loop.n && loop.u[k + 1]! <= u) k++
  return k
}

export function pointOnLoop(loop: Loop, u: number, out: Float64Array, guess = 0): number {
  const L = loop.length
  u = ((u % L) + L) % L
  const k = sampleAt(loop, u, guess)
  const k1 = (k + 1) % loop.n
  const t = (u - loop.u[k]!) / (loop.u[k + 1]! - loop.u[k]! || 1)
  out[0] = loop.x[k]! + (loop.x[k1]! - loop.x[k]!) * t
  out[1] = loop.y[k]! + (loop.y[k1]! - loop.y[k]!) * t
  out[2] = loop.z[k]! + (loop.z[k1]! - loop.z[k]!) * t
  return k
}

/** Flat arrays, one entry per car, so the frame loop allocates nothing. */
export class Traffic {
  readonly loops: Loop[]
  readonly count: number
  readonly loop: Int32Array
  readonly type: Uint8Array
  readonly u: Float64Array
  readonly v: Float32Array
  readonly leader: Int32Array
  /** A number from 0 to 1 per car: the car is on the road when it is under the share the conditions allow. */
  readonly rank: Float32Array
  /** 1 while the car is shown; switched only where nobody sees it change. */
  readonly shown: Uint8Array
  readonly nextGate: Int32Array
  readonly cursor: Int32Array
  readonly paint: Uint8Array
  private readonly zones: Zone[][]
  private readonly accel: Float32Array
  private readonly obstacle: Float32Array
  private readonly stopLine: Float64Array
  private readonly bumpX: Float32Array
  private readonly bumpZ: Float32Array
  private readonly bumpYaw: Float32Array
  private readonly bumpVx: Float32Array
  private readonly bumpVz: Float32Array
  private readonly bumpYawRate: Float32Array
  private readonly bumpTimer: Float32Array
  private clock = 0

  constructor(network: RoadNetwork, share = 1, seed = 7) {
    this.loops = network.routes.map((r) => buildLoop(network, r)).filter((l): l is Loop => l !== null)
    const rand = random(seed)
    const loopOf: number[] = []
    const types: number[] = []
    const us: number[] = []
    for (let l = 0; l < this.loops.length; l++) {
      const loop = this.loops[l]!
      const cars = Math.max(2, Math.round(loop.length * DENSITY * share))
      const spacing = loop.length / cars
      const offset = rand() * spacing
      const placed: number[] = []
      for (let k = 0; k < cars; k++) {
        let u = offset + k * spacing
        for (let tries = 0; tries < 200 && this.blockedStart(loop, u); tries++) u += STEP
        placed.push(u % loop.length)
      }
      placed.sort((a, b) => a - b)
      for (let k = 0; k < placed.length; k++) {
        if (k > 0 && placed[k]! - placed[k - 1]! < 25) continue
        if (k === placed.length - 1 && placed.length > 1 && placed[0]! + loop.length - placed[k]! < 25) continue
        loopOf.push(l)
        types.push(pickType(rand()))
        us.push(placed[k]!)
      }
    }
    this.count = us.length
    this.loop = Int32Array.from(loopOf)
    this.type = Uint8Array.from(types)
    this.u = Float64Array.from(us)
    this.v = new Float32Array(this.count)
    this.leader = new Int32Array(this.count)
    this.rank = new Float32Array(this.count)
    this.shown = new Uint8Array(this.count)
    this.nextGate = new Int32Array(this.count)
    this.cursor = new Int32Array(this.count)
    this.paint = new Uint8Array(this.count)
    this.accel = new Float32Array(this.count)
    this.obstacle = new Float32Array(this.count)
    this.stopLine = new Float64Array(this.count).fill(NaN)
    this.bumpX = new Float32Array(this.count)
    this.bumpZ = new Float32Array(this.count)
    this.bumpYaw = new Float32Array(this.count)
    this.bumpVx = new Float32Array(this.count)
    this.bumpVz = new Float32Array(this.count)
    this.bumpYawRate = new Float32Array(this.count)
    this.bumpTimer = new Float32Array(this.count)
    for (let i = 0; i < this.count; i++) {
      this.rank[i] = rand()
      this.paint[i] = Math.floor(rand() * 256)
    }
    // Order on each loop: cars were placed in order, so the next index on the same loop leads.
    let start = 0
    for (let i = 0; i <= this.count; i++) {
      if (i === this.count || this.loop[i] !== this.loop[start]) {
        for (let k = start; k < i; k++) this.leader[k] = k + 1 < i ? k + 1 : start
        start = i
      }
    }
    this.zones = this.loops.map((loop) => {
      const zones: Zone[] = []
      for (const g of loop.gates) while (zones.length <= g.zone) zones.push({ phase: 1, next: -1, timer: 0, inside: [0, 0], waiting: [0, 0] })
      return zones
    })
    for (let i = 0; i < this.count; i++) {
      const loop = this.loops[this.loop[i]!]!
      this.nextGate[i] = this.gateAhead(loop, this.u[i]! + VEHICLES[this.type[i]!]!.length / 2)
      this.v[i] = loop.limit[sampleAt(loop, this.u[i]!, 0)]! * 0.8
    }
    for (let t = 0; t < WARM_UP; t += 0.25) this.step(0.25)
  }

  private blockedStart(loop: Loop, u: number): boolean {
    const k = sampleAt(loop, u % loop.length, 0)
    if (loop.hidden[k]) return true
    for (const g of loop.gates) {
      const uu = u % loop.length
      if (uu >= g.enter - 30 && uu <= g.exit + 15) return true
    }
    return false
  }

  private gateAhead(loop: Loop, u: number): number {
    const gates = loop.gates
    for (let g = 0; g < gates.length; g++) if (gates[g]!.enter >= u) return g
    return 0
  }

  step(dt: number): void {
    if (dt <= 0) return
    // Long frames in steps, so a car never jumps past a gate or its leader.
    const steps = Math.ceil(dt / 0.1)
    const h = dt / steps
    for (let s = 0; s < steps; s++) this.advance(h)
  }

  /** Knocks an AI vehicle off its rail with skid velocity and spin, recovering cleanly after a few seconds. */
  bump(id: number, vx: number, vz: number, yawRate: number): void {
    if (id < 0 || id >= this.count) return
    const type = VEHICLES[this.type[id]!]!
    const massScale = Math.max(0.25, Math.min(1.0, 4.5 / type.length))
    this.bumpVx[id] = Math.max(-18, Math.min(18, this.bumpVx[id]! + vx * massScale))
    this.bumpVz[id] = Math.max(-18, Math.min(18, this.bumpVz[id]! + vz * massScale))
    this.bumpYawRate[id] = Math.max(-3.5, Math.min(3.5, this.bumpYawRate[id]! + yawRate * massScale))
    this.bumpTimer[id] = Math.max(this.bumpTimer[id]!, 3.2)
    this.v[id] = 0
  }

  private advance(dt: number): void {
    this.clock += dt
    this.updateLights(dt)
    const count = this.count
    for (let i = 0; i < count; i++) {
      if (this.bumpTimer[i]! > 0) {
        this.bumpTimer[i] = Math.max(0, this.bumpTimer[i]! - dt)
        this.bumpX[i] = Math.max(-7, Math.min(7, this.bumpX[i]! + this.bumpVx[i]! * dt))
        this.bumpZ[i] = Math.max(-7, Math.min(7, this.bumpZ[i]! + this.bumpVz[i]! * dt))
        this.bumpYaw[i] = this.bumpYaw[i]! + this.bumpYawRate[i]! * dt
        const skidDamp = Math.max(0, 1 - 3.4 * dt)
        this.bumpVx[i] = this.bumpVx[i]! * skidDamp
        this.bumpVz[i] = this.bumpVz[i]! * skidDamp
        this.bumpYawRate[i] = this.bumpYawRate[i]! * Math.max(0, 1 - 4.0 * dt)
        this.v[i] = 0
        continue
      }
      if (Math.abs(this.bumpX[i]!) > 1e-3 || Math.abs(this.bumpZ[i]!) > 1e-3 || Math.abs(this.bumpYaw[i]!) > 1e-3) {
        const rec = Math.max(0, 1 - 1.6 * dt)
        this.bumpX[i] = this.bumpX[i]! * rec
        this.bumpZ[i] = this.bumpZ[i]! * rec
        this.bumpYaw[i] = this.bumpYaw[i]! * rec
      }
      const loop = this.loops[this.loop[i]!]!
      const L = loop.length
      const type = VEHICLES[this.type[i]!]!
      const lead = this.leader[i]!
      const u = this.u[i]!
      const v = this.v[i]!
      const front = u + type.length / 2
      const k = sampleAt(loop, front % L, this.cursor[i]!)
      this.cursor[i] = k
      const v0 = Math.max(loop.limit[k]! * type.pace, 0.5)
      let gap = Infinity
      let dv = 0
      if (lead !== i) {
        const lt = VEHICLES[this.type[lead]!]!
        gap = (((this.u[lead]! - u) % L) + L) % L - (type.length + lt.length) / 2
        dv = v - this.v[lead]!
      }
      // A zone held by the other direction is a stopped car at its entry.
      this.stopLine[i] = NaN
      const stop = this.zoneRule(i, loop, front)
      if (stop < gap) {
        gap = stop
        dv = v
      }
      this.obstacle[i] = gap
      const star = S0 + Math.max(0, v * HEADWAY + (v * dv) / (2 * Math.sqrt(type.accel * COMFORT)))
      const g = Math.max(gap, 0.1)
      this.accel[i] = type.accel * (1 - (v / v0) ** 4 - (star / g) ** 2)
    }
    for (let i = 0; i < count; i++) {
      if (this.bumpTimer[i]! > 0) {
        this.bumpTimer[i] = Math.max(0, this.bumpTimer[i]! - dt)
        this.bumpX[i] = Math.max(-7, Math.min(7, this.bumpX[i]! + this.bumpVx[i]! * dt))
        this.bumpZ[i] = Math.max(-7, Math.min(7, this.bumpZ[i]! + this.bumpVz[i]! * dt))
        this.bumpYaw[i] = this.bumpYaw[i]! + this.bumpYawRate[i]! * dt
        const skidDamp = Math.max(0, 1 - 3.4 * dt)
        this.bumpVx[i] = this.bumpVx[i]! * skidDamp
        this.bumpVz[i] = this.bumpVz[i]! * skidDamp
        this.bumpYawRate[i] = this.bumpYawRate[i]! * Math.max(0, 1 - 4.0 * dt)
        this.v[i] = 0
        continue
      }
      if (Math.abs(this.bumpX[i]!) > 1e-3 || Math.abs(this.bumpZ[i]!) > 1e-3 || Math.abs(this.bumpYaw[i]!) > 1e-3) {
        const rec = Math.max(0, 1 - 1.6 * dt)
        this.bumpX[i] = this.bumpX[i]! * rec
        this.bumpZ[i] = this.bumpZ[i]! * rec
        this.bumpYaw[i] = this.bumpYaw[i]! * rec
      }
      const loop = this.loops[this.loop[i]!]!
      let v = this.v[i]! + this.accel[i]! * dt
      if (v < 0) v = 0
      const cap = loop.limit[this.cursor[i]!]! * VEHICLES[this.type[i]!]!.pace
      if (v > cap) v = Math.max(cap, this.v[i]! - 4 * dt)
      this.v[i] = v
      this.u[i] = (this.u[i]! + v * dt) % loop.length
      const line = this.stopLine[i]!
      if (!Number.isNaN(line)) {
        // A closed zone is never entered, however late the car saw it.
        const L = loop.length
        const half = VEHICLES[this.type[i]!]!.length / 2
        const over = (((this.u[i]! + half - line) % L) + L) % L
        if (over < L / 2) {
          this.u[i] = (((this.u[i]! - over) % L) + L) % L
          this.v[i] = 0
        }
      }
    }
    for (let i = 0; i < count; i++) {
      const lead = this.leader[i]!
      const loop = this.loops[this.loop[i]!]!
      const L = loop.length
      const type = VEHICLES[this.type[i]!]!
      if (lead !== i) {
        const lt = VEHICLES[this.type[lead]!]!
        const gap = (((this.u[lead]! - this.u[i]!) % L) + L) % L - (type.length + lt.length) / 2
        if (gap < MIN_GAP) {
          this.u[i] = (((this.u[i]! - (MIN_GAP - gap)) % L) + L) % L
          this.v[i] = Math.min(this.v[i]!, this.v[lead]!)
        }
      }
    }
  }

  /** Returns the distance to stop in, or Infinity. */
  private zoneRule(i: number, loop: Loop, front: number): number {
    const gates = loop.gates
    if (gates.length === 0) return Infinity
    const L = loop.length
    const gate = gates[this.nextGate[i]!]!
    const dist = (((gate.enter - front) % L) + L) % L
    if (dist > L / 2 || dist > QUEUE) return Infinity
    if (this.zones[this.loop[i]!]![gate.zone]!.phase === gate.dir) return Infinity
    this.stopLine[i] = (gate.enter - 1 + L) % L
    return Math.max(dist - 1, 0)
  }

  private updateLights(dt: number): void {
    for (const zones of this.zones) {
      for (const zone of zones) {
        zone.inside[0] = zone.inside[1] = 0
        zone.waiting[0] = zone.waiting[1] = 0
      }
    }
    for (let i = 0; i < this.count; i++) {
      const loop = this.loops[this.loop[i]!]!
      const gates = loop.gates
      if (gates.length === 0) continue
      const L = loop.length
      const half = VEHICLES[this.type[i]!]!.length / 2
      const u = this.u[i]!
      for (let guard = 0; guard < gates.length; guard++) {
        const gate = gates[this.nextGate[i]!]!
        const entered = (((u + half - gate.enter) % L) + L) % L < L / 2
        const out = (((u - half - gate.exit) % L) + L) % L < L / 2
        const zone = this.zones[this.loop[i]!]![gate.zone]!
        const side = gate.dir === 1 ? 0 : 1
        if (entered && out) {
          this.nextGate[i] = (this.nextGate[i]! + 1) % gates.length
          continue
        }
        if (entered) zone.inside[side]!++
        else if ((((gate.enter - u - half) % L) + L) % L < QUEUE) zone.waiting[side]!++
        break
      }
    }
    for (const zones of this.zones) {
      for (const zone of zones) {
        zone.timer += dt
        if (zone.phase !== 0) {
          const own = zone.phase === 1 ? 0 : 1
          const other = 1 - own
          const idle = zone.waiting[own] === 0 && zone.inside[own] === 0
          if (zone.waiting[other]! > 0 && (zone.timer > GREEN || idle)) {
            zone.next = -zone.phase
            zone.phase = 0
            zone.timer = 0
          }
        } else if (zone.inside[0] === 0 && zone.inside[1] === 0) {
          zone.phase = zone.next
          zone.timer = 0
        }
      }
    }
  }

  /** Writes x, y, z of the middle between the axles, the unit heading x and z, and the grade. */
  pose(i: number, out: Float64Array): void {
    const loop = this.loops[this.loop[i]!]!
    const half = VEHICLES[this.type[i]!]!.wheelbase / 2
    const u = this.u[i]!
    const k = pointOnLoop(loop, u + half, axle, this.cursor[i]!)
    const fx = axle[0]!
    const fy = axle[1]!
    const fz = axle[2]!
    pointOnLoop(loop, u - half, axle, Math.max(k - 8, 0))
    const dx = fx - axle[0]!
    const dz = fz - axle[2]!
    const run = Math.hypot(dx, dz) || 1
    let hx = dx / run
    let hz = dz / run
    const byaw = this.bumpYaw[i]!
    if (byaw !== 0) {
      const c = Math.cos(byaw)
      const s = Math.sin(byaw)
      const rx = hx * c + hz * s
      const rz = -hx * s + hz * c
      hx = rx
      hz = rz
    }
    out[0] = (fx + axle[0]!) / 2 + this.bumpX[i]!
    out[1] = (fy + axle[1]!) / 2
    out[2] = (fz + axle[2]!) / 2 + this.bumpZ[i]!
    out[3] = hx
    out[4] = hz
    out[5] = (fy - axle[1]!) / run
  }

  /** Radians, positive to the left. */
  steer(i: number): number {
    const loop = this.loops[this.loop[i]!]!
    const wheelbase = VEHICLES[this.type[i]!]!.wheelbase
    const u = this.u[i]!
    const k = pointOnLoop(loop, u + wheelbase / 2, axle, this.cursor[i]!)
    const fx = axle[0]!
    const fz = axle[2]!
    pointOnLoop(loop, u + wheelbase * 1.5, axle, k)
    const ax = axle[0]! - fx
    const az = axle[2]! - fz
    pointOnLoop(loop, u - wheelbase / 2, axle, Math.max(k - 8, 0))
    const bx = fx - axle[0]!
    const bz = fz - axle[2]!
    const turn = Math.atan2(bx * az - bz * ax, bx * ax + bz * az)
    return Math.max(-0.55, Math.min(0.55, -turn))
  }

  hiddenAt(i: number): boolean {
    const loop = this.loops[this.loop[i]!]!
    const L = loop.length
    const half = VEHICLES[this.type[i]!]!.length / 2
    const u = this.u[i]!
    const front = sampleAt(loop, (u + half) % L, this.cursor[i]!)
    if (loop.hidden[front]) return true
    const rear = sampleAt(loop, (((u - half) % L) + L) % L, Math.max(front - 8, 0))
    return loop.hidden[rear] === 1 || loop.hidden[sampleAt(loop, u, Math.max(front - 4, 0))] === 1
  }

  zoneState(l: number, z: number): { phase: number; out: number; back: number } {
    const zone = this.zones[l]![z]!
    return { phase: zone.phase, out: zone.inside[0], back: zone.inside[1] }
  }

  gapAhead(i: number): number {
    return this.obstacle[i]!
  }
}

const axle = new Float64Array(3)

function pickType(r: number): number {
  let sum = 0
  for (let t = 0; t < VEHICLES.length; t++) {
    sum += VEHICLES[t]!.share
    if (r < sum) return t
  }
  return 0
}
