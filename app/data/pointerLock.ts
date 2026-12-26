/**
 * Pointer lock, only with "Steer with the mouse" on. `closed()` must run inside the click or key
 * event that closed the dialog: the browser grants a lock only during a user gesture.
 */
import type { CameraName } from '~/engine/api/state'
import type { KeyValueStore } from './tips'

const MOUSE_CAPTURE_KEY = 'bernina.mouse.capture'

function defaultStore(): KeyValueStore | null {
  try {
    return (globalThis as { localStorage?: KeyValueStore }).localStorage ?? null
  } catch {
    // Reading `localStorage` itself throws when site data is blocked.
    return null
  }
}

export function readMouseCapture(store: KeyValueStore | null = defaultStore()): boolean {
  try {
    return store?.getItem(MOUSE_CAPTURE_KEY) === '1'
  } catch {
    return false
  }
}

export function writeMouseCapture(on: boolean, store: KeyValueStore | null = defaultStore()): void {
  try {
    store?.setItem(MOUSE_CAPTURE_KEY, on ? '1' : '0')
  } catch {
    // Full or blocked storage: the choice lasts for this visit only.
  }
}

/** The cameras the mouse steers or turns. The cinematic camera holds the train and ignores it. */
export const MOUSE_CAMERAS: ReadonlySet<CameraName> = new Set<CameraName>(['fly', 'train', 'ride'])

/** The parts of `document` this uses, so the class also runs in Node tests. */
export interface LockDocument {
  readonly pointerLockElement: unknown
  exitPointerLock(): void
}

export interface LockTarget {
  requestPointerLock(): Promise<void> | void
}

export class DialogPointerLock {
  private wasLocked = false
  private escaped = false

  /** @param target The canvas, which holds the lock; null before it exists. */
  constructor(
    private readonly doc: LockDocument,
    private readonly target: () => LockTarget | null,
    private readonly camera: () => CameraName,
    private readonly touch: boolean,
  ) {}

  /** The lock ended by itself and the game paused; call it after the pause opened. */
  lost(): void {
    this.wasLocked = true
    this.escaped = false
  }

  opened(): void {
    const target = this.target()
    this.wasLocked = target !== null && this.doc.pointerLockElement === target
    this.escaped = false
    if (this.wasLocked) this.doc.exitPointerLock()
  }

  /** The browser refuses a lock requested from Escape, so the next click on the canvas locks instead. */
  escape(): void {
    this.escaped = true
  }

  closed(): void {
    const target = this.target()
    const relock = this.wasLocked && !this.escaped && !this.touch && MOUSE_CAMERAS.has(this.camera())
    this.wasLocked = false
    this.escaped = false
    if (!relock || target === null || this.doc.pointerLockElement === target) return
    try {
      // A refusal (no gesture, a cooldown after Escape, an embedded frame)
      // only means the next click on the canvas locks, so it stays quiet.
      Promise.resolve(target.requestPointerLock()).catch(() => {})
    } catch {
      // Older browsers throw instead of rejecting.
    }
  }
}
