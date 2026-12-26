<script setup lang="ts">
import { ref } from 'vue'

defineProps<{ on: boolean; label: string; note?: string }>()
const emit = defineEmits<{ toggle: [] }>()
// The thumb's overshoot plays only after a press, not for every switch when the menu first shows.
const pressed = ref(false)

function press() {
  pressed.value = true
  emit('toggle')
}
</script>

<template>
  <button type="button" role="switch" class="menu__switch" :class="{ 'menu__switch--on': on, 'menu__switch--pressed': pressed }" :aria-checked="on" @click="press">
    <span class="menu__text">
      <span class="menu__label">{{ label }}</span>
      <span v-if="note" class="menu__hint">{{ note }}</span>
    </span>
    <span class="knob" aria-hidden="true"><span class="knob__thumb" /></span>
  </button>
</template>

<style scoped>
.menu__switch {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 40px;
  padding: var(--space-2) var(--space-3);
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--hud-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
  transition: background-color var(--duration-quick) ease-out;
}

@media (hover: hover) {
  .menu__switch:hover {
    background: var(--hud-raised);
  }
}

.menu__switch:focus-visible,
.menu__switch[data-pad-focus] {
  outline-offset: -2px;
}

.menu__text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.menu__label {
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: var(--leading-tight);
}

.menu__hint {
  margin-top: 2px;
  color: var(--hud-dim);
  font-size: var(--text-xs);
  line-height: var(--leading-tight);
}

.knob {
  --travel: 16px;
  position: relative;
  flex: none;
  width: 36px;
  height: 20px;
  border-radius: var(--radius-pill);
  background: var(--hud-track);
  transition: background-color var(--duration-quick) ease-out;
}

.knob__thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--paper);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
  translate: 0 0;
}

.menu__switch--on .knob {
  background: var(--red);
}

.menu__switch--on .knob__thumb {
  translate: var(--travel) 0;
}

.menu__switch--pressed.menu__switch--on .knob__thumb {
  animation: knob-on var(--duration-fast) var(--ease-toggle) both;
}

.menu__switch--pressed:not(.menu__switch--on) .knob__thumb {
  animation: knob-off var(--duration-fast) var(--ease-toggle) both;
}

.menu__switch:active .knob__thumb {
  scale: 1.1 0.95;
}

@keyframes knob-on {
  0% {
    translate: 0 0;
  }
  55% {
    translate: calc(var(--travel) + 1px) 0;
  }
  100% {
    translate: var(--travel) 0;
  }
}

@keyframes knob-off {
  0% {
    translate: var(--travel) 0;
  }
  55% {
    translate: -1px 0;
  }
  100% {
    translate: 0 0;
  }
}

@media (pointer: coarse) {
  .menu__switch {
    min-height: var(--target-lg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .knob__thumb {
    animation: none !important;
  }
}
</style>
