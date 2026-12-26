<script setup lang="ts">
import { computed } from 'vue'
import { state } from '~/engine/api/state'
import { controlDevice, say } from '~/data/controls'
// The tap itself unlocks the audio: the engine listens for every gesture on
// the window, so the button needs no handler of its own. A controller's
// buttons are no gesture to the browser, so a pad player needs one click.
const device = computed(() => controlDevice(state.input, state.padFamily))
const label = computed(() => say(device.value, 'Click for sound', 'Tap for sound', () => 'Sound needs one click on the page'))
</script>

<template>
  <button v-if="state.audioLocked && !state.soundMuted && state.intro !== 'ready' && state.intro !== 'loading'" type="button" class="chip hud-surface" :aria-label="label">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 9h4l5-4v14l-5-4H4z M16.5 8.5a5 5 0 0 1 0 7 M19 6a8.5 8.5 0 0 1 0 12" />
    </svg>
    {{ label }}
  </button>
</template>

<style scoped>
.chip {
  position: absolute;
  top: 16%;
  left: 50%;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--target);
  padding: 0 var(--space-4) 0 var(--space-3);
  transform: translateX(-50%);
  border-radius: var(--radius-pill);
  color: var(--hud-text);
  font: inherit;
  font-size: var(--text-md);
  font-weight: 600;
  line-height: var(--leading-tight);
  cursor: pointer;
  pointer-events: auto;
  transition: transform var(--fast) ease;
}

.chip:active {
  background: var(--hud-panel-strong);
}

.chip svg {
  width: var(--icon-sm);
  height: var(--icon-sm);
  fill: none;
  stroke: var(--hud-accent);
  stroke-width: var(--icon-stroke);
  stroke-linecap: round;
  stroke-linejoin: round;
}

@media (pointer: coarse) {
  .chip {
    top: var(--msg-top);
    right: var(--msg-right);
    left: var(--msg-left);
    width: fit-content;
    margin: 0 auto;
    transform: none;
  }
}
</style>
