<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive } from 'vue'
import { state } from '~/engine/api/state'
import { placeCaption, PlaceTracker } from '~/data/place'

/** Milliseconds between readings of the nearest station. */
const TICK_MS = 250

const tracker = new PlaceTracker()
const shown = reactive({ ...tracker.shown })
const elevation = computed(() => (Number.isFinite(shown.elevation) ? Math.round(shown.elevation).toLocaleString('en-GB') : ''))

function read() {
  // Under the loading screen the arrival would play unseen.
  if (!state.ready || state.intro !== 'off') return
  if (!tracker.update(state.nearestStation, state.nearestStationElevation, performance.now() / 1000)) return
  Object.assign(shown, tracker.shown)
}

let tick: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  read()
  tick = setInterval(read, TICK_MS)
})
onBeforeUnmount(() => tick && clearInterval(tick))
</script>

<template>
  <!-- Straight on the scene, like a postcard's title; elevation is the station's, not the flyer's. -->
  <div class="place" :class="{ 'place--large': shown.large }">
    <Transition name="place" mode="out-in">
      <p v-if="shown.name" :key="shown.name" class="place__line" aria-live="polite" :aria-label="placeCaption(shown.name, shown.elevation)">
        <span class="place__name">{{ shown.name }}</span>
        <template v-if="elevation"><span class="place__sep"> · </span><span class="place__ele">{{ elevation }} m</span></template>
      </p>
    </Transition>
    <!-- F has no button on a desktop, so the caption is where it shows. -->
    <p v-if="state.following" class="place__tag">Following</p>
  </div>
</template>

<style scoped>
.place {
  position: absolute;
  top: calc(var(--edge) + 4px + env(safe-area-inset-top));
  left: calc(var(--edge) + 4px + env(safe-area-inset-left));
  max-width: calc(100vw - var(--dock-space) - var(--edge) - 4px - env(safe-area-inset-left));
  color: #fbf7ef;
  pointer-events: none;
  user-select: none;
  transform-origin: 0 0;
  transition:
    transform 1.4s var(--ease-smooth-out),
    opacity var(--slow) ease;
}

/* Scaled, not resized, so the settle moves no layout; the narrower box keeps the large name on screen. */
.place--large {
  max-width: calc((100vw - var(--dock-space) - var(--edge) - 4px - env(safe-area-inset-left)) / 1.8);
  transform: scale(1.8);
}

.place__line {
  margin: 0;
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: 600;
  line-height: 1.15;
  letter-spacing: 0.005em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-shadow:
    0 1px 2px rgba(0, 0, 0, 0.55),
    0 0 14px rgba(0, 0, 0, 0.35);
}

.place__sep,
.place__ele {
  font-size: var(--text-md);
  font-weight: 500;
  font-variant-numeric: lining-nums tabular-nums;
  opacity: 0.92;
}

.place__tag {
  display: inline-block;
  margin: var(--space-1) 0 0;
  padding: 0 var(--space-1);
  border-radius: var(--radius-xs);
  background: var(--red);
  color: var(--on-red);
  font-size: var(--text-xs);
  font-weight: 700;
  letter-spacing: 0.06em;
  line-height: 16px;
  text-transform: uppercase;
}

.place-enter-active {
  transition: opacity 1.2s ease;
}

.place-leave-active {
  transition: opacity 0.5s ease;
}

.place-enter-from,
.place-leave-to {
  opacity: 0;
}

/* A phone has no room to grow: the name only fades in, and the elevation takes a line of its own. */
@media (pointer: coarse), (max-width: 640px) {
  .place,
  .place--large {
    max-width: var(--pill-max, calc(100vw - var(--dock-space) - var(--edge) - 4px));
    transform: none;
  }

  .place__line {
    font-size: var(--text-md);
    white-space: normal;
  }

  .place__name {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .place__sep {
    display: none;
  }

  .place__ele {
    font-size: var(--text-sm);
  }
}
</style>
