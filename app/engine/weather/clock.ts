/** A day takes about 30 real minutes, and night passes twice as fast as day: 90 real seconds per daylight hour, 45 at night. */

export const START_HOUR = 9
export const DAY_SECONDS_PER_HOUR = 90
export const NIGHT_SPEEDUP = 2
/** Night, for the clock's speed only: from 21:30 to 05:00. */
export const NIGHT_FROM = 21.5
export const NIGHT_TO = 5
/** The most game time one frame may add, in real seconds, so a hidden tab does not jump hours. */
const MAX_STEP_S = 1

/**
 * Clock hours of the light keyframes, in summer time at 46 degrees north
 * (sunrise about 05:50, sunset about 21:00). Before dawn the dial runs from
 * 1 to 1.1, so the light has no jump when the clock passes 05:45.
 */
const HOUR_KEYS: readonly { hour: number; dial: number }[] = [
  { hour: 5.75, dial: 0 },
  { hour: 9, dial: 0.2 },
  { hour: 13, dial: 0.4 },
  { hour: 19.4, dial: 0.65 },
  { hour: 21, dial: 0.82 },
  { hour: 22.25, dial: 1 },
  { hour: 28.25, dial: 1 },
  { hour: 29.75, dial: 1.1 },
]
/** The last dial value, the same light as dial 0. Must match the wrap key in `daylight.ts`. */
export const DIAL_WRAP = 1.1

export function wrapHour(hour: number): number {
  return ((hour % 24) + 24) % 24
}

/** @returns 0 (dawn) to 1 (night), or up to `DIAL_WRAP` in the hour before dawn. */
export function hourToDial(hour: number): number {
  const first = HOUR_KEYS[0]!.hour
  let h = wrapHour(hour)
  if (h < first) h += 24
  let k = 0
  while (k < HOUR_KEYS.length - 2 && h > HOUR_KEYS[k + 1]!.hour) k++
  const a = HOUR_KEYS[k]!
  const b = HOUR_KEYS[k + 1]!
  const f = Math.min(Math.max((h - a.hour) / (b.hour - a.hour), 0), 1)
  return a.dial + (b.dial - a.dial) * f
}

/** @returns Hours, 05:45 to 22:15. */
export function dialToHour(dial: number): number {
  const d = Math.min(Math.max(dial, 0), 1)
  let k = 0
  while (k < 4 && d > HOUR_KEYS[k + 1]!.dial) k++
  const a = HOUR_KEYS[k]!
  const b = HOUR_KEYS[k + 1]!
  return a.hour + ((b.hour - a.hour) * (d - a.dial)) / (b.dial - a.dial)
}

export function isNightHour(hour: number): boolean {
  const h = wrapHour(hour)
  return h >= NIGHT_FROM || h < NIGHT_TO
}

export function hoursPerSecond(hour: number): number {
  return (isNightHour(hour) ? NIGHT_SPEEDUP : 1) / DAY_SECONDS_PER_HOUR
}

/** "09:05" for 9.08 hours. */
export function formatHour(hour: number): string {
  const minutes = Math.floor(wrapHour(hour) * 60) % 1440
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return `${h < 10 ? '0' : ''}${h}:${m < 10 ? '0' : ''}${m}`
}

/** `day` counts whole days since the start, so the weather plan can change with each one. */
export class DayClock {
  hour: number
  day = 0
  flowing: boolean

  constructor(hour: number, flowing: boolean) {
    this.hour = wrapHour(hour)
    this.flowing = flowing
  }

  advance(dt: number): boolean {
    if (!this.flowing || dt <= 0) return false
    this.hour += hoursPerSecond(this.hour) * Math.min(dt, MAX_STEP_S)
    if (this.hour >= 24) {
      this.hour -= 24
      this.day++
    }
    return true
  }

  set(hour: number): void {
    this.hour = wrapHour(hour)
  }

  get dial(): number {
    return hourToDial(this.hour)
  }
}
