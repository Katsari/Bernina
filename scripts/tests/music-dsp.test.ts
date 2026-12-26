/**
 * The worklet score's voices, rendered in Node through the engine: tuning by
 * YIN, decay times, brightness against velocity, denormals after a long
 * silence, the 600-unit limit and the real cost per frame. Part of
 * `npm run test:audio`.
 */
import { Engine } from '../../app/engine/systems/audio/music/dsp/engine'
import { HARP, PIZZICATO } from '../../app/engine/systems/audio/music/dsp/pluck'
import { CELESTA } from '../../app/engine/systems/audio/music/dsp/modal'
import { F_SLUR, INST_COST, Inst, REVERB_COST, UNIT_LIMIT } from '../../app/engine/systems/audio/music/protocol'
import { centroid, cents, mono, RATE, records, renderNotes, t60, yin, type NoteSpec } from '../lib/music-analysis'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

/** Mean pitch in cents from `hz` over three windows of a held note, dry; early windows for notes that die away. */
function pitchError(inst: number, hz: number, early = false): number {
  const x = mono(renderNotes([{ time: 0, inst, hz, vel: 0.6, dur: 2.2, part: 0 }], 2.4, { dry: true }))
  let sum = 0
  for (const at of early ? [0.15, 0.25, 0.35] : [0.7, 1.1, 1.5]) sum += cents(yin(x, RATE, Math.round(at * RATE), 4096, 35, 3000), hz)
  return sum / 3
}

const pitched: [string, number, number[]][] = [
  ['horn', Inst.Horn, [146.8, 220, 293.7, 440, 587.3]],
  ['alphorn', Inst.Alphorn, [440.5, 587.3, 807.6]],
  ['clarinet', Inst.Clarinet, [146.8, 196, 293.7, 440, 587.3, 740]],
  ['cello', Inst.Cello, [98, 146.8, 220, 293.7, 440]],
  ['pad', Inst.Pad, [146.8, 293.7, 587.3]],
  ['örgeli', Inst.Orgeli, [293.7, 440, 587.3]],
  ['harp', Inst.Harp, [73.4, 146.8, 293.7, 587.3, 1174.7]],
  ['guitar', Inst.Guitar, [98, 196, 392]],
  ['pizzicato', Inst.Bass, [41.2, 55, 73.4, 110]],
  ['celesta', Inst.Celesta, [587.3, 1174.7]],
]
for (const [name, inst, freqs] of pitched) {
  const errors = freqs.map((f) => pitchError(inst, f, inst === Inst.Celesta))
  const worst = Math.max(...errors.map(Math.abs))
  check(`${name} plays in tune within 3 cents`, worst <= 3, errors.map((e) => e.toFixed(1)).join(' ') + ' cents')
}

/** T60 of a free-ringing note against the model's figure for its pitch. */
function decay(inst: number, hz: number, target: number): number {
  const x = mono(renderNotes([{ time: 0, inst, hz, vel: 0.7, dur: 30 }], Math.min(12, target * 1.3 + 1), { dry: true }))
  return t60(x, RATE, Math.round(0.3 * RATE), -3, -30) / target
}
const ring = (model: { t60: number; t60Octave: number }, hz: number) => model.t60 * model.t60Octave ** Math.log2(hz / 261.63)
const decays = [
  ['harp', decay(Inst.Harp, 293.7, ring(HARP, 293.7))],
  ['harp high', decay(Inst.Harp, 880, ring(HARP, 880))],
  ['pizzicato', decay(Inst.Bass, 73.4, ring(PIZZICATO, 73.4))],
  ['celesta', decay(Inst.Celesta, 880, CELESTA.modes[0]![2] * CELESTA.t60Octave ** Math.log2(880 / 261.63))],
] as const
check('plucks and the celesta ring for their set T60 within 20 %', decays.every(([, r]) => Math.abs(r - 1) <= 0.2), decays.map(([n, r]) => `${n} ${(r * 100).toFixed(0)} %`).join(', '))

const bright = [0.25, 0.55, 0.9].map((vel) => {
  const x = mono(renderNotes([{ time: 0, inst: Inst.Horn, hz: 293.7, vel, dur: 1.5, part: 0 }], 1.6, { dry: true }))
  return centroid(x, RATE, Math.round(0.6 * RATE), 8192, 293.7)
})
check('the horn grows brighter with velocity', bright[0]! < bright[1]! && bright[1]! < bright[2]!, bright.map((c) => `${c.toFixed(0)} Hz`).join(' < '))

const slurred = mono(
  renderNotes(
    [
      { time: 0, inst: Inst.Clarinet, hz: 293.7, vel: 0.6, dur: 0.53, part: 0 },
      { time: 0.5, inst: Inst.Clarinet, hz: 369.99, vel: 0.6, dur: 0.8, part: 0, flags: F_SLUR },
    ],
    1.4,
    { dry: true },
  ),
)
let gap = Infinity
for (let i = Math.round(0.45 * RATE); i < Math.round(0.6 * RATE); i += 240) {
  let s = 0
  for (let k = 0; k < 240; k++) s += slurred[i + k]! ** 2
  gap = Math.min(gap, Math.sqrt(s / 240))
}
let held = 0
for (let k = 0; k < 4800; k++) held += slurred[Math.round(0.3 * RATE) + k]! ** 2
held = Math.sqrt(held / 4800)
check('a slur stays connected: the clarinet never falls 12 dB between the notes', gap > held / 4, `lowest ${(20 * Math.log10(gap / held)).toFixed(1)} dB against the held note`)

// Ten minutes after one note the output is exactly zero, and rendering it costs no more than an engine that never played.
{
  const engine = new Engine(RATE, 5)
  engine.push(records([{ time: 0, inst: Inst.Harp, hz: 110, vel: 0.9, dur: 5 }]))
  const l = new Float32Array(128)
  const r = new Float32Array(128)
  const minute = RATE * 60
  let nonzero = 0
  let lateNs = 0
  for (let f = 0; f < minute * 10; f += 128) {
    const t0 = f >= minute * 9 ? process.hrtime.bigint() : 0n
    engine.process(l, r, 128, f)
    if (f >= minute * 9) {
      lateNs += Number(process.hrtime.bigint() - t0)
      for (let i = 0; i < 128; i++) if (l[i] !== 0 || r[i] !== 0) nonzero++
    }
  }
  const idle = new Engine(RATE, 5)
  let idleNs = 0
  for (let f = 0; f < minute; f += 128) {
    const t0 = process.hrtime.bigint()
    idle.process(l, r, 128, f)
    idleNs += Number(process.hrtime.bigint() - t0)
  }
  check('ten minutes after one note the output is exactly zero and no slower', nonzero === 0 && lateNs < idleNs * 2 + 5e6, `${nonzero} nonzero samples in the last minute, ${(lateNs / minute).toFixed(2)} ns per frame against ${(idleNs / minute).toFixed(2)} idle`)
}

// Flooded with notes, the engine steals and never goes over the limit.
{
  const notes: NoteSpec[] = []
  for (let k = 0; k < 24; k++) notes.push({ time: k * 0.05, inst: Inst.Harp, hz: 200 + k * 30, vel: 0.6, dur: 4 })
  for (let k = 0; k < 6; k++) notes.push({ time: 0.3, inst: Inst.Pad, hz: 150 + k * 40, vel: 0.5, dur: 4, part: k })
  notes.push({ time: 0.6, inst: Inst.Horn, hz: 293.7, vel: 0.6, dur: 2, part: 0 }, { time: 0.6, inst: Inst.Clarinet, hz: 220, vel: 0.6, dur: 2, part: 1 })
  const r = renderNotes(notes, 3)
  check(`a flood of notes stays within ${UNIT_LIMIT} units by stealing plucks and pads`, r.engine.stats.peakUnits <= UNIT_LIMIT && r.engine.stats.stolen > 0, `peak ${r.engine.stats.peakUnits} units, ${r.engine.stats.stolen} stolen, ${r.engine.stats.dropped} dropped`)
}

// The plan's densest north scene, and a set filling the whole limit by the table, measured for real.
{
  const lejs: NoteSpec[] = [
    { time: 0, inst: Inst.Horn, hz: 293.7, dur: 5, part: 0 },
    { time: 0, inst: Inst.Clarinet, hz: 220, dur: 5, part: 1 },
    { time: 0, inst: Inst.Pad, hz: 146.8, dur: 5, part: 2 },
    { time: 0, inst: Inst.Pad, hz: 220, dur: 5, part: 3 },
    { time: 0, inst: Inst.Pad, hz: 293.7, dur: 5, part: 4 },
    { time: 0, inst: Inst.Harp, hz: 587.3, dur: 5 },
    { time: 0, inst: Inst.Harp, hz: 880, dur: 5 },
  ]
  const full: NoteSpec[] = [...lejs.slice(0, 2), { time: 0, inst: Inst.Cello, hz: 146.8, dur: 5, part: 5 }, lejs[5]!, lejs[6]!]
  const units = (set: NoteSpec[]) => set.reduce((u, n) => u + INST_COST[n.inst]!, REVERB_COST)
  const cost = (set: NoteSpec[]) => {
    let best = Infinity
    for (let k = 0; k < 4; k++) best = Math.min(best, renderNotes(set, 4).nsPerFrame)
    return best
  }
  const a = cost(lejs)
  const b = cost(full)
  check('the densest sets cost under 600 ns per frame on this machine', a < 600 && b < 600 && units(full) <= UNIT_LIMIT, `Lejs by day ${units(lejs)} units, ${a.toFixed(0)} ns per frame; a full set ${units(full)} units, ${b.toFixed(0)} ns per frame (${((b * 48000) / 1e7).toFixed(2)} % of real time)`)
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`}`)
process.exit(failures === 0 ? 0 : 1)
