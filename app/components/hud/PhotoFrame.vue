<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue'
import { state, type SpotNeed } from '~/engine/api/state'
import { HUD_UI } from '~/data/hud'
import { CHIP_ICONS, postcardChip } from '~/data/postcards'
import { controlDevice } from '~/data/controls'
import { plainControlText } from '~/data/glyphs'

const ui = inject(HUD_UI)!

/** For `npm run hud`: a chip to lay out in place of the engine's, or null for the engine's. */
const pinned = ref<{ near: string; aligned: boolean; need: SpotNeed | '' } | null>(null)
const chip = computed(() => {
  const p = pinned.value
  const device = controlDevice(state.input, state.padFamily)
  return p ? postcardChip(p.near, p.aligned, p.need, device) : postcardChip(state.spotNear, state.spotAligned, state.spotNeed, device)
})
const covered = computed(() => ui.menuOpen.value || ui.sheetOpen.value || ui.journalOpen.value || ui.hintOpen.value || state.photoUrl !== '')
const status = computed(() => {
  const c = chip.value
  if (c.mode === 'ready') return `${c.title}. ${plainControlText(c.cue)}.`
  if (c.mode === 'need') return `${c.title}. ${c.need}.`
  return c.mode === 'spot' ? 'Postcard spot nearby.' : ''
})

type ChipHook = (near: string, aligned: boolean, need: SpotNeed | '') => void
onMounted(() => {
  ;(window as unknown as { __postcardChip?: ChipHook | null }).__postcardChip = (near, aligned, need) => {
    pinned.value = near ? { near, aligned, need } : null
  }
})
onBeforeUnmount(() => {
  ;(window as unknown as { __postcardChip?: ChipHook | null }).__postcardChip = null
})
</script>

<template>
  <!-- Overlaps the view on purpose and takes no input, so the HUD layout test leaves it out.
       No words: a caption in the middle of the view reads as a description of the scene. -->
  <div
    class="frame"
    :class="{ 'frame--on': chip.mode !== 'off', 'frame--ready': chip.mode === 'ready' }"
    data-hud-decor
    aria-hidden="true"
  >
    <span class="frame__corner frame__corner--tl" />
    <span class="frame__corner frame__corner--tr" />
    <span class="frame__corner frame__corner--bl" />
    <span class="frame__corner frame__corner--br" />
  </div>
  <p
    class="postcard hud-surface"
    :class="{ 'postcard--on': chip.mode !== 'off' && !covered, 'postcard--ready': chip.mode === 'ready', 'postcard--pilot': ui.pilotView.value }"
    aria-hidden="true"
  >
    <span class="postcard__main">
      <svg class="postcard__icon" viewBox="0 0 24 24"><path :d="CHIP_ICONS.camera" /></svg>
      <span class="postcard__title">{{ chip.title }}</span>
    </span>
    <span v-if="chip.mode === 'need'" class="postcard__need">
      <svg v-if="chip.needIcon" class="postcard__icon" viewBox="0 0 24 24"><path :d="CHIP_ICONS[chip.needIcon]" /></svg>
      {{ chip.need }}
    </span>
    <span v-if="chip.cue" class="postcard__cue"><HudControlText :text="chip.cue" /></span>
  </p>
  <p class="sr-only" role="status">{{ covered ? '' : status }}</p>
</template>

<style scoped>
/* The sides keep clear of the info panel and the dock, which reach past 18 % on a tablet or phone on its side. */
.frame {
  position: absolute;
  inset: 14% max(18%, var(--dock-space) + 8px) 14% max(18%, var(--panel-space) + 8px);
  opacity: 0;
  transition: opacity 0.8s ease;
  pointer-events: none;
}

@media (pointer: coarse) and (orientation: landscape) {
  .frame {
    top: calc(var(--msg-top) + 72px);
  }
}

@media (pointer: coarse) and (orientation: portrait) {
  .frame {
    inset: calc(var(--msg-top) + 96px) 12% calc(45vh + var(--space-4));
  }
}

.frame--on {
  opacity: 0.45;
}

.frame--ready {
  opacity: 1;
}

.frame__corner {
  position: absolute;
  width: 40px;
  height: 40px;
  border: 0 solid var(--paper);
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.5));
  transition:
    border-color 0.3s ease,
    transform 0.3s ease;
}

.frame--ready .frame__corner {
  border-color: var(--red);
}

.frame__corner--tl {
  top: 0;
  left: 0;
  border-top-width: 3px;
  border-left-width: 3px;
  border-top-left-radius: 10px;
}

.frame__corner--tr {
  top: 0;
  right: 0;
  border-top-width: 3px;
  border-right-width: 3px;
  border-top-right-radius: 10px;
}

.frame__corner--bl {
  bottom: 0;
  left: 0;
  border-bottom-width: 3px;
  border-left-width: 3px;
  border-bottom-left-radius: 10px;
}

.frame__corner--br {
  right: 0;
  bottom: 0;
  border-right-width: 3px;
  border-bottom-width: 3px;
  border-bottom-right-radius: 10px;
}

.frame--ready .frame__corner--tl {
  transform: translate(6px, 6px);
}

.frame--ready .frame__corner--tr {
  transform: translate(-6px, 6px);
}

.frame--ready .frame__corner--bl {
  transform: translate(6px, -6px);
}

.frame--ready .frame__corner--br {
  transform: translate(-6px, -6px);
}

/* `--panel-bottom` covers the taller panel of the pilot view. */
.postcard {
  position: absolute;
  top: calc(var(--panel-bottom) + var(--space-2));
  left: calc(var(--edge) + env(safe-area-inset-left));
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) var(--space-3);
  max-width: min(460px, calc(100vw - var(--dock-space) - 2 * var(--edge)));
  min-height: var(--target);
  margin: 0;
  padding: var(--space-2) var(--space-4) var(--space-2) var(--space-3);
  border-radius: var(--radius-pill);
  font-size: var(--text-sm);
  line-height: 20px;
  opacity: 0;
  visibility: hidden;
  transform: translateY(-4px);
  transition:
    opacity 0.4s ease,
    transform 0.4s ease,
    visibility 0s 0.4s;
  pointer-events: none;
}

.postcard--on {
  opacity: 1;
  visibility: visible;
  transform: none;
  transition:
    opacity 0.4s ease,
    transform 0.4s ease;
}

.postcard--ready {
  padding-right: var(--space-2);
  border-color: var(--red);
}

.postcard__main,
.postcard__need {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.postcard__title {
  font-weight: 600;
}

.postcard__need {
  color: var(--hud-dim);
}

.postcard__icon {
  flex: none;
  width: var(--icon-sm);
  height: var(--icon-sm);
  fill: none;
  stroke: currentColor;
  stroke-width: var(--icon-stroke);
  stroke-linecap: round;
  stroke-linejoin: round;
}

.postcard--ready .postcard__main .postcard__icon {
  color: var(--hud-accent);
}

.postcard__cue {
  flex: none;
  padding: 0 var(--space-2);
  border-radius: var(--radius-pill);
  background: var(--red);
  color: var(--on-red);
  font-size: var(--text-xs);
  font-weight: 700;
  letter-spacing: 0.04em;
  line-height: 24px;
  text-shadow: none;
  text-transform: uppercase;
}

@media (max-width: 640px), (pointer: coarse) {
  .postcard {
    border-radius: var(--radius-lg);
  }
}

@media (pointer: coarse) {
  .postcard {
    top: var(--msg-top);
    left: var(--msg-left);
    max-width: calc(100vw - 2 * var(--edge) - env(safe-area-inset-left) - env(safe-area-inset-right));
  }
}

@media (pointer: coarse) and (orientation: landscape) {
  .postcard {
    right: var(--msg-right);
    width: max-content;
    max-width: calc(100vw - var(--panel-space) - var(--dock-space));
    margin: 0 auto;
  }

  .postcard--pilot {
    top: calc(env(safe-area-inset-top) + var(--edge) + 56px + var(--space-3));
  }
}
</style>

<style>
/* The chip hides while the tip, a ride caption, a notice or the sound chip shares its touch band.
   Not scoped: those siblings are reachable only through `:has` on the HUD box. */
@media (pointer: coarse) {
  .stage__hud:has(> .tip--on, > .caption--on, > .notice--on, > .edge-hint--on, > .chip) > .postcard--on {
    opacity: 0;
    visibility: hidden;
  }
}
</style>
