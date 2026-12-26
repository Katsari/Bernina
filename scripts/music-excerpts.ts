/**
 * Renders 150 s excerpts of the music per region and state to WAV files, and
 * prints each one's level, peak, silence and worst click. Run with
 * `npm run music-excerpts [-- name ...] [--out=dir]`.
 *
 * With `--score`, renders the composed worklet score's listening set instead,
 * each piece next to today's music in the same scene (`<name>-today.wav`, left
 * out with `--no-today`), with MP3 copies when ffmpeg is present, into
 * `music-v2` beside the default folder. The set ends with a 10 minute flight
 * from St. Moritz over the pass. `--volume=0.6` sets the music slider, 1 to 0.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { db, measure, musicPage, spans, writeWav, type Result, type Spec } from './lib/music-render'
import { DAY, excerptScenes, flight, loadLine, scene } from './lib/music-scenes'

const score = process.argv.includes('--score')
const shots = resolve('renders')
const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) ?? join(shots, score ? 'music-v2' : 'music')
const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const volume = process.argv.find((a) => a.startsWith('--volume='))?.slice(9)
const today = !process.argv.includes('--no-today')
mkdirSync(out, { recursive: true })
const line = loadLine()
const scenes = excerptScenes(line)
scenes.journey = scene(line, flight(2000, 33, 150), 600, DAY)
if (volume !== undefined) for (const spec of Object.values(scenes)) for (const k of spec.keys) k.inputs.volume = Number(volume)
const page = await musicPage()

function row(result: Result) {
  const m = measure(result)
  const last = result.trace[result.trace.length - 1]!
  return {
    musicDb: +db(m.musicRms).toFixed(1),
    loudestDb: +db(m.loudest).toFixed(1),
    silenceDb: +db(m.silenceRms).toFixed(1),
    peak: +m.peak.toFixed(3),
    nan: m.nan,
    worstJump: +m.worstJump.toFixed(2),
    worstJumpAt: m.worstJumpAt,
    oscillators: result.oscillatorsMax,
    spans: spans(result.trace).map((s) => `${s.kind} ${s.from.toFixed(0)} to ${s.to.toFixed(0)} s`),
    notes: last.notes,
    regions: [...new Set(result.trace.map((r) => `${r.region} ${r.key}`))],
    pieces: [...new Set(result.trace.map((r) => r.piece).filter(Boolean))],
    peakUnits: Math.max(0, ...result.trace.map((r) => (r.peakUnits as number) ?? 0)),
    late: last.late,
    renderMs: Math.round(result.renderMs),
    errors: result.errors,
  }
}

const seedOf = (name: string) => {
  let seed = 7
  for (const c of name) seed = (seed * 31 + c.charCodeAt(0)) >>> 0
  return seed
}

const summary: Record<string, unknown> = {}
try {
  if (!score) {
    for (const [name, spec] of Object.entries(scenes)) {
      if (wanted.length && !wanted.includes(name)) continue
      const result = await page.render({ ...spec, seed: seedOf(name), pcm: true })
      writeWav(join(out, `${name}.wav`), result.pcm!, result.sampleRate)
      const r = row(result)
      summary[name] = r
      console.log(
        `${name.padEnd(18)} music ${String(r.musicDb).padStart(6)} dB  loudest ${String(r.loudestDb).padStart(6)}  silence ${String(r.silenceDb).padStart(7)}  peak ${r.peak}  jump ${r.worstJump} at ${r.worstJumpAt}s  osc ${r.oscillators}  ${r.regions.join(', ')}  ${r.spans.join(', ')}${r.errors.length ? '  ERRORS ' + r.errors.join('; ') : ''}`,
      )
    }
  } else {
    // Today's approved levels, the reference each piece must meet within 1.5 dB.
    const referencePath = join(shots, 'music/summary.json')
    const reference = existsSync(referencePath) ? (JSON.parse(readFileSync(referencePath, 'utf8')) as Record<string, { musicDb: number }>) : {}
    const set: Record<string, { scene: string; seconds: number; opening: boolean }> = {
      'chanzun-da-la-val': { scene: 'engadin-day', seconds: 60, opening: true },
      'lejs-day': { scene: 'engadin-day', seconds: 150, opening: false },
      'lejs-golden': { scene: 'engadin-golden', seconds: 150, opening: false },
      'viafier-riding': { scene: 'riding-engadin', seconds: 150, opening: false },
      'stailas-night': { scene: 'engadin-night', seconds: 150, opening: false },
      'plovgia-rain': { scene: 'engadin-rain', seconds: 150, opening: false },
      'vadret-pass': { scene: 'pass-day', seconds: 150, opening: false },
      'vadret-snow': { scene: 'pass-snow', seconds: 150, opening: false },
      'temporale-storm': { scene: 'pass-storm', seconds: 150, opening: false },
      'spartiacque-key-change': { scene: 'pass-key-change', seconds: 150, opening: false },
      'discesa-descent': { scene: 'descent-day', seconds: 150, opening: false },
      'landler-poschiavo': { scene: 'poschiavo-day', seconds: 150, opening: false },
      'landler-golden': { scene: 'poschiavo-golden', seconds: 150, opening: false },
      'landler-riding': { scene: 'riding-poschiavo', seconds: 150, opening: false },
      'valzer-tirano': { scene: 'tirano-day', seconds: 150, opening: false },
      'riding-tunnel': { scene: 'riding-tunnel', seconds: 150, opening: false },
      'riding-station': { scene: 'riding-station', seconds: 150, opening: false },
      underwater: { scene: 'underwater', seconds: 150, opening: false },
      'porta-del-sud': { scene: 'cue-palu', seconds: 150, opening: false },
      girotondo: { scene: 'cue-spiral', seconds: 150, opening: false },
      'god-chanta': { scene: 'taiswald-waltz', seconds: 150, opening: false },
      'corale-domenica': { scene: 'poschiavo-chorale', seconds: 150, opening: false },
      'journey-10min': { scene: 'journey', seconds: 600, opening: true },
    }
    const ffmpeg = (() => {
      try {
        execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
        return true
      } catch {
        return false
      }
    })()
    const save = (file: string, result: Result) => {
      const wav = join(out, `${file}.wav`)
      writeWav(wav, result.pcm!, result.sampleRate)
      if (ffmpeg) execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', wav, '-b:a', '128k', join(out, `${file}.mp3`)])
    }
    for (const [name, s] of Object.entries(set)) {
      if (wanted.length && !wanted.includes(name)) continue
      const base = scenes[s.scene]!
      const spec: Spec = { ...base, seconds: s.seconds, keys: base.keys.filter((k) => k.at < s.seconds), seed: seedOf(s.scene), pcm: true }
      const now = await page.renderScore({ ...spec, score: { opening: s.opening } })
      const native = today ? await page.render(spec) : null
      save(name, now)
      if (native) save(`${name}-today`, native)
      const a = row(now)
      const b = native ? row(native) : { musicDb: null }
      const ref = reference[s.scene]?.musicDb
      summary[name] = { scene: s.scene, score: a, today: b, referenceDb: ref ?? null, againstReference: ref === undefined ? null : +(a.musicDb - ref).toFixed(1) }
      console.log(
        `${name.padEnd(18)} ${a.pieces.join('+').padEnd(26)} music ${String(a.musicDb).padStart(6)} dB (today ${b.musicDb}, reference ${ref ?? '-'})  peak ${a.peak}  jump ${a.worstJump} at ${a.worstJumpAt}s  units ${a.peakUnits}  late ${a.late}  render ${a.renderMs} ms${a.errors.length ? '  ERRORS ' + a.errors.join('; ') : ''}`,
      )
    }
  }
} finally {
  await page.close()
}
writeFileSync(join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
