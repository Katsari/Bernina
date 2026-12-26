import type { Png16 } from '../data/png16'
import type { ChunkArrays } from './chunk-build'
import type { ChunkBuilder, ChunkJob, DetailJob } from './builder'
import type { TerrainLayers } from './chunk-build'
import type { DetailArrays, DetailEncoding } from './detail-build'
import type { Heightfield } from './heightfield'
import { Mask } from './masks'
import type { RibbonPoints } from './ribbons'
import type { ShellArrays, ShellBuilder, ShellSquare } from '../foliage/canopy-shell'

/** The terrain worker, which can be started before its heights exist so its script loads meanwhile. */
export function createChunkWorker(): Worker {
  return new Worker(new URL('./chunk-worker.ts', import.meta.url), { type: 'module' })
}

export class WorkerChunkBuilder implements ChunkBuilder, ShellBuilder {
  private readonly worker: Worker
  private readonly waiting = new Map<number, (arrays: ChunkArrays) => void>()
  private nextId = 1
  private readonly rasterised = new Map<keyof TerrainLayers, (mask: Mask) => void>()
  private readonly farWaiting = new Map<number, (arrays: ChunkArrays) => void>()
  private farSent = false
  private readonly detailWaiting = new Map<number, (arrays: DetailArrays) => void>()
  private readonly shellWaiting = new Map<number, (arrays: ShellArrays | null) => void>()

  constructor(
    private readonly field: Heightfield,
    private readonly layers: TerrainLayers,
    sun: { x: number; y: number; z: number },
    worker: Worker = createChunkWorker(),
    /** Smooth normals on rock, scree and ice too; see `GroundPainter`. */
    smoothShading = false,
  ) {
    this.worker = worker
    this.worker.onmessage = (event: MessageEvent) => {
      if (event.data.type === 'rasterised') {
        const resolve = this.rasterised.get(event.data.layer)
        this.rasterised.delete(event.data.layer)
        resolve?.(new Mask(this.field.size, this.field.metresPerPixel, event.data.data))
        return
      }
      if (event.data.type === 'detail') {
        const { id, position, normal, color, terrain, relief, grid } = event.data
        const resolve = this.detailWaiting.get(id)
        this.detailWaiting.delete(id)
        resolve?.({ position, normal, color, terrain, relief, grid })
        return
      }
      if (event.data.type === 'shell') {
        const resolve = this.shellWaiting.get(event.data.id)
        this.shellWaiting.delete(event.data.id)
        resolve?.(event.data.arrays as ShellArrays | null)
        return
      }
      if (event.data.type === 'far') {
        const { id, position, normal, color, terrain } = event.data
        const resolve = this.farWaiting.get(id)
        this.farWaiting.delete(id)
        resolve?.({ position, normal, color, terrain })
        return
      }
      const { id, position, normal, color, terrain } = event.data
      const resolve = this.waiting.get(id)
      this.waiting.delete(id)
      resolve?.({ position, normal, color, terrain })
    }
    // Copies, not transfers: the main thread keeps its own heights for
    // `sampleHeight` and its own masks for later layers.
    this.worker.postMessage({
      type: 'init',
      size: field.size,
      metresPerPixel: field.metresPerPixel,
      heights: field.heights.slice(),
      forest: layers.forest.data.slice(),
      glacier: layers.glacier.data.slice(),
      sun: { x: sun.x, y: sun.y, z: sun.z },
      smoothShading,
    })
  }

  build(job: ChunkJob): Promise<ChunkArrays> {
    const id = this.nextId++
    return new Promise((resolve) => {
      this.waiting.set(id, resolve)
      this.worker.postMessage({ type: 'build', id, ...job })
    })
  }

  heightsChanged(i0: number, j0: number, i1: number, j1: number, source: Heightfield = this.field): void {
    const width = i1 - i0
    const rows = j1 - j0
    const data = new Float32Array(width * rows)
    for (let r = 0; r < rows; r++) {
      const start = (j0 + r) * source.size + i0
      data.set(source.heights.subarray(start, start + width), r * width)
    }
    this.worker.postMessage({ type: 'heights', i0, j0, width, data }, [data.buffer])
  }

  rasteriseForest(buffer: ArrayBuffer): Promise<Mask> {
    return this.rasterise('forest', buffer)
  }

  /** Rasterises a packed polygon file into the worker's layer, which it paints with from then on, and returns a copy. */
  rasterise(layer: keyof TerrainLayers, buffer: ArrayBuffer): Promise<Mask> {
    return new Promise((resolve) => {
      this.rasterised.set(layer, resolve)
      // A copy is sent, because the caller's buffer may still be read.
      const copy = buffer.slice(0)
      this.worker.postMessage({ type: 'rasterise', layer, buffer: copy }, [copy])
    })
  }

  /** The caller marks the chunks out of date. */
  setSun(sun: { x: number; y: number; z: number }): void {
    this.worker.postMessage({ type: 'sun', sun: { x: sun.x, y: sun.y, z: sun.z } })
  }

  buildFar(png: Png16, half: number, elevationOffset: number, fog: number): Promise<ChunkArrays> {
    const id = this.nextId++
    const first = !this.farSent
    this.farSent = true
    return new Promise((resolve) => {
      this.farWaiting.set(id, resolve)
      this.worker.postMessage({ type: 'far', id, png: first ? png : undefined, half, elevationOffset, fog })
    })
  }

  ribbons(points: RibbonPoints, coarsest: number): void {
    this.worker.postMessage({ type: 'ribbons', data: points, coarsest }, [points.buffer])
  }

  detailShape(shaped: Uint8Array): void {
    this.worker.postMessage({ type: 'detail-shape', data: shaped }, [shaped.buffer])
  }

  detailData(t: number, buffer: ArrayBuffer, encoding: DetailEncoding, samples: number): void {
    this.worker.postMessage(
      { type: 'detail-data', t, buffer, encoding: { scale: encoding.scale, offset: encoding.offset }, samples },
      [buffer],
    )
  }

  buildDetail(job: DetailJob): Promise<DetailArrays> {
    const id = this.nextId++
    return new Promise((resolve) => {
      this.detailWaiting.set(id, resolve)
      this.worker.postMessage({ type: 'detail', id, ...job })
    })
  }

  buildShell(square: ShellSquare): Promise<ShellArrays | null> {
    const id = this.nextId++
    return new Promise((resolve) => {
      this.shellWaiting.set(id, resolve)
      this.worker.postMessage({ type: 'shell', id, level: square.level, i: square.i, j: square.j })
    })
  }

  maskChanged(name: keyof TerrainLayers): void {
    this.worker.postMessage({ type: 'mask', name, data: this.layers[name].data.slice() })
  }

  dispose(): void {
    this.worker.terminate()
    this.waiting.clear()
    this.farWaiting.clear()
    this.detailWaiting.clear()
    this.shellWaiting.clear()
  }
}
