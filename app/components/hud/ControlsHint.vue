<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import { state } from '~/engine/api/state'
import { HUD_UI } from '~/data/hud'
import { CONTROL_MODE_NAMES, CONTROL_MODES, controlDevice, controlMode, controlsTable, type ControlMode } from '~/data/controls'
import { hasGlyph } from '~/data/glyphs'

const ui = inject(HUD_UI)!

const current = computed(() => controlMode(state.eagle, state.race.phase))
// Each opening starts on what the player flies now.
const picked = ref<ControlMode | null>(null)
watch([ui.hintOpen, ui.hintSerial], () => (picked.value = null))
const mode = computed(() => picked.value ?? current.value)
const tabs = CONTROL_MODES.map((id) => ({ id, label: CONTROL_MODE_NAMES[id] }))
const table = computed(() => controlsTable(controlDevice(state.input, state.padFamily), mode.value))

function pick(id: string) {
  picked.value = id as ControlMode
}
</script>

<template>
  <div class="hint-wrap">
    <section
      class="hint hud-surface"
      :class="{ 'hint--on': ui.hintOpen.value }"
      :aria-hidden="!ui.hintOpen.value"
      aria-label="Controls"
    >
      <button class="hint__close hud-round" type="button" aria-label="Close the controls" @click="ui.hintOpen.value = false">
        <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
      <h2 class="hint__head hud-label">Controls<span class="hint__device">{{ table.title }}</span></h2>
      <HudSegmented class="hint__tabs" :options="tabs" :selected="mode" label="Controls for" tabs id-prefix="hint-tab" @pick="pick" />
      <dl :id="`hint-tab-panel-${mode}`" class="hint__list" :class="{ 'hint__list--two': table.rows.length > 10 }" role="tabpanel" :aria-labelledby="`hint-tab-${mode}`">
        <div v-for="[key, what] in table.rows" :key="key" class="hint__row">
          <dt><HudControlText v-if="hasGlyph(key)" :text="key" /><kbd v-else-if="table.keys">{{ key }}</kbd><template v-else>{{ key }}</template></dt>
          <dd>{{ what }}</dd>
        </div>
      </dl>
      <p v-if="table.note" class="hint__note">{{ table.note }}</p>
    </section>
  </div>
</template>

<style scoped>
.hint {
  position: absolute;
  left: 50%;
  bottom: calc(var(--space-4) + env(safe-area-inset-bottom));
  width: min(760px, calc(100vw - 2 * var(--space-4)));
  max-height: calc(100vh - 2 * var(--space-4));
  overflow: auto;
  padding: var(--space-3) var(--space-4) var(--space-4);
  transform: translate(-50%, 8px);
  background: var(--hud-panel-strong);
  border-radius: var(--radius-lg);
  font-size: var(--text-sm);
  line-height: var(--leading);
  opacity: 0;
  visibility: hidden;
  transition:
    opacity 1s ease,
    transform 1s ease,
    visibility 0s linear 1s;
  pointer-events: none;
  scrollbar-width: thin;
}

.hint--on {
  opacity: 1;
  visibility: visible;
  transform: translate(-50%, 0);
  transition:
    opacity 0.3s ease,
    transform 0.3s ease;
  pointer-events: auto;
}

.hint__head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 36px;
  margin: 0 0 var(--space-1);
  padding-right: 44px;
}

.hint__device {
  color: var(--hud-dim);
  font-weight: 400;
  text-transform: none;
  letter-spacing: 0;
}

.hint__tabs {
  margin: 0 0 var(--space-2);
}

@media (pointer: fine) and (min-width: 900px) {
  .hint__list--two {
    columns: 2;
    column-gap: var(--space-5);
  }
}

.hint__row {
  break-inside: avoid;
}

.hint__list {
  margin: 0;
}

.hint__row {
  display: grid;
  grid-template-columns: 9.5em 1fr;
  gap: var(--space-2);
  padding: 2px 0;
}

.hint__row dt {
  color: var(--hud-dim);
}

.hint__row dd {
  margin: 0;
}

.hint__note {
  margin: var(--space-2) 0 0;
  color: var(--hud-dim);
}

kbd {
  display: inline-block;
  min-width: 1.6em;
  padding: 0 var(--space-1);
  border: 1px solid var(--hud-border);
  border-bottom-width: 2px;
  border-radius: var(--radius-xs);
  background: var(--hud-raised);
  color: var(--hud-text);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: 700;
  line-height: 18px;
  text-align: center;
}

.hint__close {
  position: absolute;
  top: var(--space-3);
  right: var(--space-3);
  pointer-events: auto;
}

@media (pointer: fine) and (max-height: 500px), (pointer: fine) and (max-width: 640px) {
  .hint {
    left: calc(var(--edge) + env(safe-area-inset-left));
    right: calc(100px + env(safe-area-inset-right));
    bottom: calc(var(--edge) + env(safe-area-inset-bottom));
    width: auto;
    max-height: calc(100vh - 150px);
    transform: none;
    font-size: var(--text-xs);
  }

}

@media (pointer: coarse) {
  .hint {
    top: var(--msg-top);
    right: var(--msg-right);
    bottom: auto;
    left: var(--msg-left);
    width: auto;
    transform: none;
  }

  .hint__head {
    min-height: var(--target);
    padding-right: 52px;
  }

  .hint__row {
    grid-template-columns: 8em 1fr;
    padding: var(--space-1) 0;
  }
}

@media (pointer: coarse) and (orientation: portrait) {
  .hint {
    max-height: calc(55vh - var(--msg-top) - var(--space-3));
  }
}

@media (pointer: coarse) and (orientation: landscape) {
  .hint {
    max-height: calc(40vh - var(--msg-top) - var(--space-3));
    font-size: var(--text-xs);
  }
}

@media (pointer: coarse) and (max-width: 480px) {
  .hint__row {
    grid-template-columns: 1fr;
    gap: 0;
  }
}
</style>
