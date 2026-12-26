// Run with `npm run test:peaks`.
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { labelText, notablePeaks, selectLabels, sightClear, type LabelCandidate, type LabelLayout, type RawPeak } from '../../app/engine/systems/peaks/select'
import { readPeaksOn, writePeaksOn } from '../../app/data/peaks'
import type { KeyValueStore } from '../../app/data/tips'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

// The famous peaks, with the heights the boards print (the OSM data).
const raw = (JSON.parse(readFileSync(join(ROOT, 'public/data/places.json'), 'utf8')) as { peaks: RawPeak[] }).peaks
const notable = notablePeaks(raw)
const FAMOUS: [string, number][] = [
  ['Piz Bernina', 4049],
  ['Piz Palü', 3900],
  ['Piz Morteratsch', 3751],
  ['Piz Cambrena', 3607],
  ['Munt Pers', 3207],
  ['Piz Lagalb', 2959],
]
for (const [name, ele] of FAMOUS) {
  const peak = notable.find((p) => p.label === name)
  check(`${name} is labelled`, !!peak && peak.ele === ele, peak ? labelText(peak) : 'missing')
}
check('the board reads "Piz Bernina 4049 m"', notable[0] !== undefined && labelText(notable[0]) === 'Piz Bernina 4049 m', notable[0] && labelText(notable[0]))
check('La Spedla, a shoulder of Piz Bernina, is not labelled', !notable.some((p) => p.name.startsWith('La Spedla')))
check('bilingual names print their first form', !notable.some((p) => p.label.includes('/')))
check('a manageable number of notable peaks', notable.length > 20 && notable.length < 250, `${notable.length}`)

// Sight lines over a flat valley at 0 m with a 500 m ridge at x = 1000.
const ridge = (x: number) => (Math.abs(x - 1000) < 50 ? 500 : 0)
const heightAt = (x: number) => ridge(x)
check('a ridge hides the summit behind it', !sightClear({ x: 0, y: 100, z: 0 }, { x: 2000, y: 300, z: 0 }, heightAt))
check('a summit above the ridge line is seen', sightClear({ x: 0, y: 100, z: 0 }, { x: 2000, y: 1200, z: 0 }, heightAt))
check('open ground hides nothing', sightClear({ x: 0, y: 10, z: 0 }, { x: 5000, y: 20, z: 0 }, () => 0))

const layout: LabelLayout = { max: 3, height: 18, stalks: [30, 60], gap: 6, viewWidth: 800, viewHeight: 450 }
const c = (index: number, ele: number, sx: number, sy: number, over: Partial<LabelCandidate> = {}): LabelCandidate => ({
  index, ele, sx, sy, inView: true, clear: true, width: 120, ...over,
})
const placed = selectLabels(
  [
    c(0, 4000, 400, 300),
    c(1, 3900, 420, 300), // overlaps 0 on the short stalk: takes the long one
    c(2, 3800, 410, 300), // overlaps both stalks: dropped
    c(3, 3700, 100, 300, { clear: false }),
    c(4, 3600, 700, 300, { inView: false }),
    c(5, 3500, 150, 200),
    c(6, 3400, 650, 200), // over the max
  ],
  layout,
)
const ids = placed.map((p) => p.index)
check('occluded and out of view summits get no board', !ids.includes(3) && !ids.includes(4), ids.join(','))
check('at most max boards', placed.length <= layout.max, `${placed.length}`)
check('a crowded board takes the longer stalk', placed.find((p) => p.index === 1)?.stalk === 60)
check('of two that overlap on every stalk the lower goes', ids.includes(0) && ids.includes(1) && !ids.includes(2), ids.join(','))
check('highest first up to the max', ids.join(',') === '0,1,5', ids.join(','))
const overlaps = placed.some((a, i) =>
  placed.some((b, j) => i < j && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height),
)
check('no two boards overlap', !overlaps)
check('a board that would leave the screen is dropped', selectLabels([c(0, 4000, 20, 300), c(1, 3000, 400, 10)], layout).length === 0)

let seed = 7
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
let worst = 0
let clash = false
for (let round = 0; round < 200; round++) {
  const list = Array.from({ length: 40 }, (_, k) => c(k, 2500 + rand() * 1500, rand() * 800, rand() * 450, { width: 60 + rand() * 100, clear: rand() > 0.2 }))
  const out = selectLabels(list, { ...layout, max: 8 })
  worst = Math.max(worst, out.length)
  if (out.some((a) => !list[a.index]!.clear)) clash = true
  for (let i = 0; i < out.length; i++)
    for (let j = i + 1; j < out.length; j++) {
      const a = out[i]!
      const b = out[j]!
      if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) clash = true
    }
}
check('random views: at most 8, no overlap, none hidden', worst <= 8 && !clash, `most ${worst}`)

const memory = new Map<string, string>()
const store: KeyValueStore = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v) }
check('on by default', readPeaksOn(store))
writePeaksOn(false, store)
check('off is kept', !readPeaksOn(store))
const broken: KeyValueStore = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } }
writePeaksOn(false, broken)
check('blocked storage reads as on', readPeaksOn(broken) && readPeaksOn(null))

console.log(failures === 0 ? '\nall passed' : `\n${failures} failed`)
if (failures) process.exit(1)
