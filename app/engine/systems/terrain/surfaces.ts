/**
 * The GPU side of the ground's look: the painted ground textures, the
 * corridor's baked stroke painting, the land cover texture, and the brush
 * tile every world-fixed brush reads (`materials/nodes/lib/brush.ts`). They exist
 * from the start, every ground layer flat in its own mean colour and the
 * strokes at ratio 1, so the terrain draws the same palette colours before
 * and after the painted files arrive.
 */
import { ClampToEdgeWrapping, DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, UnsignedByteType } from 'three/webgpu'
import { fillKitLayers, fillKitTexture, kitLayers, type FetchBytes } from '../../painterly/kit-textures'
import { PAINTED_GROUND, PAINTED_GROUND_CELL, PAINTED_GROUND_FILE } from '../../terrain/painted-ground'
import { PAINTED_STROKES_FILE, STROKE_LAYERS, STROKE_RATIO, STROKE_TILE } from '../../terrain/painted-strokes'
import type { LandCover } from '../../terrain/land-cover'
import type { TerrainSurfaceInputs } from '../../materials/nodes/terrain'
import { BRUSH_FILE, brushTile } from '../../materials/nodes/lib/brush'

/** Sharper ground at grazing angles, where a plain trilinear read smears into a blur. */
const ANISOTROPY = 4

const toSrgbByte = (linear: number) => Math.round(255 * (linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055))

function paintedGroundLayers() {
  const layers = Object.values(PAINTED_GROUND)
  const texture = kitLayers(PAINTED_GROUND_CELL, layers.length, [128, 128, 128, 255], { colour: true, repeat: true, anisotropy: ANISOTROPY })
  const data = texture.image.data as Uint8Array
  const texels = PAINTED_GROUND_CELL * PAINTED_GROUND_CELL
  for (const { layer, mean } of layers) {
    const fill = [...mean.map(toSrgbByte), 255]
    for (let k = layer * texels * 4; k < (layer + 1) * texels * 4; k += 4) data.set(fill, k)
  }
  return texture
}

export class TerrainSurfaces {
  readonly inputs: TerrainSurfaceInputs
  /** '' until the painted ground is in or failed to load, then 'ready' or the error. */
  state = ''
  private disposed = false

  /** @param coverSize Texels along a side of `landcover.png`, the heightmap's size. */
  constructor(boxMetres: number, coverSize: number) {
    const cover = new DataTexture(new Uint8Array(coverSize * coverSize * 4), coverSize, coverSize, RGBAFormat, UnsignedByteType)
    cover.wrapS = ClampToEdgeWrapping
    cover.wrapT = ClampToEdgeWrapping
    cover.minFilter = LinearMipmapLinearFilter
    cover.magFilter = LinearFilter
    cover.generateMipmaps = true
    cover.needsUpdate = true
    this.inputs = {
      ground: paintedGroundLayers(),
      strokes: kitLayers(STROKE_TILE, STROKE_LAYERS, [STROKE_RATIO.centre], { colour: false, repeat: false, red: true, anisotropy: ANISOTROPY }),
      landCover: cover,
      boxMetres,
    }
  }

  /** Fetches the painted ground and strokes; the promise settles once `state` is set. */
  async load(fetchBytes: FetchBytes): Promise<void> {
    try {
      await Promise.all([
        fillKitLayers(this.inputs.ground, PAINTED_GROUND_FILE, fetchBytes),
        fillKitLayers(this.inputs.strokes, PAINTED_STROKES_FILE, fetchBytes),
        fillKitTexture(brushTile, BRUSH_FILE, fetchBytes),
      ])
      if (this.disposed) return
      this.state = 'ready'
    } catch (error) {
      this.state = error instanceof Error ? error.message : String(error)
      console.error(`painted ground failed: ${this.state}`)
    }
  }

  /** The land cover texture takes the decoded texels; its size was fixed at construction. */
  setLandCover(cover: LandCover): void {
    const texture = this.inputs.landCover
    if (cover.size !== texture.image.width) throw new Error(`land cover is ${cover.size} square, not ${texture.image.width}`)
    texture.image.data = cover.texels
    texture.needsUpdate = true
    this.coverReady = true
  }

  coverReady = false

  dispose(): void {
    this.disposed = true
    this.inputs.ground.dispose()
    this.inputs.strokes.dispose()
    brushTile.dispose()
    this.inputs.landCover.dispose()
  }
}
