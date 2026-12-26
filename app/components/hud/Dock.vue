<script setup lang="ts">
import { computed, inject } from 'vue'
import { state } from '~/engine/api/state'
import { ENGINE_COMMAND, HUD_UI } from '~/data/hud'
import { HUD_ICONS } from '~/data/icons'

const send = inject(ENGINE_COMMAND)!
const ui = inject(HUD_UI)!
const touch = matchMedia('(pointer: coarse)').matches
/** The controls help names the button by these words. */
const stance = computed(() => (state.rideSeated ? 'Stand up' : 'Sit down'))

function closeAll() {
  ui.menuOpen.value = false
  ui.sheetOpen.value = false
  ui.journalOpen.value = false
}

function toggleMenu() {
  if (touch) {
    const open = !(ui.sheetOpen.value || ui.menuOpen.value)
    closeAll()
    ui.sheetOpen.value = open
  } else ui.menuOpen.value = !ui.menuOpen.value
}

/** Holding the Photo button this long opens photo mode instead of taking a photo, in milliseconds. */
const HOLD_MS = 500
let holdTimer: ReturnType<typeof setTimeout> | null = null
let held = false

function photoDown() {
  held = false
  holdTimer = setTimeout(() => {
    held = true
    holdTimer = null
    closeAll()
    send({ name: 'photoMode', on: true })
  }, HOLD_MS)
}

function photoCancel() {
  if (holdTimer) clearTimeout(holdTimer)
  holdTimer = null
}

function photoClick() {
  // The click that ends a long press has already opened photo mode.
  if (held) held = false
  else send({ name: 'photo' })
}

function openMap() {
  closeAll()
  ui.mapOpen.value = true
}

function pause() {
  closeAll()
  send({ name: 'pause', on: true })
}

</script>

<template>
  <nav class="dock" :class="{ 'dock--menu': ui.menuOpen.value }" aria-label="Controls">
    <button
      type="button"
      class="dock__button dock__photo dock__button--end"
      :class="{ 'dock__button--on': state.spotAligned && state.spotNeed === '' }"
      aria-label="Take a photo"
      aria-keyshortcuts="P O"
      @pointerdown="photoDown"
      @pointerup="photoCancel"
      @pointerleave="photoCancel"
      @pointercancel="photoCancel"
      @contextmenu.prevent
      @click="photoClick"
    >
      <span class="dock__shutter" aria-hidden="true">
        <svg class="hud-icon" viewBox="0 0 24 24"><path :d="HUD_ICONS.photo" /></svg>
      </span>
      <span class="dock__label">Photo</span>
      <span class="dock__tip" aria-hidden="true">Photo <kbd>P</kbd><span class="dock__or">hold for photo mode</span><kbd>O</kbd></span>
    </button>
    <button
      v-if="state.rideWalking || state.rideSeated"
      type="button"
      class="dock__button dock__stance"
      :aria-label="stance"
      :aria-keyshortcuts="state.rideSeated ? 'W A S D' : 'Space'"
      @click="send({ name: state.rideSeated ? 'stand' : 'sit' })"
    >
      <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="state.rideSeated ? HUD_ICONS.stand : HUD_ICONS.seat" /></svg>
      <span class="dock__label">{{ stance }}</span>
      <span class="dock__tip" aria-hidden="true">{{ stance }} <kbd>{{ state.rideSeated ? 'W A S D' : 'Space' }}</kbd></span>
    </button>
    <button
      type="button"
      class="dock__button dock__map dock__mouse"
      :class="{ 'dock__button--open': ui.mapOpen.value }"
      :aria-expanded="ui.mapOpen.value"
      aria-label="Map"
      aria-keyshortcuts="M"
      @click="openMap"
    >
      <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.map" /></svg>
      <span class="dock__label">Map</span>
      <span class="dock__tip" aria-hidden="true">Map <kbd>M</kbd></span>
    </button>
    <button
      type="button"
      class="dock__button dock__journal dock__mouse dock__button--end"
      :class="{ 'dock__button--open': ui.journalOpen.value }"
      :aria-expanded="ui.journalOpen.value"
      aria-controls="hud-journal"
      aria-label="Journal"
      aria-keyshortcuts="J"
      @click="ui.journalOpen.value = !ui.journalOpen.value"
    >
      <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.journal" /></svg>
      <span class="dock__label">Journal</span>
      <span class="dock__tip" aria-hidden="true">Journal <kbd>J</kbd></span>
    </button>
    <button type="button" class="dock__button dock__pause dock__mouse" aria-label="Pause" aria-keyshortcuts="Escape" @click="pause">
      <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.pause" /></svg>
      <span class="dock__label">Pause</span>
      <span class="dock__tip" aria-hidden="true">Pause <kbd>Esc</kbd></span>
    </button>
    <button
      type="button"
      class="dock__button dock__menu menu__toggle"
      :class="{ 'dock__button--open': ui.menuOpen.value || ui.sheetOpen.value, 'dock__button--glow': ui.rideGlow.value }"
      :aria-expanded="ui.menuOpen.value || ui.sheetOpen.value"
      :aria-controls="touch ? 'hud-sheet' : 'hud-menu'"
      aria-label="Menu"
      @click="toggleMenu"
    >
      <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.menu" /></svg>
      <span class="dock__label">Menu</span>
      <span class="dock__tip" aria-hidden="true">World, view, settings and credits</span>
    </button>
    <HudMenu />
  </nav>
</template>

<style scoped>
.dock {
  position: absolute;
  top: calc(var(--edge) + env(safe-area-inset-top));
  right: calc(var(--edge) + env(safe-area-inset-right));
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  pointer-events: none;
}

.dock > * {
  pointer-events: auto;
}

.dock__button {
  position: relative;
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  width: 56px;
  height: 56px;
  padding: 0;
  border: 0;
  border-radius: var(--radius);
  background: var(--hud-panel);
  -webkit-backdrop-filter: var(--hud-blur);
  backdrop-filter: var(--hud-blur);
  box-shadow: var(--hud-lift);
  color: var(--hud-text);
  font: inherit;
  cursor: pointer;
  touch-action: manipulation;
  transition:
    background-color var(--duration-quick) ease-out,
    color var(--duration-quick) ease-out,
    box-shadow var(--duration-quick) ease-out,
    opacity var(--slow) ease,
    transform var(--duration-quick) var(--ease-smooth-out);
}

.dock__button--end {
  margin-bottom: var(--space-2);
}

.dock__label {
  color: var(--hud-dim);
  white-space: nowrap;
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: var(--leading-tight);
  transition: color var(--duration-quick) ease-out;
}

@media (hover: hover) {
  .dock__button:hover {
    background: linear-gradient(var(--hud-raised), var(--hud-raised)), var(--hud-panel-strong);
    box-shadow:
      inset 0 0 0 1px var(--hud-border),
      var(--hud-lift);
  }

  .dock__button:hover .dock__label {
    color: var(--hud-text);
  }
}

.dock__button:active {
  transform: scale(0.95);
}

.dock__button--open,
.dock__button--open .dock__label {
  color: var(--hud-accent);
}

.dock__button--open::before {
  content: '';
  position: absolute;
  top: 16px;
  bottom: 16px;
  left: 0;
  width: 3px;
  border-radius: 0 var(--radius-xs) var(--radius-xs) 0;
  background: var(--red);
}

.dock__photo,
.dock__photo .dock__label {
  color: var(--on-red);
}

.dock__photo {
  background: var(--red);
  text-shadow: none;
}

@media (hover: hover) {
  .dock__photo:hover {
    background: var(--red-deep);
    box-shadow: var(--hud-lift);
  }

  .dock__photo:hover .dock__label {
    color: var(--on-red);
  }
}

.dock__button--on {
  box-shadow:
    0 0 0 2px var(--paper),
    var(--hud-lift);
  animation: dock-ready 1.6s ease-in-out infinite;
}

@keyframes dock-ready {
  50% {
    box-shadow:
      0 0 0 4px var(--paper),
      var(--hud-lift);
  }
}

.dock__button--glow {
  animation: dock-glow 1.2s ease-in-out 2;
}

@keyframes dock-glow {
  50% {
    box-shadow:
      0 0 0 4px var(--red),
      var(--hud-lift);
  }
}

.dock__shutter {
  display: contents;
}

.dock__tip {
  position: absolute;
  top: 50%;
  right: calc(100% + var(--space-2));
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-sm);
  background: var(--hud-panel-strong);
  box-shadow: var(--hud-lift);
  color: var(--hud-text);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: var(--leading-tight);
  white-space: nowrap;
  opacity: 0;
  visibility: hidden;
  transform: translateY(-50%) scale(var(--scale-small));
  transform-origin: right center;
  pointer-events: none;
}

.dock__or {
  margin-left: var(--space-1);
  color: var(--hud-dim);
  font-weight: 400;
}

kbd {
  min-width: 20px;
  padding: 0 var(--space-1);
  border-radius: var(--radius-xs);
  background: var(--hud-pressed);
  font-family: inherit;
  font-size: var(--text-xs);
  font-weight: 700;
  line-height: 18px;
  text-align: center;
}

@media (hover: hover) {
  .dock__button:hover .dock__tip {
    opacity: 1;
    visibility: visible;
    transform: translateY(-50%);
    transition:
      opacity var(--duration-quick) ease-out var(--duration-micro),
      transform var(--duration-quick) ease-out var(--duration-micro),
      visibility 0s linear var(--duration-micro);
  }
}

.dock__button:focus-visible .dock__tip {
  opacity: 1;
  visibility: visible;
  transform: translateY(-50%);
}

.dock--menu .dock__tip {
  display: none;
}

@media (pointer: coarse) {
  .dock {
    display: contents;
  }

  .dock__button.dock__mouse,
  .dock__label,
  .dock__tip {
    display: none;
  }

  .dock__menu {
    position: absolute;
    top: calc(var(--edge) + env(safe-area-inset-top));
    right: calc(var(--edge) + env(safe-area-inset-right));
    width: var(--target);
    height: var(--target);
    border: 1px solid var(--hud-border);
    border-radius: 50%;
    pointer-events: auto;
  }

  .dock__photo {
    position: absolute;
    right: calc(var(--edge) + env(safe-area-inset-right));
    bottom: calc(var(--edge) + env(safe-area-inset-bottom));
    width: 64px;
    height: 64px;
    margin: 0;
    border: 3px solid var(--hud-text);
    border-radius: 50%;
    background: var(--hud-panel);
    pointer-events: auto;
  }

  /* Left of the Photo shutter and centred on it, below the throttle, so no
     other piece covers it in either orientation. */
  .dock__stance {
    position: absolute;
    right: calc(var(--edge) + env(safe-area-inset-right) + 64px + var(--space-3));
    bottom: calc(var(--edge) + env(safe-area-inset-bottom) + (64px - var(--target)) / 2);
    flex-direction: row;
    gap: var(--space-2);
    width: auto;
    height: var(--target);
    margin: 0;
    padding: 0 var(--space-4) 0 var(--space-3);
    border: 1px solid var(--hud-border);
    border-radius: var(--radius-pill);
    background: var(--hud-panel);
    pointer-events: auto;
  }

  .dock__stance .dock__label {
    display: inline;
    color: var(--hud-text);
    font-size: var(--text-sm);
  }

  .dock__shutter {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 48px;
    border-radius: 50%;
    background: var(--red);
    color: var(--on-red);
    transition: transform var(--duration-quick) var(--ease-smooth-out);
  }

  .dock__photo:active {
    transform: none;
  }

  .dock__photo:active .dock__shutter {
    transform: scale(0.88);
  }

  .dock__button--open::before {
    display: none;
  }

  .dock__photo.dock__button--on {
    border-color: var(--red);
    background: var(--hud-panel);
    box-shadow:
      0 0 0 4px rgba(200, 16, 46, 0.35),
      var(--hud-lift);
    animation: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dock__button--on {
    animation: none;
  }
}
</style>
