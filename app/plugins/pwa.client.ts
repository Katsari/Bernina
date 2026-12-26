import { watch } from 'vue'
import { state } from '~/engine/api/state'

const WORKER_URL = '/sw.js'
/** Lets the deferred files after the first frame load before the worker downloads its own copies. */
const REGISTER_DELAY_MS = 4000
/** Written by Nuxt on every build and served uncached. The worker precaches it too, so it is asked for with a query the precache does not match. */
const LATEST_BUILD_URL = '/_nuxt/builds/latest.json'
/** Set for the one reload after a stale version is dropped, so a failed swap cannot loop. */
const RELOADED_KEY = 'bernina-fresh-reload'

/**
 * Makes the game work offline and installable, without ever swapping code under a running game.
 *
 * The worker registers a few seconds after the first frame, so its precache download does not
 * compete with the world loading. A new version waits until the next start: if one is waiting
 * when the page opens, it takes over and the page reloads while the loading screen is still up.
 *
 * A page served from an old worker would otherwise run the previous deploy for one or two more
 * visits. So on opening, the page asks the server for the latest build id; when it differs from
 * its own, it drops the worker and its caches and reloads once, still under the loading screen.
 */
export default defineNuxtPlugin(() => {
  if (import.meta.dev || !('serviceWorker' in navigator)) return
  const container = navigator.serviceWorker

  void dropStaleVersion(useRuntimeConfig().app.buildId).then((reloading) => {
    if (reloading) return
    void container.getRegistration().then((registration) => {
      const waiting = registration?.waiting
      if (!waiting || !container.controller || state.ready) return
      container.addEventListener('controllerchange', () => location.reload(), { once: true })
      waiting.postMessage({ type: 'SKIP_WAITING' })
    })
  })

  const register = () =>
    setTimeout(() => {
      container.register(WORKER_URL, { scope: '/' }).catch((error: unknown) => {
        console.warn('Offline support is unavailable:', error)
      })
    }, REGISTER_DELAY_MS)
  if (state.ready) register()
  else watch(() => state.ready, register, { once: true })
})

/**
 * Drops the service worker and every cache when the server has a newer build than this page,
 * then reloads. Offline, or with no worker in control, it does nothing.
 *
 * @returns Whether the page is reloading.
 */
async function dropStaleVersion(buildId: string): Promise<boolean> {
  if (!navigator.serviceWorker.controller) return false
  let latest: string
  try {
    const response = await fetch(`${LATEST_BUILD_URL}?at=${Date.now()}`, { cache: 'no-store' })
    if (!response.ok) return false
    latest = String(((await response.json()) as { id?: unknown }).id ?? '')
  } catch {
    return false
  }
  if (!latest || latest === buildId) {
    sessionStorage.removeItem(RELOADED_KEY)
    return false
  }
  if (sessionStorage.getItem(RELOADED_KEY) === latest) return false
  sessionStorage.setItem(RELOADED_KEY, latest)
  const registrations = await navigator.serviceWorker.getRegistrations()
  await Promise.all(registrations.map((registration) => registration.unregister()))
  await Promise.all((await caches.keys()).map((key) => caches.delete(key)))
  location.reload()
  return true
}
