/**
 * What the ground is made of, from `landcover.png` (`scripts/land_cover.py`):
 * bare rock, loose stone, the moraine share of the loose stone, and dry
 * grass, 0 to 1 each, on the heightmap's 20 m grid over the whole box.
 * Meadow is what the four leave. The terrain shader reads the same texels
 * from the GPU. No three.js.
 */
import type { PngRgba8 } from '../data/png16'

export const LAND_COVER_PATH = '/data/landcover.png'

export interface LandCoverSample {
  rock: number
  loose: number
  moraine: number
  dry: number
}

export class LandCover {
  private readonly half: number
  private readonly metresPerTexel: number

  /**
   * @param texels RGBA rows, row 0 at the north edge.
   * @param boxMetres Side of the square the texture covers, centred on the world origin.
   */
  constructor(readonly size: number, boxMetres: number, readonly texels: Uint8Array) {
    if (texels.length !== size * size * 4) throw new Error(`land cover holds ${texels.length} bytes, not ${size * size * 4}`)
    this.half = boxMetres / 2
    this.metresPerTexel = boxMetres / size
  }

  static fromPng(png: PngRgba8, boxMetres: number): LandCover {
    if (png.width !== png.height) throw new Error(`land cover is ${png.width} by ${png.height}, not square`)
    return new LandCover(png.width, boxMetres, png.data)
  }

  /** Bilinear, clamped at the box edge. */
  sample(x: number, z: number, out: LandCoverSample): LandCoverSample {
    const last = this.size - 1
    let px = (x + this.half) / this.metresPerTexel - 0.5
    let pz = (z + this.half) / this.metresPerTexel - 0.5
    px = px < 0 ? 0 : px > last ? last : px
    pz = pz < 0 ? 0 : pz > last ? last : pz
    const i = Math.min(Math.floor(px), last - 1)
    const j = Math.min(Math.floor(pz), last - 1)
    const fx = px - i
    const fz = pz - j
    const t = this.texels
    const a = (j * this.size + i) * 4
    const b = a + 4
    const c = a + this.size * 4
    const d = c + 4
    const at = (k: number) =>
      ((t[a + k]! * (1 - fx) + t[b + k]! * fx) * (1 - fz) + (t[c + k]! * (1 - fx) + t[d + k]! * fx) * fz) / 255
    out.rock = at(0)
    out.loose = at(1)
    out.moraine = at(2)
    out.dry = at(3)
    return out
  }

  /** Share of the ground that is bare rock or loose stone, where no turf grows. */
  bare(x: number, z: number): number {
    this.sample(x, z, scratch)
    return Math.min(1, scratch.rock + scratch.loose)
  }
}

const scratch: LandCoverSample = { rock: 0, loose: 0, moraine: 0, dry: 0 }
