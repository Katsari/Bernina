// Instances are split into square bins, each drawn by its own meshes whose buffers are
// written once. Flying only shows and hides bins; the vertex shader drops the instances
// past the draw distance, so no buffer is rewritten as the camera moves.
import {
  Box3,
  BufferGeometry,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Vector3,
  type Frustum,
  type Material,
  type Matrix4,
} from 'three'

/** Terrain tiles per side (`terrain/chunks.ts`). Changes are reported by tile. */
export const TILE_GRID = 8
const MAX_GRID = 32
/** Metres; the camera position is only read at the 5 Hz update, so a bin is shown before its first instance comes within reach. */
const REACH_MARGIN = 250

export interface InstanceSource {
  /** Column-major 4x4 matrices, 16 floats per instance. */
  matrices: Float32Array
  /** Linear RGB per instance, or null for none. */
  colors: Float32Array | null
  positions: Float32Array
  /** Copied with the matrices, so they stay with their instance. */
  attributes?: Record<string, { data: Float32Array; size: number }>
}

/** Bins per side: each bin at least the reach across, so at most three by three are in reach,
 * and a whole number of bins in each terrain tile. */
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

/** Instance numbers per tile, from `positions` (x, z pairs), in source order. */
export function instancesByTile(positions: Float32Array, worldSize: number): Int32Array[] {
  return membersOf(positions, worldSize, TILE_GRID)
}

function membersOf(positions: Float32Array, worldSize: number, grid: number): Int32Array[] {
  const lists: number[][] = Array.from({ length: grid * grid }, () => [])
  for (let i = 0; i < positions.length / 2; i++) lists[binIndex(positions[i * 2]!, positions[i * 2 + 1]!, worldSize, grid)]!.push(i)
  return lists.map((list) => Int32Array.from(list))
}

interface Bin {
  /** The terrain tile the bin lies in. */
  tile: number
  /** Source instance numbers, in source order. */
  members: Int32Array
  box: Box3
  geometry: BufferGeometry
  meshes: InstancedMesh[]
  attributes: { target: InstancedBufferAttribute; data: Float32Array; size: number }[]
  /** The source changed since the bin's buffers were written. */
  stale: boolean
}

export class BinnedInstances {
  /** Holds every bin's meshes; add it to the scene, and hide it to hide the whole set. */
  readonly group = new Group()
  private readonly drawn: Bin[] = []
  private x = Infinity
  private z = Infinity

  /** Every material gets a mesh per bin drawing the same instances, so a toon mesh and its outline match.
   * A material may be shared only by sets with the same draw distance.
   * After rewriting `source`, call `sourceChanged`. */
  constructor(
    private readonly geometry: BufferGeometry,
    materials: Material[],
    readonly source: InstanceSource,
    worldSize: number,
    private readonly drawDistance: number,
  ) {
    const grid = gridFor(worldSize, drawDistance)
    const perTile = grid / TILE_GRID
    for (const material of materials) limitReach(material, drawDistance)
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()

    membersOf(source.positions, worldSize, grid).forEach((members, index) => {
      const n = members.length
      if (n === 0) return
      const binGeometry = new BufferGeometry()
      binGeometry.setIndex(geometry.index)
      for (const [name, attribute] of Object.entries(geometry.attributes)) binGeometry.setAttribute(name, attribute)
      for (const group of geometry.groups) binGeometry.addGroup(group.start, group.count, group.materialIndex)
      binGeometry.boundingBox = geometry.boundingBox
      binGeometry.boundingSphere = geometry.boundingSphere
      const attributes: Bin['attributes'] = []
      const first = new InstancedMesh(binGeometry, materials[0]!, n)
      attributes.push({ target: first.instanceMatrix, data: source.matrices, size: 16 })
      if (source.colors) {
        first.instanceColor = new InstancedBufferAttribute(new Float32Array(n * 3), 3)
        attributes.push({ target: first.instanceColor, data: source.colors, size: 3 })
      }
      for (const [name, { data, size }] of Object.entries(source.attributes ?? {})) {
        const target = new InstancedBufferAttribute(new Float32Array(n * size), size)
        binGeometry.setAttribute(name, target)
        attributes.push({ target, data, size })
      }
      const meshes = materials.map((material, m) => {
        const mesh = m === 0 ? first : new InstancedMesh(binGeometry, material, n)
        mesh.instanceMatrix = first.instanceMatrix
        mesh.instanceColor = first.instanceColor
        mesh.frustumCulled = false
        mesh.visible = false
        this.group.add(mesh)
        return mesh
      })
      const tile = Math.floor(index / grid / perTile) * TILE_GRID + Math.floor((index % grid) / perTile)
      const bin: Bin = { tile, members, box: new Box3(), geometry: binGeometry, meshes, attributes, stale: true }
      this.write(bin)
      this.drawn.push(bin)
    })
    this.refreshBounds()
  }

  /** Names every mesh, for the debug tools. */
  set name(name: string) {
    this.group.name = name
    for (const bin of this.drawn) for (const mesh of bin.meshes) mesh.name = name
  }

  /** Call after rewriting `source`. A changed bin is written again when it is next in view.
   * @param tiles The terrain tiles (`tileOf`) holding the instances that moved; all when left out. */
  sourceChanged(tiles?: ReadonlySet<number>): void {
    this.refreshBounds(tiles)
    for (const bin of this.drawn) if (!tiles || tiles.has(bin.tile)) bin.stale = true
  }

  /** Shows the bins in view and in reach. Writes at most one changed bin a frame, so a
   * re-placed area never sends more than a bin's buffers in one frame. */
  cull(frustum: Frustum): void {
    const reach = this.drawDistance + REACH_MARGIN
    const reach2 = reach * reach
    let written = false
    for (const bin of this.drawn) {
      const box = bin.box
      const dx = Math.max(box.min.x - this.x, 0, this.x - box.max.x)
      const dz = Math.max(box.min.z - this.z, 0, this.z - box.max.z)
      const shown = dx * dx + dz * dz <= reach2 && frustum.intersectsBox(box)
      if (shown && bin.stale && !written) {
        this.write(bin)
        written = true
      }
      for (const mesh of bin.meshes) mesh.visible = shown
    }
  }

  /** Records the camera for `cull`. Returns the number of instances now within reach in the shown bins. */
  update(x: number, z: number): number {
    this.x = x
    this.z = z
    const reach2 = this.drawDistance * this.drawDistance
    const { positions } = this.source
    let count = 0
    for (const bin of this.drawn) {
      if (!bin.meshes[0]!.visible) continue
      for (const i of bin.members) {
        const dx = positions[i * 2]! - x
        const dz = positions[i * 2 + 1]! - z
        if (dx * dx + dz * dz <= reach2) count++
      }
    }
    return count
  }

  dispose(): void {
    this.group.removeFromParent()
    for (const bin of this.drawn) {
      for (const mesh of bin.meshes) mesh.dispose()
      bin.geometry.dispose()
    }
  }

  private write(bin: Bin): void {
    const members = bin.members
    for (const { target, data, size } of bin.attributes) {
      const out = target.array as Float32Array
      for (let k = 0; k < members.length; k++) {
        const from = members[k]! * size
        const to = k * size
        // A plain loop: `subarray` would allocate a view per instance.
        for (let e = 0; e < size; e++) out[to + e] = data[from + e]!
      }
      target.needsUpdate = true
    }
    bin.stale = false
  }

  private refreshBounds(tiles?: ReadonlySet<number>): void {
    const box = this.geometry.boundingBox!
    const reach = Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z)
    const m = this.source.matrices
    const corner = new Vector3()
    for (const bin of this.drawn) {
      if (tiles && !tiles.has(bin.tile)) continue
      const bounds = bin.box.makeEmpty()
      for (const i of bin.members) {
        const o = i * 16
        const sx = Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!)
        const sy = Math.hypot(m[o + 4]!, m[o + 5]!, m[o + 6]!)
        const sz = Math.hypot(m[o + 8]!, m[o + 9]!, m[o + 10]!)
        // A zeroed matrix hides its instance; its origin is not where it would stand.
        if (sx + sy + sz === 0) continue
        const r = reach * Math.max(sx, sz)
        const x = m[o + 12]!
        const y = m[o + 13]!
        const z = m[o + 14]!
        bounds.expandByPoint(corner.set(x - r, y + box.min.y * sy, z - r))
        bounds.expandByPoint(corner.set(x + r, y + box.max.y * sy, z + r))
      }
    }
  }
}

/** Instances whose origin is farther than `reach` across the ground from the camera are dropped in the vertex shader. */
function limitReach(material: Material, reach: number): void {
  const held = material.userData.instanceReach as { value: number } | undefined
  if (held) {
    if (held.value !== reach) throw new Error(`${material.name}: a material cannot draw instances to two distances`)
    return
  }
  const uniform = { value: reach }
  material.userData.instanceReach = uniform
  const previous = material.onBeforeCompile
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer)
    shader.uniforms.uInstanceReach = uniform
    shader.vertexShader = shader.vertexShader.replace(
      'void main() {',
      `uniform float uInstanceReach;
       void main() {
       #ifdef USE_INSTANCING
         vec3 instanceOrigin = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
         if (distance(instanceOrigin.xz, cameraPosition.xz) > uInstanceReach) {
           // Past the far plane, and every vertex of the instance at one point, so nothing is drawn.
           gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
           return;
         }
       #endif`,
    )
  }
  const key = material.customProgramCacheKey
  material.customProgramCacheKey = () => `${key.call(material)}-reach`
}

export function writeMatrix(out: Float32Array, index: number, matrix: Matrix4): void {
  out.set(matrix.elements, index * 16)
}
