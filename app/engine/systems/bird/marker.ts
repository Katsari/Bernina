/**
 * Marks in the world for the flown eagle, made when it is first flown and
 * faded in and out instead of popping: the landing spot's outline, one
 * flat ring on the surface scaled with distance so it reads from 150 m;
 * the golden glints over race start perches, read from about 2 km; and the
 * race's finish gate, read from about 1.5 km.
 */
import { Mesh, PlaneGeometry, type PerspectiveCamera, type Scene } from 'three/webgpu'
import { createPerchMarkerMaterial, type PerchMarkerHandle } from '../../materials/nodes/perch-marker'
import { createFinishGateMaterials, type FinishGateHandle } from '../../materials/nodes/finish-gate'
import { createStartGlintMaterials, type StartGlintHandle } from '../../materials/nodes/start-glint'
import type { FrameUniforms } from '../../lighting/frame-uniforms'

/** Ring diameter at its nearest, metres, and as a share of the distance from the eye beyond that. */
const SIZE = 2.2
const SIZE_PER_METRE = 0.022
/** Metres over the surface, so the ring never sinks into it. */
const LIFT = 0.06
/** Seconds to fade in or out. */
const FADE = 0.25

export class PerchMarker {
  private mesh: Mesh | null = null
  private handle: PerchMarkerHandle | null = null
  private shown = 0
  private wanted = false

  constructor(private readonly scene: Scene, private readonly uniforms: FrameUniforms) {}

  /** Makes the ring, outside the frame loop. */
  build(): void {
    if (this.mesh) return
    this.handle = createPerchMarkerMaterial(this.uniforms)
    const geometry = new PlaneGeometry(1, 1)
    geometry.rotateX(-Math.PI / 2)
    this.mesh = new Mesh(geometry, this.handle.material)
    this.mesh.name = 'perch-marker'
    this.mesh.renderOrder = 10
    this.mesh.frustumCulled = false
  }

  /** Puts the ring at the spot (world metres) seen from `eye`, offered or committed. */
  show(x: number, y: number, z: number, eye: { x: number; y: number; z: number }, committed: boolean): void {
    if (!this.mesh) return
    const size = Math.max(SIZE, Math.hypot(x - eye.x, y - eye.y, z - eye.z) * SIZE_PER_METRE)
    this.mesh.position.set(x, y + LIFT, z)
    this.mesh.scale.setScalar(size)
    this.handle!.committed.value = committed ? 1 : 0
    this.wanted = true
    if (!this.mesh.parent) this.scene.add(this.mesh)
  }

  hide(): void {
    this.wanted = false
  }

  /** Fades toward shown or hidden; takes the ring out of the scene once faded. */
  update(dt: number): void {
    if (!this.mesh || !this.handle) return
    this.shown = Math.max(0, Math.min(1, this.shown + (this.wanted ? dt : -dt) / FADE))
    this.handle.opacity.value = this.shown
    if (this.shown <= 0 && this.mesh.parent) this.mesh.removeFromParent()
  }

  dispose(): void {
    this.mesh?.removeFromParent()
    this.mesh?.geometry.dispose()
    this.handle?.dispose()
    this.mesh = null
    this.handle = null
  }
}

/** Most start perches glinting at once. */
const GLINTS = 8
/** Sparkle width at the eye, metres, and more per metre of distance, so it stays about 50 pixels across at 1080p from 200 m to 2 km. */
const SPARKLE = 0.8
const SPARKLE_PER_METRE = 0.055
/** Column width and height, metres, at the eye and per metre of distance. */
const COLUMN_WIDTH = 1
const COLUMN_WIDTH_PER_METRE = 0.012
const COLUMN_HEIGHT = 60
const COLUMN_HEIGHT_PER_METRE = 0.15
/** Metres the sparkle sits over the perch, clear of the eagle's head when it stands there. */
const SPARKLE_LIFT = 1.6
/** Seconds the glints take to fade in or out. */
const GLINT_FADE = 0.6

/** The golden glints over race start perches: a sparkle facing the eye and a column of light turned toward it. */
export class StartGlints {
  private handle: StartGlintHandle | null = null
  private sparkleGeometry: PlaneGeometry | null = null
  private columnGeometry: PlaneGeometry | null = null
  private readonly sparkles: Mesh[] = []
  private readonly columns: Mesh[] = []
  private points: readonly { x: number; y: number; z: number }[] = []
  private shown = 0
  private wanted = false

  constructor(private readonly scene: Scene, private readonly uniforms: FrameUniforms) {}

  /** Makes the meshes, outside the frame loop. */
  build(): void {
    if (this.handle) return
    this.handle = createStartGlintMaterials(this.uniforms)
    this.sparkleGeometry = new PlaneGeometry(1, 1)
    this.columnGeometry = new PlaneGeometry(1, 1)
    this.columnGeometry.translate(0, 0.5, 0)
    for (let i = 0; i < GLINTS; i++) {
      const sparkle = new Mesh(this.sparkleGeometry, this.handle.sparkle)
      sparkle.name = 'start-glint'
      const column = new Mesh(this.columnGeometry, this.handle.column)
      column.name = 'start-glint-column'
      for (const mesh of [sparkle, column]) {
        mesh.renderOrder = 10
        mesh.frustumCulled = false
      }
      this.sparkles.push(sparkle)
      this.columns.push(column)
    }
  }

  /** The perches to mark, world metres of the feet; empty fades them all out. Kept by reference until changed. */
  show(points: readonly { x: number; y: number; z: number }[]): void {
    if (points.length > 0) this.points = points
    this.wanted = points.length > 0
  }

  /** Fades, faces each mark to `camera` and sizes it by distance; takes them out of the scene once faded. */
  update(dt: number, camera: PerspectiveCamera): void {
    const handle = this.handle
    if (!handle) return
    this.shown = Math.max(0, Math.min(1, this.shown + (this.wanted ? dt : -dt) / GLINT_FADE))
    handle.opacity.value = this.shown
    const eye = camera.position
    for (let i = 0; i < GLINTS; i++) {
      const sparkle = this.sparkles[i]!
      const column = this.columns[i]!
      const p = i < this.points.length && this.shown > 0 ? this.points[i]! : null
      if (!p) {
        if (sparkle.parent) sparkle.removeFromParent()
        if (column.parent) column.removeFromParent()
        continue
      }
      const y = p.y + SPARKLE_LIFT
      const distance = Math.hypot(p.x - eye.x, y - eye.y, p.z - eye.z)
      sparkle.position.set(p.x, y, p.z)
      sparkle.quaternion.copy(camera.quaternion)
      sparkle.scale.setScalar(SPARKLE + distance * SPARKLE_PER_METRE)
      column.position.set(p.x, y, p.z)
      column.rotation.set(0, Math.atan2(eye.x - p.x, eye.z - p.z), 0)
      column.scale.set(COLUMN_WIDTH + distance * COLUMN_WIDTH_PER_METRE, COLUMN_HEIGHT + distance * COLUMN_HEIGHT_PER_METRE, 1)
      if (!sparkle.parent) this.scene.add(sparkle)
      if (!column.parent) this.scene.add(column)
    }
  }

  dispose(): void {
    for (const mesh of [...this.sparkles, ...this.columns]) mesh.removeFromParent()
    this.sparkles.length = 0
    this.columns.length = 0
    this.sparkleGeometry?.dispose()
    this.columnGeometry?.dispose()
    this.handle?.dispose()
    this.handle = null
  }
}

/** A finish gate as the race gives it: the middle of its box on the ground, the unit vector along the platform, and its size, world metres. */
export interface GateBox {
  x: number
  z: number
  ground: number
  alongX: number
  alongZ: number
  halfLength: number
  height: number
}

/** Pillar width at the eye, metres, and more per metre of distance, so it stays about 20 pixels across at 1080p out to 1.5 km. */
const PILLAR_WIDTH = 2
const PILLAR_WIDTH_PER_METRE = 0.025
/** Pillar height: at least this share of the gate's, and metres more per metre of distance, so from afar it rises over the ridges in front of the station. */
const PILLAR_OVER = 1.4
const PILLAR_RISE_PER_METRE = 0.15
/** Glow width at the eye and per metre of distance, about 50 pixels across at 1080p from 200 m to 1.5 km as the start glint's; it sits at the top of the gate. */
const GLOW = 5
const GLOW_PER_METRE = 0.055
/** Seconds the gate takes to fade in or out. */
const GATE_FADE = 0.8

/** The race's finish gate: a gold pillar and glow at each end and a faint curtain of light along the platform between them. */
export class FinishGateMarker {
  private handle: FinishGateHandle | null = null
  private pillarGeometry: PlaneGeometry | null = null
  private glowGeometry: PlaneGeometry | null = null
  private curtainGeometry: PlaneGeometry | null = null
  private readonly pillars: Mesh[] = []
  private readonly glows: Mesh[] = []
  private curtain: Mesh | null = null
  private gate: GateBox | null = null
  private shown = 0
  private wanted = false

  constructor(private readonly scene: Scene, private readonly uniforms: FrameUniforms) {}

  /** Makes the meshes, outside the frame loop. */
  build(): void {
    if (this.handle) return
    this.handle = createFinishGateMaterials(this.uniforms)
    this.pillarGeometry = new PlaneGeometry(1, 1)
    this.pillarGeometry.translate(0, 0.5, 0)
    this.glowGeometry = new PlaneGeometry(1, 1)
    this.curtainGeometry = new PlaneGeometry(1, 1)
    this.curtainGeometry.translate(0, 0.5, 0)
    for (let i = 0; i < 2; i++) {
      this.pillars.push(new Mesh(this.pillarGeometry, this.handle.pillar))
      this.glows.push(new Mesh(this.glowGeometry, this.handle.glow))
    }
    this.curtain = new Mesh(this.curtainGeometry, this.handle.curtain)
    for (const mesh of this.meshes()) {
      mesh.name = 'finish-gate'
      mesh.renderOrder = 10
      mesh.frustumCulled = false
    }
  }

  private meshes(): Mesh[] {
    return this.curtain ? [...this.pillars, ...this.glows, this.curtain] : []
  }

  /** The gate to mark, or null to fade it out. Kept by reference until changed. */
  show(gate: GateBox | null): void {
    if (gate) this.gate = gate
    this.wanted = gate !== null
  }

  /** Fades, turns the pillars and glows to `camera` and sizes them by distance; takes them out of the scene once faded. */
  update(dt: number, camera: PerspectiveCamera): void {
    const handle = this.handle
    const curtain = this.curtain
    if (!handle || !curtain) return
    this.shown = Math.max(0, Math.min(1, this.shown + (this.wanted ? dt : -dt) / GATE_FADE))
    handle.opacity.value = this.shown
    const gate = this.gate
    if (!gate || this.shown <= 0) {
      for (const mesh of this.meshes()) if (mesh.parent) mesh.removeFromParent()
      return
    }
    const eye = camera.position
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? 1 : -1
      const x = gate.x + gate.alongX * gate.halfLength * side
      const z = gate.z + gate.alongZ * gate.halfLength * side
      const distance = Math.hypot(x - eye.x, gate.ground - eye.y, z - eye.z)
      const pillar = this.pillars[i]!
      pillar.position.set(x, gate.ground, z)
      pillar.rotation.set(0, Math.atan2(eye.x - x, eye.z - z), 0)
      pillar.scale.set(PILLAR_WIDTH + distance * PILLAR_WIDTH_PER_METRE, gate.height * PILLAR_OVER + distance * PILLAR_RISE_PER_METRE, 1)
      const glow = this.glows[i]!
      glow.position.set(x, gate.ground + gate.height, z)
      glow.quaternion.copy(camera.quaternion)
      glow.scale.setScalar(GLOW + distance * GLOW_PER_METRE)
    }
    curtain.position.set(gate.x, gate.ground, gate.z)
    curtain.rotation.set(0, Math.atan2(-gate.alongZ, gate.alongX), 0)
    curtain.scale.set(gate.halfLength * 2, gate.height, 1)
    handle.length.value = gate.halfLength * 2
    for (const mesh of this.meshes()) if (!mesh.parent) this.scene.add(mesh)
  }

  dispose(): void {
    for (const mesh of this.meshes()) mesh.removeFromParent()
    this.pillars.length = 0
    this.glows.length = 0
    this.curtain = null
    this.pillarGeometry?.dispose()
    this.glowGeometry?.dispose()
    this.curtainGeometry?.dispose()
    this.handle?.dispose()
    this.handle = null
  }
}
