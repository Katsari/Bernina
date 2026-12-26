/**
 * Music rules and offline renders: the motif's harmonics, episode and silence
 * lengths, the regions along the line, the riding tempo, the station fade,
 * the oscillator count, and clean buffers. Part of `npm run test:audio`.
 */
import { Episodes, episodeLength, JOINT_SPACING, KEY_ROOT, MOTIF, regionWeights, ridingBar, semisOfHarmonic, silenceLength, stationFade, hz, REGION_EDGES, BAR } from '../../app/engine/systems/audio/score'
import { GATE_SETTLE } from '../../app/engine/systems/audio/gate'
import { cutInRests, db, measure, musicPage, spans, type Result, type Spec } from '../lib/music-render'
import { DAY, excerptScenes, flight, loadLine, NIGHT, ride, scene } from '../lib/music-scenes'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}
const cents = (a: number, b: number) => Math.abs(1200 * Math.log2(a / b))

const motifHz = MOTIF.map((h) => hz('D', semisOfHarmonic(h)))
check('motif notes are horn harmonics 8, 9, 10, 12 and 11 of D2', MOTIF.every((h, k) => cents(motifHz[k]!, KEY_ROOT.D * h) < 0.01), motifHz.map((f) => f.toFixed(1)).join(' ') + ' Hz')

let inRange = true
for (let k = 0; k <= 1000; k++) {
  const u = k / 1000
  inRange &&= episodeLength(u, 0) >= 45 && episodeLength(u, 0) <= 120 && episodeLength(u, 1) >= 45 && episodeLength(u, 1) <= 90
  inRange &&= silenceLength(u, 0, 0) >= 2 && silenceLength(u, 0, 0) <= 6 && silenceLength(u, 1, 0) >= 3 && silenceLength(u, 1, 0) <= 9 && silenceLength(u, 0, 1) >= 5 && silenceLength(u, 0, 1) <= 12
}
const share = (sparse: number) => {
  const e = new Episodes(3)
  e.begin(0, 0)
  let music = 0
  for (let t = 0; t < 400000; t += 0.5) {
    e.update(t, sparse, 0)
    if (e.playing) music += 0.5
  }
  return music / 400000
}
const day = share(0)
const night = share(1)
check('episodes 45 to 120 s, rests 2 to 6 s by day, longer at night and on the pass', inRange && day > 0.9 && night > 0.85, `music ${(day * 100).toFixed(1)} % by day, ${(night * 100).toFixed(1)} % at night`)

let smooth = true
let widest = 0
const w = new Float64Array(5)
let previous = regionWeights(0).slice()
for (let c = 0; c <= 61000; c += 10) {
  regionWeights(c, w)
  const sum = w.reduce((a, b) => a + b, 0)
  let step = 0
  for (let r = 0; r < 5; r++) step = Math.max(step, Math.abs(w[r]! - previous[r]!))
  widest = Math.max(widest, step)
  smooth &&= Math.abs(sum - 1) < 1e-9
  previous = w.slice()
}
const centres = [6000, 18000, 31000, 48000, 59000].map((c, r) => regionWeights(c)[r]!)
const mid = REGION_EDGES.map((e, k) => regionWeights(e)[k]!)
check('the region follows the track position with a 1 km crossfade', smooth && widest < 0.025 && centres.every((x) => x === 1) && mid.every((x) => Math.abs(x - 0.5) < 1e-9), `largest change over 10 m ${widest.toFixed(4)}, half way at the edges ${REGION_EDGES.join(', ')} m`)

let tempo = true
let last = { bar: 0, multiple: 0 }
const table: string[] = []
for (let v = 3.5; v <= 25; v += 0.25) {
  const r = ridingBar(v, last.multiple)
  const period = JOINT_SPACING / v
  tempo &&= r.bar >= BAR[0] * 0.85 && r.bar <= BAR[1] * 1.15 && Math.abs(r.bar / period - r.multiple) < 1e-9
  if (r.multiple === last.multiple) tempo &&= r.bar < last.bar
  if (v % 5 === 0) table.push(`${(v * 3.6).toFixed(0)} km/h ${r.bar.toFixed(2)} s`)
  last = r
}
check('riding tempo follows speed, each bar a whole number of rail joints', tempo && ridingBar(2).bar === 0, table.join(', '))
check('stations fade the music out within 150 m', stationFade(200) === 1 && stationFade(150) === 1 && stationFade(100) > 0 && stationFade(100) < 1 && stationFade(50) === 0 && stationFade(10) === 0)

const line = loadLine()
const page = await musicPage()
const render = (spec: Spec, seed = 11) => page.render({ ...spec, seed })
const clean = (label: string, r: Result) => {
  const m = measure(r)
  check(`${label}: no NaN, no clipping, at most 14 oscillators, no errors`, r.nan === 0 && r.peak < 0.9 && r.oscillatorsMax <= 14 && r.errors.length === 0, `peak ${db(r.peak).toFixed(1)} dBFS, ${r.oscillatorsMax} oscillators, music ${db(m.musicRms).toFixed(1)} dB, silence ${db(m.silenceRms).toFixed(0)} dB, worst jump ${m.worstJump.toFixed(2)}`)
  return m
}
try {
  const engadin = await render(scene(line, flight(3000, 15), 300, { ...DAY, palu: 1e9, spiral: 1e9 }))
  const m = clean('Engadin by day', engadin)
  const lead: number[] = []
  for (let k = 0; k < engadin.notes.length; k += 3) if (engadin.notes[k + 1] === 3) lead.push(engadin.notes[k + 2]!)
  const harmonic = lead.every((f) => [6, 8, 9, 10, 11, 12].some((h) => cents(f, KEY_ROOT.D * h) < 0.5))
  check('the Engadin horn plays only harmonics of D2', lead.length > 10 && harmonic, `${lead.length} horn notes, ${[...new Set(lead.map((f) => (f / KEY_ROOT.D).toFixed(2)))].join(' ')}`)
  const s = spans(engadin.trace)
  const music = s.filter((x) => x.kind === 'music' && x.to < 299)
  const silence = s.filter((x) => x.kind === 'silence' && x.from > 1 && x.to < 299)
  check(
    'rendered episodes fit their range, and the rests between them are short',
    music.length > 0 && music.every((x) => x.to - x.from >= 44 && x.to - x.from <= 121) && silence.every((x) => x.to - x.from <= 7) && m.worstJump < 1.5,
    s.map((x) => `${x.kind} ${(x.to - x.from + 1).toFixed(0)} s`).join(', '),
  )

  const ridden = await render(scene(line, ride(6200, 15), 90, { ...DAY, palu: 1e9, spiral: 1e9 }))
  clean('riding', ridden)
  const bass: number[] = []
  for (let k = 0; k < ridden.notes.length; k += 3) if (ridden.notes[k + 1] === 12) bass.push(ridden.notes[k]!)
  const period = JOINT_SPACING / 15
  const firstClick = 0.08
  const onGrid = bass.every((t) => Math.abs(((t - firstClick) / period) % 1) < 0.01 || Math.abs(((t - firstClick) / period) % 1) > 0.99)
  const gaps = bass.slice(1).map((t, k) => t - bass[k]!)
  const bar = ridingBar(15).bar
  // A rest between episodes leaves a gap of whole bars.
  const wholeBars = gaps.every((g) => g > bar - 0.01 && Math.abs(g / bar - Math.round(g / bar)) * bar < 0.01)
  check('Ländler downbeats land on rail clicks, bar from train speed', bass.length > 20 && onGrid && wholeBars, `${bass.length} bass notes, bar ${bar.toFixed(3)} s at 54 km/h, gaps ${Math.min(...gaps).toFixed(3)} to ${Math.max(...gaps).toFixed(3)} s`)

  const station = await render(scene(line, ride(43500, 12, 43759, 60), 120, { ...DAY, palu: 1e9, spiral: 1e9 }))
  clean('into a station', station)
  const playingStopped = station.trace.filter((r) => (r.envelope as number) > 0.9 && (r.t as number) > 36 && (r.t as number) < 80).map((r) => Math.floor(r.t as number))
  const heard = playingStopped.map((t) => Math.max(station.windows[2 * t]!, station.windows[2 * t + 1]!))
  const before = Math.max(...station.windows.slice(20, 40))
  check('music fades out at a station while an episode plays', playingStopped.length >= 5 && Math.max(...heard) < before * 0.01, `${playingStopped.length} s of an episode stopped at Poschiavo, loudest ${db(Math.max(...heard)).toFixed(0)} dB against ${db(before).toFixed(0)} dB on the way in`)

  const phone = await render({ ...scene(line, flight(17500, 5), 300, { ...NIGHT, palu: 1e9, spiral: 1e9 }), sleepy: true })
  const gated = cutInRests(phone, GATE_SETTLE)
  check('on a phone the music is cut off in a rest', gated.rests.length > 0 && gated.cut, `rests of ${gated.rests.join(', ')} s, ${gated.cut ? 'exactly zero' : 'not zero'} after the gate settles`)

  let most = 0
  let bad = 0
  for (const [name, spec] of Object.entries(excerptScenes(line))) {
    const r = await render({ ...spec, seconds: 100, keys: spec.keys.filter((k) => k.at < 100) })
    most = Math.max(most, r.oscillatorsMax)
    if (r.nan > 0 || r.peak >= 0.9 || r.errors.length > 0 || r.oscillatorsMax > 14) {
      bad++
      console.log(`  ${name}: nan ${r.nan}, peak ${r.peak}, errors ${r.errors.join('; ')}`)
    }
  }
  check('every region and state: no NaN or clipping, at most 14 oscillators', bad === 0 && most <= 14, `${Object.keys(excerptScenes(line)).length} scenes, most oscillators ${most}`)
} finally {
  await page.close()
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`}`)
process.exit(failures === 0 ? 0 : 1)
