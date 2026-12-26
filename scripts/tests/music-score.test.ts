/**
 * The composed score: the notation round-trips and fills its bars, melodies fit
 * their chords and keep apart, the performer's timing is 1/f, every episode ends
 * on a cadence, and full renders in Chromium through the worklet are clean, meet
 * today's loudness, ride on the rail clicks, give way at stations, stay silent
 * in silences and fit the cost limit. Part of `npm run test:audio`.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { degreeSemis, formatPart, FA_RATIO, N_FA, N_LEAN, NotationError, noteHz, parseChord, parsePart, chordAt } from '../../app/engine/systems/audio/music/notation'
import { Conductor } from '../../app/engine/systems/audio/music/conductor'
import { OneOverF, perform, played, Player } from '../../app/engine/systems/audio/music/performer'
import { Inst, UNIT_LIMIT } from '../../app/engine/systems/audio/music/protocol'
import { CHANZUN, LEJS, STAILAS } from '../../app/engine/systems/audio/music/themes/engadin'
import { SeededRandom } from '../../app/engine/systems/audio/random'
import { GATE_SETTLE } from '../../app/engine/systems/audio/gate'
import { JOINT_SPACING, KEY_ROOT } from '../../app/engine/systems/audio/score'
import { renderPiece } from '../lib/music-analysis'
import { cutInRests, db, measure, musicPage, spans, type Result, type Spec } from '../lib/music-render'
import { DAY, excerptScenes, flight, loadLine, NIGHT, ride, scene } from '../lib/music-scenes'
import { findFreePort, startServer, stopServer } from '../lib/serve'

/** Run inside Chromium; declared here so the scripts need no DOM types. */
declare class OfflineAudioContext {
  constructor(channels: number, length: number, rate: number)
  readonly audioWorklet: { addModule(url: string): Promise<void> }
  readonly destination: unknown
  suspend(at: number): Promise<void>
  resume(): Promise<void>
  startRendering(): Promise<{ getChannelData(channel: number): Float32Array }>
}
declare class AudioWorkletNode {
  constructor(context: OfflineAudioContext, name: string, options: Record<string, unknown>)
  readonly port: { postMessage(data: unknown): void }
  connect(to: unknown): void
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}
const THEMES = [CHANZUN, LEJS, STAILAS]
const MAJOR = [0, 2, 4, 5, 7, 9, 11]

// Notation.
{
  let parts = 0
  let same = true
  for (const theme of THEMES) {
    for (const cell of Object.values(theme.cells)) {
      for (const part of Object.values(cell.parts)) {
        const again = parsePart(formatPart(part), theme.meter)
        const fields = ['beat', 'len', 'degree', 'alter', 'octave', 'flags', 'mark', 'hairpin', 'velocity'] as const
        same &&= again.count === part.count && fields.every((f) => again[f].every((v, k) => v === part[f][k]))
        parts++
      }
    }
  }
  const bad = ['1 2 | 3', '1:2 2:2 |', '(1 2', '4^^', 'r:3 {2}r']
  const refused = bad.filter((text) => {
    try {
      parsePart(text, 3)
      return false
    } catch (e) {
      return e instanceof NotationError
    }
  })
  check('every part round-trips through its text, and bars that do not fill the meter are refused', same && refused.length === bad.length, `${parts} parts, ${refused.length} of ${bad.length} bad lines refused`)
  const v7sus = parseChord('V7sus')
  const iv = parseChord('IV/1')
  check('chord symbols read as written', v7sus.root === 7 && v7sus.tones.join() === '0,5,7,10' && iv.root === 5 && iv.bass === 0 && parseChord('ii7').minor, 'V7sus = A D E G, IV/1 = G over D')
}

// Tuning of the horn and the fa.
{
  const lead = LEJS.cells.a!.parts.lead!
  const tonic = KEY_ROOT.D * 4
  let fa = NaN
  const ratios: number[] = []
  for (let k = 0; k < lead.count; k++) {
    if (lead.degree[k]! <= 0) continue
    const hz = noteHz(lead, k, tonic, KEY_ROOT.D, 'pure')
    if (lead.flags[k]! & N_FA) fa = hz
    else ratios.push(hz / tonic)
  }
  const cents = (a: number, b: number) => Math.abs(1200 * Math.log2(a / b))
  check('the horn plays pure harmonics: the fa at harmonic 11 and the third at 5/4, within 0.5 cents', cents(fa / tonic, FA_RATIO) < 0.5 && ratios.some((r) => cents(r, 5 / 4) < 0.5) && ratios.some((r) => cents(r, 9 / 8) < 0.5), `fa ${(1200 * Math.log2(fa / tonic)).toFixed(1)} cents above D4`)
}

// Harmony: melody notes are in the key or marked; the two lines never cross or meet.
{
  let off = 0
  let clashes = 0
  let checked = 0
  for (const theme of [CHANZUN, LEJS]) {
    for (const cell of Object.values(theme.cells)) {
      const lead = cell.parts.lead
      const answer = cell.parts.answer
      for (const part of [lead, answer]) {
        if (!part) continue
        for (let k = 0; k < part.count; k++) {
          if (part.degree[k]! <= 0) continue
          const marked = (part.flags[k]! & (N_FA | N_LEAN)) !== 0
          const chord = chordAt(cell.chords, part.beat[k]!)
          const pc = (((degreeSemis(part, k) % 12) + 12) % 12)
          const inChord = chord.tones.some((t) => (chord.root + t) % 12 === Math.round(pc) % 12)
          const inKey = MAJOR.includes(Math.round(pc) % 12)
          if (!marked && !inKey) off++
          if (!inChord && !inKey && !marked) off++
        }
      }
      if (!lead || !answer) continue
      // Sample every half beat where both sound: the lines (lead from D4, answer from D3) stay a minor third or more apart and keep their order through the cell.
      let order = 0
      for (let b = 0; b < cell.chords.beats; b += 0.5) {
        const at = (p: typeof lead) => {
          for (let k = 0; k < p.count; k++) if (p.degree[k]! > 0 && p.beat[k]! <= b && p.beat[k]! + p.len[k]! > b) return k
          return -1
        }
        const a = at(lead)
        const c = at(answer)
        if (a < 0 || c < 0) continue
        checked++
        const gap = degreeSemis(lead, a) + 12 - degreeSemis(answer, c)
        if (order === 0) order = Math.sign(gap)
        if (Math.abs(gap) < 3 || Math.sign(gap) !== order) clashes++
      }
    }
  }
  check('melody notes fit the key or are marked, and the two lines never cross or meet', off === 0 && clashes === 0 && checked > 10, `${checked} moments with both lines sounding, ${clashes} closer than a minor third`)
}

// Humanization.
{
  const f = new OneOverF(new SeededRandom(9), 10)
  const n = 4096
  const x = Float64Array.from({ length: n }, () => f.next())
  let mean = 0
  for (const v of x) mean += v / n
  let sd = 0
  for (const v of x) sd += (v - mean) ** 2 / n
  sd = Math.sqrt(sd)
  // Periodogram averaged over octave bands, then a straight line through log power against log frequency.
  const pts: [number, number][] = []
  for (let lo = 4; lo < n / 4; lo *= 2) {
    let p = 0
    let count = 0
    for (let k = lo; k < lo * 2; k++) {
      let re = 0
      let im = 0
      for (let i = 0; i < n; i++) {
        re += (x[i]! - mean) * Math.cos((2 * Math.PI * k * i) / n)
        im -= (x[i]! - mean) * Math.sin((2 * Math.PI * k * i) / n)
      }
      p += re * re + im * im
      count++
    }
    pts.push([Math.log10(lo * 1.5), Math.log10(p / count)])
  }
  const mx = pts.reduce((s, q) => s + q[0], 0) / pts.length
  const my = pts.reduce((s, q) => s + q[1], 0) / pts.length
  const slope = pts.reduce((s, q) => s + (q[0] - mx) * (q[1] - my), 0) / pts.reduce((s, q) => s + (q[0] - mx) ** 2, 0)
  const player = new Player(4, 0.011)
  const shifts: number[] = []
  let negative = 0
  const out = played()
  for (let k = 0; k < 2000; k++) {
    perform(player, { inst: Inst.Horn, flags: 0, beats: 1, seconds: 0.2 + (k % 7) * 0.3, toNext: 0.5, nextSlurred: k % 3 === 0, velocity: 0.5, archGain: 1, highest: false, interval: 2, degree: 3, strict: false, second: false }, out)
    shifts.push(out.shift)
    if (!(out.dur > 0)) negative++
  }
  const sdMs = Math.sqrt(shifts.reduce((s, v) => s + v * v, 0) / shifts.length) * 1000
  check('timing deviations are 1/f with a melody SD of 8 to 15 ms, and no duration is negative', Math.abs(slope + 1) <= 0.3 && Math.abs(sd - 1) < 0.25 && sdMs >= 8 && sdMs <= 15 && negative === 0, `spectral slope ${slope.toFixed(2)}, SD ${sdMs.toFixed(1)} ms`)
}

// Cadences: every episode of every piece ends on 1, 3 or 5 over I.
{
  const endings: string[] = []
  const pieces = [
    ['chanzun', 'D'],
    ['lejs', 'D'],
    ['golden', 'D'],
    ['stailas', 'D'],
    ['plovgia', 'D'],
    ['vadret', 'D'],
    ['discesa', 'G'],
    ['landler', 'G'],
    ['valzer', 'G'],
    ['stailas', 'G'],
    ['plovgia', 'G'],
    ['girotondo', 'G'],
    ['god', 'D'],
    ['corale', 'G'],
    ['porta', 'D'],
  ] as const
  for (const [piece, key] of pieces) {
    for (const seed of [1, 2, 3]) {
      const r = renderPiece(piece, 130, { seed, riding: seed === 3 ? 1.2 : 0, piece: { key, warmth: seed / 3 } })
      endings.push(...r.conductor.cadences.map((c) => `${piece}:${c}`))
    }
  }
  // La porta del Sud ends in G, which its chords in D name IV; Vadret's I is a bare fifth.
  const good = endings.filter((e) => /:[135]\/I5?$/.test(e) || /^porta:[135]\/IV$/.test(e))
  check('every episode ends on degree 1, 3 or 5 over I', endings.length >= 40 && good.length === endings.length, [...new Set(endings)].join(', '))
}

// Stations and tunnels: the music finishes before the platform, and in a tunnel no melody starts.
{
  const notes: { time: number; inst: number }[] = []
  const sink = { note: (time: number, inst: number) => void notes.push({ time, inst }), hush: () => undefined }
  const c = new Conductor(sink, 5)
  c.begin(1, 'lejs', 100)
  const state = (now: number, quiet: boolean) => ({ now, lead: 0.3, ridingBar: 0, downbeat: (at: number) => at, rhythm: 1, quiet })
  for (let t = 0; t < 20; t += 0.05) c.update(state(t, false))
  c.finishBy(40)
  for (let t = 20; t < 80; t += 0.05) c.update(state(t, t > 60))
  const late = notes.filter((n) => n.time > 42).length
  const q = new Conductor(sink, 6)
  notes.length = 0
  q.begin(1, 'lejs', 100)
  for (let t = 0; t < 40; t += 0.05) q.update(state(t, true))
  const melody = notes.filter((n) => n.inst === Inst.Horn || n.inst === Inst.Clarinet || n.inst === Inst.Harp).length
  check('approaching a station the episode ends before the platform; in a tunnel only the pad plays', late === 0 && melody === 0 && notes.length > 0, `${late} notes after the deadline, ${melody} melody notes in the tunnel`)
}

// Full renders through the worklet in Chromium.
const line = loadLine()
const page = await musicPage()
const far = { palu: 1e9, spiral: 1e9 }
// The approved music level of each excerpt scene in dB RMS; `--approve` writes today's levels to it.
const referencePath = resolve(fileURLToPath(new URL('.', import.meta.url)), 'music-levels.json')
const approve = process.argv.includes('--approve')
const reference = existsSync(referencePath) && !approve ? (JSON.parse(readFileSync(referencePath, 'utf8')) as Record<string, number>) : null
const score = (spec: Spec, seed = 11, opening = true) => page.renderScore({ ...spec, seed, score: { opening } })
const clean = (label: string, r: Result) => {
  const m = measure(r)
  const units = Math.max(0, ...r.trace.map((t) => (t.peakUnits as number) ?? 0))
  const late = Math.max(0, ...r.trace.map((t) => (t.late as number) ?? 0))
  check(`${label}: no NaN, no clipping, no clicks, within ${UNIT_LIMIT} units, no errors`, r.nan === 0 && r.peak < 0.9 && m.worstJump < 1.5 && units <= UNIT_LIMIT && r.errors.length === 0 && late === 0, `peak ${db(r.peak).toFixed(1)} dBFS, worst jump ${m.worstJump.toFixed(2)}, ${units} units, music ${db(m.musicRms).toFixed(1)} dB, silence ${db(m.silenceRms).toFixed(0)} dB`)
  return m
}
try {
  const day = await score(scene(line, flight(3000, 15), 300, { ...DAY, ...far }))
  clean('Engadin by day', day)
  const s = spans(day.trace)
  const music = s.filter((x) => x.kind === 'music' && x.to < 299)
  const silence = s.filter((x) => x.kind === 'silence' && x.from > 1 && x.to < 299)
  const pieces = [...new Set(day.trace.map((t) => t.piece).filter(Boolean))]
  check(
    'the session opens with the valley song, episodes fit their range, and the rests between them are short',
    pieces[0] === 'Chanzun da la val' && music.length > 0 && silence.length > 0 && music.every((x) => x.to - x.from >= 30 && x.to - x.from <= 130) && silence.every((x) => x.to - x.from <= 7),
    `${pieces.join(', ')}; ${s.map((x) => `${x.kind} ${(x.to - x.from + 1).toFixed(0)} s`).join(', ')}`,
  )
  const horn: number[] = []
  for (let k = 0; k < day.notes.length; k += 3) if (day.notes[k + 1] === Inst.Horn) horn.push(day.notes[k + 2]!)
  const tonic = KEY_ROOT.D * 4
  const pure = [1, 9 / 8, 5 / 4, 4 / 3, 3 / 2, 5 / 3, 15 / 8, FA_RATIO].flatMap((r) => [r / 2, r, r * 2])
  const onPure = horn.filter((f) => pure.some((r) => Math.abs(1200 * Math.log2(f / (tonic * r))) < 1.2))
  check('the Engadin horn plays pure intervals of D', horn.length > 10 && onPure.length === horn.length, `${onPure.length} of ${horn.length} horn notes`)

  const rendered: Record<string, number> = {}
  const scenes = excerptScenes(line)
  for (const name of Object.keys(scenes)) {
    const opening = name === 'engadin-day'
    const spec = scenes[name]!
    let seed = 7
    for (const c of name) seed = (seed * 31 + c.charCodeAt(0)) >>> 0
    const r = await score(spec, seed, opening)
    clean(name, r)
    rendered[name] = db(measure(r).musicRms)
  }
  if (approve) writeFileSync(referencePath, `${JSON.stringify(Object.fromEntries(Object.entries(rendered).map(([n, l]) => [n, +l.toFixed(1)])), null, 2)}\n`)
  const diffs = Object.entries(rendered).map(([name, level]) => [name, reference ? level - reference[name]! : NaN] as const)
  check('each scene is within 1.5 dB of its approved level', approve || (reference !== null && diffs.every(([, d]) => Math.abs(d) <= 1.5)), approve ? `approved ${referencePath}` : diffs.map(([n, d]) => `${n} ${d >= 0 ? '+' : ''}${d.toFixed(1)} dB`).join(', '))

  const ridden = await score(scene(line, ride(6200, 15), 90, { ...DAY, ...far }), 11, false)
  clean('riding', ridden)
  const bass: number[] = []
  for (let k = 0; k < ridden.notes.length; k += 3) if (ridden.notes[k + 1] === Inst.Bass) bass.push(ridden.notes[k]!)
  const period = JOINT_SPACING / 15
  const firstClick = 0.08
  const onGrid = bass.every((t) => {
    const p = ((t - firstClick) / period) % 1
    return p < 0.002 || p > 0.998
  })
  check('riding: the Viafier bass lands on rail clicks', bass.length > 8 && onGrid, `${bass.length} bass notes, every one on the ${period.toFixed(2)} s click grid: ${onGrid}`)

  const station = await score(scene(line, ride(43500 - 37300, 12, 43759 - 37300, 60), 120, { ...DAY, ...far }), 5, false)
  clean('into a station', station)

  // The pass at night has the longest rests between episodes.
  const phone = await page.renderScore({ ...scene(line, flight(17500, 5), 300, { ...NIGHT, ...far }), seed: 11, sleepy: true })
  const gated = cutInRests(phone, GATE_SETTLE)
  check('on a phone the music is cut off in a rest', gated.rests.length > 0 && gated.cut, `rests of ${gated.rests.join(', ')} s, ${gated.cut ? 'exactly zero' : 'not zero'} after the gate settles`)

  const south = await score(scene(line, flight(45500, 15), 100, { ...DAY, ...far }))
  clean('Val Poschiavo', south)
  const southPieces = [...new Set(south.trace.map((t) => t.piece).filter(Boolean))]
  check('Val Poschiavo opens with the valley song in G, then the Ländler', southPieces[0] === 'Chanzun da la val' && south.trace.some((t) => t.key === 'G' && t.piece), southPieces.join(', '))

  const heavy = [day, ridden]
  const share = heavy.map((r) => r.renderMs / 1000 / (r.windows.length / 2))
  check('offline renders of the densest scenes take under 4 % of real time', share.every((x) => x < 0.04), share.map((x) => `${(x * 100).toFixed(1)} %`).join(', '))
} finally {
  await page.close()
}

// The built site: the worklet file Vite emitted is the one the app names, and it plays.
{
  const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')
  const dir = join(ROOT, '.output/public/_nuxt')
  const file = existsSync(dir) ? readdirSync(dir).find((f) => /^worklet-.*\.js$/.test(f)) : undefined
  if (!file) console.log('skip the built worklet check: run `npm run build` first')
  else {
    const named = readdirSync(dir).some((f) => f.endsWith('.js') && f !== file && readFileSync(join(dir, f), 'utf8').includes(file))
    const port = await findFreePort()
    const origin = `http://127.0.0.1:${port}`
    const server = await startServer(port, origin, true)
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage()
      await page.goto(`${origin}/manifest.webmanifest`)
      const peak = await page.evaluate(async (url) => {
        const context = new OfflineAudioContext(2, 48000, 48000)
        await context.audioWorklet.addModule(url)
        const node = new AudioWorkletNode(context, 'bernina-music', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { seed: 1, master: 1 } })
        node.connect(context.destination)
        const note = new Float64Array(14)
        note.set([0.1, 8, 440, 0.8, 0.5, 0, 0, -1])
        node.port.postMessage(note)
        // An offline render outruns the message port, so it pauses until the note has arrived.
        void context.suspend(0.05).then(() => setTimeout(() => void context.resume(), 100))
        const buffer = await context.startRendering()
        let most = 0
        for (const v of buffer.getChannelData(0)) most = Math.max(most, Math.abs(v))
        return most
      }, `/_nuxt/${file}`)
      check('the built site emits the worklet as its own file, names it in the app, and it plays', named && peak > 0.01, `${file}, a harp note peaks at ${peak.toFixed(3)}`)
    } finally {
      await browser.close()
      stopServer(server)
    }
  }
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`}`)
process.exit(failures === 0 ? 0 : 1)
