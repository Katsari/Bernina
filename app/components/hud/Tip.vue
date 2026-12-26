<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { state } from '~/engine/api/state'
import { HUD_UI } from '~/data/hud'
import {
  newDiscoveries,
  Onboarding,
  defaultStore,
  PROMPTS,
  promptsAllowed,
  promptsDoneText,
  promptText,
  STORAGE_KEYS,
  TIP_SHOW_S,
  TipSession,
  tipText,
  writeList,
  type PromptId,
  type TipId,
} from '~/data/tips'
import { controlDevice, controlMode } from '~/data/controls'
import { EagleGuide, GUIDE_FLY_SHOW_S, GUIDE_SHOW_S, guideText, type GuideId } from '~/data/guide'

/** How often the tip and discovery rules run, in milliseconds. The state they read changes at 5 Hz. */
const TICK_MS = 500
const GLOW_MS = 2500
/** Must match `SHOW_MS` and `CAMERA_MS` in `Notice.vue`: a tip waits while a notice is up. */
const NOTICE_MS = 4000
const CAMERA_NOTICE_MS = 1800
/** After the first flight hands over, the first prompt waits this long, in milliseconds, so the player sees the view first. */
const PROMPT_DELAY_MS = 1200
const PROMPT_TICK_MS = 900

const ui = inject(HUD_UI)!
const session = new TipSession()
const touch = matchMedia('(pointer: coarse)').matches

const on = ref(false)
// What the card holds, not its words: the words follow the device in use,
// so a switch from the keyboard to a controller rewrites the card at once.
type Shown = { kind: 'tip'; id: TipId } | { kind: 'prompt'; id: PromptId } | { kind: 'guide'; id: GuideId } | { kind: 'done' }
const shown = ref<Shown>({ kind: 'done' })
const device = computed(() => controlDevice(state.input, state.padFamily))
const text = computed(() => {
  const s = shown.value
  if (s.kind === 'guide') return guideText(s.id, device.value)
  return s.kind === 'tip' ? tipText(s.id, device.value) : s.kind === 'prompt' ? promptText(s.id, device.value) : promptsDoneText(device.value)
})
const onboarding = new Onboarding()
// Review pages and scripted browsers never see the first-run hints, as with the drone's prompts.
const guide = promptsAllowed(location.search, navigator.webdriver === true) ? new EagleGuide(defaultStore()) : null
const label = ref('Tip')
const ticked = ref(false)
let promptFrom = 0
let nextPromptAt = 0
let finale = false
let hideAt = 0
let lastEnd = -Infinity
let readyAt = 0
let flying = 0
/** Seconds seated on the current train ride. */
let trainRide = 0
/** Seconds the eagle has flown on this visit, and of that out of a race. */
let eagleFlying = 0
let eagleFree = 0
let lastTick = 0
let noticeUntil = 0
let tick: ReturnType<typeof setInterval> | null = null
let glow: ReturnType<typeof setTimeout> | null = null

watch(ui.tipsOn, (value) => {
  session.enabled = value
  if (!value) {
    hide()
    endPrompts(true)
  }
})
watch(ui.prompts, (running) => {
  if (running) promptFrom = performance.now() + PROMPT_DELAY_MS
  finale = false
})
watch(ui.promptsRestart, () => onboarding.restart())
// A ride caption takes the card's place at once, not on the next tick.
watch(ui.captionOn, (shown) => {
  if (shown) hide()
})
watch(
  () => state.noticeSerial,
  () => (noticeUntil = performance.now() + NOTICE_MS),
)
watch(
  () => state.camera,
  () => (noticeUntil = Math.max(noticeUntil, performance.now() + CAMERA_NOTICE_MS)),
)

function busy(now: number): boolean {
  return (
    !ui.hudVisible.value ||
    ui.menuOpen.value ||
    ui.sheetOpen.value ||
    ui.journalOpen.value ||
    ui.hintOpen.value ||
    ui.captionOn.value ||
    state.photoUrl !== '' ||
    state.turningBack ||
    state.intro !== 'off' ||
    state.race.startNear !== '' ||
    now < noticeUntil
  )
}

function show(id: TipId, now: number) {
  label.value = 'Tip'
  ticked.value = false
  shown.value = { kind: 'tip', id }
  on.value = true
  hideAt = now + TIP_SHOW_S * 1000
  if ((id === 'ride' || id === 'cable') && touch) {
    ui.rideGlow.value = true
    if (glow) clearTimeout(glow)
    glow = setTimeout(() => (ui.rideGlow.value = false), GLOW_MS)
  }
}

function showGuide(id: GuideId, now: number) {
  label.value = 'Tip'
  ticked.value = false
  shown.value = { kind: 'guide', id }
  on.value = true
  hideAt = now + (id === 'fly' ? GUIDE_FLY_SHOW_S : GUIDE_SHOW_S) * 1000
}

/** True while the guide holds the card, so no tip or prompt takes it. */
function runGuide(now: number): boolean {
  if (on.value && shown.value.kind === 'guide') {
    if (busy(now) || now >= hideAt) hide()
    return true
  }
  if (!guide || guide.done || on.value || !ui.tipsOn.value || busy(now)) return false
  const id = guide.offer({
    flying: eagleFlying,
    ground: state.eagleGround,
    rising: state.eagleRising,
    startDistance: state.race.startDistance,
    card: state.race.phase === 'perch',
  })
  if (!id) return false
  showGuide(id, now)
  return true
}

function hide() {
  if (!on.value) return
  on.value = false
  lastEnd = performance.now()
}

function endPrompts(skipRest: boolean) {
  if (skipRest) onboarding.finish()
  if (ui.prompts.value) hide()
  ui.prompts.value = false
}

function close() {
  if (ui.prompts.value) endPrompts(true)
  else hide()
}

function runPrompts(now: number) {
  if (now < promptFrom || now < nextPromptAt) return
  const isBusy = busy(now)
  if (onboarding.done) {
    if (!finale && !isBusy) {
      finale = true
      label.value = 'Done'
      ticked.value = true
      shown.value = { kind: 'done' }
      on.value = true
      hideAt = now + TIP_SHOW_S * 1000
    } else if (finale && (isBusy || now >= hideAt)) {
      endPrompts(false)
    }
    return
  }
  const doneNow = onboarding.observe({
    heading: state.heading,
    pitch: state.pitch,
    throttle: state.throttle,
    photoOpen: state.photoUrl !== '',
    journalOpen: ui.journalOpen.value,
  })
  if (doneNow && on.value && !isBusy) {
    ticked.value = true
    nextPromptAt = now + PROMPT_TICK_MS
    return
  }
  if (isBusy) {
    hide()
    return
  }
  const id = onboarding.current
  if (!id) return
  label.value = `${onboarding.index + 1} of ${PROMPTS.length}`
  ticked.value = false
  shown.value = { kind: 'prompt', id }
  on.value = true
}

function update() {
  const now = performance.now()
  if (!state.ready) return
  if (readyAt === 0) readyAt = now
  const dt = lastTick ? (now - lastTick) / 1000 : 0
  lastTick = now
  if (state.camera === 'fly') flying += dt
  trainRide = state.camera === 'ride' && !state.rideCable && !state.rideWalking ? trainRide + dt : 0
  if (state.eagle && !state.eagleGround) eagleFlying += dt
  if (state.eagle && !state.eagleGround && state.race.phase === 'off') eagleFree += dt
  // The first flight shows the spiral; it is not the player's discovery, nor a moment for tips.
  if (state.intro !== 'off') return

  const found = newDiscoveries(
    {
      camera: state.camera,
      rideCable: state.rideCable,
      pilotView: ui.pilotView.value,
      weather: state.weather,
      time: state.time,
      underwater: state.underwater,
      brusioDistance: state.brusioDistance,
    },
    ui.discoveries.value,
  )
  if (found.length > 0) {
    ui.discoveries.value = [...ui.discoveries.value, ...found]
    writeList(STORAGE_KEYS.discoveries, ui.discoveries.value)
  }

  // The drone's prompts wait while the eagle flies; the eagle has its own first-run hints.
  if (state.eagle) {
    if (on.value && shown.value.kind === 'prompt') hide()
    if (runGuide(now)) return
  } else if (ui.prompts.value && ui.tipsOn.value) {
    runPrompts(now)
    return
  }
  const isBusy = busy(now)
  if (on.value) {
    // A dialog or notice over the tip ends it; it still counts as shown.
    if (isBusy || now >= hideAt) hide()
    return
  }
  const id = session.offer({
    elapsed: (now - readyAt) / 1000,
    flying,
    sinceLast: (now - lastEnd) / 1000,
    busy: isBusy,
    touch,
    camera: state.camera,
    pilotView: ui.pilotView.value,
    trainDistance: state.trainDistance,
    cabinDistance: state.cabinDistance,
    brusioDistance: state.brusioDistance,
    time: state.time,
    spotNear: state.spotNear !== '',
    timeFlowing: state.timeFlowing,
    trainRide,
    mode: controlMode(state.eagle, state.race.phase),
    eagleFlying: eagleFree,
    raceTime: state.race.phase === 'racing' ? state.race.time : undefined,
  })
  if (id) show(id, now)
}

onMounted(() => {
  tick = setInterval(update, TICK_MS)
  // Test hook for `npm run hud`: shows a tip now, without its conditions or the quiet start.
  ;(window as unknown as { __showTip?: (id: TipId) => void }).__showTip = (id) => show(id, performance.now())
  ;(window as unknown as { __showGuide?: (id: GuideId) => void }).__showGuide = (id) => showGuide(id, performance.now())
})
onBeforeUnmount(() => {
  if (tick) clearInterval(tick)
  if (glow) clearTimeout(glow)
})
</script>

<template>
  <aside
    class="tip hud-surface"
    :class="{ 'tip--on': on, 'tip--pilot': ui.pilotView.value, 'tip--ticked': ticked }"
    :aria-hidden="!on"
    role="status"
  >
    <span class="tip__label hud-label">
      <svg v-if="ticked" class="tip__tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
      {{ label }}
    </span>
    <span class="tip__text"><HudControlText :text="text" /></span>
    <button
      type="button"
      class="tip__close hud-round"
      :aria-label="ui.prompts.value ? 'Skip the rest of the intro' : 'Close the tip'"
      :tabindex="on ? 0 : -1"
      @click="close"
    >
      <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
    </button>
  </aside>
</template>

<style scoped>
/* The controls list that shares this place is closed whenever a tip shows. */
.tip {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(var(--space-5) + env(safe-area-inset-bottom));
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: fit-content;
  max-width: calc(100vw - 240px);
  min-height: 52px;
  margin: 0 auto;
  padding: var(--space-2) var(--space-2) var(--space-2) var(--space-4);
  font-size: var(--text-md);
  line-height: var(--leading);
  opacity: 0;
  transform: translateY(var(--distance-base));
  transition:
    opacity 350ms var(--ease-smooth-out),
    transform 350ms var(--ease-smooth-out);
  pointer-events: none;
}

.tip--on {
  opacity: 1;
  transform: none;
  transition-duration: var(--duration-slow);
  pointer-events: auto;
}

/* The label counts prompts ("1 of 4"), so it never wraps. */
.tip__label {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--space-2);
  white-space: nowrap;
}

.tip__label::before {
  content: '';
  width: 3px;
  height: 12px;
  border-radius: 2px;
  background: var(--red);
}

.tip--ticked .tip__label::before {
  display: none;
}

.tip__tick {
  width: var(--icon-sm);
  height: var(--icon-sm);
  fill: none;
  stroke: var(--red);
  stroke-width: 3;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.tip__text {
  flex: 1;
  font-weight: 600;
}

.tip__close {
  border-color: transparent;
  color: var(--hud-dim);
}

@media (pointer: coarse) {
  .tip {
    top: var(--msg-top);
    right: var(--msg-right);
    bottom: auto;
    left: var(--msg-left);
    width: auto;
    max-width: none;
    min-height: 60px;
    transform: translateY(-8px);
  }

  .tip--on {
    transform: none;
  }
}

@media (pointer: coarse) and (orientation: landscape) {
  .tip--pilot {
    top: calc(env(safe-area-inset-top) + var(--edge) + 56px + var(--space-3));
  }
}
</style>
