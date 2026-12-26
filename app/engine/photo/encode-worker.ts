// A canvas's toBlob on the page encodes in the main thread's idle time, and a busy
// phone has almost none, so a photo there waited seconds. Here the thread is idle.
import { coverCrop } from './encode-crop'
import type { EncodeJob } from './encode'

interface WorkerScope {
  onmessage: ((event: MessageEvent) => void) | null
  postMessage(message: unknown): void
}

declare class FileReaderSync {
  readAsDataURL(blob: Blob): string
}

const scope = self as unknown as WorkerScope

scope.onmessage = async (event: MessageEvent) => {
  const job = event.data as EncodeJob
  try {
    // Software canvases: the bytes go in and come out as they are, with no GPU round trip.
    const full = new OffscreenCanvas(job.width, job.height)
    const fullCtx = full.getContext('2d', { alpha: false, willReadFrequently: true })!
    fullCtx.putImageData(new ImageData(new Uint8ClampedArray(job.pixels), job.width, job.height), 0, 0)
    const blob = await full.convertToBlob({ type: job.type, quality: job.quality })
    const thumb = new OffscreenCanvas(job.thumbWidth, job.thumbHeight)
    const thumbCtx = thumb.getContext('2d', { alpha: false, willReadFrequently: true })!
    thumbCtx.imageSmoothingQuality = 'high'
    const crop = coverCrop(full.width, full.height, job.thumbWidth, job.thumbHeight)
    thumbCtx.drawImage(full, crop.x, crop.y, crop.w, crop.h, 0, 0, job.thumbWidth, job.thumbHeight)
    const thumbBlob = await thumb.convertToBlob({ type: 'image/jpeg', quality: job.thumbQuality })
    scope.postMessage({ id: job.id, blob, thumb: new FileReaderSync().readAsDataURL(thumbBlob) })
  } catch (error) {
    scope.postMessage({ id: job.id, error: String(error) })
  }
}
