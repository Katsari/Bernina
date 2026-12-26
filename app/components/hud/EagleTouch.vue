<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import { raceLive, state } from '~/engine/api/state'
import type { EagleHold } from '~/engine/api/commands'
import { ENGINE_COMMAND, HUD_UI } from '~/data/hud'
import { HUD_ICONS, type HudIcon } from '~/data/icons'

/** The flow meter is plain data the engine writes every frame, so it is read at this rate, in milliseconds. */
const FLOW_MS = 100

const send = inject(ENGINE_COMMAND)!
const ui = inject(HUD_UI)!
const touch = matchMedia('(pointer: coarse)').matches

const shown = computed(
  () =>
    touch &&
    state.eagle &&
    state.ready &&
    state.intro === 'off' &&
    !state.paused &&
    !state.photoMode &&
    !ui.sheetOpen.value &&
    !ui.mapOpen.value &&
    !ui.journalOpen.value &&
    !ui.hintOpen.value &&
    state.race.phase !== 'finished' &&
    state.race.phase !== 'failed',
)
const ground = computed(() => state.eagleGround)
const racing = computed(() => state.race.phase === 'racing')

const flowFull = ref(false)
let flowTimer: ReturnType<typeof setInterval> | null = null
watch(
  () => shown.value && racing.value && !ground.value,
  (on) => {
    if (flowTimer) clearInterval(flowTimer)
    flowTimer = on ? setInterval(() => (flowFull.value = raceLive.flow >= 0.999), FLOW_MS) : null
    if (!on) flowFull.value = false
  },
  { immediate: true },
)

interface HoldButton {
  control: EagleHold
  label: string
  icon: HudIcon
}
const FLIGHT_HOLDS: readonly HoldButton[] = [
  { control: 'dive', label: 'Dive', icon: 'dive' },
  { control: 'brake', label: 'Brake', icon: 'brake' },
  { control: 'flap', label: 'Flap', icon: 'flap' },
]
const GROUND_HOLDS: readonly HoldButton[] = [
  { control: 'run', label: 'Run', icon: 'run' },
  { control: 'hop', label: 'Hop', icon: 'hop' },
]
const holds = computed(() => (ground.value ? GROUND_HOLDS : FLIGHT_HOLDS))

const held = new Set<EagleHold>()
const pressed = ref<readonly EagleHold[]>([])

function hold(control: EagleHold, event: PointerEvent) {
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  held.add(control)
  pressed.value = [...held]
  send({ name: 'eagleHold', control, on: true })
}

function release(control: EagleHold) {
  if (!held.delete(control)) return
  pressed.value = [...held]
  send({ name: 'eagleHold', control, on: false })
}

function releaseAll() {
  for (const control of [...held]) release(control)
}

// A button that goes away under a thumb never hears it lift.
watch([shown, ground], releaseAll)
onBeforeUnmount(() => {
  releaseAll()
  if (flowTimer) clearInterval(flowTimer)
})
</script>

<template>
  <div v-if="shown" class="eagle-touch" :class="{ 'eagle-touch--card': state.race.phase === 'perch' }" aria-label="Eagle controls">
    <div class="eagle-touch__aside">
      <button type="button" class="eagle-touch__small hud-surface" aria-label="Change the camera view" @click="send({ name: 'eagleView' })">
        <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.view" /></svg>
        <span class="eagle-touch__label">View</span>
      </button>
      <button type="button" class="eagle-touch__small hud-surface" aria-label="Call" @click="send({ name: 'eagleCall' })">
        <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.call" /></svg>
        <span class="eagle-touch__label">Call</span>
      </button>
    </div>
    <div class="eagle-touch__main">
      <div class="eagle-touch__row eagle-touch__row--offer">
        <button v-if="flowFull" type="button" class="eagle-touch__button eagle-touch__button--offer eagle-touch__tailwind hud-surface" @click="send({ name: 'eagleTailwind' })">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.tailwind" /></svg>
          <span class="eagle-touch__label">Tailwind</span>
        </button>
        <button v-if="state.eagleOffered && !ground" type="button" class="eagle-touch__button eagle-touch__button--offer eagle-touch__land hud-surface" @click="send({ name: 'eagleLand' })">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.land" /></svg>
          <span class="eagle-touch__label">Land</span>
        </button>
      </div>
      <button
        v-for="b in holds"
        :key="b.control"
        type="button"
        class="eagle-touch__button hud-surface"
        :class="[`eagle-touch__${b.control}`, { 'eagle-touch__button--held': pressed.includes(b.control) }]"
        :aria-label="b.control === 'hop' ? 'Hop; hold to take off' : b.label"
        :aria-pressed="pressed.includes(b.control)"
        @pointerdown.prevent="hold(b.control, $event)"
        @pointerup="release(b.control)"
        @pointercancel="release(b.control)"
        @lostpointercapture="release(b.control)"
        @contextmenu.prevent
      >
        <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS[b.icon]" /></svg>
        <span class="eagle-touch__label">{{ b.label }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
/* All inside the right half that steers. The held buttons stand beside the speed plate;
   View and Call above the plate and the altimeter's reading, clear of the race arcs. */
.eagle-touch {
  position: absolute;
  inset: 0;
  pointer-events: none;
  --eagle-touch-lift: 0px;
}

/* Above the race card, which spans a phone's width. */
.eagle-touch--card {
  --eagle-touch-lift: 248px;
}

.eagle-touch__main,
.eagle-touch__aside {
  position: absolute;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.eagle-touch__main {
  right: calc(var(--edge) + 80px + var(--space-2) + env(safe-area-inset-right));
  bottom: calc(var(--edge) + env(safe-area-inset-bottom) + var(--eagle-touch-lift));
  align-items: flex-end;
}

.eagle-touch__aside {
  right: calc(var(--edge) + 18px + env(safe-area-inset-right));
  bottom: calc(var(--edge) + env(safe-area-inset-bottom) + 124px + var(--eagle-touch-lift));
  align-items: center;
}

.eagle-touch__row {
  display: flex;
  gap: var(--space-2);
}

.eagle-touch__row--offer:empty {
  display: none;
}

.eagle-touch__button,
.eagle-touch__small {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  width: 64px;
  height: 64px;
  padding: 0;
  border-radius: 50%;
  font: inherit;
  cursor: pointer;
  pointer-events: auto;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  transition:
    background-color var(--duration-quick) ease-out,
    transform var(--duration-quick) var(--ease-smooth-out);
}

.eagle-touch__small {
  width: var(--target);
  height: var(--target);
}

.eagle-touch__small .eagle-touch__label {
  display: none;
}

.eagle-touch__button--held,
.eagle-touch__button:active,
.eagle-touch__small:active {
  background: var(--hud-pressed);
  transform: scale(0.94);
}

.eagle-touch__button--offer {
  border-color: var(--hud-accent);
  color: var(--hud-accent);
}

.eagle-touch__label {
  color: var(--hud-dim);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: var(--leading-tight);
}

.eagle-touch__button--offer .eagle-touch__label {
  color: inherit;
}

@media (prefers-reduced-motion: reduce) {
  .eagle-touch__button,
  .eagle-touch__small {
    transition: none;
  }
}
</style>
