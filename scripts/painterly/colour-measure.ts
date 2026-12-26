/**
 * Mean OKLab of regions of a picture, and how it sits against the colour
 * targets of a key (`KEY_TARGETS` in `look/palette.ts`).
 *
 *   npx tsx scripts/painterly/colour-measure.ts <picture> <name> <x> <y> <w> <h> [<name> ...]
 *   npx tsx scripts/painterly/colour-measure.ts --sheet=<dir> [--keys=noon]
 *
 * Rectangles are shares of the picture's width and height. With
 * `--sheet=`, every frame `<pose>-<order>-<key>.png` the colour sheet wrote
 * is measured in that pose's regions (`REGIONS` below, picked by eye on
 * the 800 by 450 frames), and each region is marked "in" or with the
 * channels that miss its target.
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import sharp from 'sharp'
import { linearToOklab } from '../../app/engine/render/gouache-colour'
import { COLOR_KEYS } from '../../app/engine/lighting/color-script'
import { KEY_TARGETS, type ColourRule, type KeyTargets } from '../../app/engine/painterly/look/palette'

type Rect = readonly [x: number, y: number, w: number, h: number]
interface Measured { L: number; C: number; h: number }

const decode = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)

async function measure(file: string, rects: Rect[]): Promise<Measured[]> {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return rects.map(([x, y, w, h]) => {
    let L = 0
    let a = 0
    let b = 0
    let n = 0
    for (let py = Math.floor(y * info.height); py < Math.min((y + h) * info.height, info.height); py++) {
      for (let px = Math.floor(x * info.width); px < Math.min((x + w) * info.width, info.width); px++) {
        const k = (py * info.width + px) * 3
        const lab = linearToOklab(decode(data[k]! / 255), decode(data[k + 1]! / 255), decode(data[k + 2]! / 255))
        L += lab.L
        a += lab.a
        b += lab.b
        n++
      }
    }
    return { L: L / n, C: Math.hypot(a / n, b / n), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 }
  })
}

const text = (m: Measured): string => `L ${m.L.toFixed(3)} C ${m.C.toFixed(3)} h ${m.h.toFixed(0).padStart(3)}`

function misses(m: Measured, r: ColourRule): string {
  const out: string[] = []
  if (m.L < r.L[0]) out.push('L low')
  if (m.L > r.L[1]) out.push('L high')
  if (m.C < r.C[0]) out.push('C low')
  if (m.C > r.C[1]) out.push('C high')
  // Hue means little on a near-grey colour.
  if (m.C > 0.015 && ![m.h, m.h + 360].some((h) => h >= r.h[0] && h <= r.h[1])) out.push(`h out (${r.h.join('..')})`)
  return out.length ? out.join(', ') : 'in'
}

type Target = 'skyZenith' | 'skyHorizon' | 'near' | 'mid' | 'far' | 'meadowLit' | 'meadowShade' | 'forest' | 'rock' | 'snowLit' | 'snowShade' | 'lake'

/** Per pose, the regions measured and the target each is held to. */
const REGIONS: Record<string, Partial<Record<Target, Rect>>> = {
  cologna: {
    skyZenith: [0.25, 0, 0.3, 0.06], skyHorizon: [0.33, 0.3, 0.06, 0.04],
    near: [0.62, 0.47, 0.06, 0.03], mid: [0.62, 0.33, 0.08, 0.04], far: [0.4, 0.43, 0.04, 0.04],
    meadowLit: [0.76, 0.8, 0.05, 0.04], forest: [0.02, 0.45, 0.1, 0.12], rock: [0.84, 0.66, 0.04, 0.04],
  },
  ospizio: {
    skyZenith: [0.02, 0, 0.3, 0.08], skyHorizon: [0.3, 0.27, 0.08, 0.03],
    near: [0.2, 0.48, 0.06, 0.04], mid: [0.06, 0.47, 0.06, 0.03], far: [0.02, 0.37, 0.08, 0.04],
    meadowLit: [0.1, 0.75, 0.12, 0.08], meadowShade: [0.17, 0.53, 0.06, 0.03],
    rock: [0.74, 0.3, 0.03, 0.03], snowLit: [0.9, 0.15, 0.04, 0.03], snowShade: [0.66, 0.33, 0.04, 0.03], lake: [0.24, 0.64, 0.06, 0.02],
  },
}

function ruleOf(t: KeyTargets, target: Target): ColourRule {
  if (target === 'near' || target === 'mid' || target === 'far') return t.haze[target]
  return t[target]
}

const args = process.argv.slice(2)
const sheet = args.find((a) => a.startsWith('--sheet='))?.slice(8)
if (sheet) {
  const wanted = args.find((a) => a.startsWith('--keys='))?.slice(7).split(',')
  for (const key of COLOR_KEYS.filter((k) => !wanted || wanted.includes(k.name))) {
    for (const [pose, regions] of Object.entries(REGIONS)) {
      const file = resolve(sheet, `${pose}-${key.order}-${key.name}.png`)
      if (!existsSync(file)) continue
      const entries = Object.entries(regions) as [Target, Rect][]
      const values = await measure(file, entries.map(([, r]) => r))
      console.log(`\n${key.name} ${pose}`)
      entries.forEach(([target], i) => console.log(`  ${target.padEnd(12)} ${text(values[i]!)}  ${misses(values[i]!, ruleOf(KEY_TARGETS[key.name]!, target))}`))
    }
  }
} else {
  const [file, ...rest] = args
  const named: [string, Rect][] = []
  for (let i = 0; i + 4 < rest.length; i += 5) named.push([rest[i]!, rest.slice(i + 1, i + 5).map(Number) as unknown as Rect])
  const values = await measure(file!, named.map(([, r]) => r))
  named.forEach(([name], i) => console.log(`${name.padEnd(14)} ${text(values[i]!)}`))
}
