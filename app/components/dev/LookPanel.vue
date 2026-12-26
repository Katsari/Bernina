<script setup lang="ts">
/**
 * The live tuning panel, dev server only: a slider for every number, a
 * colour picker for every colour and a switch for every boolean in the
 * three look files, grouped by file and section. Edits show at once; Save
 * writes them into the files.
 */
import { computed, ref } from 'vue'
import { sliderRange, useLookPanel, type LookEntry, type LookFileName } from '~/dev/look-panel/use-look-panel'

const { files, status, dirty, load, edit, save } = useLookPanel()
const open = ref(false)

/** Each file's entries split by their first path segment, so `kuwahara.radius` sits under "kuwahara". */
const sections = computed(() =>
  files.value.map(({ file, entries }) => {
    const groups = new Map<string, LookEntry[]>()
    for (const entry of entries) {
      const dot = entry.path.indexOf('.')
      const name = dot < 0 ? '' : entry.path.slice(0, dot)
      groups.set(name, [...(groups.get(name) ?? []), entry])
    }
    return { file, groups: [...groups.entries()] }
  }),
)

const glowOrder = computed(() => files.value.find((f) => f.file === 'frame')?.entries.find((e) => e.path === 'glow.beforePaint'))

function label(entry: LookEntry): string {
  const dot = entry.path.indexOf('.')
  return dot < 0 ? entry.path : entry.path.slice(dot + 1)
}

function step(entry: LookEntry): number {
  const [low, high] = sliderRange(entry)
  return (high - low) / 200
}

function onNumber(file: LookFileName, entry: LookEntry, event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(value)) edit(file, entry, value)
}

async function toggle(): Promise<void> {
  open.value = !open.value
  // Read on every opening, so values saved from another tab or by hand show.
  if (open.value && !dirty.value) await load()
}
</script>

<template>
  <div class="look-panel" :class="{ 'look-panel--open': open }" @keydown.stop @keyup.stop>
    <button class="look-panel__tab" type="button" @click="toggle">{{ open ? 'Close look' : 'Look' }}</button>
    <div v-if="open" class="look-panel__body">
      <div class="look-panel__bar">
        <button type="button" :disabled="!dirty" @click="save">Save to files</button>
        <button type="button" @click="load">Reload from files</button>
        <span class="look-panel__status">{{ status || (dirty ? 'unsaved changes' : '') }}</span>
      </div>
      <label v-if="glowOrder" class="look-panel__switch">
        <input type="checkbox" :checked="glowOrder.value === true" @change="edit('frame', glowOrder, ($event.target as HTMLInputElement).checked)">
        Glow before the paint (off: after the grade)
      </label>
      <details v-for="section in sections" :key="section.file" open>
        <summary>{{ section.file }}</summary>
        <p v-if="section.groups.length === 0" class="look-panel__empty">No values yet.</p>
        <fieldset v-for="[group, entries] in section.groups" :key="group">
          <legend v-if="group">{{ group }}</legend>
          <div v-for="entry in entries" :key="entry.path" class="look-panel__row" :title="entry.comment">
            <span class="look-panel__name">{{ label(entry) }}</span>
            <template v-if="typeof entry.value === 'number'">
              <input
                type="range"
                :min="sliderRange(entry)[0]"
                :max="sliderRange(entry)[1]"
                :step="step(entry)"
                :value="entry.value"
                @input="onNumber(section.file, entry, $event)"
              >
              <input class="look-panel__number" type="number" :step="step(entry)" :value="entry.value" @change="onNumber(section.file, entry, $event)">
            </template>
            <input v-else-if="typeof entry.value === 'boolean'" type="checkbox" :checked="entry.value" @change="edit(section.file, entry, ($event.target as HTMLInputElement).checked)">
            <input v-else type="color" :value="entry.value" @input="edit(section.file, entry, ($event.target as HTMLInputElement).value)">
          </div>
        </fieldset>
      </details>
    </div>
  </div>
</template>

<style scoped>
.look-panel {
  position: fixed;
  top: 8px;
  left: 8px;
  z-index: 10000;
  font: 12px/1.3 system-ui, sans-serif;
  color: #eee;
}

.look-panel__tab {
  padding: 4px 10px;
  border: 1px solid #555;
  border-radius: 4px;
  background: rgb(20 20 24 / 85%);
  color: inherit;
  cursor: pointer;
}

.look-panel__body {
  width: 360px;
  max-height: calc(100vh - 48px);
  margin-top: 6px;
  padding: 8px;
  overflow-y: auto;
  border: 1px solid #444;
  border-radius: 6px;
  background: rgb(20 20 24 / 92%);
}

.look-panel__bar {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-bottom: 8px;
}

.look-panel__status {
  opacity: 0.7;
}

.look-panel__switch {
  display: block;
  margin-bottom: 8px;
}

.look-panel summary {
  font-weight: 600;
  cursor: pointer;
}

.look-panel fieldset {
  margin: 6px 0;
  border: 1px solid #333;
}

.look-panel__row {
  display: grid;
  grid-template-columns: 110px 1fr 64px;
  gap: 6px;
  align-items: center;
}

.look-panel__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.look-panel__number {
  width: 64px;
}

.look-panel__empty {
  opacity: 0.6;
}
</style>
