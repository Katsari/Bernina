// No Vue or DOM, so `npm run test:captions` runs the rules in Node.

/** Metres above the ground under which the altimeter shows, and reads height above the ground. */
export const ALTIMETER_LOW = 120
/** Metres a second of climb or descent past which the altimeter shows. */
export const ALTIMETER_CLIMB = 4
/** Seconds the altimeter stays after the reason to show it ends. */
export const ALTIMETER_LINGER_S = 3
/** Seconds over which the climb rate is smoothed. */
const RATE_EASE_S = 0.6

export type AltimeterReading = 'ground' | 'sea'

export interface AltimeterView {
  shown: boolean
  reading: AltimeterReading
  /** Metres, rounded, in the reading's own reference. */
  value: number
  /** Metres a second, smoothed; up positive. */
  climb: number
}

/**
 * Decides when the slim altimeter matters: low over the ground, climbing or
 * diving, or in the pilot view. Low, it reads height above the ground,
 * since height above the sea says little over a 3,000 m range of ground.
 */
export class Altimeter {
  readonly view: AltimeterView = { shown: false, reading: 'sea', value: 0, climb: 0 }
  private lastAltitude = 0
  private lastTime = -Infinity
  private showUntil = -Infinity

  /** `altitude` and `aboveGround` in metres, `now` in seconds; `always` keeps it shown, as the pilot view does. */
  update(altitude: number, aboveGround: number, now: number, flying: boolean, always: boolean): AltimeterView {
    const view = this.view
    const dt = now - this.lastTime
    if (dt > 0) {
      // A gap of a second or more is a pause or a jump, not a climb.
      view.climb = dt < 1 ? view.climb + ((altitude - this.lastAltitude) / dt - view.climb) * Math.min(1, dt / RATE_EASE_S) : 0
      this.lastAltitude = altitude
      this.lastTime = now
    }
    const low = aboveGround < ALTIMETER_LOW
    const matters = flying && (always || low || Math.abs(view.climb) > ALTIMETER_CLIMB)
    if (matters) this.showUntil = now + ALTIMETER_LINGER_S
    view.shown = flying && (matters || now < this.showUntil)
    view.reading = low ? 'ground' : 'sea'
    view.value = Math.round(low ? Math.max(0, aboveGround) : altitude)
    return view
  }
}
