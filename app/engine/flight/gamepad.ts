// Buttons do not act here: each press is sent to the page as a `bernina:pad` event,
// and the page does what the matching key or HUD button does.
import { state } from '../api/state'
import type { FlightControls } from './flyer'
import type { PadAction } from './pad-map'
import { PadReader, type PolledPad } from './pad-reader'

/** The event the page listens for. `detail` is a `PadAction`, or 'active' at most four times a second while a stick or trigger moves. */
export const PAD_EVENT = 'bernina:pad'

const ACTIVE_EVERY = 250
/** Polled on a timer, not on animation frames, so a slow frame cannot swallow a quick button press. */
const POLL_MS = 16

interface HapticActuator {
  playEffect?(type: string, params: Record<string, number>): Promise<unknown>
  pulse?(value: number, duration: number): Promise<unknown>
}

export class GamepadInput {
  private readonly controls: FlightControls
  private readonly reader = new PadReader()
  private timer: ReturnType<typeof setInterval> | null = null
  private lastActive = 0
  private southWas = false

  constructor(controls: FlightControls) {
    this.controls = controls
    addEventListener('gamepadconnected', this.connect)
    addEventListener('gamepaddisconnected', this.disconnect)
    addEventListener('blur', this.focusChange)
    addEventListener('focus', this.focusChange)
    document.addEventListener('visibilitychange', this.focusChange)
    // A pad already plugged in before the page loaded shows up on its first button press.
    if (this.pads().some((p) => p)) this.connect()
  }

  private pads(): (Gamepad | null)[] {
    try {
      return typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : []
    } catch {
      // Blocked by a permissions policy in some embedded frames.
      return []
    }
  }

  private readonly connect = (): void => {
    if (this.timer === null && this.pads().some((p) => p?.connected)) this.timer = setInterval(this.poll, POLL_MS)
  }

  private readonly disconnect = (event: GamepadEvent): void => {
    this.reader.forget(event.gamepad.index)
    this.zero()
    // The pad that left can still be listed while its event runs.
    if (this.pads().some((p) => p && p.connected && p.index !== event.gamepad.index)) return
    this.stop()
    if (state.input === 'gamepad') state.input = matchMedia('(pointer: coarse)').matches ? 'touch' : 'keyboard'
  }

  /** With the page in the background the browser stops updating pads, so a held stick would steer on. */
  private readonly focusChange = (event: Event): void => {
    this.reader.suspended = document.hidden || event.type === 'blur'
    if (this.reader.suspended) this.zero()
  }

  private zero(): void {
    const c = this.controls
    c.padTurn = c.padPitch = c.padLift = c.padStrafe = c.padThrottle = 0
    c.padSouth = false
  }

  private stop(): void {
    if (this.timer !== null) clearInterval(this.timer)
    this.timer = null
    this.zero()
  }

  private readonly poll = (): void => {
    const now = performance.now()
    const r = this.reader.step(this.pads() as readonly (PolledPad | null)[], now)
    const c = this.controls
    c.padTurn = r.turn
    c.padPitch = r.pitch
    c.padStrafe = r.strafe
    c.padLift = r.lift
    c.padThrottle = r.throttle
    if (r.south && !this.southWas) c.actionPresses++
    this.southWas = r.south
    c.padSouth = r.south
    if (r.claims || r.actions.length > 0) {
      if (state.input !== 'gamepad') state.input = 'gamepad'
      if (r.family && state.padFamily !== r.family) state.padFamily = r.family
    }
    for (const action of r.actions) this.send(action)
    if (r.moving && now - this.lastActive > ACTIVE_EVERY) {
      this.lastActive = now
      dispatchEvent(new CustomEvent(PAD_EVENT, { detail: 'active' }))
    }
  }

  private send(action: PadAction): void {
    dispatchEvent(new CustomEvent(PAD_EVENT, { detail: action }))
  }

  rumble(): void {
    const pad = this.reader.active >= 0 ? this.pads()[this.reader.active] : null
    const motor = (pad as unknown as { vibrationActuator?: HapticActuator | null } | null)?.vibrationActuator
    if (!motor) return
    try {
      const done = motor.playEffect
        ? motor.playEffect('dual-rumble', { startDelay: 0, duration: 140, weakMagnitude: 0.6, strongMagnitude: 0.35 })
        : motor.pulse?.(0.6, 140)
      Promise.resolve(done).catch(() => {})
    } catch {
      // Some browsers list the actuator but refuse the effect.
    }
  }

  dispose(): void {
    this.stop()
    removeEventListener('gamepadconnected', this.connect)
    removeEventListener('gamepaddisconnected', this.disconnect)
    removeEventListener('blur', this.focusChange)
    removeEventListener('focus', this.focusChange)
    document.removeEventListener('visibilitychange', this.focusChange)
  }
}
