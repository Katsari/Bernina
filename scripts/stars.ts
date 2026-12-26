/**
 * Packs the Yale Bright Star Catalogue, 5th edition (Hoffleit and Warren,
 * 1991), into `app/engine/sky/star-catalogue.ts`: every star to
 * magnitude 6, the naked-eye sky, as 6 bytes each. Reads the catalogue as
 * JSON from brettonw/YaleBrightStarCatalog (`bsc5-short.json`, J2000
 * positions, V magnitude, colour temperature K), downloaded unless
 * `--from=` names a local copy.
 *
 *   npm run stars -- [--from=bsc5-short.json]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const SOURCE = 'https://brettonw.github.io/YaleBrightStarCatalog/bsc5-short.json'
/** Faintest magnitude kept: the limit of the naked eye under a dark sky. */
const FAINTEST = 6

interface Entry { RA?: string; Dec?: string; V?: string; K?: string }

const from = process.argv.find((a) => a.startsWith('--from='))?.slice('--from='.length)
const text = from ? readFileSync(from, 'utf8') : await (await fetch(SOURCE)).text()
const entries = JSON.parse(text) as Entry[]

/** "00h 05m 09.9s" to radians. */
function ra(value: string): number {
  const [h, m, s] = value.match(/[\d.]+/g)!.map(Number)
  return ((h! + m! / 60 + s! / 3600) / 24) * 2 * Math.PI
}

/** "+45° 13′ 45″" to radians. */
function dec(value: string): number {
  const [d, m, s] = value.match(/[\d.]+/g)!.map(Number)
  const sign = value.trim().startsWith('-') ? -1 : 1
  return sign * ((d! + m! / 60 + (s ?? 0) / 3600) * Math.PI) / 180
}

const kept = entries
  .filter((e) => e.RA && e.Dec && e.V && Number(e.V) <= FAINTEST)
  .map((e) => ({ ra: ra(e.RA!), dec: dec(e.Dec!), v: Number(e.V), k: Number(e.K ?? 6000) || 6000 }))
const bytes = new Uint8Array(kept.length * 6)
const view = new DataView(bytes.buffer)
kept.forEach((star, i) => {
  view.setUint16(i * 6, Math.round((star.ra / (2 * Math.PI)) * 65535), true)
  view.setInt16(i * 6 + 2, Math.round((star.dec / (Math.PI / 2)) * 32767), true)
  view.setUint8(i * 6 + 4, Math.min(255, Math.max(0, Math.round((star.v + 2) * 30))))
  view.setUint8(i * 6 + 5, Math.min(255, Math.round(star.k / 100)))
})

const out = `/**
 * The naked-eye sky: ${kept.length} stars to magnitude ${FAINTEST} from the Yale Bright Star
 * Catalogue, 5th edition (Hoffleit and Warren, 1991), written by
 * \`scripts/stars.ts\`; do not edit by hand. Six bytes a star, little-endian:
 * right ascension (uint16, a full turn over 65,536), declination (int16, a
 * quarter turn over 32,767), J2000; V magnitude plus 2 times 30 (uint8);
 * colour temperature over 100 K (uint8).
 */
export const STAR_COUNT = ${kept.length}
export const STARS_BASE64 =
  '${Buffer.from(bytes).toString('base64')}'
`
writeFileSync(resolve(ROOT, 'app/engine/sky/star-catalogue.ts'), out)
console.log(`${kept.length} stars, ${bytes.length} bytes`)
