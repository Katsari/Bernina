/**
 * The menu's wind curls and speed streaks switch, kept per viewer in
 * localStorage. On unless the viewer turned it off.
 */
import type { KeyValueStore } from './tips'

const WIND_FX_OFF_KEY = 'bernina.windfx.off'

function defaultStore(): KeyValueStore | null {
  try {
    return (globalThis as { localStorage?: KeyValueStore }).localStorage ?? null
  } catch {
    // Reading `localStorage` itself throws when site data is blocked.
    return null
  }
}

/** True unless the viewer turned the wind curls and speed streaks off. */
export function readWindFxOn(store: KeyValueStore | null = defaultStore()): boolean {
  try {
    return store?.getItem(WIND_FX_OFF_KEY) !== '1'
  } catch {
    return true
  }
}

export function writeWindFxOn(on: boolean, store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.setItem(WIND_FX_OFF_KEY, on ? '0' : '1')
  } catch {
    // Full or blocked storage: the choice lasts for this visit only.
  }
}
