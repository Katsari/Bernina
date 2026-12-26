<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue'
import { state } from '~/engine/api/state'
import { HUD_UI } from '~/data/hud'

// The flown eagle's speed where the drone's lever stands: the eagle has no throttle to set.
// Read four times a second and rounded to whole km/h, so the digits stay still.
const TICK_MS = 250

const ui = inject(HUD_UI)!
const away = computed(() => ui.menuOpen.value || ui.sheetOpen.value || ui.journalOpen.value || ui.mapOpen.value || state.paused || state.photoUrl !== '')
const speed = ref(0)
let tick: ReturnType<typeof setInterval> | null = null
onMounted(() => (tick = setInterval(() => (speed.value = Math.max(0, Math.round(state.speed))), TICK_MS)))
onBeforeUnmount(() => tick && clearInterval(tick))
</script>

<template>
  <div class="speed hud-surface" :class="{ 'speed--away': away }" role="status" :aria-label="`${speed} kilometres an hour`">
    <span class="hud-label speed__head">Speed</span>
    <span class="speed__value"><span class="speed__number">{{ speed }}</span><span class="speed__unit">km/h</span></span>
  </div>
</template>

<style scoped>
/* Where the throttle gauge stands for the drone, the altimeter's plate beside it. */
.speed {
  position: absolute;
  right: calc(var(--edge) + env(safe-area-inset-right));
  bottom: calc(var(--edge) + env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  width: 80px;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius);
  pointer-events: none;
  user-select: none;
  transition:
    opacity var(--slow) ease,
    visibility 0s;
}

.speed--away {
  opacity: 0;
  visibility: hidden;
  transition:
    opacity var(--duration-quick) ease-out,
    visibility 0s linear var(--duration-quick);
}

.speed__head {
  text-align: right;
}

.speed__value {
  display: flex;
  align-items: baseline;
  justify-content: flex-end;
  gap: 3px;
  color: var(--hud-text);
  font-weight: 600;
  white-space: nowrap;
}

.speed__number {
  font-size: var(--text-md);
  font-variant-numeric: tabular-nums;
}

.speed__unit {
  font-size: var(--text-xs);
  opacity: 0.8;
}
</style>
