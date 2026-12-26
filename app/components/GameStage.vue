<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import type { Engine, EngineCommand, StartEngine } from '~/engine/api/commands'
import { state } from '~/engine/api/state'
import { ENGINE_COMMAND, HUD_UI, IDLE_MS, type HudUi } from '~/data/hud'
import { markIntroSeen, Onboarding, promptsAllowed, readList, readSeason, readTipsOn, readUltra, shouldPlayIntro, STORAGE_KEYS } from '~/data/tips'
import { DialogPointerLock, readMouseCapture } from '~/data/pointerLock'
import { readCaptionsOn } from '~/data/captions'
import { readPeaksOn } from '~/data/peaks'
import { readWindFxOn } from '~/data/wind-fx'
import { openPanel, padConfirm, padMove, padRestore } from '~/data/padFocus'
import { PanelStack, type PanelName } from '~/data/panels'
import { PAD_EVENT } from '~/engine/flight/gamepad'
import type { PadAction } from '~/engine/flight/pad-map'
import { LOOK_REBUILD_EVENT } from '~/dev/look-panel/events'
import { RACE_RUNNING, raceShowing } from '~/data/race'

/** The HUD and input around one engine's canvas; the page picks the engine. */
const props = defineProps<{ start: StartEngine }>()

const canvas = ref<HTMLCanvasElement | null>(null)
let engine: Engine | null = null

provide(ENGINE_COMMAND, (command: EngineCommand) => engine?.command(command))

// Decided once, before the engine starts, since the world then loads round the Brusio spiral.
const automated = navigator.webdriver === true
const introWanted = shouldPlayIntro(location.search, automated)
const promptsOk = promptsAllowed(location.search, automated)
const promptsPending = promptsOk && !new Onboarding().done
// A touch screen shows its controls through the prompts and the Help tile only, so the scene comes first.
const touch = matchMedia('(pointer: coarse)').matches

const ui: HudUi = {
  hudVisible: ref(new URLSearchParams(location.search).get('hud') !== '0'),
  pilotView: ref(false),
  menuOpen: ref(false),
  sheetOpen: ref(false),
  awake: ref(true),
  journalOpen: ref(false),
  mapOpen: ref(false),
  // The controls list opens only when asked for: `?`, the pause card or the menu.
  hintOpen: ref(false),
  hintSerial: ref(0),
  tipsOn: ref(readTipsOn()),
  captionsOn: ref(readCaptionsOn()),
  peaksOn: ref(readPeaksOn()),
  mouseCapture: ref(!touch && readMouseCapture()),
  captionOn: ref(false),
  discoveries: ref(readList(STORAGE_KEYS.discoveries)),
  rideGlow: ref(false),
  prompts: ref(false),
  promptsRestart: ref(0),
}
provide(HUD_UI, ui)

const panelRefs: Record<PanelName, typeof ui.menuOpen> = { menu: ui.menuOpen, sheet: ui.sheetOpen, journal: ui.journalOpen, map: ui.mapOpen }
const panels = new PanelStack()
for (const name of Object.keys(panelRefs) as PanelName[]) watch(panelRefs[name], (on) => panels.set(name, on), { flush: 'sync' })

watch(
  () => ui.peaksOn.value && ui.hudVisible.value,
  (on) => engine?.command({ name: 'peakLabels', on }),
)

watch(ui.mouseCapture, (on) => engine?.command({ name: 'mouseCapture', on }))
// The quality choice lives in the menu, so the engine builds the other tier while it is open.
watch(ui.menuOpen, (on) => engine?.command({ name: 'settingsOpen', on }))

let dialogLock: DialogPointerLock | null = null
// Synchronous, so the relock runs inside the click or key event that closed
// the dialog; the browser refuses a lock outside a user gesture.
watch(
  () => covered(),
  (open) => (open ? dialogLock?.opened() : dialogLock?.closed()),
  { flush: 'sync' },
)

function covered(): boolean {
  return ui.menuOpen.value || ui.sheetOpen.value || ui.journalOpen.value || ui.mapOpen.value || state.photoUrl !== '' || state.photoMode || state.paused
}

function setPaused(on: boolean) {
  if (on && (state.intro !== 'off' || !state.ready || state.photoMode)) return
  engine?.command({ name: 'pause', on })
}

let idleTimer: ReturnType<typeof setTimeout> | null = null
function wake() {
  ui.awake.value = true
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => (ui.awake.value = false), IDLE_MS)
}
const WAKE_EVENTS = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchstart'] as const
// The world can take many seconds to load, so the idle time starts from the first frame.
watch(
  () => state.ready,
  (ready) => ready && wake(),
)
const hudIdle = computed(() => !ui.awake.value && !covered() && !ui.hintOpen.value)
// Calm by default: while gliding with no input the HUD fades back, and a change it shows brings it up.
watch(() => [state.nearestStation, state.throttle, state.camera, state.following], () => state.ready && wake())

/** From the pause dialog: the race again from its start, or free flight. */
function raceFromPause(name: 'raceRetry' | 'raceLeave') {
  setPaused(false)
  engine?.command({ name })
}

const racing = computed(() => raceShowing(state.race.phase))

/** The menu lives in the dock, so a hidden HUD comes back to show it. */
function openMenuFromPause() {
  ui.hudVisible.value = true
  ui.menuOpen.value = true
}

function flyTo(x: number, z: number) {
  ui.mapOpen.value = false
  setPaused(false)
  engine?.command({ name: 'flyTo', x, z })
}

function raceJump(leg: string) {
  ui.mapOpen.value = false
  setPaused(false)
  engine?.command({ name: 'raceJump', leg })
}

function toggleMap() {
  if (state.photoMode || state.intro !== 'off') return
  ui.menuOpen.value = false
  ui.sheetOpen.value = false
  ui.journalOpen.value = false
  ui.mapOpen.value = !ui.mapOpen.value
}

/** Chrome keeps the Escape that ends a pointer lock from the page, so losing the lock is how that Escape pauses. */
let lockHeld = false
let lockPausedAt = -Infinity
function onLockChange() {
  const held = canvas.value !== null && document.pointerLockElement === canvas.value
  if (lockHeld && !held && !covered() && state.intro === 'off' && state.ready) {
    setPaused(true)
    if (state.paused) dialogLock?.lost()
    lockPausedAt = performance.now()
  }
  lockHeld = held
}

/** Only keydown is held back, so a key released while paused still ends its hold. */
function onCoveredKey(event: KeyboardEvent) {
  if (!state.paused && !ui.mapOpen.value) return
  if (event.code === 'Escape' || event.code === 'KeyM' || event.code === 'Tab' || event.code === 'Slash') return
  event.stopPropagation()
}

function togglePhotoMode() {
  if (state.photoMode) {
    if (state.photoUrl) engine?.command({ name: 'closePhoto' })
    engine?.command({ name: 'photoMode', on: false })
    return
  }
  ui.menuOpen.value = false
  ui.sheetOpen.value = false
  ui.journalOpen.value = false
  ui.hintOpen.value = false
  engine?.command({ name: 'photoMode', on: true })
}

let replayed = false
watch(ui.promptsRestart, () => (replayed = true))
function introEnded() {
  markIntroSeen()
  ui.hintOpen.value = false
  if (promptsOk || replayed) ui.prompts.value = true
  replayed = false
}
watch(
  () => state.intro,
  (phase, before) => {
    if (phase === 'off' && before !== 'off') introEnded()
  },
)
watch(
  () => state.ready,
  (ready) => {
    if (!ready) return
    // A shot past the flight's end (`?introAt=30`) ends it before the first frame, so the watch
    // above never sees the phase change.
    if (introWanted && state.intro === 'off') introEnded()
    else if (!introWanted && promptsPending) ui.prompts.value = true
  },
)

/** Stopped in the capture phase so it does nothing else; the audio's own capture listener still hears it. */
function onIntroKey(event: KeyboardEvent) {
  if (state.intro === 'off' || event.ctrlKey || event.metaKey || event.altKey) return
  event.stopPropagation()
  event.preventDefault()
  if (state.intro === 'loading' || event.repeat) return
  if (state.intro === 'ready' && event.code !== 'Escape') engine?.command({ name: 'introPlay' })
  else engine?.command({ name: 'intro', on: false })
}

function pressEscape() {
  dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }))
}

function onPad(event: Event) {
  const action = (event as CustomEvent<PadAction | 'active'>).detail
  wake()
  if (action === 'active') return
  if (state.intro !== 'off') {
    if (action === 'confirm' && state.intro === 'ready') engine?.command({ name: 'introPlay' })
    else if (action === 'back' || action === 'pause' || (action === 'confirm' && state.intro === 'playing')) engine?.command({ name: 'intro', on: false })
    return
  }
  const direction = action === 'up' || action === 'down' || action === 'left' || action === 'right'
  if (state.photoMode) {
    // A photo shown in photo mode closes alone, as with Escape, and photo mode stays.
    const photo = state.photoUrl ? openPanel() : null
    if (state.photoUrl && action === 'back') engine?.command({ name: 'closePhoto' })
    else if (photo && direction) padMove(photo, action)
    else if (photo && action === 'confirm') padConfirm(photo)
    else if (action === 'confirm' && !state.photoUrl) engine?.command({ name: 'photo' })
    else if (action === 'back' || action === 'photoMode') togglePhotoMode()
    return
  }
  const panel = openPanel()
  if (panel) {
    if (direction) padMove(panel, action)
    else if (action === 'confirm') padConfirm(panel)
    else if (action === 'back' || action === 'pause') pressEscape()
    else if (action === 'map') toggleMap()
    else if (action === 'journal' && !state.paused && !ui.mapOpen.value) ui.journalOpen.value = !ui.journalOpen.value
    if (!direction) requestAnimationFrame(padRestore)
    return
  }
  switch (action) {
    case 'confirm':
      // Flying the eagle, the south button lands, hops and takes off; the engine reads it held.
      if (!state.eagle) engine?.command({ name: 'photo' })
      break
    case 'back':
      ui.hintOpen.value = false
      break
    case 'photoMode':
      if (state.camera === 'drive') {
        engine?.command({ name: 'driveReset' })
        break
      }
      togglePhotoMode()
      break
    case 'journal':
      if (state.camera === 'drive') {
        engine?.command({ name: 'driveCamera' })
        break
      }
      // Flying the eagle, the north button calls, and gets ready on a start perch; the Journal stays on its HUD button.
      if (state.eagle && state.race.phase === 'perch') engine?.command({ name: 'raceReady' })
      else if (state.eagle && state.race.next) engine?.command({ name: 'raceContinue' })
      else if (state.eagle) engine?.command({ name: 'eagleCall' })
      else ui.journalOpen.value = true
      break
    case 'camera':
      engine?.command(state.eagle ? { name: 'eagleView' } : { name: 'cycle' })
      break
    case 'eagle':
      engine?.command({ name: 'eagle' })
      break
    case 'ride':
      // Flying the eagle, the right shoulder is the tailwind.
      if (state.eagle) engine?.command({ name: 'eagleTailwind' })
      else engine?.command({ name: state.camera === 'ride' || state.rideInRange ? 'ride' : 'follow' })
      break
    case 'sit':
      engine?.command({ name: 'sit' })
      break
    case 'pause':
      setPaused(true)
      break
    case 'map':
      toggleMap()
      break
  }
}

function showHint() {
  ui.hintOpen.value = true
  ui.hintSerial.value++
}

function onKeyDown(event: KeyboardEvent) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return
  // Codes rather than characters, so the keys sit in the same place on any layout.
  switch (event.code) {
    case 'Backquote':
      state.debugVisible = !state.debugVisible
      break
    case 'KeyH':
      if (!ui.hudVisible.value) ui.hudVisible.value = true
      else if (!ui.pilotView.value) ui.pilotView.value = true
      else {
        ui.pilotView.value = false
        ui.hudVisible.value = false
      }
      break
    case 'KeyM':
      toggleMap()
      break
    case 'KeyJ':
      ui.journalOpen.value = !ui.journalOpen.value
      break
    case 'Slash':
      if (ui.hintOpen.value) ui.hintOpen.value = false
      else showHint()
      break
    case 'KeyO':
      togglePhotoMode()
      break
    case 'Enter':
      if (covered() || event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement) return
      if (state.race.phase === 'perch') engine?.command({ name: 'raceReady' })
      else if (state.race.next) engine?.command({ name: 'raceContinue' })
      break
    case 'Backspace':
      if (!RACE_RUNNING.includes(state.race.phase) || covered() || event.target instanceof HTMLInputElement) return
      engine?.command({ name: 'raceRetry' })
      break
    case 'Escape': {
      // One Escape closes one thing: a photo, then photo mode, then the panel opened last; with
      // nothing open it pauses. The browser also releases the pointer lock on this Escape, so
      // `escape()` tells the relock. The Escape that ended the lock may arrive too and must not
      // undo that pause.
      if (state.paused && performance.now() - lockPausedAt <= 400) return
      if (ui.hintOpen.value) {
        ui.hintOpen.value = false
        return
      }
      const top = panels.top()
      if (state.photoUrl) {
        if (!state.photoMode && panels.size === 0 && !state.paused) dialogLock?.escape()
        engine?.command({ name: 'closePhoto' })
      } else if (state.photoMode) {
        dialogLock?.escape()
        engine?.command({ name: 'photoMode', on: false })
      } else if (top) {
        if (panels.size === 1 && !state.paused) dialogLock?.escape()
        panelRefs[top].value = false
      } else {
        dialogLock?.escape()
        setPaused(!state.paused)
      }
      return
    }
    default:
      return
  }
  event.preventDefault()
}

onMounted(() => {
  // A shot draws summer unless its URL names a season, whatever this browser stored.
  const search = new URLSearchParams(location.search)
  const season = search.has('shot') ? readSeason({ getItem: () => search.get('season'), setItem: () => {} }) : readSeason()
  const ultra = new URLSearchParams(location.search).has('shot') ? undefined : readUltra()
  if (canvas.value) engine = props.start(canvas.value, { intro: introWanted, season, ultra, peakLabels: ui.peaksOn.value, windFx: readWindFxOn(), mouseCapture: ui.mouseCapture.value })
  wake()
  for (const name of WAKE_EVENTS) addEventListener(name, wake, { passive: true })
  addEventListener('keydown', onIntroKey, { capture: true })
  addEventListener('keydown', onCoveredKey, { capture: true })
  document.addEventListener('pointerlockchange', onLockChange)
  dialogLock = new DialogPointerLock(document, () => canvas.value, () => state.camera, matchMedia('(pointer: coarse)').matches)
  addEventListener('keydown', onKeyDown)
  addEventListener(PAD_EVENT, onPad)
  if (import.meta.dev) addEventListener(LOOK_REBUILD_EVENT, onLookRebuild)
})

function onLookRebuild(): void {
  engine?.command({ name: 'rebuildLook' })
}

onBeforeUnmount(() => {
  if (import.meta.dev) removeEventListener(LOOK_REBUILD_EVENT, onLookRebuild)
  removeEventListener('keydown', onKeyDown)
  removeEventListener(PAD_EVENT, onPad)
  if (idleTimer) clearTimeout(idleTimer)
  for (const name of WAKE_EVENTS) removeEventListener(name, wake)
  removeEventListener('keydown', onIntroKey, { capture: true })
  removeEventListener('keydown', onCoveredKey, { capture: true })
  document.removeEventListener('pointerlockchange', onLockChange)
  engine?.dispose()
  engine = null
})
</script>

<template>
  <div class="stage">
    <canvas ref="canvas" class="stage__canvas" />
    <div v-if="state.photoShutter" :key="state.photoShutter" class="stage__flash" aria-hidden="true" />
    <!-- The pieces stay direct children of the HUD box, which the postcard chip's layout reads. -->
    <div v-show="ui.hudVisible.value && !state.photoMode" class="stage__hud" :class="{ 'stage__hud--intro': state.intro !== 'off', 'stage__hud--idle': hudIdle }">
      <HudPlace />
      <HudPilot v-if="ui.pilotView.value" />
      <HudEdgeHint />
      <HudNotice />
      <HudSoundChip />
      <HudTip />
      <HudCaption />
      <HudPhotoFrame />
      <HudControlsHint />
      <HudTouchZones />
      <HudDock />
      <HudSheet />
      <HudJournal />
      <HudThrottle v-if="!racing && !state.eagle && state.camera !== 'drive'" />
      <HudSpeed v-if="state.eagle" />
      <HudAltimeter v-if="!racing && state.camera !== 'drive'" />
      <HudDriveHud v-if="state.camera === 'drive'" />
      <HudRace v-if="state.eagle" />
      <HudEagleTouch />
      <HudPhotoModal v-if="!state.photoMode" />
      <HudIntro />
    </div>
    <div v-if="state.photoMode" class="stage__hud">
      <HudPhotoMode />
      <HudPhotoModal />
    </div>
    <!-- Outside the HUD box, so a hidden HUD still pauses and shows the map. -->
    <div v-if="state.intro === 'off' && !state.photoMode" class="stage__hud">
      <Transition name="pause">
        <HudPause v-if="state.paused && !ui.mapOpen.value && !ui.menuOpen.value && !ui.hintOpen.value" :capture="ui.mouseCapture.value" :race="racing" @resume="setPaused(false)" @map="ui.mapOpen.value = true" @controls="showHint" @menu="openMenuFromPause" @retry="raceFromPause('raceRetry')" @leave-race="raceFromPause('raceLeave')" />
      </Transition>
      <Transition name="map">
        <HudMap v-if="ui.mapOpen.value" @close="ui.mapOpen.value = false" @fly="flyTo" @race="raceJump" />
      </Transition>
    </div>
    <HudRaceFade />
    <HudDebugOverlay v-if="state.debugVisible" />
    <!-- Outside the HUD box, so H cannot hide the cover while the world loads. -->
    <HudLoading />
    <!-- On the body, beside the loading poster it must cover; the stage's fixed box would keep it underneath. -->
    <Teleport to="body">
      <HudUnsupported v-if="state.gpuUnsupported" :reason="state.gpuUnsupported" />
    </Teleport>
  </div>
</template>

<style scoped>
.stage {
  position: fixed;
  inset: 0;
  overflow: hidden;
}

.stage__canvas {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
}

.stage__flash {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: #fff;
  opacity: 0;
  animation: stage-flash 260ms ease-out;
}

@keyframes stage-flash {
  from {
    opacity: 0.6;
  }
}

@media (prefers-reduced-motion: reduce) {
  .stage__flash {
    animation-duration: 120ms;
  }
}

/* A box the size of the stage that lets touches through to the canvas;
   every HUD piece that takes input turns pointer events back on. */
.stage__hud {
  position: absolute;
  inset: 0;
  pointer-events: none;
  /*
   * Where the fixed pieces of the HUD sit, so the others can keep clear:
   * `--dock-space` is the width the buttons take at the right, margins
   * included; `--panel-space` the width the place caption may take at the
   * top left, margins included, and `--panel-bottom` where it ends;
   * `--msg-top` where the tip, caption and postcard chip start on a touch
   * screen.
   */
  --dock-space: calc(var(--edge) + 56px + var(--space-3) + env(safe-area-inset-right));
  --panel-space: calc(var(--edge) + 232px + var(--space-3) + env(safe-area-inset-left));
  --panel-bottom: calc(var(--edge) + 72px + env(safe-area-inset-top));
}

/* Each component's root carries this component's scope, so the child selector reaches it. */
.stage__hud--intro > :not(.intro):not(.chip) {
  visibility: hidden !important;
  pointer-events: none !important;
}

@media (pointer: coarse) {
  .stage__hud {
    --pill-open: 64px;
    --pill-max: calc(100vw - 2 * var(--edge) - var(--target) - var(--space-3) - env(safe-area-inset-left) - env(safe-area-inset-right));
    --dock-space: calc(var(--edge) + 64px + var(--space-3) + env(safe-area-inset-right));
    --panel-space: calc(var(--edge) + env(safe-area-inset-left));
    --msg-top: calc(env(safe-area-inset-top) + var(--edge) + var(--pill-open) + var(--space-3));
    --msg-left: calc(var(--edge) + env(safe-area-inset-left));
    --msg-right: calc(var(--edge) + env(safe-area-inset-right));
  }
}

@media (pointer: coarse) and (orientation: landscape) {
  .stage__hud {
    --pill-max: 184px;
    --panel-space: calc(var(--edge) + var(--pill-max) + var(--space-3) + env(safe-area-inset-left));
    --msg-top: calc(env(safe-area-inset-top) + var(--edge));
    --msg-left: var(--panel-space);
    --msg-right: var(--dock-space);
  }
}
</style>
