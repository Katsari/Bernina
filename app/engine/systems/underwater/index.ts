/**
 * The view from under a lake's or river's surface and the life on the lake
 * beds. Each frame, after the cameras have placed the eye and the light is
 * written, it finds the water over the eye, writes the frame uniforms the
 * atmosphere pass fades the view with, brings the near plane in close to a
 * surface, and draws the dive's effects and the bed round a swimmer.
 */
import type { PerspectiveCamera } from 'three/webgpu'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { DepthAtlas } from '../../water/depth-atlas'
import { nearPlaneFor, UnderwaterView, type UnderwaterLight } from '../../underwater/view'
import type { EngineEvents } from '../events'
import type { FrameContext, System, SystemContext } from '../system'
import { DiveEffects } from './effects'
import { LakeLife, type FishFrame } from './lake-life'

/** Metres. Under water the near plane comes in to this at most, for the bed, plants and fish right at the eye. */
const UNDERWATER_NEAR = 0.15

export interface UnderwaterReadout {
  underwater: number
  /** Metres the eye is under the surface; negative above. */
  depth: number
  /** Linear colour the view fades to. */
  color: [number, number, number]
  /** The lake the eye is in, by name; empty in a river or in the air. */
  lake: string
  kind: string
  /** Metres of sight under water as drawn now. */
  sight: number
  dives: number
  surfacings: number
  /** True while the eye is under a lake's surface. */
  diving: boolean
}

interface Live {
  view: UnderwaterView
  effects: DiveEffects
  life: LakeLife
  uniforms: FrameUniforms
  camera: PerspectiveCamera
  events: EngineEvents
  heightAt: (x: number, z: number) => number
  names: readonly string[]
  atlas: DepthAtlas
}

export class UnderwaterSystem implements System {
  readonly name = 'underwater'
  private live: Live | null = null
  private readonly light: UnderwaterLight = { sun: [0, 0, 0], zenith: [0, 0, 0], sunDirection: [0, 1, 0], night: 0, frozen: false }

  async init(context: SystemContext): Promise<void> {
    const { data, uniforms, scene } = context
    const effects = new DiveEffects(uniforms)
    const life = new LakeLife(data.atlas, context.heightAt, data.lakes.header.names, uniforms)
    scene.add(effects.group, life.group)
    this.live = {
      view: new UnderwaterView(data.atlas, data.ribbons),
      effects,
      life,
      uniforms,
      camera: context.camera,
      events: context.events,
      heightAt: context.heightAt,
      names: data.lakes.header.names,
      atlas: data.atlas,
    }
  }

  tick(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    const p = frame.camera.position
    live.view.tick(frame.now, p.x, p.y, p.z)
  }

  update(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    const { view, uniforms, camera } = live
    const light = this.light
    const sun = uniforms.sunColor.value
    const zenith = uniforms.skyZenith.value
    const direction = uniforms.sunDirection.value
    light.sun[0] = sun.r
    light.sun[1] = sun.g
    light.sun[2] = sun.b
    light.zenith[0] = zenith.r
    light.zenith[1] = zenith.g
    light.zenith[2] = zenith.b
    light.sunDirection[0] = direction.x
    light.sunDirection[1] = direction.y
    light.sunDirection[2] = direction.z
    light.night = uniforms.night.value
    light.frozen = uniforms.season.value.y > 0.5
    const p = camera.position
    const wasUnder = view.underwater
    view.update(frame.now, p.x, p.y, p.z, light)
    uniforms.underwater.value = view.underwater
    if (view.underwater > 0) {
      uniforms.underwaterColor.value.setRGB(view.colour[0], view.colour[1], view.colour[2])
      uniforms.underwaterSight.value = view.sight
    }
    if (view.underwater !== wasUnder) live.events.emit('underwaterChanged', { under: view.underwater > 0 })

    // The cameras put their own near plane back each frame; this only ever brings it closer.
    if (Number.isFinite(view.clearance)) {
      const clear = nearPlaneFor(view.clearance)
      const near = view.underwater > 0 ? Math.min(UNDERWATER_NEAR, clear) : clear
      if (near < camera.near) {
        camera.near = near
        camera.updateProjectionMatrix()
      }
    }

    const bedBelow = view.surfaceY - live.heightAt(p.x, p.z)
    live.effects.update(view, camera, frame.now, frame.time, bedBelow)
    live.life.update(frame.dt, p.x, p.z, view.lake, view.diving)
  }

  get diving(): boolean {
    return this.live?.view.diving ?? false
  }

  readout(): UnderwaterReadout | null {
    const live = this.live
    if (!live) return null
    const v = live.view
    return {
      underwater: v.underwater,
      depth: v.depth,
      color: [v.colour[0], v.colour[1], v.colour[2]],
      lake: lakeName(live, v.lake),
      kind: v.kind,
      sight: v.sight,
      dives: v.dives,
      surfacings: v.surfacings,
      diving: v.diving,
    }
  }

  fish(): FishFrame | null {
    return this.live?.life.drawnFish() ?? null
  }

  stats(): Record<string, number | string> {
    const live = this.live
    if (!live) return {}
    const v = live.view
    return {
      underwater: v.underwater,
      underwaterLake: lakeName(live, v.lake),
      underwaterSight: Math.round(v.sight * 10) / 10,
      underwaterDraws: live.effects.draws,
      ...live.life.stats(),
    }
  }

  dispose(): void {
    const live = this.live
    this.live = null
    if (!live) return
    live.effects.dispose()
    live.life.dispose()
    live.uniforms.underwater.value = 0
  }
}

function lakeName(live: Live, k: number): string {
  return k >= 0 ? live.names[live.atlas.rects[k]!.lake] ?? '' : ''
}
