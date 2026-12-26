<script setup lang="ts">
import { computed, inject, nextTick, ref, watch } from 'vue'
import { CAMERA_NAMES, SEASONS, state, type CameraName, type QualityLevel, type Season, type Weather } from '~/engine/api/state'
import { CAMERA_LABELS, ENGINE_COMMAND, HUD_UI } from '~/data/hud'
import { writeSeason, writeTipsOn, writeUltra } from '~/data/tips'
import { writeCaptionsOn } from '~/data/captions'
import { writePeaksOn } from '~/data/peaks'
import { writeWindFxOn } from '~/data/wind-fx'
import { writeMouseCapture } from '~/data/pointerLock'
import { controlDevice, say } from '~/data/controls'
import { HUD_ICONS } from '~/data/icons'
import { BRAND } from '~/data/brand'
import { dragToDismiss } from '~/data/sheetDrag'

const send = inject(ENGINE_COMMAND)!
const ui = inject(HUD_UI)!
// A touch screen has no H key to bring a hidden HUD back, and opens this panel as a sheet.
const touch = matchMedia('(pointer: coarse)').matches

type Tab = 'world' | 'view' | 'settings' | 'about'
const TABS = [
  { id: 'world', label: 'World' },
  { id: 'view', label: 'View' },
  { id: 'settings', label: 'Settings' },
  { id: 'about', label: 'About' },
] as const
const tab = ref<Tab>('world')
const body = ref<HTMLElement | null>(null)
const morphing = ref(false)
/** 1 when the new page comes from the right, -1 from the left. */
const direction = ref(1)
let morphTimer: ReturnType<typeof setTimeout> | null = null

function pickTab(id: string) {
  const to = id as Tab
  if (to === tab.value) return
  direction.value = TABS.findIndex((t) => t.id === to) > TABS.findIndex((t) => t.id === tab.value) ? 1 : -1
  tab.value = to
}

watch(tab, async () => {
  const el = body.value
  if (!el) return
  const from = el.offsetHeight
  await nextTick()
  el.scrollTop = 0
  const to = el.offsetHeight
  if (Math.abs(from - to) < 1) return
  morphing.value = true
  el.style.height = `${from}px`
  void el.offsetHeight
  el.style.height = `${to}px`
  if (morphTimer) clearTimeout(morphTimer)
  morphTimer = setTimeout(() => {
    el.style.height = ''
    morphing.value = false
  }, 300)
})

watch(ui.menuOpen, (open) => {
  if (!open && document.getElementById('hud-menu')?.contains(document.activeElement)) document.querySelector<HTMLElement>('.dock__menu')?.focus({ preventScroll: true })
})

function close() {
  ui.menuOpen.value = false
}

function dragSheet(event: PointerEvent) {
  const sheet = document.getElementById('hud-menu')
  if (touch && sheet) dragToDismiss(event, sheet, close)
}

const weathers: Weather[] = ['clear', 'fog', 'overcast', 'rain', 'snow', 'storm']
// Local, because `state.weather` changes only half way through the blend
// and a thumb bound to it would jump back until then.
const weatherIndex = ref(weathers.indexOf(state.weather))
watch(
  () => state.weather,
  (weather) => (weatherIndex.value = weathers.indexOf(weather)),
)
const weatherPicked = computed(() => weathers[weatherIndex.value]!)
// Past 1 in the hour before dawn, while the night light turns back to dawn.
const dial = computed(() => Math.min(state.dayTime, 1))
const timeFill = computed(() => `${dial.value * 100}%`)
const clock = computed(() => {
  const minutes = Math.floor(state.clockHour * 60) % 1440
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
})
const timeNote = computed(() => `${clock.value}, ${state.time === 'golden' ? 'golden hour' : state.time}`)
const weatherFill = computed(() => `${(weatherIndex.value / (weathers.length - 1)) * 100}%`)
const seasonOptions = SEASONS.map((season) => ({ id: season, label: season[0]!.toUpperCase() + season.slice(1) }))

function setTime(event: Event) {
  send({ name: 'time', value: Number((event.target as HTMLInputElement).value) })
}

function setWeather(event: Event) {
  weatherIndex.value = Number((event.target as HTMLInputElement).value)
  send({ name: 'weather', weather: weatherPicked.value })
}

function setSeason(season: string) {
  send({ name: 'season', season: season as Season })
  writeSeason(season as Season)
}

const SKY_ICONS = {
  sun: 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8 M12 2.5v2 M12 19.5v2 M2.5 12h2 M19.5 12h2 M5.3 5.3l1.4 1.4 M17.3 17.3l1.4 1.4 M5.3 18.7l1.4-1.4 M17.3 6.7l1.4-1.4',
  moon: 'M19.5 14.5A7.5 7.5 0 1 1 9.5 4.5a6 6 0 0 0 10 10z',
  storm: 'M7 14.5h10a3.5 3.5 0 0 0 .3-7A5.5 5.5 0 0 0 6.6 8.6 3 3 0 0 0 7 14.5z M12.5 16l-2 3h3l-2 3',
}

type HudStyle = 'minimal' | 'pilot' | 'hidden'
const styles: { id: HudStyle; label: string }[] = [
  { id: 'minimal', label: 'Minimal' },
  { id: 'pilot', label: 'Pilot' },
  { id: 'hidden', label: 'Hidden' },
]
const hudStyle = computed<HudStyle>(() => (!ui.hudVisible.value ? 'hidden' : ui.pilotView.value ? 'pilot' : 'minimal'))

function setStyle(style: HudStyle) {
  ui.pilotView.value = style === 'pilot'
  ui.hudVisible.value = style !== 'hidden'
  if (style === 'hidden') ui.menuOpen.value = false
}

type CameraPick = 'eagle' | CameraName

const CAMERA_ICONS: Record<CameraPick, string> = {
  eagle: HUD_ICONS.eagle,
  fly: 'M3 11.5l18-7.5-7.5 18-2.3-8.2z M11.2 13.8L21 4',
  drive: 'M4 14l2-5h12l2 5v4h-2v-1H6v1H4v-4z M6.5 14a1 1 0 100-2 1 1 0 000 2z M17.5 14a1 1 0 100-2 1 1 0 000 2z',
  train: 'M7 5h10v10H7z M7 11h10 M9 15l-2 3 M15 15l2 3 M2.5 20.5h19',
  ride: 'M6 4h12v11H6z M6 11h12 M8.5 18.5l-1.5 2 M15.5 18.5l1.5 2 M9 15v3 M15 15v3',
  cinematic: 'M4 9h16v10H4z M4 9l2.5-4.5h13L20 9 M8 4.5L10 9 M13 4.5L15 9',
}
const rideBlocked = computed(() => !state.rideInRange && state.camera !== 'ride')
const cameraOptions = computed<{ id: CameraPick; label: string; icon: string; disabled: boolean }[]>(() => [
  { id: 'eagle', label: 'Eagle', icon: CAMERA_ICONS.eagle, disabled: false },
  ...CAMERA_NAMES.map((name) => ({ id: name, label: CAMERA_LABELS[name]!, icon: CAMERA_ICONS[name], disabled: name === 'ride' && rideBlocked.value })),
])
const selectedCamera = computed<CameraPick>(() => (state.camera === 'fly' && state.eagle ? 'eagle' : state.camera))

function pickCamera(id: CameraPick) {
  if (id === 'eagle') send({ name: 'eagle', on: true })
  else send({ name: 'camera', camera: id })
}

const viewNote = computed(() => {
  const eagleKey = say(controlDevice(state.input, state.padFamily), 'B switches Eagle and Flight.', 'Open Menu to switch Eagle and Flight.', (b) => `${b('r3')} switches Eagle and Flight.`)
  if (rideBlocked.value) return `Ride needs a train or cable car within 150 m. ${eagleKey}`
  return say(
    controlDevice(state.input, state.padFamily),
    'B switches Eagle and Flight, C cycles cameras, H cycles HUD styles.',
    'Two-finger tap for the next camera.',
    (b) => `${b('r3')} switches Eagle and Flight, ${b('l1')} cycles the cameras.`,
  )
})

function toggleCaptions() {
  ui.captionsOn.value = !ui.captionsOn.value
  writeCaptionsOn(ui.captionsOn.value)
}

function togglePeaks() {
  ui.peaksOn.value = !ui.peaksOn.value
  writePeaksOn(ui.peaksOn.value)
}

function toggleWind() {
  writeWindFxOn(!state.windFx)
  send({ name: 'windFx', on: !state.windFx })
}

const levels: QualityLevel[] = ['low', 'medium', 'high']
const qualityOptions = computed(() => [
  ...levels.map((level) => ({ id: level, label: level[0]!.toUpperCase() + level.slice(1) })),
  ...(state.ultraAvailable ? [{ id: 'ultra', label: 'Ultra' }] : []),
  // Last, so the fixed levels keep their places.
  { id: 'auto', label: 'Auto' },
])
const qualityPicked = computed(() => (state.qualityAuto ? 'auto' : state.ultra ? 'ultra' : state.quality))
const qualityNote = computed(() => (state.qualityAuto ? `auto, ${state.quality}` : state.ultra ? 'ultra' : state.quality))
const performanceNote = computed(
  () =>
    `${state.fps} fps, scale ${state.renderScale.toFixed(2)}, ${state.tier === 'ultra' ? 'ultra' : state.quality}` +
    (!state.tier && state.detailLevel !== state.quality ? `, ${state.detailLevel} detail` : '') +
    (state.msaaSamples > 0 ? `, ${state.msaaSamples}x AA` : ''),
)
const advancedOpen = ref(false)

function saveUltra() {
  writeUltra({ on: state.ultra, parts: { shadows: state.ultraShadows, ao: state.ultraAO, tone: state.ultraTone } })
}

function pickQuality(level: string) {
  send({ name: 'quality', level: level as QualityLevel | 'auto' | 'ultra' })
  saveUltra()
}

const effectsFill = computed(() => `${state.soundVolume * 100}%`)
const musicFill = computed(() => `${state.musicVolume * 100}%`)
const percent = (value: number) => `${Math.round(value * 100)} %`

function setEffects(event: Event) {
  send({ name: 'sound', volume: Number((event.target as HTMLInputElement).value) })
}

function setMusic(event: Event) {
  send({ name: 'sound', musicVolume: Number((event.target as HTMLInputElement).value) })
}

function toggleMouseCapture() {
  ui.mouseCapture.value = !ui.mouseCapture.value
  writeMouseCapture(ui.mouseCapture.value)
}

function toggleTips() {
  ui.tipsOn.value = !ui.tipsOn.value
  writeTipsOn(ui.tipsOn.value)
}

const helpNote = computed(() => say(controlDevice(state.input, state.padFamily), 'Eagle, race and drone keys. Press ? any time.', 'Eagle, race and drone.', () => 'Eagle, race and drone buttons.'))

function showControls() {
  ui.menuOpen.value = false
  ui.hintOpen.value = true
  ui.hintSerial.value++
}

function replayIntro() {
  ui.menuOpen.value = false
  ui.hintOpen.value = false
  ui.promptsRestart.value++
  send({ name: 'intro', on: true })
}

function backToSheet() {
  ui.menuOpen.value = false
  ui.sheetOpen.value = true
}
</script>

<template>
  <!-- Closed on load, so a screenshot is not covered by it. -->
  <div v-if="touch && ui.menuOpen.value" class="menu__scrim" @click="ui.menuOpen.value = false" />
  <Transition name="menu">
    <div v-show="ui.menuOpen.value" id="hud-menu" class="menu hud-surface" role="dialog" aria-label="Menu">
      <header class="menu__top" @pointerdown="dragSheet">
        <template v-if="touch">
          <button type="button" class="hud-round" aria-label="Back to the menu" @click="backToSheet">
            <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.back" /></svg>
          </button>
          <span class="menu__grip" aria-hidden="true" />
        </template>
        <HudSegmented v-else class="menu__tabs" :options="TABS" :selected="tab" label="Menu pages" tabs id-prefix="menu-tab" @pick="pickTab" />
        <button type="button" class="hud-round" :aria-label="touch ? 'Close the settings' : 'Close the menu'" @click="close">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.close" /></svg>
        </button>
      </header>
      <HudSegmented v-if="touch" class="menu__tabs menu__tabs--sheet" :options="TABS" :selected="tab" label="Menu pages" tabs id-prefix="menu-tab" @pick="pickTab" />

      <div ref="body" class="menu__body" :class="{ 'menu__body--morph': morphing }" :style="{ '--dir': direction }">
        <Transition name="page">
          <div v-show="tab === 'world'" id="menu-tab-panel-world" class="menu__page" role="tabpanel" aria-labelledby="menu-tab-world">
            <section class="menu__section">
              <h3 class="menu__head hud-label">Time and weather</h3>
              <div class="menu__group">
                <label class="menu__slider">
                  <span class="menu__line"><span class="menu__label">Time of day</span><span class="menu__value menu__value--plain">{{ timeNote }}</span></span>
                  <span class="menu__track">
                    <svg class="hud-icon menu__end" viewBox="0 0 24 24" aria-hidden="true"><path :d="SKY_ICONS.sun" /></svg>
                    <input type="range" min="0" max="1" step="0.005" :value="dial" :style="{ '--fill': timeFill }" aria-label="Time of day, dawn to night" @input="setTime">
                    <svg class="hud-icon menu__end" viewBox="0 0 24 24" aria-hidden="true"><path :d="SKY_ICONS.moon" /></svg>
                  </span>
                </label>
                <label class="menu__slider">
                  <span class="menu__line"><span class="menu__label">Weather</span><span class="menu__value">{{ weatherPicked }}</span></span>
                  <span class="menu__track">
                    <svg class="hud-icon menu__end" viewBox="0 0 24 24" aria-hidden="true"><path :d="SKY_ICONS.sun" /></svg>
                    <input
                      type="range"
                      min="0"
                      :max="weathers.length - 1"
                      step="1"
                      :value="weatherIndex"
                      :style="{ '--fill': weatherFill }"
                      :aria-valuetext="weatherPicked"
                      aria-label="Weather"
                      @input="setWeather"
                    >
                    <svg class="hud-icon menu__end" viewBox="0 0 24 24" aria-hidden="true"><path :d="SKY_ICONS.storm" /></svg>
                  </span>
                </label>
                <div class="menu__row">
                  <span class="menu__label">Season</span>
                  <HudSegmented class="menu__control" :options="seasonOptions" :selected="state.season" label="Season" @pick="setSeason" />
                </div>
              </div>
            </section>
            <section class="menu__section">
              <h3 class="menu__head hud-label">Living world</h3>
              <div class="menu__group">
                <HudMenuSwitch :on="state.timeFlowing" label="Time flows" @toggle="send({ name: 'timeFlow', on: !state.timeFlowing })" />
                <HudMenuSwitch :on="state.weatherChanging" label="Weather changes" @toggle="send({ name: 'weatherChange', on: !state.weatherChanging })" />
                <HudMenuSwitch class="menu__live" :on="state.liveOn" label="Live Bernina" @toggle="send({ name: 'live', on: !state.liveOn })" />
                <p class="menu__note" aria-live="polite">
                  {{ state.liveOn ? state.liveStatus : 'Live Bernina follows the real time and weather at Ospizio Bernina.' }}
                </p>
              </div>
            </section>
          </div>
        </Transition>

        <Transition name="page">
          <div v-show="tab === 'view'" id="menu-tab-panel-view" class="menu__page view" role="tabpanel" aria-labelledby="menu-tab-view">
            <section class="menu__section">
              <h3 class="menu__head hud-label">HUD style</h3>
              <div class="menu__group menu__group--pad view__styles" role="radiogroup" aria-label="HUD style">
                <button
                  v-for="style in styles"
                  :key="style.id"
                  type="button"
                  role="radio"
                  class="view__tile"
                  :class="{ 'view__tile--on': hudStyle === style.id }"
                  :aria-checked="hudStyle === style.id"
                  :disabled="style.id === 'hidden' && touch"
                  @click="setStyle(style.id)"
                >
                  <svg class="view__sketch" viewBox="0 0 64 36" aria-hidden="true">
                    <rect width="64" height="36" rx="3" class="view__sky" />
                    <path d="M0 28l12-9 8 5 12-12 10 9 8-4 14 9v10H0z" class="view__ridge" />
                    <template v-if="style.id !== 'hidden'">
                      <rect x="3" y="3" width="15" height="9" rx="1.5" class="view__plate" />
                      <rect x="56" y="3" width="5" height="5" rx="1" class="view__plate" />
                      <rect x="56" y="10" width="5" height="5" rx="1" class="view__plate" />
                    </template>
                    <template v-if="style.id === 'pilot'">
                      <rect x="22" y="3" width="20" height="4" rx="1" class="view__plate" />
                      <path d="M18 20h10 M36 20h10 M30 20h4" class="view__line" />
                    </template>
                  </svg>
                  <span class="view__name">{{ style.label }}</span>
                </button>
              </div>
            </section>
            <section class="menu__section">
              <h3 class="menu__head hud-label">Camera</h3>
              <div class="menu__group menu__group--pad">
                <div class="view__cameras" role="radiogroup" aria-label="Camera">
                  <button
                    v-for="option in cameraOptions"
                    :key="option.id"
                    type="button"
                    role="radio"
                    class="view__cam"
                    :class="{ 'view__cam--on': selectedCamera === option.id }"
                    :aria-checked="selectedCamera === option.id"
                    :disabled="option.disabled"
                    @click="pickCamera(option.id)"
                  >
                    <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="option.icon" /></svg>
                    <span class="view__name">{{ option.label }}</span>
                  </button>
                </div>
                <p class="menu__note view__note"><HudControlText :text="viewNote" /></p>
              </div>
            </section>
            <section class="menu__section">
              <h3 class="menu__head hud-label">On screen</h3>
              <div class="menu__group">
                <HudMenuSwitch class="view__captions" :on="ui.captionsOn.value" label="Ride captions" @toggle="toggleCaptions" />
                <HudMenuSwitch class="view__peaks" :on="ui.peaksOn.value" label="Peak names" @toggle="togglePeaks" />
                <HudMenuSwitch class="view__wind" :on="state.windFx" label="Wind curls and speed lines" @toggle="toggleWind" />
              </div>
            </section>
          </div>
        </Transition>

        <Transition name="page">
          <div v-show="tab === 'settings'" id="menu-tab-panel-settings" class="menu__page" role="tabpanel" aria-labelledby="menu-tab-settings">
            <section class="menu__section">
              <h3 class="menu__head hud-label">Quality<span class="menu__aside">{{ qualityNote }}</span></h3>
              <div class="menu__group">
                <div class="menu__pad">
                  <HudSegmented :options="qualityOptions" :selected="qualityPicked" label="Quality" @pick="pickQuality" />
                </div>
              </div>
            </section>
            <section class="menu__section">
              <h3 class="menu__head hud-label">Sound</h3>
              <div class="menu__group menu__sound">
                <HudMenuSwitch :on="!state.soundMuted" label="Sound" @toggle="send({ name: 'sound', muted: !state.soundMuted })" />
                <HudMenuSwitch :on="state.musicOn" label="Music" @toggle="send({ name: 'sound', music: !state.musicOn })" />
                <label class="menu__slider menu__slider--inline">
                  <span class="menu__label">Effects volume</span>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    :value="state.soundVolume"
                    :disabled="state.soundMuted"
                    :style="{ '--fill': effectsFill }"
                    aria-label="Effects volume"
                    @input="setEffects"
                  >
                  <span class="menu__value menu__value--plain">{{ percent(state.soundVolume) }}</span>
                </label>
                <label class="menu__slider menu__slider--inline">
                  <span class="menu__label">Music volume</span>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    :value="state.musicVolume"
                    :disabled="state.soundMuted || !state.musicOn"
                    :style="{ '--fill': musicFill }"
                    aria-label="Music volume"
                    @input="setMusic"
                  >
                  <span class="menu__value menu__value--plain">{{ percent(state.musicVolume) }}</span>
                </label>
              </div>
            </section>
            <section class="menu__section">
              <h3 class="menu__head hud-label">Controls and help</h3>
              <div class="menu__group">
                <HudMenuSwitch
                  v-if="!touch && state.input === 'keyboard'"
                  class="menu__capture"
                  :on="ui.mouseCapture.value"
                  label="Steer with the mouse"
                  note="A click captures the cursor"
                  @toggle="toggleMouseCapture"
                />
                <div class="menu__row">
                  <span class="menu__text"><span class="menu__label">Controls</span><span class="menu__hint">{{ helpNote }}</span></span>
                  <button type="button" class="menu__action" @click="showControls">Show the controls</button>
                </div>
                <HudMenuSwitch :on="ui.tipsOn.value" label="Tips" note="Short hints while you fly" @toggle="toggleTips" />
              </div>
            </section>
            <section class="menu__section">
              <div class="menu__group">
                <button type="button" class="menu__disclose" :aria-expanded="advancedOpen" aria-controls="menu-advanced" @click="advancedOpen = !advancedOpen">
                  <span class="menu__label">Advanced</span>
                  <svg class="menu__chevron" :class="{ 'menu__chevron--open': advancedOpen }" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>
                </button>
                <div id="menu-advanced" class="menu__fold" :class="{ 'menu__fold--open': advancedOpen }">
                  <div class="menu__clip">
                    <!-- The debug overlay opens with a key, so phones read these here. -->
                    <p class="menu__row menu__perf">
                      <span class="menu__label">Performance</span><span class="menu__value menu__value--plain">{{ performanceNote }}</span>
                    </p>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </Transition>

        <Transition name="page">
          <div v-show="tab === 'about'" id="menu-tab-panel-about" class="menu__page" role="tabpanel" aria-labelledby="menu-tab-about">
            <section class="menu__section menu__brand">
              <h3 class="menu__name">{{ BRAND.name }}</h3>
              <p class="menu__tagline">{{ BRAND.tagline }}</p>
            </section>
            <section class="menu__section">
              <div class="menu__group">
                <div class="menu__row">
                  <span class="menu__text"><span class="menu__label">First flight</span><span class="menu__hint">The opening over the Brusio spiral</span></span>
                  <button type="button" class="menu__action" @click="replayIntro">Replay intro</button>
                </div>
              </div>
            </section>
            <section class="menu__section">
              <HudCredits />
            </section>
          </div>
        </Transition>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.menu {
  position: absolute;
  top: 0;
  right: calc(100% + var(--space-2));
  display: flex;
  flex-direction: column;
  width: min(380px, calc(100vw - var(--dock-space) - var(--edge)));
  max-height: calc(100vh - 2 * var(--edge) - env(safe-area-inset-top) - env(safe-area-inset-bottom));
  border-radius: var(--radius-lg);
  background: var(--hud-panel-strong);
  font-size: var(--text-sm);
  line-height: var(--leading);
  pointer-events: auto;
  transform-origin: top right;
}

.menu-enter-active {
  transition:
    opacity var(--duration-fast) var(--ease-smooth-out),
    transform var(--duration-fast) var(--ease-smooth-out),
    filter var(--duration-fast) var(--ease-smooth-out);
}

.menu-leave-active {
  transition:
    opacity var(--duration-quick) var(--ease-smooth-out),
    transform var(--duration-quick) var(--ease-smooth-out);
}

.menu-enter-from {
  opacity: 0;
  transform: translateX(var(--distance-base));
  filter: blur(var(--blur-small));
}

.menu-leave-to {
  opacity: 0;
  transform: translateX(var(--distance-micro));
}

.menu__top {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-3) 0 var(--space-4);
}

.menu__tabs {
  flex: 1;
}

.menu__grip {
  flex: 1;
  align-self: stretch;
  background: linear-gradient(var(--hud-pressed), var(--hud-pressed)) center / 36px 4px no-repeat;
}

.menu__body {
  position: relative;
  flex: 0 1 auto;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  transition: height var(--duration-fast) var(--ease-smooth-out);
}

.menu__body--morph {
  overflow-y: hidden;
}

.menu__page {
  padding: var(--space-4) var(--space-4) var(--space-4);
}

.page-enter-active {
  transition:
    opacity var(--duration-fast) var(--ease-smooth-out),
    transform var(--duration-fast) var(--ease-smooth-out),
    filter var(--duration-fast) var(--ease-smooth-out);
}

.page-leave-active {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  transition:
    opacity var(--duration-quick) var(--ease-smooth-out),
    transform var(--duration-quick) var(--ease-smooth-out);
}

.page-enter-from {
  opacity: 0;
  transform: translateX(calc(var(--dir) * var(--distance-base)));
  filter: blur(var(--blur-small));
}

.page-leave-to {
  opacity: 0;
  transform: translateX(calc(var(--dir) * -1 * var(--distance-base)));
}

.menu__section + .menu__section {
  margin-top: var(--space-5);
}

.menu__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin: 0 0 var(--space-2);
  padding: 0 var(--space-1);
}

.menu__aside {
  font-weight: 400;
  letter-spacing: 0;
  text-transform: none;
  font-variant-numeric: tabular-nums;
}

.menu__group {
  border-radius: var(--radius);
  background: var(--hud-raised);
  overflow: hidden;
}

.menu__group > * + *,
.menu__ultra > * + * {
  border-top: 1px solid var(--hud-hairline);
}

.menu__group--pad {
  padding: var(--space-2);
}

.menu__group--pad > * + * {
  border-top: 0;
}

.menu__pad {
  padding: var(--space-2);
}

.menu__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 40px;
  margin: 0;
  padding: var(--space-2) var(--space-3);
}

.menu__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.menu__label {
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: var(--leading-tight);
}

.menu__hint {
  margin-top: 2px;
  color: var(--hud-dim);
  font-size: var(--text-xs);
  line-height: var(--leading-tight);
}

.menu__control {
  flex: 0 1 216px;
}

.menu__value {
  padding: 0 var(--space-2);
  border-radius: var(--radius-pill);
  background: var(--hud-raised);
  color: var(--hud-text);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 20px;
  white-space: nowrap;
  text-transform: capitalize;
}

.menu__value--plain {
  text-transform: none;
  font-variant-numeric: tabular-nums;
}

.menu__note {
  margin: 0;
  padding: 0 var(--space-3) var(--space-3);
  color: var(--hud-dim);
  font-size: var(--text-xs);
  line-height: var(--leading);
}

.menu__group > .menu__note {
  border-top: 0;
}

.view__note {
  padding: var(--space-2) var(--space-1) 0;
}

.menu__slider {
  display: block;
  padding: var(--space-2) var(--space-3);
}

.menu__line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  min-height: 20px;
}

.menu__track {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.menu__end {
  width: var(--icon-sm);
  height: var(--icon-sm);
  color: var(--hud-dim);
}

.menu__slider--inline {
  display: grid;
  grid-template-columns: 7.5em minmax(0, 1fr) 3.5em;
  align-items: center;
  gap: var(--space-3);
}

.menu__slider--inline .menu__value {
  justify-self: end;
  padding: 0;
  background: none;
  color: var(--hud-dim);
}

.menu__slider input:disabled {
  cursor: default;
  opacity: 0.4;
}

.menu__slider input {
  --fill: 0%;
  flex: 1;
  min-width: 0;
  width: 100%;
  height: 28px;
  margin: 0;
  background: transparent;
  cursor: pointer;
  appearance: none;
  -webkit-appearance: none;
}

.menu__slider input::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 2px;
  background: linear-gradient(to right, var(--red) var(--fill), var(--hud-pressed) var(--fill));
}

.menu__slider input::-moz-range-track {
  height: 4px;
  border-radius: 2px;
  background: var(--hud-pressed);
}

.menu__slider input::-moz-range-progress {
  height: 4px;
  border-radius: 2px;
  background: var(--red);
}

.menu__slider input::-webkit-slider-thumb {
  width: 18px;
  height: 18px;
  margin-top: -7px;
  border: 4px solid var(--red);
  border-radius: 50%;
  background: var(--paper);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
  transition: transform var(--duration-quick) var(--ease-smooth-out);
  -webkit-appearance: none;
}

.menu__slider input:active::-webkit-slider-thumb {
  transform: scale(1.15);
}

.menu__slider input::-moz-range-thumb {
  width: 10px;
  height: 10px;
  border: 4px solid var(--red);
  border-radius: 50%;
  background: var(--paper);
}

.menu__action {
  flex: none;
  min-height: 32px;
  padding: 0 var(--space-3);
  border: 0;
  border-radius: var(--radius-sm);
  background: var(--hud-pressed);
  color: var(--hud-text);
  font: inherit;
  font-size: var(--text-sm);
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
  transition:
    background-color var(--duration-quick) ease-out,
    transform var(--duration-quick) var(--ease-smooth-out);
}

@media (hover: hover) {
  .menu__action:hover {
    background: var(--hud-selected);
  }
}

.menu__action:active {
  transform: scale(0.96);
}

.menu__disclose {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 40px;
  padding: var(--space-2) var(--space-3);
  border: 0;
  background: transparent;
  color: var(--hud-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--duration-quick) ease-out;
}

@media (hover: hover) {
  .menu__disclose:hover {
    background: var(--hud-raised);
  }
}

.menu__disclose:focus-visible,
.menu__disclose[data-pad-focus],
.menu__action:focus-visible {
  outline-offset: -2px;
}

.menu__chevron {
  width: var(--icon-sm);
  height: var(--icon-sm);
  fill: none;
  stroke: var(--hud-dim);
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
  transition: transform var(--duration-fast) var(--ease-smooth-out);
}

.menu__chevron--open {
  transform: scaleY(-1);
}

/* A fold opens by its grid row, so its height needs no measuring; while
   shut its rows take no focus. */
.menu__fold {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows var(--duration-fast) var(--ease-smooth-out);
}

.menu__fold--open {
  grid-template-rows: 1fr;
}

.menu__group > .menu__fold:not(.menu__fold--open) {
  border-top-color: transparent;
}

.menu__clip {
  min-height: 0;
  overflow: hidden;
  visibility: hidden;
  transition: visibility 0s linear var(--duration-fast);
}

.menu__fold--open .menu__clip {
  visibility: visible;
  transition-delay: 0s;
}

.menu__perf {
  font-variant-numeric: tabular-nums;
}

.menu__brand {
  padding: 0 var(--space-1);
}

.menu__name {
  margin: 0;
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: var(--leading-tight);
}

.menu__tagline {
  margin: var(--space-1) 0 0;
  color: var(--hud-dim);
}

.view__styles {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-2);
}

.view__tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
  padding: var(--space-2) var(--space-1);
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--hud-dim);
  font: inherit;
  cursor: pointer;
  transition:
    background-color var(--duration-quick) ease-out,
    color var(--duration-quick) ease-out,
    box-shadow var(--duration-quick) ease-out,
    transform var(--duration-quick) var(--ease-smooth-out);
}

@media (hover: hover) {
  .view__tile:hover:not(:disabled) {
    background: var(--hud-raised);
    color: var(--hud-text);
  }
}

.view__tile:active:not(:disabled) {
  transform: scale(0.96);
}

.view__tile--on,
.view__tile--on:hover:not(:disabled) {
  background: var(--hud-selected);
  color: var(--hud-text);
}

.view__tile--on .view__sketch {
  box-shadow: 0 0 0 2px var(--hud-accent);
}

.view__tile:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.view__sketch {
  display: block;
  width: 100%;
  max-width: 72px;
  height: auto;
  border-radius: 3px;
  transition: box-shadow var(--duration-quick) ease-out;
}

/* The sketch is a picture of the world, so it keeps one palette in both themes. */
.view__sky {
  fill: #9cc3e6;
}

.view__ridge {
  fill: #6f8f5a;
}

.view__plate {
  fill: rgba(22, 29, 36, 0.8);
}

.view__line {
  fill: none;
  stroke: #fff;
  stroke-width: 1.2;
  stroke-linecap: round;
}

.view__name {
  max-width: 100%;
  overflow-wrap: anywhere;
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: var(--leading-tight);
}

.view__cameras {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: var(--radius-sm);
  background: var(--hud-raised);
}

.view__cam {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 0;
  min-height: 52px;
  padding: var(--space-1);
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--hud-dim);
  font: inherit;
  cursor: pointer;
  touch-action: manipulation;
  transition:
    background-color var(--duration-quick) ease-out,
    color var(--duration-quick) ease-out,
    transform var(--duration-quick) var(--ease-smooth-out);
}

@media (hover: hover) {
  .view__cam:hover:not(:disabled) {
    background: var(--hud-raised);
    color: var(--hud-text);
  }
}

.view__cam:active:not(:disabled) {
  transform: scale(0.96);
}

.view__cam--on,
.view__cam--on:hover:not(:disabled) {
  background: var(--hud-selected);
  color: var(--hud-text);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
}

.view__cam--on .hud-icon {
  color: var(--hud-accent);
}

.view__cam:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

@media (pointer: coarse) {
  .menu__scrim {
    position: absolute;
    inset: 0;
    z-index: 8;
    pointer-events: auto;
  }

  .menu {
    z-index: 8;
    top: auto;
    right: 0;
    bottom: 0;
    left: 0;
    width: min(100%, 480px);
    max-height: 85%;
    margin: 0 auto;
    padding: 0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
    border-width: 1px 1px 0;
    border-radius: var(--radius-lg) var(--radius-lg) 0 0;
    transform-origin: bottom center;
  }

  .menu-enter-active {
    transition:
      opacity var(--duration-fast) var(--ease-smooth-out),
      transform var(--duration-slow) var(--ease-spring);
  }

  .menu-leave-active {
    transition:
      opacity var(--duration-fast) var(--ease-smooth-out),
      transform var(--duration-fast) var(--ease-smooth-out);
  }

  .menu-enter-from {
    filter: none;
    transform: translateY(48px);
  }

  .menu-leave-to {
    transform: translateY(96px);
  }

  .menu__top {
    padding: var(--space-3) var(--space-4) 0;
    touch-action: none;
  }

  .menu__tabs--sheet {
    flex: none;
    margin: var(--space-3) var(--space-4) 0;
  }

  .menu__row,
  .menu__disclose {
    min-height: var(--target-lg);
  }

  .menu__action {
    min-height: var(--target);
  }

  .menu__slider input {
    height: var(--target);
  }

  .menu__slider--inline {
    grid-template-columns: 6.5em minmax(0, 1fr) 3em;
  }
}

@media (pointer: coarse) and (orientation: landscape) {
  .menu {
    top: 0;
    left: auto;
    width: calc(360px + env(safe-area-inset-right));
    max-width: calc(100vw - var(--panel-space));
    max-height: none;
    margin: 0;
    padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) 0;
    border-width: 0 0 0 1px;
    border-radius: var(--radius-lg) 0 0 var(--radius-lg);
    transform-origin: center right;
  }

  .menu-enter-from {
    transform: translateX(48px);
  }

  .menu-leave-to {
    transform: translateX(96px);
  }

  .menu__top {
    padding: var(--edge) var(--edge) 0 var(--space-4);
  }
}

@media (prefers-reduced-motion: reduce) {
  .menu-enter-active,
  .menu-leave-active,
  .page-enter-active,
  .page-leave-active,
  .menu__body,
  .menu__fold,
  .menu__chevron {
    transition: none !important;
  }
}
</style>
