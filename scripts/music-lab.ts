/**
 * The instrument lab: renders each voice of the worklet score on its own in Node,
 * through the same engine and reverb as the game, to WAV sheets of a scale, a
 * phrase and a dynamics sweep. Prints pitch, decay and brightness per sheet.
 * `--cpu` measures each voice's cost in nanoseconds per frame instead.
 *
 * Run with `npm run music-lab [-- name ...] [--out=dir] [--cpu]`.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Fdn } from '../app/engine/systems/audio/music/dsp/fdn'
import { F_SLUR, F_SOFT, F_STACCATO, Inst } from '../app/engine/systems/audio/music/protocol'
import { cents, mono, RATE, renderNotes, writeStereoWav, yin, type NoteSpec } from './lib/music-analysis'

const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) ?? resolve('renders/music-v2/lab')
const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const D4 = 293.66
/** Equal-tempered pitch `semis` above D4. */
const et = (semis: number) => D4 * 2 ** (semis / 12)
const MAJOR = [0, 2, 4, 5, 7, 9, 11]
/** Pure ratios of the major scale over its tonic, as horns play them; 4^ is harmonic 11. */
const JUST = [1, 9 / 8, 5 / 4, 4 / 3, 3 / 2, 5 / 3, 15 / 8]
const FA = 11 / 8
const degree = (d: number, octave = 0) => et(MAJOR[(d - 1) % 7]! + 12 * (octave + Math.floor((d - 1) / 7)))
const pure = (d: number, octave = 0) => D4 * JUST[(d - 1) % 7]! * 2 ** (octave + Math.floor((d - 1) / 7))

interface Sheet {
  seconds: number
  notes: NoteSpec[]
  /** Held notes whose pitch the lab reports. Rung notes overlap, so their tuning is left to the tests. */
  probes: { at: number; hz: number }[]
}

const RUNG: number[] = [Inst.Harp, Inst.Guitar, Inst.Bass, Inst.Bell, Inst.Celesta, Inst.Glass]

/** A scale, then a phrase, then one note at five dynamics, laid end to end. */
function sheet(parts: { notes: NoteSpec[]; length: number }[]): Sheet {
  const notes: NoteSpec[] = []
  const probes: Sheet['probes'] = []
  let t = 0.2
  for (const p of parts) {
    for (const n of p.notes) {
      notes.push({ ...n, time: n.time + t })
      if ((n.dur ?? 1) >= 0.45 && !(n.flags && n.flags & F_SLUR) && !RUNG.includes(n.inst)) probes.push({ at: n.time + t, hz: n.hz })
    }
    t += p.length
  }
  return { seconds: t + 3, notes, probes }
}

/** Notes one after another from `beats` of `beat` seconds each. */
function line(inst: number, pitches: number[], beats: number[], beat: number, extra: Partial<NoteSpec> = {}, legato = 0.95): { notes: NoteSpec[]; length: number } {
  const notes: NoteSpec[] = []
  let t = 0
  pitches.forEach((hz, k) => {
    const len = (beats[k] ?? 1) * beat
    if (hz > 0) notes.push({ time: t, inst, hz, dur: len * legato, part: 0, ...extra })
    t += len
  })
  return { notes, length: t + 0.8 }
}

function sweep(inst: number, hz: number, len: number, extra: Partial<NoteSpec> = {}): { notes: NoteSpec[]; length: number } {
  const vels = [0.15, 0.35, 0.55, 0.75, 0.95]
  return { notes: vels.map((vel, k) => ({ time: k * (len + 0.5), inst, hz, vel, dur: len, part: 0, ...extra })), length: vels.length * (len + 0.5) + 0.8 }
}

const slurred = (n: { notes: NoteSpec[]; length: number }, glide = 0) => ({
  length: n.length,
  notes: n.notes.map((x, k) => ({ ...x, flags: (x.flags ?? 0) | (k > 0 ? F_SLUR : 0), dur: k < n.notes.length - 1 ? (n.notes[k + 1]!.time - x.time) + 0.03 : x.dur, glide })),
})

function chords(inst: number, chordList: number[][], beat: number, beats: number, extra: Partial<NoteSpec> = {}): { notes: NoteSpec[]; length: number } {
  const notes: NoteSpec[] = []
  chordList.forEach((chord, k) => {
    chord.forEach((hz, v) => notes.push({ time: k * beat * beats, inst, hz, dur: beat * beats * 1.02, part: v, pan: (v - 1.5) * 0.25, flags: F_SLUR, ...extra }))
  })
  return { notes, length: chordList.length * beat * beats + 1.5 }
}

const SHEETS: Record<string, () => Sheet> = {
  horn: () =>
    sheet([
      line(Inst.Horn, [1, 2, 3, 4, 5, 6, 7, 8].map((d) => pure(d)), [1, 1, 1, 1, 1, 1, 1, 2], 0.62, { vel: 0.5 }),
      slurred(line(Inst.Horn, [pure(1), pure(2), pure(3), pure(5), D4 * FA, pure(3)], [1, 1, 1, 2, 1, 3], 0.95, { vel: 0.5, vibDepth: 3, vibOnset: 0.35 }, 1.02)),
      line(Inst.Horn, [pure(1), pure(2), pure(3), 0, pure(2), pure(1)], [1, 1, 3, 1, 1, 3], 0.95, { vel: 0.45 }, 0.9),
      sweep(Inst.Horn, pure(5), 1.4),
    ]),
  alphorn: () =>
    sheet([
      line(Inst.Alphorn, [6, 8, 9, 10, 11, 12, 13, 16].map((h) => 73.416 * h), [1, 1, 1, 1, 1, 1, 1, 2], 0.8, { vel: 0.5 }),
      slurred(line(Inst.Alphorn, [8, 9, 10, 12, 11].map((h) => 73.416 * h), [1, 1, 1, 2, 5], 1, { vel: 0.55, vibDepth: 2 }, 1.02), 0.07),
      sweep(Inst.Alphorn, 73.416 * 12, 1.8),
    ]),
  clarinet: () =>
    sheet([
      line(Inst.Clarinet, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((d) => degree(d, -1)), [...new Array(14).fill(0.5), 2], 0.5, { vel: 0.5 }),
      slurred(line(Inst.Clarinet, [degree(5, -1), degree(3, -1), degree(2, -1), degree(1, -1), degree(5, -2 + 1), degree(1, 0)], [1, 1, 1, 2, 1, 3], 0.95, { vel: 0.5, vibDepth: 4, vibOnset: 0.4 }, 1.02)),
      line(Inst.Clarinet, [degree(1), degree(3), degree(5), degree(3), degree(1)], [0.5, 0.5, 0.5, 0.5, 1], 0.5, { vel: 0.55, flags: F_STACCATO }),
      sweep(Inst.Clarinet, degree(5, -1), 1.4),
    ]),
  harp: () =>
    sheet([
      line(Inst.Harp, [1, 3, 5, 8, 10, 12, 15, 17, 19, 22].map((d) => degree(d, -1)), [...new Array(9).fill(0.5), 3], 0.36, { vel: 0.55, dur: 3 }),
      {
        // Chords arpeggiated upward, as a harpist rolls them: D, G over D, A over D, D.
        notes: [
          [0, 7, 12, 16, 19],
          [0, 7, 11, 14, 19],
          [0, 9, 13, 16, 21],
          [0, 7, 12, 16, 24],
        ].flatMap((chord, k) => chord.map((s, v) => ({ time: k * 1.9 + v * 0.07, inst: Inst.Harp, hz: et(s - 12), vel: 0.45 + 0.05 * v, dur: 2.5, pan: -0.3 + v * 0.15 }))),
        length: 8.5,
      },
      sweep(Inst.Harp, degree(5), 1.8, { dur: 2.5 }),
    ]),
  pizzicato: () =>
    sheet([
      line(Inst.Bass, [1, 2, 3, 4, 5, 6, 7, 8].map((d) => degree(d, -2)), [1, 1, 1, 1, 1, 1, 1, 2], 0.55, { vel: 0.6, dur: 0.45 }),
      line(Inst.Bass, [degree(1, -2), degree(5, -3), degree(1, -2), degree(4, -3), degree(5, -3), degree(5, -2), degree(1, -2)], [1, 1, 1, 1, 1, 1, 2], 0.6, { vel: 0.65 }, 0.8),
      sweep(Inst.Bass, degree(1, -2), 1),
    ]),
  cello: () =>
    sheet([
      line(Inst.Cello, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((d) => degree(d, -2)), [1, 1, 1, 1, 1, 1, 1, 1, 1, 2], 0.7, { vel: 0.45, vibDepth: 14 }),
      slurred(line(Inst.Cello, [degree(6, -2), degree(5, -2), degree(3, -2), degree(1, -1), degree(7, -2), degree(6, -2)], [2, 1, 1, 2, 1, 3], 0.9, { vel: 0.45, vibDepth: 18, vibOnset: 0.3 }, 1.02), 0.09),
      line(Inst.Cello, [degree(1, -2), degree(5, -2), degree(1, -1)], [2, 2, 3], 0.8, { vel: 0.4, vibDepth: 16, flags: F_SOFT }),
      sweep(Inst.Cello, degree(5, -2), 1.8, { vibDepth: 15 }),
    ]),
  pad: () =>
    sheet([
      chords(
        Inst.Pad,
        [
          [0, 9, 14, 18],
          [0, 11, 14, 19],
          [0, 9, 14, 18],
          [0, 9, 13, 16],
          [0, 9, 14, 18],
        ].map((c) => c.map((s) => et(s - 12))),
        0.95,
        3,
        { vel: 0.45 },
      ),
      sweep(Inst.Pad, degree(5, -1), 2),
    ]),
  orgeli: () =>
    sheet([
      {
        // Ländler: bass on one, short dry chords on two and three.
        notes: [0, 0, 7, 7, 0, 5, 7, 0].flatMap((root, bar) => {
          const t = bar * 1.3
          const chord = root === 0 ? [0, 4, 7] : root === 7 ? [-1, 2, 7] : [0, 5, 9]
          const bass: NoteSpec = { time: t, inst: Inst.Bass, hz: et(root - 24 - (root === 7 ? 12 : 0)), vel: 0.6, dur: 0.35 }
          const ch = [1, 2].flatMap((b) => chord.map((s, v) => ({ time: t + (b * 1.3) / 3, inst: Inst.Orgeli, hz: et(s), vel: 0.45, dur: 0.16, flags: F_STACCATO, pan: 0.2 + v * 0.05 })))
          return [bass, ...ch]
        }),
        length: 11,
      },
      line(Inst.Orgeli, [degree(1, 1), degree(2, 1), degree(3, 1), degree(5, 1), degree(4, 1), degree(3, 1), degree(2, 1), degree(1, 1)], [1, 1, 1, 2, 1, 1, 1, 3], 0.36, { vel: 0.55 }, 0.85),
      sweep(Inst.Orgeli, degree(5), 1.2),
    ]),
  bells: () =>
    sheet([
      line(Inst.Bell, [degree(1, 1), degree(5), degree(1)], [4, 4, 6], 1, { vel: 0.7, dur: 0.2 }),
      line(Inst.Celesta, [degree(1, 1), degree(2, 1), degree(3, 1), degree(5, 1), degree(3, 1), degree(8, 1)], [1, 1, 1, 2, 1, 3], 0.55, { vel: 0.5, dur: 0.2 }),
      { notes: [16, 18, 20, 24].map((h, k) => ({ time: k * 1.2, inst: Inst.Glass, hz: 73.416 * h, vel: 0.5, dur: 5 - k, part: -1 })), length: 8 },
      sweep(Inst.Celesta, degree(5, 1), 1.2, { dur: 0.2 }),
    ]),
  guitar: () =>
    sheet([
      line(Inst.Guitar, [1, 2, 3, 4, 5, 6, 7, 8].map((d) => degree(d, -1)), [1, 1, 1, 1, 1, 1, 1, 2], 0.45, { vel: 0.55, dur: 1.5 }),
      {
        notes: [0, 1, 2, 3].flatMap((bar) => [1, 2].flatMap((b) => [-5, 0, 4, 7].map((s, v) => ({ time: bar * 1.3 + (b * 1.3) / 3 + v * 0.012, inst: Inst.Guitar, hz: et(s + (bar === 2 ? 2 : 0)), vel: 0.45, dur: 0.35, pan: -0.3 })))),
        length: 6,
      },
      sweep(Inst.Guitar, degree(5, -1), 1.2, { dur: 1 }),
    ]),
}

function report(name: string, s: Sheet, x: Float32Array): void {
  const tuning: number[] = []
  for (const p of s.probes) {
    const from = Math.round((p.at + 0.25) * RATE)
    const f = yin(x, RATE, from, 4096, 35, 3000)
    if (Number.isFinite(f)) {
      const c = cents(f, p.hz)
      // An octave error is the detector, not the tuning.
      tuning.push(Math.abs(c) > 600 ? c - 1200 * Math.round(c / 1200) : c)
    }
  }
  const worst = tuning.length ? Math.max(...tuning.map(Math.abs)) : NaN
  let peak = 0
  for (const v of x) peak = Math.max(peak, Math.abs(v))
  const pitch = tuning.length ? `, held notes within ${worst.toFixed(1)} cents` : ''
  console.log(`${name.padEnd(10)} ${s.seconds.toFixed(0)} s  peak ${peak.toFixed(2)}${pitch}`)
}

async function cpu(): Promise<void> {
  const insts: [string, number, number][] = [
    ['horn', Inst.Horn, 293.7],
    ['alphorn', Inst.Alphorn, 587.3],
    ['clarinet', Inst.Clarinet, 220],
    ['cello', Inst.Cello, 146.8],
    ['violin', Inst.Violin, 440],
    ['pad', Inst.Pad, 220],
    ['orgeli', Inst.Orgeli, 293.7],
    ['harp', Inst.Harp, 293.7],
    ['pizzicato', Inst.Bass, 73.4],
    ['bell', Inst.Bell, 587.3],
    ['celesta', Inst.Celesta, 880],
  ]
  const run = (notes: NoteSpec[]) => {
    let best = Infinity
    for (let k = 0; k < 4; k++) best = Math.min(best, renderNotes(notes, 3).nsPerFrame)
    return best
  }
  const probe: NoteSpec = { time: 0, inst: Inst.Glass, hz: 1000, vel: 1e-4, dur: 3.5 }
  const base = run([probe])
  console.log(`engine with the reverb running: ${base.toFixed(1)} ns per frame`)
  for (const [name, inst, hz] of insts) {
    const n = 6
    const notes: NoteSpec[] = [probe]
    for (let k = 0; k < n; k++) notes.push({ time: 0, inst, hz: hz * 2 ** (k / 12), vel: 0.6, dur: 3.5, part: k })
    console.log(`${name.padEnd(10)} ${((run(notes) - base) / n).toFixed(1)} ns per voice per frame`)
  }
  const fdn = new Fdn(RATE)
  const a = new Float64Array(128).map(() => Math.random() - 0.5)
  const l = new Float64Array(128)
  const r = new Float64Array(128)
  let best = Infinity
  for (let k = 0; k < 5; k++) {
    const t0 = process.hrtime.bigint()
    for (let b = 0; b < 4000; b++) fdn.process(a, a, l, r, 128)
    best = Math.min(best, Number(process.hrtime.bigint() - t0) / (4000 * 128))
  }
  console.log(`reverb alone: ${best.toFixed(1)} ns per frame`)
}

if (process.argv.includes('--cpu')) await cpu()
else {
  mkdirSync(out, { recursive: true })
  const ffmpeg = (() => {
    try {
      execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  })()
  for (const [name, make] of Object.entries(SHEETS)) {
    if (wanted.length && !wanted.includes(name)) continue
    const s = make()
    const r = renderNotes(s.notes, s.seconds, { seed: 3, master: 0.5 })
    const wav = join(out, `${name}.wav`)
    writeStereoWav(wav, r.left, r.right, RATE)
    if (ffmpeg) execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', wav, '-b:a', '160k', join(out, `${name}.mp3`)])
    report(name, s, mono(renderNotes(s.notes, s.seconds, { seed: 3, dry: true, master: 0.5 })))
  }
}

