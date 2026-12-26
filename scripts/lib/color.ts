import { palette, type PaletteName } from '../../app/engine/palette'

/**
 * Converts an sRGB hex colour to the linear floats a glTF `COLOR_0` holds.
 *
 * glTF stores vertex colours in linear space and Three multiplies them into
 * the material colour there, so writing the palette's sRGB bytes straight in
 * would render every model too dark.
 */
export function hexToLinear(hex: number): [number, number, number] {
  const out: number[] = []
  for (const shift of [16, 8, 0]) {
    const channel = ((hex >> shift) & 0xff) / 255
    out.push(channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
  }
  return [out[0]!, out[1]!, out[2]!]
}

/**
 * A palette colour as the linear floats `COLOR_0` holds.
 *
 * The one place both the pipeline and its test take colours from, so a test
 * cannot pass against a value the pipeline never writes.
 *
 * @throws When `name` is not in `app/engine/palette.ts`.
 */
export function paletteLinear(name: PaletteName): [number, number, number] {
  if (!(name in palette)) throw new Error(`"${name}" is not a colour in app/engine/palette.ts`)
  return hexToLinear(palette[name])
}
