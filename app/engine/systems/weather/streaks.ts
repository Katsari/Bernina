/** Speed lines at the screen edges when the flyer goes fast, and the camera speed that drives them. */
import { InstancedBufferAttribute, InstancedBufferGeometry, Mesh, PlaneGeometry, Vector3, type Group, type MeshBasicNodeMaterial } from 'three/webgpu'
import { createStreakMaterial, createStreakUniforms, STREAK_SEED, type StreakUniforms } from '../../materials/nodes/weather'
import type { MaterialHandle } from '../../materials/nodes/handle'
import { STREAK_COUNT } from '../../weather/streaks'

/** xorshift32. */
function nextRandom(seed: number): number {
  seed ^= seed << 13
  seed ^= seed >>> 17
  seed ^= seed << 5
  return seed >>> 0
}

/** The camera's speed, eased over 0.3 s, m/s. */
export class CameraSpeed {
  private readonly last = new Vector3()
  speed = 0

  /** Every frame. Allocates nothing. */
  update(dt: number, position: Vector3): void {
    if (dt > 0) {
      const moved = position.distanceTo(this.last) / dt
      // A cut or teleport is not speed.
      this.speed += (Math.min(moved, 400) - this.speed) * (1 - Math.exp(-dt / 0.3))
    }
    this.last.copy(position)
  }
}

export class SpeedStreaks {
  private readonly geometry = new InstancedBufferGeometry()
  private readonly uniforms: StreakUniforms = createStreakUniforms()
  private readonly handle: MaterialHandle<MeshBasicNodeMaterial>
  private readonly mesh: Mesh
  private clock = 0
  private shown = 0

  constructor(group: Group) {
    const quad = new PlaneGeometry(1, 1)
    this.geometry.index = quad.index
    this.geometry.setAttribute('position', quad.getAttribute('position'))
    const seeds = new Float32Array(STREAK_COUNT * 3)
    let seed = 0x1b873593
    for (let k = 0; k < seeds.length; k++) {
      seed = nextRandom(seed)
      seeds[k] = seed / 4294967296
    }
    this.geometry.setAttribute(STREAK_SEED, new InstancedBufferAttribute(seeds, 3))
    this.geometry.instanceCount = STREAK_COUNT
    this.handle = createStreakMaterial(this.uniforms)
    this.mesh = new Mesh(this.geometry, this.handle.material)
    this.mesh.name = 'speed-streaks'
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    // Over everything, the last thing drawn.
    this.mesh.renderOrder = 1000
    group.add(this.mesh)
  }

  get on(): boolean {
    return this.mesh.visible
  }

  /** Every frame. Allocates nothing. @param target From `streakStrength`, or 0 when off. */
  update(dt: number, target: number, aspect: number, height: number): void {
    // Eased, so a burst of speed does not flash them on.
    this.shown += (target - this.shown) * (1 - Math.exp(-dt / 0.35))
    if (this.shown < 0.01 && target === 0) this.shown = 0
    this.clock = (this.clock + dt) % 600
    const u = this.uniforms
    u.time.value = this.clock
    u.strength.value = this.shown
    u.aspect.value = aspect
    u.height.value = Math.max(height, 1)
    this.mesh.visible = this.shown > 0
  }

  dispose(): void {
    this.geometry.dispose()
    this.handle.dispose()
  }
}
