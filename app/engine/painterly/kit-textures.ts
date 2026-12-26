/**
 * Textures from the painted kit (`public/textures/painterly/`), served as
 * WebP. Each texture exists at once, filled with a flat colour, so a
 * material can be built before its file arrives; `fill*` swaps the decoded
 * texels in. Whoever creates a kit texture disposes it.
 */
import {
  ClampToEdgeWrapping, DataArrayTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RedFormat, RepeatWrapping,
  RGBAFormat, SRGBColorSpace, UnsignedByteType,
} from 'three/webgpu'

export type FetchBytes = (path: string) => Promise<ArrayBuffer>

export interface KitTextureOptions {
  /** True for painted colour (decoded from sRGB on the GPU), false for masks and ratios read as stored. */
  colour: boolean
  /** True for seamless textures that tile, false for sprites and cards. */
  repeat: boolean
  /** Sharper at grazing angles; 1 for sprites. */
  anisotropy?: number
  /** Keep only the red channel, a quarter of the GPU memory, for grey masks and ratios. */
  red?: boolean
}

/** Decoded RGBA texels, 4 bytes each, row by row from the top. */
export interface KitImage {
  width: number
  height: number
  data: Uint8Array
}

/** Decodes a WebP (or PNG) file to straight-alpha RGBA texels. Needs a browser. */
export async function decodeKitImage(bytes: ArrayBuffer): Promise<KitImage> {
  const bitmap = await createImageBitmap(new Blob([bytes]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('no 2D canvas to decode a kit texture')
  context.drawImage(bitmap, 0, 0)
  bitmap.close()
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
  return { width: canvas.width, height: canvas.height, data: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength) }
}

function configure(texture: DataTexture | DataArrayTexture, options: KitTextureOptions): void {
  texture.format = options.red ? RedFormat : RGBAFormat
  texture.type = UnsignedByteType
  texture.colorSpace = options.colour ? SRGBColorSpace : NoColorSpace
  const wrap = options.repeat ? RepeatWrapping : ClampToEdgeWrapping
  texture.wrapS = wrap
  texture.wrapT = wrap
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.generateMipmaps = true
  texture.anisotropy = options.anisotropy ?? 1
  // Rows are stored top first, as decoded, so v = 0 is the top of the picture.
  texture.flipY = false
  texture.needsUpdate = true
}

function flat(texels: number, fill: readonly number[], options: KitTextureOptions): Uint8Array {
  const channels = options.red ? 1 : 4
  const data = new Uint8Array(texels * channels)
  const texel = fill.slice(0, channels)
  for (let k = 0; k < data.length; k += channels) data.set(texel, k)
  return data
}

/** `count` decoded texels from texel `from` as the target stores them: RGBA, or red alone. */
function channelsOf(image: KitImage, from: number, count: number, red: boolean): Uint8Array {
  const rgba = image.data.subarray(from * 4, (from + count) * 4)
  if (!red) return rgba
  const out = new Uint8Array(count)
  for (let k = 0; k < count; k++) out[k] = rgba[k * 4]!
  return out
}

/** A `size` square texture of one flat RGBA `fill` (0 to 255; only red with `red`) until `fillKitTexture`. */
export function kitTexture(size: number, fill: readonly number[], options: KitTextureOptions): DataTexture {
  const texture = new DataTexture(flat(size * size, fill, options), size, size)
  configure(texture, options)
  return texture
}

/** `layers` square layers of `size` texels, each one flat RGBA `fill` until `fillKitLayers`. */
export function kitLayers(size: number, layers: number, fill: readonly number[], options: KitTextureOptions): DataArrayTexture {
  const texture = new DataArrayTexture(flat(size * size * layers, fill, options), size, size, layers)
  configure(texture, options)
  return texture
}

/**
 * Fetches one image into `target`, which keeps its size.
 *
 * @throws If the image's size differs from the texture's.
 */
export async function fillKitTexture(target: DataTexture, path: string, fetchBytes: FetchBytes): Promise<void> {
  const image = await decodeKitImage(await fetchBytes(path))
  if (image.width !== target.image.width || image.height !== target.image.height) {
    throw new Error(`${path} is ${image.width} by ${image.height}, not ${target.image.width} by ${target.image.height}`)
  }
  target.image.data = channelsOf(image, 0, image.width * image.height, target.format === RedFormat)
  target.needsUpdate = true
}

/**
 * Fetches one atlas image into the layers of `target`: the atlas is a grid
 * of square cells the size of a layer, read left to right, then down, one
 * cell per layer.
 *
 * @throws If the atlas does not hold every layer.
 */
export async function fillKitLayers(target: DataArrayTexture, path: string, fetchBytes: FetchBytes): Promise<void> {
  const image = await decodeKitImage(await fetchBytes(path))
  const size = target.image.width
  const columns = Math.floor(image.width / size)
  const layers = target.image.depth
  if (columns < 1 || columns * Math.floor(image.height / size) < layers) {
    throw new Error(`${path} at ${image.width} by ${image.height} does not hold ${layers} cells of ${size}`)
  }
  const red = target.format === RedFormat
  const channels = red ? 1 : 4
  const data = new Uint8Array(size * size * layers * channels)
  for (let layer = 0; layer < layers; layer++) {
    const left = (layer % columns) * size
    const top = Math.floor(layer / columns) * size
    for (let row = 0; row < size; row++) {
      data.set(channelsOf(image, (top + row) * image.width + left, size, red), (layer * size + row) * size * channels)
    }
  }
  target.image.data = data
  target.needsUpdate = true
}
