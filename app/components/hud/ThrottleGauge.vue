<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import { state } from '~/engine/api/state'
import { ENGINE_COMMAND, HUD_UI, THROTTLE_MAX, THROTTLE_MIN } from '~/data/hud'
import { throttleAtLevel, throttleLevel } from '~/engine/flight/throttle'

const send = inject(ENGINE_COMMAND)!
const ui = inject(HUD_UI)!
const away = computed(() => ui.menuOpen.value || ui.journalOpen.value || ui.mapOpen.value || state.paused || state.photoUrl !== '')
const plate = ref<HTMLElement | null>(null)
const tape = ref<HTMLElement | null>(null)
const dragging = ref<number | null>(null)

const shown = computed(() => dragging.value ?? state.throttle)
const level = throttleLevel
const fill = computed(() => `${(level(shown.value) * 100).toFixed(2)}%`)
const cruise = `${(level(1) * 100).toFixed(2)}%`
// Two places under cruise, so a slow setting reads 0.25, not 0.3.
const label = computed(() => (shown.value === 0 ? 'Hover' : `${shown.value.toFixed(shown.value < 0.995 ? 2 : 1)}×`))
const speed = computed(() => Math.round(state.speed).toString())

function valueAt(clientY: number): number {
  const box = tape.value!.getBoundingClientRect()
  const t = Math.min(Math.max((box.bottom - clientY) / box.height, 0), 1)
  return throttleAtLevel(t)
}

function set(value: number) {
  dragging.value = value
  send({ name: 'throttle', value })
}

function down(event: PointerEvent) {
  if (event.button !== 0) return
  plate.value?.setPointerCapture(event.pointerId)
  set(valueAt(event.clientY))
}

function move(event: PointerEvent) {
  if (dragging.value === null) return
  set(valueAt(event.clientY))
}

function up() {
  dragging.value = null
}

function reset() {
  send({ name: 'throttle', value: 1 })
}

</script>

<template>
  <!-- The throttle moves the flyer alone, so the train cameras leave it out. -->
  <div
    v-show="state.camera === 'fly'"
    ref="plate"
    class="gauge hud-surface"
    :class="{ 'gauge--idle': !ui.awake.value, 'gauge--away': away }"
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
    @dblclick="reset"
  >
    <span class="hud-label gauge__head">Thr</span>
    <div class="gauge__scale">
      <span class="gauge__value" :style="{ bottom: fill }">{{ label }}</span>
      <div ref="tape" class="gauge__tape">
        <span class="gauge__fill" :style="{ height: fill }" aria-hidden="true" />
        <span class="gauge__cruise" :style="{ bottom: cruise }" aria-hidden="true" />
      </div>
    </div>
    <p class="gauge__speed">
      <span class="gauge__number">{{ speed }}</span><span class="gauge__unit">km/h</span>
    </p>
  </div>
</template>

<style scoped>
.gauge {
  position: absolute;
  right: calc(var(--edge) + env(safe-area-inset-right));
  bottom: calc(var(--edge) + env(safe-area-inset-bottom));
  display: none;
  flex-direction: column;
  align-items: stretch;
  gap: var(--space-2);
  width: 80px;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius);
  cursor: ns-resize;
  pointer-events: auto;
  user-select: none;
  touch-action: none;
  transition:
    opacity var(--slow) ease,
    transform var(--duration-fast) var(--ease-smooth-out),
    visibility 0s;
}

@media (pointer: fine) {
  .gauge {
    display: flex;
  }
}

.gauge--idle {
  opacity: var(--hud-calm);
  transition-duration: 1.2s;
}

.gauge--away {
  opacity: 0;
  visibility: hidden;
  transform: translateX(calc(100% + var(--edge)));
  transition:
    opacity var(--duration-quick) ease-out,
    transform var(--duration-quick) var(--ease-smooth-out),
    visibility 0s linear var(--duration-quick);
}

.gauge__head {
  text-align: right;
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.gauge__scale {
  position: relative;
  height: 140px;
  margin: var(--space-1) 0;
}

.gauge__tape {
  position: absolute;
  top: 0;
  right: var(--space-1);
  bottom: 0;
  width: 8px;
  border-radius: var(--radius-xs);
  background: var(--hud-raised);
  box-shadow: inset 0 0 0 1px var(--hud-border);
  overflow: visible;
}

.gauge__fill {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  border-radius: var(--radius-xs);
  background: var(--red);
  transition: height 0.12s linear;
}

/* Wider than the tape, so the cruise mark shows on the fill too. */
.gauge__cruise {
  position: absolute;
  left: -4px;
  right: -4px;
  height: 2px;
  margin-bottom: -1px;
  border-radius: 1px;
  background: var(--hud-text);
  opacity: 0.75;
}

.gauge__value {
  position: absolute;
  right: 20px;
  margin-bottom: -8px;
  padding: 0 var(--space-1);
  border-radius: var(--radius-xs);
  background: var(--red);
  color: var(--on-red);
  text-shadow: none;
  font-size: var(--text-xs);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 16px;
  white-space: nowrap;
  transition: bottom 0.12s linear;
}

.gauge__value::after {
  content: '';
  position: absolute;
  top: 50%;
  right: -4px;
  margin-top: -4px;
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  border-left: 4px solid var(--red);
}

.gauge__speed {
  display: flex;
  align-items: baseline;
  justify-content: flex-end;
  gap: var(--space-1);
  margin: 0;
  padding-top: var(--space-2);
  border-top: 1px solid var(--hud-border);
}

.gauge__number {
  font-size: var(--text-md);
  line-height: var(--leading-tight);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.gauge__unit {
  color: var(--hud-dim);
  font-size: var(--text-xs);
}
</style>
