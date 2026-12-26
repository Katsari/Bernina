/**
 * Many copies of one small model spread over the whole line (house walls,
 * lamps, window boxes), split into square bins, each drawn by its own mesh
 * whose instance buffers are written once. Each bin's geometry carries the
 * bin's world bounds, so the renderer culls it per camera, shadow cameras
 * included; flying only shows and hides bins by distance. The material
 * drops single instances past the draw distance, so no buffer is rewritten
 * as the camera moves.
 *
 * Instances are placed by `aPlace` and `aSize` (`materials/nodes/lib/placed.ts`);
 * every other attribute is copied beside them. The mesh stays at the world origin.
 */
import { Box3, BufferGeometry, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, Sphere, Vector3, type Material } from 'three/webgpu'
import { PLACE_ATTRIBUTE, SIZE_ATTRIBUTE } from '../materials/nodes/lib/placed'
import { staticGroup } from './static-group'

/** Terrain tiles per side (`terrain/heightfield.ts` `TILES.grid`). Changes are reported by tile. */
export const TILE_GRID = 8
const MAX_GRID = 32
/** Metres; the camera is only read on the 5 Hz tick, so a bin is shown before its first instance comes within reach. */
const REACH_MARGIN = 250

export interface InstanceData {
  data: Float32Array
  size: number
}

/** Per-instance attributes by name. `aPlace` (4 floats) and `aSize` (4 floats) are required. */
export type InstanceSource = Record<string, InstanceData>

export interface BinnedOptions {
  name: string
  castShadow?: boolean
  receiveShadow?: boolean
  /** Drawn after the meshes with a lower order. */
  renderOrder?: number
}

/** Bins per side: each bin at least the reach across, so at most three by three are in reach, and a whole number of bins in each terrain tile. */
function gridFor(worldSize: number, drawDistance: number): number {
  let grid = TILE_GRID
  while (grid < MAX_GRID && worldSize / (grid * 2) >= drawDistance + REACH_MARGIN) grid *= 2
  return grid
}

function binIndex(x: number, z: number, worldSize: number, grid: number): number {
  const cell = worldSize / grid
  const half = worldSize / 2
  const cx = Math.min(grid - 1, Math.max(0, Math.floor((x + half) / cell)))
  const cz = Math.min(grid - 1, Math.max(0, Math.floor((z + half) / cell)))
  return cz * grid + cx
}

/** The terrain tile under (x, z), `row * TILE_GRID + column`. */
export function tileOf(x: number, z: number, worldSize: number): number {
  return binIndex(x, z, worldSize, TILE_GRID)
}

/** Instance numbers per bin, from `aPlace`, in source order. */
function membersOf(place: Float32Array, worldSize: number, grid: number): Int32Array[] {
  const lists: number[][] = Array.from({ length: grid * grid }, () => [])
  for (let i = 0; i < place.length / 4; i++) lists[binIndex(place[i * 4]!, place[i * 4 + 2]!, worldSize, grid)]!.push(i)
  return lists.map((list) => Int32Array.from(list))
}

/** Instance numbers per terrain tile, from `aPlace`, in source order. */
export function instancesByTile(place: Float32Array, worldSize: number): Int32Array[] {
  return membersOf(place, worldSize, TILE_GRID)
}

interface Bin {
  tile: number
  members: Int32Array
  box: Box3
  geometry: InstancedBufferGeometry
  mesh: Mesh
  attributes: { target: InstancedBufferAttribute; data: Float32Array; size: number }[]
  /** The source changed since the bin's buffers were written. */
  stale: boolean
}

export class BinnedInstances {
  /** Holds every bin's mesh; add it to the scene. */
  readonly group = staticGroup()
  private readonly bins: Bin[] = []
  private readonly extent: Box3
  private readonly castShadow: boolean
  private x = Infinity
  private z = Infinity

  /**
   * @param geometry Owned from here on: disposed with the set. Every bin shares its vertex buffers.
   * @param material Not owned; the caller disposes it.
   * @param source Kept by reference; after rewriting it, call `sourceChanged`.
   * @param drawDistance Metres; the material must drop instances past it.
   */
  constructor(
    private readonly geometry: BufferGeometry,
    material: Material,
    readonly source: InstanceSource,
    worldSize: number,
    private readonly drawDistance: number,
    options: BinnedOptions,
  ) {
    const place = source[PLACE_ATTRIBUTE]
    if (!place || !source[SIZE_ATTRIBUTE]) throw new Error(`${options.name}: instances need ${PLACE_ATTRIBUTE} and ${SIZE_ATTRIBUTE}`)
    geometry.computeBoundingBox()
    this.extent = geometry.boundingBox!.clone()
    this.castShadow = options.castShadow ?? false
    this.group.name = options.name
    const grid = gridFor(worldSize, drawDistance)
    const perTile = grid / TILE_GRID
    membersOf(place.data, worldSize, grid).forEach((members, index) => {
      const n = members.length
      if (n === 0) return
      const binGeometry = new InstancedBufferGeometry()
      binGeometry.setIndex(geometry.index)
      for (const [name, attribute] of Object.entries(geometry.attributes)) binGeometry.setAttribute(name, attribute)
      binGeometry.instanceCount = n
      const attributes: Bin['attributes'] = []
      for (const [name, { data, size }] of Object.entries(source)) {
        const target = new InstancedBufferAttribute(new Float32Array(n * size), size)
        binGeometry.setAttribute(name, target)
        attributes.push({ target, data, size })
      }
      binGeometry.boundingBox = new Box3()
      binGeometry.boundingSphere = new Sphere()
      const mesh = new Mesh(binGeometry, material)
      mesh.name = options.name
      mesh.matrixAutoUpdate = false
      mesh.castShadow = this.castShadow
      mesh.receiveShadow = options.receiveShadow ?? true
      mesh.renderOrder = options.renderOrder ?? 0
      mesh.visible = false
      this.group.add(mesh)
      const tile = Math.floor(index / grid / perTile) * TILE_GRID + Math.floor((index % grid) / perTile)
      const bin: Bin = { tile, members, box: new Box3(), geometry: binGeometry, mesh, attributes, stale: true }
      this.write(bin)
      this.bins.push(bin)
    })
    this.refreshBounds()
  }

  get total(): number {
    return (this.source[PLACE_ATTRIBUTE]?.data.length ?? 0) / 4
  }

  /**
   * Call after rewriting `source`. A changed bin is written again once it is in reach.
   * @param tiles The terrain tiles (`tileOf`) holding the instances that moved; all when left out.
   */
  sourceChanged(tiles?: ReadonlySet<number>): void {
    this.refreshBounds(tiles)
    for (const bin of this.bins) if (!tiles || tiles.has(bin.tile)) bin.stale = true
  }

  /**
   * Shows the bins in reach of (x, z). Returns the number of instances within the draw distance in them.
   * @param shadowReach Metres; for a material that drops shadow instances past it, a bin wholly beyond it casts no shadow, so no shadow map draws it.
   */
  update(x: number, z: number, shadowReach = Infinity): number {
    this.x = x
    this.z = z
    const reach = this.drawDistance + REACH_MARGIN
    const reach2 = reach * reach
    const shadow = shadowReach + REACH_MARGIN
    const shadow2 = shadow * shadow
    const limit2 = this.drawDistance * this.drawDistance
    const place = this.source[PLACE_ATTRIBUTE]!.data
    let count = 0
    for (const bin of this.bins) {
      const box = bin.box
      const dx = Math.max(box.min.x - x, 0, x - box.max.x)
      const dz = Math.max(box.min.z - z, 0, z - box.max.z)
      const d2 = dx * dx + dz * dz
      bin.mesh.visible = !box.isEmpty() && d2 <= reach2
      bin.mesh.castShadow = this.castShadow && d2 <= shadow2
      if (!bin.mesh.visible) continue
      for (const i of bin.members) {
        const ix = place[i * 4]! - x
        const iz = place[i * 4 + 2]! - z
        if (ix * ix + iz * iz <= limit2) count++
      }
    }
    return count
  }

  /** Writes at most one changed bin in reach, so a re-placed area never sends more than one bin's buffers in a frame. Returns true when one was written. */
  flush(): boolean {
    const reach = this.drawDistance + REACH_MARGIN
    for (const bin of this.bins) {
      if (!bin.stale) continue
      const box = bin.box
      const dx = Math.max(box.min.x - this.x, 0, this.x - box.max.x)
      const dz = Math.max(box.min.z - this.z, 0, this.z - box.max.z)
      if (dx * dx + dz * dz > reach * reach) continue
      this.write(bin)
      return true
    }
    return false
  }

  /** True while a changed bin in reach waits for `flush`. */
  pending(): boolean {
    const reach = this.drawDistance + REACH_MARGIN
    for (const bin of this.bins) {
      if (!bin.stale) continue
      const box = bin.box
      const dx = Math.max(box.min.x - this.x, 0, this.x - box.max.x)
      const dz = Math.max(box.min.z - this.z, 0, this.z - box.max.z)
      if (dx * dx + dz * dz <= reach * reach) return true
    }
    return false
  }

  /** Bins shown now; each is one draw call per camera that sees it. */
  get shownBins(): number {
    let n = 0
    for (const bin of this.bins) if (bin.mesh.visible) n++
    return n
  }

  /** Triangles the shown bins send, with every instance counted: an upper bound, since the material drops the far ones. */
  shownTriangles(): number {
    const per = (this.geometry.index?.count ?? this.geometry.getAttribute('position').count) / 3
    let n = 0
    for (const bin of this.bins) if (bin.mesh.visible) n += bin.members.length * per
    return n
  }

  /** The meshes of every bin, for compiling ahead of use. */
  get meshes(): Mesh[] {
    return this.bins.map((bin) => bin.mesh)
  }

  dispose(): void {
    this.group.removeFromParent()
    for (const bin of this.bins) {
      // The bin shares the model's vertex buffers; only its own instance attributes and binding go.
      bin.geometry.dispose()
    }
    this.geometry.dispose()
  }

  private write(bin: Bin): void {
    const members = bin.members
    for (const { target, data, size } of bin.attributes) {
      const out = target.array as Float32Array
      for (let k = 0; k < members.length; k++) {
        const from = members[k]! * size
        const to = k * size
        for (let e = 0; e < size; e++) out[to + e] = data[from + e]!
      }
      target.needsUpdate = true
    }
    bin.stale = false
  }

  private refreshBounds(tiles?: ReadonlySet<number>): void {
    const extent = this.extent
    const across = Math.max(-extent.min.x, extent.max.x, -extent.min.z, extent.max.z)
    const place = this.source[PLACE_ATTRIBUTE]!.data
    const size = this.source[SIZE_ATTRIBUTE]!.data
    const corner = new Vector3()
    for (const bin of this.bins) {
      if (tiles && !tiles.has(bin.tile)) continue
      const bounds = bin.box.makeEmpty()
      for (const i of bin.members) {
        const o = i * 4
        const sx = size[o]!
        const sy = size[o + 1]!
        const sz = size[o + 2]!
        if (sx + sy + sz === 0) continue
        const r = across * Math.max(sx, sz)
        const rise = Math.abs(size[o + 3]!) * r
        const x = place[o]!
        const y = place[o + 1]!
        const z = place[o + 2]!
        bounds.expandByPoint(corner.set(x - r, y + extent.min.y * sy - rise, z - r))
        bounds.expandByPoint(corner.set(x + r, y + extent.max.y * sy + rise, z + r))
      }
      if (bounds.isEmpty()) {
        bin.geometry.boundingBox!.makeEmpty()
        bin.geometry.boundingSphere!.set(new Vector3(), -1)
        continue
      }
      bin.geometry.boundingBox!.copy(bounds)
      bounds.getBoundingSphere(bin.geometry.boundingSphere!)
    }
  }
}
