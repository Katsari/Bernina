/**
 * Packs the painted cloud sprites (noon, golden and overcast sets, cut by
 * `cut-kit.py`) into one atlas for the sky, and writes where each sprite
 * sits to `app/engine/sky/cloud-atlas.ts`.
 *
 *   npx tsx scripts/painterly/pack-clouds.ts [kit-cut folder]
 *
 * Fully transparent texels take the sprite's mean colour, so mipmaps and
 * filtering never pull a dark fringe in from the edges.
 */
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import sharp from 'sharp'

const SETS = ['noon', 'golden', 'overcast'] as const
/** Atlas width, texels; rows are packed left to right, then down. */
const WIDTH = 2048
/** Widest a sprite is kept, texels: about its width on a 1440p screen when near. */
const MOST_WIDTH = 560
const GAP = 4
const ROOT = resolve(import.meta.dirname, '../..')

interface Placed {
  set: (typeof SETS)[number]
  x: number
  y: number
  width: number
  height: number
  data: Buffer
}

async function main(): Promise<void> {
  const kit = process.argv[2] ?? resolve('renders/painterly/kit-cut')
  const sprites: Placed[] = []
  for (const set of SETS) {
    const folder = join(kit, `clouds-${set}`)
    for (const file of readdirSync(folder).filter((f) => f.endsWith('.png')).sort()) {
      const image = sharp(join(folder, file)).ensureAlpha()
      const meta = await image.metadata()
      const scale = Math.min(1, MOST_WIDTH / (meta.width ?? 1))
      const width = Math.round((meta.width ?? 1) * scale)
      const height = Math.round((meta.height ?? 1) * scale)
      const data = await image.resize(width, height, { kernel: 'lanczos3' }).raw().toBuffer()
      sprites.push({ set, x: 0, y: 0, width, height, data: bleed(data) })
    }
  }

  // Shelves, tallest first, so rows waste little height.
  const order = [...sprites].sort((a, b) => b.height - a.height)
  let x = GAP
  let y = GAP
  let shelf = 0
  for (const s of order) {
    if (x + s.width + GAP > WIDTH) {
      x = GAP
      y += shelf + GAP
      shelf = 0
    }
    s.x = x
    s.y = y
    x += s.width + GAP
    shelf = Math.max(shelf, s.height)
  }
  const height = Math.ceil((y + shelf + GAP) / 64) * 64

  const outDir = join(ROOT, 'public/textures/painterly/clouds')
  mkdirSync(outDir, { recursive: true })
  const atlasPath = join(outDir, 'atlas.webp')
  await sharp({ create: { width: WIDTH, height, channels: 4, background: { r: 200, g: 205, b: 215, alpha: 0 } } })
    .composite(sprites.map((s) => ({ input: s.data, raw: { width: s.width, height: s.height, channels: 4 as const }, left: s.x, top: s.y, blend: 'dest-over' as const })))
    .webp({ quality: 88, alphaQuality: 92, effort: 6 })
    .toFile(atlasPath)

  const rows = sprites.map((s) => `  { set: '${s.set}', x: ${s.x}, y: ${s.y}, width: ${s.width}, height: ${s.height} },`).join('\n')
  writeFileSync(join(ROOT, 'app/engine/sky/cloud-atlas.ts'), `/**
 * Where each painted cloud sprite sits in \`public/textures/painterly/clouds/atlas.webp\`,
 * in texels from the atlas's top left. Written by \`scripts/painterly/pack-clouds.ts\`; do not edit.
 */
export type CloudSet = 'noon' | 'golden' | 'overcast'

export interface CloudSprite {
  set: CloudSet
  x: number
  y: number
  width: number
  height: number
}

export const CLOUD_ATLAS_PATH = '/textures/painterly/clouds/atlas.webp'
export const CLOUD_ATLAS_WIDTH = ${WIDTH}
export const CLOUD_ATLAS_HEIGHT = ${height}

export const CLOUD_SPRITES: readonly CloudSprite[] = [
${rows}
]
`)
  console.log(`${sprites.length} sprites in ${WIDTH} by ${height}: ${atlasPath}`)
}

/** Transparent texels get the alpha-weighted mean colour of the sprite. */
function bleed(data: Buffer): Buffer {
  let r = 0
  let g = 0
  let b = 0
  let weight = 0
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]! / 255
    r += data[i]! * a
    g += data[i + 1]! * a
    b += data[i + 2]! * a
    weight += a
  }
  const mean = [r / weight, g / weight, b / weight].map(Math.round)
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! > 8) continue
    const keep = data[i + 3]! / 8
    for (let c = 0; c < 3; c++) data[i + c] = Math.round(data[i + c]! * keep + mean[c]! * (1 - keep))
  }
  return data
}

await main()
