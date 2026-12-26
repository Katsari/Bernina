// Run with `npm run test:ground`.
import { existsSync, readFileSync } from 'node:fs'
import { toWorld, WORLD } from '../../app/engine/geo'
import { decodePngRgba8 } from '../../app/engine/data/png16'
import { DRY_STEPS, packForestSkirt } from '../../app/engine/foliage/grass-map'
import { LAND_COVER_PATH, LandCover, type LandCoverSample } from '../../app/engine/terrain/land-cover'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

// Land cover sampling.
{
  const texels = new Uint8Array(2 * 2 * 4)
  texels.set([255, 0, 0, 0], 0)
  texels.set([0, 255, 0, 0], 4)
  texels.set([0, 0, 255, 0], 8)
  texels.set([0, 0, 0, 255], 12)
  const cover = new LandCover(2, 40, texels)
  const out: LandCoverSample = { rock: 0, loose: 0, moraine: 0, dry: 0 }
  cover.sample(-10, -10, out)
  check('land cover texel centre reads its own value', out.rock === 1 && out.loose === 0)
  cover.sample(0, 0, out)
  check('land cover blends between texels', Math.abs(out.rock - 0.25) < 1e-6 && Math.abs(out.dry - 0.25) < 1e-6)
  cover.sample(1e6, 1e6, out)
  check('land cover clamps outside the box', out.dry === 1)
}

// The grass map's packed channel, decoded as the blade shader does.
{
  let worst = 0
  for (const forest of [0, 1]) {
    for (const skirt of [0, 0.4, 0.999]) {
      for (const dry of [0, 0.33, 1]) {
        const z = packForestSkirt(forest, skirt, dry)
        const level = Math.floor(z / 4)
        const rest = z - level * 4
        const f = rest >= 1.99 ? 1 : 0
        worst = Math.max(worst, Math.abs(f - forest), Math.abs(rest - f * 2 - Math.min(skirt, 0.999)), Math.abs(level / DRY_STEPS - dry))
      }
    }
  }
  check('forest, fringe and dry share survive the packing', worst < 1 / DRY_STEPS / 2 + 1e-6, `worst ${worst.toFixed(3)}`)
}

// The served files.
{
  const file = `public${LAND_COVER_PATH}`
  if (!existsSync(file)) {
    check('land cover is served', false, `${file} missing: run npm run data:offline -- --land-cover-only`)
  } else {
    const bytes = readFileSync(file)
    const png = await decodePngRgba8(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
    check('land cover is on the heightmap grid', png.width === 2048 && png.height === 2048, `${png.width} by ${png.height}`)
    const cover = LandCover.fromPng(png, WORLD.size)
    const share = { rock: 0, loose: 0, dry: 0 }
    const out: LandCoverSample = { rock: 0, loose: 0, moraine: 0, dry: 0 }
    // Lago Bianco's shores and slopes, from its dam at Ospizio Bernina to the Lej Nair end.
    const centre = toWorld(46.4115, 10.0207)
    let n = 0
    for (let dz = -900; dz <= 900; dz += 20) {
      for (let dx = -900; dx <= 900; dx += 20) {
        cover.sample(centre.x + dx, centre.z + dz, out)
        share.rock += out.rock > 0.3 ? 1 : 0
        share.loose += out.loose > 0.4 ? 1 : 0
        share.dry += out.dry > 0.3 ? 1 : 0
        n++
      }
    }
    const pc = (v: number) => `${((v / n) * 100).toFixed(0)} %`
    check('Lago Bianco has bare rock, loose stone and dry grass round it', share.rock > n * 0.03 && share.loose > n * 0.03 && share.dry > n * 0.1,
      `rock ${pc(share.rock)}, loose ${pc(share.loose)}, dry ${pc(share.dry)}`)
  }
}

console.log(failures === 0 ? '\nall ground checks passed' : `\n${failures} ground check(s) FAILED`)
process.exit(failures === 0 ? 0 : 1)
