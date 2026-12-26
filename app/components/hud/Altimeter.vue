<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, reactive } from 'vue'
import { state } from '~/engine/api/state'
import { HUD_UI } from '~/data/hud'
import { Altimeter } from '~/data/altimeter'

const TICK_MS = 100
/** Pixels of tape per metre: a tick every 10 m low over the ground, every 100 m above the sea. */
const SCALE = { ground: 2, sea: 0.2 } as const
const TICK_PX = 20

const ui = inject(HUD_UI)!
const altimeter = new Altimeter()
const view = reactive({ ...altimeter.view })
const away = computed(() => ui.menuOpen.value || ui.journalOpen.value || ui.mapOpen.value || state.paused || state.photoUrl !== '')
const value = computed(() => view.value.toLocaleString('en-GB'))
const label = computed(() => (view.reading === 'ground' ? 'Gnd' : 'Alt'))
const spoken = computed(() => (view.reading === 'ground' ? `${view.value} metres above the ground` : `${view.value} metres above the sea`))
// The tick grid slides with the reading; modulo one tick, so the offset stays small.
const offset = computed(() => `${((view.value * SCALE[view.reading]) % TICK_PX).toFixed(1)}px`)

function read() {
  Object.assign(view, altimeter.update(state.altitude, state.altitudeAboveGround, performance.now() / 1000, state.camera === 'fly' && state.ready, ui.pilotView.value))
}

let tick: ReturnType<typeof setInterval> | null = null
onMounted(() => (tick = setInterval(read, TICK_MS)))
onBeforeUnmount(() => tick && clearInterval(tick))
</script>

<template>
  <div class="altimeter hud-surface" :class="{ 'altimeter--on': view.shown && !away, 'altimeter--eagle': state.eagle }" role="img" :aria-label="spoken" :aria-hidden="!view.shown">
    <span class="hud-label altimeter__head">{{ label }}</span>
    <div class="altimeter__window" aria-hidden="true">
      <span class="altimeter__ticks" :style="{ backgroundPositionY: offset }" />
      <span class="altimeter__value"><span class="altimeter__number">{{ value }}</span><span class="altimeter__unit">m</span></span>
    </div>
  </div>
</template>

<style scoped>
/* Beside the throttle lever, the same height and plate, so the two read as one instrument. */
.altimeter {
  position: absolute;
  right: calc(var(--edge) + 80px + var(--space-2) + env(safe-area-inset-right));
  bottom: calc(var(--edge) + env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  width: 80px;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius);
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  user-select: none;
  transform: translateX(var(--space-2));
  transition:
    opacity var(--slow) ease,
    transform var(--slow) var(--ease-smooth-out),
    visibility 0s linear var(--slow);
}

.altimeter--on {
  opacity: 1;
  visibility: visible;
  transform: none;
  transition:
    opacity var(--slow) ease,
    transform var(--slow) var(--ease-smooth-out),
    visibility 0s;
}

.altimeter__head {
  text-align: right;
}

.altimeter__window {
  position: relative;
  height: 183px;
  overflow: hidden;
  border-radius: var(--radius-xs);
  mask-image: linear-gradient(transparent, #000 22%, #000 78%, transparent);
}

.altimeter__ticks {
  position: absolute;
  inset: -20px 0 -20px auto;
  width: 14px;
  background-image:
    linear-gradient(var(--hud-text), var(--hud-text)),
    repeating-linear-gradient(to bottom, var(--hud-dim) 0 1px, transparent 1px 20px);
  background-size:
    2px 100%,
    100% 20px;
  background-position:
    right 0 top 0,
    0 0;
  background-repeat: no-repeat, repeat;
  opacity: 0.8;
}

.altimeter__value {
  position: absolute;
  top: 50%;
  left: 0;
  right: 0;
  display: flex;
  align-items: baseline;
  justify-content: flex-end;
  gap: 2px;
  padding: 0 var(--space-1);
  border-radius: var(--radius-xs);
  background: var(--hud-panel-strong);
  transform: translateY(-50%);
  white-space: nowrap;
}

.altimeter__number {
  font-size: var(--text-md);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 22px;
}

.altimeter__unit {
  color: var(--hud-dim);
  font-size: var(--text-xs);
}

/*
 * A touch screen keeps the lever's column, which the thumbs leave free: the
 * reading sits over the lever's speed upright, and beside the lever on its side.
 */
@media (pointer: coarse) {
  .altimeter {
    right: calc(var(--edge) + env(safe-area-inset-right));
    bottom: calc(var(--edge) + env(safe-area-inset-bottom) + 64px + var(--space-4) + 176px + 30px);
    flex-direction: row;
    align-items: center;
    justify-content: center;
    gap: var(--space-1);
    width: 64px;
    padding: 2px var(--space-1);
    border-radius: var(--radius-pill);
  }

  .altimeter__window {
    height: auto;
    overflow: visible;
    mask-image: none;
  }

  .altimeter__ticks {
    display: none;
  }

  .altimeter__value {
    position: static;
    padding: 0;
    background: none;
    transform: none;
  }

  .altimeter__number {
    font-size: var(--text-sm);
    line-height: 20px;
  }

  .altimeter__head {
    display: none;
  }
}

@media (pointer: coarse) and (orientation: landscape) {
  .altimeter {
    right: calc(var(--edge) + env(safe-area-inset-right) + 64px + var(--space-1));
    bottom: calc(var(--edge) + env(safe-area-inset-bottom) + 64px + var(--space-4) + 76px);
    width: 56px;
  }
}

/* The eagle has no lever, and its touch buttons take the column beside the speed plate, so the reading sits on the plate. */
@media (pointer: coarse) {
  .altimeter--eagle {
    right: calc(var(--edge) + env(safe-area-inset-right));
    bottom: calc(var(--edge) + env(safe-area-inset-bottom) + 72px);
    width: 64px;
  }
}
</style>
