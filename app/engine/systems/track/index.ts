/**
 * The railway: track chunks with ballast, rails, sleepers and walls, the
 * passing loops beside them on a widened bed with their own masts, stone
 * viaducts and steel bridges, tunnel portals, the tubes of near tunnels and
 * the dark mouths of far ones, catenary masts and wires, and pasture fences.
 * When the drawn ground changes under the line, the portal faces, the drawn
 * track, the bridges and everything placed on them are worked out again.
 * The terrain's tube cut follows the nearest built tube.
 */
import { Box3, Color, Group, Matrix4, Mesh, Object3D, Vector2, Vector3, type BufferGeometry, type Material, type MeshBasicNodeMaterial, type MeshStandardNodeMaterial, type Vector4, type WebGPURenderer } from 'three/webgpu'
import { createFenceMaterial, createMouthMaterial, createTrackMaterial, createTubeMaterial, createWireMaterial, type WireMaterial } from '../../materials/nodes/track'
import type { MaterialHandle } from '../../materials/nodes/handle'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { palette } from '../../palette'
import type { Mask } from '../../terrain/masks'
import type { WorldData } from '../../world-data'
import type { FrameContext, System, SystemContext } from '../system'
import { addCatenary, MAST_OFFSET, MAST_SPACING, mastBuilder, WireBuilder } from './catenary'
import { FENCE_DISTANCE, FENCE_OFFSET, FENCE_SEGMENT, fenceBuilder, fenceSegments, gateBuilder, planFences, worldFenceSite, type FencePlan } from './fences'
import { NearInstances } from './instances'
import { SECTION_STEP, TrackChunks } from './meshes'
import { portalBuilder } from './portal'
import { TunnelTubes } from './tunnels'
import { LOOP_CLEAR, passingLoops, type PassingLoops } from '../../track/loops'
import { bridgeDeckFloor, galleryRoofFloor } from '../../track/decks'
import { lineWallSolids } from '../../track/wall-solids'
import { BRIDGE_HALF_WIDTH, DECK_DEPTH, PARAPET_TOP } from './bridges'
import { staticGroup } from '../static-group'

/** Metres from the camera within which portals and masts are drawn. A 30 cm mast is a faint line past 2 km. */
const PORTAL_DISTANCE = 4000
/** Metres within which portals are drawn with quoins, keystone, cornice and wing walls. */
const PORTAL_NEAR = 450
const MAST_DISTANCE = 2000
/** Metres of line in each wire mesh, and the distance past which a mesh is hidden: the wire material draws nothing past 420 m. */
const WIRE_PIECE = 1000
const WIRE_DISTANCE = 450
/** Metres round a moved portal face whose wire is built again: past the next mast on either side. */
const WIRE_REACH = 150
/** ms of track chunk building a 5 Hz tick may start once the game shows; one piece of work always runs. */
const CHUNK_MS_PER_TICK = 4
/**
 * Seconds between two follow-ups of changed ground or cover. Each one sets
 * the fixtures and fences near the change, so changes arriving closer
 * together wait and are taken at once.
 */
const FOLLOW_SECONDS = 1

/** What `init` made; null until then. */
interface Live {
  data: WorldData
  renderer: WebGPURenderer | null
  frame: FrameUniforms
  trackMaterial: MaterialHandle<MeshStandardNodeMaterial>
  wireMaterial: WireMaterial
  tubeMaterial: MaterialHandle<MeshStandardNodeMaterial>
  mouthMaterial: MaterialHandle<MeshBasicNodeMaterial>
  fenceMaterial: MaterialHandle<MeshStandardNodeMaterial>
  chunks: TrackChunks
  tubes: TunnelTubes
  loops: PassingLoops
  hurry: () => boolean
  /** Houses, streets and roads, which the fences skip. */
  covered: SystemContext['covered']
}

export class TrackSystem implements System {
  readonly name = 'track'
  private readonly group = staticGroup()
  private live: Live | null = null
  private portals: NearInstances | null = null
  private portalsNear: NearInstances | null = null
  private masts: NearInstances | null = null
  /** `from` is the chainage a main-line piece starts at, -1 for a passing loop's wire. */
  private wires: { mesh: Mesh; box: Box3; from: number }[] = []
  private lastFollow = -Infinity
  private fences: NearInstances[] = []
  /** The one-of-each-kind meshes the start built pipelines on; kept, since three.js drops a build no mesh uses. */
  private readonly precompiled: { dispose(): void }[] = []
  private fencePlan: FencePlan | null = null
  /** The forest mask the fences were planned on; a new mask means the forests arrived. */
  private fenceForest: Mask | null = null
  private readonly fenceBoxes: number[] = []
  /** Per fence run, the index of its first fence copy and of its gate copy. */
  private readonly fenceSlots: number[] = []
  /** World box of ground changed since the last tick; empty while min > max. */
  private readonly changed = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity }
  private readonly camera = new Vector3(Infinity, 0, 0)
  private readonly buffer = new Vector2()
  private stopGround: (() => void) | null = null
  private stopCover: (() => void) | null = null
  private stopDecks: (() => void) | null = null
  /** Houses or streets arrived since the fences were planned. */
  private coverMoved = false
  private cutTunnel = -1

  async init(context: SystemContext): Promise<void> {
    const { data, scene, uniforms: frame, events, streaming, camera } = context
    const trackMaterial = createTrackMaterial(frame)
    const loops = passingLoops(data.line)
    const chunks = new TrackChunks(data.line, data.field, trackMaterial.material, loops.sideAt)
    const tubeMaterial = createTubeMaterial(frame)
    const mouthMaterial = createMouthMaterial()
    const tubes = new TunnelTubes(data.line, chunks, data.field, tubeMaterial.material, mouthMaterial.material, trackMaterial.material)
    const live: Live = {
      data,
      renderer: context.renderer,
      frame,
      trackMaterial,
      wireMaterial: createWireMaterial(frame),
      tubeMaterial,
      mouthMaterial,
      fenceMaterial: createFenceMaterial(frame),
      chunks,
      tubes,
      loops,
      hurry: () => streaming.hurry,
      covered: context.covered,
    }
    this.live = live
    this.group.name = 'railway'
    this.group.add(chunks.group, tubes.group)
    this.fenceForest = data.forest
    this.buildFixtures(live)
    this.camera.copy(camera.position)
    if (context.renderer) await this.compile(live, context)
    if (!this.live) return
    chunks.update(this.camera, Infinity)
    tubes.update(this.camera)
    this.layCut(live)
    scene.add(this.group)
    const stopFloor = context.ground.addFloor(bridgeDeckFloor(data.line, BRIDGE_HALF_WIDTH, PARAPET_TOP, DECK_DEPTH))
    // Where feet stand: the deck at the track's level, not the parapets' tops the flyer keeps above.
    const stopSurface = context.ground.addSurface(bridgeDeckFloor(data.line, BRIDGE_HALF_WIDTH, 0, DECK_DEPTH))
    const roofs = galleryRoofFloor(data.line)
    const stopRoofs = context.ground.addFloor(roofs)
    const stopRoofSurface = context.ground.addSurface(roofs)
    const stopWalls = context.ground.addSolids(lineWallSolids(data.line, SECTION_STEP, (s) => chunks.drawsTrackAt(s), loops.sideAt, context.heightAt))
    this.stopDecks = () => {
      stopWalls()
      stopFloor()
      stopSurface()
      stopRoofs()
      stopRoofSurface()
    }
    this.stopCover = events.on('coverChanged', () => {
      this.coverMoved = true
    })
    this.stopGround = events.on('groundChanged', ({ x0, z0, x1, z1 }) => {
      const box = this.changed
      box.x0 = Math.min(box.x0, x0)
      box.z0 = Math.min(box.z0, z0)
      box.x1 = Math.max(box.x1, x1)
      box.z1 = Math.max(box.z1, z1)
    })
  }

  /**
   * Builds every material the railway draws with, on each kind of mesh it
   * uses, so no tube, fence or wire stalls a frame with a compile when it
   * first comes into view.
   */
  private async compile(live: Live, context: SystemContext): Promise<void> {
    const warm = new Group()
    const made = this.precompiled
    const chunk = new Mesh(portalBuilder(new Color(palette.portalStone)).build(), live.trackMaterial.material)
    chunk.castShadow = true
    chunk.receiveShadow = true
    made.push(chunk.geometry)
    warm.add(chunk)
    const tube = live.tubes.warmMesh()
    if (tube) {
      made.push(tube.geometry)
      warm.add(tube)
    }
    const one = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
    for (const builder of [fenceBuilder(), gateBuilder()]) {
      const set = new NearInstances(builder.build(), live.fenceMaterial.material, one, new Float32Array(2), Infinity, 'warm')
      set.update(0, 0)
      made.push(set)
      warm.add(set.mesh)
    }
    live.tubes.showOneMouth()
    for (const set of [this.portals, this.portalsNear, this.masts]) if (set) set.mesh.count = Math.max(set.mesh.count, 1)
    const wire = this.wires[0]?.mesh
    if (wire) wire.visible = true
    for (const object of warm.children) object.frustumCulled = false
    warm.add(this.group)
    await context.precompile(warm)
    warm.remove(this.group)
    for (const set of [this.portals, this.portalsNear, this.masts]) set?.update(this.camera.x, this.camera.z)
  }

  update(frame: FrameContext): void {
    const live = this.live
    if (!live?.renderer) return
    live.renderer.getDrawingBufferSize(this.buffer)
    const rows = Math.max(this.buffer.y * frame.settings.sceneScale, 1)
    live.wireMaterial.pixel.value = (2 * Math.tan((frame.camera.fov * Math.PI) / 360)) / rows
  }

  tick(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    this.camera.copy(frame.camera.position)
    // `now` is wall time, so a paused game still follows its ground.
    if (live.hurry() || frame.now - this.lastFollow >= FOLLOW_SECONDS * 1000) {
      this.lastFollow = frame.now
      this.applyChangedGround(live)
      if (live.data.forest !== this.fenceForest || this.coverMoved) this.planFences(live)
    }
    live.chunks.update(this.camera, live.hurry() ? Infinity : CHUNK_MS_PER_TICK)
    live.tubes.update(this.camera)
    this.layCut(live)
    const { x, z } = this.camera
    this.portals?.update(x, z)
    this.portalsNear?.update(x, z)
    this.masts?.update(x, z)
    for (const set of this.fences) set.update(x, z)
    for (const wire of this.wires) wire.mesh.visible = wire.box.distanceToPoint(this.camera) < WIRE_DISTANCE
  }

  private layCut(live: Live): void {
    this.cutTunnel = live.tubes.layCut(this.camera, live.frame.tubeCutPoints.array as Vector3[], live.frame.tubeCutSpheres.array as Vector4[])
  }

  private applyChangedGround(live: Live): void {
    const box = this.changed
    if (box.x0 > box.x1) return
    if (live.chunks.heightsChanged(box.x0, box.z0, box.x1, box.z1)) this.buildFixtures(live, live.chunks.movedChainages)
    this.moveFences(live, box)
    box.x0 = Infinity
    box.z0 = Infinity
    box.x1 = -Infinity
    box.z1 = -Infinity
  }

  /**
   * Portals, masts and wires, placed on the current portal faces and drawn
   * track. With `moved`, the chainages where a face moved or the track
   * changed hands with a tube, only the wire pieces near them are built
   * again; portals and masts are moved in place when their count holds.
   */
  private buildFixtures(live: Live, moved: readonly number[] | null = null): void {
    const { data, chunks } = live
    const line = data.line
    const p = new Vector3()
    const t = new Vector3()
    const dummy = new Object3D()
    const matrix = new Matrix4()
    const place = (list: number[], positions: number[], x: number, y: number, z: number, dx: number, dz: number) => {
      dummy.position.set(x, y, z)
      dummy.rotation.set(0, Math.atan2(dx, dz), 0)
      dummy.updateMatrix()
      matrix.copy(dummy.matrix)
      list.push(...matrix.elements)
      positions.push(x, z)
    }

    const portalMatrices: number[] = []
    const portalPositions: number[] = []
    for (const face of chunks.faceList) {
      line.pointAtChainage(face.chainage, p)
      line.tangentAtChainage(face.chainage, t)
      // The wall faces out of the hill, against the inward direction.
      place(portalMatrices, portalPositions, p.x, p.y, p.z, -t.x * face.inward, -t.z * face.inward)
    }
    // The opening is open: the tube behind it, or the dark mouth the tubes put there far away.
    this.portals = this.refill(this.portals, portalMatrices, portalPositions, () => portalBuilder(new Color(palette.portalStone)).build(), live.trackMaterial.material, PORTAL_DISTANCE, 'tunnel-portals', PORTAL_NEAR)
    this.portalsNear = this.refill(this.portalsNear, portalMatrices, portalPositions, () => portalBuilder(new Color(palette.portalStone), true).build(), live.trackMaterial.material, PORTAL_NEAR, 'tunnel-portals-near')

    const mastMatrices: number[] = []
    const mastPositions: number[] = []
    for (let s = MAST_OFFSET; s < line.chainageLength; s += MAST_SPACING) {
      if (!chunks.drawsTrackAt(s) || line.kindAt(s) === 'tunnel') continue
      line.pointAtChainage(s, p)
      line.tangentAtChainage(s, t)
      place(mastMatrices, mastPositions, p.x, p.y, p.z, t.x, t.z)
    }
    // Each loop's own masts stand outside both tracks, along its straight stretch.
    const loopFrame = live.loops.frame
    for (const loop of live.loops.loops) {
      for (let arc = loop.crossing - loop.half; arc <= loop.crossing + loop.half; arc += MAST_SPACING) {
        loopFrame.point(arc, -1, p)
        loopFrame.tangent(arc, 1, t)
        place(mastMatrices, mastPositions, p.x, p.y, p.z, -t.x * loop.side, -t.z * loop.side)
      }
    }
    this.masts = this.refill(this.masts, mastMatrices, mastPositions, () => mastBuilder().build(), live.trackMaterial.material, MAST_DISTANCE, 'catenary-masts')

    const near = (from: number) => moved === null || moved.some((s) => s >= from - WIRE_REACH && s <= from + WIRE_PIECE + WIRE_REACH)
    this.wires = this.wires.filter((wire) => {
      if (moved !== null && (wire.from < 0 || !near(wire.from))) return true
      wire.mesh.geometry.dispose()
      wire.mesh.removeFromParent()
      return false
    })
    const faces = chunks.faceList
    const frameAt = (s: number, point: Vector3, right: Vector3) => {
      line.pointAtChainage(s, point)
      line.tangentAtChainage(s, t)
      const l = Math.hypot(t.x, t.z) || 1
      // The masts' +x side, so the stagger swings under their arms.
      right.set(t.z / l, 0, -t.x / l)
    }
    const open = (s: number) => {
      for (let f = 0; f + 1 < faces.length; f += 2) {
        if (s > faces[f]!.chainage && s < faces[f + 1]!.chainage) return false
      }
      return true
    }
    for (let from = 0; from < line.chainageLength; from += WIRE_PIECE) {
      if (!near(from)) continue
      const builder = new WireBuilder()
      // A few metres into the next piece, so the span across the join is drawn.
      addCatenary(builder, from, Math.min(from + WIRE_PIECE + 6, line.chainageLength), frameAt, open)
      if (builder.empty) continue
      const geometry = builder.build()
      geometry.computeBoundingBox()
      const mesh = new Mesh(geometry, live.wireMaterial.material)
      mesh.name = 'catenary-wires'
      mesh.matrixAutoUpdate = false
      mesh.visible = false
      // The ribbons are widened in the vertex shader, past any bounding volume of the wires themselves.
      mesh.frustumCulled = false
      this.wires.push({ mesh, box: geometry.boundingBox!.clone(), from })
      this.group.add(mesh)
    }
    // A loop's wire follows its own tracks, which no portal face moves.
    for (const loop of moved === null ? live.loops.loops : []) {
      const builder = new WireBuilder()
      // Wire only where the loop has left the main track, whose own wire covers the rest.
      const loopAt = (arc: number, point: Vector3, right: Vector3) => {
        loopFrame.point(arc, -1, point)
        loopFrame.tangent(arc, 1, t)
        const l = Math.hypot(t.x, t.z) || 1
        right.set((-t.z / l) * loop.side, 0, (t.x / l) * loop.side)
      }
      const apart = (arc: number) => Math.abs(loopFrame.lateral(arc, -1)) >= LOOP_CLEAR
      addCatenary(builder, loop.crossing - loop.reach, loop.crossing + loop.reach, loopAt, apart, loop.crossing - loop.half)
      if (builder.empty) continue
      const geometry = builder.build()
      geometry.computeBoundingBox()
      const mesh = new Mesh(geometry, live.wireMaterial.material)
      mesh.name = 'loop-wires'
      mesh.matrixAutoUpdate = false
      mesh.visible = false
      mesh.frustumCulled = false
      this.wires.push({ mesh, box: geometry.boundingBox!.clone(), from: -1 })
      this.group.add(mesh)
    }
    const { x, z } = this.camera
    if (Number.isFinite(x)) {
      this.portals.update(x, z)
      this.portalsNear.update(x, z)
      this.masts.update(x, z)
    }
  }

  /** `set` with the new copies in place when it holds as many, else a new set in its stead. */
  private refill(set: NearInstances | null, matrices: number[], positions: number[], geometry: () => BufferGeometry, material: Material, distance: number, name: string, inner = 0): NearInstances {
    if (set && set.total === positions.length / 2) {
      for (let k = 0; k < set.total; k++) set.setCopy(k, matrices.slice(k * 16, k * 16 + 16), positions[k * 2]!, positions[k * 2 + 1]!)
      return set
    }
    set?.dispose()
    const made = new NearInstances(geometry(), material, new Float32Array(matrices), new Float32Array(positions), distance, name, inner)
    made.mesh.receiveShadow = true
    this.group.add(made.mesh)
    return made
  }

  private planFences(live: Live): void {
    // The forests stream in after the first frame, and until they do every meadow looks open, so this waits for them.
    this.fenceForest = live.data.forest
    this.coverMoved = false
    const line = live.data.line
    const loops = line.stations.map((station) => station.chainage)
    this.fencePlan = planFences(line, worldFenceSite(live.data, live.covered), loops)
    this.fenceBoxes.length = 0
    const p = new Vector3()
    const pad = FENCE_OFFSET + 5
    for (const run of this.fencePlan.runs) {
      let x0 = Infinity
      let z0 = Infinity
      let x1 = -Infinity
      let z1 = -Infinity
      for (let s = run.start; s <= run.end + 24; s += 25) {
        line.pointAtChainage(Math.min(s, run.end), p)
        x0 = Math.min(x0, p.x)
        z0 = Math.min(z0, p.z)
        x1 = Math.max(x1, p.x)
        z1 = Math.max(z1, p.z)
      }
      this.fenceBoxes.push(x0 - pad, z0 - pad, x1 + pad, z1 + pad)
    }
    this.buildFences(live)
  }

  /** Sets `dummy` to the fence model's place on segment `q` of `run`. */
  private placeFence(dummy: Object3D, run: FencePlan['runs'][number], q: ReturnType<typeof fenceSegments>[number]): void {
    const dx = q.x1 - q.x0
    const dz = q.z1 - q.z0
    const run2 = Math.hypot(dx, dz) || 1
    dummy.position.set((q.x0 + q.x1) / 2, (q.y0 + q.y1) / 2, (q.z0 + q.z1) / 2)
    // The model's rails are on its +x side, which is left of its +z; turned end for end on the right of the line so they face the pasture.
    const turn = run.side > 0 ? -1 : 1
    // Yaw along the chord, then pitch with the ground so both posts touch it.
    dummy.rotation.set(0, Math.atan2(dx * turn, dz * turn), 0, 'YXZ')
    dummy.rotateX(-Math.atan2((q.y1 - q.y0) * turn, run2))
    // A chord on a curve is a few centimetres off `FENCE_SEGMENT`, so the model stretches to meet the next post.
    dummy.scale.set(1, 1, run2 / FENCE_SEGMENT)
    dummy.updateMatrix()
  }

  private buildFences(live: Live): void {
    const plan = this.fencePlan
    if (!plan) return
    for (const set of this.fences) set.dispose()
    this.fences = []
    this.fenceSlots.length = 0
    const fence: number[] = []
    const fencePositions: number[] = []
    const gate: number[] = []
    const gatePositions: number[] = []
    const dummy = new Object3D()
    for (const run of plan.runs) {
      this.fenceSlots.push(fencePositions.length / 2, gatePositions.length / 2)
      fenceSegments(live.data.line, live.data.field, run).forEach((q, i) => {
        this.placeFence(dummy, run, q)
        const isGate = i === run.gate
        ;(isGate ? gate : fence).push(...dummy.matrix.elements)
        ;(isGate ? gatePositions : fencePositions).push(dummy.position.x, dummy.position.z)
      })
    }
    const material = live.fenceMaterial.material
    this.fences = [
      new NearInstances(fenceBuilder().build(), material, new Float32Array(fence), new Float32Array(fencePositions), FENCE_DISTANCE, 'fences'),
      new NearInstances(gateBuilder().build(), material, new Float32Array(gate), new Float32Array(gatePositions), FENCE_DISTANCE, 'fence-gates'),
    ]
    for (const set of this.fences) {
      set.mesh.receiveShadow = true
      this.group.add(set.mesh)
      if (Number.isFinite(this.camera.x)) set.update(this.camera.x, this.camera.z)
    }
  }

  /**
   * Sets the fence runs inside the changed `box` on the new ground, in place:
   * the same meshes keep drawing, so no material is built again. A ground
   * change moves posts up and down but never adds or removes one.
   */
  private moveFences(live: Live, box: { x0: number; z0: number; x1: number; z1: number }): void {
    const plan = this.fencePlan
    const [fences, gates] = this.fences
    if (!plan || !fences || !gates) return
    const b = this.fenceBoxes
    const dummy = new Object3D()
    for (let r = 0; r < plan.runs.length; r++) {
      const k = r * 4
      if (b[k]! > box.x1 || b[k + 2]! < box.x0 || b[k + 1]! > box.z1 || b[k + 3]! < box.z0) continue
      const run = plan.runs[r]!
      let fence = this.fenceSlots[r * 2]!
      const gate = this.fenceSlots[r * 2 + 1]!
      fenceSegments(live.data.line, live.data.field, run).forEach((q, i) => {
        this.placeFence(dummy, run, q)
        if (i === run.gate) gates.setCopy(gate, dummy.matrix.elements, dummy.position.x, dummy.position.z)
        else fences.setCopy(fence++, dummy.matrix.elements, dummy.position.x, dummy.position.z)
      })
    }
    if (Number.isFinite(this.camera.x)) for (const set of this.fences) set.update(this.camera.x, this.camera.z)
  }

  /** Names of what is still building; empty when the railway round the camera is final. */
  unsettled(): string[] {
    const live = this.live
    if (!live) return ['init']
    const waits: [string, boolean][] = [
      ['track chunks', live.chunks.complete],
      ['tunnels', !live.tubes.pending(this.camera)],
      ['ground', this.changed.x0 > this.changed.x1],
      ['fences', live.data.forest === this.fenceForest && !this.coverMoved],
    ]
    return waits.filter(([, done]) => !done).map(([name]) => name)
  }

  settled(): boolean {
    return this.unsettled().length === 0
  }

  stats(): Record<string, number | string> {
    const live = this.live
    if (!live) return {}
    const counts = live.chunks.counts()
    const designs = live.chunks.designs
    return {
      trackChunksNear: counts.near,
      trackChunksFar: counts.far,
      trackTriangles: Math.round(live.chunks.triangles()),
      bridges: designs.length,
      bridgeMeshesDrawn: counts.bridges,
      viaductArches: designs.reduce((sum, d) => sum + d.arches.length, 0),
      portals: this.portals?.total ?? 0,
      portalsDrawn: (this.portals?.drawn ?? 0) + (this.portalsNear?.drawn ?? 0),
      masts: this.masts?.total ?? 0,
      mastsDrawn: this.masts?.drawn ?? 0,
      wireTriangles: this.wires.reduce((sum, wire) => sum + (wire.mesh.visible ? (wire.mesh.geometry.getIndex()?.count ?? 0) / 3 : 0), 0),
      fenceMetres: this.fencePlan ? this.fencePlan.runs.reduce((sum, run) => sum + run.end - run.start, 0) : 0,
      fencesDrawn: this.fences.reduce((sum, set) => sum + set.drawn, 0),
      tunnelsBuilt: live.tubes.built,
      tunnelTriangles: Math.round(live.tubes.triangles()),
      tubeCut: this.cutTunnel,
      trackUnsettled: this.unsettled().join(', '),
    }
  }

  dispose(): void {
    this.stopGround?.()
    this.stopCover?.()
    this.stopDecks?.()
    this.group.removeFromParent()
    const live = this.live
    this.live = null
    this.portals?.dispose()
    this.portalsNear?.dispose()
    this.masts?.dispose()
    for (const set of this.fences) set.dispose()
    for (const wire of this.wires) wire.mesh.geometry.dispose()
    for (const object of this.precompiled.splice(0)) object.dispose()
    if (!live) return
    for (const sphere of live.frame.tubeCutSpheres.array as Vector4[]) sphere.set(0, 0, 0, 0)
    live.chunks.dispose()
    live.tubes.dispose()
    live.trackMaterial.dispose()
    live.wireMaterial.dispose()
    live.tubeMaterial.dispose()
    live.mouthMaterial.dispose()
    live.fenceMaterial.dispose()
  }
}
