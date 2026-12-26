/** Where whole mountain shadow maps are baked: a Web Worker in the game (`shadow-worker-source.ts`), the calling thread in Node tests. */
import { bakeShadowRows, type ShadowGrid, type SunDirection } from './mountain-shadow'

export interface ShadowBakeSource {
  /** The map for `sun`, one byte per texel, 0 lit to 255 shadowed. `grid` is copied or read before the promise settles. */
  bake(grid: ShadowGrid, sun: SunDirection): Promise<Uint8Array>
  dispose(): void
}

export class LocalShadowSource implements ShadowBakeSource {
  bake(grid: ShadowGrid, sun: SunDirection): Promise<Uint8Array> {
    const data = new Uint8Array(grid.size * grid.size)
    bakeShadowRows(grid, sun, 0, grid.size, data)
    return Promise.resolve(data)
  }

  dispose(): void {}
}
