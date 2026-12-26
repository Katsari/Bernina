/**
 * Race progress record (`bernina.eagle.v1` in localStorage): best times per
 * leg and condition in seconds from drop. Medals are derived from `par.json`
 * rather than stored so par changes never invalidate saved runs.
 */
import type { KeyValueStore } from '../../data/tips'

export const RACE_SAVE_KEY = 'bernina.eagle.v1'

/** The only condition the slice races in; golden hour, winter and the rest come later. */
export const BASE_CONDITION = 'base'

interface RaceRecord {
  version: 2
  /** Seconds, by `leg/condition`. */
  best: Record<string, number>
  /** When each best was flown, milliseconds since 1970 (UTC), by `leg/condition`; missing for bests saved before dates were kept. */
  at: Record<string, number>
}

function key(leg: string, condition: string): string {
  return `${leg}/${condition}`
}

export class RaceSaves {
  private record: RaceRecord = { version: 2, best: {}, at: {} }

  /**
   * `store` is null where site data is blocked: times then last for the
   * visit. `headStartOf` gives a leg's head start in seconds, NaN when
   * unknown: version 1 kept times from the race train's departure, so they
   * are moved to the drop by it once, and a leg without one is dropped.
   * `now` gives the date a new best is stamped with, milliseconds since 1970.
   */
  constructor(
    private readonly store: KeyValueStore | null,
    headStartOf: (leg: string) => number,
    private readonly now: () => number = Date.now,
  ) {
    this.read(headStartOf)
  }

  private read(headStartOf: (leg: string) => number): void {
    try {
      const parsed: unknown = JSON.parse(this.store?.getItem(RACE_SAVE_KEY) ?? 'null')
      const version = parsed && typeof parsed === 'object' ? (parsed as { version?: unknown }).version : undefined
      if (version !== 1 && version !== 2) return
      const best = (parsed as { best?: unknown }).best
      if (!best || typeof best !== 'object') return
      for (const [k, v] of Object.entries(best as Record<string, unknown>)) {
        const seconds = typeof v === 'number' && version === 1 ? v - headStartOf(k.split('/')[0]!) : v
        if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) this.record.best[k] = seconds
      }
      const at = (parsed as { at?: unknown }).at
      if (at && typeof at === 'object') {
        for (const [k, v] of Object.entries(at as Record<string, unknown>)) {
          if (k in this.record.best && typeof v === 'number' && Number.isFinite(v)) this.record.at[k] = v
        }
      }
      if (version === 1) this.write()
    } catch {
      // A broken record starts afresh.
    }
  }

  private write(): void {
    try {
      this.store?.setItem(RACE_SAVE_KEY, JSON.stringify(this.record))
    } catch {
      // Full or blocked storage: the time lasts for this visit only.
    }
  }

  /** Best time on `leg` in `condition`, or NaN for none. */
  best(leg: string, condition = BASE_CONDITION): number {
    return this.record.best[key(leg, condition)] ?? NaN
  }

  /** When the best time on `leg` in `condition` was flown, milliseconds since 1970, or NaN when unknown or none. */
  bestAt(leg: string, condition = BASE_CONDITION): number {
    return this.record.at[key(leg, condition)] ?? NaN
  }

  /** Keeps `seconds` and today's date when it beats the best; returns whether it did. */
  offer(leg: string, seconds: number, condition = BASE_CONDITION): boolean {
    if (!Number.isFinite(seconds) || seconds <= 0) return false
    const was = this.best(leg, condition)
    if (Number.isFinite(was) && was <= seconds) return false
    this.record.best[key(leg, condition)] = seconds
    this.record.at[key(leg, condition)] = this.now()
    this.write()
    return true
  }
}
