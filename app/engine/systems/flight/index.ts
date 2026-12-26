/**
 * The player's flight: the shared `Flight` (keyboard, mouse, touch and
 * gamepad input driving the flyer) moves the camera every frame, above the
 * floor `SystemContext.floorAt` gives: the ground and the roofs.
 */
import { Euler, type PerspectiveCamera } from 'three'
import { toWorld, WORLD } from '../../geo'
import { FEEL, Flight, flightPreset, flightStart, type FlightPreset } from '../../flight'
import type { Streamer } from '../streaming'
import type { FrameContext, System, SystemContext } from '../system'
import { nearestStation, type StationFix } from './stations'
import { lakeSurfaceAt } from '../../underwater/view'

export interface FlightReadout {
  /** Metres above sea level. */
  altitude: number
  /** Metres over the ground under the camera. */
  altitudeAboveGround: number
  /** km/h. */
  speed: number
  throttle: number
  /** Compass degrees, 0 north. */
  heading: number
  /** Degrees, nose up and right wing up positive. */
  pitch: number
  bank: number
  turningBack: boolean
  station: StationFix
}

/** Where a flight from `preset` starts, world metres, for the world to load round. */
export function startFocus(preset: string | FlightPreset): { x: number; z: number } {
  const chosen = typeof preset === 'string' ? flightPreset(preset) : preset
  return toWorld(chosen.lat, chosen.lon)
}

export class FlightSystem implements System {
  readonly name = 'flight'
  private flight: Flight | null = null
  private camera: PerspectiveCamera | null = null
  private streaming: Streamer | null = null
  private heightAt: SystemContext['heightAt'] = () => 0
  private floorAt: SystemContext['floorAt'] = () => 0
  /** True while the loading screen covers the game; the flyer holds still until then. */
  private loading = true
  /** While another camera has the view, the flight neither moves the flyer nor the camera. */
  private parked = false
  private stations: SystemContext['data']['line']['stations'] = []
  private mouseCapture: boolean
  private readonly attitude = new Euler()
  private readonly out: FlightReadout = {
    altitude: 0, altitudeAboveGround: 0, speed: 0, throttle: 0, heading: 0, pitch: 0, bank: 0, turningBack: false,
    station: { name: null, distance: Infinity, bearing: NaN, y: NaN },
  }

  /**
   * `preset` names a flight preset (`flight/presets.ts`), or is a pose of its own; an unknown name starts at the first.
   * @param holdAfterLoading Keeps the flyer held at the preset when the loading screen goes, as a shot needs.
   */
  constructor(private readonly preset: string | FlightPreset, mouseCapture: boolean, private readonly holdAfterLoading = false) {
    this.mouseCapture = mouseCapture
  }

  async init(context: SystemContext): Promise<void> {
    const floorAt = context.floorAt
    const flight = new Flight(context.canvas, floorAt, { half: context.data.field.half })
    this.flight = flight
    this.camera = context.camera
    this.streaming = context.streaming
    this.heightAt = context.heightAt
    this.stations = context.data.line.stations
    flight.setMouseCapture(this.mouseCapture)
    flight.flyer.setWater(lakeSurfaceAt(context.data.atlas))
    const chosen = typeof this.preset === 'string' ? flightPreset(this.preset) : this.preset
    if (chosen.throttle !== undefined) flight.flyer.throttle = chosen.throttle
    this.floorAt = floorAt
    this.place(chosen)
  }

  /** Puts the flyer and the camera at `preset`'s start, held until the player moves. */
  place(preset: FlightPreset): void {
    const flight = this.flight
    if (!flight || !this.camera) return
    const start = flightStart(preset, this.floorAt)
    flight.flyer.teleport(start.x, start.y, start.z, start.heading, start.pitch)
    flight.update(0, this.camera, performance.now())
    flight.holding = true
  }

  update(frame: FrameContext): void {
    const flight = this.flight
    if (!flight) return
    if (this.loading && this.streaming?.hurry === false) {
      this.loading = false
      if (!this.holdAfterLoading) flight.holding = false
    }
    if (!this.parked) flight.update(frame.dt, frame.camera, frame.now)
  }

  /** The shared flight, for the cameras that carry the flyer along; null before `init`. */
  get shared(): Flight | null {
    return this.flight
  }

  park(on: boolean): void {
    this.parked = on
  }

  setMouseCapture(on: boolean): void {
    this.mouseCapture = on
    this.flight?.setMouseCapture(on)
  }

  jumpTo(x: number, z: number): void {
    this.flight?.jumpTo(x, z)
  }

  goToPreset(index: number): void {
    this.flight?.goToPreset(index)
  }

  /** Share of cruise speed; clamped to the flyer's range. Returns the value set. */
  setThrottle(value: number): number {
    const clamped = Math.min(Math.max(value, FEEL.minThrottle), FEEL.maxThrottle)
    if (this.flight) {
      // A HUD lever is input like a key, so it ends a hold as keys do.
      this.flight.holding = false
      this.flight.flyer.throttle = clamped
    }
    return clamped
  }

  /** From the camera, not the flyer, so it matches what is on screen. */
  readout(): FlightReadout {
    const out = this.out
    const flight = this.flight
    const camera = this.camera
    if (!flight || !camera) return out
    const flyer = flight.flyer
    const p = camera.position
    out.altitude = Math.round(p.y + WORLD.elevationOffset)
    out.altitudeAboveGround = Math.round(p.y - this.heightAt(p.x, p.z))
    out.speed = flight.holding ? 0 : Math.round(flyer.velocity.length() * 3.6)
    out.throttle = Math.round(flyer.throttle * 100) / 100
    // North is -Z and a positive yaw turns west, so the compass heading is the yaw negated.
    this.attitude.setFromQuaternion(camera.quaternion, 'YXZ')
    out.heading = Math.round((((-this.attitude.y * 180) / Math.PI) % 360 + 360) % 360)
    out.pitch = Math.round((this.attitude.x * 180) / Math.PI)
    out.bank = Math.round((this.attitude.z * 180) / Math.PI)
    out.turningBack = flyer.turningBack
    nearestStation(this.stations, flyer.position.x, flyer.position.z, out.station)
    return out
  }

  dispose(): void {
    this.flight?.dispose()
    this.flight = null
  }
}
