/**
 * The detail patches' relief on the calling thread, as each tile arrives and
 * before any channel is cut into it, so stream surfaces can be set from the
 * ground the patches draw. No three.js.
 */
import type { NaturalRelief } from '../water/channel'
import { tileRelief } from './detail-build'
import type { Heightfield } from './heightfield'

/** Per tile: 0 no data (flat), 1 still loading, 2 relief in, 3 unreadable (flat). */
const PENDING = 1
const READY = 2
const FAILED = 3

export class ReliefTiles implements NaturalRelief {
  private readonly status: Uint8Array
  private readonly relief = new Map<number, Float32Array>()

  constructor(
    private readonly field: Heightfield,
    private readonly grid: number,
    private readonly tilePixels: number,
    private readonly perPixel: number,
    /** Tiles with swissALTI3D data, as (row, column); every other tile has no relief. */
    tiles: readonly (readonly [number, number])[],
    /** 1 per heightmap pixel the corridor or the shores shaped (`shapedPixels`); the relief fades out round them as the patches draw it. */
    private readonly shaped: Uint8Array | null,
  ) {
    this.status = new Uint8Array(grid * grid)
    for (const [r, c] of tiles) this.status[r * grid + c] = PENDING
  }

  /** @param stored The tile's relief as decoded, `samples` squared. */
  add(tr: number, tc: number, stored: Float32Array): void {
    const t = tr * this.grid + tc
    this.relief.set(t, tileRelief(stored, this.shaped, this.field.size, { tr, tc, perPixel: this.perPixel, tilePixels: this.tilePixels }))
    this.status[t] = READY
  }

  /** A tile whose file could not be read counts as flat, as its patch is never drawn. */
  failed(tr: number, tc: number): void {
    this.status[tr * this.grid + tc] = FAILED
  }

  /** True when every tile in the 3 by 3 block round (tr, tc) is known. */
  readyAround(tr: number, tc: number): boolean {
    for (let r = tr - 1; r <= tr + 1; r++) {
      for (let c = tc - 1; c <= tc + 1; c++) {
        if (r < 0 || c < 0 || r >= this.grid || c >= this.grid) continue
        if (this.status[r * this.grid + c] === PENDING) return false
      }
    }
    return true
  }

  at(x: number, z: number): number {
    const px = this.field.pixelX(x)
    const pz = this.field.pixelZ(z)
    const tp = this.tilePixels
    const tc = Math.floor(px / tp)
    const tr = Math.floor(pz / tp)
    if (tc < 0 || tr < 0 || tc >= this.grid || tr >= this.grid) return 0
    const t = tr * this.grid + tc
    const status = this.status[t]!
    if (status === PENDING) return NaN
    if (status !== READY) return 0
    const relief = this.relief.get(t)!
    const n = this.perPixel
    const samples = tp * n + 1
    const u = (px - tc * tp) * n
    const v = (pz - tr * tp) * n
    const a = Math.min(Math.floor(u), samples - 2)
    const b = Math.min(Math.floor(v), samples - 2)
    const fu = u - a
    const fv = v - b
    const o = b * samples + a
    const top = relief[o]! + (relief[o + 1]! - relief[o]!) * fu
    const bottom = relief[o + samples]! + (relief[o + samples + 1]! - relief[o + samples]!) * fu
    return top + (bottom - top) * fv
  }
}
