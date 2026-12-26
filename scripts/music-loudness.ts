/**
 * Loudness and coverage of the composed score with the music slider at 100 %.
 * For day, golden hour, night, rain and riding, prints the integrated loudness
 * (LUFS) of the music bus before the limiter, and after the limiter of the
 * music alone, of the rest of the game's sound alone, and of the whole mix. Then flies the whole line for 30 minutes and prints the share of
 * time the music is heard. Run with `npm run music-loudness [-- --out=file.json]`;
 * `--scenes` stops after the scenes.
 */
import { writeFileSync } from 'node:fs'
import { musicPage, spans, type Inputs, type Result, type Spec } from './lib/music-render'
import { DAY, flight, GOLDEN, loadLine, NIGHT, ride, scene } from './lib/music-scenes'

const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6)
const line = loadLine()
const far = { palu: 1e9, spiral: 1e9 }
/** The default effects volume, and a listener 80 m over a valley floor with a river and a wood below: typical flying. */
const EFFECTS = 0.8
const VALLEY = { river: 120, shore: 250, forest: 0.5, wind: 0.3 }
const LOW = 80
const scenes: Record<string, { spec: Spec; ambience: Inputs }> = {
  day: { spec: scene(line, flight(3000, 15, LOW), 150, { ...DAY, ...far, volume: 1 }), ambience: VALLEY },
  golden: { spec: scene(line, flight(3000, 15, LOW), 150, { ...GOLDEN, ...far, volume: 1 }), ambience: VALLEY },
  night: { spec: scene(line, flight(3000, 15, LOW), 150, { ...NIGHT, ...far, volume: 1 }), ambience: VALLEY },
  rain: { spec: scene(line, flight(3000, 15, LOW), 150, { ...DAY, ...far, volume: 1, rain: 1, fair: false }), ambience: VALLEY },
  riding: { spec: scene(line, ride(6200, 15), 150, { ...DAY, ...far, volume: 1 }), ambience: { ...VALLEY, river: 60 } },
}

const page = await musicPage()
const summary: Record<string, unknown> = {}
const round = (x: number) => (Number.isFinite(x) ? +x.toFixed(1) : x)
try {
  for (const [name, { spec, ambience }] of Object.entries(scenes)) {
    const base = { ...spec, seed: 11, score: { opening: false } }
    const mixed = await page.renderScore({ ...base, mix: { effects: EFFECTS, ambience } })
    const bare = await page.renderScore({ ...base, keys: base.keys.map((k) => ({ at: k.at, inputs: { ...k.inputs, volume: 0 } })), mix: { effects: EFFECTS, ambience } })
    const alone = await page.renderScore({ ...base, mix: { effects: 0, ambience } })
    // The limiter's gain reduction, sampled once a second: deep or frequent reduction is heard as pumping.
    const reductions = mixed.trace.map((r) => -(r.reduction as number))
    const row = {
      bus: round(mixed.loudness.music),
      music: round(alone.loudness.mix),
      sounds: round(bare.loudness.mix),
      mix: round(mixed.loudness.mix),
      overSounds: round(alone.loudness.mix - bare.loudness.mix),
      peak: +mixed.peak.toFixed(3),
      limiterMostDb: round(Math.max(...reductions)),
      limiterOver1DbShare: +(reductions.filter((x) => x > 1).length / reductions.length).toFixed(2),
      pieces: [...new Set(mixed.trace.map((r) => r.piece).filter(Boolean))],
    }
    summary[name] = row
    console.log(
      `${name.padEnd(8)} bus ${row.bus}  music ${row.music} LUFS  other sounds ${row.sounds} LUFS  mix ${row.mix} LUFS  music over the rest ${row.overSounds} dB  peak ${row.peak}  limiter up to ${row.limiterMostDb} dB, over 1 dB ${row.limiterOver1DbShare * 100} % of the time  ${row.pieces.join('+')}`,
    )
  }
  if (process.argv.includes('--scenes')) process.exit(0)

  // Half an hour from St. Moritz to Tirano, 150 m up, from morning into the golden hour.
  const seconds = 1800
  const journey = scene(line, flight(500, 33, 150), seconds, { ...DAY, volume: 1 })
  for (const k of journey.keys) k.inputs.dayTime = 0.3 + (0.4 * k.at) / seconds
  const shares: number[] = []
  for (const seed of [11, 12, 13]) {
    const r: Result = await page.renderScore({ ...journey, seed })
    const loudest = [...r.musicWindows].sort((a, b) => a - b)[Math.floor(r.musicWindows.length * 0.95)]!
    // Heard: within 35 dB of the music's loud end, so fades and echo tails count only while audible.
    const heard = r.musicWindows.filter((w) => w > loudest * 10 ** (-35 / 20)).length / r.musicWindows.length
    const silences = spans(r.trace).filter((s) => s.kind === 'silence' && s.from > 1).map((s) => Math.round(s.to - s.from + 1))
    shares.push(heard)
    const peakUnits = Math.max(0, ...r.trace.map((t) => (t.peakUnits as number) ?? 0))
    summary[`journey-${seed}`] = { heard: +(heard * 100).toFixed(1), silences, pieces: [...new Set(r.trace.map((t) => t.piece).filter(Boolean))], peakUnits, errors: r.errors }
    console.log(`journey seed ${seed}: music heard ${(heard * 100).toFixed(1)} % of 30 min, silences ${silences.join(', ')} s, peak units ${peakUnits}${r.errors.length ? '  ERRORS ' + r.errors.join('; ') : ''}`)
  }
  summary.heard = +((shares.reduce((a, b) => a + b, 0) / shares.length) * 100).toFixed(1)
  console.log(`music heard on average ${summary.heard} % of the time`)
} finally {
  await page.close()
}
if (out) writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`)
