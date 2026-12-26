/**
 * The trains: the Allegra units, the Bernina Express panorama sets and the
 * regional sets on the real service pattern, drawn from the fleet each
 * frame (`meshes.ts`) as physically based node materials, darkening in
 * tunnels and lighting the tube walls with their windows and head lamps.
 * The models come from a `TrainModelFactory`; the stand-ins are the old
 * engine's code-made cars.
 */
import { Vector3, type MeshPhysicalNodeMaterial, type MeshStandardNodeMaterial, type Texture, type Vector4 } from 'three/webgpu'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { MaterialHandle } from '../../materials/nodes/handle'
import { createOutsideInteriorMaterial } from '../../materials/nodes/interior'
import { createTrainMaterial, createTrainUniforms, type TrainUniforms } from '../../materials/nodes/train'
import { portalFaces } from '../../track/portal-faces'
import { daylightOnLine, planTunnels } from '../../track/tunnel-plan'
import { INTERIORS } from '../../train/cars'
import { TrainFleet } from '../../train/fleet'
import { trainSolids } from '../../train/solids'
import { CAR_MODELS, chainageOfArc, type CarModel } from '../../train/layout'
import { TRAIN_LEVELS } from '../../train/levels'
import type { TrainModelFactory, TrainModelSet } from '../../train/models'
import type { ServiceSeason } from '../../train/timetable'
import { TunnelLamps, type LampSlots } from '../../train/tunnel-lamps'
import type { FrameContext, System, SystemContext } from '../system'
import { TrainMeshes } from './meshes'

/** Where the train clock starts. */
export type TrainStart =
  /** Timetable seconds. */
  | { time: number }
  /** The first unit passing an arc length from St. Moritz, in metres, running `direction`. */
  | { arc: number; direction: 1 | -1 }
  /** A train in view from where the camera starts. */
  | { inView: true }

export interface TrainsOptions {
  start: TrainStart
  season: ServiceSeason
  models: TrainModelFactory
  /** Makes the lettering atlas; the system disposes it. */
  lettering: () => Texture
}

interface Live {
  fleet: TrainFleet
  models: TrainModelSet
  lettering: Texture
  uniforms: TrainUniforms
  materials: MaterialHandle<MeshPhysicalNodeMaterial | MeshStandardNodeMaterial>[]
  meshes: TrainMeshes
  lamps: TunnelLamps
  slots: LampSlots
  daylightAt: (arc: number) => number
}

export class TrainsSystem implements System {
  readonly name = 'trains'
  private live: Live | null = null
  private stopSolids: (() => void) | null = null
  private disposed = false
  private readonly hidden = new Set<number>()
  private readonly look = new Vector3()
  /** The engine's frame context, one object rewritten every frame. */
  private frame: FrameContext | null = null

  constructor(private readonly options: TrainsOptions) {}

  async init(context: SystemContext): Promise<void> {
    const line = context.data.line
    const plans = planTunnels(line, portalFaces(line, context.data.field), context.heightAt)
    const daylightAt = (arc: number) => daylightOnLine(plans, chainageOfArc(line, arc))
    const fleet = new TrainFleet(line, this.startTime(context))
    fleet.setSeason(this.options.season)
    const models = this.options.models()
    const lettering = this.options.lettering()
    const uniforms = createTrainUniforms(lettering)
    const frame = context.uniforms
    const solid = createTrainMaterial(frame, uniforms, 'solid')
    const glass = Object.fromEntries(CAR_MODELS.map((model) => [model, createTrainMaterial(frame, uniforms, 'glass', INTERIORS[model])])) as Record<CarModel, MaterialHandle<MeshPhysicalNodeMaterial>>
    const outside = createOutsideInteriorMaterial(frame, uniforms.interiorRange)
    const materials = [solid, ...Object.values(glass), outside]
    const meshes = new TrainMeshes(models, {
      solid: solid.material,
      glass: Object.fromEntries(CAR_MODELS.map((model) => [model, glass[model].material])) as Record<CarModel, MeshPhysicalNodeMaterial>,
      outside: outside.material,
    })
    // Every train material is compiled now, so the first train in view does not stall a frame.
    if (context.renderer) {
      meshes.showForCompile()
      await context.precompile(meshes.group)
      if (this.disposed) {
        meshes.dispose()
        for (const handle of materials) handle.dispose()
        models.dispose()
        lettering.dispose()
        return
      }
    }
    context.scene.add(meshes.group)
    this.live = {
      fleet,
      models,
      lettering,
      uniforms,
      materials,
      meshes,
      lamps: new TunnelLamps(line, daylightAt),
      slots: lampSlots(frame),
      daylightAt,
    }
    this.stopSolids = context.ground.addSolids(trainSolids(fleet))
  }

  private startTime(context: SystemContext): number {
    const start = this.options.start
    const line = context.data.line
    if ('time' in start) return start.time
    if ('arc' in start) return TrainFleet.timeOnArc(line, start.arc, start.direction)
    const camera = context.camera
    camera.updateMatrixWorld()
    this.look.set(0, 0, -1).applyQuaternion(camera.quaternion).multiplyScalar(1000).add(camera.position)
    return TrainFleet.timeInView(line, camera.position, this.look, context.heightAt)
  }

  update(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    this.frame = frame
    const level = TRAIN_LEVELS[frame.settings.tier]
    live.uniforms.interiorRange.value = level.interiorRange
    live.fleet.advance(frame.dt)
    live.meshes.draw(live.fleet, frame.camera, level, live.daylightAt, this.hidden)
    live.lamps.place(live.fleet, frame.camera.position, live.slots)
  }

  /** The running trains, for the cameras; null before `init` has finished. */
  get fleet(): TrainFleet | null {
    return this.live?.fleet ?? null
  }

  /** Daylight share at an arc length along the line: 1 in the open, 0 deep in a tunnel. */
  daylightAt(arc: number): number {
    return this.live ? this.live.daylightAt(arc) : 1
  }

  /**
   * Draws the cars `train * MAX_CARS + car` in `cars` only into the shadow
   * maps; an empty list shows them all again. A change redraws the trains
   * at once, so a camera that moved into a car this frame never sees its shell.
   */
  hide(cars: readonly number[]): void {
    const hidden = this.hidden
    if (cars.length === hidden.size && cars.every((k) => hidden.has(k))) return
    hidden.clear()
    for (const k of cars) hidden.add(k)
    const live = this.live
    const frame = this.frame
    if (live && frame) live.meshes.draw(live.fleet, frame.camera, TRAIN_LEVELS[frame.settings.tier], live.daylightAt, hidden)
  }

  setSeason(season: ServiceSeason): void {
    this.live?.fleet.setSeason(season)
  }

  /** The meshes, for tests and stats. */
  get drawn(): TrainMeshes | null {
    return this.live?.meshes ?? null
  }

  stats(): Record<string, number | string> {
    const live = this.live
    if (!live) return {}
    const counts = live.meshes.counts()
    const fleet = live.fleet
    return {
      trainTime: Math.round(fleet.time * 10) / 10,
      trainPeriod: Math.round(fleet.table.period),
      trainsActive: fleet.positions.filter((p) => p.active).length,
      trainsDrawn: fleet.drawn.filter(Boolean).length,
      trainDrawCalls: counts.calls,
      trainTriangles: Math.round(counts.triangles),
      trainInteriorDrawCalls: counts.interiorCalls,
      trainInteriorTriangles: Math.round(counts.interiorTriangles),
      tunnelCarsLit: live.slots.cars.filter((slot) => slot.w > 0).length,
      tunnelHeadLamps: live.slots.heads.filter((slot) => slot.w > 0).length,
    }
  }

  dispose(): void {
    this.disposed = true
    this.stopSolids?.()
    this.stopSolids = null
    const live = this.live
    this.live = null
    if (!live) return
    for (const slot of live.slots.cars) slot.w = 0
    for (const slot of live.slots.heads) slot.w = 0
    live.meshes.dispose()
    for (const handle of live.materials) handle.dispose()
    live.models.dispose()
    live.lettering.dispose()
  }
}

function lampSlots(frame: FrameUniforms): LampSlots {
  return {
    cars: frame.tunnelCarA.array as Vector4[],
    ends: frame.tunnelCarB.array as Vector3[],
    heads: frame.tunnelHead.array as Vector4[],
    headDirs: frame.tunnelHeadDir.array as Vector3[],
  }
}
