/**
 * The village streets as ribbons over the ground, one mesh per cell of the
 * map, built when the camera comes near and freed when it leaves. The
 * ribbons write no depth and draw after the terrain, so where two cross the
 * bigger road (stored later) is on top and nothing flickers.
 */
import { Box3, BufferAttribute, BufferGeometry, Mesh, Vector3, type Material } from 'three/webgpu'
import type { Heightfield } from '../../terrain/heightfield'
import { raiseOverGround, STREET_DISTANCE, STREET_LIFT, type StreetCover, type Stretch } from '../../buildings/streets'
import { STREET_ATTRIBUTE, STREET_HALF_ATTRIBUTE } from '../../materials/nodes/streets'
import { staticGroup } from '../static-group'
import { fitBounds } from '../../bounds'

const END_FADE = 5
/** Cells about 1.3 km across, so a cell in reach draws no streets far past `STREET_DISTANCE`. */
const GRID = 32
const BUILD = STREET_DISTANCE + 600
const FREE = STREET_DISTANCE + 1600
const REGROUND_SLICE = 4000

interface Chunk {
  stretches: number[]
  box: Box3
  mesh: Mesh | null
  ground: Float32Array | null
  bridge: Float32Array | null
  distance: number
}

export class StreetMeshes {
  readonly group = staticGroup()
  readonly meshes: Mesh[] = []
  readonly stretches: Stretch[]
  readonly cover: StreetCover
  private readonly chunks: Chunk[] = []
  private readonly half: number
  private readonly cell: number
  private readonly queue: number[] = []
  private cursor = 0
  private readonly scratch = new Box3()
  private readonly corner = new Vector3()

  /**
   * @param stretches From `planStreets`; `cover` their cover raster.
   * @param material Not owned.
   */
  constructor(
    stretches: Stretch[],
    cover: StreetCover,
    private readonly field: Heightfield,
    private readonly material: Material,
  ) {
    this.group.name = 'streets'
    this.stretches = stretches
    this.cover = cover
    const worldSize = field.size * field.metresPerPixel
    this.half = worldSize / 2
    this.cell = worldSize / GRID
    for (let k = 0; k < GRID * GRID; k++) {
      this.chunks.push({ stretches: [], box: new Box3(), mesh: null, ground: null, bridge: null, distance: Infinity })
    }
    this.stretches.forEach((s, i) => {
      const chunk = this.chunks[this.chunkOf(s.centre[0]!, s.centre[1]!)]!
      chunk.stretches.push(i)
      for (let k = 0; k < s.half.length; k++) {
        for (const e of [s.left, s.right]) {
          chunk.box.expandByPoint(this.corner.set(e[k * 2]!, 0, e[k * 2 + 1]!))
        }
      }
    })
  }

  private chunkOf(x: number, z: number): number {
    const c = Math.min(GRID - 1, Math.max(0, Math.floor((x + this.half) / this.cell)))
    const r = Math.min(GRID - 1, Math.max(0, Math.floor((z + this.half) / this.cell)))
    return r * GRID + c
  }

  update(x: number, z: number): void {
    for (const chunk of this.chunks) {
      if (chunk.stretches.length === 0) continue
      const b = chunk.box
      const dx = Math.max(b.min.x - x, 0, x - b.max.x)
      const dz = Math.max(b.min.z - z, 0, z - b.max.z)
      chunk.distance = Math.hypot(dx, dz)
      if (chunk.mesh) chunk.mesh.visible = chunk.distance < STREET_DISTANCE
      if (!chunk.mesh && chunk.distance < BUILD) {
        this.build(chunk)
        this.group.add(chunk.mesh!)
      } else if (chunk.mesh && chunk.distance > FREE) {
        chunk.mesh.removeFromParent()
        chunk.mesh.geometry.dispose()
        this.meshes.splice(this.meshes.indexOf(chunk.mesh), 1)
        chunk.mesh = null
        chunk.ground = null
        chunk.bridge = null
        const k = this.chunks.indexOf(chunk)
        const q = this.queue.indexOf(k)
        if (q >= 0) {
          this.queue.splice(q, 1)
          if (q === 0) this.cursor = 0
        }
      }
    }
  }

  private build(chunk: Chunk): void {
    let vertices = 0
    let indices = 0
    for (const i of chunk.stretches) {
      const n = this.stretches[i]!.half.length
      const across = this.across(this.stretches[i]!)
      vertices += n * across
      indices += (n - 1) * (across - 1) * 6
    }
    const position = new Float32Array(vertices * 3)
    const street = new Float32Array(vertices * 4)
    const half = new Float32Array(vertices)
    const ground = new Float32Array(vertices * 2)
    const bridge = new Float32Array(vertices * 5).fill(NaN)
    const index = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices)
    let v = 0
    let t = 0
    for (const i of chunk.stretches) {
      const s = this.stretches[i]!
      const n = s.half.length
      const across = this.across(s)
      const length = s.along[n - 1]!
      for (let k = 0; k < n; k++) {
        const fadeIn = s.openStart ? s.along[k]! : Infinity
        const fadeOut = s.openEnd ? length - s.along[k]! : Infinity
        for (let j = 0; j < across; j++) {
          const f = j / (across - 1)
          ground[v * 2] = s.left[k * 2]! + (s.right[k * 2]! - s.left[k * 2]!) * f
          ground[v * 2 + 1] = s.left[k * 2 + 1]! + (s.right[k * 2 + 1]! - s.left[k * 2 + 1]!) * f
          street.set([f * 2 - 1, s.surface + (s.main ? 8 : 0), s.along[k]!, Math.min(fadeIn, fadeOut, 1e4) / END_FADE], v * 4)
          half[v] = s.half[k]!
          if (s.bridge) {
            // A deck from ground to ground, not draped into the gap it spans.
            bridge.set([s.centre[0]!, s.centre[1]!, s.centre[(n - 1) * 2]!, s.centre[(n - 1) * 2 + 1]!, length > 0 ? s.along[k]! / length : 0], v * 5)
          }
          if (k + 1 < n && j + 1 < across) {
            const a = v
            const b = v + 1
            const c = v + across
            const d = v + across + 1
            index.set([a, b, c, b, d, c], t)
            t += 6
          }
          v++
        }
      }
    }
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(position, 3))
    geometry.setAttribute('normal', new BufferAttribute(new Float32Array(vertices * 3), 3))
    geometry.setAttribute(STREET_ATTRIBUTE, new BufferAttribute(street, 4))
    geometry.setAttribute(STREET_HALF_ATTRIBUTE, new BufferAttribute(half, 1))
    geometry.setIndex(new BufferAttribute(index, 1))
    chunk.ground = ground
    chunk.bridge = bridge
    const mesh = new Mesh(geometry, this.material)
    mesh.name = 'streets'
    mesh.matrixAutoUpdate = false
    mesh.receiveShadow = true
    mesh.visible = chunk.distance < STREET_DISTANCE
    // After the terrain, which they do not hide from depth.
    mesh.renderOrder = 1
    chunk.mesh = mesh
    this.meshes.push(mesh)
    this.snap(chunk, 0, vertices)
    this.finishSnap(chunk)
  }

  private across(s: Stretch): number {
    let widest = 0
    for (let k = 0; k < s.half.length; k++) widest = Math.max(widest, s.half[k]!)
    return widest > 3 ? 5 : widest > 1.5 ? 3 : 2
  }

  private snap(chunk: Chunk, from: number, to: number): void {
    const position = chunk.mesh!.geometry.getAttribute('position').array as Float32Array
    const g = chunk.ground!
    const br = chunk.bridge!
    const field = this.field
    for (let v = from; v < to; v++) {
      const x = g[v * 2]!
      const z = g[v * 2 + 1]!
      let y: number
      if (Number.isNaN(br[v * 5]!)) {
        y = field.sampleHeight(x, z)
      } else {
        const y0 = field.sampleHeight(br[v * 5]!, br[v * 5 + 1]!)
        const y1 = field.sampleHeight(br[v * 5 + 2]!, br[v * 5 + 3]!)
        y = Math.max(y0 + (y1 - y0) * br[v * 5 + 4]!, field.sampleHeight(x, z))
      }
      position[v * 3] = x
      position[v * 3 + 1] = y + STREET_LIFT
      position[v * 3 + 2] = z
    }
  }

  private finishSnap(chunk: Chunk): void {
    const geometry = chunk.mesh!.geometry
    const field = this.field
    raiseOverGround(geometry.getAttribute('position').array as Float32Array, geometry.getIndex()!.array, (x, z) => field.sampleHeight(x, z), STREET_LIFT)
    geometry.getAttribute('position').needsUpdate = true
    geometry.computeVertexNormals()
    fitBounds(geometry)
    const bb = geometry.boundingBox!
    chunk.box.min.y = bb.min.y
    chunk.box.max.y = bb.max.y
  }

  heightsChanged(x0: number, z0: number, x1: number, z1: number): void {
    this.scratch.min.set(x0, -Infinity, z0)
    this.scratch.max.set(x1, Infinity, z1)
    this.chunks.forEach((chunk, k) => {
      if (!chunk.mesh || !chunk.box.intersectsBox(this.scratch)) return
      if (!this.queue.includes(k)) this.queue.push(k)
    })
  }

  reground(deadline: number): void {
    while (this.queue.length > 0) {
      const chunk = this.chunks[this.queue[0]!]!
      const total = chunk.ground!.length / 2
      while (this.cursor < total) {
        const to = Math.min(total, this.cursor + REGROUND_SLICE)
        this.snap(chunk, this.cursor, to)
        this.cursor = to
        if (performance.now() > deadline) return
      }
      this.finishSnap(chunk)
      this.queue.shift()
      this.cursor = 0
    }
  }

  regroundPending(): number {
    return this.queue.length
  }

  get drawn(): number {
    return this.meshes.filter((m) => m.visible).length
  }

  dispose(): void {
    for (const m of this.meshes) {
      m.geometry.dispose()
      m.removeFromParent()
    }
  }
}
