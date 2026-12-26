/**
 * The GPU side of the foliage pools and draws: storage buffers that take
 * only the pages written since the last frame and the page lists of each
 * tick, and the instanced geometries the draws repeat.
 */
import { BufferAttribute, InstancedBufferGeometry, StorageBufferAttribute, type WebGPURenderer } from 'three/webgpu'
import type { PagePool } from '../../foliage/pages'
import type { Draw } from '../../foliage/layers'
import { BLADES_PER_TUFT, SEED_STALKS } from '../../foliage/grass-map'
import type { RockShape } from '../../foliage/rock-shapes'
import type { InstancePages } from '../../materials/nodes/lib/instances'
import { releaseStorage } from './storage'

/** One pool's slots on the GPU. */
export class GpuPool {
  readonly instances: StorageBufferAttribute
  readonly kinds: StorageBufferAttribute
  /** Pages sent since the pool was made. */
  pagesSent = 0

  constructor(readonly pool: PagePool) {
    this.instances = new StorageBufferAttribute(pool.instances, 4)
    this.kinds = new StorageBufferAttribute(pool.kinds, 1)
  }

  /** Queues the pages written since the last call for upload. */
  send(): void {
    const sent = this.pool.flush((page) => {
      const size = this.pool.pageSize
      this.instances.addUpdateRange(page * size * 4, size * 4)
      this.kinds.addUpdateRange(page * size, size)
    })
    if (sent === 0) return
    this.pagesSent += sent
    this.instances.needsUpdate = true
    this.kinds.needsUpdate = true
  }

  dispose(renderer: WebGPURenderer): void {
    releaseStorage(renderer, this.instances)
    releaseStorage(renderer, this.kinds)
  }
}

/** One draw's page list on the GPU. */
export class GpuDraw {
  readonly pages: StorageBufferAttribute

  constructor(readonly draw: Draw, readonly pool: GpuPool) {
    this.pages = new StorageBufferAttribute(draw.list, 1)
  }

  get inputs(): InstancePages {
    return { instances: this.pool.instances, kinds: this.pool.kinds, pages: this.pages, pageSize: this.pool.pool.pageSize }
  }

  /** Sends the list `collect` built; returns the instances to draw. */
  send(): number {
    if (this.draw.count > 0) {
      this.pages.addUpdateRange(0, this.draw.count)
      this.pages.needsUpdate = true
    }
    return this.draw.count * this.draw.pool.pageSize
  }

  dispose(renderer: WebGPURenderer): void {
    releaseStorage(renderer, this.pages)
  }
}

function instancedGeometry(position: Float32Array, extra: Record<string, BufferAttribute> = {}, index: BufferAttribute | null = null): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(position, 3))
  for (const [name, attribute] of Object.entries(extra)) geometry.setAttribute(name, attribute)
  if (index) geometry.setIndex(index)
  geometry.instanceCount = 0
  return geometry
}

/** Blank vertices: the tree material reads each one's real data from the packed shapes by its number. */
export function treeGeometry(vertices: number): InstancedBufferGeometry {
  return instancedGeometry(new Float32Array(vertices * 3))
}

/** A unit card standing on its base: x from -0.5 to 0.5, y from 0 to 1. */
export function cardGeometry(): InstancedBufferGeometry {
  // Unindexed, so a culled draw takes the same four indirect arguments as the plants.
  const position = new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0])
  return instancedGeometry(position)
}

export function rockGeometry(shape: RockShape): InstancedBufferGeometry {
  return instancedGeometry(shape.position, { normal: new BufferAttribute(shape.normal, 3), color: new BufferAttribute(shape.color, 3) })
}

/**
 * One tuft of blades. `aBlade`: the blade's place in the tuft (x, y, each
 * -0.5 to 0.5 of its spread), a random number (z), and its number in the
 * tuft (w), which the outer rings use to keep only the first few. A blade
 * is a strip and its pointed tip; `position` x runs across it (-1 to 1) and
 * y up it (0 to 1). After the blades come the flowering stalks and the
 * flower, numbered `BLADES_PER_TUFT` on: each a stem, then its head as a
 * card (`w` plus one half) whose corners `position` holds. The heads are a
 * draw of their own, the only one cut to a shape, so the blades keep
 * their early depth test.
 */
export function bladeGeometry(part: 'blades' | 'heads'): InstancedBufferGeometry {
  const position: number[] = []
  const blade: number[] = []
  let seed = 0x2f6b
  const rand = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
    return seed / 0x80000000
  }
  const Y1 = 0.36
  const Y2 = 0.7
  const strip = [
    [-1, 0, 0], [1, 0, 0], [1, Y1, 0], [-1, 0, 0], [1, Y1, 0], [-1, Y1, 0],
    [-1, Y1, 0], [1, Y1, 0], [1, Y2, 0], [-1, Y1, 0], [1, Y2, 0], [-1, Y2, 0],
    // z is 1 on the top triangle, which the outer rings draw alone.
    [-1, Y2, 1], [1, Y2, 1], [0, 1, 1],
  ] as const
  for (let b = 0; b < BLADES_PER_TUFT && part === 'blades'; b++) {
    // A low-discrepancy sequence, so the first few blades of a thinned tuft still spread over it.
    const ox = ((0.5 + b * 0.7548777 + (rand() - 0.5) * 0.2) % 1) - 0.5
    const oz = ((0.5 + b * 0.5698403 + (rand() - 0.5) * 0.2) % 1) - 0.5
    const r = rand()
    for (const [x, y, z] of strip) {
      position.push(x, y, z)
      blade.push(ox, oz, r, b)
    }
  }
  const card = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]] as const
  for (let k = 0; k < SEED_STALKS + 1; k++) {
    const angle = k * 2.4 + 0.7
    const ox = Math.cos(angle) * 0.12
    const oz = Math.sin(angle) * 0.12
    const r = rand()
    if (part === 'blades') {
      for (const [x, y] of [[-1, 0], [1, 0], [0, 1]] as const) {
        position.push(x, y, 0)
        blade.push(ox, oz, r, BLADES_PER_TUFT + k)
      }
    } else {
      for (const [x, y] of card) {
        position.push(x, y, 0)
        blade.push(ox, oz, r, BLADES_PER_TUFT + k + 0.5)
      }
    }
  }
  return instancedGeometry(new Float32Array(position), { aBlade: new BufferAttribute(new Float32Array(blade), 4) })
}
