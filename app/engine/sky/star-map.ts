/**
 * The star catalogue as a sparse map the sky shader can search: one texel
 * per cell of right ascension and declination, holding the brightest star
 * in the cell, if any, as its place inside the cell, its magnitude and its
 * colour temperature. The shader reads the 3 by 3 cells round a pixel. No
 * three.js, so `npm run test:render` checks it in Node.
 */
import { STAR_COUNT, STARS_BASE64 } from './star-catalogue'

/** Cells round the sky in right ascension, and pole to pole in declination: about a third of a degree each. */
export const STAR_CELLS_RA = 1024
export const STAR_CELLS_DEC = 512

export interface Star {
  /** Radians, 0 to a full turn, J2000. */
  ra: number
  /** Radians, south pole to north pole. */
  dec: number
  /** Visual magnitude, smaller is brighter. */
  v: number
  /** Colour temperature, kelvin. */
  k: number
}

export function decodeStars(): Star[] {
  const raw = atob(STARS_BASE64)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  const view = new DataView(bytes.buffer)
  const stars: Star[] = []
  for (let i = 0; i < STAR_COUNT; i++) {
    stars.push({
      ra: (view.getUint16(i * 6, true) / 65535) * 2 * Math.PI,
      dec: (view.getInt16(i * 6 + 2, true) / 32767) * (Math.PI / 2),
      v: view.getUint8(i * 6 + 4) / 30 - 2,
      k: view.getUint8(i * 6 + 5) * 100,
    })
  }
  return stars
}

/**
 * RGBA bytes, `STAR_CELLS_RA` by `STAR_CELLS_DEC`, row 0 at the south pole:
 * red and green the star's place across and up its cell (0 to 255), blue
 * its magnitude plus 2 times 30 (0 for an empty cell), alpha its colour
 * temperature over 100 K. Where two stars share a cell the brighter stays.
 */
export function starCells(stars: readonly Star[]): Uint8Array {
  const cells = new Uint8Array(STAR_CELLS_RA * STAR_CELLS_DEC * 4)
  for (const star of stars) {
    const u = (star.ra / (2 * Math.PI)) * STAR_CELLS_RA
    const w = ((star.dec + Math.PI / 2) / Math.PI) * STAR_CELLS_DEC
    const i = Math.min(STAR_CELLS_RA - 1, Math.floor(u))
    const j = Math.min(STAR_CELLS_DEC - 1, Math.floor(w))
    const k = (j * STAR_CELLS_RA + i) * 4
    const magnitude = Math.min(255, Math.max(1, Math.round((star.v + 2) * 30)))
    if (cells[k + 2]! !== 0 && cells[k + 2]! <= magnitude) continue
    cells[k] = Math.min(255, Math.floor((u - i) * 256))
    cells[k + 1] = Math.min(255, Math.floor((w - j) * 256))
    cells[k + 2] = magnitude
    cells[k + 3] = Math.min(255, Math.round(star.k / 100))
  }
  return cells
}
