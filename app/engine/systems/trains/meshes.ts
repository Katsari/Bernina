/**
 * The trains' instanced meshes, rewritten every frame from the fleet: near
 * cars in full with bogies, wheelsets, pantographs, gangways, glass and the
 * interior behind it; far cars as their body alone. A train out of view or
 * past `TRAIN_DRAW_DISTANCE` writes nothing. A hidden car (the one a rider
 * sits in) keeps casting its shadow from the caster layer, so the sun still
 * falls through its windows onto the interior the cameras draw.
 */
import {
  BufferGeometry,
  DynamicDrawUsage,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Sphere,
  Vector3,
  type Material,
  type PerspectiveCamera,
} from 'three/webgpu'
import { SHADOW_CASTER_LAYER } from '../../lighting/sun'
import { TRAIN_AXIS_ATTRIBUTE, TRAIN_STATE_ATTRIBUTE } from '../../materials/nodes/train'
import { CONTACT_HEIGHT } from '../../track/heights'
import { KIND } from '../../train/builder'
import { BODY_ABOVE_WHEEL, GANGWAY_MODEL_LENGTH, PANTOGRAPH_BASE, PANTOGRAPH_HEIGHT, RAIL_TOP } from '../../train/cars'
import type { TrainFleet } from '../../train/fleet'
import { VARIANTS, variantOf } from '../../train/interiors/plans'
import { CAB_ENDS, CAR_MODELS, MAX_CARS, UNIT_CARS, UNIT_COUNT, type CarLayout, type CarModel } from '../../train/layout'
import { TRAIN_DRAW_DISTANCE, type TrainLevel } from '../../train/levels'
import type { TrainModelSet } from '../../train/models'
import type { TrainPosition } from '../../train/timetable'

/** The gangway reaches this far into each car's end, in metres, so no light shows at its ends in a curve. */
const GANGWAY_TUCK = 0.12

export interface TrainMaterials {
  solid: Material
  /** The near cars' panes, one per car model for its saloon layout. */
  glass: Readonly<Record<CarModel, Material>>
  outside: Material
}

interface Drawn {
  mesh: InstancedMesh
  state: InstancedBufferAttribute
  axis: InstancedBufferAttribute
  used: number
}

/** Also the panes of a near car, and the bodies of hidden cars on the caster layer. */
interface NearDrawn extends Drawn {
  glass: InstancedMesh
  caster: Drawn
}

/** `upY` is the car's up axis's vertical part, under 1 on a grade. */
export function pantographStretch(baseY: number, upY: number, wireY: number): number {
  return Math.max(0.5, (wireY - baseY) / (upY * PANTOGRAPH_HEIGHT))
}

/**
 * The lamps at one end of a car body, `end` +1 its +z end and -1 its -z end:
 * 1 head lamps lit, -1 tail lamps lit, 0 for an end with no cab or one
 * coupled to another car. `f` is the train's facing and `d` its direction.
 */
function endLamps(cars: readonly CarLayout[], c: number, end: 1 | -1, f: number, d: number): number {
  const car = cars[c]!
  if (!CAB_ENDS[CAR_MODELS[car.model]!].includes(end)) return 0
  const side = car.reversed ? -end : end
  if (side > 0 ? c !== 0 : c !== cars.length - 1) return 0
  return side * f === d ? 1 : -1
}

/** The geometry's vertex attributes, shared, with this mesh's own per-instance state and axis. */
function instanced(geometry: BufferGeometry, count: number): { geometry: BufferGeometry; state: InstancedBufferAttribute; axis: InstancedBufferAttribute } {
  const out = new BufferGeometry()
  for (const [name, attribute] of Object.entries(geometry.attributes)) out.setAttribute(name, attribute)
  out.setIndex(geometry.index)
  out.boundingSphere = geometry.boundingSphere
  out.boundingBox = geometry.boundingBox
  const state = new InstancedBufferAttribute(new Float32Array(count * 3), 3)
  const axis = new InstancedBufferAttribute(new Float32Array(count * 3), 3)
  state.setUsage(DynamicDrawUsage)
  axis.setUsage(DynamicDrawUsage)
  out.setAttribute(TRAIN_STATE_ATTRIBUTE, state)
  out.setAttribute(TRAIN_AXIS_ATTRIBUTE, axis)
  return { geometry: out, state, axis }
}

/** The same vertices, split into the triangles that are not panes and those that are. */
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

export function triangles(geometry: BufferGeometry): number {
  return (geometry.index ? geometry.index.count : geometry.getAttribute('position').count) / 3
}

export class TrainMeshes {
  readonly group = new Group()
  private readonly near: NearDrawn[]
  private readonly far: Drawn[]
  private readonly bogies: Drawn
  private readonly wheels: Drawn
  private readonly bogiesDetail: Drawn
  private readonly wheelsDetail: Drawn
  private readonly pantographs: Drawn
  private readonly gangways: Drawn
  /** One cut-down interior per car variant, instanced over the cars near the camera. */
  private readonly outside: InstancedMesh[]
  private readonly outsideUsed: number[]
  /** Index into `VARIANTS` of each car, by train and car. */
  private readonly carVariant = new Int8Array(UNIT_COUNT * MAX_CARS)
  private readonly made: BufferGeometry[] = []
  private readonly frustum = new Frustum()
  private readonly projection = new Matrix4()
  private readonly matrix = new Matrix4()
  private readonly bogie = new Matrix4()
  private readonly turn = new Matrix4()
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
  /** The previous car's two body ends, and this car's. */
  private readonly lastFaces = [new Vector3(), new Vector3()]
  private readonly faces = [new Vector3(), new Vector3()]
  private readonly along = new Vector3()
  private readonly sphere = new Sphere(new Vector3(), 0)
  private hasCamera = false
  private daylight = 1

  constructor(
    private readonly models: TrainModelSet,
    materials: TrainMaterials,
  ) {
    this.group.name = 'trains'
    const perModel = CAR_MODELS.map((_, m) => UNIT_CARS.reduce((sum, list) => sum + list.filter((c) => c.model === m).length, 0))
    const carCount = UNIT_CARS.reduce((sum, list) => sum + list.length, 0)
    this.near = CAR_MODELS.map((model, m) => {
      const [body, panes] = splitGlass(models.near[model])
      this.made.push(body, panes)
      const drawn = this.make(`train-${model}`, body, perModel[m]!, materials.solid, true)
      const glassGeometry = new BufferGeometry()
      for (const [name, attribute] of Object.entries(drawn.mesh.geometry.attributes)) glassGeometry.setAttribute(name, attribute)
      glassGeometry.setIndex(panes.index)
      glassGeometry.boundingSphere = panes.boundingSphere
      this.made.push(glassGeometry)
      const glass = new InstancedMesh(glassGeometry, materials.glass[model], perModel[m]!)
      glass.name = `train-${model}-glass`
      // The panes draw the same instances, so they share the body's matrices.
      glass.instanceMatrix = drawn.mesh.instanceMatrix
      glass.frustumCulled = false
      glass.count = 0
      this.group.add(glass)
      const caster = this.make(`train-${model}-caster`, body, 2, materials.solid, true)
      caster.mesh.layers.set(SHADOW_CASTER_LAYER)
      return { ...drawn, glass, caster }
    })
    this.far = CAR_MODELS.map((model, m) => this.make(`train-${model}-far`, models.far[model], perModel[m]!, materials.solid, true))
    this.bogies = this.make('train-bogies', models.bogie, carCount * 2, materials.solid, true)
    this.wheels = this.make('train-wheels', models.wheelset, carCount * 2 * models.axles.length, materials.solid, true)
    // Close up the bogies and wheels stand in the car body's own shadow, so they cast none and save a draw per cascade.
    this.bogiesDetail = this.make('train-bogies-detail', models.bogieDetail, carCount * 2, materials.solid, false)
    this.wheelsDetail = this.make('train-wheels-detail', models.wheelsetDetail, carCount * 2 * models.axles.length, materials.solid, false)
    this.pantographs = this.make('train-pantographs', models.pantograph, carCount, materials.solid, true)
    this.gangways = this.make('train-gangways', models.gangway, carCount, materials.solid, false)
    UNIT_CARS.forEach((list, t) => list.forEach((_, c) => (this.carVariant[t * MAX_CARS + c] = VARIANTS.indexOf(variantOf(list, c, CAR_MODELS)))))
    const perVariant = VARIANTS.map((_, v) => this.carVariant.filter((x, i) => x === v && i % MAX_CARS < UNIT_CARS[Math.floor(i / MAX_CARS)]!.length).length)
    this.outside = VARIANTS.map((variant, v) => {
      const mesh = new InstancedMesh(models.outside[variant], materials.outside, Math.max(1, perVariant[v]!))
      mesh.name = `train-interior-${variant}`
      mesh.instanceMatrix.setUsage(DynamicDrawUsage)
      mesh.frustumCulled = false
      // In the car's own shadow, so the sun reaches in only through its windows.
      mesh.receiveShadow = true
      mesh.count = 0
      mesh.visible = false
      this.group.add(mesh)
      return mesh
    })
    this.outsideUsed = VARIANTS.map(() => 0)
  }

  private make(name: string, geometry: BufferGeometry, count: number, material: Material, casts: boolean): Drawn {
    const made = instanced(geometry, count)
    this.made.push(made.geometry)
    const mesh = new InstancedMesh(made.geometry, material, count)
    mesh.name = name
    mesh.instanceMatrix.setUsage(DynamicDrawUsage)
    // Culled per train in `draw`, by writing only visible trains.
    mesh.frustumCulled = false
    mesh.castShadow = casts
    mesh.receiveShadow = true
    mesh.count = 0
    this.group.add(mesh)
    return { mesh, state: made.state, axis: made.axis, used: 0 }
  }

  /**
   * Writes every car of every visible train. A null camera draws every train
   * near, for tests. `hidden` holds `train * MAX_CARS + car` of cars drawn
   * only into the shadow maps. `daylightAt` is the daylight share at an arc
   * length along the line.
   */
  draw(fleet: TrainFleet, camera: PerspectiveCamera | null, level: TrainLevel, daylightAt: (arc: number) => number, hidden: ReadonlySet<number>): void {
    this.hasCamera = camera !== null
    if (camera) {
      this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      this.frustum.setFromProjectionMatrix(this.projection)
      this.cameraAt.copy(camera.position)
    }
    for (const d of this.near) d.used = d.caster.used = 0
    for (const d of this.far) d.used = 0
    this.bogies.used = this.wheels.used = this.bogiesDetail.used = this.wheelsDetail.used = this.pantographs.used = this.gangways.used = 0
    this.outsideUsed.fill(0)
    for (let t = 0; t < UNIT_COUNT; t++) {
      const pos = fleet.positions[t]!
      let visible = pos.active
      if (visible && camera) {
        fleet.frame.point(pos.middle, pos.direction, this.centre)
        this.sphere.center.copy(this.centre)
        this.sphere.radius = fleet.table.units[t]!.length / 2 + 5
        visible = this.centre.distanceTo(camera.position) < TRAIN_DRAW_DISTANCE && this.frustum.intersectsSphere(this.sphere)
      }
      fleet.drawn[t] = visible
      if (visible) this.placeTrain(fleet, t, pos, level, daylightAt, hidden)
    }
    for (const d of this.near) {
      this.finish(d)
      this.finish(d.caster)
      d.glass.count = d.used
      d.glass.visible = d.used > 0
    }
    for (const d of this.far) {
      this.finish(d)
      d.mesh.castShadow = level.farShadows
    }
    for (const d of [this.bogies, this.wheels, this.bogiesDetail, this.wheelsDetail, this.pantographs, this.gangways]) this.finish(d)
    for (let v = 0; v < this.outside.length; v++) {
      const mesh = this.outside[v]!
      mesh.count = this.outsideUsed[v]!
      mesh.visible = mesh.count > 0
      mesh.instanceMatrix.needsUpdate = true
    }
  }

  private finish(d: Drawn): void {
    d.mesh.count = d.used
    d.mesh.visible = d.used > 0
    d.mesh.instanceMatrix.needsUpdate = true
    d.state.needsUpdate = true
    d.axis.needsUpdate = true
  }

  /** `front` and `rear` are the lamps at the body's +z and -z ends, as `endLamps`. */
  private put(d: Drawn, front: number, rear = 0): void {
    const i = d.used++
    if (i >= d.mesh.instanceMatrix.count) {
      d.used--
      return
    }
    d.mesh.setMatrixAt(i, this.matrix)
    d.state.setXYZ(i, front, rear, this.daylight)
    const e = this.matrix.elements
    const length = Math.hypot(e[8]!, e[9]!, e[10]!) || 1
    d.axis.setXYZ(i, e[8]! / length, e[9]! / length, e[10]! / length)
  }

  /** The frame with +z along `forward`, +x level, its origin `height` up its +y from `at`. */
  private placeFrame(forward: Vector3, at: Vector3, height: number): void {
    const z = this.axisZ.copy(forward)
    const x = this.axisX.crossVectors(this.up, z).normalize()
    const y = this.axisY.crossVectors(z, x)
    this.matrix.makeBasis(x, y, z)
    this.matrix.setPosition(at.x + y.x * height, at.y + y.y * height, at.z + y.z * height)
  }

  private placeTrain(fleet: TrainFleet, t: number, pos: TrainPosition, level: TrainLevel, daylightAt: (arc: number) => number, hidden: ReadonlySet<number>): void {
    const frame = fleet.frame
    const d = pos.direction
    const f = pos.facing
    const cars = fleet.cars[t]!
    const models = this.models
    for (let c = 0; c < cars.length; c++) {
      const car = cars[c]!
      const k = t * MAX_CARS + c
      const frontArc = fleet.bogieArcs[k * 2]!
      const rearArc = fleet.bogieArcs[k * 2 + 1]!
      frame.point(frontArc, d, this.front)
      frame.point(rearArc, d, this.rear)
      this.daylight = daylightAt((frontArc + rearArc) / 2)
      this.origin.set(fleet.carCentres[k * 3]!, fleet.carCentres[k * 3 + 1]!, fleet.carCentres[k * 3 + 2]!)
      const toCar = this.hasCamera ? this.cameraAt.distanceTo(this.origin) : 0
      const near = toCar < level.nearDistance
      // The interior reaches half a car past the range, where its far end fades.
      const inside = this.hasCamera && level.interiorRange > 0 && toCar < level.interiorRange + car.length / 2
      const isHidden = hidden.has(k)

      // Bogies follow the track under them, each on its own tangent; far away they are part of the car.
      if (near) {
        const detail = !this.hasCamera || toCar < level.detailDistance
        const bogies = detail ? this.bogiesDetail : this.bogies
        const wheels = detail ? this.wheelsDetail : this.wheels
        for (let b = 0; b < 2; b++) {
          const arc = b === 0 ? frontArc : rearArc
          frame.point(arc, d, this.origin)
          frame.tangent(arc, d, this.axisZ)
          if (d !== f) this.axisZ.negate()
          this.placeFrame(this.axisZ, this.origin, RAIL_TOP)
          this.put(bogies, 0)
          this.bogie.copy(this.matrix)
          const roll = (f * arc) / models.wheelRadius
          for (const axle of models.axles) {
            this.turn.makeRotationX(roll).setPosition(0, models.wheelRadius, axle)
            this.matrix.multiplyMatrices(this.bogie, this.turn)
            this.put(wheels, 0)
          }
        }
      }

      // The body spans its two bogies, so it follows the chord between them
      // and bends through the curve as a train does, one car at a time.
      const along = this.along.subVectors(this.front, this.rear).normalize()
      this.origin.addVectors(this.front, this.rear).multiplyScalar(0.5)
      this.placeFrame(along, this.origin, RAIL_TOP + BODY_ABOVE_WHEEL)
      const e = this.matrix.elements
      for (const [i, sign] of [[0, 1], [1, -1]] as const) this.faces[i]!.set(e[12]!, e[13]!, e[14]!).addScaledVector(along, (sign * car.length) / 2)
      // Beyond the near distance the gap between cars is under a pixel, so no gangway is drawn.
      if (c > 0 && near) this.placeGangway()
      for (let i = 0; i < 2; i++) this.lastFaces[i]!.copy(this.faces[i]!)
      this.axisZ.copy(along)
      // A turned end car is the same model half a turn round.
      if (car.reversed) this.axisZ.negate()
      this.placeFrame(this.axisZ, this.origin, RAIL_TOP + BODY_ABOVE_WHEEL)
      const front = endLamps(cars, c, 1, f, d)
      const rear = endLamps(cars, c, -1, f, d)
      if (isHidden) this.put(this.near[car.model]!.caster, front, rear)
      else this.put((near ? this.near : this.far)[car.model]!, front, rear)
      if (inside && !isHidden) {
        const v = this.carVariant[k]!
        this.outside[v]!.setMatrixAt(this.outsideUsed[v]!++, this.matrix)
      }
      if (car.pantograph && near) {
        // Raised until the head meets the contact wire over it.
        const at = car.pantographAt
        this.origin.set(e[12]! + e[8]! * at + e[4]! * PANTOGRAPH_BASE, e[13]! + e[9]! * at + e[5]! * PANTOGRAPH_BASE, e[14]! + e[10]! * at + e[6]! * PANTOGRAPH_BASE)
        this.matrix.setPosition(this.origin)
        const middle = pos.middle + (f * (car.front + car.rear)) / 2 + (car.reversed ? -f : f) * at
        frame.point(middle, d, this.wireAt)
        const stretch = pantographStretch(this.origin.y, e[5]!, this.wireAt.y + CONTACT_HEIGHT)
        e[4]! *= stretch
        e[5]! *= stretch
        e[6]! *= stretch
        this.put(this.pantographs, 0)
      }
    }
  }

  /**
   * Bridges the previous car and this one between their nearest ends. Which
   * ends meet depends on whether the cars run first or last, so it is the
   * closest pair, not a fixed one.
   */
  private placeGangway(): void {
    let a = this.lastFaces[0]!
    let b = this.faces[0]!
    for (const p of this.lastFaces) for (const q of this.faces) if (p.distanceToSquared(q) < a.distanceToSquared(b)) [a, b] = [p, q]
    this.axisZ.subVectors(a, b)
    const gap = this.axisZ.length()
    this.axisZ.divideScalar(gap || 1)
    this.centre.addVectors(a, b).multiplyScalar(0.5)
    this.placeFrame(this.axisZ, this.centre, 0)
    const e = this.matrix.elements
    const stretch = (gap + 2 * GANGWAY_TUCK) / GANGWAY_MODEL_LENGTH
    e[8]! *= stretch
    e[9]! *= stretch
    e[10]! *= stretch
    this.put(this.gangways, 0)
  }

  /** Puts one instance in every mesh, at the origin, so each material can be compiled before a train is in view. The next `draw` clears it. */
  showForCompile(): void {
    for (const child of this.group.children) {
      if (!(child instanceof InstancedMesh)) continue
      child.count = 1
      child.visible = true
    }
  }

  /** Draw calls and triangles of what was written last, casters left out. */
  counts(): { calls: number; triangles: number; interiorCalls: number; interiorTriangles: number } {
    let calls = 0
    let tris = 0
    const count = (mesh: InstancedMesh) => {
      if (mesh.count === 0 || !mesh.visible) return
      calls++
      tris += triangles(mesh.geometry) * mesh.count
    }
    for (const d of this.near) {
      count(d.mesh)
      count(d.glass)
    }
    for (const d of [...this.far, this.bogies, this.wheels, this.bogiesDetail, this.wheelsDetail, this.pantographs, this.gangways]) count(d.mesh)
    let interiorCalls = 0
    let interiorTriangles = 0
    for (const mesh of this.outside) {
      if (!mesh.visible || mesh.count === 0) continue
      interiorCalls++
      interiorTriangles += triangles(mesh.geometry) * mesh.count
    }
    return { calls: calls + interiorCalls, triangles: tris + interiorTriangles, interiorCalls, interiorTriangles }
  }

  /** The instanced mesh near cars of `model` draw from, for tests. */
  nearMesh(model: CarModel): InstancedMesh {
    return this.near[CAR_MODELS.indexOf(model)]!.mesh
  }

  dispose(): void {
    for (const geometry of this.made) geometry.dispose()
    for (const child of [...this.group.children]) if (child instanceof InstancedMesh) child.dispose()
    this.group.removeFromParent()
  }
}
