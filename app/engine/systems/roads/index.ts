/**
 * The main roads of `roads.bin`: road bodies per chunk of a 16 by 16 grid
 * within 6 km (deck, verges, stone skirts, bridges, galleries), posts,
 * guard rails and street lamps as binned instances, and the cars on their
 * routes within 1.5 km, a far and a near model per type, fewer at night.
 * The roads are known before the first frame; their ground joins the
 * covered ground at once. Bodies follow the drawn ground through
 * `groundChanged`.
 */
import { Box3, Color, DynamicDrawUsage, Frustum, Group, InstancedBufferGeometry, InstancedInterleavedBuffer, InterleavedBufferAttribute, Matrix4, Mesh, Sphere, Vector3, type BufferGeometry, type Material } from 'three/webgpu'
import { uniform } from 'three/tsl'
import { pierPlacements, postPlacements, railPlacements, type Placement } from '../../roads/furniture'
import { roadCover } from '../../roads/cover'
import { roadDeckFloor } from '../../roads/decks'
import type { FixedBoxes } from '../../solid-boxes'
import { roadStructureSolids, VEHICLE_POSE, vehicleSolids, type Pier, type VehiclePoses } from '../../roads/solids'
import { ROAD_FLAG, type RoadNetwork } from '../../roads/network'
import { Traffic, VEHICLES } from '../../roads/traffic'
import type { Heightfield } from '../../terrain/heightfield'
import {
  CAR_FORWARD_ATTRIBUTE,
  CAR_MOTION_ATTRIBUTE,
  CAR_PAINT_ATTRIBUTE,
  CAR_POSITION_ATTRIBUTE,
  createCarMaterial,
  createRoadMaterial,
  createRoadThingMaterial,
} from '../../materials/nodes/roads'
import type { MaterialHandle } from '../../materials/nodes/handle'
import { PLACE_ATTRIBUTE, SIZE_ATTRIBUTE } from '../../materials/nodes/lib/placed'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { Tier } from '../../render/settings'
import { BinnedInstances } from '../binned-instances'
import type { Streamer } from '../streaming'
import type { FrameContext, System, SystemContext } from '../system'
import { carDetailGeometries } from './car-detail'
import { buildRoadGeometry, CURB, GALLERY_HEIGHT, GALLERY_ROOF, GIRDER, PARAPET, PARAPET_WIDTH, PIER_HALF, PILLAR, PILLAR_SPACING, type Run } from './meshes'
import { lampGeometry, postGeometry, railGeometry } from './props'
import { CAR_PAINTS, carGeometries, WHEEL_RADIUS } from './vehicles'
import { staticGroup } from '../static-group'
import { perFrame } from '../../materials/nodes/lib/per-frame'
import { fitBounds } from '../../bounds'

const GRID = 16
/** Metres: road bodies drawn, built, and freed. */
const DRAW = 6000
const BUILD = 6800
const FREE = 8500
const POST_DRAW = 500
const RAIL_DRAW = 700
const LAMP_DRAW = 1500
const CAR_DRAW = 1500
/** Metres within which a car is drawn in its detailed model. */
export const CAR_NEAR = 160
/** Metres within which road furniture casts shadows, per tier. */
const FURNITURE_SHADOW_REACH: Record<Tier, number> = { high: 120, ultra: 300 }
/** Wheel speed in rad/s over which the spokes blur into a disc. */
const SPOKE_BLUR = [9, 26] as const
/** Metres: a car appears or leaves only this far from the camera, so nobody sees it happen. */
const SWAP_DISTANCE = 450
/** Share of cars on the roads at full night. */
const NIGHT_SHARE = 0.35
/** Road chunks built per tick once the first frame is out. */
const CHUNKS_PER_TICK = 1

interface Chunk {
  runs: Run[]
  box: Box3
  mesh: Mesh | null
  distance: number
  dirty: boolean
}

/** Floats per car in a draw's instance buffer: position, forward, paint and motion, 3 each. */
const CAR_STRIDE = 12

interface CarDraw {
  mesh: Mesh
  geometry: InstancedBufferGeometry
  /** One interleaved buffer, since WebGPU binds at most 8 vertex buffers and the models already use 6. */
  cars: InstancedInterleavedBuffer
}

interface Live {
  network: RoadNetwork
  field: Heightfield
  frame: FrameUniforms
  streaming: Streamer
  roadMaterial: MaterialHandle<Material>
  thingMaterials: MaterialHandle<Material>[]
  carMaterial: MaterialHandle<Material>
  furniture: BinnedInstances[]
  traffic: Traffic
  /** Per type, the far draw then the near one: index `type * 2 + near`. */
  cars: CarDraw[]
  paintOf: Float32Array
  spin: Float32Array
  /** Where each car is this frame, for the ground's solid boxes. */
  vehicles: VehiclePoses
}

/** Rails left of the road are turned round, so the beam faces the road. */
function placementSource(list: Placement[], flipLeft: (k: number) => boolean) {
  const place = new Float32Array(list.length * 4)
  const size = new Float32Array(list.length * 4)
  list.forEach((p, k) => {
    place.set([p.x, p.y, p.z, p.yaw + (flipLeft(k) ? Math.PI : 0)], k * 4)
    size.set([1, 1, 1, 0], k * 4)
  })
  return { [PLACE_ATTRIBUTE]: { data: place, size: 4 }, [SIZE_ATTRIBUTE]: { data: size, size: 4 } }
}

/** `railPlacements` lists each piece's left rails, then its right ones; the side is found again from the offset to the nearest centre section. */
function railSides(network: RoadNetwork, rails: Placement[]): Uint8Array {
  const out = new Uint8Array(rails.length)
  rails.forEach((r, k) => {
    let best = Infinity
    let side = 0
    for (const p of network.pieces) {
      if (r.x < p.box[0] || r.x > p.box[2] || r.z < p.box[1] || r.z > p.box[3]) continue
      for (let i = 0; i < p.n; i++) {
        const dx = r.x - p.x[i]!
        const dz = r.z - p.z[i]!
        const d = dx * dx + dz * dz
        if (d < best) {
          best = d
          side = dx * p.tz[i]! - dz * p.tx[i]! > 0 ? 1 : 0
        }
      }
    }
    out[k] = side
  })
  return out
}

export class RoadsSystem implements System {
  readonly name = 'roads'
  private readonly group = staticGroup()
  private live: Live | null = null
  private readonly chunks: Chunk[] = []
  private half = 0
  private cell = 0
  private readonly eye = perFrame(uniform(new Vector3()))
  private readonly shadowReach = perFrame(uniform(FURNITURE_SHADOW_REACH.high))
  private readonly stops: (() => void)[] = []
  private readonly camera = new Vector3(Infinity, 0, Infinity)
  private readonly frustum = new Frustum()
  private readonly projection = new Matrix4()
  private readonly sphere = new Sphere()
  private readonly pose = new Float64Array(6)
  private readonly counts = new Int32Array(VEHICLES.length * 2)
  private share = 1
  private furnitureDrawn = 0

  constructor(private readonly enabled: boolean) {}

  async init(context: SystemContext): Promise<void> {
    if (!this.enabled) return
    const { data, uniforms: frame, events, streaming, scene, ground } = context
    const network = data.roads
    const field = data.field
    const worldSize = field.size * field.metresPerPixel
    this.half = worldSize / 2
    this.cell = worldSize / GRID
    for (let k = 0; k < GRID * GRID; k++) this.chunks.push({ runs: [], box: new Box3(), mesh: null, distance: Infinity, dirty: false })
    const corner = new Vector3()
    network.pieces.forEach((p, index) => {
      let run: Run | null = null
      let at = -1
      for (let i = 0; i + 1 < p.n; i++) {
        const c = this.chunkOf((p.x[i]! + p.x[i + 1]!) / 2, (p.z[i]! + p.z[i + 1]!) / 2)
        if (!run || c !== at) {
          run = { piece: index, from: i, to: i + 1 }
          at = c
          this.chunks[c]!.runs.push(run)
        } else run.to = i + 1
        const r = p.half[i]! + 3
        const box = this.chunks[c]!.box
        box.expandByPoint(corner.set(p.x[i]! - r, p.y[i]! - 8, p.z[i]! - r))
        box.expandByPoint(corner.set(p.x[i]! + r, p.y[i]! + 8, p.z[i]! + r))
      }
    })

    this.eye.value.copy(context.camera.position)
    const thing = (reach: number) => createRoadThingMaterial({ frame, eye: this.eye, reach, shadowReach: this.shadowReach })
    const posts = postPlacements(network)
    const rails = railPlacements(network)
    const sides = railSides(network, rails)
    const lamps: Placement[] = network.lamps.map((l) => ({ x: l.x, y: l.y, z: l.z, yaw: l.heading, pitch: 0 }))
    const thingMaterials: MaterialHandle<Material>[] = []
    const furniture: BinnedInstances[] = []
    for (const [list, geometry, distance, flip] of [
      [posts, postGeometry(), POST_DRAW, () => false],
      [rails, railGeometry(), RAIL_DRAW, (k: number) => sides[k] === 1],
      [lamps, lampGeometry(), LAMP_DRAW, () => false],
    ] as const) {
      if (list.length === 0) {
        geometry.dispose()
        continue
      }
      const material = thing(distance)
      thingMaterials.push(material)
      const set = new BinnedInstances(geometry, material.material, placementSource(list, flip), worldSize, distance, { name: 'road-furniture', castShadow: true })
      this.group.add(set.group)
      furniture.push(set)
    }

    const traffic = new Traffic(network)
    const carMaterial = createCarMaterial(frame)
    const far = carGeometries()
    const near = carDetailGeometries()
    const perType = new Int32Array(VEHICLES.length)
    for (let i = 0; i < traffic.count; i++) perType[traffic.type[i]!]!++
    const cars: CarDraw[] = []
    for (let t = 0; t < VEHICLES.length; t++) {
      for (const [model, label, casts] of [[far[t]!, '', false], [near[t]!, '-near', true]] as const) {
        cars.push(this.carDraw(model, carMaterial.material, Math.max(1, perType[t]!), `cars-${VEHICLES[t]!.name}${label}`, casts))
      }
    }
    const paintOf = new Float32Array(traffic.count * 3)
    const c = new Color()
    for (let i = 0; i < traffic.count; i++) {
      const list = CAR_PAINTS[VEHICLES[traffic.type[i]!]!.name]
      c.setHex(list[traffic.paint[i]! % list.length]!)
      paintOf.set([c.r, c.g, c.b], i * 3)
      traffic.shown[i] = 1
    }
    this.live = {
      network, field, frame, streaming,
      roadMaterial: createRoadMaterial(frame),
      thingMaterials, carMaterial, furniture, traffic, cars, paintOf,
      spin: new Float32Array(traffic.count),
      vehicles: { pose: new Float32Array(traffic.count * VEHICLE_POSE), shown: new Uint8Array(traffic.count), type: traffic.type },
    }
    this.group.name = 'roads'
    this.camera.copy(context.camera.position)
    if (context.renderer) await this.compile(this.live, context)
    if (!this.live) return
    scene.add(this.group)
    const cover = roadCover(network)
    const decks = roadDeckFloor(network.pieces, CURB + PARAPET_WIDTH, GIRDER)
    this.stops.push(
      ground.addCover((x, z) => cover.covers(x, z)),
      ground.addFloor(decks),
      ground.addSurface(decks),
      ground.addSolids(this.structureSolids(network, field).layer),
      ground.addSolids(vehicleSolids(this.live.vehicles)),
      events.on('groundChanged', ({ x0, z0, x1, z1 }) => this.groundChanged(x0, z0, x1, z1)),
    )
    events.emit('coverChanged', { x0: -this.half, z0: -this.half, x1: this.half, z1: this.half })
  }

  /** Applies a collision knockback impulse to AI traffic vehicle `id`. */
  bumpVehicle(id: number, vx: number, vz: number, yawRate: number): void {
    this.live?.traffic.bump(id, vx, vz, yawRate)
  }

  /** The bridges' parapets and piers, galleries, guardrails, and lamps. */
  private structureSolids(network: RoadNetwork, field: Heightfield): FixedBoxes {
    const clear = (x: number, z: number) => network.offRail(x, field.sampleHeight(x, z), z, PIER_HALF)
    const piers: Pier[] = []
    for (const piece of network.pieces) {
      for (const pl of pierPlacements(piece, clear)) piers.push({ ...pl, ground: field.sampleHeight(pl.x, pl.z) })
    }
    const shape = { curb: CURB, parapetWidth: PARAPET_WIDTH, parapet: PARAPET, girder: GIRDER, galleryHeight: GALLERY_HEIGHT, galleryRoof: GALLERY_ROOF, pillarSpacing: PILLAR_SPACING, pillar: PILLAR }
    return roadStructureSolids(network.pieces, shape, piers, railPlacements(network), network.lamps)
  }

  /**
   * Builds the road chunks round the start and compiles every material on
   * them, one car of each model and the furniture, so nothing stalls a frame
   * with a compile when it first comes into view.
   */
  private async compile(live: Live, context: SystemContext): Promise<void> {
    const { x, z } = this.camera
    for (const chunk of this.chunks) {
      if (chunk.runs.length === 0) continue
      const b = chunk.box
      chunk.distance = Math.hypot(Math.max(b.min.x - x, 0, x - b.max.x), Math.max(b.min.z - z, 0, z - b.max.z))
      if (chunk.distance < BUILD) this.build(live, chunk)
    }
    const shown: Mesh[] = []
    for (const set of live.furniture) shown.push(...set.meshes)
    for (const draw of live.cars) {
      draw.geometry.instanceCount = 1
      shown.push(draw.mesh)
    }
    const hidden = shown.filter((mesh) => !mesh.visible)
    for (const mesh of hidden) mesh.visible = true
    await context.precompile(this.group)
    for (const mesh of hidden) mesh.visible = false
    for (const draw of live.cars) draw.geometry.instanceCount = 0
  }

  /** A far or near car model drawn for up to `capacity` cars, written every frame. */
  private carDraw(model: BufferGeometry, material: Material, capacity: number, name: string, casts: boolean): CarDraw {
    const geometry = new InstancedBufferGeometry()
    geometry.setIndex(model.index)
    for (const [key, attribute] of Object.entries(model.attributes)) geometry.setAttribute(key, attribute)
    const cars = new InstancedInterleavedBuffer(new Float32Array(capacity * CAR_STRIDE), CAR_STRIDE)
    cars.setUsage(DynamicDrawUsage)
    const names = [CAR_POSITION_ATTRIBUTE, CAR_FORWARD_ATTRIBUTE, CAR_PAINT_ATTRIBUTE, CAR_MOTION_ATTRIBUTE]
    names.forEach((key, k) => geometry.setAttribute(key, new InterleavedBufferAttribute(cars, 3, k * 3)))
    const draw: CarDraw = { mesh: new Mesh(geometry, material), geometry, cars }
    geometry.instanceCount = 0
    draw.mesh.name = name
    // The cars span the line and are culled one by one against the view here.
    draw.mesh.frustumCulled = false
    draw.mesh.matrixAutoUpdate = false
    draw.mesh.castShadow = casts
    draw.mesh.receiveShadow = true
    draw.mesh.visible = false
    this.group.add(draw.mesh)
    return draw
  }

  private chunkOf(x: number, z: number): number {
    const c = Math.min(GRID - 1, Math.max(0, Math.floor((x + this.half) / this.cell)))
    const r = Math.min(GRID - 1, Math.max(0, Math.floor((z + this.half) / this.cell)))
    return r * GRID + c
  }

  private groundChanged(x0: number, z0: number, x1: number, z1: number): void {
    for (const chunk of this.chunks) {
      if (!chunk.mesh) continue
      const b = chunk.box
      if (b.max.x < x0 || b.min.x > x1 || b.max.z < z0 || b.min.z > z1) continue
      chunk.dirty = true
    }
  }

  update(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    this.eye.value.copy(frame.camera.position)
    const t = live.traffic
    t.step(Math.min(frame.dt, 0.25))
    for (let i = 0; i < t.count; i++) {
      // Rolling forward turns the wheel clockwise seen from its right side.
      const turn = live.spin[i]! - (t.v[i]! * frame.dt) / WHEEL_RADIUS[VEHICLES[t.type[i]!]!.name]
      live.spin[i] = turn - Math.floor(turn / (Math.PI * 2)) * Math.PI * 2
    }
    const camera = frame.camera
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.projection)
    this.placeCars(live, camera.position)
  }

  tick(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    this.shadowReach.value = FURNITURE_SHADOW_REACH[frame.settings.tier]
    this.camera.copy(frame.camera.position)
    const { x, z } = this.camera
    let built = 0
    const limit = live.streaming.hurry ? Infinity : CHUNKS_PER_TICK
    for (const chunk of this.chunks) {
      if (chunk.runs.length === 0) continue
      const b = chunk.box
      chunk.distance = Math.hypot(Math.max(b.min.x - x, 0, x - b.max.x), Math.max(b.min.z - z, 0, z - b.max.z))
      if (chunk.mesh && chunk.distance > FREE) {
        chunk.mesh.removeFromParent()
        chunk.mesh.geometry.dispose()
        chunk.mesh = null
      } else if (built < limit && chunk.distance < BUILD && (!chunk.mesh || chunk.dirty)) {
        this.build(live, chunk)
        built++
      }
      if (chunk.mesh) chunk.mesh.visible = chunk.distance < DRAW
    }
    this.furnitureDrawn = 0
    for (const set of live.furniture) {
      this.furnitureDrawn += set.update(x, z, this.shadowReach.value)
      set.flush()
    }
    this.share = 1 - (1 - NIGHT_SHARE) * live.frame.night.value
    this.swapCars(live)
  }

  private build(live: Live, chunk: Chunk): void {
    const geometry = buildRoadGeometry(live.network.pieces, chunk.runs, live.field, live.network.offRail)
    fitBounds(geometry)
    if (chunk.mesh) {
      chunk.mesh.geometry.dispose()
      chunk.mesh.geometry = geometry
    } else {
      chunk.mesh = new Mesh(geometry, live.roadMaterial.material)
      chunk.mesh.name = 'roads'
      chunk.mesh.matrixAutoUpdate = false
      chunk.mesh.receiveShadow = true
      this.group.add(chunk.mesh)
    }
    chunk.dirty = false
  }

  /** Only where the camera is far, so nobody sees a car appear or go. */
  private swapCars(live: Live): void {
    const t = live.traffic
    for (let i = 0; i < t.count; i++) {
      const want = t.rank[i]! < this.share ? 1 : 0
      if (want === t.shown[i]) continue
      t.pose(i, this.pose)
      if (Math.hypot(this.pose[0]! - this.camera.x, this.pose[2]! - this.camera.z) > SWAP_DISTANCE) t.shown[i] = want
    }
  }

  private placeCars(live: Live, eye: Vector3): void {
    const t = live.traffic
    const counts = this.counts
    counts.fill(0)
    const pose = this.pose
    const vehicles = live.vehicles
    vehicles.shown.fill(0)
    for (let i = 0; i < t.count; i++) {
      if (!t.shown[i] || t.hiddenAt(i)) continue
      t.pose(i, pose)
      vehicles.shown[i] = 1
      vehicles.pose.set(pose.subarray(0, VEHICLE_POSE), i * VEHICLE_POSE)
      const dx = pose[0]! - eye.x
      const dz = pose[2]! - eye.z
      const d2 = dx * dx + dz * dz
      if (d2 > CAR_DRAW * CAR_DRAW) continue
      const type = t.type[i]!
      const v = VEHICLES[type]!
      this.sphere.center.set(pose[0]!, pose[1]! + v.height / 2, pose[2]!)
      this.sphere.radius = v.length / 2 + 0.5
      if (!this.frustum.intersectsSphere(this.sphere)) continue
      const near = d2 < CAR_NEAR * CAR_NEAR ? 1 : 0
      const slot = type * 2 + near
      const draw = live.cars[slot]!
      const o = counts[slot]!++ * CAR_STRIDE
      const out = draw.cars.array as Float32Array
      out[o] = pose[0]!
      out[o + 1] = pose[1]!
      out[o + 2] = pose[2]!
      // The pose gives the heading in x and z and the climb in y.
      out[o + 3] = pose[3]!
      out[o + 4] = pose[5]!
      out[o + 5] = pose[4]!
      out[o + 6] = live.paintOf[i * 3]!
      out[o + 7] = live.paintOf[i * 3 + 1]!
      out[o + 8] = live.paintOf[i * 3 + 2]!
      const rate = t.v[i]! / WHEEL_RADIUS[v.name]
      out[o + 9] = live.spin[i]!
      out[o + 10] = near ? t.steer(i) : 0
      out[o + 11] = Math.min(1, Math.max(0, (rate - SPOKE_BLUR[0]) / (SPOKE_BLUR[1] - SPOKE_BLUR[0])))
    }
    for (let slot = 0; slot < live.cars.length; slot++) {
      const draw = live.cars[slot]!
      const n = counts[slot]!
      draw.geometry.instanceCount = n
      draw.mesh.visible = n > 0
      if (n === 0) continue
      draw.cars.clearUpdateRanges()
      draw.cars.addUpdateRange(0, n * CAR_STRIDE)
      draw.cars.needsUpdate = true
    }
  }

  /** The vehicles on the road this frame, for review scripts: type, middle between the axles on the road and heading, metres. */
  vehicleSpots(): { name: string; x: number; y: number; z: number; hx: number; hz: number }[] {
    const live = this.live
    if (!live) return []
    const { pose, shown, type } = live.vehicles
    const out: { name: string; x: number; y: number; z: number; hx: number; hz: number }[] = []
    for (let i = 0; i < shown.length; i++) {
      if (!shown[i]) continue
      const o = i * VEHICLE_POSE
      out.push({ name: VEHICLES[type[i]!]!.name, x: pose[o]!, y: pose[o + 1]!, z: pose[o + 2]!, hx: pose[o + 3]!, hz: pose[o + 4]! })
    }
    return out
  }

  /** The middle of every road bridge segment, for review scripts: deck height, the road's direction and the asphalt's half-width, metres. */
  bridgeSpots(): { x: number; y: number; z: number; tx: number; tz: number; half: number }[] {
    const out: { x: number; y: number; z: number; tx: number; tz: number; half: number }[] = []
    for (const p of this.live?.network.pieces ?? []) {
      for (let i = 0; i + 1 < p.n; i++) {
        if (!(p.flags[i]! & ROAD_FLAG.bridge) || !(p.flags[i + 1]! & ROAD_FLAG.bridge)) continue
        out.push({ x: (p.x[i]! + p.x[i + 1]!) / 2, y: (p.y[i]! + p.y[i + 1]!) / 2, z: (p.z[i]! + p.z[i + 1]!) / 2, tx: p.tx[i]!, tz: p.tz[i]!, half: p.half[i]! })
      }
    }
    return out
  }

  settled(): boolean {
    if (!this.live) return true
    for (const chunk of this.chunks) if (chunk.runs.length > 0 && chunk.distance < BUILD && (!chunk.mesh || chunk.dirty)) return false
    return !this.live.furniture.some((set) => set.pending())
  }

  stats(): Record<string, number> {
    const live = this.live
    if (!live) return {}
    let meshes = 0
    let triangles = 0
    for (const c of this.chunks) {
      if (!c.mesh?.visible) continue
      meshes++
      triangles += c.mesh.geometry.getAttribute('position').count / 3
    }
    let cars = 0
    let nearCars = 0
    let carTriangles = 0
    live.cars.forEach((draw, slot) => {
      if (!draw.mesh.visible) return
      const n = draw.geometry.instanceCount
      cars += n
      if (slot % 2 === 1) nearCars += n
      carTriangles += (n * (draw.geometry.index?.count ?? draw.geometry.getAttribute('position').count)) / 3
    })
    return {
      roadMeshes: meshes,
      roadTriangles: triangles,
      roadFurniture: this.furnitureDrawn,
      carsDrawn: cars,
      carsNear: nearCars,
      carTriangles,
      carsOnRoads: live.traffic.count,
    }
  }

  dispose(): void {
    for (const stop of this.stops.splice(0)) stop()
    this.group.removeFromParent()
    for (const c of this.chunks) c.mesh?.geometry.dispose()
    const live = this.live
    this.live = null
    if (!live) return
    for (const set of live.furniture) set.dispose()
    for (const draw of live.cars) draw.geometry.dispose()
    live.roadMaterial.dispose()
    for (const m of live.thingMaterials) m.dispose()
    live.carMaterial.dispose()
  }
}
