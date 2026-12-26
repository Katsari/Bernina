/**
 * How far two sets of frames differ in look: for each PNG name in both
 * folders, the per-pixel OKLab distance between them, its mean and its 99th
 * percentile. A cost cut keeps the look when the mean is under 0.01 and the
 * 99th percentile under 0.05. It also prints each frame's sharpness: the
 * mean absolute difference of 8-bit luma between horizontal neighbours.
 *
 *   npx tsx scripts/painterly/look-diff.ts <before-dir> <after-dir> [--side=dir]
 *
 * `--side=dir` also writes each pair side by side, before on the left.
 * Exits 1 when any pair fails.
 */
import { mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { linearToOklab } from '../../app/engine/render/gouache-colour'

const MEAN_LIMIT = 0.01
const P99_LIMIT = 0.05

const decode = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)

async function oklab(path: string): Promise<{ width: number; height: number; lab: Float32Array }> {
  const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const lab = new Float32Array(info.width * info.height * 3)
  for (let i = 0; i < info.width * info.height; i++) {
    const c = linearToOklab(decode(data[i * 3]! / 255), decode(data[i * 3 + 1]! / 255), decode(data[i * 3 + 2]! / 255))
    lab[i * 3] = c.L
    lab[i * 3 + 1] = c.a
    lab[i * 3 + 2] = c.b
  }
  return { width: info.width, height: info.height, lab }
}

/** Mean and 99th percentile of the OKLab distance between `before` and `after`, pixel by pixel. */
async function lookDifference(before: string, after: string): Promise<{ mean: number; p99: number }> {
  const [a, b] = await Promise.all([oklab(before), oklab(after)])
  if (a.width !== b.width || a.height !== b.height) throw new Error(`${after}: ${b.width}x${b.height}, before is ${a.width}x${a.height}`)
  const distances = new Float32Array(a.width * a.height)
  let sum = 0
  for (let i = 0; i < distances.length; i++) {
    const dL = a.lab[i * 3]! - b.lab[i * 3]!
    const da = a.lab[i * 3 + 1]! - b.lab[i * 3 + 1]!
    const db = a.lab[i * 3 + 2]! - b.lab[i * 3 + 2]!
    distances[i] = Math.hypot(dL, da, db)
    sum += distances[i]!
  }
  distances.sort()
  return { mean: sum / distances.length, p99: distances[Math.floor(distances.length * 0.99)]! }
}

async function sharpness(path: string): Promise<number> {
  const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const luma = (i: number): number => 0.2126 * data[i * 3]! + 0.7152 * data[i * 3 + 1]! + 0.0722 * data[i * 3 + 2]!
  let sum = 0
  for (let y = 0; y < info.height; y++) {
    for (let x = 1; x < info.width; x++) sum += Math.abs(luma(y * info.width + x) - luma(y * info.width + x - 1))
  }
  return sum / (info.height * (info.width - 1))
}

async function sideBySide(before: string, after: string, out: string): Promise<void> {
  const { width, height } = await sharp(before).metadata()
  await sharp({ create: { width: width! * 2, height: height!, channels: 3, background: '#000' } })
    .composite([{ input: before, left: 0, top: 0 }, { input: after, left: width!, top: 0 }])
    .jpeg({ quality: 92 })
    .toFile(out)
}

const [beforeDir, afterDir] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const side = process.argv.find((a) => a.startsWith('--side='))?.slice('--side='.length)
if (!beforeDir || !afterDir) throw new Error('usage: look-diff.ts <before-dir> <after-dir> [--side=dir]')
if (side) mkdirSync(side, { recursive: true })
let failed = false
for (const name of readdirSync(beforeDir).filter((n) => n.endsWith('.png')).sort()) {
  const after = join(afterDir, name)
  if (!readdirSync(afterDir).includes(name)) continue
  const { mean, p99 } = await lookDifference(join(beforeDir, name), after)
  const ok = mean < MEAN_LIMIT && p99 < P99_LIMIT
  failed ||= !ok
  const [sharpBefore, sharpAfter] = await Promise.all([sharpness(join(beforeDir, name)), sharpness(after)])
  console.log(`${name}: mean ${mean.toFixed(4)}, p99 ${p99.toFixed(4)} ${ok ? 'ok' : 'CHANGED'}; sharpness ${sharpBefore.toFixed(2)} to ${sharpAfter.toFixed(2)}`)
  if (side) await sideBySide(join(beforeDir, name), after, join(side, name.replace(/\.png$/, '.jpg')))
}
process.exit(failed ? 1 : 0)
