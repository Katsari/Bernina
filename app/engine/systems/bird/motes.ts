/**
 * The motes round the flown eagle, in the overlay the render graph draws
 * after the temporal resolve: about 600 seeds and insects, snowflakes or
 * drizzle drops fixed in the world, stretched by how fast they pass the
 * eye. Built on first use; the overlay's camera follows the game's camera
 * every frame.
 */
import { BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, type PerspectiveCamera } from 'three/webgpu'
import { createMoteMaterial, MOTE_SEED, type MoteHandle } from '../../materials/nodes/motes'
import type { OverlayScene } from '../../render/overlay'

/** Motes in the cube, and metres along its edge. */
const COUNT = 600
const SPAN = 36
/** Seconds of passing a mote's ribbon shows, so it stretches with speed. */
const EXPOSURE = 0.025
/** m/s the air carries each kind besides the wind: seeds and insects rise (stronger in rising air), snow and drizzle fall. */
const RISE_SEEDS = 0.15
const RISE_LIFT_SCALE = 1.4
const FALL_SNOW = 1
const FALL_RAIN = 3.5

/** What the motes show this frame. */
export interface MoteAir {
  /** 0 to 1, how strongly they show. */
  strength: number
  /** Shares of seeds and insects, snowflakes and drizzle; they sum to 1. */
  seeds: number
  snow: number
  rain: number
  /** The wind, world m/s. */
  windX: number
  windZ: number
  /** Rising air at the eagle, m/s (thermals and ridge lift). */
  rising: number
  /** The eye's velocity, world m/s. */
  vx: number
  vy: number
  vz: number
  /** Radians a screen pixel spans. */
  pixel: number
  light: { r: number; g: number; b: number }
}

export class Motes {
  private handle: MoteHandle | null = null
  private mesh: Mesh | null = null
  private geometry: InstancedBufferGeometry | null = null
  private readonly drift = { x: 0, y: 0, z: 0 }

  constructor(private readonly overlay: OverlayScene) {}

  /** Makes the mesh, outside the frame loop. */
  build(): void {
    if (this.mesh) return
    const geometry = new InstancedBufferGeometry()
    // A ribbon: x along it 0 to 1, y across it -1 to 1.
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0]), 3))
    geometry.setIndex([0, 1, 2, 1, 3, 2])
    const seeds = new Float32Array(COUNT * 4)
    let s = 0x9e3779b9
    for (let i = 0; i < seeds.length; i++) {
      s ^= s << 13
      s ^= s >>> 17
      s ^= s << 5
      seeds[i] = (s >>> 0) / 4294967296
    }
    geometry.setAttribute(MOTE_SEED, new InstancedBufferAttribute(seeds, 4))
    geometry.instanceCount = COUNT
    this.geometry = geometry
    this.handle = createMoteMaterial()
    this.handle.span.value = SPAN
    this.mesh = new Mesh(geometry, this.handle.material)
    this.mesh.name = 'motes'
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    this.overlay.scene.add(this.mesh)
  }

  /** Moves the overlay's camera onto the game's, and the motes by `dt` seconds of `air`. */
  update(dt: number, camera: PerspectiveCamera, air: MoteAir): void {
    const overlay = this.overlay.camera
    overlay.copy(camera, false)
    overlay.updateMatrixWorld()
    const handle = this.handle
    const mesh = this.mesh
    if (!handle || !mesh) return
    mesh.visible = air.strength > 0.01
    handle.strength.value = air.strength
    if (!mesh.visible) return
    const up = air.seeds * (RISE_SEEDS + Math.max(0, air.rising) * RISE_LIFT_SCALE) - air.snow * FALL_SNOW - air.rain * FALL_RAIN
    const d = this.drift
    // Kept within one cube, so the numbers stay small however long the flight.
    d.x = (d.x + air.windX * dt) % SPAN
    d.y = (d.y + up * dt) % SPAN
    d.z = (d.z + air.windZ * dt) % SPAN
    handle.drift.value.set(d.x, d.y, d.z)
    handle.eye.value.copy(camera.position)
    // The ribbon lies along the mote's motion past the eye: the air's motion less the eye's.
    handle.streak.value.set((air.windX - air.vx) * EXPOSURE, (up - air.vy) * EXPOSURE, (air.windZ - air.vz) * EXPOSURE)
    handle.kinds.value.set(air.seeds, air.snow, air.rain, 0)
    handle.pixel.value = air.pixel
    handle.light.value.setRGB(air.light.r, air.light.g, air.light.b)
  }

  dispose(): void {
    this.mesh?.removeFromParent()
    this.geometry?.dispose()
    this.handle?.dispose()
    this.mesh = null
    this.geometry = null
    this.handle = null
  }
}
