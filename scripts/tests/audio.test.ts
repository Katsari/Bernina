/**
 * Sound checks through `window.__audio`, since a headless browser cannot listen. Writes
 * `renders/step6/audio.json`. Run with `npm run test:audio` (`SHOTS_PORT` and `--built` work as
 * for the shots).
 */
import type { ChildProcess } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { Vector3 } from 'three'
import { unpack, type BuildingsHeader, type TrackHeader } from '../../app/engine/data/unpack'
import { buildTrackLine } from '../../app/engine/track/line'
import { arcOfChainage, lineTimetable } from '../../app/engine/train/layout'
import { LINE_SPEED, newPosition, ROUND_TRIP, SEARCH_FROM, trainAt, type TrainPosition } from '../../app/engine/train/timetable'
import { SQUEAL_PEAK, TRAIN_LEVEL, tractionGains } from '../../app/engine/systems/audio/levels'
import { Gate, GATE_SETTLE } from '../../app/engine/systems/audio/gate'
import { falloff, panToward } from '../../app/engine/systems/audio/spatial'
import { townSources } from '../../app/engine/systems/audio/town-map'
import { webgpuArgs } from '../lib/gl-args'
import { findFreePort, isServingBernina, startServer, stopServer } from '../lib/serve'

/** Runs inside Chromium; declared here so the scripts need no DOM types. */
declare function requestAnimationFrame(callback: () => void): number
declare const document: { querySelector(selector: string): unknown }
declare class Event {
  constructor(type: string, init?: { bubbles?: boolean })
}

interface TrainAudio {
  distance: number
  gain: number
  gainParam: number
  rumble: number
  clicks: number
  doppler: number
  radius: number
  squeal: number
  squealParam: number
  interior: boolean
  cutoff: number
  tunnel: number
  ring: number
}

interface AudioState {
  started: boolean
  context: string
  latency: string
  baseLatency: number
  awake: { trains: number; ambience: number; music: boolean; cowbells: boolean; station: boolean; of: number }
  interior: boolean
  enclosed: number
  trains: TrainAudio[]
  town: { gain: number; pan: number; distance: number; sources: number }
  ambience: { wind: number; whistle: number; water: number; birds: number; crickets: number; rain: number; total: number }
  inputs: Record<string, number | boolean>
  horns: { time: number; train: number; kind: string; name: string; distance: number; gain: number }[]
  thunders: { audioTime: number; distance: number; arrives: number }[]
  cowbells: { bus: number; heard: number; nearest: number; strikes: number; herds: { x: number; z: number; y: number }[] }
  music: { mood: string; target: number; duck: number; phrases: number; chords: number; notes: number; volume: number; on: boolean; gain: number }
  echo: { valley: number; wall: number; delay: number; wet: number }
  stations: { kind: string; train: number; station: string; time: number; audioTime: number; distance: number; gain: number }[]
  locked: boolean
}

interface Override {
  speed?: number | null
  height?: number | null
  rain?: number | null
  dayTime?: number | null
}

declare const window: {
  __sceneReady?: boolean
  __audio?: {
    state(): AudioState
    override(values: Override | null): void
    thunder(distance: number): void
  }
  __trains?: {
    setTime(seconds: number): void
    advance(seconds: number): void
    hold(on: boolean): void
    state(): { trains: { x: number; y: number; z: number; middle: number; direction: number; speed: number }[] }
  }
  __flyer?: {
    teleport(x: number, y: number, z: number, heading: number, pitch?: number): void
    hold(): void
    state(): { x: number; y: number; z: number }
  }
  __cameras?: { set(name: string): void; seat(coach: number): void; mode(): string }
  __animals?: { wild(): { herds: unknown[] } }
}

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')
const STATION = 'Ospizio Bernina'
/** Seconds of running before the horn point, so the horn fires a few seconds after the jump. */
const LEAD = 4
/** Middle of the Brusio spiral, in metres of arc, where the track radius is about 70 m. */
const BRUSIO_SPIRAL = 55000

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const bytes = readFileSync(join(ROOT, 'public/data/track.bin'))
const line = buildTrackLine(unpack<TrackHeader>(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer))
const table = lineTimetable(line)
const probe = newPosition()

function timeWhen(test: (p: TrainPosition) => boolean): number {
  for (let t = SEARCH_FROM; t < SEARCH_FROM + ROUND_TRIP; t += 0.25) {
    trainAt(table, 0, t, probe)
    if (test(probe)) return t
  }
  throw new Error('no such time in the timetable')
}

const station = line.stations.find((s) => s.name === STATION)!
const hornArc = arcOfChainage(line, station.chainage) - 150
const jumpTo = timeWhen((p) => {
  const head = p.middle + p.direction * (table.units[0]!.length / 2)
  return p.direction > 0 && p.speed > 0 && head >= hornArc - p.speed * LEAD
})
const cruising = timeWhen((p) => p.direction > 0 && p.speed >= LINE_SPEED - 0.01 && p.middle > 9000)
const spiral = timeWhen((p) => p.speed > 5 && Math.abs(p.middle - BRUSIO_SPIRAL) < 20)
const curveA = new Vector3()
const curveB = new Vector3()
function radiusAt(arc: number): number {
  line.tangentAt(arc - 25, curveA)
  line.tangentAt(arc + 25, curveB)
  const dot = (curveA.x * curveB.x + curveA.z * curveB.z) / (Math.hypot(curveA.x, curveA.z) * Math.hypot(curveB.x, curveB.z) || 1)
  const angle = Math.acos(Math.min(1, Math.max(-1, dot)))
  return angle > 1e-5 ? 50 / angle : Infinity
}
const wideCurve = timeWhen((p) => {
  const half = table.units[0]!.length / 2
  const tightest = Math.min(radiusAt(p.middle - half), radiusAt(p.middle), radiusAt(p.middle + half))
  return p.speed > 5 && tightest > 72 && tightest < 100
})
const stopped = timeWhen((p) => p.stoppedAt !== '')
let departs = stopped
while (trainAt(table, 0, departs, probe).speed === 0) departs += 0.25

{
  const db = (ratio: number) => 20 * Math.log10(ratio)
  const oldWhine = (speed: number, effort: number) => {
    const running = Math.min(speed / 9.7, 1.5)
    return 0.02 + 0.07 * effort + 0.03 * effort * Math.max(0, 1 - 0.6 * running)
  }
  const cuts = [2, 5, 9.7].map((speed) => {
    const now = tractionGains(speed, 1)
    return db((TRAIN_LEVEL * (now.motor + now.inverter)) / oldWhine(speed, 1))
  })
  check('train voice level lowered', TRAIN_LEVEL <= 0.85 && TRAIN_LEVEL >= 0.6, `level ${TRAIN_LEVEL}, ${db(TRAIN_LEVEL).toFixed(1)} dB`)
  check('electric whine at least 8 dB quieter', cuts.every((c) => c <= -8), cuts.map((c) => `${c.toFixed(1)} dB`).join(', '))
}

{
  const joins: string[] = []
  const node = { connect: (to: string) => joins.push(`+${to}`), disconnect: (to: string) => void joins.push(`-${to}`) }
  const gate = new Gate(node, 'out', true)
  const heard: boolean[] = []
  for (let now = 0; now <= 10; now += 0.05) heard.push(gate.set(now, now < 2 ? 0.1 : 0))
  const cutAt = heard.indexOf(false) * 0.05
  const woke = gate.set(10.05, 0.1) && gate.awake
  check('a silent layer is cut off after its fade, and joined again when heard', joins.join(' ') === '+out -out +out' && Math.abs(cutAt - 2 - GATE_SETTLE) < 0.1 && woke, `${joins.join(' ')}, cut at ${cutAt.toFixed(2)} s`)
  const kept: string[] = []
  const desk = new Gate({ connect: (to: string) => kept.push(`+${to}`), disconnect: (to: string) => void kept.push(`-${to}`) }, 'out', false)
  for (let now = 0; now <= 10; now += 0.05) desk.set(now, 0)
  check('without sleepy a gate never cuts', kept.join(' ') === '+out' && desk.awake, kept.join(' '))
}

{
  const right = panToward(100, 0, 1, 0)
  const ahead = panToward(0, -100, 1, 0)
  const close = panToward(3, 0, 1, 0)
  check('a source to the right pans right, one ahead stays centred, one beside the ear narrows', right > 0.75 && Math.abs(ahead) < 1e-9 && close > 0 && close < 0.2, `${right.toFixed(2)}, ${ahead.toFixed(2)}, ${close.toFixed(2)}`)
  check('falloff full near, half at twice the distance before the edge, silent past it', falloff(10, 40, 700) > 0.95 && Math.abs(falloff(80, 40, 7000) / falloff(40, 40, 7000) - 0.5) < 0.02 && falloff(700, 40, 700) === 0)
}

const buildingBytes = readFileSync(join(ROOT, 'public/data/buildings.bin'))
const towns = townSources(unpack<BuildingsHeader>(buildingBytes.buffer.slice(buildingBytes.byteOffset, buildingBytes.byteOffset + buildingBytes.byteLength) as ArrayBuffer).metres('centres'))
const poschiavo = line.stations.find((s) => s.name.startsWith('Poschiavo'))!
const square = towns.filter((t) => Math.hypot(t.x - poschiavo.world[0]!, t.z - poschiavo.world[2]!) < 800).sort((a, b) => b.houses - a.houses)[0]
check('village sounds placed from the building footprints, one in Poschiavo', towns.length >= 8 && square !== undefined, `${towns.length} sources, Poschiavo ${square ? `${square.houses} houses` : 'none'}`)
const longest = [...line.tunnels].sort((a, b) => b.end - b.start - (a.end - a.start))[0]!
const tunnelArc = arcOfChainage(line, (longest.start + longest.end) / 2)
const inTunnel = timeWhen((p) => p.speed > 5 && Math.abs(p.middle - tunnelArc) < 15)

const built = process.argv.includes('--built')
const explicitPort = Number(process.env.SHOTS_PORT ?? 0)
const port = explicitPort || (await findFreePort())
const origin = `http://127.0.0.1:${port}`
let server: ChildProcess | null = null
if (!(await isServingBernina(origin))) server = await startServer(port, origin, built)

async function settle(page: Page, ms = 400): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  await page.waitForTimeout(ms)
}

const audio = (page: Page) => page.evaluate(() => window.__audio!.state())

const browser = await chromium.launch({ args: [...webgpuArgs(), '--autoplay-policy=user-gesture-required'] })
const report: Record<string, unknown> = { jumpTo, hornArc, cruising, spiral, wideCurve }
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(String(error)))
  // No `shot=`, so the trains run on the wall clock.
  await page.goto(`${origin}/?preset=lagobianco&trainTime=${jumpTo - 60}`, { waitUntil: 'load' })
  await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: 90_000 })
  // The bells move onto the drawn cow herds once they are placed, when the heights and houses are in.
  // That takes about 300 frames, and SwiftShader on a busy machine draws one or two a second.
  await page.waitForFunction(() => (window.__animals?.wild().herds.length ?? 0) > 0, null, { timeout: 420_000 })

  await page.waitForTimeout(500)
  const before = await audio(page)
  check('no audio before a gesture: the context waits suspended', before.context !== 'running', `context ${before.context}`)

  await page.mouse.click(400, 225)
  await page.waitForTimeout(300)
  const after = await audio(page)
  check('a click starts a running audio context', after.started && after.context === 'running', `context ${after.context}`)
  check('desktop audio keeps interactive latency and every voice joined', after.latency === 'interactive' && after.awake.trains === 3, `${after.latency}, ${after.awake.trains} train voices joined`)

  // The clock runs past the horn point in fixed steps, not frames: a frame moves the train at most
  // 0.25 s, and a slow software-rendered page would take minutes.
  await page.evaluate(([t, run]) => {
    window.__trains!.hold(true)
    window.__trains!.setTime(t!)
    window.__trains!.advance(run!)
    window.__trains!.hold(false)
  }, [jumpTo, LEAD * 2])
  await page.waitForFunction(
    () => {
      const state = window.__audio!.state()
      return state.horns.some((horn) => horn.kind === 'station') && state.trains[0]!.clicks > 0
    },
    null,
    { timeout: 30_000 },
  )
  const horned = await audio(page)
  const firstStation = horned.horns.find((horn) => horn.kind === 'station')!
  check(
    'horn at the first station after the gesture',
    firstStation.name === STATION && firstStation.train === 0,
    `train ${firstStation.train} at ${firstStation.name}, ${firstStation.distance.toFixed(0)} m from the listener, gain ${firstStation.gain.toFixed(3)}`,
  )
  check('rail joint clicks scheduled while running', horned.trains[0]!.clicks > 0, `${horned.trains[0]!.clicks} clicks, rumble ${horned.trains[0]!.rumble.toFixed(3)}`)
  report.horns = horned.horns

  await page.evaluate(() => window.__trains!.hold(true))
  const samples: { requested: number; distance: number; gain: number; gainParam: number }[] = []
  let far: AudioState | null = null
  for (const height of [20, 60, 150, 400, 1000, 2000, 3500]) {
    await page.evaluate((h) => {
      const train = window.__trains!.state().trains[0]!
      window.__flyer!.teleport(train.x, train.y + h, train.z, 0, -1.2)
      window.__flyer!.hold()
    }, height)
    // Software rendering while the world streams can take over a second a frame.
    await settle(page)
    const s = await audio(page)
    samples.push({ requested: height, distance: s.trains[0]!.distance, gain: s.trains[0]!.gain, gainParam: s.trains[0]!.gainParam })
    if (height === 3500) far = s
  }
  report.distance = samples
  let falling = true
  for (let k = 1; k < samples.length; k++) {
    if (samples[k]!.distance > samples[k - 1]!.distance && samples[k]!.gain > samples[k - 1]!.gain) falling = false
  }
  check('gain falls with distance', falling && samples[0]!.gain > samples[3]!.gain, samples.map((s) => `${s.distance.toFixed(0)} m ${s.gain.toFixed(3)}`).join(', '))
  check('silent past 3 km', samples[samples.length - 1]!.gain === 0 && samples[samples.length - 1]!.gainParam < 0.01)
  const worstFollow = Math.max(...samples.map((s) => Math.abs(s.gain - s.gainParam)))
  check('gain node follows the computed gain', worstFollow < 0.02, `worst difference ${worstFollow.toFixed(4)}`)
  check(
    'ambience plays with no train within 3 km',
    far!.trains.every((t) => t.distance > 3000 && t.gain === 0) && far!.ambience.total > 0.01,
    `trains ${far!.trains.map((t) => t.distance.toFixed(0)).join(' and ')} m, ambience ${far!.ambience.total.toFixed(3)} (wind ${far!.ambience.wind.toFixed(3)})`,
  )
  report.far = far

  const windAt = async (speed: number, height: number) => {
    await page.evaluate(([s, h]) => window.__audio!.override({ speed: s!, height: h!, rain: 0 }), [speed, height])
    await settle(page, 200)
    return (await audio(page)).ambience
  }
  const calm = await windAt(0, 10)
  const fast = await windAt(60, 10)
  const high = await windAt(0, 1500)
  check(
    'wind rises with speed and with height',
    fast.wind > calm.wind * 1.5 && high.wind > calm.wind * 1.2 && fast.whistle > calm.whistle && calm.wind > 0,
    `low and still ${calm.wind.toFixed(3)}, fast ${fast.wind.toFixed(3)} (whistle ${fast.whistle.toFixed(3)}), high ${high.wind.toFixed(3)}`,
  )
  const rainAt = async (rain: number) => {
    await page.evaluate((r) => window.__audio!.override({ speed: 0, height: 10, rain: r }), rain)
    await settle(page, 200)
    return (await audio(page)).ambience.rain
  }
  const rains = [await rainAt(0), await rainAt(0.5), await rainAt(1), await rainAt(1.5)]
  check('rain gain follows the rain rate', rains[0] === 0 && rains[1]! > 0 && rains[2]! > rains[1]! && rains[3]! > rains[2]!, rains.map((r) => r.toFixed(3)).join(', '))
  await page.evaluate(() => window.__audio!.override(null))
  report.wind = { calm, fast, high }
  report.rain = rains

  await page.evaluate((t) => window.__trains!.setTime(t), cruising)
  await settle(page, 100)
  const moving = await page.evaluate(() => window.__trains!.state().trains[0]!)
  const dopplerAt = async (sign: number) => {
    const at = line.pointAt(moving.middle + sign * moving.direction * (table.units[0]!.length / 2 + 120), new Vector3())
    await page.evaluate(([x, y, z]) => {
      window.__flyer!.teleport(x!, y! + 25, z!, 0, -0.3)
      window.__flyer!.hold()
    }, [at.x, at.y, at.z])
    await settle(page, 300)
    return (await audio(page)).trains[0]!.doppler
  }
  const approaching = await dopplerAt(1)
  const receding = await dopplerAt(-1)
  check('Doppler above 1 approaching, below 1 receding', approaching > 1.005 && receding < 0.995, `train at ${moving.speed.toFixed(1)} m/s: ahead ${approaching.toFixed(4)}, behind ${receding.toFixed(4)}`)
  report.doppler = { speed: moving.speed, approaching, receding }

  const above = async (time: number) => {
    await page.evaluate((t) => window.__trains!.setTime(t), time)
    await settle(page, 100)
    await page.evaluate(() => {
      const train = window.__trains!.state().trains[0]!
      window.__flyer!.teleport(train.x, train.y + 60, train.z, 0, -1.2)
      window.__flyer!.hold()
    })
  }
  await above(wideCurve)
  await settle(page, 1200)
  const wide = (await audio(page)).trains[0]!
  check('no squeal in a curve wider than 70 m', wide.radius >= 70 && wide.squeal === 0 && wide.squealParam < 1e-4, `radius ${wide.radius.toFixed(0)} m, squeal ${wide.squeal.toFixed(2)}, gain param ${wide.squealParam.toFixed(5)}`)
  await above(spiral)
  await settle(page, 400)
  const squealing = (await audio(page)).trains[0]!
  await settle(page, 800)
  const later = (await audio(page)).trains[0]!
  const peak = Math.max(squealing.squealParam, later.squealParam)
  check('soft squeal on the Brusio spiral', squealing.squeal > 0.3 && squealing.squealParam > 0 && squealing.radius < 70 && peak <= SQUEAL_PEAK, `radius ${squealing.radius.toFixed(0)} m, squeal ${squealing.squeal.toFixed(2)}, gain param ${squealing.squealParam.toFixed(4)} then ${later.squealParam.toFixed(4)}, limit ${SQUEAL_PEAK}`)
  report.squeal = { wide, squealing, later }

  await above(inTunnel)
  await settle(page, 1000)
  const buried = (await audio(page)).trains[0]!
  check('a train deep in a tunnel heard from above: muffled and ringing', buried.tunnel > 0.6 && buried.cutoff < 2000 && buried.ring > 0.4, `tunnel ${buried.tunnel.toFixed(2)}, cut-off ${buried.cutoff.toFixed(0)} Hz, reverb send ${buried.ring.toFixed(2)}, ${buried.distance.toFixed(0)} m`)
  report.tunnel = { longest, buried }

  await page.evaluate(() => window.__cameras!.seat(0))
  await settle(page, 400)
  const riding = await audio(page)
  const ridden = riding.trains.find((t) => t.interior)
  check('interior mix in the ride camera', riding.interior && ridden !== undefined && ridden.gain === 1, `camera ${await page.evaluate(() => window.__cameras!.mode())}, ridden train ${ridden ? riding.trains.indexOf(ridden) : 'none'} at ${ridden?.distance.toFixed(1)} m`)
  await page.evaluate((t) => window.__trains!.setTime(t), inTunnel)
  await page.evaluate(() => window.__cameras!.seat(0))
  await settle(page, 1500)
  const deep = await audio(page)
  const rider = deep.trains.find((t) => t.interior)
  check('riding through a tunnel: the listener is enclosed and the coach rings', deep.enclosed > 0.5 && rider !== undefined && rider.ring > 0.1, `enclosed ${deep.enclosed.toFixed(2)}, reverb send ${rider?.ring.toFixed(2)}`)
  await page.evaluate(() => window.__cameras!.set('fly'))

  if (square) {
    const townAt = async (dx: number, up: number) => {
      await page.evaluate(([x, y, z]) => {
        window.__flyer!.teleport(x!, y!, z!, 0, -0.2)
        window.__flyer!.hold()
      }, [square.x - dx, poschiavo.world[1]! + up, square.z])
      await settle(page, 800)
      return (await audio(page)).town
    }
    const beside = await townAt(120, 40)
    const away = await townAt(120, 1500)
    check('a village heard from beside it, to the right, and silent 1.5 km above it', beside.gain > 0.1 && beside.pan > 0.3 && away.gain === 0, `beside ${beside.gain.toFixed(2)} pan ${beside.pan.toFixed(2)} at ${beside.distance.toFixed(0)} m, above ${away.gain}`)
    report.town = { square, beside, away }
  }

  // Thunder from a strike 3 km away arrives about 8.7 s after the flash.
  await page.evaluate(() => window.__audio!.thunder(3000))
  const thunder = (await audio(page)).thunders.at(-1)
  check('thunder delayed by distance', thunder !== undefined && Math.abs(thunder.arrives - thunder.audioTime - 3000 / 343) < 0.01, thunder ? `${(thunder.arrives - thunder.audioTime).toFixed(2)} s` : 'none')

  await page.evaluate(() => window.__trains!.hold(true))
  const herds = (await audio(page)).cowbells.herds
  check('herds placed on the pastures', herds.length > 0, `${herds.length} herds`)
  const bellsAt = async (x: number, y: number, z: number, dayTime: number, ms: number) => {
    await page.evaluate(([px, py, pz, t]) => {
      window.__audio!.override({ dayTime: t! })
      window.__flyer!.teleport(px!, py!, pz!, 0, -0.2)
      window.__flyer!.hold()
    }, [x, y, z, dayTime])
    await settle(page, ms)
    return (await audio(page)).cowbells
  }
  if (herds.length > 0) {
    const herd = herds[0]!
    const day = await bellsAt(herd.x, herd.y + 6, herd.z, 0.4, 3000)
    const night = await bellsAt(herd.x, herd.y + 6, herd.z, 0.95, 300)
    const low = line.pointAt(BRUSIO_SPIRAL, new Vector3())
    const lowFromHerds = Math.min(...herds.map((h) => Math.hypot(h.x - low.x, h.z - low.z)))
    const valley = await bellsAt(low.x, low.y + 6, low.z, 0.4, 300)
    check(
      'cowbells only on the pastures by day',
      day.heard > 0.002 && day.strikes > 0 && night.heard === 0 && valley.heard === 0 && lowFromHerds > 700,
      `at a herd by day ${day.heard.toFixed(4)} (${day.strikes} strikes, nearest cow ${day.nearest.toFixed(0)} m), at night ${night.heard}, in the Brusio valley ${valley.heard} (${lowFromHerds.toFixed(0)} m from a herd)`,
    )
    report.cowbells = { herds, day, night, valley }
  }

  await settle(page, 800)
  const echoLow = (await audio(page)).echo
  const brusio = line.pointAt(BRUSIO_SPIRAL, new Vector3())
  await page.evaluate(([x, y, z]) => {
    window.__flyer!.teleport(x!, y! + 2000, z!, 0, -0.2)
    window.__flyer!.hold()
  }, [brusio.x, brusio.y, brusio.z])
  await settle(page, 800)
  const echoHigh = (await audio(page)).echo
  check('valley echo low in the valley, none high above', echoLow.wet > 0.05 && echoHigh.wet < echoLow.wet, `in the valley ${echoLow.wet.toFixed(3)} (walls ${(echoLow.valley * 8).toFixed(0)} of 8, delay ${echoLow.delay.toFixed(2)} s), 2 km up ${echoHigh.wet.toFixed(3)}`)
  report.echo = { low: echoLow, high: echoHigh }

  const slide = async (value: number) => {
    await page.evaluate((v) => {
      const input = document.querySelector('input[aria-label="Music volume"]') as unknown as { value: string; dispatchEvent(e: unknown): void }
      input.value = String(v)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }, value)
    await settle(page, 200)
    return (await audio(page)).music
  }
  await page.evaluate(() => window.__audio!.override({ dayTime: 0.4, height: 500 }))
  const quiet = await slide(0.2)
  const loud = await slide(0.8)
  await page.waitForTimeout(3500)
  const settled = (await audio(page)).music
  await page.evaluate(() => window.__audio!.override({ dayTime: 0.4, height: 3 }))
  await settle(page, 200)
  const ground = (await audio(page)).music
  await page.evaluate(() => (document.querySelector('.menu__sound .menu__switch + .menu__switch') as unknown as { click(): void }).click())
  await settle(page, 200)
  const off = (await audio(page)).music
  await page.evaluate(() => (document.querySelector('.menu__sound .menu__switch + .menu__switch') as unknown as { click(): void }).click())
  await page.evaluate(() => window.__audio!.override(null))
  check(
    'music gain follows the slider',
    Math.abs(loud.target / quiet.target - 4) < 0.05 && Math.abs(settled.gain - settled.target) < 0.005 && settled.gain > 0 && !off.on && off.target === 0,
    `slider 0.2: ${quiet.target.toFixed(4)}, 0.8: ${loud.target.toFixed(4)}, gain node ${settled.gain.toFixed(4)}, switched off ${off.target}; ${settled.phrases} phrases, ${settled.chords} chords, mood ${settled.mood}`,
  )
  check('music drops near the ground', ground.target < loud.target * 0.5 && ground.duck < 0.5, `500 m up ${loud.target.toFixed(4)}, 3 m up ${ground.target.toFixed(4)}`)
  report.music = { quiet, loud, settled, ground, off }

  await page.evaluate((t) => window.__trains!.setTime(t), departs - 16)
  await settle(page, 100)
  await page.evaluate(() => {
    const train = window.__trains!.state().trains[0]!
    window.__flyer!.teleport(train.x, train.y + 30, train.z, 0, -1.2)
    window.__flyer!.hold()
  })
  await settle(page, 200)
  // Half a second at a time, with a frame between, so the audio sees every step.
  for (let k = 0; k < 40; k++) {
    await page.evaluate(() => window.__trains!.advance(0.5))
    await settle(page, 30)
  }
  const leaving = await audio(page)
  const gong = leaving.stations.find((s) => s.kind === 'gong' && s.train === 0)
  const whistle = leaving.stations.find((s) => s.kind === 'whistle' && s.train === 0)
  // The departure horn can be held back by the horn spacing after the clock
  // jumped back, so the timetable's own departure time is the reference.
  const moved = leaving.trains[0]!.clicks > 0 || (await page.evaluate(() => window.__trains!.state().trains[0]!.speed)) > 0
  check(
    'station gong before departure',
    gong !== undefined && whistle !== undefined && moved && gong.time < whistle.time && whistle.time < departs && departs - gong.time <= 12.5 && gong.gain > 0.3,
    gong && whistle
      ? `${gong.station}: gong ${(departs - gong.time).toFixed(1)} s and whistle ${(departs - whistle.time).toFixed(1)} s before leaving, ${gong.distance.toFixed(0)} m away, gain ${gong.gain.toFixed(2)}`
      : `gong ${!!gong}, whistle ${!!whistle}`,
  )
  report.stations = leaving.stations

  check('no page errors', errors.length === 0, errors.join(' | '))
  report.errors = errors

} finally {
  await browser.close()
  stopServer(server)
}

mkdirSync(join(ROOT, 'renders/step6'), { recursive: true })
writeFileSync(join(ROOT, 'renders/step6/audio.json'), `${JSON.stringify(report, null, 2)}\n`)
console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`}`)
process.exit(failures === 0 ? 0 : 1)
