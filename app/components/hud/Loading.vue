<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { state } from '~/engine/api/state'
import { BRAND } from '~/data/brand'
import firstFrame from '~/engine/data/first-frame.json'

interface ShellLoading {
  /** True when `?loading=` in the URL keeps the poster up. */
  hold: boolean
  /** Load progress, 0 to 1; lower values than before are ignored. */
  set(progress: number): void
  /** Sets the poster's colours for the hour of day the world starts at. */
  hour(hour: number): void
  stop(): void
}

declare global {
  interface Window {
    __berninaLoading?: ShellLoading
  }
}

// The first flight's first frame must be the finished picture.
const covered = computed(() => !state.ready || state.intro === 'loading')

const FADE_MS = 400
const ARRIVE_MS = 100

/** 24 on a plain load: the listed files, the nearest tiles, and the other models and the Draco decoder. */
const FIRST_FRAME_FETCHES = firstFrame.files.length + firstFrame.nearestTiles + 8
/** Files still streaming while the first flight waits for its ground, about one in e of them left per this many. */
const STREAM_SCALE = 24
const WORLD_FILE = /\/(data|models|draco)\//

// Nuxt removes its loader box as soon as the app resolves; the poster must
// stay until the first frame, so it moves out of that box first.
const root = document.getElementById('bernina-loading')
if (root && root.parentElement !== document.body) document.body.appendChild(root)
const shell = window.__berninaLoading
const hold = shell?.hold === true
// A shot is taken on the first presented frame, so the poster goes at once instead of fading over it.
const fade = !new URLSearchParams(location.search).has('shot')

const name = root?.querySelector('.bl-name')
if (name) name.textContent = BRAND.name

let fetched = 0
let fetchedAtReady = -1
/** Share of the bar the first frame's files fill when the whole start is counted by the engine as well. */
const FETCH_SHARE_HELD = 0.08

function progress(): number {
  const files = Math.min(1, fetched / FIRST_FRAME_FETCHES)
  if (!state.ready) return state.startHeld ? 0.12 + FETCH_SHARE_HELD * files + (0.87 - FETCH_SHARE_HELD) * state.startProgress : 0.12 + 0.78 * files
  if (state.intro !== 'loading') return 1
  if (fetchedAtReady < 0) fetchedAtReady = fetched
  return 0.9 + 0.09 * (1 - Math.exp(-(fetched - fetchedAtReady) / STREAM_SCALE))
}

let observer: PerformanceObserver | null = null
function watchFetches() {
  if (typeof PerformanceObserver === 'undefined') return
  observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (WORLD_FILE.test(entry.name)) fetched++
    shell?.set(progress())
  })
  observer.observe({ type: 'resource', buffered: true })
}

let timers: ReturnType<typeof setTimeout>[] = []
function stop() {
  observer?.disconnect()
  observer = null
}

function remove() {
  shell?.stop()
  root?.remove()
}

let finished = false
function finish() {
  if (!root || finished) return
  finished = true
  stop()
  shell?.set(1)
  if (!fade) return remove()
  timers.push(
    setTimeout(() => {
      root.classList.add('bl--out')
      timers.push(setTimeout(remove, FADE_MS))
    }, ARRIVE_MS),
  )
}

watch(
  () => [state.ready, state.intro, state.startProgress],
  () => shell?.set(progress()),
)
watch(
  () => state.ready,
  (ready) => ready && shell?.hour(state.clockHour),
)
watch(covered, (on) => !on && !hold && finish(), { flush: 'sync' })
// The game will not start, so the poster stays as the backdrop of the notice, without its progress.
watch(
  () => state.gpuUnsupported,
  (reason) => {
    if (!reason || !root) return
    stop()
    const band = root.querySelector<HTMLElement>('.bl-band')
    if (band) band.style.display = 'none'
  },
)

onMounted(() => {
  if (!root) return
  shell?.set(progress())
  watchFetches()
})

onBeforeUnmount(() => {
  stop()
  for (const timer of timers) clearTimeout(timer)
  timers = []
  remove()
})
</script>

<template>
  <!-- The poster is the page shell's own markup, painted before the app loads. -->
</template>
