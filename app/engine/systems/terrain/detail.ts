/**
 * swissALTI3D patches near the camera over the coarse chunks. Under a drawn
 * patch the terrain material sinks the coarse chunk vertices, so the patch
 * is what shows. A tile is fetched and built only once the heightmap tiles
 * under it are in; the main thread uploads at most one patch per frame.
 */
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  Mesh,
  NearestFilter,
  RedFormat,
  UnsignedByteType,
  Vector3,
  Vector4,
  type Material,
} from 'three'
import { TERRAIN_ATTRIBUTE, TERRAIN_ITEM_SIZE } from '../../terrain/attributes'
import type { ChunkBuilder } from '../../terrain/builder'
import { decodeDetailTile, DETAIL_STEPS, type DetailArrays } from '../../terrain/detail-build'
import { DetailField, detailTilePath, FADE_METRES, type DetailIndex } from '../../terrain/detail-field'
import type { FetchBytes, Heightfield } from '../../terrain/heightfield'
import { DETAIL_ATTRIBUTE, type TerrainDetailInputs } from '../../materials/nodes/terrain'
import { staticGroup } from '../static-group'
import { fitBounds } from '../../bounds'
import { GROUND_DRAW_ORDER } from './chunks'

/** Heightmap pixels along a detail tile side. `index.json` must agree. */
export const DETAIL_TILE_PIXELS = 32
/** Detail samples per heightmap pixel. `index.json` must agree. */
export const DETAIL_PER_PIXEL = 4
export { DETAIL_ATTRIBUTE }

/** Metres. At 450 m a 5 m facet is about 7 pixels at 1080p; past 1100 m the coarse grid says the same. */
const FINE_DISTANCE = 450
const HALF_DISTANCE = 1100
const PREFETCH_DISTANCE = 1700
const HYSTERESIS = 1.12
const MAX_FETCHES = 3
const MAX_BUILDS = 2
/** While the loading screen covers the game and no frame rate is watched. */
const HURRY_FETCHES = 12
const HURRY_BUILDS = 6

const TRIANGLE_CAP = { high: 150_000, medium: 120_000, low: 70_000 } as const

const LEVEL_TRIANGLES = DETAIL_STEPS.map((step) => {
  const quads = (DETAIL_TILE_PIXELS * DETAIL_PER_PIXEL) / step
  return quads * quads * 2 + 8 * quads
})

/** The mask texture and numbers the terrain material reads; free with `disposeDetailInputs`. */
export function createDetailInputs(field: Heightfield): TerrainDetailInputs {
  const grid = field.size / DETAIL_TILE_PIXELS
  const mask = new DataTexture(new Uint8Array(grid * grid), grid, grid, RedFormat, UnsignedByteType)
  mask.magFilter = NearestFilter
  mask.minFilter = NearestFilter
  mask.needsUpdate = true
  return {
    mask,
    map: new Vector4(field.half, field.pixelsPerMetre, DETAIL_TILE_PIXELS, grid),
    fadePixels: FADE_METRES / field.metresPerPixel,
  }
}

export function disposeDetailInputs(inputs: TerrainDetailInputs): void {
  inputs.mask.dispose()
}

interface Tile {
  t: number
  tr: number
  tc: number
  min: Vector3
  max: Vector3
  /** 0 not fetched, 1 fetching, 2 handed to the builder, 3 failed. */
  bytes: number
  /** Level wanted and drawn: -1 none, 0 full spacing, 1 half. */
  wanted: number
  drawn: number
  drawnVersion: number
  pending: boolean
  mesh: Mesh | null
  distance: number
}

interface Finished {
  tile: Tile
  level: number
  version: number
  arrays: DetailArrays
}

function toDetailGeometry(arrays: DetailArrays): BufferGeometry {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(arrays.position, 3))
  geometry.setAttribute('normal', new BufferAttribute(arrays.normal, 3, true))
  geometry.setAttribute('color', new BufferAttribute(arrays.color, 3, true))
  geometry.setAttribute(TERRAIN_ATTRIBUTE, new BufferAttribute(arrays.terrain, TERRAIN_ITEM_SIZE, true))
  geometry.setAttribute(DETAIL_ATTRIBUTE, new BufferAttribute(arrays.relief, 1))
  fitBounds(geometry)
  return geometry
}

export type HeightsChanged = (x0: number, z0: number, x1: number, z1: number) => void

/** Where rivers and streams are cut into the patches: the relief they read, and the points each patch's ground stays under. */
export interface DetailCarve {
  relief(tr: number, tc: number, stored: Float32Array): void
  failed(tr: number, tc: number): void
  /** False while the relief round the tile, which its channels read, is still loading. */
  ready(tr: number, tc: number): boolean
  /** x, z and height triples in the box, about `along` metres apart down each channel. */
  points(x0: number, z0: number, x1: number, z1: number, along: number): Float32Array
}

const NO_POINTS = new Float32Array(0)
/** Metres past a patch's edge the channel points are taken from, so a channel on its edge is cut on both sides. */
const CARVE_MARGIN = 12

export class DetailLayer {
  readonly group = staticGroup()
  readonly field: DetailField
  private readonly tiles: Tile[] = []
  private readonly order: Tile[] = []
  /** Tiles by `t`, the row times the grid plus the column. */
  private readonly byIndex = new Map<number, Tile>()
  private readonly finished: Finished[] = []
  private readonly removals: Tile[] = []
  private readonly mask: Uint8Array
  private fetching = 0
  private building = 0
  private version = 0
  private cap: number = TRIANGLE_CAP.medium
  private triangles = 0
  private error = ''

  constructor(
    private readonly heights: Heightfield,
    private readonly builder: ChunkBuilder,
    private readonly index: DetailIndex,
    private readonly fetchBytes: FetchBytes,
    private readonly inputs: TerrainDetailInputs,
    private readonly material: Material,
    private readonly changed: HeightsChanged,
    /** True once the heightmap pixels from (px0, pz0) to (px1, pz1), inclusive, hold their final heights. */
    private readonly heightsReady: (px0: number, pz0: number, px1: number, pz1: number) => boolean = () => true,
    private readonly carve: DetailCarve | null = null,
  ) {
    if (index.tilePixels !== DETAIL_TILE_PIXELS || index.perPixel !== DETAIL_PER_PIXEL) {
      throw new Error(`detail index is ${index.tilePixels} px by ${index.perPixel}, the engine expects ${DETAIL_TILE_PIXELS} by ${DETAIL_PER_PIXEL}`)
    }
    this.group.name = 'terrain-detail'
    this.field = new DetailField(index.grid, index.tilePixels, index.perPixel, heights.metresPerPixel)
    this.mask = inputs.mask.image.data as Uint8Array
    const tp = index.tilePixels
    for (const [tr, tc] of index.tiles) {
      const tile: Tile = {
        t: tr * index.grid + tc, tr, tc,
        min: new Vector3(heights.worldX(tc * tp), 0, heights.worldZ(tr * tp)),
        max: new Vector3(heights.worldX((tc + 1) * tp), 0, heights.worldZ((tr + 1) * tp)),
        bytes: 0, wanted: -1, drawn: -1, drawnVersion: -1, pending: false, mesh: null, distance: Infinity,
      }
      this.measure(tile)
      this.tiles.push(tile)
      this.order.push(tile)
      this.byIndex.set(tile.t, tile)
    }
    heights.detail = this.field
  }

  private measure(tile: Tile): void {
    const tp = this.index.tilePixels
    let low = Infinity
    let high = -Infinity
    for (let j = tile.tr * tp; j <= (tile.tr + 1) * tp; j++) {
      for (let i = tile.tc * tp; i <= (tile.tc + 1) * tp; i++) {
        const h = this.heights.at(i, j)
        if (h < low) low = h
        if (h > high) high = h
      }
    }
    tile.min.y = low - 30
    tile.max.y = high + 30
  }

  /** Call when the final heights of the pixels from (px0, pz0) to (px1, pz1) are in, so the boxes the distances use follow. */
  heightsArrived(px0: number, pz0: number, px1: number, pz1: number): void {
    const tp = this.index.tilePixels
    for (const tile of this.tiles) {
      if ((tile.tc + 1) * tp < px0 || tile.tc * tp > px1 || (tile.tr + 1) * tp < pz0 || tile.tr * tp > pz1) continue
      this.measure(tile)
    }
  }

  /** A patch reads one pixel past its own edge. */
  private ready(tile: Tile): boolean {
    const tp = this.index.tilePixels
    return this.heightsReady(tile.tc * tp - 1, tile.tr * tp - 1, (tile.tc + 1) * tp + 1, (tile.tr + 1) * tp + 1)
  }

  setQuality(level: 'low' | 'medium' | 'high'): void {
    this.cap = TRIANGLE_CAP[level]
  }

  invalidate(): void {
    this.version++
  }

  private distance(tile: Tile, p: Vector3): number {
    const dx = Math.max(tile.min.x - p.x, 0, p.x - tile.max.x)
    const dy = Math.max(tile.min.y - p.y, 0, p.y - tile.max.y)
    const dz = Math.max(tile.min.z - p.z, 0, p.z - tile.max.z)
    return Math.sqrt(dx * dx + dy * dy + dz * dz)
  }

  /** `hurry` allows more fetches and builds at once, for while nothing on screen needs the frame. */
  update(camera: Vector3, hurry = false): void {
    for (const tile of this.tiles) tile.distance = this.distance(tile, camera)
    this.order.sort(byDistance)
    let budget = this.cap
    const fetches = hurry ? HURRY_FETCHES : MAX_FETCHES
    const builds = hurry ? HURRY_BUILDS : MAX_BUILDS
    for (const tile of this.order) {
      const d = tile.distance
      let wanted = -1
      if (d < FINE_DISTANCE * (tile.drawn === 0 ? HYSTERESIS : 1)) wanted = 0
      else if (d < HALF_DISTANCE * (tile.drawn >= 0 ? HYSTERESIS : 1)) wanted = 1
      if (wanted === 0 && LEVEL_TRIANGLES[0]! > budget) wanted = 1
      if (wanted === 1 && LEVEL_TRIANGLES[1]! > budget) wanted = -1
      if (wanted >= 0) budget -= LEVEL_TRIANGLES[wanted]!
      tile.wanted = wanted
      if (wanted < 0 && tile.drawn >= 0 && !this.removals.includes(tile)) this.removals.push(tile)
      if (tile.bytes === 0 && d < PREFETCH_DISTANCE && this.fetching < fetches && this.cap > 0 && this.ready(tile)) this.fetch(tile)
    }
    for (const tile of this.order) {
      if (this.building >= builds) break
      if (tile.pending || tile.bytes !== 2 || tile.wanted < 0) continue
      if (tile.drawn === tile.wanted && tile.drawnVersion === this.version) continue
      if (this.carve && !this.carve.ready(tile.tr, tile.tc)) {
        this.fetchAround(tile, fetches)
        continue
      }
      this.send(tile)
    }
  }

  /**
   * Fetches the unfetched tiles round `tile`, whose relief its channels
   * read. A neighbour can lie past `PREFETCH_DISTANCE` while `tile` is
   * wanted, and would otherwise never arrive, so `tile` would wait forever.
   */
  private fetchAround(tile: Tile, fetches: number): void {
    for (let r = tile.tr - 1; r <= tile.tr + 1; r++) {
      for (let c = tile.tc - 1; c <= tile.tc + 1; c++) {
        if (r < 0 || c < 0 || r >= this.index.grid || c >= this.index.grid) continue
        const near = this.byIndex.get(r * this.index.grid + c)
        if (near && near.bytes === 0 && this.fetching < fetches && this.ready(near)) this.fetch(near)
      }
    }
  }

  private fetch(tile: Tile): void {
    tile.bytes = 1
    this.fetching++
    this.fetchBytes(detailTilePath(tile.tr, tile.tc))
      .then(async (buffer) => {
        // Decoded here too, before the builder may take the buffer, for the stream surfaces the channels read.
        if (this.carve) this.carve.relief(tile.tr, tile.tc, await decodeDetailTile(buffer.slice(0), this.index.encoding, this.index.samples))
        this.builder.detailData(tile.t, buffer, this.index.encoding, this.index.samples)
        tile.bytes = 2
      })
      .catch((error: unknown) => {
        tile.bytes = 3
        this.carve?.failed(tile.tr, tile.tc)
        this.error = error instanceof Error ? error.message : String(error)
        console.error(`detail tile r${tile.tr}c${tile.tc}: ${this.error}`)
      })
      .finally(() => {
        this.fetching--
      })
  }

  private send(tile: Tile): void {
    const level = tile.wanted
    const version = this.version
    const tp = this.index.tilePixels
    tile.pending = true
    this.building++
    this.builder
      .buildDetail({
        tr: tile.tr,
        tc: tile.tc,
        level,
        perPixel: this.index.perPixel,
        tilePixels: tp,
        centreX: (tile.min.x + tile.max.x) / 2,
        centreZ: (tile.min.z + tile.max.z) / 2,
        channel: this.carve
          ? this.carve.points(tile.min.x - CARVE_MARGIN, tile.min.z - CARVE_MARGIN, tile.max.x + CARVE_MARGIN, tile.max.z + CARVE_MARGIN, DETAIL_STEPS[level]!)
          : NO_POINTS,
      })
      .then((arrays) => {
        this.finished.push({ tile, level, version, arrays })
      })
      .catch((error: unknown) => {
        this.error = error instanceof Error ? error.message : String(error)
        console.error(`detail patch r${tile.tr}c${tile.tc}: ${this.error}`)
      })
      .finally(() => {
        tile.pending = false
        this.building--
      })
  }

  /** Removes a patch or turns the next finished one into a mesh, when `claim` allows its bytes; false when none waits or it must wait. */
  frame(claim: (bytes: number) => boolean = () => true): boolean {
    const gone = this.removals.pop()
    if (gone) {
      if (gone.wanted < 0 && gone.mesh) this.remove(gone)
      return true
    }
    const next = this.finished[0]
    if (!next) return false
    const a = next.arrays
    if (!claim(a.position.byteLength + a.normal.byteLength + a.color.byteLength + a.terrain.byteLength + a.relief.byteLength)) return false
    const done = this.finished.shift()!
    const tile = done.tile
    if (done.level !== tile.wanted || (tile.mesh && done.version < tile.drawnVersion)) return true
    const geometry = toDetailGeometry(done.arrays)
    const appeared = !tile.mesh
    if (tile.mesh) {
      tile.mesh.geometry.dispose()
      tile.mesh.geometry = geometry
      this.triangles -= LEVEL_TRIANGLES[tile.drawn]!
    } else {
      const mesh = new Mesh(geometry, this.material)
      mesh.name = `terrain-detail-${tile.tr}-${tile.tc}`
      mesh.position.set((tile.min.x + tile.max.x) / 2, 0, (tile.min.z + tile.max.z) / 2)
      mesh.matrixAutoUpdate = false
      mesh.castShadow = true
      mesh.receiveShadow = true
      // Drawn before the chunks, so the sunk chunk faces under a patch fail
      // the depth test before their fragment shader runs. Drawn after, they
      // cost a second full terrain shade over the patch's screen area.
      mesh.renderOrder = GROUND_DRAW_ORDER.patches
      mesh.updateMatrix()
      this.group.add(mesh)
      tile.mesh = mesh
    }
    this.triangles += LEVEL_TRIANGLES[done.level]!
    tile.drawn = done.level
    tile.drawnVersion = done.version
    this.field.set(tile.t, done.arrays.grid, DETAIL_STEPS[done.level])
    if (appeared) this.maskChanged(tile)
    return true
  }

  private remove(tile: Tile): void {
    tile.mesh!.removeFromParent()
    tile.mesh!.geometry.dispose()
    tile.mesh = null
    this.triangles -= LEVEL_TRIANGLES[tile.drawn]!
    tile.drawn = -1
    tile.drawnVersion = -1
    this.field.set(tile.t, null)
    this.maskChanged(tile)
  }

  private maskChanged(tile: Tile): void {
    const g = this.index.grid
    this.mask.fill(0)
    for (const t of this.tiles) if (t.mesh) this.mask[t.t] = 128
    for (const t of this.tiles) {
      if (!t.mesh) continue
      let whole = true
      for (let dr = -1; dr <= 1 && whole; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const r = t.tr + dr
          const c = t.tc + dc
          if (r < 0 || c < 0 || r >= g || c >= g || !this.mask[r * g + c]) {
            whole = false
            break
          }
        }
      }
      if (whole) this.mask[t.t] = 255
    }
    this.inputs.mask.needsUpdate = true
    const pad = FADE_METRES + this.heights.metresPerPixel
    this.changed(tile.min.x - pad, tile.min.z - pad, tile.max.x + pad, tile.max.z + pad)
  }

  settled(): boolean {
    return this.waits().length === 0
  }

  /** What keeps the patches from being final, the first few tiles named with their state; empty when settled. */
  waits(): string[] {
    const waits: string[] = []
    if (this.finished.length > 0) waits.push(`${this.finished.length} finished`)
    if (this.removals.length > 0) waits.push(`${this.removals.length} to remove`)
    if (this.fetching > 0) waits.push(`${this.fetching} fetching`)
    if (this.building > 0) waits.push(`${this.building} building`)
    const tiles: string[] = []
    for (const tile of this.tiles) {
      if (tile.bytes === 3) continue
      const stale = tile.drawn >= 0 && tile.drawnVersion !== this.version
      if (tile.wanted === tile.drawn && !stale) continue
      const blocked = [
        tile.bytes === 0 && !this.ready(tile) ? 'heights' : '',
        tile.bytes === 0 && tile.distance >= PREFETCH_DISTANCE ? 'beyond prefetch' : '',
        this.carve && !this.carve.ready(tile.tr, tile.tc) ? 'carve' : '',
        tile.pending ? 'pending' : '',
        stale ? 'stale' : '',
      ].filter(Boolean)
      tiles.push(`${tile.tr},${tile.tc} wants ${tile.wanted} drew ${tile.drawn} bytes ${tile.bytes}${blocked.length > 0 ? ` ${blocked.join('+')}` : ''}`)
    }
    if (tiles.length > 0) waits.push(`${tiles.length} tiles: ${tiles.slice(0, 3).join('; ')}`)
    return waits
  }

  patchAt(tr: number, tc: number): { geometry: BufferGeometry; level: number; centre: Vector3 } | null {
    const tile = this.tiles.find((t) => t.tr === tr && t.tc === tc)
    if (!tile?.mesh) return null
    return { geometry: tile.mesh.geometry, level: tile.drawn, centre: tile.mesh.position }
  }

  stats(): Record<string, number | string> {
    let full = 0
    let half = 0
    for (const tile of this.tiles) {
      if (tile.drawn === 0) full++
      if (tile.drawn === 1) half++
    }
    return {
      detailTiles: this.tiles.length,
      detailFull: full,
      detailHalf: half,
      detailTriangles: this.triangles,
      detailCap: this.cap,
      detailError: this.error,
    }
  }

  dispose(): void {
    for (const tile of this.tiles) tile.mesh?.geometry.dispose()
    this.heights.detail = null
    this.group.removeFromParent()
  }
}

function byDistance(a: Tile, b: Tile): number {
  return a.distance - b.distance
}

/** 1 per heightmap pixel the corridor, lakes and rivers stamp, so the relief fades out around them. */
export function shapedPixels(
  size: number,
  stamps: Iterable<{ indices: Int32Array } | undefined>,
  extra: Iterable<number>,
): Uint8Array {
  const out = new Uint8Array(size * size)
  for (const s of stamps) {
    if (!s) continue
    for (let n = 0; n < s.indices.length; n++) out[s.indices[n]!] = 1
  }
  for (const index of extra) out[index] = 1
  return out
}
