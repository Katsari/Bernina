import {
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  Sphere,
  Vector3,
  Color,
  DynamicDrawUsage,
  BufferGeometry,
  type Material,
  type MeshToonMaterial,
  type PerspectiveCamera,
  type Texture,
} from 'three'
import { computeOutlineNormals } from '../geometry'
import { createOutlineMaterial, createToonMaterial } from '../materials'
import { disposeModel, loadModel, modelGeometry } from '../models'
import { RAIL_TOP } from '../models/consist'
import { palette } from '../../engine/palette'
import type { TrackLine } from '../../engine/track/line'
import { addCatenary, CONTACT_HEIGHT, MAST_SPACING, mastBuilder, WireBuilder } from '../../engine/systems/track/catenary'
import { createWireMesh, paintTrackTile } from './wires'
import { BlobShadows } from './blob-shadows'
import {
  BODY_ABOVE_WHEEL,
  PANTOGRAPH_AT,
  PANTOGRAPH_BASE,
  PANTOGRAPH_HEIGHT,
  triangles,
  WHEEL_RADIUS,
  INTERIORS,
} from '../../engine/train/cars'
import { buildLegacyCarGeometries, type LegacyCarGeometries as CarGeometries } from './legacy-geometries'
import { arcOfChainage, CAR_LENGTHS, CAR_MODELS, lineTimetable, MAX_CARS, TrackFrame, UNIT_CARS, UNIT_COUNT, type CarLayout } from '../../engine/train/layout'
import { KIND } from '../../engine/train/builder'
import { buildOutsideCar } from '../../engine/train/interiors/outside'
import { VARIANTS, variantOf } from '../../engine/train/interiors/plans'
import { createOutsideInteriorMaterial } from '../materials/interior'
import { newPosition, setSeason, timeAtArc, TURNOUT_LENGTH, trainAt, type ServiceSeason, type Timetable, type TrainPosition } from '../../engine/train/timetable'

export { LINE_SPEED } from '../../engine/train/timetable'
export { arcOfChainage, lineTimetable, MAX_CARS, TrackFrame, UNIT_CARS, UNIT_COUNT } from '../../engine/train/layout'
/** The sky colours the reference engine's weather writes each frame; its train paint no longer reads them. */
export interface WindowSky {
  zenith: { value: Color }
  horizon: { value: Color }
}

export { RAIL_TOP }
const LOOP_MODEL = 'track/track-tile'
const TRAIN_OUTLINE = 0.03
/** Sampled from `scene-night.jpeg`. */
const WINDOW_LIT = palette.litWindow
/** Beyond this a train is under two pixels long and is not drawn, in metres. */
const DRAW_DISTANCE = 9000
/** Loop tiles carry sleepers, so they end where the main track's sleepers do, in metres. */
const LOOP_DISTANCE = 1500
const NEAR_DISTANCE = 320
const STATION_HORN_BEFORE = 150
const TUNNEL_HORN_BEFORE = 100
const HORN_GAP = 4
/** A move larger than this in one update is a jump, not a run, and fires no events. */
const JUMP = 50
const TILE_LENGTH = 8
/**
 * Height of a car's blob shadow over the curve, in metres: just over the rail
 * heads, so it shades rails, sleepers and ballast alike and never cuts
 * through them, where the depth buffer would make it flicker far away.
 */
export const SHADOW_ABOVE = RAIL_TOP + 0.02
/** Shadow width, in metres: the 2.65 m body and a soft edge. */
const SHADOW_WIDTH = 3.1
const SHADOW_OVERHANG = 0.6
/** The gangway reaches this far into each car's end, in metres, so no light shows at its ends in a curve. */
const GANGWAY_TUCK = 0.12

export interface TrainEvent {
  time: number
  train: number
  kind: 'station' | 'tunnel' | 'depart'
  name: string
}

interface HornPoint {
  arc: number
  kind: 'station' | 'tunnel'
  name: string
}

function hornPoints(line: TrackLine): { down: HornPoint[]; up: HornPoint[] } {
  const down: HornPoint[] = []
  const up: HornPoint[] = []
  for (const station of line.stations) {
    const arc = arcOfChainage(line, station.chainage)
    down.push({ arc: arc - STATION_HORN_BEFORE, kind: 'station', name: station.name })
    up.push({ arc: arc + STATION_HORN_BEFORE, kind: 'station', name: station.name })
  }
  for (const tunnel of line.tunnels) {
    const name = tunnel.name || 'tunnel'
    down.push({ arc: arcOfChainage(line, tunnel.start) - TUNNEL_HORN_BEFORE, kind: 'tunnel', name })
    up.push({ arc: arcOfChainage(line, tunnel.end) + TUNNEL_HORN_BEFORE, kind: 'tunnel', name })
  }
  return { down, up }
}

export interface TrainModels {
  cars: CarGeometries
  loop: BufferGeometry
  lettering: Texture
}

/** The trains dispose `lettering` with themselves. */
export async function loadTrainModels(lettering: Texture): Promise<TrainModels> {
  const group = await loadModel(`/models/${LOOP_MODEL}.glb`)
  const loop = modelGeometry(group)
  paintTrackTile(loop)
  disposeModel(group)
  const cars = buildLegacyCarGeometries()
  for (const hull of cars.hulls) computeOutlineNormals(hull)
  return { cars, loop, lettering }
}

export function disposeTrainModels(models: TrainModels): void {
  const c = models.cars
  for (const g of [...c.near, ...c.far, ...c.hulls, c.bogie, c.pantograph, c.gangway, models.loop]) g.dispose()
  models.lettering.dispose()
}

/** The reference engine's `window.__trains`, typed apart from the WebGPU engine's hook of the same name. */
interface ReferenceTrainsDebug {
      time(): number
      setTime(seconds: number): void
      advance(seconds: number): void
      hold(on: boolean): void
      state(): {
        time: number
        trains: { middle: number; direction: number; speed: number; stoppedAt: string; active: boolean; x: number; y: number; z: number }[]
      }
      events(): TrainEvent[]
      glow(intensity: number): void
      season(season: ServiceSeason): void
}

const hooks = globalThis as unknown as { __trains?: ReferenceTrainsDebug }

interface Drawn {
  mesh: InstancedMesh
  outline: InstancedMesh | null
  /** The panes, drawn after the solid world so the interior shows through them. */
  glass: InstancedMesh | null
  state: InstancedBufferAttribute
  used: number
}

function freeCab(cars: readonly CarLayout[], c: number): boolean {
  const car = cars[c]!
  if (car.model !== 0) return false
  return car.reversed ? c === cars.length - 1 : c === 0
}

export class Trains {
  readonly group = new Group()
  readonly table: Timetable
  readonly frame: TrackFrame
  readonly positions: TrainPosition[] = Array.from({ length: UNIT_COUNT }, () => newPosition())
  readonly cars = UNIT_CARS
  readonly carCentres = new Float32Array(UNIT_COUNT * MAX_CARS * 3)
  readonly bogieArcs = new Float64Array(UNIT_COUNT * MAX_CARS * 2)
  readonly windowGlow = { value: new Color(0, 0, 0) }
  readonly sky: WindowSky = {
    zenith: { value: new Color(palette.skyZenithNoon) },
    horizon: { value: new Color(palette.skyHorizonNoon) },
  }
  time: number
  /** Review renders hold the clock still, so the picture is exact. */
  holding = false
  onEvent: ((event: TrainEvent) => void) | null = null
  readonly log: TrainEvent[] = []
  readonly drawn: boolean[] = Array.from({ length: UNIT_COUNT }, () => false)
  /** Daylight share at an arc length, 0 deep in a tunnel to 1 in the open; the cars are shaded by it. */
  daylightAt: ((arc: number) => number) | null = null
  private carDaylight = 1

  private readonly near: Drawn[]
  private readonly far: Drawn[]
  /** Metres within which a car's interior is drawn behind its glass; 0 for none. */
  private readonly interiorRange = { value: 0 }
  /** One reduced interior per car type, instanced over the cars near the camera. */
  private readonly outside: InstancedMesh[]
  private readonly outsideUsed: number[]
  /** Index into `VARIANTS` of each car, by train and car. */
  private readonly carVariant = new Int8Array(UNIT_COUNT * MAX_CARS)
  private readonly bogies: Drawn
  private readonly pantographs: Drawn
  private readonly gangways: Drawn
  private readonly materials: Material[] = []
  private readonly lettering: Texture
  private readonly loopMesh: InstancedMesh
  private loopMatrices = new Float32Array(0)
  /** First tile of each loop in `loopMatrices`, with one past the last at the end. */
  private readonly loopStarts: number[] = []
  private readonly loopSpheres: Sphere[] = []
  /** 1 while loop k is written into `loopMesh`; 2 before the first write. */
  private loopsShown = new Uint8Array(0)
  private readonly loopMasts: InstancedMesh
  private readonly loopWires: Mesh
  private readonly shadows = new BlobShadows(UNIT_COUNT * MAX_CARS, 'train-shadows')
  private readonly horns: { down: HornPoint[]; up: HornPoint[] }
  private readonly lastHead = new Float64Array(UNIT_COUNT).fill(NaN)
  private readonly lastSpeed = new Float64Array(UNIT_COUNT)
  private readonly lastHorn = new Float64Array(UNIT_COUNT).fill(-Infinity)
  private readonly frustum = new Frustum()
  private readonly projection = new Matrix4()
  private readonly matrix = new Matrix4()
  private readonly front = new Vector3()
  private readonly rear = new Vector3()
  private readonly axisX = new Vector3()
  private readonly axisY = new Vector3()
  private readonly axisZ = new Vector3()
  private readonly origin = new Vector3()
  private readonly up = new Vector3(0, 1, 0)
  private readonly centre = new Vector3()
  private readonly wireAt = new Vector3()
  private readonly cameraAt = new Vector3()
  private readonly lastFace = new Vector3()
  private readonly face = new Vector3()
  private readonly along = new Vector3()
  private readonly bodyAt = new Vector3()
  private readonly sphere = new Sphere(new Vector3(), 0)
  private hasCamera = false

  constructor(models: TrainModels, readonly line: TrackLine, startTime: number) {
    this.group.name = 'trains'
    this.table = lineTimetable(line)
    this.frame = new TrackFrame(line, this.table)
    this.time = startTime
    this.lettering = models.lettering
    const outlineMaterial = createOutlineMaterial({ thickness: TRAIN_OUTLINE, instanced: true, name: 'train-outline' })
    this.materials.push(outlineMaterial)
    const cars = models.cars
    const perModel = CAR_MODELS.map((_, m) => UNIT_CARS.reduce((sum, list) => sum + list.filter((c) => c.model === m).length, 0))
    const carCount = UNIT_CARS.reduce((sum, list) => sum + list.length, 0)
    const make = (name: string, geometry: BufferGeometry, count: number, material: Material, hull: BufferGeometry | null): Drawn => {
      const mesh = new InstancedMesh(geometry, material, count)
      mesh.name = name
      const state = new InstancedBufferAttribute(new Float32Array(count * 3), 3)
      state.setUsage(DynamicDrawUsage)
      geometry.setAttribute('aInstanceState', state)
      mesh.instanceMatrix.setUsage(DynamicDrawUsage)
      let outline: InstancedMesh | null = null
      if (hull) {
        outline = new InstancedMesh(hull, outlineMaterial, count)
        outline.name = `${name}-outline`
        // The hull draws the same instances, so it shares the matrix buffer.
        outline.instanceMatrix = mesh.instanceMatrix
      }
      for (const m of outline ? [mesh, outline] : [mesh]) {
        // Culled per train in `update`, by writing only visible trains.
        m.frustumCulled = false
        m.count = 0
        this.group.add(m)
      }
      return { mesh, outline, glass: null, state, used: 0 }
    }
    // Plain vertex-coloured paint: the lettering, lit panes and lamps draw only in the WebGPU engine.
    const material = (_interior: (typeof INTERIORS)[keyof typeof INTERIORS] | null, _wheels: boolean, name: string) => {
      const m = createToonMaterial({ vertexColors: true, noise: 0.03, name })
      this.materials.push(m)
      return m
    }
    this.near = CAR_MODELS.map((model, m) => make(`train-${model}`, cars.near[m]!, perModel[m]!, material(INTERIORS[model], false, `train-${model}`), cars.hulls[m]!))
    // The panes move to a pass of their own, drawn after the solid world, so the interior behind them shows.
    this.near.forEach((d, m) => {
      const [body, panes] = splitGlass(d.mesh.geometry)
      d.mesh.geometry = body
      const glassMaterial = createToonMaterial({ vertexColors: true, noise: 0.03, name: `train-${CAR_MODELS[m]}-glass` })
      this.materials.push(glassMaterial)
      const glass = new InstancedMesh(panes, glassMaterial, perModel[m]!)
      glass.name = `train-${CAR_MODELS[m]}-glass`
      glass.instanceMatrix = d.mesh.instanceMatrix
      glass.frustumCulled = false
      glass.count = 0
      // Before the other see-through things: water or a fog bank in front of a train covers its glass.
      glass.renderOrder = -1
      this.group.add(glass)
      d.glass = glass
      // Seen through a near car's windows, the outline's far side would stand where the far windows are.
      const model = CAR_MODELS[m]!
      const inside = INTERIORS[model]
      const cutaway = { range: this.interiorRange, y0: inside.sill - 0.1, y1: model === 'panorama' ? 4 : inside.head + 0.1, half: CAR_LENGTHS[model] / 2 }
      const outline = createOutlineMaterial({ thickness: TRAIN_OUTLINE, instanced: true, name: `train-${model}-outline`, cutaway })
      this.materials.push(outline)
      d.outline!.material = outline
    })
    UNIT_CARS.forEach((list, t) => list.forEach((_, c) => (this.carVariant[t * MAX_CARS + c] = VARIANTS.indexOf(variantOf(list, c, CAR_MODELS)))))
    const perVariant = VARIANTS.map((_, v) => this.carVariant.filter((x, i) => x === v && i % MAX_CARS < UNIT_CARS[Math.floor(i / MAX_CARS)]!.length).length)
    const outsideMaterial = createOutsideInteriorMaterial({ name: 'train-interiors', range: this.interiorRange, glow: this.windowGlow })
    this.materials.push(outsideMaterial)
    this.outside = VARIANTS.map((variant, v) => {
      const mesh = new InstancedMesh(buildOutsideCar(variant), outsideMaterial, Math.max(1, perVariant[v]!))
      mesh.name = `train-interior-${variant}`
      mesh.instanceMatrix.setUsage(DynamicDrawUsage)
      mesh.frustumCulled = false
      mesh.count = 0
      mesh.visible = false
      this.group.add(mesh)
      return mesh
    })
    this.outsideUsed = VARIANTS.map(() => 0)
    this.far = CAR_MODELS.map((model, m) => make(`train-${model}-far`, cars.far[m]!, perModel[m]!, material(null, false, `train-${model}-far`), null))
    this.bogies = make('train-bogies', cars.bogie, carCount * 2, material(null, true, 'train-bogies'), null)
    this.pantographs = make('train-pantographs', cars.pantograph, carCount, material(null, false, 'train-pantographs'), null)
    this.gangways = make('train-gangways', cars.gangway, carCount, material(null, false, 'train-gangways'), null)
    this.loopMesh = this.buildLoop(models.loop)
    this.group.add(this.loopMesh)
    const wires = new WireBuilder()
    this.loopMasts = this.buildLoopCatenary(wires, this.loopMesh.material as MeshToonMaterial)
    this.loopWires = createWireMesh(wires.build(), 'loop-wires')
    this.group.add(this.loopMasts, this.loopWires)
    this.group.add(this.shadows.mesh)
    this.horns = hornPoints(line)
    this.update(0, null)
  }

  setSeason(season: ServiceSeason): void {
    setSeason(this.table, season)
  }

  /** Metres within which the cars' interiors show through their glass; 0 keeps the painted look. */
  setInteriorRange(metres: number): void {
    this.interiorRange.value = metres
  }

  private buildLoop(geometry: BufferGeometry): InstancedMesh {
    const table = this.table
    const reach = table.loopHalf + TURNOUT_LENGTH
    const perLoop = Math.ceil((2 * reach) / TILE_LENGTH)
    const mesh = new InstancedMesh(
      geometry,
      createToonMaterial({ vertexColors: true, noise: 0.03, name: 'loop-track' }),
      perLoop * table.crossings.length,
    )
    mesh.name = 'passing-loops'
    mesh.frustumCulled = false
    let count = 0
    const points: Vector3[] = []
    for (const crossing of table.crossings) {
      this.loopStarts.push(count)
      points.length = 0
      for (let k = 0; k < perLoop; k++) {
        const arc = crossing - reach + (k + 0.5) * TILE_LENGTH
        // The first metres of each turnout would lie on the main track's rails.
        if (Math.abs(this.frame.lateral(arc, -1)) < 0.3) continue
        this.frame.point(arc, -1, this.origin)
        this.frame.tangent(arc, -1, this.axisZ)
        this.placeFrame(this.axisZ, this.origin, 0)
        mesh.setMatrixAt(count++, this.matrix)
        points.push(this.origin.clone())
      }
      const sphere = new Sphere().setFromPoints(points)
      sphere.radius += TILE_LENGTH
      this.loopSpheres.push(sphere)
    }
    this.loopStarts.push(count)
    this.loopsShown = new Uint8Array(table.crossings.length).fill(2)
    this.loopMatrices = new Float32Array(mesh.instanceMatrix.array.subarray(0, count * 16))
    mesh.count = count
    return mesh
  }

  /** Wire only where the loop has left the main track, whose own wire covers the rest. */
  private buildLoopCatenary(wires: WireBuilder, material: MeshToonMaterial): InstancedMesh {
    const table = this.table
    const frame = this.frame
    const reach = table.loopHalf + TURNOUT_LENGTH
    const along = new Vector3()
    const perLoop = Math.floor((2 * table.loopHalf) / MAST_SPACING) + 1
    const masts = new InstancedMesh(mastBuilder().build(), material, perLoop * table.crossings.length)
    masts.name = 'loop-masts'
    let count = 0
    table.crossings.forEach((crossing, k) => {
      const side = frame.sides[k]!
      // Away from the main track, so the loop's masts stand outside both tracks.
      const outward = (arc: number, out: Vector3) => {
        frame.tangent(arc, 1, along)
        const l = Math.hypot(along.x, along.z) || 1
        return out.set((-along.z / l) * side, 0, (along.x / l) * side)
      }
      addCatenary(
        wires,
        crossing - reach,
        crossing + reach,
        (arc, point, right) => {
          frame.point(arc, -1, point)
          outward(arc, right)
        },
        (arc) => Math.abs(frame.lateral(arc, -1)) >= 0.3,
        crossing - table.loopHalf,
      )
      const first = crossing - table.loopHalf
      for (let arc = first; arc <= crossing + table.loopHalf && count < masts.count; arc += MAST_SPACING) {
        frame.point(arc, -1, this.origin)
        outward(arc, this.axisX)
        this.axisZ.crossVectors(this.axisX, this.up)
        this.matrix.makeBasis(this.axisX, this.up, this.axisZ)
        this.matrix.setPosition(this.origin)
        masts.setMatrixAt(count++, this.matrix)
      }
    })
    masts.count = count
    masts.computeBoundingSphere()
    return masts
  }

  private placeFrame(forward: Vector3, at: Vector3, height: number): void {
    const z = this.axisZ.copy(forward)
    const x = this.axisX.crossVectors(this.up, z).normalize()
    const y = this.axisY.crossVectors(z, x)
    this.matrix.makeBasis(x, y, z)
    this.matrix.setPosition(at.x + y.x * height, at.y + y.y * height, at.z + y.z * height)
  }

  setTime(seconds: number): void {
    this.time = seconds
    this.lastHead.fill(NaN)
  }

  /** Trains outside the camera's frustum or draw distance are not written; a null camera draws every train near. */
  update(dt: number, camera: PerspectiveCamera | null): void {
    if (!this.holding) this.time += dt
    this.hasCamera = camera !== null
    if (camera) {
      this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      this.frustum.setFromProjectionMatrix(this.projection)
      this.cameraAt.copy(camera.position)
    }
    for (const d of this.near) d.used = 0
    for (const d of this.far) d.used = 0
    this.outsideUsed.fill(0)
    this.bogies.used = this.pantographs.used = this.gangways.used = 0
    this.shadows.begin()
    for (let t = 0; t < UNIT_COUNT; t++) {
      const pos = trainAt(this.table, t, this.time, this.positions[t]!)
      if (!pos.active) {
        this.lastHead[t] = NaN
        this.drawn[t] = false
        this.placeTrain(t, pos, false)
        continue
      }
      this.events(t, pos)
      this.frame.point(pos.middle, pos.direction, this.centre)
      let visible = true
      if (camera) {
        const d = this.centre.distanceTo(camera.position)
        this.sphere.center.copy(this.centre)
        this.sphere.radius = this.table.units[t]!.length / 2 + 5
        visible = d < DRAW_DISTANCE && this.frustum.intersectsSphere(this.sphere)
      }
      this.drawn[t] = visible
      this.placeTrain(t, pos, visible)
    }
    for (const d of [...this.near, ...this.far, this.bogies, this.pantographs, this.gangways]) this.finish(d)
    for (let v = 0; v < this.outside.length; v++) {
      const mesh = this.outside[v]!
      mesh.count = this.outsideUsed[v]!
      mesh.visible = mesh.count > 0
      mesh.instanceMatrix.needsUpdate = true
    }
    this.shadows.end()
    this.showLoops(camera)
  }

  private showLoops(camera: PerspectiveCamera | null): void {
    let changed = false
    for (let k = 0; k < this.loopSpheres.length; k++) {
      const s = this.loopSpheres[k]!
      const on = !camera || (s.center.distanceTo(this.cameraAt) - s.radius < LOOP_DISTANCE && this.frustum.intersectsSphere(s)) ? 1 : 0
      if (on !== this.loopsShown[k]) changed = true
      this.loopsShown[k] = on
    }
    if (!changed) return
    const array = this.loopMesh.instanceMatrix.array as Float32Array
    let used = 0
    for (let k = 0; k < this.loopSpheres.length; k++) {
      if (!this.loopsShown[k]) continue
      const from = this.loopStarts[k]!
      const to = this.loopStarts[k + 1]!
      array.set(this.loopMatrices.subarray(from * 16, to * 16), used * 16)
      used += to - from
    }
    this.loopMesh.count = used
    this.loopMesh.instanceMatrix.needsUpdate = true
  }

  private finish(d: Drawn): void {
    d.mesh.count = d.used
    if (d.outline) d.outline.count = d.used
    if (d.glass) {
      d.glass.count = d.used
      d.glass.visible = d.used > 0
    }
    d.mesh.instanceMatrix.needsUpdate = true
    d.state.needsUpdate = true
  }

  private put(d: Drawn, lamps: number, roll: number): void {
    const i = d.used++
    d.mesh.setMatrixAt(i, this.matrix)
    d.state.setXYZ(i, lamps, roll, this.carDaylight)
  }

  private placeTrain(t: number, pos: TrainPosition, visible: boolean): void {
    const frame = this.frame
    const d = pos.direction
    // Cars are laid out by the way the consist faces, and follow the track
    // the way it runs, which differs while a train runs toward St. Moritz.
    const f = pos.facing
    const cars = this.cars[t]!
    for (let c = 0; c < cars.length; c++) {
      const car = cars[c]!
      const frontArc = pos.middle + f * car.front
      const rearArc = pos.middle + f * car.rear
      const k = t * MAX_CARS + c
      this.bogieArcs[k * 2] = frontArc
      this.bogieArcs[k * 2 + 1] = rearArc
      frame.point(frontArc, d, this.front)
      frame.point(rearArc, d, this.rear)
      this.carCentres[k * 3] = (this.front.x + this.rear.x) / 2
      this.carCentres[k * 3 + 1] = (this.front.y + this.rear.y) / 2
      this.carCentres[k * 3 + 2] = (this.front.z + this.rear.z) / 2
      if (!visible) continue
      this.carDaylight = this.daylightAt ? this.daylightAt((frontArc + rearArc) / 2) : 1

      const toCar = this.hasCamera ? this.cameraAt.distanceToSquared(this.origin.set(this.carCentres[k * 3]!, this.carCentres[k * 3 + 1]!, this.carCentres[k * 3 + 2]!)) : 0
      const near = toCar < NEAR_DISTANCE * NEAR_DISTANCE
      // The interior reaches half a car past the range, where its far end fades.
      const inside = this.hasCamera && this.interiorRange.value > 0 && Math.sqrt(toCar) < this.interiorRange.value + car.length / 2

      // Bogies follow the track under them, each on its own tangent; far away they are part of the car.
      if (near) {
        for (let b = 0; b < 2; b++) {
          const arc = b === 0 ? frontArc : rearArc
          frame.point(arc, d, this.origin)
          frame.tangent(arc, d, this.axisZ)
          if (d !== f) this.axisZ.negate()
          this.placeFrame(this.axisZ, this.origin, RAIL_TOP)
          this.put(this.bogies, 0, (f * arc) / WHEEL_RADIUS)
        }
      }

      // The body spans its two bogies, so it follows the chord between them
      // and bends through the curve as a train does, one car at a time.
      const along = this.along.subVectors(this.front, this.rear).normalize()
      this.origin.addVectors(this.front, this.rear).multiplyScalar(0.5)
      this.placeFrame(along, this.origin, RAIL_TOP + BODY_ABOVE_WHEEL)
      this.bodyAt.set(this.matrix.elements[12]!, this.matrix.elements[13]!, this.matrix.elements[14]!)
      this.face.copy(this.bodyAt).addScaledVector(along, car.length / 2)
      // Beyond the near distance the gap between cars is under a pixel, so no gangway is drawn.
      if (c > 0 && near) this.placeGangway()
      this.lastFace.copy(this.bodyAt).addScaledVector(along, -car.length / 2)
      this.axisZ.copy(along)

      this.placeFrame(this.axisZ, this.origin, SHADOW_ABOVE)
      this.shadows.add(this.matrix, SHADOW_WIDTH, car.length + SHADOW_OVERHANG)
      // A turned end car is the same model half a turn round.
      if (car.reversed) this.axisZ.negate()
      this.placeFrame(this.axisZ, this.origin, RAIL_TOP + BODY_ABOVE_WHEEL)
      let lamps = 0
      if (freeCab(cars, c)) {
        const cabWay = car.reversed ? -f : f
        lamps = cabWay === d ? 1 : -1
      }
      this.put((near ? this.near : this.far)[car.model]!, lamps, 0)
      if (inside) {
        const v = this.carVariant[k]!
        this.outside[v]!.setMatrixAt(this.outsideUsed[v]!++, this.matrix)
      }
      if (car.pantograph && near) {
        // Raised until the head meets the contact wire over it.
        const e = this.matrix.elements
        const at = PANTOGRAPH_AT
        this.origin.set(e[12]! + e[8]! * at + e[4]! * PANTOGRAPH_BASE, e[13]! + e[9]! * at + e[5]! * PANTOGRAPH_BASE, e[14]! + e[10]! * at + e[6]! * PANTOGRAPH_BASE)
        this.matrix.setPosition(this.origin)
        const middle = pos.middle + (f * (car.front + car.rear)) / 2 + (car.reversed ? -f : f) * at
        frame.point(middle, d, this.wireAt)
        const stretch = pantographStretch(this.origin.y, e[5]!, this.wireAt.y + CONTACT_HEIGHT)
        e[4]! *= stretch
        e[5]! *= stretch
        e[6]! *= stretch
        this.put(this.pantographs, 0, 0)
      }
    }
  }

  private placeGangway(): void {
    const a = this.lastFace
    const b = this.face
    this.axisZ.subVectors(a, b)
    const gap = this.axisZ.length()
    this.axisZ.divideScalar(gap || 1)
    this.centre.addVectors(a, b).multiplyScalar(0.5)
    this.placeFrame(this.axisZ, this.centre, 0)
    const e = this.matrix.elements
    const length = gap + 2 * GANGWAY_TUCK
    e[8]! *= length
    e[9]! *= length
    e[10]! *= length
    this.put(this.gangways, 0, 0)
  }

  private events(t: number, pos: TrainPosition): void {
    const head = pos.middle + (pos.direction * this.table.units[t]!.length) / 2
    const last = this.lastHead[t]!
    this.lastHead[t] = head
    const wasStopped = this.lastSpeed[t] === 0
    this.lastSpeed[t] = pos.speed
    if (Number.isNaN(last) || Math.abs(head - last) > JUMP) return
    if (wasStopped && pos.speed > 0) {
      this.fire(t, 'depart', '')
      return
    }
    if (head === last) return
    const points = pos.direction > 0 ? this.horns.down : this.horns.up
    for (let k = 0; k < points.length; k++) {
      const p = points[k]!
      if ((last - p.arc) * (head - p.arc) <= 0 && last !== p.arc) this.fire(t, p.kind, p.name)
    }
  }

  private fire(t: number, kind: TrainEvent['kind'], name: string): void {
    if (this.time - this.lastHorn[t]! < HORN_GAP) return
    this.lastHorn[t] = this.time
    const event: TrainEvent = { time: this.time, train: t, kind, name }
    if (this.log.length > 200) this.log.shift()
    this.log.push(event)
    this.onEvent?.(event)
  }

  stats(): Record<string, number | string> {
    let calls = 0
    let tris = 0
    const count = (mesh: InstancedMesh | null) => {
      if (!mesh || mesh.count === 0 || !mesh.visible) return
      calls++
      tris += triangles(mesh.geometry) * mesh.count
    }
    for (const d of [...this.near, ...this.far, this.bogies, this.pantographs, this.gangways]) {
      count(d.mesh)
      count(d.outline)
      count(d.glass)
    }
    let interiorCalls = 0
    let interiorTris = 0
    for (const mesh of this.outside) {
      if (!mesh.visible || mesh.count === 0) continue
      interiorCalls++
      interiorTris += triangles(mesh.geometry) * mesh.count
    }
    calls += interiorCalls
    tris += interiorTris
    count(this.shadows.mesh)
    const loopCalls = (this.loopMesh.count > 0 ? 1 : 0) + (this.loopMasts.count > 0 ? 1 : 0) + 1
    return {
      trainTime: Math.round(this.time * 10) / 10,
      trainPeriod: Math.round(this.table.period),
      trainsActive: this.positions.filter((p) => p.active).length,
      trainsDrawn: this.drawn.filter(Boolean).length,
      trainDrawCalls: calls,
      trainTriangles: Math.round(tris),
      trainInteriorDrawCalls: interiorCalls,
      trainInteriorTriangles: Math.round(interiorTris),
      loopDrawCalls: loopCalls,
      train0Middle: Math.round(this.positions[0]!.middle),
    }
  }

  installDebugHook(): void {
    hooks.__trains = {
      time: () => this.time,
      setTime: (seconds) => this.setTime(seconds),
      advance: (seconds) => {
        const holding = this.holding
        this.holding = false
        for (let run = 0; run < seconds; run += 0.25) this.update(Math.min(0.25, seconds - run), null)
        this.holding = holding
      },
      hold: (on) => {
        this.holding = on
      },
      state: () => ({
        time: this.time,
        trains: this.positions.map((p, t) => ({
          ...p,
          x: this.carCentres[(t * MAX_CARS + 1) * 3]!,
          y: this.carCentres[(t * MAX_CARS + 1) * 3 + 1]!,
          z: this.carCentres[(t * MAX_CARS + 1) * 3 + 2]!,
        })),
      }),
      events: () => [...this.log],
      glow: (intensity) => {
        this.windowGlow.value.set(WINDOW_LIT).multiplyScalar(intensity)
      },
      season: (season) => this.setSeason(season),
    }
  }

  /** On whichever of 16 headings has the clearest line of sight. Load time only. */
  viewFrom(distance: number, groundAt: (x: number, z: number) => number): { position: Vector3; target: Vector3 } {
    const middle = 3
    const target = new Vector3(this.carCentres[middle]!, this.carCentres[middle + 1]! + 2, this.carCentres[middle + 2]!)
    const candidate = new Vector3()
    const best = new Vector3()
    let bestClearance = -Infinity
    for (let h = 0; h < 16; h++) {
      const angle = (h / 16) * Math.PI * 2
      candidate.set(
        target.x + Math.cos(angle) * distance * 0.8,
        target.y + distance * 0.6,
        target.z + Math.sin(angle) * distance * 0.8,
      )
      let clearance = Infinity
      // The last tenth is left out: the sight line meets the train there.
      for (let k = 1; k < 36; k++) {
        const f = k / 40
        const x = candidate.x + (target.x - candidate.x) * f
        const z = candidate.z + (target.z - candidate.z) * f
        clearance = Math.min(clearance, candidate.y + (target.y - candidate.y) * f - groundAt(x, z))
      }
      if (clearance > bestClearance) {
        bestClearance = clearance
        best.copy(candidate)
      }
    }
    return { position: best, target }
  }

  /** Prefers open track about 700 m away that crosses the view. Load time only. */
  static timeInView(
    line: TrackLine,
    from: Vector3,
    to: Vector3,
    groundAt: (x: number, z: number) => number,
  ): number {
    const look = new Vector3().subVectors(to, from).normalize()
    const p = new Vector3()
    const ray = new Vector3()
    const tangent = new Vector3()
    let bestArc = -1
    let bestScore = Infinity
    for (let arc = 0; arc < line.length; arc += 20) {
      line.pointAt(arc, p)
      const chainage = line.chainages[Math.min(Math.round((arc / line.length) * (line.chainages.length - 1)), line.chainages.length - 1)]!
      if (line.kindAt(chainage) === 'tunnel') continue
      ray.subVectors(p, from)
      const d = ray.length()
      if (d < 300 || d > 1800 || ray.dot(look) / d < Math.cos((25 * Math.PI) / 180)) continue
      let clear = true
      // The last twentieth is left out: the sight line meets the ground at the train.
      for (let k = 1; k < 38 && clear; k++) {
        const f = k / 40
        const x = from.x + (p.x - from.x) * f
        const z = from.z + (p.z - from.z) * f
        if (from.y + (p.y + 3 - from.y) * f < groundAt(x, z) + 2) clear = false
      }
      if (!clear) continue
      // A train seen end-on from a kilometre is a line two pixels wide, so
      // track that crosses the view scores better than track that runs along it.
      line.pointAt(arc + 20, tangent)
      tangent.sub(p)
      const broadside = Math.abs(ray.x * tangent.z - ray.z * tangent.x) / (Math.hypot(ray.x, ray.z) * Math.hypot(tangent.x, tangent.z) || 1)
      const score = Math.abs(d - 700) / 700 + (1 - broadside) * 1.5
      if (score < bestScore) {
        bestScore = score
        bestArc = arc
      }
    }
    return bestArc >= 0 ? timeAtArc(lineTimetable(line), bestArc) : Trains.timeNear(line, to.x, to.z)
  }

  /** The train clock at which the first unit passes `arc` running in `direction`. */
  static timeOnArc(line: TrackLine, arc: number, direction: 1 | -1): number {
    return timeAtArc(lineTimetable(line), arc, direction)
  }

  static timeNear(line: TrackLine, x: number, z: number): number {
    const points = line.points
    let nearest = 0
    let nearestD = Infinity
    for (let i = 0; i < line.chainages.length; i++) {
      const d = Math.hypot(points[i * 3]! - x, points[i * 3 + 2]! - z)
      if (d < nearestD) {
        nearestD = d
        nearest = i
      }
    }
    return timeAtArc(lineTimetable(line), arcOfChainage(line, line.chainages[nearest]!))
  }

  dispose(): void {
    for (const d of [...this.near, ...this.far, this.bogies, this.pantographs, this.gangways]) {
      d.mesh.geometry.dispose()
      d.outline?.geometry.dispose()
      d.glass?.geometry.dispose()
    }
    for (const mesh of this.outside) mesh.geometry.dispose()
    this.loopMesh.geometry.dispose()
    ;(this.loopMesh.material as MeshToonMaterial).dispose()
    this.loopMasts.geometry.dispose()
    this.loopWires.geometry.dispose()
    ;(this.loopWires.material as Material).dispose()
    for (const m of this.materials) m.dispose()
    this.lettering.dispose()
    this.shadows.dispose()
    this.group.removeFromParent()
    delete hooks.__trains
  }
}

/**
 * The car body without its panes, and the panes alone, sharing one set of
 * vertex buffers.
 */
function splitGlass(geometry: BufferGeometry): [BufferGeometry, BufferGeometry] {
  const kinds = geometry.getAttribute('aKind')
  const index = geometry.index!
  const body: number[] = []
  const panes: number[] = []
  for (let i = 0; i < index.count; i += 3) {
    const kind = kinds.getX(index.getX(i))
    const pane = kind >= KIND.glass && kind <= KIND.cab
    for (let k = 0; k < 3; k++) (pane ? panes : body).push(index.getX(i + k))
  }
  const make = (list: number[]) => {
    const g = new BufferGeometry()
    for (const [name, attribute] of Object.entries(geometry.attributes)) g.setAttribute(name, attribute)
    g.setIndex(list)
    g.boundingSphere = geometry.boundingSphere
    g.boundingBox = geometry.boundingBox
    return g
  }
  return [make(body), make(panes)]
}

/** `upY` is the car's up axis's vertical part, under 1 on a grade. */
export function pantographStretch(baseY: number, upY: number, wireY: number): number {
  return Math.max(0.5, (wireY - baseY) / (upY * PANTOGRAPH_HEIGHT))
}
