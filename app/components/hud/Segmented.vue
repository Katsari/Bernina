<script setup lang="ts">
import { computed } from 'vue'

/** As tabs, one tab is in the Tab order and the arrow keys move between them; otherwise a radio group. */
export interface SegmentOption {
  id: string
  label: string
  icon?: string
  disabled?: boolean
}

const props = defineProps<{
  options: readonly SegmentOption[]
  selected: string
  label: string
  tabs?: boolean
  /** With `tabs`: each tab is `<idPrefix>-<id>` and controls `<idPrefix>-panel-<id>`. */
  idPrefix?: string
}>()
const emit = defineEmits<{ pick: [id: string] }>()
const index = computed(() => props.options.findIndex((option) => option.id === props.selected))

function onKey(event: KeyboardEvent) {
  if (!props.tabs) return
  const count = props.options.length
  const moves: Record<string, number> = { ArrowLeft: index.value - 1, ArrowRight: index.value + 1, Home: 0, End: count - 1 }
  const to = moves[event.key]
  if (to === undefined) return
  // Kept from the window, where the arrow keys would turn the flyer.
  event.preventDefault()
  event.stopPropagation()
  const option = props.options[(to + count) % count]!
  emit('pick', option.id)
  document.getElementById(`${props.idPrefix}-${option.id}`)?.focus()
}
</script>

<template>
  <div
    class="seg"
    :class="{ 'seg--icons': options.some((option) => option.icon) }"
    :role="tabs ? 'tablist' : 'radiogroup'"
    :aria-label="label"
    :style="{ '--count': options.length, '--index': Math.max(index, 0) }"
    @keydown="onKey"
  >
    <span v-if="index >= 0" class="seg__pill" aria-hidden="true" />
    <button
      v-for="option in options"
      :id="tabs ? `${idPrefix}-${option.id}` : undefined"
      :key="option.id"
      type="button"
      :role="tabs ? 'tab' : 'radio'"
      class="seg__option"
      :class="{ 'seg__option--on': option.id === selected }"
      :aria-selected="tabs ? option.id === selected : undefined"
      :aria-checked="tabs ? undefined : option.id === selected"
      :aria-controls="tabs ? `${idPrefix}-panel-${option.id}` : undefined"
      :tabindex="tabs && option.id !== selected ? -1 : undefined"
      :data-pad-start="tabs && option.id === selected ? '' : undefined"
      :disabled="option.disabled"
      @click="emit('pick', option.id)"
    >
      <svg v-if="option.icon" class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path :d="option.icon" /></svg>
      <span class="seg__name">{{ option.label }}</span>
    </button>
  </div>
</template>

<style scoped>
/* Equal columns, so the pill moves by whole widths and needs no measuring. */
.seg {
  position: relative;
  display: grid;
  grid-template-columns: repeat(var(--count), minmax(0, 1fr));
  padding: 3px;
  border-radius: var(--radius-sm);
  background: var(--hud-raised);
}

.seg__pill {
  position: absolute;
  top: 3px;
  bottom: 3px;
  left: 3px;
  width: calc((100% - 6px) / var(--count));
  border-radius: var(--radius-xs);
  background: var(--hud-selected);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
  transform: translateX(calc(var(--index) * 100%));
  transition: transform var(--duration-fast) var(--ease-smooth-out);
  pointer-events: none;
}

.seg__option {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: 0;
  min-height: 30px;
  padding: 0 var(--space-1);
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--hud-dim);
  font: inherit;
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: var(--leading-tight);
  cursor: pointer;
  touch-action: manipulation;
  transition:
    color var(--duration-quick) ease-out,
    transform var(--duration-quick) var(--ease-smooth-out);
}

.seg--icons .seg__option {
  min-height: 52px;
  padding: var(--space-1);
}

.seg--icons .seg__name {
  font-size: var(--text-xs);
}

.seg__name {
  max-width: 100%;
  overflow-wrap: anywhere;
  text-align: center;
}

@media (hover: hover) {
  .seg__option:hover:not(:disabled) {
    color: var(--hud-text);
  }
}

.seg__option:active:not(:disabled) {
  transform: scale(0.96);
}

.seg__option--on {
  color: var(--hud-text);
}

.seg__option--on .hud-icon {
  color: var(--hud-accent);
}

.seg__option:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

/* Keyboard and controller focus sit inside the track, which clips nothing. */
.seg__option:focus-visible,
.seg__option[data-pad-focus] {
  outline-offset: -2px;
}

@media (pointer: coarse) {
  .seg__option {
    min-height: var(--target);
  }
}

@media (prefers-reduced-motion: reduce) {
  .seg__pill {
    transition: none;
  }
}
</style>
