/**
 * Named review states for the canvas inspector and the evidence runs,
 * installed on a pinned shot (`?shot=`), in every build.
 *
 * `window.__THREE_GAME_TEST_HOOKS__` follows the threejs-qa-release contract:
 * `setState(name)` moves the loaded world to a named view, waits until it is
 * settled and resolves `{ state: name }`; `setPausedForScreenshot(on)` stops
 * every moving thing at once while frames keep drawing; `seed(n)` makes
 * `Math.random` repeatable for everything drawn after it.
 */
import { isTestState, TEST_STATE_NAMES, TEST_STATES, type TestState } from '../test-states'

export interface TestHookDeps {
  setShot(search: string): void
  pause(on: boolean): void
  /** Renderer counts for the inspector's budget table. */
  counts(): { calls: number; triangles: number; geometries: number; textures: number }
  stats(): Record<string, number | string>
}

interface TestHooks {
  states: readonly TestState[]
  setState(name: string): Promise<{ state: TestState }>
  setPausedForScreenshot(paused: boolean): { paused: boolean }
  seed(value: number): { seed: number }
}

declare global {
  interface Window {
    __THREE_GAME_TEST_HOOKS__?: TestHooks
    __THREE_GAME_DIAGNOSTICS__?: unknown
  }
}

const SETTLE_LIMIT_MS = 90_000

/** Aborted by `removeTestHooks`, so a wait never outlives the engine. */
let installed = new AbortController()

function settled(signal: AbortSignal): Promise<void> {
  const started = performance.now()
  return new Promise((resolve, reject) => {
    let frame = 0
    const stop = () => {
      cancelAnimationFrame(frame)
      reject(new Error('the engine was disposed'))
    }
    signal.addEventListener('abort', stop, { once: true })
    const check = () => {
      if (signal.aborted) return
      if (window.__sceneReady && window.__sceneSettled) {
        signal.removeEventListener('abort', stop)
        return resolve()
      }
      if (performance.now() - started > SETTLE_LIMIT_MS) {
        signal.removeEventListener('abort', stop)
        return reject(new Error('the world did not settle'))
      }
      frame = requestAnimationFrame(check)
    }
    frame = requestAnimationFrame(check)
  })
}

/** mulberry32: small, fast and fully determined by its 32-bit seed. */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const nativeRandom = Math.random

export function installTestHooks(deps: TestHookDeps): void {
  installed = new AbortController()
  const { signal } = installed
  window.__THREE_GAME_TEST_HOOKS__ = {
    states: TEST_STATE_NAMES,
    async setState(name) {
      if (!isTestState(name)) throw new Error(`unknown state ${name}; known: ${TEST_STATE_NAMES.join(', ')}`)
      // The shot can only move a world that has finished loading.
      await settled(signal)
      deps.setShot(TEST_STATES[name])
      await settled(signal)
      return { state: name }
    },
    setPausedForScreenshot(paused) {
      deps.pause(paused)
      return { paused }
    },
    seed(value) {
      Math.random = seededRandom(value)
      return { seed: value }
    },
  }
  Object.defineProperty(window, '__THREE_GAME_DIAGNOSTICS__', {
    configurable: true,
    get: () => ({ renderer: deps.counts(), stats: deps.stats() }),
  })
}

export function removeTestHooks(): void {
  installed.abort()
  delete window.__THREE_GAME_TEST_HOOKS__
  delete window.__THREE_GAME_DIAGNOSTICS__
  Math.random = nativeRandom
}
