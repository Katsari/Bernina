// Run with `npm run test:flight`; `scripts/flights.ts` flies the same code with real input.
import { readFileSync } from 'node:fs'
import { PerformanceObserver } from 'node:perf_hooks'
import { FEEL, FlightControls, Flyer, cruiseSpeed } from '../../app/engine/flight/flyer'
import { DRAG_DEAD, DRAG_RADIUS, dragAxis } from '../../app/engine/flight/stick'
import { FLIGHT_PRESETS, flightPreset, flightStart, START_PRESET } from '../../app/engine/flight/presets'
import { THROTTLE_MAX, throttleAt, throttleAtLevel, throttleLevel, throttlePosition } from '../../app/engine/flight/throttle'
import { MIN_CLEARANCE, sampleHeight } from '../../app/engine/terrain/heightfield'
import { layOutBuildings } from '../../app/engine/systems/buildings'
import { BRIDGE_HALF_WIDTH, DECK_DEPTH, PARAPET_TOP } from '../../app/engine/systems/track/bridges'
import { CURB, GIRDER, PARAPET_WIDTH } from '../../app/engine/systems/roads/meshes'
import { roadDeckFloor } from '../../app/engine/roads/decks'
import { ROAD_FLAG } from '../../app/engine/roads/network'
import { bridgeDeckFloor } from '../../app/engine/track/decks'
import { openWorld, streamRest } from '../../app/engine/world-data'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const data = await openWorld(fetchBytes, { x: 1000, z: -6000 })
await streamRest(fetchBytes, data, { x: 1000, z: -6000 }, {})
const field = data.field
const floorAt = (x: number, z: number) => field.sampleHeight(x, z)
const DT = 1 / 60
const DEG = 180 / Math.PI

{
  const flyer = new Flyer(floorAt, { half: field.half })
  const controls = new FlightControls()
  const start = flightStart(FLIGHT_PRESETS[0]!, sampleHeight)
  flyer.teleport(start.x, start.y, start.z, start.heading, start.pitch)
  for (let i = 0; i < 20_000; i++) flyer.update(DT, controls)
  let collections = 0
  const observer = new PerformanceObserver((list) => {
    collections += list.getEntries().length
  })
  observer.observe({ entryTypes: ['gc'] })
  const heapBefore = process.memoryUsage().heapUsed
  const began = performance.now()
  const UPDATES = 1_000_000
  for (let i = 0; i < UPDATES; i++) {
    const phase = (i >> 10) & 7
    controls.turn = phase < 2 ? 1 : phase < 4 ? -1 : 0
    controls.pitch = phase === 5 ? -1 : phase === 6 ? 1 : 0
    controls.lift = phase === 7 ? -1 : 0
    if ((i & 8191) === 0) flyer.teleport(start.x, start.y, start.z, start.heading, start.pitch)
    flyer.update(DT, controls)
  }
  const heapAfter = process.memoryUsage().heapUsed
  const microseconds = ((performance.now() - began) * 1000) / UPDATES
  await new Promise((r) => setTimeout(r, 50))
  observer.disconnect()
  // The update creates no objects. What V8 still does is box a float that
  // a call returns when the callee was not inlined, 16 bytes each, and those
  // add up to an occasional young-generation sweep. The budget is at most one
  // per 10 minutes of flight at 60 fps.
  const updatesPerCollection = collections > 0 ? UPDATES / collections : Infinity
  const minutes = updatesPerCollection / 60 / 60
  check(
    'Flyer.update creates no objects (at most one minor GC per 10 min at 60 fps)',
    minutes >= 10,
    `${UPDATES} updates, ${collections} minor collections, one per ${minutes.toFixed(0)} min of flight, ${microseconds.toFixed(1)} us per update, heap ${((heapAfter - heapBefore) / 1024) | 0} KB`,
  )
  check('the swept floor never needed the hard clamp', flyer.clampCount === 0, `clamps ${flyer.clampCount}`)
}

{
  check('cruise 15 m/s low', Math.abs(cruiseSpeed(20) - 15) < 0.01, `${cruiseSpeed(20).toFixed(1)} m/s at 20 m`)
  check('cruise 120 m/s high', Math.abs(cruiseSpeed(1500) - 120) < 0.01, `${cruiseSpeed(1500).toFixed(1)} m/s at 1500 m`)
  let monotonic = true
  for (let h = 50; h < 1000; h += 10) if (cruiseSpeed(h + 10) < cruiseSpeed(h)) monotonic = false
  check('cruise speed rises smoothly with height', monotonic, `${cruiseSpeed(200).toFixed(0)} m/s at 200 m, ${cruiseSpeed(500).toFixed(0)} at 500 m`)

  const flyer = new Flyer(() => 0, { half: field.half })
  const controls = new FlightControls()
  flyer.teleport(0, 1500, 0, 0, 0)
  controls.throttle = 1
  let t = 0
  while (flyer.throttle < FEEL.maxThrottle && t < 10) {
    flyer.update(DT, controls)
    t += DT
  }
  controls.throttle = 0
  const target = FEEL.highSpeed * FEEL.maxThrottle
  const from = flyer.speed
  let reach = 0
  while (flyer.speed < from + (target - from) * 0.95 && reach < 10) {
    flyer.update(DT, controls)
    reach += DT
  }
  check('throttle W takes 1 s to double', Math.abs(t - 1) < 0.05, `${t.toFixed(2)} s from 1x to 2x`)
  check('speed reaches 95 % of a new target in about 2 s', reach > 0.4 && reach < 2.5, `${reach.toFixed(2)} s for the rest after the throttle stopped`)

  flyer.teleport(0, 1500, 0, 0, 0)
  controls.turn = 1
  let rateAt04 = 0
  let prev = flyer.heading
  let maxRate = 0
  let maxBank = 0
  for (let i = 1; i <= 360; i++) {
    flyer.update(DT, controls)
    let d = flyer.heading - prev
    if (d > Math.PI) d -= 2 * Math.PI
    if (d < -Math.PI) d += 2 * Math.PI
    const rate = Math.abs(d) / DT
    prev = flyer.heading
    if (i === 24) rateAt04 = rate
    maxRate = Math.max(maxRate, rate)
    maxBank = Math.max(maxBank, Math.abs(flyer.bank))
  }
  controls.turn = 0
  let levelTime = 0
  while (Math.abs(flyer.bank) > 1 / DEG && levelTime < 5) {
    flyer.update(DT, controls)
    levelTime += DT
  }
  check('turn eases in over 0.4 s', rateAt04 * DEG > 40, `${(rateAt04 * DEG).toFixed(1)} deg/s after 0.4 s`)
  check('turn rate at most 45 deg/s', maxRate * DEG <= 45.01, `${(maxRate * DEG).toFixed(1)} deg/s`)
  check('bank at most 15 deg', maxBank * DEG <= 15.01, `${(maxBank * DEG).toFixed(1)} deg`)
  check('bank levels in about 1 s', levelTime < 1.3, `${levelTime.toFixed(2)} s to under 1 deg`)

  controls.pitch = 1
  for (let i = 0; i < 300; i++) flyer.update(DT, controls)
  const up = flyer.pitch
  controls.pitch = -1
  for (let i = 0; i < 300; i++) flyer.update(DT, controls)
  const down = flyer.pitch
  controls.pitch = 0
  check('pitch limited to 30 deg', up * DEG <= 30.01 && down * DEG >= -30.01, `${(up * DEG).toFixed(1)} / ${(down * DEG).toFixed(1)} deg`)
}

{
  const samples = [0, DRAG_DEAD, DRAG_DEAD + 1, 40, 80, DRAG_RADIUS, DRAG_RADIUS * 3]
  const values = samples.map(dragAxis)
  check('drag: nothing inside the dead zone', values[0] === 0 && values[1] === 0, values.slice(0, 2).join(', '))
  check('drag: full input at the radius and past it', values[5] === 1 && values[6] === 1, `${values[5]}, ${values[6]}`)
  check('drag: grows with the offset, gently near the centre', values.every((v, i) => i === 0 || v >= values[i - 1]!) && values[3]! < 40 / DRAG_RADIUS, values.map((v) => v.toFixed(3)).join(', '))
  check('drag: symmetric', dragAxis(-60) === -dragAxis(60), `${dragAxis(-60)} / ${dragAxis(60)}`)

  const flyer = new Flyer(floorAt, { half: field.half })
  const controls = new FlightControls()
  flyer.teleport(0, 1500, 0, 0, 0)
  controls.dragTurn = dragAxis(DRAG_RADIUS)
  let prev = flyer.heading
  let maxRate = 0
  for (let i = 0; i < 180; i++) {
    flyer.update(DT, controls)
    let d = flyer.heading - prev
    if (d > Math.PI) d -= 2 * Math.PI
    if (d < -Math.PI) d += 2 * Math.PI
    maxRate = Math.max(maxRate, Math.abs(d) / DT)
    prev = flyer.heading
  }
  check('drag: a full drag turns right at the key rate', flyer.heading < 0 && Math.abs(maxRate * DEG - 45) < 0.5, `${(maxRate * DEG).toFixed(1)} deg/s`)
  check('drag: counts as input, so a held review start lets go', controls.active())
  controls.release()
  check('drag: release drops it', controls.dragTurn === 0 && !controls.active())

  flyer.throttle = 1
  controls.throttleSteps = 0.5
  flyer.update(DT, controls)
  check('wheel: throttle steps apply once and are consumed', Math.abs(flyer.throttle - Math.SQRT2) < 1e-9 && controls.throttleSteps === 0, flyer.throttle.toFixed(3))
}

{
  const round = [0, 0.05, 0.25, 0.7, 1, 2].map((t) => throttleAt(throttlePosition(t)))
  check('throttle scale: a throttle survives the round trip', round.every((t, i) => Math.abs(t - [0, 0.05, 0.25, 0.7, 1, 2][i]!) < 1e-9), round.map((t) => t.toFixed(3)).join(', '))
  check('throttle scale: the lever runs from the hover to the top', throttleLevel(0) === 0 && Math.abs(throttleLevel(THROTTLE_MAX) - 1) < 1e-12 && throttleAtLevel(0) === 0, '')
  const below = (throttleAt(-1e-4) - throttleAt(-2e-4)) / 1e-4
  const above = (throttleAt(2e-4) - throttleAt(1e-4)) / 1e-4
  check('throttle scale: no jolt at the knee', Math.abs(below - above) / above < 0.01, `${below.toFixed(4)} / ${above.toFixed(4)} per unit`)

  const flyer = new Flyer(() => 0, { half: field.half })
  const controls = new FlightControls()
  flyer.throttle = 1
  flyer.teleport(0, 400, 0, 0, 0)
  controls.throttle = -1
  let t = 0
  while (flyer.throttle > 0 && t < 10) {
    flyer.update(DT, controls)
    t += DT
  }
  controls.throttle = 0
  check('S slows to a hover: throttle 0 in under 4 s from cruise', flyer.throttle === 0 && t < 4, `${t.toFixed(2)} s`)
  for (let i = 0; i < 6 * 60; i++) flyer.update(DT, controls)
  const x0 = flyer.position.x
  const z0 = flyer.position.z
  let lo = Infinity
  let hi = -Infinity
  let maxRoll = 0
  let maxReadout = 0
  for (let i = 0; i < 10 * 60; i++) {
    flyer.update(DT, controls)
    lo = Math.min(lo, flyer.position.y)
    hi = Math.max(hi, flyer.position.y)
    maxRoll = Math.max(maxRoll, Math.abs(flyer.bank))
    maxReadout = Math.max(maxReadout, Math.round(flyer.velocity.length() * 3.6))
  }
  const moved = Math.hypot(flyer.position.x - x0, flyer.position.z - z0)
  check('hover: stands in place and reads 0 km/h', moved < 0.5 && maxReadout === 0, `${moved.toFixed(2)} m in 10 s, readout up to ${maxReadout} km/h`)
  check('hover: a gentle bob and roll keep it alive', hi - lo > 0.3 && hi - lo < 1 && maxRoll * DEG > 0.5 && maxRoll * DEG < 2, `bob ${(hi - lo).toFixed(2)} m, roll ${(maxRoll * DEG).toFixed(2)} deg`)
  controls.turn = 1
  let bank = 0
  for (let i = 0; i < 3 * 60; i++) {
    flyer.update(DT, controls)
    bank = Math.max(bank, Math.abs(flyer.bank))
  }
  controls.turn = 0
  check('hover: turns on the spot, nearly flat', bank * DEG < 15 * 0.3 + 1.3 && flyer.speed < 0.1, `bank ${(bank * DEG).toFixed(1)} deg`)
  controls.throttle = 1
  let knee = 0
  let prev = flyer.throttle
  let smooth = true
  while (flyer.throttle < 0.25 && knee < 5) {
    flyer.update(DT, controls)
    knee += DT
    if (flyer.throttle < prev) smooth = false
    prev = flyer.throttle
  }
  check('W from a hover: a quarter of cruise in about 1.4 s, rising all the way', smooth && Math.abs(knee - 1 / Math.LN2) < 0.1, `${knee.toFixed(2)} s`)
  controls.throttle = -1
  flyer.teleport(0, 12, 0, 0, 0)
  for (let i = 0; i < 20 * 60; i++) flyer.update(DT, controls)
  check('hover just over the floor: no hard clamp', flyer.clampCount === 0 && flyer.throttle === 0, `clamps ${flyer.clampCount}`)
}

{
  const buildings = layOutBuildings(data.buildings!, field).layout
  const decks = bridgeDeckFloor(data.line, BRIDGE_HALF_WIDTH, PARAPET_TOP, DECK_DEPTH)
  const roadDecks = roadDeckFloor(data.roads.pieces, CURB + PARAPET_WIDTH, GIRDER)
  const floor = (x: number, z: number, y?: number) => Math.max(field.sampleHeight(x, z), buildings.topAt(x, z), decks(x, z, y), roadDecks(x, z, y))
  const R = FEEL.floorClearance
  /** Metres from the eye down to the floor straight under it; the eye includes the hover bob. */
  const clearance = (flyer: Flyer, at = floor) => flyer.position.y - at(flyer.position.x, flyer.position.z)
  const run = (flyer: Flyer, controls: FlightControls, seconds: number, dt: number, each?: (t: number) => void) => {
    for (let t = 0; t < seconds; t += dt) {
      flyer.update(dt, controls)
      each?.(t)
    }
  }

  // Rolling ground: bumps up to 3.9 m on waves of 17 to 61 m, over a gentle tilt.
  const bumpy = (x: number, z: number) => 1.8 * Math.sin(x / 9.7) * Math.cos(z / 13.1) + 1.2 * Math.sin((x + z) / 5.3) + 0.9 * Math.cos(x / 2.7 - z / 3.9) + 0.002 * x
  {
    const flyer = new Flyer(bumpy, { half: field.half })
    const controls = new FlightControls()
    flyer.throttle = 1
    flyer.teleport(0, 8, 0, 0.4, 0)
    const y0 = flyer.position.y
    let drift = 0
    let least = Infinity
    run(flyer, controls, 30, DT, () => {
      drift = Math.max(drift, Math.abs(flyer.position.y - y0))
      least = Math.min(least, clearance(flyer, bumpy))
    })
    const went = Math.hypot(flyer.position.x, flyer.position.z)
    check('hands off over rolling ground: the height holds for 30 s', drift < 1e-3 && went > 300, `drift ${drift.toFixed(4)} m over ${went.toFixed(0)} m, least clearance ${least.toFixed(2)} m`)

    controls.lift = -1
    run(flyer, controls, 1.2, DT)
    controls.lift = 0
    run(flyer, controls, 1, DT)
    const y1 = flyer.position.y
    let rose = 0
    run(flyer, controls, 20, DT, () => {
      if (!flyer.touching) rose = Math.max(rose, flyer.velocity.y * DT)
    })
    check('after a descent it stays down: no climb while clear of the floor', rose < 1e-4, `ended ${(y1 - y0).toFixed(2)} m under the start, rose ${rose.toFixed(4)} m a frame at most while clear`)
  }

  {
    // A flat meadow by the Flaz under Pontresina.
    const [x, z] = [2250, -4375]
    const flyer = new Flyer(floor, { half: field.half })
    const controls = new FlightControls()
    flyer.throttle = 0
    flyer.teleport(x, floor(x, z) + 12, z, 0, 0)
    controls.lift = -1
    let landed = -1
    run(flyer, controls, 10, DT, (t) => {
      if (landed < 0 && clearance(flyer) < R + 0.4) landed = t
    })
    controls.lift = 0
    let lo = Infinity
    let hi = -Infinity
    let clipped = 0
    run(flyer, controls, 10, DT, () => {
      const c = clearance(flyer)
      lo = Math.min(lo, c)
      hi = Math.max(hi, c)
      if (flyer.nearLimit * 1.6 > c) clipped++
    })
    check(
      'descend to the floor: it settles and hovers at 0.5 m, the near plane inside that',
      landed > 0 && lo >= R - 1e-3 && lo < R + 0.02 && hi < R + 0.4 && clipped === 0 && flyer.clampCount === 0,
      `down from 12 m in ${landed.toFixed(1)} s, then ${lo.toFixed(3)} to ${hi.toFixed(3)} m with the bob, near plane ${flyer.nearLimit} m`,
    )

    flyer.throttle = 1
    controls.lift = -1
    const heights: number[] = []
    run(flyer, controls, 20, DT, (t) => {
      if (t >= 3) heights.push(clearance(flyer))
    })
    controls.lift = 0
    heights.sort((a, b) => a - b)
    const median = heights[heights.length >> 1]!
    check(
      'held down at cruise, it skims the ground',
      heights[0]! >= R - 1e-3 && median < R + 0.5 && flyer.clampCount === 0,
      `clearance ${heights[0]!.toFixed(2)} m least, ${median.toFixed(2)} m median, ${heights[heights.length - 1]!.toFixed(2)} m most at ${flyer.speed.toFixed(0)} m/s`,
    )
  }

  {
    // A 60 m face at 72 degrees across the path, flown into 35 degrees off square.
    const face = (x: number, _z: number) => Math.min(60, Math.max(0, (x - 100) * 3))
    const flyer = new Flyer(face, { half: field.half })
    const controls = new FlightControls()
    flyer.throttle = 2
    flyer.teleport(0, 3, 0, -Math.PI / 2 + 0.61, 0)
    let least = Infinity
    let deepest = 0
    run(flyer, controls, 20, DT, () => {
      least = Math.min(least, clearance(flyer, face))
      deepest = Math.max(deepest, flyer.position.x)
    })
    const along = -flyer.position.z
    check(
      'into a steep face: it slides along it, never into it',
      least >= R - 1e-3 && along > 150 && deepest < 102 && flyer.clampCount === 0,
      `least ${least.toFixed(2)} m, went ${along.toFixed(0)} m along, deepest x ${deepest.toFixed(2)} m, now ${flyer.speed.toFixed(0)} m/s asked`,
    )

    const wall = (x: number, _z: number) => (x > 100 ? 25 : 0)
    const low = new Flyer(wall, { half: field.half })
    low.throttle = 1
    low.teleport(0, 4, 0, -Math.PI / 2 + 0.61, 0)
    let inside = 0
    run(low, controls, 20, DT, () => {
      if (low.position.x > 100 - R + 1e-3 && low.position.y < 25 + R - 1e-3) inside++
    })
    check('into a wall: it slides along it at its height', inside === 0 && -low.position.z > 150 && Math.abs(low.position.y - 4) < 0.01, `x ${low.position.x.toFixed(2)}, y ${low.position.y.toFixed(2)}, ${(-low.position.z).toFixed(0)} m along`)
  }

  {
    // From 1200 m up, full throttle cruises at 240 m/s; the dive holds the nose down and descends.
    const tower = (x: number) => (Math.abs(x - 600) < 0.2 ? 1500 : 0)
    const cases: [string, (x: number, z: number) => number, number, number, number, number][] = [
      // name, floor, x, z, heading, seconds
      ['the line at Alp Grum', floor, -8023, -1223, 0, 40],
      ['the Morteratsch glacier', floor, -5500, -8750, Math.PI, 40],
      ['a 1500 m tower 0.4 m thick', tower, 0, 0, -Math.PI / 2, 10],
    ]
    for (const [name, at, x, z, heading, seconds] of cases) {
      for (const hitch of [DT, 0.4]) {
        const flyer = new Flyer(at, { half: field.half })
        const controls = new FlightControls()
        flyer.throttle = FEEL.maxThrottle
        flyer.teleport(x, at(x, z) + 1200, z, heading, -FEEL.maxPitch)
        Object.assign(controls, { pitch: -1, lift: -1 })
        let least = Infinity
        let fastest = 0
        let fastLow = 0
        run(flyer, controls, seconds, hitch, () => {
          const c = clearance(flyer, at)
          least = Math.min(least, c)
          const v = flyer.velocity.length()
          fastest = Math.max(fastest, v)
          if (c < 20) fastLow = Math.max(fastLow, v)
        })
        check(
          `full speed dive at ${name}, ${hitch === DT ? '60 fps' : '400 ms frames'}: never under the floor`,
          least >= R - 1e-3 && flyer.clampCount === 0 && fastest > 200,
          `least ${least.toFixed(3)} m, up to ${fastest.toFixed(0)} m/s, ${fastLow.toFixed(0)} m/s under 20 m, hard clamps ${flyer.clampCount}`,
        )
      }
    }
    // At 240 m/s in 400 ms frames the look-ahead reads 60 m and 120 m ahead, past the tower, so only the sweep can stop it.
    const blade = new Flyer(tower, { half: field.half })
    const controls = new FlightControls()
    blade.throttle = FEEL.maxThrottle
    blade.teleport(500, 1200, 0, -Math.PI / 2, 0)
    const bladeSpeed = blade.velocity.length()
    run(blade, controls, 3, 0.4)
    check('a thin tower stops a 240 m/s flyer even in 400 ms frames', bladeSpeed > 239 && blade.position.x < 600, `${bladeSpeed.toFixed(0)} m/s, stopped at x ${blade.position.x.toFixed(2)} m`)
  }

  {
    const roofs = [11869 + 250, 15361]
    let best: [number, number, number] | null = null
    for (let dx = -200; dx <= 200 && !best; dx += 2) {
      for (let dz = -200; dz <= 200; dz += 2) {
        const top = buildings.topAt(roofs[0]! + dx, roofs[1]! + dz)
        if (top - field.sampleHeight(roofs[0]! + dx, roofs[1]! + dz) > 6) {
          best = [roofs[0]! + dx, roofs[1]! + dz, top]
          break
        }
      }
    }
    const span = data.line.bridges.reduce((a, b) => {
      const mid = (s: { start: number; end: number }) => {
        const k = data.line.chainages.findIndex((c) => c >= (s.start + s.end) / 2)
        return data.line.points[k * 3 + 1]! - field.sampleHeight(data.line.points[k * 3]!, data.line.points[k * 3 + 2]!)
      }
      return mid(b) > mid(a) ? b : a
    })
    const k = data.line.chainages.findIndex((c) => c >= (span.start + span.end) / 2)
    const deck: [number, number, number] = [data.line.points[k * 3]!, data.line.points[k * 3 + 2]!, data.line.points[k * 3 + 1]! + PARAPET_TOP]
    // The road bridge standing highest over its ground, at its middle point.
    let road: [number, number, number] | null = null
    let roadAbove = 0
    for (const piece of data.roads.pieces) {
      for (let i = 0; i + 1 < piece.n; i++) {
        if (!(piece.flags[i]! & ROAD_FLAG.bridge) || !(piece.flags[i + 1]! & ROAD_FLAG.bridge)) continue
        const above = piece.y[i]! - field.sampleHeight(piece.x[i]!, piece.z[i]!)
        if (above > roadAbove) {
          roadAbove = above
          road = [piece.x[i]!, piece.z[i]!, piece.y[i]!]
        }
      }
    }
    for (const [name, spot] of [['a roof', best], [`the ${span.name || 'highest'} bridge deck`, deck], ['the highest road bridge', road]] as const) {
      if (!spot) {
        check(`${name}: found`, false)
        continue
      }
      const [x, z, top] = spot
      const flyer = new Flyer(floor, { half: field.half })
      const controls = new FlightControls()
      flyer.throttle = 0
      flyer.teleport(x, top + 15, z, 0, 0)
      controls.lift = -1
      run(flyer, controls, 10, DT)
      controls.lift = 0
      run(flyer, controls, 3, DT)
      const over = flyer.position.y - top
      const ground = flyer.position.y - field.sampleHeight(flyer.position.x, flyer.position.z)
      check(`${name} is floor: the flyer rests on it`, over >= R - 1e-3 && over < R + 0.4 && ground > R + 2, `${over.toFixed(2)} m over it, ${ground.toFixed(1)} m over the ground`)
    }

    // Across the viaduct, level, halfway between the ground and the deck: the deck over the eye is no floor.
    {
      const [x, z, top] = deck
      const tx = data.line.points[k * 3 + 3]! - data.line.points[k * 3]!
      const tz = data.line.points[k * 3 + 5]! - data.line.points[k * 3 + 2]!
      const heading = Math.atan2(tz, -tx)
      const across = 30
      const y = (top + field.sampleHeight(x, z)) / 2
      const flyer = new Flyer(floor, { half: field.half })
      const controls = new FlightControls()
      flyer.throttle = 0
      flyer.teleport(x + Math.sin(heading) * across, y, z + Math.cos(heading) * across, heading, 0)
      let highest = -Infinity
      controls.throttle = 1
      run(flyer, controls, 2, DT)
      controls.throttle = 0
      run(flyer, controls, 20, DT, () => {
        const p = flyer.position
        if (Math.hypot(p.x - x, p.z - z) < BRIDGE_HALF_WIDTH) highest = Math.max(highest, p.y)
      })
      const beyond = Math.hypot(flyer.position.x - x, flyer.position.z - z)
      const passed = highest > -Infinity && highest < top - DECK_DEPTH
      check(`under the ${span.name || 'highest'} viaduct: the flyer passes beneath its deck`, passed && beyond > BRIDGE_HALF_WIDTH,
        `${(top - y).toFixed(1)} m under the deck at the start, highest under it ${Number.isFinite(highest) ? (top - highest).toFixed(1) + ' m below' : 'never there'}, ${beyond.toFixed(0)} m past its middle`)
    }
  }
}

{
  const out: [string, number][] = [['north', 0], ['west', Math.PI / 2], ['south', Math.PI], ['east', -Math.PI / 2], ['south-east corner', (-3 * Math.PI) / 4]]
  const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
  for (const [name, heading] of out) {
    const flyer = new Flyer(floorAt, { half: field.half })
    const controls = new FlightControls()
    flyer.teleport(0, 4200, 0, heading, 0)
    flyer.throttle = FEEL.maxThrottle
    let closest = Infinity
    let hinted = false
    for (let i = 0; i < 120 * 60; i++) {
      controls.mouseX = -wrap(heading - flyer.heading) / FEEL.mouseRadiansPerPixel / 20
      flyer.update(DT, controls)
      const p = flyer.position
      closest = Math.min(closest, field.half - Math.max(Math.abs(p.x), Math.abs(p.z)))
      if (flyer.turningBack) hinted = true
    }
    check(
      `edge ${name}: stays ${FEEL.edgeLimit} m inside against the mouse, hint shown`,
      closest >= FEEL.edgeLimit - 1 && hinted,
      `closest ${closest.toFixed(0)} m inside the edge`,
    )
  }
  const stations = data.line.stations
  for (const st of [stations[0]!, stations[stations.length - 1]!]) {
    const [sx, , sz] = st.world
    const flyer = new Flyer(floorAt, { half: field.half })
    const controls = new FlightControls()
    const radius = 2000
    // Start due north of the station heading west, so a left turn circles it.
    flyer.teleport(sx, 4200, sz - radius, Math.PI / 2, 0)
    flyer.throttle = FEEL.maxThrottle
    let hinted = false
    let farthest = 0
    let swept = 0
    let last = Math.atan2(flyer.position.x - sx, flyer.position.z - sz)
    for (let i = 0; i < 600 * 60 && swept < 2 * Math.PI; i++) {
      const p = flyer.position
      const dx = p.x - sx
      const dz = p.z - sz
      const r = Math.hypot(dx, dz)
      const pull = Math.max(-1, Math.min(1, (r - radius) / 300))
      const fx = dz / r - (dx / r) * pull
      const fz = -dx / r - (dz / r) * pull
      const want = Math.atan2(-fx, -fz)
      controls.mouseX = -wrap(want - flyer.heading) / FEEL.mouseRadiansPerPixel / 20
      flyer.update(DT, controls)
      if (flyer.turningBack) hinted = true
      farthest = Math.max(farthest, r)
      const a = Math.atan2(p.x - sx, p.z - sz)
      swept += Math.abs(wrap(a - last))
      last = a
    }
    check(
      `fly a ${radius} m circle round ${st.name} without the turn-back`,
      !hinted && swept >= 2 * Math.PI,
      `swept ${((swept * 180) / Math.PI).toFixed(0)} deg, farthest ${farthest.toFixed(0)} m, hint ${hinted}`,
    )
  }
  const flyer = new Flyer(floorAt, { half: field.half })
  flyer.teleport(field.half - 1000, 4200, 12000, -Math.PI / 2, 0)
  check('teleport past the edge limit lands on it', Math.abs(flyer.position.x - (field.half - FEEL.edgeLimit)) < 1e-6, `x ${flyer.position.x.toFixed(0)}`)
}

for (const preset of [...FLIGHT_PRESETS, flightPreset(START_PRESET)]) {
  const start = flightStart(preset, sampleHeight)
  const clear = start.y - sampleHeight(start.x, start.z)
  check(`preset ${preset.key} starts in the air`, clear >= MIN_CLEARANCE, `${clear.toFixed(0)} m up, pitch ${(start.pitch * DEG).toFixed(1)} deg`)
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nAll flight checks passed.')
