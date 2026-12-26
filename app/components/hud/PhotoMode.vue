<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { state } from '~/engine/api/state'
import { ENGINE_COMMAND } from '~/data/hud'
import { controlDevice, say } from '~/data/controls'
import { BRAND } from '~/data/brand'
import { PHOTO_FOV_MAX, PHOTO_FOV_MIN } from '~/engine/photo/camera'
import { APERTURES, apertureLabel, FOCUS_STEPS, focusAtStep, focusLabel, stepOfFocus } from '~/engine/photo/depth-of-field'
import { applyMatrix, drawFrame, frameOpening, FILTER_LABELS, filterMatrix, FRAME_LABELS, PHOTO_FILTERS, PHOTO_FRAMES, POSTER_FONT_FAMILY, vignetteCss, type PhotoFilter, type PhotoFrame } from '~/engine/photo/look'
import { measurePalette } from '~/engine/photo/measure'
import type { Rgb } from '~/engine/photo/palette'

// The engine draws the filter's colours; the vignette and frame are drawn here with the
// capture's numbers, so the preview is the photo. Reading the canvas back for the poster
// inks waits for the GPU, so it runs only after the view settles.
const send = inject(ENGINE_COMMAND)!
const frameCanvas = ref<HTMLCanvasElement | null>(null)
const hintOn = ref(true)
let hintTimer: ReturnType<typeof setTimeout> | null = null

/** A 35 mm camera's frame is 24 mm high, so a focal length names the lens the way a photographer would. */
const HALF_FRAME_MM = 12
const focal = (fov: number) => HALF_FRAME_MM / Math.tan((fov * Math.PI) / 360)
const fovOf = (mm: number) => (Math.atan(HALF_FRAME_MM / mm) * 360) / Math.PI
const FOCAL_MIN = Math.ceil(focal(PHOTO_FOV_MAX))
const FOCAL_MAX = Math.floor(focal(PHOTO_FOV_MIN))
const focalNow = computed(() => Math.round(focal(state.photoFov)))

const place = computed(() => state.photoPlace)
const ready = computed(() => state.spotNear !== '' && state.spotAligned && state.spotNeed === '')
const intensityNow = computed(() => Math.round(state.photoIntensity * 100))
const focusStep = computed(() => stepOfFocus(state.photoFocus))
const focusNow = computed(() => focusLabel(state.photoFocus))
const apertureStep = computed(() => {
  let best = 0
  for (let k = 1; k < APERTURES.length; k++) if (Math.abs(APERTURES[k]! - state.photoAperture) < Math.abs(APERTURES[best]! - state.photoAperture)) best = k
  return best
})
const status = computed(() => {
  if (ready.value) return `Postcard: ${state.spotNear}`
  if (state.photoFilter === 'poster') return 'The 1920s look is painted when you take the photo.'
  if (!hintOn.value) return ''
  return say(
    controlDevice(state.input, state.padFamily),
    'Drag to look, click to focus. W A S D move, wheel zooms. Esc leaves.',
    'Drag to look, tap to focus. Two fingers move and zoom.',
    (b) => `Left stick looks, right stick moves, ${b('l2')} and ${b('r2')} zoom. ${b('south')} takes it, ${b('east')} leaves.`,
  )
})

function chooseFrame(frame: PhotoFrame) {
  send({ name: 'photoLook', frame })
}

function chooseFilter(filter: PhotoFilter) {
  send({ name: 'photoLook', filter })
}

function zoom(event: Event) {
  send({ name: 'photoLook', fov: fovOf(Number((event.target as HTMLInputElement).value)) })
}

function intensity(event: Event) {
  send({ name: 'photoLook', intensity: Number((event.target as HTMLInputElement).value) / 100 })
}

function focus(event: Event) {
  send({ name: 'photoLook', focus: focusAtStep(Number((event.target as HTMLInputElement).value)) })
}

function aperture(event: Event) {
  send({ name: 'photoLook', aperture: APERTURES[Number((event.target as HTMLInputElement).value)] })
}

const palette = ref<Rgb[]>([])
let paletteTimer: ReturnType<typeof setTimeout> | null = null
function measureSoon(delay = 50) {
  if (paletteTimer) clearTimeout(paletteTimer)
  paletteTimer = state.photoFrame === 'poster' ? setTimeout(measure, delay) : null
}
function measure() {
  paletteTimer = null
  if (state.photoFrame !== 'poster') return
  // The canvas keeps a frame only until it is shown, so the engine hands it over in the frame.
  send({ name: 'readFrame', read: paint })
}
function paint(canvas: HTMLCanvasElement) {
  if (state.photoFrame !== 'poster') return
  palette.value = measurePalette(canvas)
  redraw()
}

const SWATCH: [string, number][] = [['#4f8fd8', 35], ['#f2f4f7', 45], ['#8fb35a', 75], ['#d9a441', 100]]
/** A small sky, snow, meadow and field, in each filter's colours at the chosen strength. */
function swatch(filter: PhotoFilter): string {
  const bytes = new Uint8ClampedArray(SWATCH.flatMap(([hex]) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(255)))
  applyMatrix(bytes, filterMatrix(filter, state.photoIntensity))
  const stops = SWATCH.map(([, end], k) => `rgb(${bytes[k * 4]}, ${bytes[k * 4 + 1]}, ${bytes[k * 4 + 2]}) ${k === 0 ? 0 : SWATCH[k - 1]![1]}% ${end}%`)
  return `linear-gradient(160deg, ${stops.join(', ')})`
}

function leave() {
  send({ name: 'photoMode', on: false })
}

/** Pixels the bar rises to sit on the photo, clear of the frame's bottom band and its caption. */
const barLift = ref(0)

function redraw() {
  const canvas = frameCanvas.value
  if (!canvas) return
  const opening = frameOpening(state.photoFrame, canvas.clientWidth, canvas.clientHeight)
  barLift.value = canvas.clientHeight - opening.y - opening.height
  const ratio = Math.min(devicePixelRatio || 1, 2)
  const width = Math.round(canvas.clientWidth * ratio)
  const height = Math.round(canvas.clientHeight * ratio)
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, width, height)
  drawFrame(ctx, width, height, { frame: state.photoFrame, filter: state.photoFilter, intensity: state.photoIntensity, title: BRAND.name, place: place.value, palette: palette.value })
}

send({ name: 'photoLook', title: BRAND.name })
watch(place, redraw)
watch(() => state.photoFrame, () => (state.photoFrame === 'poster' ? measureSoon() : redraw()))
watch(() => [state.photoFilter, state.photoIntensity], () => measureSoon())
watch(() => state.photoView, () => measureSoon(400))

function loadPosterFont() {
  if (typeof FontFace !== 'function' || [...document.fonts].some((f) => f.family === POSTER_FONT_FAMILY)) return
  const face = new FontFace(POSTER_FONT_FAMILY, `url(${useRuntimeConfig().app.baseURL}fonts/oswald-bold.woff)`, { weight: '700' })
  document.fonts.add(face)
  face.load().then(redraw, () => {})
}

onMounted(() => {
  loadPosterFont()
  measureSoon()
  redraw()
  addEventListener('resize', redraw)
  document.fonts?.ready.then(redraw).catch(() => {})
  hintTimer = setTimeout(() => (hintOn.value = false), 7000)
})

onBeforeUnmount(() => {
  removeEventListener('resize', redraw)
  if (hintTimer) clearTimeout(hintTimer)
  if (paletteTimer) clearTimeout(paletteTimer)
})

const ICONS = {
  close: 'M6 6l12 12M18 6L6 18',
  zoom: 'M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13 M15.2 15.2L20 20 M10.5 7.5v6 M7.5 10.5h6',
  intensity: 'M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16 M12 4v16 M12 8h4.5 M12 12h6 M12 16h4.5',
  focus: 'M4 8V4h4 M16 4h4v4 M20 16v4h-4 M8 20H4v-4 M12 10a2 2 0 1 0 0 4a2 2 0 1 0 0-4',
  aperture: 'M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16 M9.5 4.4L14 12 M19.6 9.5L12 12 M17.5 18L12 12 M7.5 18.6L12 12 M4.4 9.5L12 12',
}
</script>

<template>
  <div class="photo-mode">
    <div class="photo-mode__vignette" data-hud-decor :style="{ background: vignetteCss(state.photoFilter, state.photoIntensity) }" />
    <canvas ref="frameCanvas" class="photo-mode__frame" data-hud-decor />

    <p v-if="status" class="photo-mode__status hud-surface" :class="{ 'photo-mode__status--ready': ready }" role="status"><HudControlText :text="status" /></p>
    <button type="button" class="photo-mode__done hud-surface" aria-label="Leave photo mode" title="Leave photo mode (Esc or O)" @click="leave">
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path :d="ICONS.close" /></svg>
      Done
    </button>

    <div class="photobar hud-surface" role="toolbar" aria-label="Photo mode" :style="{ '--bar-lift': `${barLift}px` }">
      <div class="photobar__group photobar__frames" role="radiogroup" aria-label="Frame">
        <button
          v-for="f in PHOTO_FRAMES"
          :key="f"
          type="button"
          role="radio"
          class="photobar__chip"
          :class="{ 'photobar__chip--on': state.photoFrame === f }"
          :aria-checked="state.photoFrame === f"
          @click="chooseFrame(f)"
        >
          {{ FRAME_LABELS[f] }}
        </button>
      </div>
      <div class="photobar__group photobar__filters" role="radiogroup" aria-label="Filter">
        <button
          v-for="f in PHOTO_FILTERS"
          :key="f"
          type="button"
          role="radio"
          class="photobar__chip"
          :class="{ 'photobar__chip--on': state.photoFilter === f }"
          :aria-checked="state.photoFilter === f"
          @click="chooseFilter(f)"
        >
          <span class="photobar__swatch" :style="{ background: swatch(f) }" aria-hidden="true" />
          {{ FILTER_LABELS[f] }}
        </button>
      </div>
      <label class="photobar__slider photobar__zoom" title="Zoom (wheel, or minus and plus)">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path :d="ICONS.zoom" /></svg>
        <span class="sr-only">Zoom, focal length in millimetres</span>
        <input type="range" :min="FOCAL_MIN" :max="FOCAL_MAX" step="1" :value="focalNow" @input="zoom">
        <output class="photobar__value">{{ focalNow }} mm</output>
      </label>
      <label class="photobar__slider photobar__intensity" title="Filter strength">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path :d="ICONS.intensity" /></svg>
        <span class="sr-only">Filter strength, percent</span>
        <input type="range" min="0" max="100" step="1" :value="intensityNow" :disabled="state.photoFilter === 'none'" @input="intensity">
        <output class="photobar__value">{{ intensityNow }}%</output>
      </label>
      <label class="photobar__slider photobar__focus" title="Focus distance (click or tap the view to focus there)">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path :d="ICONS.focus" /></svg>
        <span class="sr-only">Focus distance</span>
        <input type="range" min="0" :max="FOCUS_STEPS" step="1" :value="focusStep" :aria-valuetext="focusNow" @input="focus">
        <output class="photobar__value">{{ focusNow }}</output>
      </label>
      <label class="photobar__slider photobar__aperture" title="Aperture: a wider opening blurs more">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path :d="ICONS.aperture" /></svg>
        <span class="sr-only">Aperture</span>
        <input type="range" min="0" :max="APERTURES.length - 1" step="1" :value="apertureStep" :aria-valuetext="apertureLabel(APERTURES[apertureStep]!)" @input="aperture">
        <output class="photobar__value">{{ apertureLabel(APERTURES[apertureStep]!) }}</output>
      </label>
      <button
        type="button"
        class="photobar__shutter"
        :class="{ 'photobar__shutter--ready': ready }"
        aria-label="Take the photo"
        title="Take the photo (P)"
        @click="send({ name: 'photo' })"
      >
        <span class="photobar__shutter-dot" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.photo-mode {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.photo-mode > * {
  pointer-events: auto;
}

/* Drawn over the scene; the canvas under them still takes the drags. */
.photo-mode__vignette,
.photo-mode__frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none !important;
}

.photo-mode__status {
  position: absolute;
  top: calc(var(--edge) + env(safe-area-inset-top));
  left: calc(var(--edge) + env(safe-area-inset-left));
  max-width: calc(100vw - 150px - env(safe-area-inset-left) - env(safe-area-inset-right));
  margin: 0;
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius-pill);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: var(--leading);
  pointer-events: none !important;
}

.photo-mode__status--ready {
  border-color: var(--red);
  background: var(--red);
  color: var(--on-red);
  text-shadow: none;
}

/* Inside the widest frame border (4 % of the shorter side), clear of the stamp, the poster band and the toolbar. */
.photo-mode__done {
  position: absolute;
  top: 50%;
  right: calc(4vmin + var(--space-2) + env(safe-area-inset-right));
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--target-lg);
  padding: 0 var(--space-4) 0 var(--space-3);
  border-radius: var(--radius-pill);
  font: inherit;
  font-size: var(--text-md);
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
  transition: scale var(--duration-quick) var(--ease-smooth-out);
}

.photo-mode__done:active {
  background: var(--hud-panel-strong);
  scale: 0.96;
}

.photo-mode__done svg,
.photobar__slider svg {
  width: var(--icon);
  height: var(--icon);
  fill: none;
  stroke: currentColor;
  stroke-width: var(--icon-stroke);
  stroke-linecap: round;
  stroke-linejoin: round;
  flex: none;
}

.photobar {
  position: absolute;
  left: 50%;
  bottom: calc(var(--edge) + var(--bar-lift, 0px) + env(safe-area-inset-bottom));
  transform: translateX(-50%);
  display: grid;
  grid-template-columns: auto auto 64px;
  grid-template-areas:
    'frames filters shutter'
    'zoom intensity shutter'
    'focus aperture shutter';
  align-items: center;
  gap: var(--space-2) var(--space-4);
  width: max-content;
  max-width: calc(100vw - 2 * var(--edge) - env(safe-area-inset-left) - env(safe-area-inset-right));
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-lg);
  animation: photobar-in var(--duration-fast) var(--ease-smooth-out);
}

@keyframes photobar-in {
  from {
    opacity: 0;
    translate: 0 var(--distance-base);
  }
}

@media (max-width: 640px) {
  .photobar {
    grid-template-columns: 1fr 1fr 64px;
    grid-template-areas:
      'frames frames shutter'
      'filters filters filters'
      'zoom intensity intensity'
      'focus aperture aperture';
    gap: var(--space-2);
    width: calc(100vw - 2 * var(--edge) - env(safe-area-inset-left) - env(safe-area-inset-right));
    padding: var(--space-2);
  }

  .photobar__intensity,
  .photobar__aperture {
    grid-column: 2 / 4;
  }
}

/* A short screen keeps the bar to two rows, clear of Done: the four sliders go narrow, side by side. */
@media (min-width: 761px) and (max-height: 520px) {
  .photobar {
    grid-template-columns: repeat(4, auto) 64px;
    grid-template-areas:
      'frames frames filters filters shutter'
      'zoom intensity focus aperture shutter';
  }

  .photobar__slider input {
    width: 64px;
    min-width: 48px;
  }
}

@media (min-width: 641px) and (max-width: 760px) and (max-height: 520px) {
  .photobar {
    grid-template-columns: auto minmax(0, 1fr) minmax(0, 1fr) 64px;
    grid-template-areas:
      'frames zoom focus shutter'
      'filters intensity aperture shutter';
    gap: var(--space-2);
  }

  .photobar__slider svg {
    display: none;
  }

  .photobar__slider input {
    width: auto;
    min-width: 40px;
  }
}

.photobar__frames {
  grid-area: frames;
}

.photobar__filters {
  grid-area: filters;
}

.photobar__zoom {
  grid-area: zoom;
}

.photobar__intensity {
  grid-area: intensity;
}

.photobar__focus {
  grid-area: focus;
}

.photobar__aperture {
  grid-area: aperture;
}

.photobar__group {
  display: flex;
  gap: 2px;
  min-width: 0;
  padding: 3px;
  border-radius: var(--radius-pill);
  background: var(--hud-raised);
}

.photobar__chip {
  display: inline-flex;
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-height: 40px;
  padding: 0 var(--space-3);
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--hud-dim);
  font: inherit;
  font-size: var(--text-sm);
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  touch-action: manipulation;
  transition:
    background-color var(--duration-quick) ease-out,
    color var(--duration-quick) ease-out,
    transform var(--duration-quick) var(--ease-smooth-out);
}

.photobar__chip:active {
  transform: scale(0.96);
}

@media (hover: hover) {
  .photobar__chip:hover {
    color: var(--hud-text);
  }
}

.photobar__chip--on,
.photobar__chip--on:hover {
  background: var(--hud-selected);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
  color: var(--hud-text);
}

.photobar__swatch {
  flex: none;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.25);
}

.photobar__slider {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  min-height: 40px;
  color: var(--hud-dim);
}

.photobar__slider input {
  flex: 1 1 auto;
  min-width: 60px;
  width: 150px;
  accent-color: var(--red);
}

.photobar__value {
  flex: none;
  min-width: 44px;
  color: var(--hud-text);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  text-align: right;
}

.photobar__shutter {
  grid-area: shutter;
  justify-self: center;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 60px;
  height: 60px;
  padding: 0;
  border: 3px solid var(--hud-text);
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
  touch-action: manipulation;
}

.photobar__shutter-dot {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: var(--red);
  transition: transform 0.1s ease;
}

.photobar__shutter:active .photobar__shutter-dot {
  transform: scale(0.88);
}

.photobar__shutter--ready {
  border-color: var(--red);
  box-shadow: 0 0 0 4px rgba(200, 16, 46, 0.35);
}

@media (max-width: 440px), (max-height: 520px) {
  .photobar__chip {
    padding: 0 var(--space-2);
  }

  .photobar__swatch {
    display: none;
  }
}

@media (pointer: coarse) {
  .photobar__chip,
  .photobar__slider {
    min-height: 44px;
  }
}
</style>
