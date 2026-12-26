<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import { state } from '~/engine/api/state'
import { HUD_UI } from '~/data/hud'

const ui = inject(HUD_UI)!

/** Pixels per degree on the tape: 120 degrees across a 240 px tape. */
const PX_PER_DEG = 2
/** Degrees drawn each side of the heading, a little past the tape's edge so no tick pops in. */
const REACH = 80

// The state wraps at 360. The tape strip slides with a short transition,
// so it follows an unwrapped heading: 359 to 1 is a step of 2, not -358.
const unwrapped = ref(state.heading)
watch(
  () => state.heading,
  (next) => {
    const step = ((next - unwrapped.value) % 360 + 540) % 360 - 180
    unwrapped.value += step
  },
)

const LETTERS: Record<number, string> = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }
const ticks = computed(() => {
  const out: { deg: number; label: string; major: boolean }[] = []
  const from = Math.ceil((unwrapped.value - REACH) / 10) * 10
  for (let deg = from; deg <= unwrapped.value + REACH; deg += 10) {
    const compass = ((deg % 360) + 360) % 360
    const label = LETTERS[compass] ?? (compass % 30 === 0 ? String(compass) : '')
    out.push({ deg, label, major: label !== '' })
  }
  return out
})
const strip = computed(() => `translateX(${-unwrapped.value * PX_PER_DEG}px)`)
const heading = computed(() => String(state.heading).padStart(3, '0'))

const station = computed(() => {
  if (Number.isNaN(state.stationBearing)) return null
  const off = ((state.stationBearing - state.heading) % 360 + 540) % 360 - 180
  return Math.max(-1, Math.min(1, off / 60))
})
const stationLeft = computed(() => `calc(50% + ${(station.value ?? 0) * 50}%)`)

/** Degrees past which the horizon shows; below both, the flyer is level and it fades. */
const LEVEL = 3
const manoeuvring = computed(() => Math.abs(state.bank) > LEVEL || Math.abs(state.pitch) > LEVEL)
/** Pitch moves the horizon line 1.5 px a degree, capped so it stays within its box. */
const horizon = computed(() => {
  const shift = Math.max(-30, Math.min(30, state.pitch * 1.5))
  return `translateY(${shift}px) rotate(${state.bank}deg)`
})
const bankPointer = computed(() => `rotate(${Math.max(-45, Math.min(45, state.bank))}deg)`)
</script>

<template>
  <div class="pilot">
    <!-- The controls hint sits in the same top band on a phone on its
         side, and covers the view only for its ten seconds. -->
    <div v-show="!ui.hintOpen.value" class="pilot__tape hud-surface" aria-label="Heading" role="img">
      <div class="pilot__window">
        <div class="pilot__strip" :style="{ transform: strip }">
          <span
            v-for="tick in ticks"
            :key="tick.deg"
            class="pilot__tick"
            :class="{ 'pilot__tick--major': tick.major }"
            :style="{ left: `${tick.deg * PX_PER_DEG}px` }"
          >
            <span v-if="tick.label" class="pilot__letter">{{ tick.label }}</span>
          </span>
        </div>
        <span
          v-if="station !== null"
          class="pilot__station"
          :class="{ 'pilot__station--edge': Math.abs(station) === 1 }"
          :style="{ left: stationLeft }"
          aria-hidden="true"
        />
      </div>
      <span class="pilot__heading">{{ heading }}°</span>
    </div>

    <div class="pilot__attitude" :class="{ 'pilot__attitude--on': manoeuvring }" data-hud-decor aria-hidden="true">
      <svg class="pilot__arc" viewBox="-60 -60 120 70" width="120" height="70">
        <path d="M -42.4 -42.4 A 60 60 0 0 1 42.4 -42.4" />
        <path v-for="a in [-45, -30, -15, 0, 15, 30, 45]" :key="a" :transform="`rotate(${a})`" :d="a === 0 ? 'M 0 -60 L 0 -52' : 'M 0 -60 L 0 -55'" />
        <path class="pilot__pointer" :style="{ transform: bankPointer }" d="M 0 -50 L -4 -43 L 4 -43 Z" />
      </svg>
      <div class="pilot__horizon" :style="{ transform: horizon }" />
      <svg class="pilot__plane" viewBox="-40 -6 80 12" width="80" height="12">
        <path d="M -36 0 L -12 0 L -6 5 L 0 0 L 6 5 L 12 0 L 36 0" />
      </svg>
    </div>
  </div>
</template>

<style scoped>
.pilot__tape {
  position: absolute;
  top: calc(var(--edge) + env(safe-area-inset-top));
  left: 50%;
  width: 260px;
  margin-left: -130px;
  padding: var(--space-1) var(--space-3);
  border-radius: var(--radius);
  pointer-events: none;
  user-select: none;
}

.pilot__window {
  position: relative;
  height: 24px;
  overflow: hidden;
  mask-image: linear-gradient(90deg, transparent, #000 14%, #000 86%, transparent);
}

.pilot__strip {
  position: absolute;
  top: 0;
  left: 50%;
  height: 100%;
  transition: transform 0.2s linear;
}

.pilot__tick {
  position: absolute;
  bottom: 0;
  width: 1px;
  height: 5px;
  background: var(--hud-dim);
}

.pilot__tick--major {
  height: 8px;
  background: var(--hud-text);
}

.pilot__letter {
  position: absolute;
  bottom: 9px;
  left: 50%;
  transform: translateX(-50%);
  color: var(--hud-text);
  font-size: var(--text-xs);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.pilot__station {
  position: absolute;
  bottom: 0;
  width: 8px;
  height: 8px;
  margin-left: -4px;
  border: 2px solid var(--red);
  border-radius: 50%;
  background: var(--paper);
  transition: left 0.2s linear;
}

.pilot__station--edge {
  opacity: 0.6;
}

.pilot__heading {
  position: relative;
  display: block;
  width: 44px;
  margin: var(--space-1) auto 0;
  border-radius: var(--radius-xs);
  background: var(--red);
  color: var(--on-red);
  text-shadow: none;
  font-size: var(--text-xs);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 16px;
  text-align: center;
}

.pilot__heading::before {
  content: '';
  position: absolute;
  top: -4px;
  left: 50%;
  margin-left: -4px;
  border-right: 4px solid transparent;
  border-bottom: 4px solid var(--red);
  border-left: 4px solid transparent;
}

.pilot__attitude {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 160px;
  height: 120px;
  margin: -60px 0 0 -80px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 1.2s ease;
}

.pilot__attitude--on {
  opacity: 0.85;
  transition-duration: 0.3s;
}

.pilot__arc {
  position: absolute;
  top: 0;
  left: 20px;
  overflow: visible;
  fill: none;
  stroke: var(--paper);
  stroke-width: 1.5;
  stroke-linecap: round;
  filter: drop-shadow(0 0 1px rgba(0, 0, 0, 0.6));
}

.pilot__pointer {
  fill: var(--red);
  stroke: none;
  transition: transform 0.2s linear;
}

.pilot__horizon {
  position: absolute;
  top: 70px;
  left: 0;
  width: 160px;
  height: 1.5px;
  background: linear-gradient(90deg, transparent, var(--paper) 20%, var(--paper) 80%, transparent);
  box-shadow: 0 0 2px rgba(0, 0, 0, 0.5);
  transition: transform 0.2s linear;
}

.pilot__plane {
  position: absolute;
  top: 64px;
  left: 40px;
  fill: none;
  stroke: var(--red);
  stroke-width: 2.5;
  stroke-linecap: round;
  stroke-linejoin: round;
  filter: drop-shadow(0 0 1px rgba(0, 0, 0, 0.5));
}

@media (max-height: 500px) {
  .pilot__tape {
    width: 220px;
    margin-left: -110px;
  }
}

/* Upright, the place pill and Menu take the top band, so the tape is left out. */
@media (pointer: coarse) and (orientation: portrait) and (max-height: 1000px) {
  .pilot__tape {
    display: none;
  }
}
</style>
