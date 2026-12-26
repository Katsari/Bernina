// Pressed state is kept per button per pad, so a pad listed twice by `getGamepads()`
// (a DualShock 4 on Linux can be) never makes a held button look newly pressed.
import type { PadFamily } from '../api/state'
import { PAD_ACTIONS, PAD_BUTTONS, PadFrame, padFamily, padLayout, shapeStick, shapeTrigger, type PadAction, type PadButton, type PadLayout, type RawPad } from './pad-map'

export const REPEAT_DELAY_MS = 420
export const REPEAT_EVERY_MS = 130
/** The same action is not sent twice within this time, in milliseconds: a worn or bouncing contact reads as one press. */
export const RETRIGGER_MS = 250
/**
 * After an action that may open or close a panel, confirm and back wait
 * this long, in milliseconds, so the press that opened a panel is never
 * also read by it as its own confirm or close.
 */
export const SETTLE_MS = 150
/**
 * A stick or trigger must pass this, of full throw, before the pad claims
 * the input and the hints switch to its buttons. Far above the steering dead
 * zone, so a stick drifting at rest never switches the texts.
 */
export const CLAIM_THROW = 0.5

const DIRECTIONS: ReadonlySet<PadAction> = new Set<PadAction>(['up', 'down', 'left', 'right'])

export interface PolledPad extends RawPad {
  readonly index: number
  readonly connected: boolean
}

/**
 * Entries that are not controllers: the motion sensors and touchpad that
 * Linux lists as separate devices for PlayStation pads.
 */
export function isSensorPad(id: string): boolean {
  return /motion sensors|\btouchpad\b|accelerometer|gyro/i.test(id)
}

interface Track {
  id: string
  layout: PadLayout
  layoutKey: string
  readonly frame: PadFrame
  readonly was: Record<PadButton, boolean>
  busy: boolean
}

function track(): Track {
  const was = {} as Record<PadButton, boolean>
  for (const b of PAD_BUTTONS) was[b] = false
  return { id: '', layout: padLayout('standard', '', 4), layoutKey: '', frame: new PadFrame(), was, busy: false }
}

export interface PadReading {
  /** -1 to 1: left stick right and up, right stick right and up. */
  turn: number
  pitch: number
  strafe: number
  lift: number
  /** -1 to 1: right trigger minus left trigger. */
  throttle: number
  /** The south button held. */
  south: boolean
  moving: boolean
  claims: boolean
  family: PadFamily | null
  readonly actions: PadAction[]
}

export class PadReader {
  private readonly tracks = new Map<number, Track>()
  private readonly stick = { x: 0, y: 0 }
  private readonly sentAt = new Map<PadAction, number>()
  private settleUntil = -Infinity
  private repeatButton: PadButton | null = null
  private repeatAt = 0
  active = -1
  /**
   * While true, pads are read so their held buttons stay known, but nothing
   * acts and the sticks read zero. Set while the page has no focus, where a
   * browser stops updating pads and a held stick would steer forever.
   */
  suspended = false
  readonly reading: PadReading = { turn: 0, pitch: 0, strafe: 0, lift: 0, throttle: 0, south: false, moving: false, claims: false, family: null, actions: [] }

  forget(index: number): void {
    this.tracks.delete(index)
    if (index === this.active) {
      this.active = -1
      this.repeatButton = null
    }
  }

  step(pads: readonly (PolledPad | null | undefined)[], now: number): PadReading {
    const r = this.reading
    r.actions.length = 0
    r.turn = r.pitch = r.strafe = r.lift = r.throttle = 0
    r.moving = r.claims = r.south = false
    r.family = null

    let firstBusy = -1
    let activeSeen = false
    for (const pad of pads) {
      if (!pad || !pad.connected || isSensorPad(pad.id)) continue
      let t = this.tracks.get(pad.index)
      if (!t || t.id !== pad.id) {
        t = track()
        t.id = pad.id
        this.tracks.set(pad.index, t)
      }
      const key = `${pad.mapping}|${pad.axes.length}`
      if (key !== t.layoutKey) {
        t.layout = padLayout(pad.mapping, pad.id, pad.axes.length)
        t.layoutKey = key
      }
      t.frame.read(pad, t.layout)
      t.busy = this.busy(t.frame)
      if (t.busy && firstBusy < 0) firstBusy = pad.index
      if (pad.index === this.active) activeSeen = true
    }
    if (!activeSeen) this.active = -1
    // Another pad takes over only when the one in use rests, so two busy
    // entries for the same pad cannot hand the input back and forth.
    const current = this.active >= 0 ? this.tracks.get(this.active) : undefined
    if (firstBusy >= 0 && (!current || !current.busy)) {
      if (firstBusy !== this.active) this.repeatButton = null
      this.active = firstBusy
    }

    const t = this.active >= 0 ? this.tracks.get(this.active) : undefined
    if (!t) {
      this.remember()
      return r
    }
    const f = t.frame
    r.family = padFamily(t.id)
    if (!this.suspended) {
      shapeStick(f.lx, f.ly, this.stick)
      r.turn = this.stick.x
      r.pitch = -this.stick.y
      shapeStick(f.rx, f.ry, this.stick)
      r.strafe = this.stick.x
      r.lift = -this.stick.y
      r.throttle = shapeTrigger(f.rt) - shapeTrigger(f.lt)
      r.south = f.pressed.south
      r.moving = r.turn !== 0 || r.pitch !== 0 || r.strafe !== 0 || r.lift !== 0 || r.throttle !== 0
      r.claims = this.claims(f)
      for (const b of PAD_BUTTONS) {
        const action = PAD_ACTIONS[b]
        if (!action || !f.pressed[b] || t.was[b]) continue
        this.press(b, action, now)
      }
      if (this.repeatButton && !f.pressed[this.repeatButton]) this.repeatButton = null
      if (this.repeatButton && now >= this.repeatAt) {
        r.actions.push(PAD_ACTIONS[this.repeatButton]!)
        this.repeatAt = now + REPEAT_EVERY_MS
      }
    } else this.repeatButton = null
    this.remember()
    return r
  }

  private press(button: PadButton, action: PadAction, now: number): void {
    if (DIRECTIONS.has(action)) {
      this.reading.actions.push(action)
      this.repeatButton = button
      this.repeatAt = now + REPEAT_DELAY_MS
      return
    }
    if (now - (this.sentAt.get(action) ?? -Infinity) < RETRIGGER_MS) return
    if ((action === 'confirm' || action === 'back') && now < this.settleUntil) return
    this.sentAt.set(action, now)
    this.settleUntil = now + SETTLE_MS
    this.reading.actions.push(action)
  }

  private remember(): void {
    for (const t of this.tracks.values()) for (const b of PAD_BUTTONS) t.was[b] = t.frame.pressed[b]
  }

  private busy(f: PadFrame): boolean {
    if (Math.hypot(f.lx, f.ly) > 0.3 || Math.hypot(f.rx, f.ry) > 0.3 || f.lt > 0.3 || f.rt > 0.3) return true
    for (const b of PAD_BUTTONS) if (f.pressed[b]) return true
    return false
  }

  private claims(f: PadFrame): boolean {
    if (Math.hypot(f.lx, f.ly) > CLAIM_THROW || Math.hypot(f.rx, f.ry) > CLAIM_THROW || f.lt > CLAIM_THROW || f.rt > CLAIM_THROW) return true
    for (const b of PAD_BUTTONS) if (f.pressed[b]) return true
    return false
  }
}
