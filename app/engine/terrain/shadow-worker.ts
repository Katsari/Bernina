/**
 * Bakes whole mountain shadow maps off the main thread.
 * Message in:  { id, grid: ShadowGrid, sun }   the grid is a copy the worker keeps
 * Message out: { id, data }   `data` is the map, one byte per texel, transferred
 */
import { bakeShadowRows, type ShadowGrid, type SunDirection } from './mountain-shadow'

interface WorkerScope {
  onmessage: ((event: MessageEvent<{ id: number; grid: ShadowGrid; sun: SunDirection }>) => void) | null
  postMessage(message: unknown, transfer: Transferable[]): void
}

const scope = self as unknown as WorkerScope

scope.onmessage = (event) => {
  const { id, grid, sun } = event.data
  const data = new Uint8Array(grid.size * grid.size)
  bakeShadowRows(grid, sun, 0, grid.size, data)
  scope.postMessage({ id, data }, [data.buffer])
}
