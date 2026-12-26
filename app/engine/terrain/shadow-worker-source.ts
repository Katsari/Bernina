/** Bakes mountain shadow maps in `shadow-worker.ts`, one whole map per message. */
import type { ShadowGrid, SunDirection } from './mountain-shadow'
import type { ShadowBakeSource } from './shadow-bake'

export class WorkerShadowSource implements ShadowBakeSource {
  private readonly worker = new Worker(new URL('./shadow-worker.ts', import.meta.url), { type: 'module' })
  private readonly waiting = new Map<number, (data: Uint8Array) => void>()
  private nextId = 1

  constructor() {
    this.worker.onmessage = (event: MessageEvent<{ id: number; data: Uint8Array }>) => {
      const resolve = this.waiting.get(event.data.id)
      this.waiting.delete(event.data.id)
      resolve?.(event.data.data)
    }
  }

  bake(grid: ShadowGrid, sun: SunDirection): Promise<Uint8Array> {
    const id = this.nextId++
    return new Promise((resolve) => {
      this.waiting.set(id, resolve)
      // Structured clone copies the grid, so the caller may go on changing it.
      this.worker.postMessage({ id, grid, sun: { x: sun.x, y: sun.y, z: sun.z } })
    })
  }

  dispose(): void {
    this.worker.terminate()
    this.waiting.clear()
  }
}
