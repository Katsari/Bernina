/**
 * The contract between the terrain streamers and whatever builds their
 * arrays: the terrain worker, or `LocalChunkBuilder` on the calling thread.
 * No three.js, so the worker and Node tests can import it.
 */
import { buildChunkArrays, CHUNK_PIXELS, GroundPainter, LOD_STEPS, type ChunkArrays, type TerrainLayers } from './chunk-build'
import type { Heightfield } from './heightfield'
import { buildDetailArrays, decodeDetailTile, lowerUnder, tileRelief, DETAIL_STEPS, type DetailArrays, type DetailEncoding } from './detail-build'
import { FITTED_STEPS, levelHeights, RibbonIndex, type RibbonPoints } from './ribbons'

export interface ChunkJob {
  cx: number
  cy: number
  lod: number
  centreX: number
  centreZ: number
}

export interface DetailJob {
  tr: number
  tc: number
  level: number
  perPixel: number
  tilePixels: number
  centreX: number
  centreZ: number
  /** Points the patch's ground stays under, where rivers and streams are cut into it (`lowerUnder`); none when absent. */
  channel?: Float32Array
}

export interface ChunkBuilder {
  build(job: ChunkJob): Promise<ChunkArrays>
  /** More points on roads, streets and track the levels up to `coarsest` pixels per quad stay under; the caller marks their chunks out of date. The array may be transferred. */
  ribbons(points: RibbonPoints, coarsest: number): void
  /** Pixels the corridor and shores shaped, 1 per pixel. The array may be transferred. */
  detailShape(shaped: Uint8Array): void
  detailData(t: number, buffer: ArrayBuffer, encoding: DetailEncoding, samples: number): void
  buildDetail(job: DetailJob): Promise<DetailArrays>
  /** `source` holds the heights when staged tiles reach the builder before the main heightfield. */
  heightsChanged(i0: number, j0: number, i1: number, j1: number, source?: Heightfield): void
  maskChanged(name: keyof TerrainLayers): void
  dispose(): void
}

/** Runs on the calling thread; the reference the worker must match. */
export class LocalChunkBuilder implements ChunkBuilder {
  private readonly painter: GroundPainter
  private readonly ribbonIndex: RibbonIndex

  constructor(
    private readonly field: Heightfield,
    layers: TerrainLayers,
    sun: { x: number; y: number; z: number },
  ) {
    this.painter = new GroundPainter(field, layers, sun)
    this.ribbonIndex = new RibbonIndex(field, CHUNK_PIXELS)
  }

  build(job: ChunkJob): Promise<ChunkArrays> {
    return Promise.resolve(buildChunk(this.field, this.painter, this.ribbonIndex, job))
  }

  ribbons(points: RibbonPoints, coarsest: number): void {
    this.ribbonIndex.add(points, coarsest)
  }

  private shaped: Uint8Array | null = null
  private readonly detail = new Map<number, Promise<Float32Array>>()

  detailShape(shaped: Uint8Array): void {
    this.shaped = shaped
  }

  detailData(t: number, buffer: ArrayBuffer, encoding: DetailEncoding, samples: number): void {
    if (!this.detail.has(t)) this.detail.set(t, decodeDetailTile(buffer, encoding, samples))
  }

  async buildDetail(job: DetailJob): Promise<DetailArrays> {
    const stored = this.detail.get(job.tr * this.detailGrid(job) + job.tc)
    if (!stored) throw new Error(`detail tile r${job.tr}c${job.tc} was never handed over`)
    const relief = tileRelief(await stored, this.shaped, this.field.size, job)
    if (job.channel) lowerUnder(this.field, relief, job, DETAIL_STEPS[job.level]!, job.channel)
    return buildDetailArrays(this.field, this.painter, relief, job, DETAIL_STEPS[job.level]!, { x: job.centreX, z: job.centreZ })
  }

  private detailGrid(job: DetailJob): number {
    return this.field.size / job.tilePixels
  }

  heightsChanged(): void {}
  maskChanged(): void {}
  dispose(): void {}
}

/** A chunk at its level, lowered under the ribbons where that level is fitted. */
export function buildChunk(field: Heightfield, painter: GroundPainter, ribbons: RibbonIndex, job: ChunkJob): ChunkArrays {
  const step = LOD_STEPS[job.lod]!
  const level = FITTED_STEPS.includes(step) ? levelHeights(field, ribbons, job.cx, job.cy, step, CHUNK_PIXELS) : null
  return buildChunkArrays(field, painter, job.cx, job.cy, step, { x: job.centreX, z: job.centreZ }, level)
}
