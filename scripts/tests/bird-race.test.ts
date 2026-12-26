/**
 * Race-mode flight in Node: the closer guard, grazes and their grace,
 * stamina for every wingbeat, flow by distance, threads, the tailwind,
 * flying under an arch, the water skim, tree crowns, the analytic
 * colliders, outlandings, grazes that never lift, the tumble's pose, and
 * the camera's feel of speed. Run with `npm run test:bird`.
 */
import { EAGLE_FLIGHT, NO_INPUT, createEagleState, stepEagle, type EagleInput, type EagleState, type FlightWorld } from '../../app/engine/bird/flight'
import { EAGLE_RACE, addThread, flowGain, flowRate, newContact, startTailwind } from '../../app/engine/bird/race'

function addThreadAt(s: EagleState, airspeed: number): void {
  addThread(s, 'mast', airspeed)
}
import { ObstacleField, closestBetween } from '../../app/engine/bird/colliders'
import { WIND_PROFILE, windShare } from '../../app/engine/bird/lift'
import { EAGLE_CAMERA, EagleCameraRig } from '../../app/engine/bird/camera-rig'
import { curveAt } from '../../app/engine/bird/curve'
import { FeatherFlutter } from '../../app/engine/bird/flutter'
import { POSES, clonePose } from '../../app/engine/bird/pose'
import { applyTumble, tumbleRoll, tumbleShare } from '../../app/engine/bird/tumble'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const DT = 1 / 60
const R = EAGLE_RACE

function world(floorAt: FlightWorld['floorAt'], extra: Partial<FlightWorld> = {}): FlightWorld {
  return {
    heightAt: (x, z) => floorAt(x, z), floorAt, sun: { x: 0, y: 0.8, z: 0.6 }, windDirection: { x: 1, z: 0 }, windSpeed: 0,
    time: 0, elevationOffset: 2000, half: 1e6, ...extra,
  }
}
const flat = world(() => 0)

function racer(x: number, y: number, z: number, heading: number, airspeed?: number): EagleState {
  const s = createEagleState(x, y, z, heading, airspeed)
  s.race = true
  return s
}

function fly(s: EagleState, w: FlightWorld, seconds: number, input: (t: number) => EagleInput, each?: (s: EagleState, t: number) => void): EagleState {
  for (let t = 0; t < seconds; t += DT) {
    stepEagle(s, input(t), w, DT)
    each?.(s, t)
  }
  return s
}

const push: EagleInput = { turn: 0, pitch: -1, flap: 0, brake: 0, dive: false }

// Clearance: held down over flat ground, race mode and free flight both sit at 2.5 m plus 0.04 m per m/s.
{
  const heights: number[] = []
  const speeds: number[] = []
  const s = fly(racer(0, 60, 0, 0), flat, 25, () => push, (st, t) => {
    if (t > 20) {
      heights.push(st.y)
      speeds.push(st.airspeed)
    }
  })
  const mean = heights.reduce((a, b) => a + b, 0) / heights.length
  const speed = speeds.reduce((a, b) => a + b, 0) / speeds.length
  const want = R.clearance + R.clearancePerSpeed * speed
  check('race: pushed down over flat ground it holds about 2.5 m plus 0.04 m per m/s', Math.abs(mean - want) < 1.2 && s.grazes === 0, `${mean.toFixed(2)} m at ${speed.toFixed(1)} m/s, want ${want.toFixed(2)}, grazes ${s.grazes}`)
  let lowest = Infinity
  fly(createEagleState(0, 60, 0, 0), flat, 25, () => push, (st, t) => {
    if (t > 20) lowest = Math.min(lowest, st.y)
  })
  check('free flight: the same push flies as low as a race, under 4 m', lowest < 4 && lowest > R.touch, `${lowest.toFixed(2)} m`)
}

// Look-ahead and no escape turn: a cliff ahead. Neither free flight nor race mode turns by itself; each climbs or grazes.
{
  const cliff = world((_x, z) => (z > 120 ? 400 : 0))
  let turned = 0
  fly(createEagleState(0, 30, 0, 0), cliff, 10, () => NO_INPUT, (st) => {
    if (st.grazes === 0) turned = Math.max(turned, Math.abs(st.heading))
  })
  const s = racer(0, 30, 0, 0)
  let raceTurned = 0
  fly(s, cliff, 10, () => NO_INPUT, (st) => {
    if (st.grazes === 0) raceTurned = Math.max(raceTurned, Math.abs(st.heading))
  })
  check('free flight: no automatic escape turn either', turned < 0.05, `${(turned * 57.3).toFixed(1)} degrees`)
  check('race: no automatic escape turn before the cliff', raceTurned < 0.05, `${(raceTurned * 57.3).toFixed(1)} degrees, grazes ${s.grazes}`)
}

// A graze: 35 % of the speed and all the flow lost, a 1.2 s tumble, a bounce that keeps the speed along the ground, then 1.5 s of grace.
{
  const s = racer(0, 0.6, 0, 0, 20)
  s.climbAngle = -0.4
  s.flow = 0.8
  const before = s.airspeed
  stepEagle(s, NO_INPUT, flat, DT)
  check('graze: one touch counts', s.grazes === 1, `grazes ${s.grazes}`)
  check('graze: keeps 65 % of the airspeed', Math.abs(s.airspeed / before - R.grazeKeep) < 0.08, `${(s.airspeed / before).toFixed(2)}`)
  check('graze: flow lost and a 1.2 s tumble', s.flow === 0 && Math.abs(s.tumble - R.tumble) < 0.05, `flow ${s.flow}, tumble ${s.tumble.toFixed(2)}`)
  check('graze: the bounce leaves the ground going on along it', s.vy >= 0 && s.vz > 5 && s.y >= R.touch - 1e-6, `vy ${s.vy.toFixed(2)}, vz ${s.vz.toFixed(2)}, y ${s.y.toFixed(2)}`)
  const speed = s.airspeed
  s.y = 0.3
  s.climbAngle = -0.3
  stepEagle(s, NO_INPUT, flat, DT)
  check('grace: a second touch within 1.5 s does not graze again', s.grazes === 1 && s.airspeed > speed * 0.9, `grazes ${s.grazes}`)
  fly(s, world(() => -200), 1.6, () => NO_INPUT)
  check('tumble and grace run out', s.tumble === 0 && s.grace === 0)
  s.y = 0.3
  s.climbAngle = -0.3
  s.airspeed = 20
  stepEagle(s, NO_INPUT, flat, DT)
  check('a second graze within 3 s is an outlanding, not a bounce', s.outland && s.outlandings === 1 && s.grazes === 1 && s.vy <= 0, `outland ${s.outland}, grazes ${s.grazes}, vy ${s.vy.toFixed(2)}`)
  const later = racer(0, 0.6, 0, 0, 20)
  later.climbAngle = -0.4
  stepEagle(later, NO_INPUT, flat, DT)
  fly(later, world(() => -200), 3.1, () => NO_INPUT)
  later.y = 0.3
  later.climbAngle = -0.3
  later.airspeed = 20
  stepEagle(later, NO_INPUT, flat, DT)
  check('after 3 s a touch grazes again', later.grazes === 2 && !later.outland, `grazes ${later.grazes}, outland ${later.outland}`)
  // While tumbling the controls do nothing.
  const t = racer(0, 0.6, 0, 0, 20)
  t.climbAngle = -0.4
  stepEagle(t, NO_INPUT, flat, DT)
  const bank = t.bank
  fly(t, world(() => -500), 0.5, () => ({ turn: 1, pitch: 0, flap: 0, brake: 0, dive: false }))
  check('tumble: a full turn input banks nothing', Math.abs(t.bank - bank) < 0.05, `${(t.bank * 57.3).toFixed(1)} degrees`)
}

// Stamina: about 12 s of full wingbeats, every beat counted, then glide only; refills gliding and faster with flow.
{
  const s = racer(0, 800, 0, 0)
  const flap: EagleInput = { turn: 0, pitch: 0, flap: 1, brake: 0, dive: false }
  let emptyAt = NaN
  let beatsAfter = 0
  fly(s, flat, 18, () => flap, (st, t) => {
    if (Number.isNaN(emptyAt) && st.spent) emptyAt = t
    if (!Number.isNaN(emptyAt) && t > emptyAt + 1 && st.flap > 0.1) beatsAfter++
  })
  check('stamina: about 12 s of full wingbeats', emptyAt > 10 && emptyAt < 15, `${emptyAt.toFixed(1)} s`)
  check('stamina: empty means glide only', beatsAfter === 0, `${beatsAfter} steps beating`)
  const g = racer(0, 800, 0, 0)
  g.stamina = 0.2
  g.flap = 0
  fly(g, flat, 5, () => ({ turn: 0, pitch: -0.2, flap: 0, brake: 0, dive: false }))
  check('stamina: refills 2 % a second gliding', Math.abs(g.stamina - 0.3) < 0.02, `${g.stamina.toFixed(3)}`)
  const h = racer(0, 800, 0, 0)
  h.stamina = 0.2
  h.flow = 0.9
  // Flow decays far from anything, so it is held up for the check.
  for (let t = 0; t < 5; t += DT) {
    h.flow = 0.9
    stepEagle(h, { turn: 0, pitch: -0.2, flap: 0, brake: 0, dive: false }, flat, DT)
  }
  check('stamina: 9 % a second with flow above 30 %, more than full wingbeats cost', Math.abs(h.stamina - 0.65) < 0.02 && R.flowRefill > 1 / R.staminaSeconds, `${h.stamina.toFixed(3)}`)
  const hold = racer(0, 800, 0, 0)
  const free = createEagleState(0, 800, 0, 0)
  let least = 1
  fly(hold, flat, 90, () => NO_INPUT, (st) => {
    least = Math.min(least, st.stamina)
  })
  fly(free, flat, 90, () => NO_INPUT)
  check('race: the automatic height-keeping bursts spend stamina too', least < 0.95, `least ${least.toFixed(3)}`)
  check('free flight: no stamina spent', free.stamina === 1)
}

// Flow: more the closer and the faster, nothing far from any surface.
{
  check('flow rate: closer fills faster', flowRate(1.5, 20) > flowRate(4, 20) && flowRate(4, 20) > 0, `${flowRate(1.5, 20).toFixed(3)} > ${flowRate(4, 20).toFixed(3)}`)
  check('flow rate: faster fills faster', flowRate(3, 30) > flowRate(3, 15))
  check('flow rate: drains far from anything', flowRate(20, 30) < 0)
  check('flow: obstacles give more than rock, rock more than open ground', flowGain(2, 20, 'object') > flowGain(2, 20, 'rock') && flowGain(2, 20, 'rock') > flowGain(2, 20, 'ground'))
  const low = racer(0, 3, 0, 0, 18)
  fly(low, flat, 4, () => ({ turn: 0, pitch: -0.3, flap: 0, brake: 0, dive: false }))
  const high = racer(0, 120, 0, 0, 18)
  fly(high, flat, 4, () => NO_INPUT)
  check('flow: low over the ground it fills a little, high it stays empty', low.flow > 0.02 && high.flow === 0 && low.surface === 'ground', `low ${low.flow.toFixed(3)}, high ${high.flow.toFixed(2)}`)
}

// Flow: open ground fills the meter to about 40 % and holds it there; a row of masts threaded fills it; speed matters.
{
  const skim = (speed: number): { peak: number; end: number; at30: number; bursts: number } => {
    const s = racer(0, 3, 0, 0, speed)
    let peak = 0
    let at30 = NaN
    fly(s, flat, 40, () => ({ turn: 0, pitch: -0.3, flap: 1, brake: 0, dive: false }), (st, t) => {
      peak = Math.max(peak, st.flow)
      if (Number.isNaN(at30) && st.flow >= 0.3) at30 = t
    })
    return { peak, end: s.flow, at30, bursts: s.bursts }
  }
  const ground = skim(19)
  check('flow: skimming open flat ground fills the meter to about 40 %', ground.peak > 0.36 && ground.peak <= R.surfaceFill.ground + 1e-9, `peak ${ground.peak.toFixed(3)}`)
  check('flow: skimmed on, open ground holds it there', ground.end > 0.36, `after 40 s ${ground.end.toFixed(3)}`)
  check('flow: low over open ground it reaches 30 % within 10 s', ground.at30 < 10, `${ground.at30.toFixed(1)} s`)
  check('flow: open ground and water never give a burst', ground.bursts === 0, `${ground.bursts}`)
  // A catenary line: a pole every 50 m, 2.5 m to the eagle's right as it flies along it 4 m up.
  const masts = new ObstacleField()
  for (let k = 0; k < 40; k++) masts.add('mast', 100 + k, 2.5, -0.5, 25 + k * 50, 2.5, 7.5, 25 + k * 50, 0.21)
  const line = world(() => 0, { obstacles: masts })
  const thread = racer(0, 4, 0, 0, 19)
  let full = NaN
  fly(thread, line, 30, () => ({ turn: 0, pitch: thread.y > 4.2 ? -0.2 : thread.y < 3.8 ? 0.2 : 0, flap: 1, brake: 0, dive: false }), (st, t) => {
    if (Number.isNaN(full) && st.flow >= 1) full = t
  })
  check('flow: threading a row of masts fills the meter within 20 s', full < 20 && thread.threaded >= 6 && thread.grazes === 0, `full at ${full.toFixed(1)} s, ${thread.threaded} threads`)
  const plain = racer(0, 4, 0, 0, 19)
  fly(plain, flat, full || 20, () => ({ turn: 0, pitch: plain.y > 4.2 ? -0.2 : plain.y < 3.8 ? 0.2 : 0, flap: 1, brake: 0, dive: false }))
  check('flow: the same seconds over open ground fill no more than 40 %', plain.flow <= R.surfaceFill.ground + 1e-9, `${plain.flow.toFixed(3)}`)
  const slow = racer(0, 400, 0, 0)
  const fast = racer(0, 400, 0, 0)
  slow.flow = 0
  fast.flow = 0
  addThreadAt(slow, 12)
  addThreadAt(fast, 30)
  check('flow: a thread passed fast is worth more', fast.flow > slow.flow * 2 && slow.flow > 0, `${slow.flow.toFixed(2)} at 12 m/s, ${fast.flow.toFixed(2)} at 30`)
}

// Bursts: a close pass by a mast, a roof or a tree line adds airspeed and flow for a moment; one per pass.
{
  const level = (s: EagleState, height: number): EagleInput => ({ turn: 0, pitch: Math.max(-1, Math.min(1, (height - s.y) / 3 - s.vy * 0.3)), flap: 0, brake: 0, dive: false })
  const pole = new ObstacleField()
  pole.add('mast', 1, 2, -0.5, 60, 2, 9.5, 60, 0.21)
  const withPole = racer(0, 5, 0, 0, 22)
  const without = racer(0, 5, 0, 0, 22)
  fly(withPole, world(() => 0, { obstacles: pole }), 4, () => level(withPole, 5))
  fly(without, flat, 4, () => level(without, 5))
  const gain = withPole.airspeed - without.airspeed
  check('burst: a mast passed 1.8 m off gives one full burst', withPole.bursts === 1 && withPole.grazes === 0, `${withPole.bursts} bursts`)
  check('burst: it adds about 3 m/s of airspeed', gain > 1.5 && gain < R.burstSpeed + 0.3, `${gain.toFixed(2)} m/s over the same flight without it`)
  check('burst: and flow', withPole.flow > without.flow + 0.06, `${withPole.flow.toFixed(3)} against ${without.flow.toFixed(3)}`)
  const far = new ObstacleField()
  far.add('mast', 1, 6, -0.5, 60, 6, 9.5, 60, 0.21)
  const wide = racer(0, 5, 0, 0, 22)
  fly(wide, world(() => 0, { obstacles: far }), 4, () => level(wide, 5))
  check('burst: none from a mast 6 m off', wide.bursts === 0)
  const roof = world((x, z) => (Math.abs(x) < 8 && z > 40 && z < 60 ? 8 : 0), { heightAt: () => 0 })
  const over = racer(0, 10.5, 0, 0, 22)
  fly(over, roof, 6, () => level(over, 10.5))
  check('burst: skimming a roof and off its edge gives a burst', over.bursts === 1 && over.grazes === 0 && over.burstSurface, `${over.bursts} bursts`)
  const forest = world(() => 0, { canopyAt: (_x, z) => (z > 40 && z < 70 ? 14 : -Infinity) })
  const crowns = racer(0, 16.5, 0, 0, 22)
  fly(crowns, forest, 6, () => level(crowns, 16.5))
  check('burst: skimming a tree line gives a burst', crowns.bursts === 1 && crowns.crowns === 0, `${crowns.bursts} bursts, ${crowns.crowns} crown touches`)
  const row = new ObstacleField()
  for (let k = 0; k < 4; k++) row.add('mast', 10 + k, 2, -0.5, 60 + k * 5, 2, 9.5, 60 + k * 5, 0.21)
  const quick = racer(0, 5, 0, 0, 22)
  fly(quick, world(() => 0, { obstacles: row }), 6, () => level(quick, 5))
  check('burst: masts 5 m apart give one burst each 0.8 s at most', quick.bursts >= 1 && quick.bursts <= 2, `${quick.bursts} bursts`)
}

// The wind near the ground: a log profile, so a tailwind pays high and a headwind is weaker low.
{
  check('wind: nothing at the surface, all of it at the reference height', windShare(0, WIND_PROFILE.ground) === 0 && Math.abs(windShare(WIND_PROFILE.reference, WIND_PROFILE.ground) - 1) < 1e-9)
  check('wind: grows with height, capped high over the valley', windShare(3, 0.05) < windShare(10, 0.05) && windShare(10, 0.05) < windShare(100, 0.05) && windShare(5000, 0.05) === WIND_PROFILE.most, `${windShare(3, 0.05).toFixed(2)}, ${windShare(10, 0.05).toFixed(2)}, ${windShare(100, 0.05).toFixed(2)}`)
  check('wind: low over a lake it blows harder than low over forest crowns', windShare(2, WIND_PROFILE.water) > windShare(2, WIND_PROFILE.crowns) * 1.5, `${windShare(2, WIND_PROFILE.water).toFixed(2)} and ${windShare(2, WIND_PROFILE.crowns).toFixed(2)}`)
  const windAdds = (toward: number, height: number): number => {
    const w = world(() => 0, { windSpeed: 6, windDirection: { x: 0, z: toward } })
    const s = racer(0, height, 0, 0, 15)
    let sum = 0
    let n = 0
    fly(s, w, 20, () => ({ turn: 0, pitch: s.y > height + 0.3 ? -0.3 : s.y < height - 0.3 ? 0.3 : 0, flap: 0.5, brake: 0, dive: false }), (st, t) => {
      if (t > 10) {
        // The ground speed less the airspeed along the heading: what the wind adds.
        sum += st.vz - st.airspeed * Math.cos(st.climbAngle) * Math.cos(st.heading)
        n++
      }
    })
    return sum / n
  }
  const tailLow = windAdds(1, 4)
  const tailHigh = windAdds(1, 120)
  const headLow = windAdds(-1, 4)
  const headHigh = windAdds(-1, 120)
  check('wind: a tailwind carries the high line over a metre a second more', tailHigh > tailLow + 1, `${tailHigh.toFixed(2)} high, ${tailLow.toFixed(2)} low`)
  check('wind: a headwind holds the low line back over a metre a second less', headLow > headHigh + 1, `${headLow.toFixed(2)} low, ${headHigh.toFixed(2)} high`)
}

// The tailwind: only with a full meter; +6 m/s within about 0.3 s, held 4 s plus 0.5 s a thread.
{
  const s = racer(0, 400, 0, 0)
  check('tailwind: refused below a full meter', !startTailwind(s, s.airspeed))
  s.flow = 1
  s.threads = 2
  const base = s.airspeed
  check('tailwind: starts on a full meter and spends it', startTailwind(s, s.airspeed) && s.flow === 0 && Math.abs(s.tailwind - 5) < 1e-9, `hold ${s.tailwind}`)
  let at = NaN
  let held = 0
  fly(s, world(() => -1000), 6, () => NO_INPUT, (st, t) => {
    if (Number.isNaN(at) && st.airspeed > base + R.tailwindBoost * 0.9) at = t
    if (st.airspeed > base + R.tailwindBoost * 0.8) held = t
  })
  check('tailwind: up 6 m/s within about 0.3 s', at < 0.45, `${at.toFixed(2)} s`)
  check('tailwind: held for its 5 s', held > 4.6 && held < 5.6, `${held.toFixed(2)} s`)
}

// Tailwinds stack: one started inside another adds its 6 m/s on top, up to 36 m/s held.
{
  const deep = world(() => -1000)
  const s = racer(0, 400, 0, 0, 20)
  s.flow = 1
  startTailwind(s, s.airspeed)
  fly(s, deep, 2, () => NO_INPUT)
  const one = s.airspeed
  s.flow = 1
  startTailwind(s, s.airspeed)
  fly(s, deep, 2, () => NO_INPUT)
  const two = s.airspeed
  check('tailwind: a second inside the first stacks, about 32 m/s', one > 25 && two > one + 5, `${one.toFixed(1)} then ${two.toFixed(1)} m/s`)
  let fastest = 0
  for (let k = 0; k < 3; k++) {
    s.flow = 1
    startTailwind(s, s.airspeed)
    fly(s, deep, 2, () => NO_INPUT, (st) => {
      fastest = Math.max(fastest, st.airspeed)
    })
  }
  check('tailwind: stacked, it holds no more than 36 m/s', fastest > 34 && fastest < R.tailwindBaseMost + R.tailwindBoost + 0.5, `fastest ${fastest.toFixed(1)} m/s`)
  const tired = racer(0, 400, 0, 0, 20)
  tired.stamina = 0.5
  tired.flow = 1
  startTailwind(tired, tired.airspeed)
  let least = 1
  fly(tired, deep, 4, () => ({ ...NO_INPUT, flap: 1, pitch: 0.5 }), (st) => {
    if (st.tailwind > 0) least = Math.min(least, st.stamina)
  })
  check('tailwind: it never costs stamina, even asked to beat', least >= 0.5, `least ${least.toFixed(3)}`)
}

// Under an arch: a deck 20 m up, solid from above only; the floor query with the eagle's height leaves it out beneath.
{
  const deck = (x: number, _z: number, y?: number): number => {
    if (Math.abs(x) > 4) return 0
    return y !== undefined && y < 20 - 1.5 ? 0 : 20
  }
  const s = racer(-60, 8, 0, Math.PI / 2)
  let highest = 0
  fly(s, world(deck), 6, () => ({ turn: 0, pitch: 0, flap: 0.4, brake: 0, dive: false }), (st) => {
    if (Math.abs(st.x) < 4) highest = Math.max(highest, st.y)
  })
  check('arch: flies under the deck without touching it', s.grazes === 0 && highest < 18.5 && s.x > 20, `highest ${highest.toFixed(1)} m under, x ${s.x.toFixed(0)}`)
  check('arch: the pass counts as a thread', s.threaded === 1 && s.lastThread === 'arch', `threads ${s.threaded}`)
}

// Water: skimmed down to 0.5 m, a touch is a splash that costs 20 % of the speed and no tumble.
{
  const lake = world(() => -20, { waterAt: () => 0 })
  let lowest = Infinity
  const s = fly(racer(0, 20, 0, 0), lake, 20, () => push, (st, t) => {
    if (t > 12) lowest = Math.min(lowest, st.y)
  })
  check('water: held down it skims at about 0.5 m', lowest > R.splashAt - 1e-6 && lowest < 1.6 && s.splashes === 0, `${lowest.toFixed(2)} m, splashes ${s.splashes}`)
  const d = racer(0, 0.3, 0, 0, 20)
  d.climbAngle = -0.5
  stepEagle(d, NO_INPUT, lake, DT)
  check('water: a touch is a splash, 20 % of the speed, no tumble', d.splashes === 1 && Math.abs(d.airspeed / 20 - R.splashKeep) < 0.05 && d.tumble === 0 && d.grazes === 0, `speed ${(d.airspeed / 20).toFixed(2)}`)
}

// Tree crowns: a soft graze, 10 % of the speed and half the flow, no tumble.
{
  const forest = world(() => 0, { canopyAt: (x) => (x > 0 ? 15 : -Infinity) })
  const s = racer(-20, 10, 0, Math.PI / 2, 18)
  s.flow = 0.8
  let speed = 0
  fly(s, forest, 1.5, () => ({ turn: 0, pitch: 0, flap: 0, brake: 0, dive: false }), (st) => {
    if (st.crowns === 1 && speed === 0) speed = st.airspeed
  })
  check('crowns: one soft graze, no tumble', s.crowns === 1 && s.tumble === 0 && s.grazes === 0, `crowns ${s.crowns}`)
  check('crowns: costs half the flow', s.flow < 0.5)
}

// The colliders: segment distances, a mast passed close counts one thread, flown into it grazes.
{
  const p = { x: 0, y: 0, z: 0 }
  const q = { x: 0, y: 0, z: 0 }
  const d2 = closestBetween(-5, 3, 2, 5, 3, 2, 0, 0, 0, 0, 10, 0, p, q)
  check('segments: closest points and distance', Math.abs(d2 - 4) < 1e-9 && Math.abs(q.y - 3) < 1e-9 && Math.abs(p.x) < 1e-9)
  const field = new ObstacleField()
  // Taller than a pole, so the check does not hang on the height the eagle happens to keep.
  field.add('mast', 7, 0, -0.5, 30, 0, 30, 30, 0.2)
  const c = newContact()
  check('field: finds the mast within reach', field.nearest(-3, 4, 30, -2, 4, 30, 5, c) && c.kind === 'mast' && c.id === 7 && Math.abs(c.distance - 1.8) < 1e-6, `${c.distance.toFixed(2)}`)
  check('field: nothing beyond reach', !field.nearest(-30, 4, 30, -29, 4, 30, 5, c))
  const w = world(() => 0, { obstacles: field })
  const s = racer(2.5, 5, 0, 0, 16)
  fly(s, w, 3, () => NO_INPUT)
  check('mast: a close pass counts one thread', s.threaded === 1 && s.lastThread === 'mast' && s.grazes === 0, `threads ${s.threaded}, grazes ${s.grazes}`)
  const hit = racer(0, 5, 0, 0, 16)
  fly(hit, w, 3, () => NO_INPUT)
  const away = Math.hypot(hit.x, hit.z - 30)
  check('mast: flown square into it, it grazes once and glances off, still flying', hit.grazes === 1 && away > 10 && Math.hypot(hit.vx, hit.vz) > 6, `grazes ${hit.grazes}, ${away.toFixed(1)} m away`)
  const coach = new ObstacleField()
  coach.add('coach', 3, -8, 2.1, 0, 8, 2.1, 0, 1.45)
  check('field: a coach capsule\'s side is 1.45 m out', coach.nearest(0, 2.1, 5, 0, 2.1, 5.1, 6, c) && c.kind === 'coach' && Math.abs(c.distance - (5 - 1.45)) < 1e-6)
}

// An empty eagle never bounces along a slope: where the ground rises over its glide it comes down, before it touches.
{
  const slope = world((_x, z) => (z > 80 ? (z - 80) * 0.6 : 0))
  const s = racer(0, 9, 0, 0)
  s.stamina = 0
  s.spent = true
  let ahead = NaN
  let climbed = 0
  fly(s, slope, 30, () => NO_INPUT, (st) => {
    if (st.outland && Number.isNaN(ahead)) ahead = 80 - st.z
    if (!st.outland) climbed = Math.max(climbed, st.vy)
  })
  const reach = R.lookAhead * 13.5
  check('empty: the rising slope ahead brings it down', s.outland && s.outlandings === 1, `outland ${s.outland}`)
  check('empty: it comes down within the look-ahead of the slope, before touching it', s.grazes === 0 && ahead > -reach && ahead < reach, `${ahead.toFixed(1)} m before the slope's foot, grazes ${s.grazes}`)
  check('empty: no upward speed on the way', climbed < 1, `${climbed.toFixed(2)} m/s`)
  const z = s.z
  fly(s, slope, 1, () => NO_INPUT)
  check('empty: once down, the flight stops there', s.z === z)
}

// Slow touches are outlandings, and a graze never lifts the eagle or earns lift, flow or a thread.
{
  const slow = racer(0, 0.52, 0, 0, 7)
  slow.climbAngle = -0.3
  stepEagle(slow, NO_INPUT, flat, DT)
  check('a touch below 8 m/s is an outlanding', slow.outland && slow.grazes === 0 && slow.vy <= 0, `outland ${slow.outland}, vy ${slow.vy.toFixed(2)}`)
  // Into a slope that rises 30 degrees, with wind blowing up it.
  const ridge = world((_x, z) => Math.max(0, (z - 20) * 0.58), { windDirection: { x: 0, z: 1 }, windSpeed: 8 })
  const s = racer(0, 6.3, 30, 0, 20)
  s.climbAngle = -0.2
  s.flow = 0.9
  const vyBefore = s.vy
  // One simulation step, so what the contact did is not mixed with the pull-up the eagle flies after it.
  stepEagle(s, NO_INPUT, ridge, EAGLE_FLIGHT.step)
  check('graze into a rising slope: no upward speed from the contact', s.grazes === 1 && s.vy <= Math.max(vyBefore, 0) + 1e-9, `grazes ${s.grazes}, vy ${vyBefore.toFixed(2)} to ${s.vy.toFixed(2)}`)
  let lift = 0
  let flow = 0
  fly(s, ridge, 1, () => NO_INPUT, (st) => {
    if (st.tumble > 0) {
      lift = Math.max(lift, st.rising)
      flow = Math.max(flow, st.flow)
    }
  })
  check('graze: no ridge lift and no flow while it tumbles', lift === 0 && flow === 0, `lift ${lift.toFixed(2)}, flow ${flow.toFixed(2)}`)
  const field = new ObstacleField()
  field.add('mast', 9, 2.5, -0.5, 10, 2.5, 30, 10, 0.2)
  const passer = racer(0, 0.6, 0, 0, 20)
  passer.climbAngle = -0.4
  fly(passer, world(() => 0, { obstacles: field }), 1.15, () => NO_INPUT)
  check('graze: a mast passed close while tumbling is no thread', passer.grazes === 1 && passer.threaded === 0, `grazes ${passer.grazes}, threads ${passer.threaded}`)
}

// The tumble's look: rolls toward the hit side, wings half folded and flailing, then back to the flight pose.
{
  const pose = clonePose(POSES.glide)
  applyTumble(pose, 0.4, 0.3)
  const wingsMove = Math.abs(pose.wingL.lift - POSES.glide.wingL.lift) + Math.abs(pose.wingR.lift - POSES.glide.wingR.lift)
  check('tumble: the wings half fold and flail', Math.abs(pose.wingL.fold - 0.5) < 0.05 && Math.abs(pose.wingR.fold - 0.5) < 0.05 && wingsMove > 5, `fold ${pose.wingL.fold.toFixed(2)}, swing ${wingsMove.toFixed(1)} degrees`)
  check('tumble: the body rolls toward the side it hit', tumbleRoll(0.4, 0, 1) > 0.8 && tumbleRoll(0.4, 0, -1) < -0.8)
  const end = clonePose(POSES.glide)
  applyTumble(end, 1, 0.3)
  check('tumble: over after 1.2 s, the flight pose is back', end.wingL.fold === POSES.glide.wingL.fold && tumbleShare(1) === 0 && tumbleRoll(1, 0.3, 1) === 0 && Math.abs(R.tumble - 1.2) < 1e-9)
}

// Free flight grazes tree crowns as a race does, but spends no stamina.
{
  const s = createEagleState(0, 3, 0, 0, 20)
  fly(s, world(() => 0, { obstacles: new ObstacleField(), canopyAt: () => 100 }), 5, () => push)
  check('free flight: grazes the crowns, no stamina spent', s.crowns > 0 && s.stamina === 1, `${s.crowns} crowns, stamina ${s.stamina}`)
}


// The camera's feel: the field of view by speed, the kick, falling back as it speeds up, the low framing, the roll and the buffeting.
{
  const C = EAGLE_CAMERA
  const plan: [number, number][] = [[10.5, 56], [13.5, 60], [19, 66], [26, 71], [36, 76], [50, 79], [80, 82]]
  check('camera: field of view on the plan\'s points', plan.every(([v, f]) => Math.abs(curveAt(C.fovBySpeed, v) - f) < 1e-9))
  let widening = true
  for (let v = 9; v < 80; v += 0.5) if (curveAt(C.fovBySpeed, v + 0.5) < curveAt(C.fovBySpeed, v)) widening = false
  check('camera: it only widens with speed', widening)
  check('camera: the field of view never passes 82 degrees with speed, nor 82 plus a kick', curveAt(C.fovBySpeed, 300) <= 82 && C.kick + 82 <= 86 && C.kickBurst <= C.kick)
  const ground = () => 0
  const fly = (s: EagleState, rig: EagleCameraRig, seconds: number, each?: (t: number) => void) => {
    for (let t = 0; t < seconds; t += DT) {
      s.z += s.airspeed * DT
      rig.update(s, 0, DT, ground)
      each?.(t)
    }
  }
  const s = createEagleState(0, 200, 0, 0, 19)
  const rig = new EagleCameraRig()
  fly(s, rig, 3)
  const settled = rig.pose.fov
  s.threaded++
  fly(s, rig, DT)
  const kicked = rig.pose.fov - settled
  fly(s, rig, 0.25)
  check('camera: a thread kicks the view 4 degrees, faded within 0.25 s', Math.abs(kicked - C.kick) < 0.3 && rig.pose.fov - settled < 0.25, `${kicked.toFixed(2)} then ${(rig.pose.fov - settled).toFixed(2)}`)
  const distance = () => Math.hypot(rig.pose.x - s.x, rig.pose.z - s.z)
  const before = distance()
  let farthest = 0
  fly(s, rig, 1, () => {
    s.airspeed += 5 * DT
    farthest = Math.max(farthest, distance() - before)
  })
  fly(s, rig, 3)
  check('camera: speeding up 5 m/s² pushes it back, at most 2 m, then it comes back', farthest > 1 && farthest < 2.4 && distance() - before < 0.5, `${farthest.toFixed(2)} m, then ${(distance() - before).toFixed(2)} m`)
  const low = createEagleState(0, 6, 0, 0, 19)
  const lowRig = new EagleCameraRig()
  fly(low, lowRig, 3)
  const high = createEagleState(0, 200, 0, 0, 19)
  const highRig = new EagleCameraRig()
  fly(high, highRig, 3)
  check('camera: within 25 m of the ground it rides lower over the line of flight', lowRig.pose.y - low.y < highRig.pose.y - high.y - 0.3, `${(lowRig.pose.y - low.y).toFixed(2)} m against ${(highRig.pose.y - high.y).toFixed(2)} m`)
  const fast = createEagleState(0, 200, 0, 0, 35)
  fast.bank = 0.6
  const fastRig = new EagleCameraRig()
  fly(fast, fastRig, 3)
  check('camera: at 35 m/s it rolls with half the bank', Math.abs(fastRig.pose.roll - 0.6 * C.rollShareFast) < 0.01, `${(fastRig.pose.roll / 0.6).toFixed(2)}`)
  let shake = 0
  const steady = createEagleState(0, 200, 0, 0, 12)
  const steadyRig = new EagleCameraRig()
  let still = 0
  fly(steady, steadyRig, 2)
  let last = steadyRig.pose.y - steady.y
  fly(steady, steadyRig, 2, () => {
    still = Math.max(still, Math.abs(steadyRig.pose.y - steady.y - last))
    last = steadyRig.pose.y - steady.y
  })
  const rough = createEagleState(0, 400, 0, 0, 70)
  const calm = createEagleState(0, 400, 0, 0, 70)
  const roughRig = new EagleCameraRig()
  const calmRig = new EagleCameraRig()
  for (let t = 0; t < 2; t += DT) {
    rough.z += 70 * DT
    calm.z += 70 * DT
    roughRig.update(rough, 0, DT, ground, undefined, { turbulence: 1 })
    calmRig.update(calm, 0, DT, ground, undefined, { turbulence: 0 })
    shake = Math.max(shake, Math.hypot(roughRig.pose.x - calmRig.pose.x, roughRig.pose.y - calmRig.pose.y))
  }
  check('camera: no buffeting at a glide; a storm shakes a fast stoop more than calm air, by at most 2 times 5 cm', still < 1e-6 && shake > 0.005 && shake <= 2 * C.buffetMost + 1e-9, `glide ${still.toExponential(1)}, storm against calm ${shake.toFixed(3)} m`)
  // Shake as the distance from the same flight with a steady camera.
  const shakeAt = (height: number, speed: number, steady: boolean): number => {
    const a = createEagleState(0, height, 0, 0, speed)
    const b = createEagleState(0, height, 0, 0, speed)
    const shaken = new EagleCameraRig()
    const held = new EagleCameraRig()
    let most = 0
    for (let t = 0; t < 3; t += DT) {
      a.z += speed * DT
      b.z += speed * DT
      shaken.update(a, 0, DT, ground, undefined, { turbulence: 0, steady })
      held.update(b, 0, DT, ground, undefined, { turbulence: 0, steady: true })
      if (t > 1) most = Math.max(most, Math.hypot(shaken.pose.x - held.pose.x, shaken.pose.y - held.pose.y, shaken.pose.z - held.pose.z))
    }
    return most
  }
  const skimShake = shakeAt(3, 32, false)
  const highShake = shakeAt(200, 32, false)
  check('camera: fast and 3 m over the ground it shakes more than high up', skimShake > highShake * 2 && skimShake > 0.01, `${skimShake.toFixed(3)} m against ${highShake.toFixed(3)} m`)
  check('camera: the shake stays within 5 cm across and up', shakeAt(3, 70, false) <= Math.SQRT2 * C.buffetMost + 1e-9, `${shakeAt(3, 70, false).toFixed(3)} m at 70 m/s`)
  check('camera: with reduced motion asked, no shake at all', shakeAt(3, 32, true) === 0)
}


// The secondaries' trailing edge flutters with the dynamic pressure: about four times as much at twice the speed, still when folded.
{
  const most = (airspeed: number, dive: number): number => {
    const f = new FeatherFlutter()
    let peak = 0
    for (let t = 0; t < 6; t += DT) {
      const out = f.update(DT, { airspeed, turbulence: 0.3, load: 1, dive, flap: 0 })
      if (t > 3) for (const v of out.secondaryLift) peak = Math.max(peak, Math.abs(v))
    }
    return peak
  }
  const slow = most(13.5, 0)
  const fast = most(27, 0)
  check('secondaries: flutter grows with the dynamic pressure', fast / slow > 3 && fast / slow < 5 && fast < 3, `${slow.toFixed(2)} and ${fast.toFixed(2)} degrees`)
  check('secondaries: still when folded', most(40, 1) < 1e-3)
}

// Water-skim ground effect: skimming 1 m over water reduces drag and holds speed better than flying high over the same water.
{
  const lakeWorld: FlightWorld = {
    heightAt: () => -5,
    floorAt: () => -5,
    waterAt: () => 0,
    sun: { x: 0, y: 1, z: 0 },
    windDirection: { x: 0, z: 1 },
    windSpeed: 0,
    time: 0,
    elevationOffset: 1000,
    half: 20000,
  }
  const low = createEagleState(0, 1.0, 0, 0, 26)
  const high = createEagleState(0, 30, 0, 0, 26)
  low.race = true
  high.race = true
  let peakSkim = 0
  for (let i = 0; i < 60; i++) {
    stepEagle(low, { ...NO_INPUT, pitch: -0.45 }, lakeWorld, DT)
    stepEagle(high, { ...NO_INPUT, pitch: -0.45 }, lakeWorld, DT)
    peakSkim = Math.max(peakSkim, low.waterSkim)
  }
  check('water skim: skimming low over water sets waterSkim and holds speed better than high flight', peakSkim > 0.5 && high.waterSkim === 0 && low.airspeed > high.airspeed + 0.15, `peakSkim ${peakSkim.toFixed(2)}, low ${low.airspeed.toFixed(2)} vs high ${high.airspeed.toFixed(2)} m/s`)
}

if (failures > 0) {
  console.log(`${failures} failed`)
  process.exit(1)
}
console.log('all race checks passed')
