/**
 * The menu's peak names switch, kept per viewer in localStorage. On unless
 * the viewer turned it off.
 */
import type { KeyValueStore } from './tips'

const PEAKS_OFF_KEY = 'bernina.peaks.off'

function defaultStore(): KeyValueStore | null {
  try {
    return (globalThis as { localStorage?: KeyValueStore }).localStorage ?? null
  } catch {
    // Reading `localStorage` itself throws when site data is blocked.
    return null
  }
}

/** True unless the viewer turned peak names off. */
export function readPeaksOn(store: KeyValueStore | null = defaultStore()): boolean {
  try {
    return store?.getItem(PEAKS_OFF_KEY) !== '1'
  } catch {
    return true
  }
}

export function writePeaksOn(on: boolean, store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.setItem(PEAKS_OFF_KEY, on ? '0' : '1')
  } catch {
    // Full or blocked storage: the choice lasts for this visit only.
  }
}
