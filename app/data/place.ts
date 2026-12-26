// No Vue or DOM, so `npm run test:captions` runs the rules in Node.

/** Seconds a new nearest station must hold before the caption names it, so a flight between two stations does not flicker. */
export const PLACE_HOLD_S = 1.5
/** Seconds the name shows large after arriving, before it settles small. */
export const PLACE_LARGE_S = 4
/** Seconds after leaving a place within which coming back shows it small at once, not large again. */
export const PLACE_RECENT_S = 60

export interface PlaceShown {
  /** '' in open country. */
  name: string
  /** Metres above the sea, NaN when unknown. */
  elevation: number
  /** True while the name shows large after arriving. */
  large: boolean
}

/** Follows the nearest station and decides when the caption changes and when it arrives large. Times in seconds. */
export class PlaceTracker {
  readonly shown: PlaceShown = { name: '', elevation: NaN, large: false }
  private candidate = ''
  private candidateSince = 0
  private largeUntil = -Infinity
  private readonly left = new Map<string, number>()

  /** `name` null or '' is open country. Returns true when `shown` changed. */
  update(name: string | null, elevation: number, now: number): boolean {
    const next = name ?? ''
    const shown = this.shown
    let changed = false
    if (next !== this.candidate) {
      this.candidate = next
      this.candidateSince = now
    }
    if (next !== shown.name && now - this.candidateSince >= PLACE_HOLD_S) {
      if (shown.name) this.left.set(shown.name, now)
      const recent = next !== '' && now - (this.left.get(next) ?? -Infinity) < PLACE_RECENT_S
      shown.name = next
      this.largeUntil = next && !recent ? now + PLACE_LARGE_S : -Infinity
      changed = true
    }
    if (next === shown.name && elevation !== shown.elevation && !(Number.isNaN(elevation) && Number.isNaN(shown.elevation))) {
      shown.elevation = elevation
      changed = true
    }
    const large = now < this.largeUntil
    if (large !== shown.large) {
      shown.large = large
      changed = true
    }
    return changed
  }
}

/** "Cadera · 1,776 m"; the name alone when the elevation is unknown. */
export function placeCaption(name: string, elevation: number): string {
  return Number.isFinite(elevation) ? `${name} · ${Math.round(elevation).toLocaleString('en-GB')} m` : name
}
