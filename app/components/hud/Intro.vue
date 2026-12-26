<script setup lang="ts">
import { computed, inject } from 'vue'
import { state } from '~/engine/api/state'
import { BRAND } from '~/data/brand'
import { hasGlyph } from '~/data/glyphs'
import { ENGINE_COMMAND } from '~/data/hud'
import { controlDevice, say } from '~/data/controls'

/** Seconds of the opening flight the title stays up. */
const INTRO_TITLE_SECONDS = 4.5

// The start click also unlocks the audio, which listens on the window.
const send = inject(ENGINE_COMMAND)!
const device = computed(() => controlDevice(state.input, state.padFamily))
const startText = computed(() => say(device.value, 'Click to start', 'Tap to start', (b) => `Press ${b('south')} to start`))
const skipKey = computed(() => say(device.value, ready.value ? 'Esc' : 'any key', '', (b) => b('east')))
const playing = computed(() => state.intro !== 'off')
const ready = computed(() => state.intro === 'ready')
const titled = computed(() => state.intro !== 'playing' || state.introTime < INTRO_TITLE_SECONDS)

function skip() {
  send({ name: 'intro', on: false })
}

function begin() {
  send({ name: 'introPlay' })
}
</script>

<template>
  <Transition name="intro">
    <div v-if="playing" class="intro" data-hud-decor>
      <div class="intro__bar intro__bar--top" aria-hidden="true" />
      <div class="intro__bar intro__bar--bottom" aria-hidden="true" />
      <Transition name="intro-title">
        <div v-if="titled" class="intro__title" role="status">
          <h1 class="intro__name">{{ BRAND.name }}</h1>
          <span class="intro__rule" aria-hidden="true" />
          <p class="intro__tagline">{{ BRAND.tagline }}</p>
        </div>
      </Transition>
      <button v-if="ready" type="button" class="intro__start" @click="begin">
        <span class="intro__prompt"><HudControlText :text="startText" /></span>
      </button>
      <button type="button" class="intro__skip" aria-label="Skip the intro" @click="skip">
        Skip<HudControlText v-if="hasGlyph(skipKey)" :text="skipKey" /><kbd v-else-if="skipKey" class="intro__key">{{ skipKey }}</kbd>
      </button>
    </div>
  </Transition>
</template>

<style scoped>
.intro {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.intro__bar {
  position: absolute;
  left: 0;
  right: 0;
  height: clamp(28px, 9vh, 84px);
  background: rgba(8, 11, 15, 0.92);
  transition: transform 0.9s cubic-bezier(0.2, 0.7, 0.2, 1);
}

.intro__bar--top {
  top: 0;
}

.intro__bar--bottom {
  bottom: 0;
}

.intro__title {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  padding: calc(clamp(28px, 9vh, 84px) + 7vh) var(--space-5) 0;
  background: radial-gradient(ellipse 50% 26% at 50% 26%, rgba(8, 11, 15, 0.45), rgba(8, 11, 15, 0) 100%);
  color: #f5f1e8;
  text-align: center;
  text-shadow: 0 1px 12px rgba(0, 0, 0, 0.45);
}

.intro__name {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(48px, 9vw, 96px);
  font-weight: 600;
  letter-spacing: 0.01em;
  line-height: 1;
}

.intro__rule {
  width: 56px;
  height: 3px;
  margin: var(--space-4) 0;
  border-radius: 2px;
  background: var(--red);
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.3);
}

.intro__tagline {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: 600;
  letter-spacing: 0.02em;
}

.intro__start {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 0 var(--space-5) calc(clamp(28px, 9vh, 84px) + 14vh);
  border: 0;
  background: transparent;
  color: #f5f1e8;
  font: inherit;
  cursor: pointer;
  pointer-events: auto;
}

.intro__prompt {
  padding: var(--space-3) var(--space-5);
  border: 1px solid rgba(245, 241, 232, 0.35);
  border-radius: var(--radius-pill);
  background: rgba(8, 11, 15, 0.55);
  font-size: var(--text-lg);
  font-weight: 600;
  letter-spacing: 0.02em;
  text-shadow: 0 1px 8px rgba(0, 0, 0, 0.4);
  animation: intro-breathe 2.4s ease-in-out infinite;
}

.intro__start:focus-visible .intro__prompt {
  outline: 2px solid var(--red);
  outline-offset: 3px;
}

@keyframes intro-breathe {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.65;
  }
}

.intro__skip {
  position: absolute;
  right: calc(var(--space-4) + env(safe-area-inset-right));
  bottom: calc(max(clamp(28px, 9vh, 84px) / 2 - 22px, 8px) + env(safe-area-inset-bottom));
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--target);
  padding: 0 var(--space-4);
  border: 1px solid rgba(245, 241, 232, 0.28);
  border-radius: var(--radius-pill);
  background: rgba(8, 11, 15, 0.55);
  color: #f5f1e8;
  font: inherit;
  font-size: var(--text-md);
  font-weight: 600;
  cursor: pointer;
  pointer-events: auto;
}

.intro__key {
  padding: 0 var(--space-1);
  border: 1px solid rgba(245, 241, 232, 0.3);
  border-radius: var(--radius-xs);
  color: #d0cbc0;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: 600;
}

@media (hover: hover) {
  .intro__skip:hover {
    border-color: var(--red);
    background: var(--red);
  }

  .intro__skip:hover .intro__key {
    border-color: rgba(255, 255, 255, 0.5);
    color: #fff;
  }
}

.intro__skip:focus-visible {
  outline: 2px solid var(--red);
  outline-offset: 2px;
}

.intro-enter-active,
.intro-leave-active {
  transition: opacity 0.7s ease;
}

.intro-enter-from,
.intro-leave-to {
  opacity: 0;
}

.intro-enter-from .intro__bar--top,
.intro-leave-to .intro__bar--top {
  transform: translateY(-100%);
}

.intro-enter-from .intro__bar--bottom,
.intro-leave-to .intro__bar--bottom {
  transform: translateY(100%);
}

.intro-title-enter-active {
  transition:
    opacity 1.2s ease 0.3s,
    transform 1.6s cubic-bezier(0.2, 0.7, 0.2, 1) 0.3s;
}

.intro-title-leave-active {
  transition: opacity 1.4s ease;
}

.intro-title-enter-from {
  opacity: 0;
  transform: translateY(10px);
}

.intro-title-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .intro__prompt {
    animation: none;
  }

  .intro__bar,
  .intro-title-enter-active {
    transition: opacity 0.4s ease;
  }
}
</style>
