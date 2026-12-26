<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref } from 'vue'
import { state } from '~/engine/api/state'
import { ENGINE_COMMAND, HUD_UI, THROTTLE_MAX, THROTTLE_MIN } from '~/data/hud'
import { throttleAtLevel, throttleLevel } from '~/engine/flight/throttle'

// The scale is the throttle's own (`engine/flight/throttle.ts`), as W and S move it; the bottom is a hover.
const send = inject(ENGINE_COMMAND)!
const ui = inject(HUD_UI)!
const away = computed(() => ui.menuOpen.value || ui.sheetOpen.value || ui.journalOpen.value || ui.mapOpen.value || state.paused || state.photoUrl !== '')
const track = ref<HTMLElement | null>(null)
const dragging = ref<number | null>(null)
let lastTap = 0
const telling = ref(false)
let tellTimer: ReturnType<typeof setTimeout> | null = null
onBeforeUnmount(() => tellTimer && clearTimeout(tellTimer))

const shown = computed(() => dragging.value ?? state.throttle)
const speed = computed(() => Math.round(state.speed).toString())
const label = computed(() => (shown.value === 0 ? 'Hover' : `${shown.value.toFixed(1)}×`))
const position = (value: number) => 1 - throttleLevel(value)
/** Pixels from each end of the track to the knob's centre at its stop, so the knob stays whole inside the plate. */
const KNOB_INSET = 16
const at = (t: number) => `calc(${KNOB_INSET}px + ${t} * (100% - ${2 * KNOB_INSET}px))`
const knob = computed(() => at(position(shown.value)))
const cruise = at(position(1))

function valueAt(clientY: number): number {
  const box = track.value!.getBoundingClientRect()
  const t = Math.min(Math.max((clientY - box.top - KNOB_INSET) / (box.height - 2 * KNOB_INSET), 0), 1)
  return throttleAtLevel(1 - t)
}

function set(value: number) {
  dragging.value = value
  telling.value = true
  if (tellTimer) clearTimeout(tellTimer)
  send({ name: 'throttle', value })
}

function down(event: PointerEvent) {
  if (event.timeStamp - lastTap < 300) {
    lastTap = 0
    set(1)
    return
  }
  lastTap = event.timeStamp
  track.value?.setPointerCapture(event.pointerId)
  set(valueAt(event.clientY))
}

function move(event: PointerEvent) {
  if (dragging.value === null) return
  set(valueAt(event.clientY))
}

function up() {
  dragging.value = null
  if (tellTimer) clearTimeout(tellTimer)
  tellTimer = setTimeout(() => (telling.value = false), 1200)
}
</script>

<template>
  <div class="throttle" :class="{ 'throttle--away': away }">
    <span class="throttle__speed"><span class="throttle__number">{{ speed }}</span> km/h</span>
    <div
      ref="track"
      class="throttle__track"
      role="slider"
      aria-label="Throttle"
      aria-orientation="vertical"
      :aria-valuemin="THROTTLE_MIN"
      :aria-valuemax="THROTTLE_MAX"
      :aria-valuenow="Number(shown.toFixed(2))"
      :aria-valuetext="`${shown.toFixed(1)} times cruise speed, ${speed} kilometres an hour`"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="up"
      @lostpointercapture="up"
    >
      <span class="throttle__plate" aria-hidden="true" />
      <span class="throttle__fill" :style="{ top: knob }" aria-hidden="true" />
      <span class="throttle__cruise" :style="{ top: cruise }" aria-hidden="true" />
      <span class="throttle__knob" :style="{ top: knob }" aria-hidden="true" />
    </div>
    <span class="throttle__label" :class="{ 'throttle__label--on': telling }" :style="{ top: knob }" aria-hidden="true">{{ label }}</span>
  </div>
  <HudThrottleGauge />
</template>

<style scoped>
/* Over the Photo button. Only the track takes touches, so the look half of the view
   reaches up to its edge. */
.throttle {
  position: absolute;
  right: calc(var(--edge) + env(safe-area-inset-right));
  bottom: calc(var(--edge) + env(safe-area-inset-bottom) + 64px + var(--space-4));
  display: none;
  width: 64px;
  height: 176px;
  pointer-events: none;
  transition:
    opacity var(--duration-fast) var(--ease-smooth-out),
    transform var(--duration-fast) var(--ease-smooth-out),
    visibility 0s;
}

.throttle--away {
  opacity: 0;
  visibility: hidden;
  transform: translateX(calc(100% + var(--edge)));
  transition:
    opacity var(--duration-quick) ease-out,
    transform var(--duration-quick) var(--ease-smooth-out),
    visibility 0s linear var(--duration-quick);
}

@media (pointer: coarse) {
  .throttle {
    display: block;
  }
}

.throttle__track {
  position: relative;
  width: var(--target);
  height: 100%;
  margin: 0 auto;
  pointer-events: auto;
  touch-action: none;
  cursor: ns-resize;
}

.throttle__plate {
  position: absolute;
  inset: 0 6px;
  border: 1px solid var(--hud-border);
  border-radius: var(--radius-pill);
  background: var(--hud-panel);
  -webkit-backdrop-filter: var(--hud-blur);
  backdrop-filter: var(--hud-blur);
  box-shadow: var(--hud-lift);
}

.throttle__plate::before {
  content: '';
  position: absolute;
  top: 16px;
  bottom: 16px;
  left: 50%;
  width: 4px;
  margin-left: -2px;
  border-radius: 2px;
  background: var(--hud-raised);
}

.throttle__fill {
  position: absolute;
  bottom: 16px;
  left: 50%;
  width: 4px;
  margin-left: -2px;
  border-radius: 2px;
  background: var(--red);
}

.throttle__cruise {
  position: absolute;
  left: 14px;
  right: 14px;
  height: 2px;
  margin-top: -1px;
  border-radius: 1px;
  background: var(--hud-text);
  opacity: 0.6;
}

.throttle__knob {
  position: absolute;
  left: 50%;
  width: 24px;
  height: 24px;
  margin: -12px 0 0 -12px;
  border: 4px solid var(--red);
  border-radius: 50%;
  background: var(--paper);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
}

/* The lever is the one place speed shows; above the plate, where no thumb covers it. */
.throttle__speed {
  position: absolute;
  bottom: 100%;
  left: 50%;
  margin-bottom: var(--space-1);
  transform: translateX(-50%);
  color: #fbf7ef;
  font-size: var(--text-xs);
  font-weight: 600;
  white-space: nowrap;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
}

.throttle__number {
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.throttle__label {
  position: absolute;
  right: calc(100% - 8px);
  height: 24px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-pill);
  background: var(--hud-panel-strong);
  color: var(--hud-text);
  font-size: var(--text-xs);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 24px;
  opacity: 0;
  transform: translateY(-50%);
  transition: opacity var(--fast) ease;
  pointer-events: none;
}

.throttle__label--on {
  opacity: 1;
}
</style>
