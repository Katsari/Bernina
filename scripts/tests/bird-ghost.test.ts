/**
 * The race ghost and saves in Node: recording at 10 Hz keyed to race
 * time from the drop, version 1 ghosts moved to it, sampling between
 * samples and across the heading's wrap, saving and reading the bytes
 * back, best times kept and refused in `bernina.eagle.v1`, and a broken
 * record ignored. Run with `npm run test:bird`.
 */
import { GHOST, GhostRecorder, decodeGhost, encodeGhost, newGhostPose, sampleGhost } from '../../app/engine/bird/ghost'
import { memoryGhostStore } from '../../app/engine/bird/ghost-store'
import { RACE_SAVE_KEY, RaceSaves } from '../../app/engine/bird/race-saves'
import type { KeyValueStore } from '../../app/data/tips'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

// 60 fps for 30 s from race time 15 s, flying +X at 20 m/s, climbing 1 m/s, the heading crossing pi.
const rec = new GhostRecorder()
for (let f = 0; f <= 1800; f++) {
  const t = 15 + f / 60
  const heading = Math.PI - 0.2 + (f / 1800) * 0.4
  rec.record(t, (t - 15) * 20, 100 + (t - 15), 0, Math.atan2(Math.sin(heading), Math.cos(heading)), 0.3, f > 900 ? 1 : 0)
}
check('ten samples a second', rec.length === 301, `${rec.length}`)
const track = rec.track()!
check('keyed to race time from the first sample', track.start === 15 && track.samples.length === 301 * GHOST.fields)
const pose = newGhostPose()
check('between samples it interpolates the position', sampleGhost(track, 20.05, pose) && Math.abs(pose.x - 101) < 0.05 && Math.abs(pose.y - 105.05) < 0.05, `${pose.x.toFixed(3)}, ${pose.y.toFixed(3)}`)
check('its climb comes from the samples', Math.abs(pose.pitch - Math.atan2(1, 20)) < 0.01, `${pose.pitch.toFixed(4)}`)
sampleGhost(track, 30, pose)
check('the heading turns the short way across pi', Math.abs(Math.cos(pose.heading) + 1) < 0.001, `${pose.heading.toFixed(3)}`)
check('outside the run there is no ghost', !sampleGhost(track, 14.9, pose) && !sampleGhost(track, 45.1, pose))
const bytes = encodeGhost(track)
const back = decodeGhost(bytes)
check('saved and read back unchanged', back !== null && back.start === 15 && back.samples.every((v, i) => v === track.samples[i]), `${bytes.byteLength} bytes`)
check('bytes it did not write are refused', decodeGhost(new ArrayBuffer(40)) === null && decodeGhost(new ArrayBuffer(3)) === null)
{
  // A version 1 ghost, keyed to the train's departure: its first sample 0.03 s after the drop of a 116 s head start.
  const old = encodeGhost({ start: 116.03, samples: track.samples })
  new DataView(old).setUint32(4, 1, true)
  const moved = decodeGhost(old)
  check('a version 1 ghost comes back keyed to race time, from the drop', moved !== null && Math.abs(moved.start - 0.03) < 1e-6 && moved.samples.length === track.samples.length, `start ${moved?.start.toFixed(3)}`)
  const later = encodeGhost(track)
  new DataView(later).setUint32(4, GHOST.version + 1, true)
  check('a ghost from a later version is refused', decodeGhost(later) === null)
  const pose = newGhostPose()
  check('a moved ghost flies from the drop whatever the head start now', moved !== null && sampleGhost(moved, moved.start + 0.5, pose) && Math.abs(pose.x - 10) < 0.01, `${pose.x.toFixed(3)} m`)
}
check('5 minutes fit: about 3,000 samples, 72 kB', 3000 * GHOST.fields * 4 + 16 < 80_000 && GHOST.capacity >= 3000)
rec.reset()
check('a reset starts afresh', rec.length === 0 && rec.track() === null)

{
  const store = memoryGhostStore()
  await store.save('lagalb-ospizio/base', track)
  const loaded = await store.load('lagalb-ospizio/base')
  check('the ghost store gives back what it kept', loaded !== null && loaded.samples.length === track.samples.length)
  check('and nothing for another leg', (await store.load('other/base')) === null)
}

{
  const map = new Map<string, string>()
  const kv: KeyValueStore = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) }
  const headStarts = (leg: string) => (leg === 'lagalb-ospizio' ? 20 : NaN)
  const saves = new RaceSaves(kv, headStarts)
  check('no best time at first', Number.isNaN(saves.best('lagalb-ospizio')))
  check('a first finish is the best', saves.offer('lagalb-ospizio', 330.4) && saves.best('lagalb-ospizio') === 330.4)
  check('a slower one is refused', !saves.offer('lagalb-ospizio', 331) && saves.best('lagalb-ospizio') === 330.4)
  check('a faster one is kept', saves.offer('lagalb-ospizio', 320.2) && saves.best('lagalb-ospizio') === 320.2)
  const raw = JSON.parse(map.get(RACE_SAVE_KEY)!) as { version: number; best: Record<string, number> }
  check('the record holds times by leg and condition, no medals', raw.version === 2 && raw.best['lagalb-ospizio/base'] === 320.2 && !JSON.stringify(raw).includes('gold'))
  check('a new visit reads it back', new RaceSaves(kv, headStarts).best('lagalb-ospizio') === 320.2)
  map.set(RACE_SAVE_KEY, JSON.stringify({ version: 1, best: { 'lagalb-ospizio/base': 340.2, 'gone/base': 300 } }))
  const moved = new RaceSaves(kv, headStarts)
  const rewritten = JSON.parse(map.get(RACE_SAVE_KEY)!) as { version: number; best: Record<string, number> }
  check('a version 1 time from the departure moves to the drop by the head start', Math.abs(moved.best('lagalb-ospizio') - 320.2) < 1e-9, `${moved.best('lagalb-ospizio')}`)
  check('a version 1 time of a leg with no head start is dropped', Number.isNaN(moved.best('gone')))
  check('the moved record is written back once as version 2', rewritten.version === 2 && Math.abs(rewritten.best['lagalb-ospizio/base']! - 320.2) < 1e-9 && new RaceSaves(kv, headStarts).best('lagalb-ospizio') === moved.best('lagalb-ospizio'))
  map.set(RACE_SAVE_KEY, '{broken')
  check('a broken record starts afresh', Number.isNaN(new RaceSaves(kv, headStarts).best('lagalb-ospizio')))
  const blocked = new RaceSaves(null, headStarts)
  check('blocked storage keeps the time for the visit', blocked.offer('lagalb-ospizio', 300) && blocked.best('lagalb-ospizio') === 300)
}

{
  const map = new Map<string, string>()
  const kv: KeyValueStore = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) }
  let clock = Date.UTC(2026, 9, 11, 14, 30)
  const saves = new RaceSaves(kv, () => NaN, () => clock)
  check('no date without a best', Number.isNaN(saves.bestAt('lagalb-ospizio')))
  saves.offer('lagalb-ospizio', 330.4)
  check('a new best keeps the date it was flown', saves.bestAt('lagalb-ospizio') === Date.UTC(2026, 9, 11, 14, 30))
  clock += 86_400_000
  saves.offer('lagalb-ospizio', 340)
  check('a slower run leaves the date alone', saves.bestAt('lagalb-ospizio') === Date.UTC(2026, 9, 11, 14, 30))
  saves.offer('lagalb-ospizio', 320)
  check('a faster run moves the date', saves.bestAt('lagalb-ospizio') === clock && new RaceSaves(kv, () => NaN).bestAt('lagalb-ospizio') === clock)
  map.set(RACE_SAVE_KEY, JSON.stringify({ version: 2, best: { 'lagalb-ospizio/base': 300 } }))
  const older = new RaceSaves(kv, () => NaN)
  check('a best saved before dates were kept reads with no date', older.best('lagalb-ospizio') === 300 && Number.isNaN(older.bestAt('lagalb-ospizio')))
  map.set(RACE_SAVE_KEY, JSON.stringify({ version: 2, best: {}, at: { 'lagalb-ospizio/base': clock } }))
  check('a date without its time is not read', Number.isNaN(new RaceSaves(kv, () => NaN).bestAt('lagalb-ospizio')))
}

if (failures) {
  console.log(`\n${failures} failed`)
  process.exit(1)
}
console.log('\nall passed')
