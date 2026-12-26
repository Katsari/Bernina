<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { raceLive } from '~/engine/api/state'

// The fade lasts 0.3 s, so it is read every animation frame rather than at the state's 5 Hz.
const cover = ref<HTMLDivElement | null>(null)
let frame = 0
let shown = 0
function read() {
  if (cover.value && raceLive.fade !== shown) {
    shown = raceLive.fade
    cover.value.style.opacity = shown.toFixed(3)
  }
  frame = requestAnimationFrame(read)
}
onMounted(() => (frame = requestAnimationFrame(read)))
onBeforeUnmount(() => cancelAnimationFrame(frame))
</script>

<template>
  <div ref="cover" class="race-fade" aria-hidden="true" />
</template>

<style scoped>
.race-fade {
  position: absolute;
  inset: 0;
  background: #000;
  opacity: 0;
  pointer-events: none;
}
</style>
