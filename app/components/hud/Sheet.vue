<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import { state } from '~/engine/api/state'
import { CAMERA_STEPS, cameraStep, ENGINE_COMMAND, HUD_UI, nextCameraCommand, PLACES } from '~/data/hud'
import { HUD_ICONS, type HudIcon } from '~/data/icons'
import { dragToDismiss } from '~/data/sheetDrag'

const send = inject(ENGINE_COMMAND)!
const ui = inject(HUD_UI)!
const page = ref<'tiles' | 'places'>('tiles')
watch(ui.sheetOpen, (open) => open || (page.value = 'tiles'))

const step = computed(() => cameraStep(state.camera, state.following))
const STEP_ICONS: Record<string, HudIcon> = { Flight: 'flight', Follow: 'follow', Ride: 'ride' }

function close() {
  ui.sheetOpen.value = false
}

function drag(event: PointerEvent) {
  const sheet = document.getElementById('hud-sheet')
  if (sheet) dragToDismiss(event, sheet, close)
}

function openMap() {
  close()
  ui.mapOpen.value = true
}

function openJournal() {
  close()
  ui.journalOpen.value = true
}

function pause() {
  close()
  send({ name: 'pause', on: true })
}

function showHelp() {
  close()
  ui.hintOpen.value = true
  ui.hintSerial.value++
}

function openSettings() {
  close()
  ui.menuOpen.value = true
}

function switchFlyer() {
  close()
  send({ name: 'eagle' })
}

function place(index: number) {
  close()
  send({ name: 'preset', index })
}
</script>

<template>
  <!-- The wrap carries no motion of its own, so the times are given here. -->
  <Transition name="sheet" :duration="{ enter: 400, leave: 250 }">
  <div v-if="ui.sheetOpen.value" class="sheet-wrap" @click.self="close">
    <section id="hud-sheet" class="sheet hud-surface" role="dialog" :aria-label="page === 'places' ? 'Places' : 'Menu'">
      <header class="sheet__head" @pointerdown="drag">
        <button v-if="page === 'places'" type="button" class="hud-round" aria-label="Back to the menu" @click="page = 'tiles'">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.back" /></svg>
        </button>
        <h2 class="sheet__title">{{ page === 'places' ? 'Places' : 'Menu' }}</h2>
        <button type="button" class="hud-round sheet__close" aria-label="Close the menu" @click="close">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.close" /></svg>
        </button>
      </header>
      <div v-if="page === 'tiles'" class="sheet__tiles">
        <button type="button" class="sheet__tile sheet__map" @click="openMap">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.map" /></svg>
          <span class="sheet__name">Map</span>
        </button>
        <button type="button" class="sheet__tile" aria-controls="hud-journal" @click="openJournal">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.journal" /></svg>
          <span class="sheet__name">Journal</span>
        </button>
        <button v-if="!state.eagle" type="button" class="sheet__tile" @click="page = 'places'">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.places" /></svg>
          <span class="sheet__name">Places</span>
        </button>
        <button type="button" class="sheet__tile sheet__pause" @click="pause">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.pause" /></svg>
          <span class="sheet__name">Pause</span>
        </button>
        <button v-if="state.eagle" type="button" class="sheet__tile sheet__camera" aria-label="Camera: change the eagle's view" @click="send({ name: 'eagleView' })">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.view" /></svg>
          <span class="sheet__camera-text">
            <span class="hud-label">Camera</span>
            <span class="sheet__name">Eagle view</span>
          </span>
        </button>
        <button
          v-else
          type="button"
          class="sheet__tile sheet__camera"
          :class="{ 'sheet__tile--glow': ui.rideGlow.value }"
          :aria-label="`Camera: ${step}. Tap for ${CAMERA_STEPS[(CAMERA_STEPS.indexOf(step) + 1) % CAMERA_STEPS.length]}`"
          @click="send({ name: nextCameraCommand(step) })"
        >
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS[STEP_ICONS[step]!]" /></svg>
          <span class="sheet__camera-text">
            <span class="hud-label">Camera</span>
            <span class="sheet__name">{{ step }}</span>
            <span class="sheet__steps" aria-hidden="true">
              <span v-for="name in CAMERA_STEPS" :key="name" class="sheet__step" :class="{ 'sheet__step--on': name === step }" />
            </span>
          </span>
        </button>
        <button type="button" class="sheet__tile sheet__flyer" @click="switchFlyer">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="state.eagle ? HUD_ICONS.drone : HUD_ICONS.eagle" /></svg>
          <span class="sheet__name">{{ state.eagle ? 'Fly the drone' : 'Fly the eagle' }}</span>
        </button>
        <button type="button" class="sheet__tile" @click="showHelp">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.help" /></svg>
          <span class="sheet__name">Help</span>
        </button>
        <button type="button" class="sheet__tile sheet__settings" aria-controls="hud-menu" @click="openSettings">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="HUD_ICONS.settings" /></svg>
          <span class="sheet__name">Settings</span>
        </button>
      </div>
      <ul v-else class="sheet__places">
        <li v-for="(name, index) in PLACES" :key="name">
          <button type="button" class="sheet__place" @click="place(index)">
            <span class="sheet__number">{{ index + 1 }}</span>{{ name }}
          </button>
        </li>
      </ul>
    </section>
  </div>
  </Transition>
</template>

<style scoped>
.sheet-wrap {
  position: absolute;
  inset: 0;
  z-index: 8;
  pointer-events: auto;
}

.sheet {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  width: min(100%, 480px);
  max-height: 100%;
  margin: 0 auto;
  overflow: auto;
  padding: var(--space-3) calc(var(--space-4) + env(safe-area-inset-right)) calc(var(--space-4) + env(safe-area-inset-bottom))
    calc(var(--space-4) + env(safe-area-inset-left));
  border-width: 1px 1px 0;
  border-radius: var(--radius-lg) var(--radius-lg) 0 0;
  background: var(--hud-panel-strong);
}

.sheet::before {
  content: '';
  position: absolute;
  top: 6px;
  left: 50%;
  width: 36px;
  height: 4px;
  margin-left: -18px;
  border-radius: 2px;
  background: var(--hud-pressed);
}

.sheet-enter-active .sheet {
  transition:
    opacity var(--duration-fast) var(--ease-smooth-out),
    transform var(--duration-slow) var(--ease-spring);
}

.sheet-leave-active .sheet {
  transition:
    opacity var(--duration-fast) var(--ease-smooth-out),
    transform var(--duration-fast) var(--ease-smooth-out);
}

.sheet-enter-from .sheet {
  opacity: 0;
  transform: translateY(48px);
}

.sheet-leave-to .sheet {
  opacity: 0;
  transform: translateY(96px);
}

.sheet__head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
  touch-action: none;
}

.sheet__title {
  flex: 1;
  margin: 0;
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: 600;
  line-height: var(--leading-tight);
}

.sheet__tiles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  grid-auto-rows: 80px;
  gap: var(--space-2);
}

.sheet__tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-width: 0;
  padding: var(--space-2);
  border: 0;
  border-radius: var(--radius);
  background: var(--hud-raised);
  color: var(--hud-text);
  font: inherit;
  cursor: pointer;
  touch-action: manipulation;
  transition:
    background-color var(--duration-quick) ease-out,
    transform var(--duration-quick) var(--ease-smooth-out);
}

.sheet__tile .hud-icon {
  width: var(--icon-lg);
  height: var(--icon-lg);
}

.sheet__tile:active {
  background: var(--hud-pressed);
  transform: scale(0.96);
}

@media (hover: hover) {
  .sheet__tile:hover {
    background: var(--hud-pressed);
  }
}

.sheet__name {
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: var(--leading-tight);
  white-space: nowrap;
}

.sheet__camera {
  grid-column: span 2;
  flex-direction: row;
  justify-content: flex-start;
  gap: var(--space-3);
  padding: 0 var(--space-4);
  text-align: left;
}

.sheet__camera-text {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.sheet__camera .sheet__name {
  font-size: var(--text-md);
}

.sheet__steps {
  display: flex;
  gap: var(--space-1);
}

.sheet__step {
  width: 16px;
  height: 4px;
  border-radius: 2px;
  background: var(--hud-border);
}

.sheet__step--on {
  background: var(--red);
}

.sheet__tile--glow {
  animation: tile-glow 1.2s ease-in-out 2;
}

@keyframes tile-glow {
  50% {
    box-shadow: 0 0 0 4px var(--red);
  }
}

.sheet__places {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.sheet__place {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: var(--target-lg);
  padding: 0 var(--space-4) 0 var(--space-3);
  border: 0;
  border-radius: var(--radius);
  background: var(--hud-raised);
  color: var(--hud-text);
  font: inherit;
  font-size: var(--text-md);
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
  transition:
    background-color var(--duration-quick) ease-out,
    transform var(--duration-quick) var(--ease-smooth-out);
}

.sheet__place:active {
  background: var(--hud-pressed);
  transform: scale(0.98);
}

.sheet__number {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--red);
  color: var(--on-red);
  font-size: var(--text-xs);
  font-weight: 700;
  text-shadow: none;
}

@media (orientation: landscape) {
  .sheet {
    top: 0;
    left: auto;
    width: calc(248px + env(safe-area-inset-right));
    max-height: none;
    margin: 0;
    padding: calc(var(--edge) + env(safe-area-inset-top)) calc(var(--edge) + env(safe-area-inset-right)) calc(var(--edge) + env(safe-area-inset-bottom))
      var(--space-4);
    border-width: 0 0 0 1px;
    border-radius: var(--radius-lg) 0 0 var(--radius-lg);
  }

  .sheet::before {
    display: none;
  }

  .sheet-enter-from .sheet {
    transform: translateX(48px);
  }

  .sheet-leave-to .sheet {
    transform: translateX(96px);
  }

  .sheet__tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-auto-rows: 64px;
  }

  .sheet__tile {
    gap: var(--space-1);
  }

  .sheet__tile .hud-icon {
    width: var(--icon);
    height: var(--icon);
  }
}
</style>
