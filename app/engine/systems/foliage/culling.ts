/**
 * GPU culling of one tree species' draws. Every frame a compute pass walks
 * the pages each draw lists (`FoliageLayers.collect`), keeps the instances
 * the draw really shows (its distance band, the rank thinning and the view
 * frustum, which a casting draw's tree meets if its shadow does) and
 * appends them to the draw's
 * region of a slot buffer, counting them into its indirect draw arguments.
 * The draws then run only the instances they show, instead of whole pages
 * of mostly hidden ones.
 *
 * Needs compute shaders and atomics, so only the WebGPU backend uses it.
 */
import { Frustum, IndirectStorageBufferAttribute, Matrix4, StorageBufferAttribute, Vector4, type Camera, type ComputeNode, type Node, type UniformNode, type Vector3, type WebGPURenderer } from 'three/webgpu'
import { Fn, If, Return, atomicAdd, dot, float, instanceIndex, max, min, pow, storage, uint, uniform, uniformArray, vec3 } from 'three/tsl'
import type { GpuDraw, GpuPool } from './buffers'
import { instanceLife, readSlot, type InstanceFade } from '../../materials/nodes/lib/instances'
import { perFrame } from '../../materials/nodes/lib/per-frame'
import { releaseStorage } from './storage'

export interface CulledDraw {
  gpu: GpuDraw
  fade: InstanceFade
  /** Vertices the draw sends per instance. */
  vertices: number
  /** Whether the view frustum culls the draw's instances. */
  frustum: boolean
  /** A caster is kept while its shadow on the ground can still reach the view, even with the tree out of it. */
  casts: boolean
  /** Impostors grow past this distance, metres, to make up for the thinning; 0 for none. */
  growFrom: number
}

/** Metres at scale 1: a sphere this far round a point 9 m up the trunk holds any tree. */
const TREE_RADIUS = 18
const TREE_MIDDLE = 9
/** Metres: the longest shadow a caster is kept for, so a low sun does not keep a whole ring of trees. */
const SHADOW_REACH = 160

export class SpeciesCulling {
  /** The kept slots, `capacity` per draw, draw by draw. */
  readonly slots: StorageBufferAttribute
  /** Four arguments per draw: vertices, instances, first vertex, first instance. */
  readonly indirect: IndirectStorageBufferAttribute
  readonly capacity: number
  private readonly kernel: ComputeNode
  private readonly listed: UniformNode<'vec4', Vector4>
  private readonly planes: Vector4[]
  private readonly planesNode: ReturnType<typeof uniformArray<'vec4'>>
  private readonly frustum = new Frustum()
  private readonly matrix = new Matrix4()
  /** Instances each draw showed, read back from the GPU a few times a second; -1 before the first read. */
  readonly shown: number[]
  private reading = false

  /** @param sun Unit vector toward the light that casts the shadows. */
  constructor(pool: GpuPool, readonly draws: CulledDraw[], eye: UniformNode<'vec3', Vector3>, sun: UniformNode<'vec3', Vector3>) {
    this.capacity = pool.pool.capacity * pool.pool.pageSize
    this.slots = new StorageBufferAttribute(new Uint32Array(this.capacity * draws.length), 1)
    this.indirect = new IndirectStorageBufferAttribute(new Uint32Array(draws.length * 4), 4)
    this.shown = draws.map(() => -1)
    this.listed = perFrame(uniform(new Vector4()))
    this.planes = Array.from({ length: 6 }, () => new Vector4())
    this.planesNode = perFrame(uniformArray<'vec4'>(this.planes, 'vec4'))
    const counts = storage(this.indirect, 'uint', this.indirect.count * 4).toAtomic()
    const slots = storage(this.slots, 'uint', this.slots.count)
    const size = pool.pool.pageSize
    const listed = this.listed
    const planes = this.planesNode
    const capacity = this.capacity

    this.kernel = Fn(() => {
      const t = instanceIndex
      If(t.greaterThanEqual(uint(listed.w)), () => {
        Return()
      })
      let start: Node<'uint'> = uint(0)
      draws.forEach((draw, k) => {
        const count = uint(k === 0 ? listed.x : k === 1 ? listed.y : listed.z)
        const from = start
        If(t.greaterThanEqual(from).and(t.lessThan(from.add(count))), () => {
          const local = t.sub(from)
          const list = storage(draw.gpu.pages, 'uint', draw.gpu.pages.count).toReadOnly()
          const slot = list.element(local.div(size)).mul(size).add(local.mod(size))
          const read = readSlot(pool, slot)
          const life = instanceLife(read, eye, draw.fade)
          const keep = life.shown.greaterThan(0.5).toVar()
          if (draw.frustum) {
            const grow = draw.growFrom > 0 ? pow(max(life.distance.div(draw.growFrom), 1), 0.35) : float(1)
            const reach = life.scale.mul(grow)
            let centre: Node<'vec3'> = read.base.add(vec3(0, reach.mul(TREE_MIDDLE), 0))
            let radius: Node<'float'> = reach.mul(TREE_RADIUS)
            if (draw.casts) {
              // The sphere grows to hold the crown's shadow from the crown down to the ground, away from the sun.
              const along = min(reach.mul(TREE_MIDDLE).div(max(sun.y, 0.05)), SHADOW_REACH)
              centre = centre.sub(sun.mul(along.mul(0.5)))
              radius = radius.add(along.mul(0.5))
            }
            for (let p = 0; p < 6; p++) {
              const plane = planes.element(p)
              keep.assign(keep.and(dot(plane.xyz, centre).add(plane.w).greaterThan(radius.negate())))
            }
          }
          If(keep, () => {
            const at = atomicAdd(counts.element(k * 4 + 1), uint(1))
            slots.element(at.add(k * capacity)).assign(slot)
          })
        })
        start = from.add(count)
      })
    })().compute(this.capacity * draws.length)
    this.kernel.setName('foliage-cull')
  }

  /** The draw arguments' region and the slot region of draw `k`, for its material and geometry. */
  region(k: number): { slots: StorageBufferAttribute; region: number; offset: number } {
    return { slots: this.slots, region: k * this.capacity, offset: k * 16 }
  }

  /** Culls against `camera` for this frame. Call after the page lists were sent. */
  frame(renderer: WebGPURenderer, camera: Camera): void {
    let total = 0
    const counts = [0, 0, 0]
    this.draws.forEach((draw, k) => {
      counts[k] = draw.gpu.draw.count * draw.gpu.pool.pool.pageSize
      total += counts[k]!
      const args = this.indirect.array as Uint32Array
      args[k * 4] = draw.vertices
      args[k * 4 + 1] = 0
      args[k * 4 + 2] = 0
      args[k * 4 + 3] = 0
    })
    this.indirect.needsUpdate = true
    this.listed.value.set(counts[0]!, counts[1]!, counts[2]!, total)
    this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.matrix)
    this.frustum.planes.forEach((plane, p) => this.planes[p]!.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant))
    if (total > 0) renderer.compute(this.kernel, total)
  }

  /** Reads the kept counts back for the stats; at most one read at a time. */
  readBack(renderer: WebGPURenderer): void {
    if (this.reading) return
    this.reading = true
    renderer.getArrayBufferAsync(this.indirect).then((buffer) => {
      const args = new Uint32Array(buffer)
      this.draws.forEach((_, k) => (this.shown[k] = args[k * 4 + 1]!))
    }).catch(() => {}).finally(() => {
      this.reading = false
    })
  }

  dispose(renderer: WebGPURenderer): void {
    this.kernel.dispose()
    releaseStorage(renderer, this.slots)
    releaseStorage(renderer, this.indirect)
  }
}
