/**
 * Tiles PNGs into one labelled contact sheet with ImageMagick's `montage`,
 * so opening one sheet costs one image instead of one per shot.
 */
import { spawnSync } from 'node:child_process'
import { basename } from 'node:path'

/**
 * Writes `pngs`, in the order given, `cols` to a row, each at most `tile`
 * pixels on its longer side and labelled with its file name without `.png`.
 * Throws when `montage` fails.
 */
export function tileSheet(pngs: readonly string[], out: string, tile: number, cols: number): void {
  const inputs: string[] = []
  for (const path of pngs) inputs.push('-label', basename(path, '.png'), path)
  const result = spawnSync(
    'montage',
    [
      ...inputs,
      '-tile', `${cols}x`,
      // The height is left open so portrait and landscape shots both keep their shape.
      '-geometry', `${tile}x${tile}>+4+4`,
      '-pointsize', '11',
      '-background', '#222222',
      '-fill', '#eeeeee',
      out,
    ],
    { stdio: 'inherit' },
  )
  if (result.status !== 0) throw new Error(`montage failed with status ${result.status ?? result.error?.message}`)
}
