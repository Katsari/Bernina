/**
 * Where the trains light a tunnel tube: the lit window band of each coach in
 * a tunnel near the camera, and the head lamp on each train's leading end.
 * The trains write these into the frame uniforms every frame and the tube
 * material lights its walls with them. No three.js beyond its math.
 */
import { Vector3, type Vector4 } from 'three'
import type { TrackLine } from '../track/line'
import { MAX_CARS, UNIT_COUNT, type CarLayout } from './layout'
import type { TrainPosition } from './timetable'

/** Coaches and head lamps the tube material lights with at once. */
export const TUNNEL_CARS = 8
export const TUNNEL_HEADLIGHTS = 2
/** Metres from the camera to a car whose windows light the walls. */
const LAMP_REACH = 160
/** Metres above the curve: the middle of the coach windows, and the head lamps. */
const WINDOW_HEIGHT = 2.0
const HEADLIGHT_HEIGHT = 1.1
/** Metres past the outer bogie to the car's end, about a fifth of a car. */
const CAR_OVERHANG = 3.2
/** A car where more daylight than this reaches is in the open. */
const OPEN_DAYLIGHT = 0.97

/** What the lamps are placed from, as the train system writes it after each update. */
export interface LampFleet {
  readonly positions: readonly TrainPosition[]
  readonly cars: readonly (readonly CarLayout[])[]
  /** Per car, train by train at `MAX_CARS` a train: the middle of the curve under it, world metres. */
  readonly carCentres: Float32Array
  /** Per car: the arc lengths of its front and rear bogies, metres. */
  readonly bogieArcs: Float64Array
  /** Per train: drawn this frame. */
  readonly drawn: readonly boolean[]
}

/** The lamp slots the tube material reads, filled from the start; a slot with w 0 is off. */
export interface LampSlots {
  cars: Vector4[]
  ends: Vector3[]
  heads: Vector4[]
  headDirs: Vector3[]
}

export class TunnelLamps {
  private readonly order: number[] = []
  private readonly distance = new Float64Array(UNIT_COUNT * MAX_CARS)
  private readonly a = new Vector3()
  private readonly b = new Vector3()
  private readonly byDistance = (i: number, j: number) => this.distance[i]! - this.distance[j]!

  constructor(
    private readonly line: TrackLine,
    /** Daylight share at an arc length along the line, 1 in the open. */
    private readonly daylightAt: (arc: number) => number,
  ) {}

  /** Rewrites every slot for the camera at `camera`. */
  place(fleet: LampFleet, camera: Vector3, slots: LampSlots): void {
    for (const c of slots.cars) c.w = 0
    for (const h of slots.heads) h.w = 0
    const order = this.order
    order.length = 0
    for (let t = 0; t < fleet.positions.length; t++) {
      if (!fleet.drawn[t]) continue
      const list = fleet.cars[t]!
      for (let c = 0; c < list.length; c++) {
        const k = t * MAX_CARS + c
        const dx = fleet.carCentres[k * 3]! - camera.x
        const dy = fleet.carCentres[k * 3 + 1]! - camera.y
        const dz = fleet.carCentres[k * 3 + 2]! - camera.z
        const d = dx * dx + dy * dy + dz * dz
        if (d > LAMP_REACH * LAMP_REACH) continue
        if (this.daylightAt((fleet.bogieArcs[k * 2]! + fleet.bogieArcs[k * 2 + 1]!) / 2) > OPEN_DAYLIGHT) continue
        this.distance[k] = d
        order.push(k)
      }
    }
    order.sort(this.byDistance)
    for (let i = 0; i < Math.min(order.length, slots.cars.length); i++) {
      const k = order[i]!
      const front = fleet.bogieArcs[k * 2]!
      const rear = fleet.bogieArcs[k * 2 + 1]!
      const out = front > rear ? CAR_OVERHANG : -CAR_OVERHANG
      this.line.pointAt(front + out, this.a)
      this.line.pointAt(rear - out, this.b)
      slots.cars[i]!.set(this.a.x, this.a.y + WINDOW_HEIGHT, this.a.z, 1)
      slots.ends[i]!.set(this.b.x, this.b.y + WINDOW_HEIGHT, this.b.z)
    }
    let used = 0
    for (let t = 0; t < fleet.positions.length && used < slots.heads.length; t++) {
      if (!fleet.drawn[t]) continue
      const pos = fleet.positions[t]!
      const list = fleet.cars[t]!
      let lead = pos.direction > 0 ? -Infinity : Infinity
      for (let c = 0; c < list.length; c++) {
        for (let e = 0; e < 2; e++) {
          const arc = fleet.bogieArcs[(t * MAX_CARS + c) * 2 + e]!
          lead = pos.direction > 0 ? Math.max(lead, arc) : Math.min(lead, arc)
        }
      }
      lead += pos.direction * CAR_OVERHANG
      this.line.pointAt(lead, this.a)
      if (this.a.distanceTo(camera) > LAMP_REACH * 1.5 || this.daylightAt(lead) > OPEN_DAYLIGHT) continue
      this.line.tangentAt(lead, this.b)
      slots.heads[used]!.set(this.a.x, this.a.y + HEADLIGHT_HEIGHT, this.a.z, 1)
      slots.headDirs[used]!.copy(this.b).multiplyScalar(pos.direction)
      used++
    }
  }
}
