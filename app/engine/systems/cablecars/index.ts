/**
 * The Diavolezza and Lagalb aerial tramways: station halls and pylons, the
 * track and haul ropes, and four cabins on the real ride and dwell times
 * (`cablecars/layout.ts`), each hanging from its carriage and swinging
 * (`cablecars/fleet.ts`). The cabins move in the vertex shader by a matrix
 * per body and carriage, so their geometry never changes; near the camera a
 * cabin's interior shows through its glass. The lines are planned again on
 * the drawn ground as its tiles arrive. The models come from a
 * `CableModelFactory`; the stand-ins are the old engine's.
 */
import { BufferAttribute, BufferGeometry, Group, Mesh, Sphere, Vector2, Vector3, type MeshPhysicalNodeMaterial, type MeshStandardNodeMaterial } from 'three/webgpu'
import { CableFleet } from '../../cablecars/fleet'
import type { CableLineData } from '../../cablecars/layout'
import type { CableModelFactory, CableModelSet } from '../../cablecars/models'
import { ropeSegments } from '../../cablecars/stations'
import { CABLE_BONE_ATTRIBUTE, CABLE_FINISH_ATTRIBUTE, CABLE_GLASS_ATTRIBUTE, CABLE_PART_ATTRIBUTE } from '../../cablecars/surfaces'
import type { MaterialHandle } from '../../materials/nodes/handle'
import { createCableCarMaterial, createCableCarUniforms, type CableCarUniforms } from '../../materials/nodes/cablecars'
import { createOutsideInteriorMaterial } from '../../materials/nodes/interior'
import { createWireMaterial, type WireMaterial } from '../../materials/nodes/track'
import { palette } from '../../palette'
import { TRAIN_LEVELS } from '../../train/levels'
import { WireBuilder } from '../track/catenary'
import type { FrameContext, System, SystemContext } from '../system'

/** Past this, metres beyond the lines' bounds, a cabin is a pixel and none is drawn. */
const CABIN_DRAW = 7000
/** Metres round a line within which a change of the ground plans it again. */
const REPLAN_MARGIN = 40
/** A replan waits this long after the last change of the ground under a line, ms, so a burst of tiles costs one. */
const REPLAN_SETTLE_MS = 400

export interface CableCarsOptions {
  models: CableModelFactory
  /** Line clock seconds to hold every cabin at, for review shots; null runs the clock. */
  hold: number | null
  lines?: readonly CableLineData[]
}

interface Live {
  fleet: CableFleet
  models: CableModelSet
  uniforms: CableCarUniforms
  statics: Mesh
  ropes: Mesh
  ropeMaterial: WireMaterial
  cabins: Mesh
  glass: Mesh
  /** One cabin interior each, placed on its body's matrix while near. */
  interiors: Mesh[]
  materials: MaterialHandle<MeshPhysicalNodeMaterial | MeshStandardNodeMaterial>[]
  /** The lines' bounds, for the draw distance. */
  bounds: Sphere
  group: Group
  renderer: SystemContext['renderer'] | null
  heightAt: (x: number, z: number) => number
}

export class CableCarsSystem implements System {
  readonly name = 'cablecars'
  private live: Live | null = null
  private disposed = false
  private hiddenInterior = -1
  /** The plan changed on the last tick and its meshes are built on the next. */
  private buildDue = false
  private replanAt = Infinity
  private stopGround: (() => void) | null = null
  private readonly buffer = new Vector2()

  constructor(private readonly options: CableCarsOptions) {}

  async init(context: SystemContext): Promise<void> {
    const fleet = new CableFleet(context.heightAt, this.options.hold, this.options.lines)
    const models = this.options.models()
    const uniforms = createCableCarUniforms(fleet.matrices)
    const frame = context.uniforms
    const staticsMaterial = createCableCarMaterial(frame, uniforms, 'statics')
    const cabinMaterial = createCableCarMaterial(frame, uniforms, 'cabins')
    const glassMaterial = createCableCarMaterial(frame, uniforms, 'glass')
    const outside = createOutsideInteriorMaterial(frame, uniforms.interiorRange)
    // A track rope is about 5 cm thick and reads far off against snow, so it fades much later than the railway's contact wire.
    const ropeMaterial = createWireMaterial(frame, { name: 'cable-ropes', radius: 0.028, fadeFrom: 900, fadeTo: 1700, colour: palette.bridgeSteel })
    const group = new Group()
    group.name = 'cablecars'
    const statics = new Mesh(new BufferGeometry(), staticsMaterial.material)
    statics.name = 'cable-stations'
    statics.castShadow = true
    statics.receiveShadow = true
    statics.matrixAutoUpdate = false
    const ropes = new Mesh(new BufferGeometry(), ropeMaterial.material)
    ropes.name = 'cable-ropes'
    // The wire material widens each rope to a pixel from the eye; from the sun that would be a broad stripe.
    ropes.castShadow = false
    ropes.matrixAutoUpdate = false
    ropes.frustumCulled = false
    const bounds = new Sphere()
    const { solid, panes } = this.cabinGeometry(fleet, models, bounds)
    const cabins = new Mesh(solid, cabinMaterial.material)
    cabins.name = 'cable-cabins'
    cabins.castShadow = true
    cabins.receiveShadow = true
    cabins.matrixAutoUpdate = false
    const glass = new Mesh(panes, glassMaterial.material)
    glass.name = 'cable-cabin-glass'
    glass.matrixAutoUpdate = false
    glass.renderOrder = 1
    const interiors = Array.from({ length: fleet.cabinCount }, (_, i) => {
      const built = models.interior(fleet.cabinPlan(i).spec, fleet.cabinSide(i), 'outside')
      const mesh = new Mesh(built.solid, outside.material)
      mesh.name = 'cable-interior'
      mesh.matrixAutoUpdate = false
      mesh.visible = false
      mesh.receiveShadow = true
      return mesh
    })
    group.add(statics, ropes, cabins, glass, ...interiors)
    const live: Live = {
      fleet,
      models,
      uniforms,
      statics,
      ropes,
      ropeMaterial,
      cabins,
      glass,
      interiors,
      materials: [staticsMaterial, cabinMaterial, glassMaterial, outside, ropeMaterial],
      bounds,
      group,
      renderer: context.renderer ?? null,
      heightAt: context.heightAt,
    }
    this.build(live)
    // Every cable car material is compiled now, so the first cabin in view does not stall a frame.
    if (context.renderer) {
      for (const mesh of interiors) mesh.visible = true
      await context.precompile(group)
      for (const mesh of interiors) mesh.visible = false
      if (this.disposed) {
        this.release(live)
        return
      }
    }
    context.scene.add(group)
    this.live = live
    this.stopGround = context.events.on('groundChanged', (box) => {
      if (this.touches(live.fleet.lines, box)) this.replanAt = performance.now() + REPLAN_SETTLE_MS
    })
  }

  /** Every cabin's shell merged, split into the solid body and its panes, sharing one set of vertex buffers. */
  private cabinGeometry(fleet: CableFleet, models: CableModelSet, bounds: Sphere): { solid: BufferGeometry; panes: BufferGeometry } {
    const templates: BufferGeometry[] = []
    for (let i = 0; i < fleet.cabinCount; i++) templates.push(models.cabin(fleet.cabinPlan(i).spec, fleet.cabinSide(i)))
    let vertices = 0
    for (const t of templates) vertices += t.getAttribute('position').count
    const names = ['position', 'normal', 'color', CABLE_GLASS_ATTRIBUTE, CABLE_FINISH_ATTRIBUTE] as const
    const merged = new BufferGeometry()
    for (const name of names) {
      const size = templates[0]!.getAttribute(name).itemSize
      const array = new Float32Array(vertices * size)
      let at = 0
      for (const t of templates) {
        const source = t.getAttribute(name).array as Float32Array
        array.set(source, at)
        at += source.length
      }
      merged.setAttribute(name, new BufferAttribute(array, size))
    }
    const bone = new Float32Array(vertices)
    let start = 0
    templates.forEach((t, c) => {
      const part = t.getAttribute(CABLE_PART_ATTRIBUTE)
      for (let v = 0; v < part.count; v++) bone[start + v] = c * 2 + part.getX(v)
      start += part.count
    })
    merged.setAttribute(CABLE_BONE_ATTRIBUTE, new BufferAttribute(bone, 1))
    // The panes draw in a transparent pass of their own that shares the vertex buffers.
    const glass = merged.getAttribute(CABLE_GLASS_ATTRIBUTE)
    const solidIndex: number[] = []
    const paneIndex: number[] = []
    for (let v = 0; v < vertices; v += 3) for (let k = 0; k < 3; k++) (glass.getX(v) > 0 ? paneIndex : solidIndex).push(v + k)
    merged.setIndex(solidIndex)
    const panes = new BufferGeometry()
    for (const [name, attribute] of Object.entries(merged.attributes)) panes.setAttribute(name, attribute)
    panes.setIndex(paneIndex)
    // The cabins move in the vertex shader, so their bounds are the lines' own.
    merged.boundingSphere = bounds
    panes.boundingSphere = bounds
    return { solid: merged, panes }
  }

  /** Builds the halls, pylons and ropes on the current plans. Runs in `init` and on a streaming step. */
  private build(live: Live): void {
    const { fleet } = live
    const statics = live.models.statics(fleet.plans, fleet.stations, live.heightAt)
    const wires = new WireBuilder()
    const a = new Vector3()
    const b = new Vector3()
    fleet.plans.forEach((plan, i) => {
      ropeSegments(plan, [fleet.stations[i * 2]!, fleet.stations[i * 2 + 1]!], (p, q) => wires.segment(a.fromArray(p), b.fromArray(q)))
    })
    live.statics.geometry.dispose()
    live.statics.geometry = statics
    live.ropes.geometry.dispose()
    live.ropes.geometry = wires.build()
    statics.computeBoundingSphere()
    live.bounds.copy(statics.boundingSphere!)
    live.bounds.radius += 20
  }

  private touches(lines: readonly CableLineData[], box: { x0: number; z0: number; x1: number; z1: number }): boolean {
    return lines.some((line) => {
      let x0 = Infinity
      let x1 = -Infinity
      let z0 = Infinity
      let z1 = -Infinity
      for (const p of line.points) {
        x0 = Math.min(x0, p.x)
        x1 = Math.max(x1, p.x)
        z0 = Math.min(z0, p.z)
        z1 = Math.max(z1, p.z)
      }
      return x1 + REPLAN_MARGIN >= box.x0 && x0 - REPLAN_MARGIN <= box.x1 && z1 + REPLAN_MARGIN >= box.z0 && z0 - REPLAN_MARGIN <= box.z1
    })
  }

  update(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    const camera = frame.camera
    const far = camera.position.distanceTo(live.bounds.center) - live.bounds.radius > CABIN_DRAW
    live.cabins.visible = !far
    live.glass.visible = !far
    live.fleet.advance(frame.dt)
    const range = far ? 0 : TRAIN_LEVELS[frame.settings.tier].interiorRange
    live.uniforms.interiorRange.value = range
    for (let i = 0; i < live.interiors.length; i++) {
      const mesh = live.interiors[i]!
      const body = live.fleet.matrices[i * 2]!
      const e = body.elements
      mesh.visible = range > 0 && i !== this.hiddenInterior && Math.hypot(e[12]! - camera.position.x, e[13]! - camera.position.y, e[14]! - camera.position.z) < range + 10
      if (mesh.visible) {
        mesh.matrix.copy(body)
        mesh.matrixWorldNeedsUpdate = true
      }
    }
    if (live.renderer) {
      live.renderer.getDrawingBufferSize(this.buffer)
      const rows = Math.max(this.buffer.y * frame.settings.sceneScale, 1)
      live.ropeMaterial.pixel.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / rows
    }
  }

  tick(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    // The new plan and its meshes go in two ticks, so neither holds one frame up for long.
    if (this.buildDue) {
      this.buildDue = false
      this.build(live)
      return
    }
    if (frame.now < this.replanAt) return
    this.replanAt = Infinity
    live.fleet.replan(live.heightAt)
    live.fleet.advance(0)
    this.buildDue = true
  }

  /** The cabins on the line clock, for the ride camera and the HUD; null before `init` has finished. */
  get fleet(): CableFleet | null {
    return this.live?.fleet ?? null
  }

  /** The cabin a rider is in, whose interior the ride draws itself; -1 for none. */
  hideInterior(index: number): void {
    this.hiddenInterior = index
    const mesh = this.live?.interiors[index]
    if (mesh) mesh.visible = false
  }

  settled(): boolean {
    return this.live !== null && this.replanAt === Infinity && !this.buildDue
  }

  stats(): Record<string, number | string> {
    const live = this.live
    if (!live) return {}
    const count = (g: BufferGeometry) => (g.index ? g.index.count : g.getAttribute('position').count) / 3
    let calls = 2
    let triangles = count(live.statics.geometry) + count(live.ropes.geometry)
    if (live.cabins.visible) {
      calls += 2
      triangles += count(live.cabins.geometry) + count(live.glass.geometry)
    }
    let interiorTriangles = 0
    for (const mesh of live.interiors) {
      if (!mesh.visible) continue
      calls++
      interiorTriangles += count(mesh.geometry)
    }
    return {
      cableTime: Math.round(live.fleet.time * 10) / 10,
      cabinsMoving: live.fleet.moving,
      cableDrawCalls: calls,
      cableTriangles: Math.round(triangles + interiorTriangles),
      cableInteriorTriangles: Math.round(interiorTriangles),
    }
  }

  private release(live: Live): void {
    live.statics.geometry.dispose()
    live.ropes.geometry.dispose()
    live.cabins.geometry.dispose()
    live.glass.geometry.dispose()
    for (const handle of live.materials) handle.dispose()
    live.models.dispose()
    live.group.removeFromParent()
  }

  dispose(): void {
    this.disposed = true
    this.stopGround?.()
    this.stopGround = null
    const live = this.live
    this.live = null
    if (live) this.release(live)
  }
}
