import {
  BufferAttribute,
  BufferGeometry,
  Frustum,
  Matrix4,
  Mesh,
  Sphere,
  Vector3,
  type Camera,
  type Material,
} from 'three'
import { TERRAIN_ATTRIBUTE, TERRAIN_ITEM_SIZE } from '../../terrain/attributes'
import { CHUNK_PIXELS, type ChunkArrays, type TerrainLayers } from '../../terrain/chunk-build'
import type { Heightfield } from '../../terrain/heightfield'
import type { ChunkBuilder } from '../../terrain/builder'
import { SHADOW_CASTER_LAYER } from '../../lighting/sun'
import { staticGroup } from '../static-group'
import { fitBounds } from '../../bounds'

export { CHUNK_PIXELS, type TerrainLayers }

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
/**
 * Level a chunk's shadow caster is drawn at when the chunk itself is finer:
 * 40 m facets, a quarter of the full level's triangles in every cascade.
 * The shadow maps draw back faces, so only slopes turned from the sun cast
 * and the coarser surface does not shade the finer one drawn over it.
 */
export const CASTER_LOD = 1
/** Jobs in flight at once. Few, so the queue stays in nearest-first order as the camera moves. */
const MAX_IN_FLIGHT = 2
/** Jobs in flight under the loading screen, where the camera stands still and the worker should never wait for the next one. */
export const HURRY_IN_FLIGHT = 6

interface Chunk {
  cx: number
  cy: number
  mesh: Mesh
  /** Drawn only into the shadow maps; null when the chunk casts itself. */
  caster: Mesh | null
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
  fitBounds(geometry)
  return geometry
}

/**
 * Draw order of the ground among opaque objects. Ordinary objects draw at 0,
 * so plants, rocks, houses and trains fill the depth first and the costly
 * ground shading behind them fails the depth test before it runs. Detail
 * patches go before the chunks they sink, the far ring last; streets (1)
 * still draw over the ground.
 */
export const GROUND_DRAW_ORDER = { patches: 0.5, chunks: 0.6, far: 0.7 } as const

/**
 * The heightmap as a grid of chunks, each drawn at one of four levels.
 * `update` runs on the 5 Hz world timer and sends jobs nearest first;
 * `frame` turns at most one finished job into a mesh per frame. Until its
 * new geometry arrives a chunk keeps the old one, and the skirts cover the
 * mismatch.
 */
export class Terrain {
  readonly group = staticGroup()
  private readonly chunks: Chunk[] = []
  private lodReach: readonly number[] = [1, 1, 1]
  private readonly finished: Finished[] = []
  private inFlight = 0
  private readonly frustum = new Frustum()
  private readonly projection = new Matrix4()
  private readonly sphere = new Sphere()
  private readonly grid: number
  constructor(
    private readonly field: Heightfield,
    private readonly builder: ChunkBuilder,
    /** Shared by every chunk; the caller made it and disposes it. */
    readonly material: Material,
    /** For the coarse shadow casters, or null for chunks that cast themselves. The caller made it and disposes it. */
    casterMaterial: Material | null = null,
  ) {
    this.group.name = 'terrain'
    this.grid = field.size / CHUNK_PIXELS
    for (let cy = 0; cy < this.grid; cy++) {
      for (let cx = 0; cx < this.grid; cx++) {
        const min = new Vector3()
        const max = new Vector3()
        const mesh = new Mesh(undefined, this.material)
        mesh.castShadow = casterMaterial === null
        mesh.receiveShadow = true
        mesh.renderOrder = GROUND_DRAW_ORDER.chunks
        // Hidden until its first geometry: an empty geometry has no position for the renderer to draw.
        mesh.visible = false
        mesh.name = `terrain-${cx}-${cy}`
        mesh.matrixAutoUpdate = false
        this.group.add(mesh)
        let caster: Mesh | null = null
        if (casterMaterial) {
          caster = new Mesh(undefined, casterMaterial)
          caster.layers.set(SHADOW_CASTER_LAYER)
          caster.castShadow = true
          caster.visible = false
          caster.name = `terrain-caster-${cx}-${cy}`
          caster.matrixAutoUpdate = false
          this.group.add(caster)
        }
        const chunk: Chunk = {
          cx, cy, mesh, caster, lod: -1, wanted: 3, version: 0, drawnVersion: -1, pending: false,
          geometries: [null, null, null, null], min, max, relief: 1,
        }
        this.measure(chunk)
        mesh.position.set((min.x + max.x) / 2, 0, (min.z + max.z) / 2)
        mesh.updateMatrix()
        caster?.position.copy(mesh.position)
        caster?.updateMatrix()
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

  /** The level to build next for `chunk`, or -1 when it has what it needs. */
  private jobLevel(chunk: Chunk): number {
    if (chunk.pending) return -1
    if (chunk.drawnVersion !== chunk.version || chunk.lod !== chunk.wanted) return chunk.wanted
    if (chunk.caster && chunk.lod < CASTER_LOD && !chunk.geometries[CASTER_LOD]) return CASTER_LOD
    return -1
  }

  private needsJob(chunk: Chunk): boolean {
    return this.jobLevel(chunk) >= 0
  }

  /** Frees `geometry` unless the chunk, its caster or its level cache still holds it. */
  private release(chunk: Chunk, geometry: BufferGeometry | null | undefined): void {
    if (!geometry || geometry === chunk.mesh.geometry || geometry === chunk.caster?.geometry || chunk.geometries.includes(geometry)) return
    geometry.dispose()
  }

  /** Points the caster at the chunk's own geometry, or at its caster level while the chunk is finer. */
  private refreshCaster(chunk: Chunk): void {
    const caster = chunk.caster
    if (!caster) return
    const geometry = chunk.lod >= CASTER_LOD ? chunk.mesh.geometry : chunk.geometries[CASTER_LOD]
    // Until a new caster level arrives the old one keeps casting.
    if (!geometry || geometry === caster.geometry) return
    const old = caster.geometry
    caster.geometry = geometry
    caster.visible = true
    this.release(chunk, old)
  }

  /** A caster level is kept while the chunk is drawn finer; other fine levels are large and freed. */
  private dropLevel(chunk: Chunk, level: number): void {
    if (level < 0 || level >= 2 || level === chunk.lod) return
    if (level === CASTER_LOD && chunk.caster && chunk.lod < CASTER_LOD) return
    const geometry = chunk.geometries[level]
    chunk.geometries[level] = null
    this.release(chunk, geometry)
  }

  private send(chunk: Chunk): Promise<void> {
    const lod = this.jobLevel(chunk)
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
    if (chunk.drawnVersion === done.version && done.lod === CASTER_LOD && chunk.lod < CASTER_LOD && chunk.lod === chunk.wanted) {
      // A caster level for a chunk drawn finer: shadow maps only.
      chunk.geometries[CASTER_LOD] ??= toGeometry(done.arrays)
      this.refreshCaster(chunk)
      return
    }
    const cached = chunk.drawnVersion === done.version ? chunk.geometries[done.lod] : null
    const geometry = cached ?? toGeometry(done.arrays)
    if (chunk.drawnVersion !== done.version) {
      for (let l = 0; l < chunk.geometries.length; l++) {
        const old = chunk.geometries[l]
        chunk.geometries[l] = null
        if (old !== geometry) this.release(chunk, old)
      }
    }
    const previous = chunk.mesh.geometry
    chunk.geometries[done.lod] = geometry
    chunk.mesh.geometry = geometry
    chunk.mesh.visible = true
    const previousLod = chunk.lod
    chunk.lod = done.lod
    chunk.drawnVersion = done.version
    // Fine levels are large, so one that is no longer drawn is freed. The two
    // coarse ones are small and are kept to make a return trip instant. Freed
    // before the caster moves on, which frees whatever it alone still held.
    if (previous !== geometry) this.release(chunk, previous)
    if (previousLod !== done.lod) this.dropLevel(chunk, previousLod)
    this.refreshCaster(chunk)
  }

  /** Builds every chunk synchronously; the first frame waits on this. */
  async prepare(camera: Vector3): Promise<void> {
    this.chooseLevels(camera)
    await Promise.all(this.chunks.filter((chunk) => this.needsJob(chunk)).map((chunk) => this.send(chunk)))
    while (this.finished.length > 0) this.apply(this.finished.shift()!)
  }

  /** Chooses each chunk's level for `camera` and sends jobs until `inFlight` are out. */
  update(camera: Vector3, inFlight = MAX_IN_FLIGHT): void {
    this.chooseLevels(camera)
    for (const chunk of this.chunks) {
      if (chunk.pending || chunk.drawnVersion !== chunk.version || chunk.lod === chunk.wanted) continue
      const cached = chunk.geometries[chunk.wanted]
      if (cached) {
        const previousLod = chunk.lod
        chunk.mesh.geometry = cached
        chunk.lod = chunk.wanted
            this.dropLevel(chunk, previousLod)
        this.refreshCaster(chunk)
      }
    }
    while (this.inFlight < inFlight) {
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

  /** Turns the next finished job into a mesh, when `claim` allows its bytes; false when none waits or it must wait. */
  frame(claim: (bytes: number) => boolean = () => true): boolean {
    const done = this.finished[0]
    if (!done) return false
    const { position, normal, color, terrain } = done.arrays
    if (!claim(position.byteLength + normal.byteLength + color.byteLength + terrain.byteLength)) return false
    this.finished.shift()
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

  /** Triangles the coarse casters draw into each shadow map they touch, summed over every chunk. */
  casterTriangles(): number {
    let total = 0
    for (const chunk of this.chunks) {
      if (!chunk.caster?.visible) continue
      total += chunk.caster.geometry.getAttribute('position').count / 3
    }
    return total
  }

  dispose(): void {
    for (const chunk of this.chunks) {
      for (const geometry of chunk.geometries) geometry?.dispose()
      chunk.mesh.geometry.dispose()
      chunk.caster?.geometry.dispose()
    }
    this.group.removeFromParent()
  }
}
