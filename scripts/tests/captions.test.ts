// Run with `npm run test:captions`.
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CAPTION_JUMP, CAPTION_LEAD, CAPTION_SHOW_S, CAPTIONS, CaptionTracker, readCaptionsOn, writeCaptionsOn } from '../../app/data/captions'
import type { KeyValueStore } from '../../app/data/tips'
import { PLACE_HOLD_S, PLACE_LARGE_S, placeCaption, PlaceTracker } from '../../app/data/place'
import { Altimeter, ALTIMETER_LINGER_S, ALTIMETER_LOW } from '../../app/data/altimeter'
import { unpack, type TrackHeader } from '../../app/engine/data/unpack'
import { buildTrackLine } from '../../app/engine/track/line'
import { arcOfChainage, chainageOfArc, lineTimetable } from '../../app/engine/train/layout'
import { LINE_SPEED, newPosition, ROUND_TRIP, SEARCH_FROM, trainAt } from '../../app/engine/train/timetable'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')
/** The HUD reads the engine state at this rate, in readings per second. */
const READ_HZ = 5
/** Longest caption text, in characters, so it stays two or three lines on a phone. */
const MAX_TEXT = 170

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const bytes = readFileSync(join(ROOT, 'public/data/track.bin'))
const line = buildTrackLine(unpack<TrackHeader>(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer))
const table = lineTimetable(line)

const ids = new Set(CAPTIONS.map((c) => c.id))
check(`${CAPTIONS.length} captions, 15 to 20, ids unique`, CAPTIONS.length >= 15 && CAPTIONS.length <= 20 && ids.size === CAPTIONS.length)
for (const caption of CAPTIONS) {
  const sentences = caption.text.split(/[.!?](?:\s+(?=[A-Z])|$)/).filter((s) => s.trim() !== '').length
  const sourced = caption.sources.length > 0 && caption.sources.every((url) => /^https:\/\/[^\s]+\.[a-z]{2,}\//.test(url))
  check(
    `${caption.id}: title, 1 or 2 sentences under ${MAX_TEXT} characters, https sources`,
    caption.title.trim() !== '' && sentences >= 1 && sentences <= 2 && caption.text.length <= MAX_TEXT && sourced,
    `${sentences} sentences, ${caption.text.length} chars, ${caption.sources.length} sources`,
  )
}
// Apart by at least the distance a train runs while one caption shows, twice over.
const spacing = 2 * CAPTION_SHOW_S * LINE_SPEED + 2 * CAPTION_LEAD
let closest = Infinity
for (let i = 1; i < CAPTIONS.length; i++) closest = Math.min(closest, CAPTIONS[i]!.at - CAPTIONS[i - 1]!.at)
check(`landmarks in line order, at least ${spacing.toFixed(0)} m apart`, closest >= spacing, `closest ${closest.toFixed(0)} m`)
check('landmarks on the line', CAPTIONS.every((c) => c.at > 0 && c.at < line.chainageLength))

let worst = 0
for (let c = 0; c <= line.chainageLength; c += 37) worst = Math.max(worst, Math.abs(chainageOfArc(line, arcOfChainage(line, c)) - c))
check('chainageOfArc undoes arcOfChainage within 0.5 m', worst < 0.5, `worst ${worst.toFixed(3)} m`)

const pos = newPosition()
const step = 1 / READ_HZ
let maxStep = 0
for (const train of [0, 1]) {
  const tracker = new CaptionTracker()
  const passes: { direction: number; fired: string[] }[] = []
  let current: { direction: number; fired: string[] } | null = null
  let lastChainage = NaN
  for (let t = SEARCH_FROM; t < SEARCH_FROM + 2 * ROUND_TRIP; t += step) {
    trainAt(table, train, t, pos)
    const chainage = chainageOfArc(line, pos.middle)
    if (Number.isFinite(lastChainage)) maxStep = Math.max(maxStep, Math.abs(chainage - lastChainage))
    lastChainage = chainage
    // A new pass starts when the train reverses at a terminus.
    if (!current || current.direction !== pos.direction) {
      current = { direction: pos.direction, fired: [] }
      passes.push(current)
    }
    const caption = tracker.update(chainage)
    if (caption) current.fired.push(caption.id)
  }
  // The first and last passes are cut by the start and end of the run.
  const whole = passes.slice(1, -1)
  const down = CAPTIONS.map((c) => c.id).join(' ')
  const up = CAPTIONS.map((c) => c.id).reverse().join(' ')
  const bad = whole.filter((p) => p.fired.join(' ') !== (p.direction > 0 ? down : up))
  check(
    `train ${train}: ${whole.length} whole runs, each caption once per run, in line order both ways`,
    whole.length >= 2 && whole.some((p) => p.direction > 0) && whole.some((p) => p.direction < 0) && bad.length === 0,
    bad.map((p) => `${p.direction > 0 ? 'down' : 'up'}: ${p.fired.join(' ')}`).join(' | '),
  )
}
check(`a 5 Hz reading moves under the jump limit of ${CAPTION_JUMP} m`, maxStep < CAPTION_JUMP, `largest ${maxStep.toFixed(1)} m`)

const tracker = new CaptionTracker()
const brusio = CAPTIONS.find((c) => c.id === 'brusio')!
tracker.update(brusio.at - CAPTION_LEAD - 1000)
check('a jump over a landmark fires nothing', tracker.update(brusio.at) === null)
tracker.update(NaN)
check('the first reading of a new ride fires nothing', tracker.update(brusio.at - CAPTION_LEAD + 1) === null)
tracker.update(brusio.at - CAPTION_LEAD - 1)
check('a train running up to the trigger fires its caption', tracker.update(brusio.at - CAPTION_LEAD + 1)?.id === 'brusio')
check('standing still fires nothing more', tracker.update(brusio.at - CAPTION_LEAD + 1) === null)

class MemoryStore implements KeyValueStore {
  private readonly items = new Map<string, string>()
  getItem(key: string): string | null {
    return this.items.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value)
  }
}
const store = new MemoryStore()
check('captions on by default', readCaptionsOn(store))
writeCaptionsOn(false, store)
check('captions off is kept', !readCaptionsOn(store))
writeCaptionsOn(true, store)
check('captions back on is kept', readCaptionsOn(store))
const broken: KeyValueStore = {
  getItem() {
    throw new Error('blocked')
  },
  setItem() {
    throw new Error('blocked')
  },
}
let threw = false
try {
  writeCaptionsOn(false, broken)
  threw = !readCaptionsOn(broken)
} catch {
  threw = true
}
check('blocked storage: no error, captions on', !threw)

// The place caption over the scene: a new name holds before it shows, arrives large, then settles small.
const place = new PlaceTracker()
place.update('Cadera', 1385, 0)
check('a new place waits before it shows', place.shown.name === '', JSON.stringify(place.shown))
place.update('Cadera', 1385, PLACE_HOLD_S)
check('then shows large', place.shown.name === 'Cadera' && place.shown.large && place.shown.elevation === 1385, JSON.stringify(place.shown))
place.update('Cadera', 1385, PLACE_HOLD_S + PLACE_LARGE_S + 0.1)
check('and settles small', place.shown.name === 'Cadera' && !place.shown.large)
place.update('Privilasco', 1240, 10)
place.update('Cadera', 1385, 10.5)
check('a station passed for under the hold leaves the caption alone', place.shown.name === 'Cadera', place.shown.name)
place.update(null, NaN, 20)
place.update(null, NaN, 20 + PLACE_HOLD_S)
check('open country clears the caption', place.shown.name === '')
place.update('Cadera', 1385, 30)
place.update('Cadera', 1385, 30 + PLACE_HOLD_S)
check('coming back soon shows the name small at once', place.shown.name === 'Cadera' && !place.shown.large)
check('caption text: "Cadera · 1,385 m"', placeCaption('Cadera', 1385) === 'Cadera · 1,385 m', placeCaption('Cadera', 1385))

// The altimeter shows when it matters and reads height above the ground when low.
const alt = new Altimeter()
let view = alt.update(2000, 400, 0, true, false)
for (let t = 0.1; t <= 2; t += 0.1) view = alt.update(2000, 400, t, true, false)
check('level and high: the altimeter hides', !view.shown, JSON.stringify(view))
for (let t = 2.1, a = 2000; t <= 4; t += 0.1, a += 1) view = alt.update(a, 400 + a - 2000, t, true, false)
check('climbing at 10 m/s: shown above the sea', view.shown && view.reading === 'sea' && view.climb > 5, JSON.stringify(view))
let quiet = view
for (let t = 4.1; t <= 4 + ALTIMETER_LINGER_S + 0.5; t += 0.1) quiet = alt.update(2019, 419, t, true, false)
check('level again: hides after it lingers', !quiet.shown, JSON.stringify(quiet))
view = alt.update(1500, ALTIMETER_LOW - 40, 9, true, false)
check('low over the ground: shown, height above the ground', view.shown && view.reading === 'ground' && view.value === ALTIMETER_LOW - 40, JSON.stringify(view))
view = alt.update(1500, ALTIMETER_LOW - 40, 9.1, false, false)
check('on a train camera: hidden', !view.shown)
view = alt.update(2600, 900, 9.2, true, true)
check('pilot view: always shown', view.shown && view.reading === 'sea')

console.log(failures === 0 ? '\nall passed' : `\n${failures} failed`)
if (failures > 0) process.exit(1)
