/**
 * The texture that holds the eagle's painted plumage (`bird/plumage-paint.ts`).
 * It exists from the start, filled with a plain brown, and takes the painted
 * feathers when the worker that paints them is done; with no workers, the
 * page paints them itself the first time the eagle is shown.
 */
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, SRGBColorSpace, UnsignedByteType } from 'three/webgpu'
import { ATLAS_HEIGHT, ATLAS_WIDTH, paintPlumageAtlas } from '../../bird/plumage-paint'
import { palette } from '../../palette'

export class PlumageAtlas {
  readonly texture: DataTexture
  private worker: Worker | null = null
  private painted = false

  constructor() {
    const data = new Uint8Array(ATLAS_WIDTH * ATLAS_HEIGHT * 4)
    const brown = palette.eagleContourMid
    for (let i = 0; i < data.length; i += 4) {
      data[i] = (brown >> 16) & 255
      data[i + 1] = (brown >> 8) & 255
      data[i + 2] = brown & 255
      data[i + 3] = 77
    }
    this.texture = new DataTexture(data, ATLAS_WIDTH, ATLAS_HEIGHT, RGBAFormat, UnsignedByteType)
    this.texture.name = 'eagle-plumage'
    this.texture.colorSpace = SRGBColorSpace
    this.texture.magFilter = LinearFilter
    this.texture.minFilter = LinearMipmapLinearFilter
    this.texture.generateMipmaps = true
    // The body is often seen at a slant, where plain trilinear filtering blurs the feathers.
    this.texture.anisotropy = 4
    this.texture.needsUpdate = true
    if (typeof Worker === 'undefined') return
    try {
      this.worker = new Worker(new URL('./plumage-worker.ts', import.meta.url), { type: 'module' })
    } catch {
      return
    }
    this.worker.onmessage = (event: MessageEvent) => {
      this.take(event.data as Uint8Array)
      this.stopWorker()
    }
    this.worker.onerror = () => this.stopWorker()
    this.worker.postMessage(null)
  }

  /** True once the painted feathers are in the texture. */
  get ready(): boolean {
    return this.painted
  }

  /** Paints the feathers here and now if the worker has not delivered them: for the first time the eagle is drawn. */
  ensure(): void {
    if (this.painted || this.worker) return
    this.take(paintPlumageAtlas())
  }

  dispose(): void {
    this.stopWorker()
    this.texture.dispose()
  }

  private take(bytes: Uint8Array): void {
    this.texture.image.data = bytes
    this.texture.needsUpdate = true
    this.painted = true
  }

  private stopWorker(): void {
    this.worker?.terminate()
    this.worker = null
  }
}
