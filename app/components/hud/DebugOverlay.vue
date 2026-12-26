<script setup lang="ts">
import { computed } from 'vue'
import { state } from '~/engine/api/state'

/** On the WebGPU engine Ultra is its own tier, not a quality level. */
const quality = computed(() => {
  const level = state.tier === 'ultra' ? 'ultra' : state.quality
  return state.qualityAuto ? `auto, ${level}` : level
})
</script>

<template>
  <div class="debug hud-surface">
    <div class="debug__row"><span>fps</span><b>{{ state.fps }}</b></div>
    <div class="debug__row"><span>frame</span><b>{{ state.frameTime.toFixed(1) }} ms</b></div>
    <div class="debug__row"><span>draw calls</span><b>{{ state.drawCalls }}</b></div>
    <div class="debug__row"><span>triangles</span><b>{{ state.triangles.toLocaleString('en-GB') }}</b></div>
    <div class="debug__row"><span>chunks in view</span><b>{{ state.chunksInView }}</b></div>
    <div class="debug__row"><span>render scale</span><b>{{ state.renderScale.toFixed(2) }}</b></div>
    <div v-if="state.tier" class="debug__row"><span>tier</span><b>{{ state.tier }}</b></div>
    <div v-if="state.gpuMs > 0" class="debug__row"><span>GPU</span><b>{{ state.gpuMs.toFixed(2) }} ms</b></div>
    <div v-for="entry in state.gpuPasses" :key="entry.name" class="debug__row debug__row--pass"><span>{{ entry.name }}</span><b>{{ entry.ms.toFixed(2) }} ms</b></div>
    <div v-if="!state.tier" class="debug__row"><span>anti-aliasing</span><b>{{ state.msaaSamples > 0 ? `${state.msaaSamples}x MSAA` : 'off' }}</b></div>
    <div v-if="!state.tier" class="debug__row"><span>detail</span><b>{{ state.detailLevel }}</b></div>
    <div v-if="state.foliageBands" class="debug__row"><span>foliage</span><b>{{ state.foliageBands }}</b></div>
    <div class="debug__row"><span>quality</span><b>{{ quality }}</b></div>
  </div>
</template>

<style scoped>
.debug {
  position: absolute;
  top: calc(12px + env(safe-area-inset-top));
  right: calc(148px + env(safe-area-inset-right));
  min-width: 196px;
  padding: 10px 12px;
  border-radius: 10px;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.6;
  pointer-events: none;
  user-select: none;
}

.debug__row {
  display: flex;
  justify-content: space-between;
  gap: 16px;
}

.debug__row span {
  color: var(--hud-dim);
}

.debug__row--pass span {
  padding-left: 8px;
}

.debug__row b {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
</style>
