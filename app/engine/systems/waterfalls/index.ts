/**
 * The waterfalls of the line and the spray and mist over white water.
 * Every fall's sheet, notch walls and plunge pool is one mesh set into the
 * ground cut for it, and the spray at the feet one instanced mesh; both are
 * placed again where the ground changes. The river mist is laid out round
 * the camera on the 5 Hz tick.
 */
import { Mesh, type MeshBasicNodeMaterial, type MeshStandardNodeMaterial } from 'three/webgpu'
import { createFallSprayMaterial, createWaterfallMaterial } from '../../materials/nodes/waterfalls'
import type { MaterialHandle } from '../../materials/nodes/handle'
import { FALL_SITES, type FallSite } from '../../waterfalls/sites'
import { staticGroup } from '../static-group'
import type { FrameContext, System, SystemContext } from '../system'
import { buildFallGeometry, placeFalls, type FallGeometry, type FallGround } from './geometry'
import { RiverMist } from './mist'

/** ms a frame for laying the falls on changed ground. */
const GROUND_MS = 0.5

interface Live {
  geometry: FallGeometry
  ribbon: Mesh
  spray: Mesh
  ribbonMaterial: MaterialHandle<MeshStandardNodeMaterial>
  sprayMaterial: MaterialHandle<MeshBasicNodeMaterial>
  mist: RiverMist
  ground: FallGround
}

export class WaterfallsSystem implements System {
  readonly name = 'waterfalls'
  private readonly group = staticGroup()
  private live: Live | null = null
  /** World boxes of changed ground not yet followed, four numbers each (x0, z0, x1, z1). */
  private readonly changed: number[] = []
  private stopGround: (() => void) | null = null
  private stopFollow: (() => void) | null = null
  /** Metres from the camera to the nearest fall's foot, on the last tick. */
  private nearest = Infinity

  constructor(private readonly sites: FallSite[] = FALL_SITES) {}

  async init(context: SystemContext): Promise<void> {
    const { scene, uniforms, events, streaming, heightAt, data } = context
    const channels = data.channels
    const ground: FallGround = {
      height: heightAt,
      weight: (x, z) => data.field.detailWeight(x, z),
      sheet: (f, i, across) => channels.fallSurface(f, i, across),
      pool: (f) => channels.fallCut(f)?.pool.surface ?? NaN,
    }
    const geometry = buildFallGeometry(this.sites, ground)
    const ribbonMaterial = createWaterfallMaterial(uniforms)
    const sprayMaterial = createFallSprayMaterial(uniforms)
    const ribbon = new Mesh(geometry.ribbon, ribbonMaterial.material)
    ribbon.name = 'waterfalls'
    ribbon.receiveShadow = true
    ribbon.matrixAutoUpdate = false
    const spray = new Mesh(geometry.spray, sprayMaterial.material)
    spray.name = 'waterfall-spray'
    spray.matrixAutoUpdate = false
    // After the ribbon, so the puffs blend over it.
    spray.renderOrder = 1
    const mist = new RiverMist(data.ribbons, uniforms)
    this.group.name = 'waterfalls'
    this.group.add(ribbon, spray, mist.mesh)
    scene.add(this.group)
    this.live = { geometry, ribbon, spray, ribbonMaterial, sprayMaterial, mist, ground }
    this.stopGround = events.on('groundChanged', ({ x0, z0, x1, z1 }) => {
      this.changed.push(x0, z0, x1, z1)
      mist.invalidate()
    })
    this.stopFollow = streaming.schedule(() => this.followGround(), GROUND_MS, 'waterfalls ground')
  }

  update(_frame: FrameContext): void {}

  tick(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    const { x, z } = frame.camera.position
    live.mist.update(x, z)
    const feet = live.geometry.feet
    let nearest = Infinity
    for (let k = 0; k < feet.length; k += 2) nearest = Math.min(nearest, Math.hypot(feet[k]! - x, feet[k + 1]! - z))
    this.nearest = nearest
  }

  /** One queued box of changed ground. For `Streamer.schedule`. */
  private followGround(): boolean {
    const live = this.live
    const q = this.changed
    if (!live || q.length === 0) return false
    placeFalls(live.geometry, live.ground, q[0]!, q[1]!, q[2]!, q[3]!)
    q.splice(0, 4)
    return q.length > 0
  }

  settled(): boolean {
    return this.live !== null && this.changed.length === 0
  }

  stats(): Record<string, number> {
    const live = this.live
    if (!live) return {}
    const ribbonTriangles = (live.geometry.ribbon.getIndex()?.count ?? 0) / 3
    const mist = live.mist.puffs
    return {
      waterfalls: this.sites.length,
      waterfallDrawCalls: 2,
      waterfallTriangles: ribbonTriangles + live.geometry.spray.instanceCount * 2,
      mistPuffs: mist,
      mistDrawCalls: mist > 0 ? 1 : 0,
      waterfallNearestM: Math.round(this.nearest),
    }
  }

  dispose(): void {
    this.stopGround?.()
    this.stopFollow?.()
    this.group.removeFromParent()
    const live = this.live
    this.live = null
    if (!live) return
    live.geometry.ribbon.dispose()
    live.geometry.spray.dispose()
    live.ribbonMaterial.dispose()
    live.sprayMaterial.dispose()
    live.mist.dispose()
  }
}
