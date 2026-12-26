/**
 * The world as the eagle's landing sees it: what covers the ground at a
 * point (water, roads and paths, houses, the track, forest), the landing
 * spots near the eagle (crags and ridge tops, cable car pylon tops, lone
 * tall conifers, the roofs of trains), the frame a train roof moves in, and
 * the surface the eagle stands and walks on at each kind of spot.
 *
 * Fixed spots are found per 256 m cell, aligned with the foliage's tree
 * cells, one cell a tick, and kept. The ground cover comes from the same
 * site the animals are placed on (`life/site.ts`), built a piece a tick the
 * first time the eagle flies.
 */
import { Matrix4, Vector3 } from 'three/webgpu'
import { checkTouchdown, findCrags, standingSurface, type Cover, type PerchGround, type PerchSpot } from '../../bird/perch'
import type { Surface } from '../../bird/walk'
import type { LinePlan } from '../../cablecars/layout'
import { LifeSiteBuilder } from '../../life/site'
import { generateCell, SPECIES, TREES, VARIANTS, type FoliageSite } from '../../foliage/placement'
import { treeShapes } from '../../foliage/plants'
import { NOSE, ROOF_TOP } from '../../train/cars'
import { onCover, roofHeightAt, ROOF_COVERS } from '../../train/roof'
import { CAB_ENDS, CAR_MODELS, type CarLayout } from '../../train/layout'
import { TrainPose, type TrainsView } from '../../train/pose'
import type { WorldData } from '../../world-data'

/** Side of a cell of fixed spots, metres: the foliage's tree cell, so trees are generated as the foliage does. */
const CELL = TREES.cellSize
/** Metres round the eagle in which spots are offered. */
const REACH = 220
/** A lone tree has no other tree within this many metres, and stands at least this tall, metres. */
const LONE_GAP = 16
const LONE_TALL = 9
/** Most lone trees kept a cell. */
const TREES_PER_CELL = 6
/** Metres a pylon's arm top lies under its track rope, as drawn (`cablecars/stand-in-meshes.ts`). */
const ARM_BELOW_ROPE = 0.5
/** Metres either side of a pylon's middle the arm is free of the ropes, less a wing's reach. */
const ARM_CLEAR = 1.2
/** Metres of the roof kept clear round the raised pantograph and at each car end. */
const PANTOGRAPH_CLEAR = 2.4
const CAR_END_CLEAR = 1.2
/** Half the roof's walkable width, metres. */
const ROOF_HALF = 0.55
/** Carriers: trains times cars a train. */
const CARS_PER_TRAIN = 16

/** Where a carrier's frame is now: origin, heading and pitch of its own +Z, and its ground velocity. */
export interface CarrierPose {
  x: number
  y: number
  z: number
  yaw: number
  pitch: number
  vx: number
  vz: number
}

export interface PerchSources {
  heightAt(x: number, z: number): number
  /** Terrain and what is drawn on it (roof slopes, chimneys, decks), not water. */
  surfaceAt(x: number, z: number): number
  /** Height of a lake's surface at (x, z), or -Infinity off every lake. */
  lakeAt(x: number, z: number): number
  data: WorldData
  trains(): TrainsView | null
  cables(): readonly LinePlan[]
}

interface FixedSpot extends PerchSpot {
  /** For a pylon: its line's direction and the arm's half reach across; for a tree: 0. */
  dirX: number
  dirZ: number
  across: number
}

export class PerchWorld implements PerchGround {
  private site: FoliageSite | null = null
  private builder: LifeSiteBuilder | null = null
  private readonly cells = new Map<number, FixedSpot[]>()
  private readonly queue: number[] = []
  private readonly pylons: FixedSpot[] = []
  private treeHeights: number[][] | null = null
  private pose: TrainPose | null = null
  private readonly matrix = new Matrix4()
  private readonly axis = new Vector3()
  private readonly point = new Vector3()

  constructor(private readonly sources: PerchSources) {}

  readonly groundAt = (x: number, z: number): number => this.sources.heightAt(x, z)
  readonly surfaceAt = (x: number, z: number): number => this.sources.surfaceAt(x, z)

  readonly coverAt = (x: number, z: number): Cover => {
    const s = this.sources
    if (s.lakeAt(x, z) > s.heightAt(x, z) - 0.3) return 'water'
    const site = this.site
    if (!site) return 'open'
    if (site.lakes.contains(x, z, 0.5)) return 'water'
    if ((site.rivers?.near(x, z, 1) ?? false) || (site.ribbonWater?.near(x, z, 1) ?? false)) return 'water'
    // The contact wire and its masts stand over the track.
    if (site.track.near(x, z, 4.5)) return 'track'
    if (site.building(x, z)) return 'house'
    if (site.covered?.(x, z)) return 'road'
    if (site.forest.coverage(x, z) > 0.5) return 'trees'
    return 'open'
  }

  /** True once the ground cover is known; until then only water is. */
  get ready(): boolean {
    return this.site !== null
  }

  /** One small piece of work: the site, a cell of fixed spots, or the tree heights. Returns true while more is waiting. */
  tick(): boolean {
    const data = this.sources.data
    if (!this.site) {
      if (!data.buildings || !data.streets || !data.forestReady) return true
      this.builder ??= new LifeSiteBuilder({ ...data, field: data.incoming ?? data.field, buildings: data.buildings, streets: data.streets })
      if (this.builder.step()) return true
      this.site = this.builder.site
      this.builder = null
      return true
    }
    if (!this.treeHeights) {
      // The far shapes have the near shapes' heights; built once and shared with the foliage.
      this.treeHeights = SPECIES.slice(0, 3).map((species) => treeShapes(species as 'spruce' | 'larch' | 'stonepine').map((shape) => shape.height))
      return true
    }
    const key = this.queue.shift()
    if (key === undefined) return false
    if (!this.cells.has(key)) this.cells.set(key, this.buildCell(key))
    return this.queue.length > 0
  }

  private cellKey(cx: number, cz: number): number {
    return cz * 4096 + cx
  }

  private buildCell(key: number): FixedSpot[] {
    const half = this.sources.data.field.half
    const cx = key % 4096
    const cz = Math.floor(key / 4096)
    const x0 = cx * CELL - half
    const z0 = cz * CELL - half
    const spots: FixedSpot[] = findCrags(this, x0, z0, CELL).map((s) => ({ ...s, dirX: 0, dirZ: 0, across: 0 }))
    spots.push(...this.loneTrees(cx, cz, x0, z0))
    return spots
  }

  /** The tallest conifers of the cell with no other tree near them, standing in the open. */
  private loneTrees(cx: number, cz: number, x0: number, z0: number): FixedSpot[] {
    const site = this.site!
    const heights = this.treeHeights!
    const cell = generateCell(TREES, site, cx, cz, 1)
    const found: FixedSpot[] = []
    const n = cell.count
    const inst = cell.instances
    for (let i = 0; i < n; i++) {
      const x = inst[i * 4]!
      const z = inst[i * 4 + 2]!
      // Near a cell's edge a neighbour in the next cell could stand close, so those are left out.
      if (x - x0 < LONE_GAP || z - z0 < LONE_GAP || x0 + CELL - x < LONE_GAP || z0 + CELL - z < LONE_GAP) continue
      const kind = cell.kinds[i]!
      const species = Math.floor(kind / VARIANTS)
      if (species > 2) continue
      const packed = inst[i * 4 + 3]!
      const scale = packed - Math.floor(packed / 4) * 4
      const tall = heights[species]![kind % VARIANTS]! * scale
      if (tall < LONE_TALL) continue
      let lone = true
      for (let j = 0; j < n && lone; j++) {
        if (j !== i && Math.hypot(inst[j * 4]! - x, inst[j * 4 + 2]! - z) < LONE_GAP) lone = false
      }
      if (!lone || site.forest.coverage(x, z) > 0.3) continue
      // The leader's tip bends under an eagle, so it perches a little below it.
      found.push({ kind: 'tree', x, y: inst[i * 4 + 1]! + tall - 0.35, z, vx: 0, vz: 0, approach: NaN, carrier: -1, room: 0, dirX: 0, dirZ: 0, across: 0 })
    }
    found.sort((a, b) => b.y - a.y)
    return found.slice(0, TREES_PER_CELL)
  }

  /** The pylon arms as the cable cars plan them now; the plans are redone as finer ground comes in, which lifts the arms, so they are never kept. */
  private pylonSpots(): FixedSpot[] {
    const out = this.pylons
    out.length = 0
    for (const plan of this.sources.cables()) {
      for (const s of plan.supports) {
        if (s.kind !== 'pylon') continue
        const across = Math.max(0.3, plan.spec.trackGap / 2 - ARM_CLEAR)
        out.push({ kind: 'pylon', x: s.x, y: s.rope - ARM_BELOW_ROPE, z: s.z, vx: 0, vz: 0, approach: NaN, carrier: -1, room: across, dirX: plan.dirX, dirZ: plan.dirZ, across })
      }
    }
    return out
  }

  /** Writes every spot within `reach` metres of (x, z) into `out`: fixed spots of the cells round it and the roofs of the trains near it. */
  spotsNear(x: number, z: number, out: PerchSpot[], reach: number = REACH): void {
    out.length = 0
    const half = this.sources.data.field.half
    const cellReach = Math.min(reach, REACH)
    const c0 = Math.floor((x - cellReach + half) / CELL)
    const c1 = Math.floor((x + cellReach + half) / CELL)
    const r0 = Math.floor((z - cellReach + half) / CELL)
    const r1 = Math.floor((z + cellReach + half) / CELL)
    for (let cz = r0; cz <= r1; cz++) {
      for (let cx = c0; cx <= c1; cx++) {
        if (cx < 0 || cz < 0) continue
        const key = this.cellKey(cx, cz)
        const spots = this.cells.get(key)
        if (spots) {
          for (const s of spots) if (Math.hypot(s.x - x, s.z - z) < cellReach) out.push(s)
        } else if (this.site && !this.queue.includes(key)) this.queue.push(key)
      }
    }
    for (const s of this.pylonSpots()) if (Math.hypot(s.x - x, s.z - z) < reach) out.push(s)
    this.trainSpots(x, z, out, reach)
  }

  private trainPose(): TrainPose | null {
    const trains = this.sources.trains()
    if (!trains) return null
    if (!this.pose || this.pose.trains !== trains) this.pose = new TrainPose(trains)
    return this.pose
  }

  private trainSpots(x: number, z: number, out: PerchSpot[], reach: number): void {
    const pose = this.trainPose()
    if (!pose) return
    const trains = pose.trains
    const carrier: CarrierPose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vz: 0 }
    for (let t = 0; t < trains.positions.length; t++) {
      if (!trains.positions[t]!.active) continue
      const cars = trains.cars[t]!
      for (let c = 0; c < cars.length; c++) {
        const id = t * CARS_PER_TRAIN + c
        if (!this.carrier(id, carrier)) continue
        if (Math.hypot(carrier.x - x, carrier.z - z) > reach) continue
        const along = roofSpotAlong(cars[c]!)
        const sy = Math.sin(carrier.yaw)
        const cy = Math.cos(carrier.yaw)
        const roof = roofHeightAt(CAR_MODELS[cars[c]!.model]!, 0, along) + along * Math.tan(carrier.pitch)
        const sx = carrier.x + sy * along
        const sz = carrier.z + cy * along
        // A car in a tunnel or a deep cut has ground over its roof.
        if (this.sources.heightAt(sx, sz) > carrier.y + roof - 0.5) continue
        out.push({ kind: 'train', x: sx, y: carrier.y + roof, z: sz, vx: carrier.vx, vz: carrier.vz, approach: NaN, carrier: id, room: 1 })
      }
    }
  }

  /** Writes where carrier `id` (a train car) is now into `out`; false when it is gone or in the sidings. */
  carrier(id: number, out: CarrierPose): boolean {
    const pose = this.trainPose()
    if (!pose) return false
    const t = Math.floor(id / CARS_PER_TRAIN)
    const c = id % CARS_PER_TRAIN
    const trains = pose.trains
    const position = trains.positions[t]
    if (!position?.active || c >= trains.cars[t]!.length) return false
    pose.carMatrix(t, c, this.matrix)
    const e = this.matrix.elements
    // Column 2 is the car's own +Z.
    this.axis.set(e[8]!, e[9]!, e[10]!)
    out.x = e[12]!
    out.y = e[13]!
    out.z = e[14]!
    out.yaw = Math.atan2(this.axis.x, this.axis.z)
    out.pitch = Math.asin(Math.max(-1, Math.min(1, this.axis.y)))
    trains.frame.tangent(position.middle, position.direction, this.point)
    out.vx = this.point.x * position.speed
    out.vz = this.point.z * position.speed
    return true
  }

  /** True when the track ahead of a carrier at `pose` runs under ground or a roof lower than the eagle on it: a tunnel mouth or a gallery. */
  blockedAhead(pose: CarrierPose): boolean {
    const speed = Math.hypot(pose.vx, pose.vz)
    if (speed < 0.5) return false
    const dx = pose.vx / speed
    const dz = pose.vz / speed
    const top = pose.y + ROOF_TOP + 0.8
    for (const ahead of [8, 14, 22]) {
      const x = pose.x + dx * ahead
      const z = pose.z + dz * ahead
      if (this.sources.surfaceAt(x, z) > top) return true
    }
    return false
  }

  /** The surface the eagle stands and walks on at `spot`, in the spot's frame: world metres for a fixed spot, the car's frame for a train. */
  surfaceFor(spot: PerchSpot): Surface {
    if (spot.kind === 'train') {
      const pose = this.trainPose()
      const t = Math.floor(spot.carrier / CARS_PER_TRAIN)
      const layout = pose?.trains.cars[t]?.[spot.carrier % CARS_PER_TRAIN]
      const [lo, hi] = layout ? roofSpan(layout) : [-6, 6]
      const pantograph = layout?.pantograph ? layout.pantographAt : NaN
      const model = CAR_MODELS[layout?.model ?? 0]!
      const pitch = { value: 0 }
      const carrier: CarrierPose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vz: 0 }
      return {
        heightAt: (x, z) => {
          if (Math.abs(x) > ROOF_HALF || z < lo || z > hi || Math.abs(z - pantograph) < PANTOGRAPH_CLEAR) return NaN
          if (this.carrier(spot.carrier, carrier)) pitch.value = carrier.pitch
          return roofHeightAt(model, x, z) + z * Math.tan(pitch.value)
        },
        blocked: () => false,
      }
    }
    const fixed = spot as FixedSpot
    if (spot.kind === 'pylon') {
      return {
        heightAt: (x, z) => {
          const dx = x - spot.x
          const dz = z - spot.z
          const along = dx * fixed.dirX + dz * fixed.dirZ
          const across = -dx * fixed.dirZ + dz * fixed.dirX
          return Math.abs(along) < 0.8 && Math.abs(across) < fixed.across ? spot.y : NaN
        },
        blocked: () => false,
      }
    }
    if (spot.kind === 'tree') {
      return { heightAt: (x, z) => (Math.hypot(x - spot.x, z - spot.z) < 0.3 ? spot.y : NaN), blocked: () => false }
    }
    return standingSurface(this, spot)
  }

  /** Writes the middle of the train car nearest (x, y, z) within 350 m into `out`; false when none is. */
  pointOfInterest(x: number, y: number, z: number, out: { x: number; y: number; z: number }): boolean {
    const pose = this.trainPose()
    if (!pose) return false
    this.point.set(x, y, z)
    const t = pose.nearest(this.point)
    if (pose.distance > 350) return false
    let best = Infinity
    const cars = pose.trains.cars[t]!
    for (let c = 0; c < cars.length; c++) {
      pose.carCentre(t, c, this.axis)
      const d = this.axis.distanceTo(this.point)
      if (d < best) {
        best = d
        out.x = this.axis.x
        out.y = this.axis.y
        out.z = this.axis.z
      }
    }
    return true
  }

  /** Re-checks a crag's touchdown and takes its height from the ground drawn now, as finer ground and the cover may have come in since it was found. */
  stillGood(spot: PerchSpot): boolean {
    if (spot.kind !== 'crag' && spot.kind !== 'ridge') return true
    const touch = checkTouchdown(this, spot.x, spot.z)
    spot.y = touch.y
    return touch.ok
  }
}

/** Half the square a pole top gives the feet, metres: the pole's own half width and the toes' reach over its edges. */
const POLE_TOP_HALF = 0.4

/** A landing spot on the top of a pole at world (x, y, z) beside a track running along unit (dirX, dirZ), stood on like a pylon's arm. */
export function poleTopSpot(x: number, y: number, z: number, dirX: number, dirZ: number): PerchSpot {
  const spot: FixedSpot = { kind: 'pylon', x, y, z, vx: 0, vz: 0, approach: NaN, carrier: -1, room: POLE_TOP_HALF, dirX, dirZ, across: POLE_TOP_HALF }
  return spot
}

/** The stretch of a car's roof, metres along it from its middle, that is flat to stand on: clear of the ends and of a cab's sloping nose. */
export function roofSpan(car: Pick<CarLayout, 'length' | 'model'>): [number, number] {
  const cabs = CAB_ENDS[CAR_MODELS[car.model]!] ?? []
  const end = car.length / 2 - CAR_END_CLEAR
  return [-end + (cabs.includes(-1) ? NOSE + 1 : 0), end - (cabs.includes(1) ? NOSE + 1 : 0)]
}

/** Metres along `car` from its middle where the eagle lands: on the flat roof, clear of the equipment covers and the pantograph, nearest the middle; on top of a cover when no flat roof is left. */
export function roofSpotAlong(car: Pick<CarLayout, 'length' | 'model' | 'pantograph' | 'pantographAt'>): number {
  const [lo, hi] = roofSpan(car)
  const model = CAR_MODELS[car.model]!
  const pantograph = car.pantograph ? car.pantographAt : NaN
  const clearOf = (z: number): boolean => !(Math.abs(z - pantograph) < PANTOGRAPH_CLEAR + 0.5)
  let best = NaN
  for (let z = lo + 0.6; z <= hi - 0.6; z += 0.1) {
    if (!clearOf(z) || onCover(model, 0, z, 0.6)) continue
    if (Number.isNaN(best) || Math.abs(z) < Math.abs(best)) best = z
  }
  if (!Number.isNaN(best)) return best
  // Every flat stretch is taken: the middle of the longest cover clear of the pantograph.
  let longest = -1
  for (const c of ROOF_COVERS[model]) {
    const middle = (c.z0 + c.z1) / 2
    if (c.z1 - c.z0 > longest && clearOf(middle) && middle > lo && middle < hi) {
      longest = c.z1 - c.z0
      best = middle
    }
  }
  return Number.isNaN(best) ? (lo + hi) / 2 : best
}
