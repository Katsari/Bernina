import { coverCrop } from './encode-crop'

export interface EncodeJob {
  id: number
  width: number
  height: number
  /** RGBA rows top down, not premultiplied, sRGB. */
  pixels: ArrayBuffer
  type: string
  quality: number
  thumbWidth: number
  thumbHeight: number
  thumbQuality: number
}

export interface EncodedPhoto {
  blob: Blob
  /** A JPEG data URL of the centred crop. */
  thumb: string
  /** False when the page encoded it itself, without the worker. */
  worker: boolean
}

export interface ThumbSize {
  width: number
  height: number
  quality: number
}

let worker: Worker | null = null
let workerBroken = false
let serial = 0
const waiting = new Map<number, { resolve: (value: { blob: Blob; thumb: string }) => void; reject: (error: Error) => void }>()

function encoder(): Worker | null {
  if (workerBroken || typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return null
  if (worker) return worker
  try {
    worker = new Worker(new URL('./encode-worker.ts', import.meta.url), { type: 'module' })
  } catch {
    workerBroken = true
    return null
  }
  worker.onmessage = (event: MessageEvent) => {
    const { id, blob, thumb, error } = event.data as { id: number; blob?: Blob; thumb?: string; error?: string }
    const job = waiting.get(id)
    waiting.delete(id)
    if (!job) return
    if (blob && thumb !== undefined) job.resolve({ blob, thumb })
    else job.reject(new Error(error ?? 'no blob'))
  }
  worker.onerror = () => {
    workerBroken = true
    for (const job of waiting.values()) job.reject(new Error('photo encoder failed'))
    waiting.clear()
  }
  return worker
}

function onPage(photo: HTMLCanvasElement, type: string, quality: number, size: ThumbSize): Promise<EncodedPhoto> {
  const small = document.createElement('canvas')
  small.width = size.width
  small.height = size.height
  const crop = coverCrop(photo.width, photo.height, size.width, size.height)
  const ctx = small.getContext('2d', { alpha: false })
  if (ctx) ctx.imageSmoothingQuality = 'high'
  ctx?.drawImage(photo, crop.x, crop.y, crop.w, crop.h, 0, 0, size.width, size.height)
  const thumb = small.toDataURL('image/jpeg', size.quality)
  return new Promise((resolve, reject) => {
    photo.toBlob((blob) => (blob ? resolve({ blob, thumb, worker: false }) : reject(new Error('no blob'))), type, quality)
  })
}

/**
 * Encodes the photo and its thumbnail in a worker, or on the page where workers
 * cannot draw. The pixels are copied before this returns, so the canvas may be reused at once.
 */
export async function encodePhoto(photo: HTMLCanvasElement, type: string, quality: number, size: ThumbSize): Promise<EncodedPhoto> {
  const w = encoder()
  const ctx = w ? photo.getContext('2d', { willReadFrequently: true }) : null
  if (!w || !ctx) return onPage(photo, type, quality, size)
  // Plain pixels rather than an ImageBitmap: a bitmap of a GPU canvas handed to another thread
  // can arrive premultiplied, converted or half drawn on some phones, and bytes cannot.
  const pixels = ctx.getImageData(0, 0, photo.width, photo.height).data.buffer as ArrayBuffer
  const id = ++serial
  const job: EncodeJob = { id, width: photo.width, height: photo.height, pixels, type, quality, thumbWidth: size.width, thumbHeight: size.height, thumbQuality: size.quality }
  try {
    const done = new Promise<{ blob: Blob; thumb: string }>((resolve, reject) => waiting.set(id, { resolve, reject }))
    w.postMessage(job, [pixels])
    return { ...(await done), worker: true }
  } catch {
    waiting.delete(id)
    return onPage(photo, type, quality, size)
  }
}
