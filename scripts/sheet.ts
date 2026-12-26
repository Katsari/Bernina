/**
 * Tiles every PNG in a render folder into one labelled contact sheet.
 *
 * `npm run sheet -- <folder> [--out=file] [--tile=400] [--cols=4]`
 *
 * `<folder>` is a path, or a folder name under `renders/` such as `step12`.
 * The sheet goes to `<folder>/sheet.png` unless `--out=` names a file, and a
 * sheet already in the folder is left out of the next one. Each tile is
 * labelled with its file name without `.png` (`lib/contact-sheet.ts`).
 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tileSheet } from './lib/contact-sheet'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')

function main(): void {
  const argv = process.argv.slice(2)
  const flags = new Map<string, string>()
  for (const arg of argv.filter((a) => a.startsWith('--'))) {
    const [key, value = 'true'] = arg.slice(2).split('=')
    flags.set(key!, value)
  }
  const target = argv.find((a) => !a.startsWith('--'))
  if (!target) {
    console.error('usage: npm run sheet -- <folder> [--out=file] [--tile=400] [--cols=4]')
    process.exit(1)
  }
  const folder = [resolve(target), resolve(ROOT, 'renders', target)].find(
    (path) => existsSync(path) && statSync(path).isDirectory(),
  )
  if (!folder) {
    console.error(`no such folder: ${target}`)
    process.exit(1)
  }
  const out = resolve(flags.get('out') ?? join(folder, 'sheet.png'))
  const tile = Number(flags.get('tile') ?? 400) || 400
  const pngs = readdirSync(folder)
    .filter((name) => name.endsWith('.png') && !name.startsWith('sheet') && join(folder, name) !== out)
    .sort()
  if (pngs.length === 0) {
    console.error(`no PNGs in ${folder}`)
    process.exit(1)
  }
  // About as wide as tall for up to 16 shots; a long set grows downward.
  const cols = Number(flags.get('cols') ?? 0) || Math.min(4, Math.ceil(Math.sqrt(pngs.length)))

  try {
    tileSheet(pngs.map((name) => join(folder, name)), out, tile, cols)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
  console.log(`${pngs.length} PNG(s) into ${out}`)
}

main()
