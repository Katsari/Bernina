import type { PerspectiveCamera } from 'three'
import { sampleHeight } from '../terrain/heightfield'
import { FlightControls, Flyer, type FlightBounds, type FloorAt } from './flyer'
import { GamepadInput } from './gamepad'
import { InputWatch, KeyboardMouse } from './input'
import { jumpPose } from './jump'
import { FLIGHT_PRESETS, flightStart } from './presets'
import { TouchControls } from './touch'
import type { FlightPilot } from './pilot'

export { FEEL, Flyer, FlightControls, cruiseSpeed } from './flyer'
export type { FlightPilot } from './pilot'
export { FLIGHT_PRESETS, START_PRESET, flightPreset, flightStart, isFlightPreset, type FlightPreset } from './presets'

/** Frames the debug trace holds: about 5 minutes at 60 fps. */
const TRACE_FRAMES = 18000
const TRACE_FIELDS = 8

/** One row per frame: seconds, x, y, z, vertical speed, clearance over terrain, clearance over the floor, speed. */
export interface FlightTrace {
  fields: string[]
  rows: number[][]
  clampCount: number
}

export interface FlyerDebug {
  state(): Record<string, number>
  teleport(x: number, y: number, z: number, heading: number, pitch?: number): void
  preset(index: number): void
  go(): void
  hold(): void
  trace(on: boolean): FlightTrace | null
  wind(x: number, y: number, z: number): void
}

declare global {
  interface Window {
    __flyer?: FlyerDebug
  }
}


export class Flight {
  readonly flyer: Flyer
  readonly controls = new FlightControls()
  private readonly keyboard: KeyboardMouse
  private readonly touch: TouchControls
  private readonly pad: GamepadInput
  private readonly watch = new InputWatch()
  /** The terrain and the roofs, what the flyer keeps off. */
  readonly floorAt: FloorAt
  private readonly trace = new Float32Array(TRACE_FRAMES * TRACE_FIELDS)
  private traceRows = -1
  private traceStart = 0
  private traceClamps = 0
  /** Set by a review render so the picture shows the preset, not where the flyer drifted while the world streamed in. */
  holding = false
  /** While set, the pilot flies and the flyer only follows it, so streaming, readouts and the other cameras still see where the player is. */
  pilot: FlightPilot | null = null
  /** False while the eagle flies: no place keys and no jump from the map, the eagle reaches a place by flying. */
  fastTravel = true

  constructor(canvas: HTMLCanvasElement, floorAt: FloorAt, bounds: FlightBounds) {
    this.floorAt = floorAt
    this.flyer = new Flyer(floorAt, bounds)
    this.keyboard = new KeyboardMouse(canvas, this.controls, (index) => this.goToPreset(index))
    this.touch = new TouchControls(canvas, this.controls)
    this.pad = new GamepadInput(this.controls)
    window.__flyer = this.debugHook()
  }

  rumble(): void {
    this.pad.rumble()
  }

  setMouseCapture(on: boolean): void {
    this.keyboard.setCapture(on)
  }

  onPresetJump: (() => void) | null = null

  goToPreset(index: number): void {
    const preset = FLIGHT_PRESETS[index]
    if (!preset || !this.fastTravel) return
    this.onPresetJump?.()
    const start = flightStart(preset, sampleHeight)
    this.flyer.teleport(start.x, start.y, start.z, start.heading, start.pitch)
  }

  jumpTo(x: number, z: number): void {
    if (!this.fastTravel) return
    this.onPresetJump?.()
    const pose = jumpPose(x, z, this.flyer.heading, this.floorAt)
    this.holding = false
    this.flyer.teleport(pose.x, pose.y, pose.z, pose.heading, pose.pitch)
  }

  update(dt: number, camera: PerspectiveCamera, now: number): void {
    const f = this.flyer
    if (this.holding && this.controls.active()) this.holding = false
    if (this.pilot) {
      this.pilot.followFlyer(f.position.x, f.position.y, f.position.z, f.heading)
      this.pilot.update(this.holding ? 0 : dt, this.controls, camera)
      f.position.set(this.pilot.position.x, this.pilot.position.y, this.pilot.position.z)
      f.velocity.set(this.pilot.velocity.x, this.pilot.velocity.y, this.pilot.velocity.z)
      return
    }
    if (!this.holding) f.update(dt, this.controls)
    camera.position.copy(f.position)
    camera.rotation.set(f.pitch + f.tilt, f.heading, f.bank, 'YXZ')
    if (this.traceRows >= 0 && this.traceRows < TRACE_FRAMES) {
      const p = f.position
      const o = this.traceRows * TRACE_FIELDS
      const t = this.trace
      t[o] = (now - this.traceStart) / 1000
      t[o + 1] = p.x
      t[o + 2] = p.y
      t[o + 3] = p.z
      t[o + 4] = f.velocity.y
      t[o + 5] = p.y - sampleHeight(p.x, p.z)
      t[o + 6] = p.y - this.floorAt(p.x, p.z, p.y)
      t[o + 7] = f.speed
      this.traceRows++
    }
  }

  private debugHook(): FlyerDebug {
    return {
      state: () => {
        const f = this.flyer
        const p = f.position
        return {
          x: p.x,
          y: p.y,
          z: p.z,
          heading: f.heading,
          pitch: f.pitch,
          bank: f.bank,
          speed: f.speed,
          throttle: f.throttle,
          height: f.height,
          ground: sampleHeight(p.x, p.z),
          vx: f.velocity.x,
          vy: f.velocity.y,
          vz: f.velocity.z,
          clampCount: f.clampCount,
        }
      },
      teleport: (x, y, z, heading, pitch = 0) => {
        this.onPresetJump?.()
        this.holding = false
        this.flyer.teleport(x, y, z, heading, pitch)
      },
      preset: (index) => {
        this.holding = false
        this.goToPreset(index)
      },
      go: () => {
        this.holding = false
      },
      hold: () => {
        this.holding = true
      },
      trace: (on) => {
        if (on) {
          this.traceRows = 0
          this.traceStart = performance.now()
          this.traceClamps = this.flyer.clampCount
          return null
        }
        const rows: number[][] = []
        for (let r = 0; r < Math.max(this.traceRows, 0); r++) {
          rows.push(Array.from(this.trace.subarray(r * TRACE_FIELDS, (r + 1) * TRACE_FIELDS)))
        }
        this.traceRows = -1
        return {
          fields: ['t', 'x', 'y', 'z', 'vy', 'clearTerrain', 'clearFloor', 'speed'],
          rows,
          clampCount: this.flyer.clampCount - this.traceClamps,
        }
      },
      wind: (x, y, z) => this.flyer.applyWind({ x, y, z }),
    }
  }

  dispose(): void {
    this.keyboard.dispose()
    this.touch.dispose()
    this.pad.dispose()
    this.watch.dispose()
    delete window.__flyer
  }
}
