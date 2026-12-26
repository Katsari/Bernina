/**
 * Lakes, rivers and their banks. Every lake is one mesh and one draw call
 * reading the depth atlas; each river and stream is its own ribbon, streams
 * drawn only near the camera. When the drawn ground changes, the atlas rows
 * over it are refilled and uploaded, the ribbons re-laid on the new ground,
 * and the banks there rebuilt.
 */
import { DataTexture, DataUtils, HalfFloatType, LinearFilter, Mesh, RGBAFormat, type MeshPhysicalNodeMaterial } from 'three/webgpu'
import { createWaterMaterial, createWaterUniforms, type WaterUniforms } from '../../materials/nodes/water'
import type { MaterialHandle } from '../../materials/nodes/handle'
import type { DepthAtlas } from '../../water/depth-atlas'
import { buildLakeGeometry } from '../../water/lakes'
import { resnap, type DrawnGround, type RiverRibbon } from '../../water/rivers'
import { advanceLakeDrift, createLakeDrift, type LakeDrift } from '../../water/surface'
import type { Heightfield } from '../../terrain/heightfield'
import type { ChannelPlan } from '../../water/channel'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { FrameContext, System, SystemContext } from '../system'
import { RiverBanks } from './banks'
import { staticGroup } from '../static-group'

/** Channels per atlas texel: depth, shore distance, drawn-ground depth, river calm. */
const CHANNELS = 4
/**
 * Streams are drawn within this distance of the camera, in metres, measured
 * to their box: a 2 m stream past it is under a pixel wide.
 */
const STREAM_DISTANCE = 3500
/** ms a frame for building bank strips. */
const BANK_BUILD_MS = 1.5
/** ms a frame for following changed ground: the atlas, the ribbons and the banks over it. */
const GROUND_MS = 1.5

interface River {
  ribbon: RiverRibbon
  mesh: Mesh
}

/** What `init` made; null until then. */
interface Live {
  frame: FrameUniforms
  atlas: DepthAtlas
  field: Heightfield
  ground: DrawnGround
  channels: ChannelPlan
  texture: DataTexture
  texels: Uint16Array
  uniforms: WaterUniforms
  lakeMaterial: MaterialHandle<MeshPhysicalNodeMaterial>
  riverMaterial: MaterialHandle<MeshPhysicalNodeMaterial>
  lakes: Mesh
  rivers: River[]
  banks: RiverBanks
}

export class WaterSystem implements System {
  readonly name = 'water'
  private readonly group = staticGroup()
  private live: Live | null = null
  private readonly drift = createLakeDrift()
  /**
   * World boxes of ground changed and not yet followed, four numbers each
   * (x0, z0, x1, z1). Kept apart rather than joined, since two chunks on
   * either side of the camera would join into a box kilometres wide.
   */
  private readonly changed: number[] = []
  private stopGround: (() => void) | null = null
  private stopBanks: (() => void) | null = null
  private stopFollow: (() => void) | null = null
  private stopCover: (() => void) | null = null
  private atlasUploads = 0
  riversInView = 0

  async init(context: SystemContext): Promise<void> {
    const { data, scene, uniforms: frame, events, streaming } = context
    const atlas = data.atlas
    atlas.fillDepth(data.field)
    const texels = new Uint16Array(atlas.width * atlas.height * CHANNELS)
    for (let k = 0; k < atlas.width * atlas.height; k++) {
      texels[k * CHANNELS + 1] = DataUtils.toHalfFloat(atlas.shore[k]!)
      texels[k * CHANNELS + 3] = DataUtils.toHalfFloat(atlas.calm[k]!)
    }
    const texture = new DataTexture(texels, atlas.width, atlas.height, RGBAFormat, HalfFloatType)
    texture.name = 'water-depth-atlas'
    texture.minFilter = LinearFilter
    texture.magFilter = LinearFilter
    texture.generateMipmaps = false
    const uniforms = createWaterUniforms(texture)
    const lakeMaterial = createWaterMaterial(frame, uniforms, 'lake')
    const riverMaterial = createWaterMaterial(frame, uniforms, 'river')

    const lakes = new Mesh(buildLakeGeometry(data.lakes, atlas), lakeMaterial.material)
    lakes.name = 'lakes'
    lakes.receiveShadow = true
    lakes.matrixAutoUpdate = false
    // Among the blended meshes, lakes first, then rivers: a river's end fades out over the lake it runs into.
    lakes.renderOrder = -1
    this.group.add(lakes)

    const ground: DrawnGround = { height: context.heightAt }
    const rivers: River[] = []
    for (const ribbon of data.ribbons) {
      resnap(ribbon, data.field, -Infinity, -Infinity, Infinity, Infinity, ground, data.channels)
      const mesh = new Mesh(ribbon.geometry, riverMaterial.material)
      mesh.name = `river-${ribbon.name}`
      mesh.receiveShadow = true
      mesh.matrixAutoUpdate = false
      mesh.renderOrder = -0.5
      mesh.visible = ribbon.chunk < 0
      rivers.push({ ribbon, mesh })
      this.group.add(mesh)
    }
    const lakeSurface = (x: number, z: number): number => {
      const shore = atlas.shoreSmooth(x, z)
      return shore.d > 0 && shore.rect >= 0 ? atlas.rects[shore.rect]!.surface : Number.NaN
    }
    // Banks keep off houses, streets and roads (`SystemContext.covered`).
    const banks = new RiverBanks(context.uniforms, data.ribbons, ground, lakeSurface, data.line, context.covered, data.channels)
    this.group.add(banks.group)

    const live: Live = { frame, atlas, field: data.field, ground, channels: data.channels, texture, texels, uniforms, lakeMaterial, riverMaterial, lakes, rivers, banks }
    this.writeDepth(live, 0, 0, atlas.width - 1, atlas.height - 1)
    this.live = live
    this.group.name = 'water'
    scene.add(this.group)
    this.stopGround = events.on('groundChanged', ({ x0, z0, x1, z1 }) => this.queueChange(x0, z0, x1, z1))
    // Houses arriving narrow the rivers between them and take the ground banks stood on.
    this.stopCover = events.on('coverChanged', ({ x0, z0, x1, z1 }) => this.queueChange(x0, z0, x1, z1))
    this.stopBanks = streaming.schedule(() => banks.step(), BANK_BUILD_MS, 'water banks')
    this.stopFollow = streaming.schedule(() => this.followGround(), GROUND_MS, 'water ground')
  }

  /** Metres the lake ripple patterns have drifted, as `advanceLakeDrift` lays them out. */
  get lakeDrift(): Readonly<LakeDrift> {
    return this.drift
  }

  update(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    const { windDirection, windStrength } = live.frame
    advanceLakeDrift(this.drift, windDirection.value.x, windDirection.value.y, windStrength.value, frame.dt)
    const u = live.uniforms
    u.lakeDrift.value.set(this.drift[0]!, this.drift[1]!)
    u.fineDrift.value.set(this.drift[2]!, this.drift[3]!)
    u.pawDrift.value.set(this.drift[4]!, this.drift[5]!)
  }

  tick(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    const { x, z } = frame.camera.position
    let inView = 0
    for (const { ribbon, mesh } of live.rivers) {
      if (ribbon.chunk >= 0) {
        const b = ribbon.box
        mesh.visible = Math.hypot(Math.max(b[0]! - x, 0, x - b[2]!), Math.max(b[1]! - z, 0, z - b[3]!)) < STREAM_DISTANCE
      }
      if (mesh.visible) inView++
    }
    this.riversInView = inView
    live.banks.update(x, z)
  }

  /** Adds the box to the queue, into a queued box it overlaps if there is one. */
  private queueChange(x0: number, z0: number, x1: number, z1: number): void {
    const q = this.changed
    for (let k = 0; k < q.length; k += 4) {
      if (x0 > q[k + 2]! || x1 < q[k]! || z0 > q[k + 3]! || z1 < q[k + 1]!) continue
      q[k] = Math.min(q[k]!, x0)
      q[k + 1] = Math.min(q[k + 1]!, z0)
      q[k + 2] = Math.max(q[k + 2]!, x1)
      q[k + 3] = Math.max(q[k + 3]!, z1)
      return
    }
    q.push(x0, z0, x1, z1)
  }

  /** One queued box: the atlas under it, the ribbons over it and the banks there. For `Streamer.schedule`. */
  private followGround(): boolean {
    const live = this.live
    const q = this.changed
    if (!live || q.length === 0) return false
    const x0 = q[0]!
    const z0 = q[1]!
    const x1 = q[2]!
    const z1 = q[3]!
    q.splice(0, 4)
    const texels = live.atlas.fillDepth(live.field, x0, z0, x1, z1)
    if (texels) this.writeDepth(live, ...texels)
    for (const { ribbon } of live.rivers) resnap(ribbon, live.field, x0, z0, x1, z1, live.ground, live.channels)
    live.banks.heightsChanged(x0, z0, x1, z1)
    return q.length > 0
  }

  /** WebGPU uploads a data texture whole, so texels are written here and the whole texture is sent once a frame. */
  private writeDepth(live: Live, u0: number, v0: number, u1: number, v1: number): void {
    const { atlas, texels } = live
    for (let v = v0; v <= v1; v++) {
      for (let k = v * atlas.width + u0; k <= v * atlas.width + u1; k++) {
        texels[k * CHANNELS] = DataUtils.toHalfFloat(atlas.depth[k]!)
        texels[k * CHANNELS + 2] = DataUtils.toHalfFloat(atlas.dem[k]!)
      }
    }
    live.texture.needsUpdate = true
    this.atlasUploads++
  }

  settled(): boolean {
    const live = this.live
    return live !== null && this.changed.length === 0 && !live.banks.busy
  }

  stats(): Record<string, number | string> {
    const live = this.live
    if (!live) return {}
    const triangles = (mesh: Mesh) => (mesh.geometry.getIndex()?.count ?? mesh.geometry.getAttribute('position').count) / 3
    let riverTriangles = 0
    for (const { mesh } of live.rivers) if (mesh.visible) riverTriangles += triangles(mesh)
    return {
      waterLakes: live.atlas.rects.length,
      waterLakeTriangles: triangles(live.lakes),
      waterRivers: this.riversInView,
      waterRiverTriangles: riverTriangles,
      waterAtlas: `${live.atlas.width}x${live.atlas.height}`,
      waterAtlasUploads: this.atlasUploads,
      ...live.banks.stats(),
    }
  }

  dispose(): void {
    this.stopGround?.()
    this.stopCover?.()
    this.stopBanks?.()
    this.stopFollow?.()
    this.group.removeFromParent()
    const live = this.live
    this.live = null
    if (!live) return
    live.lakes.geometry.dispose()
    // The world data builds the ribbons; only this system draws them, so it frees their GPU buffers.
    for (const { mesh } of live.rivers) mesh.geometry.dispose()
    live.banks.dispose()
    live.lakeMaterial.dispose()
    live.riverMaterial.dispose()
    live.texture.dispose()
  }
}
