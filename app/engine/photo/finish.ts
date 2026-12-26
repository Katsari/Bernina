import { applyMatrix, drawFrame, drawVignette, filterMatrix, invertMatrix, type PhotoLook } from './look'
import { measurePalette } from './measure'

/**
 * RGBA rows top down, one per pixel of the picture it was drawn for: R is 255
 * on water; G and B are a 16-bit log depth between near and far, high byte
 * first, and `SKY_DEPTH` where nothing was drawn.
 */
export interface SceneMask {
  rgba: Uint8Array
  /** The camera's near plane, metres: packed depth 0. */
  near: number
  /** ln(far / near): a packed depth `v` is `near * exp(v / 65534 * logRange)` metres. */
  logRange: number
}

/** Paints the poster filter onto `photo` at `intensity` 0 to 1, and resolves its ink count, 0 when it could not. */
export type PosterPainter = (photo: HTMLCanvasElement, intensity: number) => Promise<number>

/** Photo mode's part of a shot: its look, and the finish drawn onto the copied frame. */
export interface PhotoFinishing {
  readonly look: PhotoLook
  /** Draws the filter and the frame onto `photo`, a copy of the drawn frame, with `place` in its caption. */
  finish(photo: HTMLCanvasElement, place: string): Promise<void>
}

export const lastFinish = { filter: '', frame: '', painted: false, colours: 0, ms: 0, water: 0, scene: false }

/** `painter` draws the poster filter; it reports the water and scene use in `lastFinish` through `painted`. */
export async function finishPhoto(photo: HTMLCanvasElement, look: PhotoLook, painter: PosterPainter): Promise<PhotoLook> {
  const ctx = photo.getContext('2d', { willReadFrequently: true })
  if (!ctx) return look
  const started = performance.now()
  const w = photo.width
  const h = photo.height
  let painted = false
  let colours = 0
  // The renderer drew the filter's colours into the frame, so the shot holds what was on screen.
  if (look.filter === 'poster') {
    // The poster is painted from the scene's own colours, not from the preview's hint of it.
    const undo = look.intensity > 0 ? invertMatrix(filterMatrix('poster', look.intensity)) : null
    if (undo) {
      const image = ctx.getImageData(0, 0, w, h)
      applyMatrix(image.data, undo)
      ctx.putImageData(image, 0, 0)
    }
    colours = await painter(photo, look.intensity)
    painted = colours > 0
  } else if (look.filter !== 'none' && look.intensity > 0) {
    drawVignette(ctx, w, h, look.filter, look.intensity)
  }
  const finished = look.frame === 'poster' ? { ...look, palette: measurePalette(photo) } : look
  drawFrame(ctx, w, h, finished)
  Object.assign(lastFinish, { filter: look.filter, frame: look.frame, painted, colours, ms: performance.now() - started })
  return finished
}
