import {
  BufferAttribute,
  BufferGeometry,
  Frustum,
  Group,
  Matrix4,
  Mesh,
  Sphere,
  Vector3,
  type Camera,
  type MeshToonMaterial,
} from 'three'
import { createToonMaterial, TERRAIN_ATTRIBUTE } from '../materials'
import { TERRAIN_ITEM_SIZE } from '../../engine/terrain/attributes'
import { palette } from '../../engine/palette'
import { CHUNK_PIXELS, SNOWLINE, type ChunkArrays, type TerrainLayers } from '../../engine/terrain/chunk-build'
import type { Heightfield } from '../../engine/terrain/heightfield'
import { createDetailUniforms, installDetail, type DetailUniforms } from './detail'
import type { ChunkBuilder } from '../../engine/terrain/builder'

export { CHUNK_PIXELS, SNOWLINE, type TerrainLayers }

/**
 * Distance to a chunk's box below which each level is used, in metres, for a
 * chunk of average steepness. The quarter level reaches further than the
 * pixel-size rule gives, because an eighth (160 m facets) reads as blocky
 * steps on every ridge within 15 km.
 */
const LOD_DISTANCES = [1800, 5000, 16000] as const
/** Mean slope at which `LOD_DISTANCES` apply as written: a valley floor looks the same at any level, a rock face does not. */
const RELIEF_REFERENCE = 0.55
const RELIEF_MIN = 0.7
const RELIEF_MAX = 1.35
const RELIEF_STRIDE = 4
const HYSTERESIS = 1.12
/**
 * Phones shorten the full and half levels. A phone screen has about 0.6 of a
 * desktop's pixel rows, so a facet at 0.6 of the distance is as small on
 * screen. The quarter level keeps its reach for the ridge lines.
 */
const PHONE_LOD_REACH = [0.6, 0.6, 1] as const
/** Jobs in flight at once. Few, so the queue stays in nearest-first order as the camera moves. */
const MAX_IN_FLIGHT = 2

interface Chunk {
  cx: number
  cy: number
  mesh: Mesh
  lod: number
  wanted: number
  /** Bumped when the heights or masks under the chunk change; older results are dropped. */
  version: number
  drawnVersion: number
  pending: boolean
  geometries: (BufferGeometry | null)[]
  min: Vector3
  max: Vector3
  relief: number
}

interface Finished {
  chunk: Chunk
  lod: number
  version: number
  arrays: ChunkArrays
}

export function toGeometry(arrays: ChunkArrays): BufferGeometry {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(arrays.position, 3))
  geometry.setAttribute('normal', new BufferAttribute(arrays.normal, 3, true))
  geometry.setAttribute('color', new BufferAttribute(arrays.color, 3, true))
  geometry.setAttribute(TERRAIN_ATTRIBUTE, new BufferAttribute(arrays.terrain, TERRAIN_ITEM_SIZE, true))
  geometry.computeBoundingSphere()
  return geometry
}

/**
 * `update` runs on the 5 Hz world timer and sends jobs nearest first;
 * `frame` turns at most one finished job into a mesh per frame. Until its
 * new geometry arrives a chunk keeps the old one, and the skirts cover the
 * mismatch.
 */
export class Terrain {
  readonly group = new Group()
  readonly material: MeshToonMaterial
  /** The swissALTI3D patches' material, made here so it compiles with the first frame. */
  readonly detailMaterial: MeshToonMaterial
  readonly detailUniforms: DetailUniforms
  private readonly chunks: Chunk[] = []
  private lodReach: readonly number[] = [1, 1, 1]
  private readonly finished: Finished[] = []
  private inFlight = 0
  private readonly frustum = new Frustum()
  private readonly projection = new Matrix4()
  private readonly sphere = new Sphere()
  private readonly grid: number
  onLevel: ((x0: number, z0: number, x1: number, z1: number) => void) | null = null

  constructor(
    private readonly field: Heightfield,
    private readonly builder: ChunkBuilder,
  ) {
    this.group.name = 'terrain'
    const options = {
      vertexColors: true,
      noise: 0.035,
      name: 'terrain',
      terrain: { snowline: SNOWLINE, snowColor: palette.snow },
    }
    this.material = createToonMaterial(options)
    this.detailMaterial = createToonMaterial({ ...options, name: 'terrain-detail' })
    this.detailUniforms = createDetailUniforms(field)
    installDetail(this.material, this.detailUniforms, true)
    installDetail(this.detailMaterial, this.detailUniforms, false, this.material)
    this.grid = field.size / CHUNK_PIXELS
    for (let cy = 0; cy < this.grid; cy++) {
      for (let cx = 0; cx < this.grid; cx++) {
        const min = new Vector3()
        const max = new Vector3()
        const mesh = new Mesh(undefined, this.material)
        mesh.name = `terrain-${cx}-${cy}`
        mesh.matrixAutoUpdate = false
        this.group.add(mesh)
        const chunk: Chunk = {
          cx, cy, mesh, lod: -1, wanted: 3, version: 0, drawnVersion: -1, pending: false,
          geometries: [null, null, null, null], min, max, relief: 1,
        }
        this.measure(chunk)
        mesh.position.set((min.x + max.x) / 2, 0, (min.z + max.z) / 2)
        mesh.updateMatrix()
        this.chunks.push(chunk)
      }
    }
  }

  private measure(chunk: Chunk): void {
    const field = this.field
    const iLast = Math.min((chunk.cx + 1) * CHUNK_PIXELS, field.size - 1)
    const jLast = Math.min((chunk.cy + 1) * CHUNK_PIXELS, field.size - 1)
    let low = Infinity
    let high = -Infinity
    let slope = 0
    let samples = 0
    const run = RELIEF_STRIDE * field.metresPerPixel
    for (let j = chunk.cy * CHUNK_PIXELS; j <= jLast; j++) {
      const sampled = (j - chunk.cy * CHUNK_PIXELS) % RELIEF_STRIDE === 0
      for (let i = chunk.cx * CHUNK_PIXELS; i <= iLast; i++) {
        const h = field.at(i, j)
        if (h < low) low = h
        if (h > high) high = h
        if (sampled && (i - chunk.cx * CHUNK_PIXELS) % RELIEF_STRIDE === 0) {
          slope += Math.hypot(field.at(i + RELIEF_STRIDE, j) - h, field.at(i, j + RELIEF_STRIDE) - h) / run
          samples++
        }
      }
    }
    const relief = slope / Math.max(samples, 1) / RELIEF_REFERENCE
    chunk.relief = relief < RELIEF_MIN ? RELIEF_MIN : relief > RELIEF_MAX ? RELIEF_MAX : relief
    chunk.min.set(field.worldX(chunk.cx * CHUNK_PIXELS), low, field.worldZ(chunk.cy * CHUNK_PIXELS))
    chunk.max.set(field.worldX(iLast), high, field.worldZ(jLast))
  }

  setMobile(mobile: boolean): void {
    this.lodReach = mobile ? PHONE_LOD_REACH : [1, 1, 1]
  }

  private levelDrawn(chunk: Chunk): void {
    const pad = 2 * this.field.metresPerPixel
    this.onLevel?.(chunk.min.x - pad, chunk.min.z - pad, chunk.max.x + pad, chunk.max.z + pad)
  }

  private distance(chunk: Chunk, point: Vector3): number {
    const dx = Math.max(chunk.min.x - point.x, 0, point.x - chunk.max.x)
    const dy = Math.max(chunk.min.y - point.y, 0, point.y - chunk.max.y)
    const dz = Math.max(chunk.min.z - point.z, 0, point.z - chunk.max.z)
    return Math.sqrt(dx * dx + dy * dy + dz * dz)
  }

  private chooseLevels(camera: Vector3): void {
    for (const chunk of this.chunks) {
      const d = this.distance(chunk, camera)
      let wanted = 3
      for (let lod = 0; lod < LOD_DISTANCES.length; lod++) {
        const limit = LOD_DISTANCES[lod]! * this.lodReach[lod]! * chunk.relief * (chunk.lod >= 0 && chunk.lod <= lod ? HYSTERESIS : 1)
        if (d < limit) {
          wanted = lod
          break
        }
      }
      chunk.wanted = wanted
    }
  }

  private needsJob(chunk: Chunk): boolean {
    if (chunk.pending) return false
    if (chunk.drawnVersion !== chunk.version) return true
    return chunk.lod !== chunk.wanted
  }

  private send(chunk: Chunk): Promise<void> {
    const lod = chunk.wanted
    const version = chunk.version
    chunk.pending = true
    this.inFlight++
    return this.builder
      .build({ cx: chunk.cx, cy: chunk.cy, lod, centreX: chunk.mesh.position.x, centreZ: chunk.mesh.position.z })
      .then((arrays) => {
        this.finished.push({ chunk, lod, version, arrays })
      })
      .finally(() => {
        chunk.pending = false
        this.inFlight--
      })
  }

  private apply(done: Finished): void {
    const chunk = done.chunk
    if (done.version !== chunk.version) return
    const cached = chunk.drawnVersion === done.version ? chunk.geometries[done.lod] : null
    const geometry = cached ?? toGeometry(done.arrays)
    if (chunk.drawnVersion !== done.version) {
      for (let l = 0; l < chunk.geometries.length; l++) {
        const old = chunk.geometries[l]
        if (old && old !== chunk.mesh.geometry) old.dispose()
        chunk.geometries[l] = null
      }
    }
    const previous = chunk.mesh.geometry
    chunk.geometries[done.lod] = geometry
    chunk.mesh.geometry = geometry
    const previousLod = chunk.lod
    chunk.lod = done.lod
    chunk.drawnVersion = done.version
    this.levelDrawn(chunk)
    // Fine levels are large, so one that is no longer drawn is freed. The two
    // coarse ones are small and are kept to make a return trip instant.
    if (previous !== geometry && !chunk.geometries.includes(previous)) previous.dispose()
    if (previousLod >= 0 && previousLod < 2 && previousLod !== done.lod) {
      chunk.geometries[previousLod]?.dispose()
      chunk.geometries[previousLod] = null
    }
  }

  /** Builds every chunk synchronously; the first frame waits on this. */
  async prepare(camera: Vector3): Promise<void> {
    this.chooseLevels(camera)
    await Promise.all(this.chunks.filter((chunk) => this.needsJob(chunk)).map((chunk) => this.send(chunk)))
    while (this.finished.length > 0) this.apply(this.finished.shift()!)
  }

  update(camera: Vector3): void {
    this.chooseLevels(camera)
    for (const chunk of this.chunks) {
      if (chunk.pending || chunk.drawnVersion !== chunk.version || chunk.lod === chunk.wanted) continue
      const cached = chunk.geometries[chunk.wanted]
      if (cached) {
        const previousLod = chunk.lod
        chunk.mesh.geometry = cached
        chunk.lod = chunk.wanted
        this.levelDrawn(chunk)
        if (previousLod >= 0 && previousLod < 2) {
          chunk.geometries[previousLod]?.dispose()
          chunk.geometries[previousLod] = null
        }
      }
    }
    while (this.inFlight < MAX_IN_FLIGHT) {
      let best: Chunk | null = null
      let bestDistance = Infinity
      for (const chunk of this.chunks) {
        if (!this.needsJob(chunk)) continue
        // A chunk at the wrong level beats one that is only out of date.
        const d = this.distance(chunk, camera) + (chunk.lod === chunk.wanted ? 1e6 : 0)
        if (d < bestDistance) {
          bestDistance = d
          best = chunk
        }
      }
      if (!best) break
      void this.send(best)
    }
  }

  frame(): boolean {
    const done = this.finished.shift()
    if (!done) return false
    this.apply(done)
    return true
  }

  tileChanged(r: number, c: number): void {
    for (let cy = r - 1; cy <= r + 1; cy++) {
      for (let cx = c - 1; cx <= c + 1; cx++) {
        if (cx < 0 || cy < 0 || cx >= this.grid || cy >= this.grid) continue
        const chunk = this.chunks[cy * this.grid + cx]!
        chunk.version++
        this.measure(chunk)
      }
    }
  }

  lodAt(x: number, z: number): number {
    const cx = Math.floor(this.field.pixelX(x) / CHUNK_PIXELS + 0.5 / CHUNK_PIXELS)
    const cy = Math.floor(this.field.pixelZ(z) / CHUNK_PIXELS + 0.5 / CHUNK_PIXELS)
    if (cx < 0 || cy < 0 || cx >= this.grid || cy >= this.grid) return -1
    return this.chunks[cy * this.grid + cx]!.lod
  }

  versionOf(r: number, c: number): number {
    return this.chunks[r * this.grid + c]!.version
  }

  isDrawn(r: number, c: number, version: number): boolean {
    return this.chunks[r * this.grid + c]!.drawnVersion >= version
  }

  remeasure(r: number, c: number): void {
    for (let cy = r - 1; cy <= r + 1; cy++) {
      for (let cx = c - 1; cx <= c + 1; cx++) {
        if (cx < 0 || cy < 0 || cx >= this.grid || cy >= this.grid) continue
        this.measure(this.chunks[cy * this.grid + cx]!)
      }
    }
  }

  allChanged(): void {
    for (const chunk of this.chunks) chunk.version++
  }

  pendingCount(): number {
    return this.chunks.filter((chunk) => chunk.pending || this.needsJob(chunk)).length
  }

  countInView(camera: Camera): number {
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.projection)
    let count = 0
    for (const chunk of this.chunks) {
      const geometry = chunk.mesh.geometry
      if (!geometry.boundingSphere) continue
      this.sphere.copy(geometry.boundingSphere)
      this.sphere.center.add(chunk.mesh.position)
      if (this.frustum.intersectsSphere(this.sphere)) count++
    }
    return count
  }

  chunkGeometry(cx: number, cy: number): BufferGeometry {
    return this.chunks[cy * this.grid + cx]!.mesh.geometry
  }

  chunkCentre(cx: number, cy: number): Vector3 {
    return this.chunks[cy * this.grid + cx]!.mesh.position
  }

  levels(): number[] {
    return this.chunks.map((chunk) => chunk.lod)
  }

  dispose(): void {
    for (const chunk of this.chunks) {
      for (const geometry of chunk.geometries) geometry?.dispose()
      chunk.mesh.geometry.dispose()
    }
    this.builder.dispose()
    this.material.dispose()
    this.detailMaterial.dispose()
    this.detailUniforms.uDetailMask.value.dispose()
    this.group.removeFromParent()
  }
}
