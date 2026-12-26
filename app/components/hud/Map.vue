<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue'
import { mapLive, state } from '~/engine/api/state'
import { toWorld } from '~/engine/geo'
import { SPOTS } from '~/engine/missions/spots'
import { ENGINE_COMMAND } from '~/data/hud'
import { controlDevice, say } from '~/data/controls'
import { raceStartLabel } from '~/data/race'
import { estimateWidth, LABEL_SIZE, labelText, MAP_URL, placeLabels, toSheet, type MapLabel, type MapLabelKind, type MapMeta, type MeasureText, type PlacedLabel } from '~/data/map'

declare global {
  interface Window {
    __map?: {
      view(): { scale: number; ox: number; oy: number; left: number; top: number; width: number; height: number }
      screenOf(x: number, z: number): { x: number; y: number }
    }
  }
}

const emit = defineEmits<{ close: []; fly: [x: number, z: number]; race: [leg: string] }>()
const send = inject(ENGINE_COMMAND)!

/** Closest zoom, in screen pixels per sheet pixel. */
const MAX_SCALE = 3
/** A press that moves less than this, in CSS pixels, is a click, not a drag. */
const CLICK_SLOP = 5

let metaLoad: Promise<MapMeta> | null = null
function loadMeta(): Promise<MapMeta> {
  metaLoad ??= fetch(MAP_URL).then((r) => {
    if (!r.ok) throw new Error(`${MAP_URL}: ${r.status}`)
    return r.json() as Promise<MapMeta>
  })
  return metaLoad
}

const meta = shallowRef<MapMeta | null>(null)
const failed = ref(false)
const viewport = ref<HTMLElement | null>(null)
const legend = ref<HTMLElement | null>(null)
const size = reactive({ w: 0, h: 0 })
const view = reactive({ scale: 1, ox: 0, oy: 0 })
const sheetUrl = computed(() => (meta.value ? MAP_URL.replace(/[^/]+$/, meta.value.image) : ''))
const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

function minScale(): number {
  if (!meta.value || size.w === 0) return 0.1
  return Math.min(size.w / meta.value.size, size.h / meta.value.size)
}

function clampView() {
  if (!meta.value) return
  view.scale = Math.min(Math.max(view.scale, minScale()), MAX_SCALE)
  const s = meta.value.size * view.scale
  view.ox = s <= size.w ? (size.w - s) / 2 : Math.min(0, Math.max(size.w - s, view.ox))
  view.oy = s <= size.h ? (size.h - s) / 2 : Math.min(0, Math.max(size.h - s, view.oy))
}

function zoomAt(factor: number, cx: number, cy: number) {
  const before = view.scale
  view.scale = Math.min(Math.max(before * factor, minScale()), MAX_SCALE)
  const k = view.scale / before
  view.ox = cx - (cx - view.ox) * k
  view.oy = cy - (cy - view.oy) * k
  clampView()
}

function screenOf(x: number, z: number): { x: number; y: number } {
  if (!meta.value) return { x: 0, y: 0 }
  const p = toSheet(meta.value, x, z)
  return { x: view.ox + p.u * view.scale, y: view.oy + p.v * view.scale }
}

function worldOf(sx: number, sy: number): { x: number; z: number } {
  const m = meta.value!
  const e = m.extent
  return {
    x: e.minX + ((sx - view.ox) / view.scale / m.size) * (e.maxX - e.minX),
    z: e.minZ + ((sy - view.oy) / view.scale / m.size) * (e.maxZ - e.minZ),
  }
}

function centreOnPlayer(scale: number) {
  view.scale = scale
  const p = screenOf(mapLive.player[0]!, mapLive.player[1]!)
  view.ox += size.w / 2 - p.x
  view.oy += size.h / 2 - p.y
  clampView()
}

interface Live {
  player: { x: number; y: number; heading: number }
  trains: { x: number; y: number; angle: number }[]
  cabins: { x: number; y: number }[]
}
const live = shallowRef<Live>({ player: { x: 0, y: 0, heading: 0 }, trains: [], cabins: [] })
let seenSerial = -1
let seenView = ''
let frame = 0

function readLive() {
  frame = requestAnimationFrame(readLive)
  const key = `${view.scale},${view.ox},${view.oy}`
  if (!meta.value || (mapLive.serial === seenSerial && key === seenView)) return
  seenSerial = mapLive.serial
  seenView = key
  const p = screenOf(mapLive.player[0]!, mapLive.player[1]!)
  const trains = []
  for (let t = 0; t < mapLive.trainCount; t++) {
    const at = screenOf(mapLive.trains[t * 4]!, mapLive.trains[t * 4 + 1]!)
    trains.push({ ...at, angle: (Math.atan2(mapLive.trains[t * 4 + 3]!, mapLive.trains[t * 4 + 2]!) * 180) / Math.PI })
  }
  const cabins = []
  for (let i = 0; i < mapLive.cabinCount; i++) cabins.push(screenOf(mapLive.cabins[i * 2]!, mapLive.cabins[i * 2 + 1]!))
  live.value = { player: { ...p, heading: (mapLive.player[2]! * 180) / Math.PI }, trains, cabins }
}

const spots = SPOTS.map((spot) => {
  const at = toWorld(spot.lat, spot.lon)
  return { id: spot.id, title: spot.title, x: at.x, z: at.z }
})
const takenIds = computed(() => new Set(state.journal.filter((e) => e.earned).map((e) => e.id)))
const spotMarks = computed(() => {
  return spots.map((s) => {
    const at = screenOf(s.x, s.z)
    return { ...s, sx: at.x, sy: at.y, taken: takenIds.value.has(s.id) }
  })
})

/** In eagle mode, every leg's start perch: an open one is a button that puts the eagle on it. */
const raceMarks = computed(() => (state.eagle ? state.raceStarts.map((r) => ({ ...r, ...screenOf(r.x, r.z) })) : []))

const stations = computed(() => (meta.value ? meta.value.labels.filter((l) => l.kind === 'station') : []))
const stationMarks = computed(() => {
  return stations.value.map((l) => ({ label: l, ...screenOf(l.x, l.z) }))
})

const placed = computed<PlacedLabel[]>(() => {
  if (!meta.value || size.w === 0) return []
  void fontsSettled.value
  const reserved = []
  const box = legend.value?.getBoundingClientRect()
  const host = viewport.value?.getBoundingClientRect()
  if (box && host && box.width > 0) reserved.push({ left: box.left - host.left - 4, top: box.top - host.top - 4, width: box.width + 8, height: box.height + 8 })
  // The zoom buttons and the scale bar.
  reserved.push({ left: size.w - 60, top: 0, width: 60, height: 150 })
  reserved.push({ left: size.w - 130, top: size.h - 34, width: 130, height: 34 })
  return placeLabels(meta.value, { scale: view.scale, originX: view.ox, originY: view.oy, width: size.w, height: size.h }, reserved, measure)
})

/** The weight and style each kind is drawn in; must match the `.map__place--*` rules below. */
const LABEL_FONT: Record<MapLabelKind, string> = {
  station: '700',
  town: '700',
  village: '600',
  hamlet: '500',
  peak: 'italic 500',
  pass: 'italic 500',
  lake: 'italic 500',
  glacier: 'italic 500',
}

const widths = new Map<string, number>()
const fontsSettled = ref(0)
document.fonts?.ready.then(() => {
  widths.clear()
  fontsSettled.value++
})
let measureContext: CanvasRenderingContext2D | null = null
const measure: MeasureText = (text, kind) => {
  const key = `${kind}|${text}`
  let w = widths.get(key)
  if (w !== undefined) return w
  measureContext ??= document.createElement('canvas').getContext('2d')
  if (!measureContext || !viewport.value) return estimateWidth(text, kind)
  const family = getComputedStyle(viewport.value).fontFamily
  measureContext.font = `${LABEL_FONT[kind]} ${LABEL_SIZE[kind]}px ${family}`
  // Letter spacing on lakes, glaciers and towns adds a little per character.
  w = measureContext.measureText(text).width + text.length * (kind === 'lake' || kind === 'glacier' ? 0.4 : kind === 'town' ? 0.3 : 0)
  widths.set(key, w)
  return w
}

function labelStyle(p: PlacedLabel) {
  return { left: `${p.left}px`, top: `${p.top}px`, width: `${p.width}px`, fontSize: `${LABEL_SIZE[p.label.kind]}px`, lineHeight: `${p.height}px` }
}

/** A round scale bar length: the largest of 500 m, 1, 2, 5 and 10 km that fits 110 px. */
const scaleBar = computed(() => {
  if (!meta.value) return { px: 0, text: '' }
  const metresPerPx = meta.value.metresPerPixel / view.scale
  const choice = [10000, 5000, 2000, 1000, 500, 200].find((m) => m / metresPerPx <= 110) ?? 200
  return { px: choice / metresPerPx, text: choice >= 1000 ? `${choice / 1000} km` : `${choice} m` }
})

const pointers = new Map<number, { x: number; y: number }>()
let pressX = 0
let pressY = 0
let moved = false
let pinch = 0
const pin = ref<{ x: number; z: number } | null>(null)
const pinScreen = computed(() => {
  return pin.value ? screenOf(pin.value.x, pin.value.z) : null
})

function local(event: PointerEvent | WheelEvent): { x: number; y: number } {
  const r = viewport.value!.getBoundingClientRect()
  return { x: event.clientX - r.left, y: event.clientY - r.top }
}

function onWheel(event: WheelEvent) {
  const p = local(event)
  const lines = event.deltaMode === 1 ? 16 : 1
  zoomAt(Math.exp(-event.deltaY * lines * 0.0018), p.x, p.y)
}

function onDown(event: PointerEvent) {
  if (event.button !== 0 && event.pointerType === 'mouse') return
  pointers.set(event.pointerId, local(event))
  if (pointers.size === 1) {
    pressX = event.clientX
    pressY = event.clientY
    moved = false
  } else if (pointers.size === 2) {
    const [a, b] = [...pointers.values()]
    pinch = Math.hypot(a!.x - b!.x, a!.y - b!.y)
    moved = true
  }
}

function onMove(event: PointerEvent) {
  const before = pointers.get(event.pointerId)
  if (!before) return
  const now = local(event)
  if (!moved && Math.hypot(event.clientX - pressX, event.clientY - pressY) > CLICK_SLOP) {
    moved = true
    // Captured only once it is a drag, so a click still reaches the name under it.
    viewport.value?.setPointerCapture(event.pointerId)
  }
  if (pointers.size === 1 && moved) {
    view.ox += now.x - before.x
    view.oy += now.y - before.y
    clampView()
  } else if (pointers.size === 2) {
    const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)![1]
    const d = Math.hypot(now.x - other.x, now.y - other.y)
    const mid = { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 }
    const midBefore = { x: (before.x + other.x) / 2, y: (before.y + other.y) / 2 }
    view.ox += mid.x - midBefore.x
    view.oy += mid.y - midBefore.y
    if (pinch > 0) zoomAt(d / pinch, mid.x, mid.y)
    pinch = d
  }
  pointers.set(event.pointerId, now)
}

function onUp(event: PointerEvent) {
  if (!pointers.delete(event.pointerId)) return
  if (pointers.size < 2) pinch = 0
  if (pointers.size > 0 || moved) return
  if ((event.target as HTMLElement).closest('.map__place, .map__spot, .map__controls, .map__legend, .map__pin')) return
  pin.value = worldOf(local(event).x, local(event).y)
}

function onCancel(event: PointerEvent) {
  pointers.delete(event.pointerId)
  pinch = 0
}

/** The eagle reaches a place by flying there; only the drone travels from the map. */
function fly(x: number, z: number) {
  if (state.eagle) return
  emit('fly', x, z)
}

function flyToLabel(label: MapLabel) {
  fly(label.x, label.z)
}

function zoomButton(factor: number) {
  zoomAt(factor, size.w / 2, size.h / 2)
}

let observer: ResizeObserver | null = null
const close = ref<HTMLButtonElement | null>(null)

function measureView() {
  const r = viewport.value?.getBoundingClientRect()
  if (!r) return
  const first = size.w === 0
  size.w = r.width
  size.h = r.height
  if (first && meta.value) centreOnPlayer(minScale() * (touch ? 1 : 1.35))
  else clampView()
}

onMounted(async () => {
  send({ name: 'mapLive', on: true })
  close.value?.focus({ preventScroll: true })
  frame = requestAnimationFrame(readLive)
  try {
    meta.value = await loadMeta()
  } catch {
    failed.value = true
    return
  }
  observer = new ResizeObserver(measureView)
  if (viewport.value) observer.observe(viewport.value)
  measureView()
  window.__map = {
    view: () => {
      const r = viewport.value!.getBoundingClientRect()
      return { scale: view.scale, ox: view.ox, oy: view.oy, left: r.left, top: r.top, width: r.width, height: r.height }
    },
    screenOf: (x, z) => {
      const r = viewport.value!.getBoundingClientRect()
      const p = screenOf(x, z)
      return { x: r.left + p.x, y: r.top + p.y }
    },
  }
})

onBeforeUnmount(() => {
  send({ name: 'mapLive', on: false })
  cancelAnimationFrame(frame)
  observer?.disconnect()
  delete window.__map
})

const LEGEND_OPEN = !touch
const hint = computed(() => {
  const device = controlDevice(state.input, state.padFamily)
  // Without this the names look clickable and nothing happens.
  if (state.eagle) {
    return say(
      device,
      'The eagle gets there by flying. Click a gold star to stand on that race start. To jump anywhere else, press B for the drone.',
      'The eagle gets there by flying. Tap a gold star to stand on that race start. The drone can jump anywhere.',
      (b) => `The eagle gets there by flying. Pick a gold star to stand on that race start. To jump anywhere else, press ${b('r3')} for the drone.`,
    )
  }
  return say(
    device,
    'Click a name to fly there. Drag to move, wheel to zoom.',
    'Tap a name to fly there. Drag and pinch to explore.',
    (b) => `The D-pad moves between names, ${b('south')} flies there, ${b('east')} closes.`,
  )
})
</script>

<template>
  <div class="map" role="dialog" aria-modal="true" aria-labelledby="map-title" @click.self="emit('close')">
    <section class="map__card hud-surface">
      <header class="map__head">
        <h2 id="map-title" class="map__title">Map</h2>
        <p class="map__hint"><HudControlText :text="hint" /></p>
        <button ref="close" type="button" class="map__close hud-round" aria-label="Close the map" @click="emit('close')">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </header>
      <div
        ref="viewport"
        class="map__view"
        :class="{ 'map__view--ready': meta && size.w > 0 }"
        @wheel.prevent="onWheel"
        @pointerdown="onDown"
        @pointermove="onMove"
        @pointerup="onUp"
        @pointercancel="onCancel"
      >
        <p v-if="failed" class="map__status">The map could not load.</p>
        <p v-else-if="!meta" class="map__status">Unfolding the map...</p>
        <img
          v-if="meta"
          class="map__sheet"
          :src="sheetUrl"
          :width="meta.size"
          :height="meta.size"
          alt="Topographic map of the Bernina line from St. Moritz to Tirano"
          draggable="false"
          :style="{ transform: `translate(${view.ox}px, ${view.oy}px) scale(${view.scale})` }"
        />
        <svg v-if="meta" class="map__live" :width="size.w" :height="size.h" aria-hidden="true">
          <g v-for="p in placed" :key="`m-${p.label.kind}-${p.label.name}-${p.label.x}`" :transform="`translate(${p.px} ${p.py})`">
            <path v-if="p.label.kind === 'peak'" class="map__peak" d="M0 -4.5L4.2 3H-4.2z" />
            <path v-else-if="p.label.kind === 'pass'" class="map__pass" d="M-4 -4Q-1 0 -4 4 M4 -4Q1 0 4 4" />
          </g>
          <circle v-for="s in stationMarks" :key="s.label.name" class="map__station" :cx="s.x" :cy="s.y" r="4.2" />
          <rect v-for="(c, i) in live.cabins" :key="`c${i}`" class="map__cabin" :x="c.x - 3" :y="c.y - 3" width="6" height="6" rx="1" />
          <g v-for="(t, i) in live.trains" :key="`t${i}`" class="map__train" :data-index="i" :transform="`translate(${t.x} ${t.y}) rotate(${t.angle})`">
            <rect x="-12" y="-4.5" width="24" height="9" rx="4.5" />
          </g>
        </svg>
        <template v-if="meta">
          <button
            v-for="s in spotMarks"
            :key="s.id"
            type="button"
            class="map__spot"
            :class="{ 'map__spot--taken': s.taken }"
            :style="{ left: `${s.sx}px`, top: `${s.sy}px` }"
            :aria-label="`Postcard: ${s.title}${s.taken ? ', taken' : ''}. Fly there`"
            :title="`${s.title}${s.taken ? ' (taken)' : ''}`"
            @click="fly(s.x, s.z)"
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <rect x="1.5" y="3" width="13" height="10" rx="1.5" />
              <path v-if="s.taken" d="M4.8 8.2l2.2 2.1 4.2-4.6" />
              <circle v-else cx="8" cy="8" r="2.4" />
            </svg>
          </button>
          <button
            v-for="r in raceMarks"
            :key="`r-${r.id}`"
            type="button"
            class="map__race"
            :class="{ 'map__race--shut': !r.open }"
            :style="{ left: `${r.x}px`, top: `${r.y}px` }"
            :disabled="!r.open"
            :aria-label="raceStartLabel(r)"
            :title="raceStartLabel(r)"
            @click="emit('race', r.id)"
          >
            <svg class="map__race-star" viewBox="-10 -10 20 20" aria-hidden="true">
              <circle r="9" class="map__race-halo" />
              <path d="M0 -7L1.8 -1.8L7 0L1.8 1.8L0 7L-1.8 1.8L-7 0L-1.8 -1.8z" />
            </svg>
            <HudMedal v-if="r.medal" class="map__race-medal" :medal="r.medal" :size="16" />
          </button>
          <button
            v-for="p in placed"
            :key="`l-${p.label.kind}-${p.label.name}-${p.label.x}`"
            type="button"
            class="map__place"
            :class="`map__place--${p.label.kind}`"
            :style="labelStyle(p)"
            :data-x="p.label.x"
            :data-z="p.label.z"
            @click="flyToLabel(p.label)"
          >
            {{ labelText(p.label) }}
          </button>
          <svg class="map__live" :width="size.w" :height="size.h" aria-hidden="true">
            <g class="map__player" :transform="`translate(${live.player.x} ${live.player.y}) rotate(${live.player.heading})`">
              <circle r="13" class="map__player-halo" />
              <path d="M0 -10L7 8L0 4L-7 8z" />
            </g>
            <g v-if="pinScreen" class="map__pin-mark" :transform="`translate(${pinScreen.x} ${pinScreen.y})`">
              <path d="M0 0C-5 -8 -7 -11 -7 -15a7 7 0 0 1 14 0c0 4 -2 7 -7 15z" />
              <circle cy="-15" r="2.6" />
            </g>
          </svg>
          <div v-if="pin && pinScreen" class="map__pin" :style="{ left: `${pinScreen.x}px`, top: `${pinScreen.y + 6}px` }">
            <button v-if="!state.eagle" type="button" class="map__pin-go" @click="fly(pin.x, pin.z)">Fly here</button>
            <button type="button" class="map__pin-cancel" aria-label="Remove the pin" @click="pin = null">
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
        </template>
        <div class="map__controls">
          <button type="button" class="map__zoom" aria-label="Zoom in" @click="zoomButton(1.5)">
            <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5.5v13 M5.5 12h13" /></svg>
          </button>
          <button type="button" class="map__zoom" aria-label="Zoom out" @click="zoomButton(1 / 1.5)">
            <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 12h13" /></svg>
          </button>
          <button type="button" class="map__zoom map__me" aria-label="Centre on you" title="Centre on you" @click="centreOnPlayer(Math.max(view.scale, 1))">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5L17 18L12 15L7 18z" /></svg>
          </button>
        </div>
        <div v-if="meta" class="map__scale" aria-hidden="true">
          <span class="map__scale-bar" :style="{ width: `${scaleBar.px}px` }" />
          {{ scaleBar.text }}
        </div>
        <details ref="legend" class="map__legend" :open="LEGEND_OPEN">
          <summary>Key</summary>
          <ul>
            <li><svg viewBox="0 0 28 12"><path class="key__rail" d="M2 6H26" /></svg>Bernina line</li>
            <li><svg viewBox="0 0 28 12"><path class="key__tunnel" d="M2 6H26" /></svg>Tunnel</li>
            <li><svg viewBox="0 0 28 12"><circle class="map__station" cx="14" cy="6" r="4" /></svg>Station</li>
            <li><svg viewBox="0 0 28 12"><rect class="key__train" x="4" y="2" width="20" height="8" rx="4" /></svg>Train</li>
            <li v-if="state.eagle"><svg viewBox="0 0 28 12"><path class="key__race" d="M14 0.5L15.5 4.5L19.5 6L15.5 7.5L14 11.5L12.5 7.5L8.5 6L12.5 4.5z" /></svg>Race start</li>
            <li><svg viewBox="0 0 28 12"><path class="key__you" d="M14 0.5L18.5 11L14 8.5L9.5 11z" /></svg>You</li>
            <li><svg viewBox="0 0 28 12"><rect class="key__spot" x="8" y="1.5" width="12" height="9" rx="1.5" /></svg>Postcard, open</li>
            <li><svg viewBox="0 0 28 12"><rect class="key__spot key__spot--taken" x="8" y="1.5" width="12" height="9" rx="1.5" /></svg>Postcard, taken</li>
            <li><svg viewBox="0 0 28 12"><path class="key__cable" d="M2 9L26 3" /><rect class="map__cabin" x="11" y="3" width="6" height="6" rx="1" /></svg>Cable car</li>
            <li><svg viewBox="0 0 28 12"><path class="map__peak" d="M14 1.5L18.2 9H9.8z" /></svg>Peak, height in m</li>
            <li><svg viewBox="0 0 28 12"><path class="map__pass" d="M10 2Q13 6 10 10 M18 2Q15 6 18 10" /></svg>Pass</li>
          </ul>
        </details>
      </div>
    </section>
  </div>
</template>

<style scoped>
.map {
  --map-paper: #f3ecda;
  --map-ink: #2a2622;
  --map-halo: rgba(247, 242, 230, 0.95);
  --map-water: #2f6f9c;

  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: calc(var(--space-2) + env(safe-area-inset-top)) calc(var(--space-2) + env(safe-area-inset-right))
    calc(var(--space-2) + env(safe-area-inset-bottom)) calc(var(--space-2) + env(safe-area-inset-left));
  background: var(--hud-scrim);
  pointer-events: auto;
}

/* A fade only: the map measures its card when it opens, so the card keeps its size and place. */
.map-enter-active {
  transition: opacity var(--duration-fast) var(--ease-smooth-out);
}

.map-leave-active {
  transition: opacity var(--duration-quick) var(--ease-smooth-out);
}

.map-enter-from,
.map-leave-to {
  opacity: 0;
}

.map__card {
  display: flex;
  flex-direction: column;
  width: min(85vw, 100%);
  height: min(85vh, 100%);
  padding: var(--space-2) var(--space-3) var(--space-3);
  border-radius: var(--radius-lg);
}

@media (max-width: 760px), (max-height: 520px) {
  .map__card {
    width: 100%;
    height: 100%;
    padding: var(--space-2);
  }
}

.map__head {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: var(--target);
  padding: 0 0 var(--space-2) var(--space-2);
}

.map__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: 600;
  line-height: var(--leading-tight);
}

.map__hint {
  flex: 1;
  margin: 0;
  overflow: hidden;
  color: var(--hud-dim);
  font-size: var(--text-sm);
  white-space: nowrap;
  text-overflow: ellipsis;
}


.map__view {
  position: relative;
  font-family: var(--font-ui);
  flex: 1;
  overflow: hidden;
  border-radius: var(--radius);
  background: var(--map-paper);
  box-shadow: inset 0 0 0 1px rgba(60, 50, 40, 0.18);
  cursor: grab;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
}

.map__view:active {
  cursor: grabbing;
}

.map__status {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  color: var(--map-ink);
  font-size: var(--text-md);
}

.map__sheet {
  position: absolute;
  top: 0;
  left: 0;
  max-width: none;
  transform-origin: 0 0;
  pointer-events: none;
}

.map__live {
  position: absolute;
  inset: 0;
  overflow: visible;
  pointer-events: none;
}

.map__peak {
  fill: #3b332c;
}

.map__pass {
  fill: none;
  stroke: #3b332c;
  stroke-width: 1.6;
  stroke-linecap: round;
}

.map__station {
  fill: #fffdf8;
  stroke: var(--red);
  stroke-width: 2.4;
}

.map__race-star path,
.key__race {
  fill: #e8c36a;
  stroke: #5a4320;
  stroke-width: 0.9;
  stroke-linejoin: round;
}

.map__race-halo {
  fill: rgb(232 195 106 / 0.28);
}

.map__race {
  position: absolute;
  display: flex;
  width: 28px;
  height: 28px;
  margin: -14px 0 0 -14px;
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
}

.map__race-star {
  width: 100%;
  height: 100%;
}

.map__race--shut {
  opacity: 0.45;
  cursor: default;
}

/* The leg's best medal hangs at the star's lower right. */
.map__race-medal {
  position: absolute;
  right: -7px;
  bottom: -7px;
  filter: drop-shadow(0 1px 1px rgb(0 0 0 / 0.35));
}

.map__cabin {
  fill: #2b2b2b;
  stroke: #fffdf8;
  stroke-width: 1;
}

.map__train rect {
  fill: var(--red);
  stroke: #fffdf8;
  stroke-width: 2;
}

.map__player path {
  fill: #1e2830;
  stroke: #fffdf8;
  stroke-width: 1.6;
  stroke-linejoin: round;
}

.map__player-halo {
  fill: rgba(255, 253, 248, 0.55);
  stroke: rgba(30, 40, 48, 0.35);
  stroke-width: 1;
}

.map__pin-mark path {
  fill: #1e2830;
  stroke: #fffdf8;
  stroke-width: 1.5;
}

.map__pin-mark circle {
  fill: #fffdf8;
}

.map__place {
  position: absolute;
  padding: 0;
  border: 0;
  background: none;
  color: var(--map-ink);
  font-family: var(--font-ui);
  font-weight: 500;
  white-space: nowrap;
  text-shadow:
    -1px -1px 0 var(--map-halo),
    1px -1px 0 var(--map-halo),
    -1px 1px 0 var(--map-halo),
    1px 1px 0 var(--map-halo),
    0 0 3px var(--map-halo);
  cursor: pointer;
}

@media (hover: hover) {
  .map__place:hover {
    color: var(--red);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
}

.map__place--station {
  font-weight: 700;
  color: #7e0a1d;
}

.map__place--town {
  font-weight: 700;
  letter-spacing: 0.02em;
}

.map__place--village {
  font-weight: 600;
}

.map__place--hamlet {
  color: #4a433c;
}

.map__place--peak,
.map__place--pass {
  color: #3b332c;
  font-style: italic;
}

.map__place--lake,
.map__place--glacier {
  color: var(--map-water);
  font-style: italic;
  letter-spacing: 0.03em;
}

.map__place--glacier {
  color: #4f86a8;
}

.map__spot {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin: -12px 0 0 -12px;
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
}

.map__spot svg {
  width: 20px;
  height: 20px;
}

.map__spot rect {
  fill: #fffdf8;
  stroke: var(--red);
  stroke-width: 1.8;
}

.map__spot circle {
  fill: var(--red);
}

.map__spot--taken rect {
  fill: var(--red);
  stroke: #fffdf8;
}

.map__spot--taken path {
  fill: none;
  stroke: #fffdf8;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.map__pin {
  position: absolute;
  display: flex;
  gap: var(--space-1);
  transform: translateX(-50%);
}

.map__pin button {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  border: 1px solid rgba(30, 40, 48, 0.2);
  border-radius: var(--radius-sm);
  background: #fffdf8;
  color: #1e2830;
  font: inherit;
  font-size: var(--text-sm);
  font-weight: 600;
  box-shadow: 0 2px 8px rgba(30, 40, 48, 0.2);
  cursor: pointer;
}

.map__pin-go {
  padding: 0 var(--space-3);
  border-color: var(--red) !important;
  background: var(--red) !important;
  color: var(--on-red) !important;
}

.map__pin-cancel {
  width: 36px;
}

.map__pin-cancel path {
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}

.map__controls {
  position: absolute;
  top: var(--space-3);
  right: var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.map__zoom {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 1px solid rgba(30, 40, 48, 0.2);
  border-radius: var(--radius);
  background: rgba(255, 253, 248, 0.92);
  color: #1e2830;
  box-shadow: 0 2px 8px rgba(30, 40, 48, 0.15);
  cursor: pointer;
  touch-action: manipulation;
  transition: transform var(--fast) ease;
}

.map__zoom:active {
  transform: scale(0.94);
}

.map__zoom svg {
  width: var(--icon);
  height: var(--icon);
}

@media (pointer: coarse) {
  .map__zoom {
    width: var(--target);
    height: var(--target);
  }
}

.map__me path {
  fill: #1e2830;
  stroke: none;
}

.map__scale {
  position: absolute;
  right: var(--space-3);
  bottom: var(--space-3);
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--space-1);
  color: var(--map-ink);
  font-size: var(--text-xs);
  font-weight: 600;
  text-shadow: 0 0 3px var(--map-halo);
  pointer-events: none;
}

.map__scale-bar {
  display: block;
  height: 5px;
  border: 1.5px solid var(--map-ink);
  border-top: 0;
}

.map__legend {
  position: absolute;
  bottom: var(--space-3);
  left: var(--space-3);
  max-width: calc(100% - 150px);
  padding: var(--space-2) var(--space-3);
  border: 1px solid rgba(30, 40, 48, 0.16);
  border-radius: var(--radius);
  background: rgba(255, 253, 248, 0.9);
  color: var(--map-ink);
  font-size: var(--text-xs);
  box-shadow: 0 2px 8px rgba(30, 40, 48, 0.12);
}

.map__legend summary {
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  cursor: pointer;
}

.map__legend ul {
  display: grid;
  grid-template-columns: repeat(2, auto);
  gap: var(--space-1) var(--space-4);
  margin: var(--space-2) 0 0;
  padding: 0;
  list-style: none;
}

.map__legend li {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  white-space: nowrap;
}

.map__legend svg {
  width: 28px;
  height: 12px;
  overflow: visible;
}

.key__rail {
  stroke: var(--red);
  stroke-width: 4;
  stroke-linecap: round;
}

.key__tunnel {
  stroke: var(--red);
  stroke-width: 2;
  stroke-dasharray: 5 3;
  opacity: 0.8;
}

.key__train {
  fill: var(--red);
  stroke: #fffdf8;
  stroke-width: 1.5;
}

.key__you {
  fill: #1e2830;
}

.key__spot {
  fill: #fffdf8;
  stroke: var(--red);
  stroke-width: 1.6;
}

.key__spot--taken {
  fill: var(--red);
}

.key__cable {
  stroke: #2b2b2b;
  stroke-width: 1;
}
</style>
