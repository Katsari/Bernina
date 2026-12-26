<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { state } from '~/engine/api/state'
import { HUD_ICONS } from '~/data/icons'
import { controlDevice, isPad } from '~/data/controls'
import { mapButton, padToken } from '~/engine/flight/pad-map'

const touch = matchMedia('(pointer: coarse)').matches

// The engine already holds time still and fades the sound; the page decides what each choice does.
const emit = defineEmits<{ resume: []; map: []; controls: []; menu: []; retry: []; leaveRace: [] }>()
// With mouse steering on, a click anywhere but Map and Menu resumes, and
// the page captures the cursor again in that same click.
const props = defineProps<{ capture?: boolean; race?: boolean }>()

function clicked(event: MouseEvent) {
  const onButton = event.target instanceof Element && event.target.closest('button') !== null
  if (event.target === event.currentTarget || (props.capture && !onButton)) emit('resume')
}
const resume = ref<HTMLButtonElement | null>(null)
const device = computed(() => controlDevice(state.input, state.padFamily))
const keys = computed(() => {
  const d = device.value
  if (isPad(d)) return { resume: padToken(d, 'start'), map: padToken(d, mapButton(d)), glyphs: true }
  return d === 'keyboard' ? { resume: 'Esc', map: 'M', controls: '?', glyphs: false } : null
})

onMounted(() => resume.value?.focus({ preventScroll: true }))
</script>

<template>
  <div class="pause" :class="{ 'pause--capture': capture }" role="dialog" aria-modal="true" aria-labelledby="pause-title" @click="clicked">
    <section class="pause__card hud-surface">
      <h2 id="pause-title" class="pause__title">Paused</h2>
      <p class="pause__note">Trains, weather and the clock wait for you.</p>
      <div class="pause__actions">
        <button ref="resume" type="button" class="pause__button pause__button--main pause__resume" @click="emit('resume')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" /></svg>
          Resume
        </button>
        <template v-if="race">
          <button type="button" class="pause__button pause__retry" @click="emit('retry')">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12a7 7 0 1 0 2.1-5 M5 4.5v4h4" /></svg>
            Retry
          </button>
          <button type="button" class="pause__button pause__leave" @click="emit('leaveRace')">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 5h5v14h-5 M10 8l-4 4 4 4 M6 12h10" /></svg>
            Leave race
          </button>
        </template>
        <button type="button" class="pause__button pause__map" @click="emit('map')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 6.5l5.5-2.2 6 2.2 5.5-2.2v13.2l-5.5 2.2-6-2.2-5.5 2.2z M9 4.3v13.2 M15 6.5v13.2" /></svg>
          Map
        </button>
        <button type="button" class="pause__button pause__controls" @click="emit('controls')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5h17v10h-17z M7 11h1 M10.5 11h1 M14 11h1 M17 11h0.5 M8 14.5h8" /></svg>
          Controls
        </button>
        <button type="button" class="pause__button pause__menu" @click="emit('menu')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="touch ? HUD_ICONS.settings : HUD_ICONS.menu" /></svg>
          {{ touch ? 'Settings' : 'Menu' }}
        </button>
      </div>
      <p v-if="capture && device === 'keyboard'" class="pause__again">Click anywhere to keep flying</p>
      <p v-if="keys && keys.glyphs" class="pause__keys" aria-hidden="true"><HudControlText :text="`${keys.resume} resume ${keys.map} map`" /></p>
      <p v-else-if="keys" class="pause__keys" aria-hidden="true"><kbd>{{ keys.resume }}</kbd> resume <kbd>{{ keys.map }}</kbd> map <kbd>{{ keys.controls }}</kbd> controls</p>
    </section>
  </div>
</template>

<style scoped>
.pause {
  position: absolute;
  inset: 0;
  z-index: 9;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: calc(var(--edge) + env(safe-area-inset-top)) calc(var(--edge) + env(safe-area-inset-right))
    calc(var(--edge) + env(safe-area-inset-bottom)) calc(var(--edge) + env(safe-area-inset-left));
  background: var(--hud-scrim);
  pointer-events: auto;
}

.pause-enter-active,
.pause-enter-active .pause__card {
  transition:
    opacity var(--duration-fast) var(--ease-smooth-out),
    transform var(--duration-fast) var(--ease-smooth-out);
}

.pause-leave-active,
.pause-leave-active .pause__card {
  transition:
    opacity var(--duration-quick) var(--ease-smooth-out),
    transform var(--duration-quick) var(--ease-smooth-out);
}

.pause-enter-from,
.pause-leave-to {
  opacity: 0;
}

.pause-enter-from .pause__card {
  transform: scale(0.96);
}

.pause-leave-to .pause__card {
  transform: scale(0.98);
}

.pause__card {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: min(336px, 100%);
  padding: var(--space-5) var(--space-5) var(--space-4);
  border-radius: var(--radius-lg);
  text-align: center;
}

.pause__title {
  margin: var(--space-1) 0;
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: var(--leading-tight);
}

.pause__note {
  margin: 0 0 var(--space-4);
  color: var(--hud-dim);
  font-size: var(--text-sm);
}

.pause__actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  width: 100%;
}

.pause__button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-height: var(--target-lg);
  padding: 0 var(--space-4);
  border: 0;
  border-radius: var(--radius);
  background: var(--hud-raised);
  color: var(--hud-text);
  font: inherit;
  font-size: var(--text-md);
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
  transition:
    background-color var(--duration-quick) ease-out,
    transform var(--duration-quick) var(--ease-smooth-out);
}

.pause__button:active {
  background: var(--hud-pressed);
  transform: scale(0.97);
}

.pause__button svg {
  width: var(--icon);
  height: var(--icon);
  fill: none;
  stroke: currentColor;
  stroke-width: var(--icon-stroke);
  stroke-linecap: round;
  stroke-linejoin: round;
}

.pause__button--main,
.pause__button--main:active {
  background: var(--red);
  color: var(--on-red);
  text-shadow: none;
}

.pause__button--main svg {
  fill: currentColor;
}

@media (hover: hover) {
  .pause__button:hover {
    background: var(--hud-pressed);
  }

  .pause__button--main:hover {
    background: var(--red-deep);
  }
}

.pause--capture {
  cursor: pointer;
}

.pause__again {
  margin: var(--space-3) 0 0;
  color: var(--hud-text);
  font-size: var(--text-sm);
  font-weight: 600;
}

.pause__keys {
  margin: var(--space-3) 0 0;
  color: var(--hud-dim);
  font-size: var(--text-xs);
}

.pause__keys kbd {
  margin: 0 var(--space-1) 0 var(--space-2);
  padding: 0 var(--space-1);
  border-radius: var(--radius-xs);
  background: var(--hud-pressed);
  font-family: var(--font-ui);
}

.pause__keys kbd:first-child {
  margin-left: 0;
}

@media (pointer: coarse) {
  .pause__keys {
    display: none;
  }
}
</style>
