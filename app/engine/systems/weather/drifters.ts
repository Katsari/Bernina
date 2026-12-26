/**
 * Small life in the air: pollen and dust that glow in sunbeams on fair
 * days, and leaves falling in autumn. Instanced quads in boxes that wrap
 * round the camera, carried by the one wind; the CPU writes a few uniforms
 * a frame. Few and soft, so they fill still air without noise.
 */
import { InstancedBufferAttribute, InstancedBufferGeometry, Mesh, PlaneGeometry, Vector3, type Group, type MeshBasicNodeMaterial } from 'three/webgpu'
import {
  createLeafMaterial, createLeafUniforms, createMoteMaterial, createMoteUniforms, DRIFTER_SEED, type LeafUniforms, type MoteUniforms,
} from '../../materials/nodes/weather'
import type { MaterialHandle } from '../../materials/nodes/handle'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { hexToLinear } from '../../lighting/color-script'
import { AIR_LOOK } from '../../painterly/look/air'
import { seeds } from '../../weather/rain'

const look = AIR_LOOK.particles
/** Share of the wind the motes and leaves take: they ride the air near the ground, under the open wind. */
const AIR_SHARE = 0.5
/** Seconds after which the sway clock wraps; each mote and leaf then jumps once, too small to notice. */
const TIME_WRAP = 3600

function drifterField(count: number, salt: number): InstancedBufferGeometry {
  const quad = new PlaneGeometry(1, 1)
  const geometry = new InstancedBufferGeometry()
  geometry.index = quad.index
  geometry.setAttribute('position', quad.getAttribute('position'))
  geometry.setAttribute(DRIFTER_SEED, new InstancedBufferAttribute(seeds(count, salt, 4), 4))
  geometry.instanceCount = 0
  quad.dispose()
  return geometry
}

function wrapInto(offset: Vector3, x: number, y: number, z: number, side: number): void {
  offset.set((((offset.x + x) % side) + side) % side, (((offset.y + y) % side) + side) % side, (((offset.z + z) % side) + side) % side)
}

/** What the air carries this frame. */
export interface DriftersInput {
  /** Wind on the particles, m/s, world x and z. */
  windX: number
  windZ: number
  /** Share of the motes shown, 0 to 1. */
  motes: number
  /** Share of the leaves shown, 0 to 1. */
  leaves: number
  /** World size of one screen pixel one metre from the camera. */
  pixel: number
}

export class Drifters {
  private readonly moteGeometry = drifterField(look.motes, 11)
  private readonly leafGeometry = drifterField(look.leaves, 12)
  private readonly moteUniforms: MoteUniforms = createMoteUniforms(look.moteRadius)
  private readonly leafUniforms: LeafUniforms = createLeafUniforms(look.leafRadius)
  private readonly moteHandle: MaterialHandle<MeshBasicNodeMaterial>
  private readonly leafHandle: MaterialHandle<MeshBasicNodeMaterial>
  private readonly moteMesh: Mesh
  private readonly leafMesh: Mesh
  private time = 0

  constructor(group: Group, frame: FrameUniforms) {
    const m = this.moteUniforms
    m.count.value = look.motes
    m.size.value = look.moteSize
    m.shade.value = look.moteShade
    m.beam.value = look.moteBeam
    m.beamTightness.value = look.moteBeamTightness
    m.color.value.fromArray(hexToLinear(look.pollen))
    const l = this.leafUniforms
    l.count.value = look.leaves
    l.size.value = look.leafSize
    l.gold.value.fromArray(hexToLinear(look.leafGold))
    l.rust.value.fromArray(hexToLinear(look.leafRust))
    this.moteHandle = createMoteMaterial(frame, m)
    this.leafHandle = createLeafMaterial(frame, l)
    this.moteMesh = this.mesh(this.moteGeometry, this.moteHandle, 'pollen-dust')
    this.leafMesh = this.mesh(this.leafGeometry, this.leafHandle, 'falling-leaves')
    group.add(this.moteMesh, this.leafMesh)
  }

  private mesh(geometry: InstancedBufferGeometry, handle: MaterialHandle<MeshBasicNodeMaterial>, name: string): Mesh {
    const mesh = new Mesh(geometry, handle.material)
    mesh.name = name
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.renderOrder = 10
    return mesh
  }

  /** Every frame. Allocates nothing. */
  update(dt: number, input: DriftersInput): void {
    this.time = (this.time + dt) % TIME_WRAP
    const windX = input.windX * AIR_SHARE * dt
    const windZ = input.windZ * AIR_SHARE * dt

    const m = this.moteUniforms
    const motes = Math.min(Math.max(input.motes, 0), 1)
    this.moteGeometry.instanceCount = motes > 0 ? Math.min(look.motes, Math.ceil(look.motes * (motes + 0.05))) : 0
    this.moteMesh.visible = motes > 0
    if (motes > 0) {
      m.shown.value = motes
      m.time.value = this.time
      m.pixel.value = input.pixel
      wrapInto(m.offset.value, windX, 0, windZ, look.moteRadius * 2)
    }

    const l = this.leafUniforms
    const leaves = Math.min(Math.max(input.leaves, 0), 1)
    this.leafGeometry.instanceCount = leaves > 0 ? Math.min(look.leaves, Math.ceil(look.leaves * (leaves + 0.05))) : 0
    this.leafMesh.visible = leaves > 0
    if (leaves > 0) {
      l.shown.value = leaves
      l.time.value = this.time
      wrapInto(l.offset.value, windX, -look.leafFall * dt, windZ, look.leafRadius * 2)
    }
  }

  get drawn(): number {
    return (this.moteMesh.visible ? this.moteGeometry.instanceCount : 0) + (this.leafMesh.visible ? this.leafGeometry.instanceCount : 0)
  }

  dispose(): void {
    this.moteMesh.removeFromParent()
    this.leafMesh.removeFromParent()
    this.moteGeometry.dispose()
    this.leafGeometry.dispose()
    this.moteHandle.dispose()
    this.leafHandle.dispose()
  }
}
