/**
 * The golden eagle's flight model in Node: glide speed and sink against the
 * measured numbers, turns, climbs flapping, the dive and its pull-out,
 * thermal and ridge lift, turbulence over crests, round buildings and in the lee,
 * flapping only when slow or climbing, and a long
 * flight with random input over steep ground that never touches it.
 * Run with `npm run test:bird`.
 */
import {
  EAGLE_FLIGHT, NO_INPUT, airDensity, createEagleState, glideAngle, stepEagle, teleportEagle,
  type EagleInput, type EagleState, type FlightWorld,
} from '../../app/engine/bird/flight'
import { nearestThermal, ridgeLift, risingAir, thermalLift } from '../../app/engine/bird/lift'
import { EAGLE_RACE } from '../../app/engine/bird/race'
import { TURBULENCE, gustAt, type Gust } from '../../app/engine/bird/turbulence'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const DT = 1 / 60
const DEG = Math.PI / 180

function world(heightAt: (x: number, z: number) => number, extra: Partial<FlightWorld> = {}): FlightWorld {
  return {
    heightAt, floorAt: heightAt, sun: { x: 0, y: 0.8, z: 0.6 }, windDirection: { x: 1, z: 0 }, windSpeed: 0,
    time: 0, elevationOffset: 2000, half: 1e6, ...extra,
  }
}
const flat = world(() => 0)

/** Flies `seconds` with `input(t)`; `each` sees every step. */
function fly(s: EagleState, w: FlightWorld, seconds: number, input: (t: number) => EagleInput, each?: (s: EagleState, t: number) => void): EagleState {
  for (let t = 0; t < seconds; t += DT) {
    stepEagle(s, input(t), w, DT)
    each?.(s, t)
  }
  return s
}

// Left alone in still air, the eagle mostly glides: rare short bursts of slow deep beats, and a slow loss of height.
{
  let beating = 0
  let bursts = 0
  let wasOn = false
  let beats = 0
  let lastPhase = 0
  let longest = 0
  let run = 0
  let fastest = 0
  const s = fly(createEagleState(0, 800, 0, 0), flat, 60, () => NO_INPUT, (st) => {
    const on = st.flap > 0.2
    if (on) beating++
    if (on && !wasOn) bursts++
    run = on ? run + DT : 0
    longest = Math.max(longest, run)
    if (on && st.flapPhase < lastPhase) beats++
    if (on) fastest = Math.max(fastest, st.beatRate)
    lastPhase = st.flapPhase
    wasOn = on
  })
  check('sinks slowly with no input: 10 to 50 m a minute', s.y - 800 < -10 && s.y - 800 > -50, `${(s.y - 800).toFixed(1)} m after 60 s`)
  check('keeps about the trim speed with no input', Math.abs(s.airspeed - EAGLE_FLIGHT.trimSpeed) < 1.5, `${s.airspeed.toFixed(2)} m/s`)
  check('flaps under a fifth of the time with no input', beating * DT < 12, `${(beating * DT).toFixed(1)} s of 60`)
  check('bursts are rare: 3 to 7 a minute', bursts >= 3 && bursts <= 7, `${bursts}`)
  check('bursts are short: under 3 s and 6 beats', longest < 3 && beats / bursts <= 6, `${longest.toFixed(1)} s, ${(beats / bursts).toFixed(1)} beats`)
  check('calm bursts beat slowly: 2.2 to 2.4 Hz', fastest >= 2.2 && fastest <= 2.4, `${fastest.toFixed(2)} Hz`)
  const sink = fly(createEagleState(0, 800, 0, 0), flat, 20, () => ({ ...NO_INPUT, pitch: -0.15 }))
  const ratio = sink.airspeed / -sink.vy
  check('a gentle push glides down without flapping', sink.flap < 0.05 && ratio > 4, `ratio ${ratio.toFixed(1)}`)
  const best = Math.max(...[10, 11, 12, 13, 14, 15, 16, 17, 18].map((v) => -1 / Math.tan(glideAngle(v, airDensity(2000)))))
  check('best glide ratio about 15 to 1 (Garstang et al. 2022)', best > 14 && best < 16.5, best.toFixed(1))
  const glideSink = -13.5 * Math.sin(glideAngle(13.5, airDensity(2000)))
  check('gliding sinks 0.75 to 1.1 m/s at trim speed (best glide about 0.75 to 1 m/s)', glideSink > 0.75 && glideSink < 1.1, `${glideSink.toFixed(2)} m/s`)
  const fast = -18.1 * Math.sin(glideAngle(18.1, airDensity(2000)))
  check('gliding 18 m/s between thermals sinks under 1.6 m/s (Duerr et al. 2012 speeds)', fast < 1.6, `${fast.toFixed(2)} m/s`)
}

// Turning.
{
  const s = fly(createEagleState(0, 800, 0, 0), flat, 8, () => ({ ...NO_INPUT, turn: 0.6 }))
  const rate = Math.abs(s.turnRate) / DEG
  check('a turn banks right for a right input', s.bank > 20 * DEG && s.turnRate < 0, `${(s.bank / DEG).toFixed(0)} degrees`)
  check('turn rate 15 to 40 degrees a second at 0.6 input', rate > 15 && rate < 40, rate.toFixed(1))
  const slow = fly(createEagleState(0, 800, 0, 0), flat, 10, () => ({ ...NO_INPUT, turn: 0.75, brake: 1 }))
  const radius = slow.airspeed / Math.abs(slow.turnRate)
  check('braked circles 12 to 25 m in radius (measured 15 to 20 m)', radius > 12 && radius < 25, `${radius.toFixed(1)} m`)
  check('banks no further than the limit at full input', fly(createEagleState(0, 800, 0, 0), flat, 4, () => ({ ...NO_INPUT, turn: 1 })).bank <= EAGLE_FLIGHT.maxBank + 1e-6)
}

// Climbing and flapping.
{
  let flapped = 0
  const s = fly(createEagleState(0, 800, 0, 0), flat, 15, () => ({ ...NO_INPUT, pitch: 1 }), (st) => { if (st.flap > 0.3) flapped++ })
  check('pulling up flaps and climbs 0.8 to 2.5 m/s', s.vy > 0.8 && s.vy < 2.5, `${s.vy.toFixed(2)} m/s`)
  check('pulling up flaps most of the time', flapped * DT > 10, `${(flapped * DT).toFixed(1)} s`)
  check('beats 2.2 to 2.8 a second (Gupta et al. 2024)', s.beatRate >= 2.2 && s.beatRate <= 2.8, s.beatRate.toFixed(2))
  const fast = fly(createEagleState(0, 800, 0, 0), flat, 15, () => ({ ...NO_INPUT, flap: 1 }))
  check('flapping hard flies 18 to 24 m/s', fast.airspeed > 18 && fast.airspeed < 24, `${fast.airspeed.toFixed(1)} m/s`)
  let bursts = 0
  let wasOn = false
  fly(createEagleState(0, 800, 0, 0), flat, 30, () => ({ ...NO_INPUT, flap: 0.4 }), (st) => {
    const on = st.flap > 0.2
    if (on && !wasOn) bursts++
    wasOn = on
  })
  check('a moderate ask flaps in bursts with glides between', bursts >= 3, `${bursts} bursts in 30 s`)
}

// The dive and its pull-out.
{
  const s = createEagleState(0, 2000, 0, 0)
  let peak = 0
  let peakLoad = 0
  let lastPath = s.climbAngle
  let worstPathJump = 0
  fly(s, flat, 14, (t) => ({ ...NO_INPUT, dive: t < 12, pitch: t < 12 ? -0.6 : 0 }), (st) => {
    peak = Math.max(peak, st.airspeed)
    peakLoad = Math.max(peakLoad, st.load)
    worstPathJump = Math.max(worstPathJump, Math.abs(st.climbAngle - lastPath))
    lastPath = st.climbAngle
  })
  check('the dive folds the wings', s.dive < 0.2, `after release ${s.dive.toFixed(2)}`)
  check('the stoop reaches 65 to 90 m/s', peak > 65 && peak < 90, `${peak.toFixed(1)} m/s (${(peak * 3.6).toFixed(0)} km/h)`)
  check('the pull-out stays under the load limit', peakLoad <= EAGLE_FLIGHT.maxLoad + 1e-6, `${peakLoad.toFixed(2)} g`)
  check('the path never jumps more than 1.5 degrees a frame', worstPathJump < 1.5 * DEG, `${(worstPathJump / DEG).toFixed(2)} degrees`)
  fly(s, flat, 12, () => NO_INPUT)
  check('after the stoop the eagle swoops back up', s.vy > 0, `${s.vy.toFixed(1)} m/s`)
}

// Rising air.
{
  const sunny = world(() => 0)
  // The strongest thermal in a few square kilometres: circling climbs are measured in good thermals.
  let thermal: ReturnType<typeof nearestThermal> = null
  for (let x = -2000; x <= 2000; x += 400) {
    for (let z = -2000; z <= 2000; z += 400) {
      const t = nearestThermal(sunny, x, z, 400)
      if (t && (!thermal || t.strength > thermal.strength)) thermal = t
    }
  }
  check('a live thermal near the middle at noon', thermal !== null)
  if (thermal) {
    const core = thermalLift(sunny, thermal.x, 300, thermal.z)
    check('the thermal core rises 1.5 to 4 m/s at 300 m', core > 1.5 && core < 4, core.toFixed(2))
    // Heading +x with the circle's middle about 16 m to the right, at +z: the thermal's core.
    const s = createEagleState(thermal.x, 300, thermal.z - 16, Math.PI / 2)
    const start = s.y
    fly(s, sunny, 60, () => ({ ...NO_INPUT, turn: 0.65, brake: 0.6 }))
    const climb = (s.y - start) / 60
    check('circling in a thermal climbs 0.3 to 2.5 m/s', climb > 0.3 && climb < 2.5, `${climb.toFixed(2)} m/s`)
    check('no thermals at night', thermalLift({ ...sunny, sun: { x: 0, y: -0.2, z: 1 } }, thermal.x, 300, thermal.z) === 0)
  }
  // A 30 degree slope rising toward +x, the wind blowing up it at 8 m/s.
  const slope = world((x) => Math.tan(30 * DEG) * x, { windSpeed: 8, sun: { x: 0, y: -0.1, z: 1 } })
  const up = ridgeLift(slope, 0, 40, 0)
  check('ridge lift 2 to 5 m/s 40 m over a 30 degree slope in an 8 m/s wind', up > 2 && up < 5, up.toFixed(2))
  const lee = world((x) => -Math.tan(30 * DEG) * x, { windSpeed: 8, sun: { x: 0, y: -0.1, z: 1 } })
  check('sinking air in the lee', ridgeLift(lee, 0, 40, 0) < 0)
  // Along the slope, crabbed into the wind so the ground track runs level along it.
  const s = createEagleState(0, 60, 0, -Math.asin(8 / EAGLE_FLIGHT.trimSpeed))
  let beating = 0
  fly(s, slope, 20, () => NO_INPUT, (st) => { if (st.flap > 0.1) beating++ })
  check('slope soaring climbs without flapping', s.y > 60 && beating === 0, `${(s.y - 60).toFixed(0)} m gained, ${(beating * DT).toFixed(1)} s flapping`)
  check('rising air is finite everywhere sampled', [0, 500, 1500].every((y) => Number.isFinite(risingAir(sunny, 123, y, -456))))
}

// Turbulence: bumps and a little sink low over crests and in the wake of buildings and in the lee; none high, none over open flat ground, gullies or forest; the same at the same place.
{
  const g: Gust = { w: 0, strength: 0 }
  // A ridge 20 m high along z, its crest at x = 300, beside open flat ground.
  const ridge = (x: number): number => Math.max(0, 20 - Math.abs(x - 300) * 0.4)
  const crest = world(ridge, { windSpeed: 6 })
  const across = (w: FlightWorld, above: number, from: number, to: number): { strength: number; mean: number; low: number; high: number } => {
    let strength = 0
    let sum = 0
    let low = Infinity
    let high = -Infinity
    let n = 0
    for (let x = from; x < to; x += 1) {
      gustAt(w, x, w.floorAt(x, 37) + above, 37, 0, g)
      strength = Math.max(strength, g.strength)
      sum += g.w
      low = Math.min(low, g.w)
      high = Math.max(high, g.w)
      n++
    }
    return { strength, mean: sum / n, low, high }
  }
  const open = across(crest, 4, -600, -50)
  check('turbulence: none low over open flat ground', open.strength === 0 && open.low === 0 && open.high === 0)
  const forest = world(() => 0, { windSpeed: 6, canopyAt: () => 15 })
  check('turbulence: none low over forest crowns on flat ground', across(forest, 20, -300, 300).strength === 0)
  const gully = world((x) => Math.min(20, Math.abs(x) * 0.4), { windSpeed: 6 })
  check('turbulence: none down in a gully', across(gully, 4, -10, 10).strength === 0)
  // Along the crest line, so the gust pattern is read over 600 m.
  const along = (w: FlightWorld, above: number): { strength: number; mean: number; low: number; high: number } => {
    let strength = 0
    let sum = 0
    let low = Infinity
    let high = -Infinity
    for (let z = 0; z < 600; z += 1) {
      gustAt(w, 300, w.floorAt(300, z) + above, z, 0, g)
      strength = Math.max(strength, g.strength)
      sum += g.w
      low = Math.min(low, g.w)
      high = Math.max(high, g.w)
    }
    return { strength, mean: sum / 600, low, high }
  }
  const top = along(crest, 5)
  check('turbulence: bumps both ways 5 m over a crest in a 6 m/s wind', top.strength > 0.7 && top.low < -0.5 && top.high > 0.3, `strength ${top.strength.toFixed(2)}, ${top.low.toFixed(2)} to ${top.high.toFixed(2)} m/s`)
  check('turbulence: a small sink on average, never more than its cap', top.mean < 0 && top.mean > -0.8 && top.low >= -TURBULENCE.most && top.high <= TURBULENCE.most, `mean ${top.mean.toFixed(2)} m/s`)
  check('turbulence: none 100 m over the crest', along(crest, 100).strength === 0)
  // A house 9 m high round (0, 37), the wind blowing toward +x.
  const house = world(() => 0, { windSpeed: 6, floorAt: (x, z) => (Math.abs(x) < 6 && Math.abs(z - 37) < 6 ? 9 : 0) })
  check('turbulence: low over a roof it bumps', gustAt(house, 0, 12, 37, 0, g).strength > 0.5, `${g.strength.toFixed(2)}`)
  check('turbulence: in the wake 25 m downwind of the house it bumps', gustAt(house, 30, 6, 37, 0, g).strength > 0.5, `${g.strength.toFixed(2)}`)
  check('turbulence: 25 m upwind of the house it is smooth', gustAt(house, -30, 6, 37, 0, g).strength === 0)
  const a = gustAt(crest, 300, 25, 37, 0, g).w
  check('turbulence: the same place gives the same gust on every try', gustAt(crest, 300, 25, 37, 0, g).w === a)
  check('turbulence: rough in the lee of a slope', gustAt(flat, 0, 40, 0, -2, g).strength > 0.6, `${g.strength.toFixed(2)}`)
  const calm = world(ridge, { windSpeed: 0 })
  check('turbulence: calm air over a crest still bumps a little, less than in wind', along(calm, 5).strength > 0 && along(calm, 5).high < top.high, `${along(calm, 5).high.toFixed(2)} m/s`)
  // Held 8 m over a roof row, the climb rate wanders more than over open ground, and the eagle never grazes.
  const wander = (w: FlightWorld, height: number): { spread: number; touches: number } => {
    const s = createEagleState(-200, height, 37, Math.PI / 2)
    s.race = true
    const vys: number[] = []
    fly(s, w, 20, () => ({ ...NO_INPUT, pitch: Math.max(-1, Math.min(1, (height - s.y) / 4 - s.vy * 0.3)) }), (st, t) => {
      if (t > 3) vys.push(st.vy)
    })
    const mean = vys.reduce((p, v) => p + v, 0) / vys.length
    return { spread: Math.sqrt(vys.reduce((p, v) => p + (v - mean) ** 2, 0) / vys.length), touches: s.crowns + s.grazes }
  }
  const row = world(() => 0, { windSpeed: 6, floorAt: (x, z) => (Math.abs(z - 37) < 6 && ((x % 30) + 30) % 30 < 12 ? 9 : 0), heightAt: () => 0 })
  const overRoofs = wander(row, 17)
  const overOpen = wander(world(() => 0, { windSpeed: 6 }), 8)
  check('turbulence: low over a row of roofs the eagle is bumped more than over open ground', overRoofs.spread > overOpen.spread * 3 && overRoofs.spread > 0.1, `${overRoofs.spread.toFixed(2)} and ${overOpen.spread.toFixed(2)} m/s`)
  check('turbulence: a bumped eagle held 8 m over the roofs never touches them', overRoofs.touches === 0, `${overRoofs.touches} touches`)
}

// A stoop pays: from 250 m the eagle passes 45 m/s, and pulled out to level flight 10 m up it keeps most of that speed for seconds.
{
  const s = createEagleState(0, 250, 0, 0)
  s.race = true
  let peak = 0
  let level = NaN
  let after10 = NaN
  let pulling = false
  fly(s, flat, 40, () => {
    if (s.y < 60) pulling = true
    return pulling ? { ...NO_INPUT, pitch: Math.max(-1, Math.min(1, (6 - s.y) / 10 - s.vy * 0.08)) } : { ...NO_INPUT, dive: true }
  }, (st, t) => {
    peak = Math.max(peak, st.airspeed)
    if (pulling && Number.isNaN(level) && Math.abs(st.climbAngle) < 0.03 && st.y < 15) level = t
    if (!Number.isNaN(level) && Number.isNaN(after10) && t > level + 10) after10 = st.airspeed
  })
  const kept = s.grazes === 0 ? peak : 0
  check('dive: a stoop from 250 m passes 45 m/s', peak > 45, `${peak.toFixed(1)} m/s`)
  check('dive: pulled out level it is still over 25 m/s ten seconds later, without a graze', after10 > 25 && kept > 0, `${after10.toFixed(1)} m/s, level at ${level.toFixed(1)} s`)
}

// Never into the ground: random input over steep, broken ground with cliffs.
{
  const rugged = (x: number, z: number): number =>
    700 * Math.sin(x / 310) * Math.cos(z / 420) + 260 * Math.abs(Math.sin(x / 95 + z / 140)) + (x > 1500 && x < 1700 ? 500 : 0)
  const w = world(rugged, { windSpeed: 6, windDirection: { x: 0.6, z: 0.8 }, half: 6000 })
  let seed = 7
  const random = (): number => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  const s = createEagleState(0, rugged(0, 0) + 60, 0, 0.3)
  let input: EagleInput = NO_INPUT
  let next = 0
  let lowest = Infinity
  let skimming = 0
  let landings = 0
  let finite = true
  fly(s, w, 900, (t) => {
    if (t >= next) {
      next = t + 0.5 + random() * 3
      input = { turn: random() * 2 - 1, pitch: random() * 2 - 1.2, flap: random() < 0.3 ? random() : 0, brake: random() < 0.2 ? 1 : 0, dive: random() < 0.3 }
    }
    return input
  }, (st) => {
    lowest = Math.min(lowest, st.y - rugged(st.x, st.z))
    if (st.y - rugged(st.x, st.z) < EAGLE_RACE.touch + 0.5) skimming++
    finite &&= [st.x, st.y, st.z, st.airspeed, st.heading, st.bank, st.climbAngle].every(Number.isFinite)
    // A slow touch lands the eagle; the random flight goes on from 60 m up.
    if (st.outland) {
      landings++
      teleportEagle(st, st.x, rugged(st.x, st.z) + 60, st.z, st.heading)
    }
  })
  check('15 minutes of random flight over cliffs never goes under the touch height', lowest >= EAGLE_RACE.touch - 1e-6, `${lowest.toFixed(2)} m`)
  check('the guard keeps it off the floor nearly all the time, flying low as in a race', skimming * DT < 15, `${(skimming * DT).toFixed(1)} s of 900 within 0.5 m of it, ${s.grazes} grazes, ${landings} landings`)
  check('every number stays finite', finite)
  check('stays inside the world', Math.abs(s.x) < 6000 && Math.abs(s.z) < 6000, `${s.x.toFixed(0)}, ${s.z.toFixed(0)}`)
  // A full stoop straight at a wall.
  const wall = world((_x, z) => (z > 600 ? 900 : 0))
  const d = createEagleState(0, 700, 0, 0)
  let closest = Infinity
  fly(d, wall, 20, () => ({ ...NO_INPUT, dive: true, pitch: -0.3 }), (st) => { closest = Math.min(closest, st.y - wall.heightAt(st.x, st.z)) })
  check('a stoop at a cliff pulls up in time, or grazes and never goes through', closest >= EAGLE_RACE.touch - 1e-6, `${closest.toFixed(2)} m, ${d.grazes} grazes`)
}

if (failures > 0) {
  console.log(`\n${failures} flight check(s) failed`)
  process.exit(1)
}
console.log('\nall flight checks passed')
