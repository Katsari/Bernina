<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue'
import { state } from '~/engine/api/state'
import { HUD_UI } from '~/data/hud'
import { markTouchZonesSeen, shouldShowTouchZones } from '~/data/tips'

/** The hint stays until the first touch, then goes once both halves were used or after this long, in milliseconds. */
const SHOW_MS = 9000

const ui = inject(HUD_UI)!
const wanted = matchMedia('(pointer: coarse)').matches && shouldShowTouchZones(location.search, navigator.webdriver === true)
const done = ref(!wanted)
const used = { left: false, right: false }
let timer: ReturnType<typeof setTimeout> | null = null

const free = computed(
  () => state.ready && state.intro === 'off' && !state.photoMode && !state.paused && !ui.sheetOpen.value && !ui.mapOpen.value && !ui.journalOpen.value && !ui.hintOpen.value,
)
const shown = computed(() => !done.value && free.value)

function finish() {
  if (done.value) return
  done.value = true
  if (timer) clearTimeout(timer)
  markTouchZonesSeen()
}

function onTouch(event: TouchEvent) {
  if (!shown.value) return
  for (const t of event.changedTouches) {
    if (t.clientX < innerWidth / 2) used.left = true
    else used.right = true
  }
  if (used.left && used.right) finish()
  else if (!timer) timer = setTimeout(finish, SHOW_MS)
}

onMounted(() => addEventListener('touchstart', onTouch, { passive: true }))
onBeforeUnmount(() => {
  removeEventListener('touchstart', onTouch)
  if (timer) clearTimeout(timer)
})
</script>

<template>
  <div v-if="wanted" class="zones" :class="{ 'zones--on': shown }" aria-hidden="true">
    <div class="zones__half zones__half--move">
      <p class="zones__label hud-surface">
        <svg class="zones__icon" viewBox="0 0 24 24"><path d="M12 3v18 M3 12h18 M12 3l-2.5 2.5 M12 3l2.5 2.5 M12 21l-2.5-2.5 M12 21l2.5-2.5 M3 12l2.5-2.5 M3 12l2.5 2.5 M21 12l-2.5-2.5 M21 12l-2.5 2.5" /></svg>
        <span class="zones__text"><strong>Move</strong>climb, slide, walk</span>
      </p>
    </div>
    <div class="zones__half zones__half--look">
      <p class="zones__label hud-surface">
        <svg class="zones__icon" viewBox="0 0 24 24"><path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z M12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5" /></svg>
        <span class="zones__text"><strong>Look</strong>steer, look around</span>
      </p>
    </div>
  </div>
</template>

<style scoped>
/* Below the place pill and the Menu button; the right half stops at the throttle column. */
.zones {
  position: absolute;
  inset: calc(env(safe-area-inset-top) + var(--edge) + var(--target) + var(--space-3)) var(--dock-space) calc(env(safe-area-inset-bottom) + var(--edge)) calc(env(safe-area-inset-left) + var(--edge));
  display: flex;
  gap: var(--space-3);
  opacity: 0;
  visibility: hidden;
  transition:
    opacity var(--duration-slow) ease,
    visibility 0s linear var(--duration-slow);
  pointer-events: none;
}

.zones--on {
  opacity: 1;
  visibility: visible;
  transition: opacity var(--duration-slow) ease;
}

.zones__half {
  display: flex;
  flex: 1;
  align-items: flex-end;
  justify-content: center;
  padding-bottom: calc(64px + var(--space-4));
  border: 2px dashed rgba(255, 255, 255, 0.4);
  border-radius: var(--radius-lg);
  background: rgba(20, 30, 40, 0.12);
}

/* The left box ends at the middle of the screen, where the halves meet. */
.zones__half--move {
  flex: none;
  width: calc(50vw - env(safe-area-inset-left) - var(--edge) - var(--space-3) / 2);
}

.zones__label {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  padding: var(--space-2) var(--space-3);
  max-width: calc(100% - 2 * var(--space-2));
  border-radius: var(--radius);
  font-size: var(--text-xs);
  line-height: var(--leading-tight);
}

.zones__text {
  display: grid;
}

.zones__label strong {
  font-size: var(--text-sm);
}

.zones__icon {
  flex: none;
  width: var(--icon);
  height: var(--icon);
  fill: none;
  stroke: var(--hud-accent);
  stroke-width: var(--icon-stroke);
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* Too narrow beside the throttle column, so the right box runs under the lever
   and the labels sit above it. */
@media (orientation: portrait) {
  .zones {
    right: calc(env(safe-area-inset-right) + var(--edge));
  }

  .zones__half {
    align-items: center;
    padding-bottom: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .zones,
  .zones--on {
    transition: none;
  }
}
</style>
