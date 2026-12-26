/**
 * `sampleHeight` adds the relief of drawn tiles, faded toward undrawn ones,
 * and the patch shader applies the same fade to the same numbers, so a
 * height query lands on the drawn surface. The fade depends only on world
 * position and the active set, so neighbouring patches agree on it.
 */

/** `public/data/detail/index.json`, written by `scripts/detail.py`. */
export interface DetailIndex {
  source: string
  attribution: string
  licence: string
  tilePixels: number
  perPixel: number
  samples: number
  grid: number
  spacingMetres: number
  encoding: { bits: number; scale: number; offset: number }
  tiles: [number, number][]
}

export const DETAIL_INDEX_PATH = '/data/detail/index.json'

export function detailTilePath(r: number, c: number): string {
  return `/data/detail/r${r}c${c}.png`
}

/** Metres. Two coarse pixels: gentle for a relief of a few metres, short against a 649 m tile. */
export const FADE_METRES = 40

export function fadeWeight(d: number, edge: number): number {
  if (d <= 0) return 0
  if (d >= edge) return 1
  const t = d / edge
  return t * t * (3 - 2 * t)
}

export class DetailField {
  readonly grid: number
  readonly tilePixels: number
  readonly perPixel: number
  readonly samples: number
  readonly fadePixels: number
  readonly active: Uint8Array
  count = 0
  private readonly relief: (Float32Array | null)[]
  /** Per tile, the sample step its patch is drawn at: 1 every sample, 2 every other. */
  private readonly step: Uint8Array
  /** Per tile, 1 when a tile in its 3 by 3 block is not active, so the fade has to be computed. */
  private readonly nearEdge: Uint8Array
  /** Where `sample` leaves its result: a returned double would be boxed when the call is not inlined. */
  readonly out = new Float64Array(1)

  constructor(grid: number, tilePixels: number, perPixel: number, metresPerPixel: number) {
    this.grid = grid
    this.tilePixels = tilePixels
    this.perPixel = perPixel
    this.samples = tilePixels * perPixel + 1
    this.fadePixels = FADE_METRES / metresPerPixel
    this.active = new Uint8Array(grid * grid)
    this.nearEdge = new Uint8Array(grid * grid)
    this.relief = new Array<Float32Array | null>(grid * grid).fill(null)
    this.step = new Uint8Array(grid * grid).fill(1)
  }

  /** `step` is the sample step the patch is drawn at, so heights are read off the triangles it draws. */
  set(t: number, relief: Float32Array | null, step = 1): void {
    const was = this.active[t]!
    this.relief[t] = relief
    this.step[t] = step
    this.active[t] = relief ? 1 : 0
    this.count += (relief ? 1 : 0) - was
    const g = this.grid
    const r = Math.floor(t / g)
    const c = t % g
    for (let rr = r - 1; rr <= r + 1; rr++) {
      for (let cc = c - 1; cc <= c + 1; cc++) {
        if (rr >= 0 && cc >= 0 && rr < g && cc < g) this.nearEdge[rr * g + cc] = this.blockHasGap(rr, cc) ? 1 : 0
      }
    }
  }

  private blockHasGap(r: number, c: number): boolean {
    const g = this.grid
    for (let rr = r - 1; rr <= r + 1; rr++) {
      for (let cc = c - 1; cc <= c + 1; cc++) {
        if (rr < 0 || cc < 0 || rr >= g || cc >= g || !this.active[rr * g + cc]) return true
      }
    }
    return false
  }

  /** True where a patch is drawn over heightmap pixel coordinate (px, pz). */
  covers(px: number, pz: number): boolean {
    const tc = Math.floor(px / this.tilePixels)
    const tr = Math.floor(pz / this.tilePixels)
    return tc >= 0 && tr >= 0 && tc < this.grid && tr < this.grid && this.active[tr * this.grid + tc] === 1
  }

  /** 0 to 1 at heightmap pixel coordinate (px, pz): 0 off any drawn patch, easing to 1 inside one as `fadeAt` does. */
  weightAt(px: number, pz: number): number {
    const tc = Math.floor(px / this.tilePixels)
    const tr = Math.floor(pz / this.tilePixels)
    if (tc < 0 || tr < 0 || tc >= this.grid || tr >= this.grid) return 0
    return this.fadeAt(px, pz, tr, tc)
  }

  reliefOf(t: number): Float32Array | null {
    return this.relief[t]!
  }

  /**
   * The edge fade at heightmap pixel coordinate (px, pz): 0 on the border of
   * any tile that is not drawn, 1 from `FADE_METRES` inside. `tr`, `tc` is
   * any tile the point lies in or on.
   */
  fadeAt(px: number, pz: number, tr: number, tc: number): number {
    const g = this.grid
    const tp = this.tilePixels
    let best = Infinity
    for (let rr = tr - 1; rr <= tr + 1; rr++) {
      for (let cc = tc - 1; cc <= tc + 1; cc++) {
        if (rr >= 0 && cc >= 0 && rr < g && cc < g && this.active[rr * g + cc]) continue
        const x0 = cc * tp
        const z0 = rr * tp
        const dx = Math.max(x0 - px, 0, px - x0 - tp)
        const dz = Math.max(z0 - pz, 0, pz - z0 - tp)
        const d = Math.sqrt(dx * dx + dz * dz)
        if (d < best) best = d
      }
    }
    return fadeWeight(best, this.fadePixels)
  }

  /**
   * Relief at heightmap pixel (px, pz) in coarse quad (i, j) with diagonal `m`
   * (1 for main), written to `out[0]`. The samples split on the quad's own
   * diagonal, so this interpolation is exactly the drawn patch.
   */
  sample(px: number, pz: number, i: number, j: number, m: number): void {
    const tp = this.tilePixels
    const tc = (i / tp) | 0
    const tr = (j / tp) | 0
    const t = tr * this.grid + tc
    const relief = this.relief[t]
    if (!relief) {
      this.out[0] = 0
      return
    }
    const per = this.perPixel
    const st = this.step[t]!
    const n = per / st
    const s = this.samples
    let u = (px - i) * n
    let v = (pz - j) * n
    let a = u | 0
    let b = v | 0
    if (a > n - 1) a = n - 1
    if (b > n - 1) b = n - 1
    u -= a
    v -= b
    const sa = (i - tc * tp) * per + a * st
    const sb = (j - tr * tp) * per + b * st
    const o = sb * s + sa
    // Mirrored in x for the main diagonal, as `Heightfield.sampleHeight` does.
    const left = o + m * st
    const right = o + (1 - m) * st
    const down = s * st
    if (m === 1) u = 1 - u
    let fl = 1
    let fr = 1
    let fl1 = 1
    let fr1 = 1
    if (this.nearEdge[t]) {
      // The shader fades each vertex, and the triangle interpolates the
      // faded values, so the fade is taken at the corners here too.
      const x0 = tc * tp
      const z0 = tr * tp
      const xl = x0 + (sa + m * st) / per
      const xr = x0 + (sa + (1 - m) * st) / per
      const zt = z0 + sb / per
      const zb = z0 + (sb + st) / per
      fl = this.fadeAt(xl, zt, tr, tc)
      fr = this.fadeAt(xr, zt, tr, tc)
      fl1 = this.fadeAt(xl, zb, tr, tc)
      fr1 = this.fadeAt(xr, zb, tr, tc)
    }
    const pl = relief[left]! * fl
    const pr = relief[right]! * fr
    const ql = relief[left + down]! * fl1
    if (u + v <= 1) {
      this.out[0] = pl + (pr - pl) * u + (ql - pl) * v
    } else {
      const qr = relief[right + down]! * fr1
      this.out[0] = qr + (ql - qr) * (1 - u) + (pr - qr) * (1 - v)
    }
  }
}
