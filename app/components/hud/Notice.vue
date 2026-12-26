<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { state } from '~/engine/api/state'
import { CAMERA_LABELS } from '~/data/hud'

const SHOW_MS = 4000
const CAMERA_MS = 1800

// Engine notices and the camera name share one slot, newest wins, so the
// two can never stack over each other.
const on = ref(false)
const text = ref('')
const isCamera = ref(false)
let timer: ReturnType<typeof setTimeout> | null = null

function show(message: string, camera: boolean, ms: number) {
  text.value = message
  isCamera.value = camera
  on.value = true
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => (on.value = false), ms)
}

// The serial, not the text, so the same notice twice shows twice.
watch(
  () => state.noticeSerial,
  () => show(state.notice, false, SHOW_MS),
)
watch(
  () => state.camera,
  (camera) => show(`${CAMERA_LABELS[camera] ?? camera} camera`, true, CAMERA_MS),
)
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
})
</script>

<template>
  <p class="notice hud-surface" :class="{ 'notice--on': on, 'notice--camera': isCamera }" :aria-hidden="!on" role="status">
    <span v-if="isCamera" class="notice__icon" aria-hidden="true">
      <svg viewBox="0 0 24 24"><path d="M4 8h3l1.5-2h7L17 8h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
    </span>
    <HudControlText :text="text" />
  </p>
</template>

<style scoped>
.notice {
  position: absolute;
  top: 28%;
  left: 50%;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  max-width: calc(100vw - 160px);
  min-height: var(--target);
  margin: 0;
  padding: var(--space-2) var(--space-4);
  transform: translate(-50%, 6px);
  border-radius: var(--radius-pill);
  font-size: var(--text-md);
  line-height: var(--leading-tight);
  text-align: center;
  opacity: 0;
  transition:
    opacity 0.5s ease,
    transform 0.5s ease;
  pointer-events: none;
  user-select: none;
}

.notice--on {
  opacity: 1;
  transform: translate(-50%, 0);
}

.notice--camera {
  font-weight: 600;
  letter-spacing: 0.02em;
}

.notice__icon {
  display: inline-flex;
  color: var(--hud-accent);
}

.notice__icon svg {
  width: var(--icon-sm);
  height: var(--icon-sm);
  fill: none;
  stroke: currentColor;
  stroke-width: var(--icon-stroke);
  stroke-linejoin: round;
}

@media (pointer: coarse) {
  .notice {
    top: calc(var(--msg-top) + var(--target) + var(--space-2));
    right: var(--msg-right);
    left: var(--msg-left);
    width: fit-content;
    max-width: none;
    margin: 0 auto;
    text-align: left;
    transform: translateY(6px);
  }

  .notice--on {
    transform: none;
  }
}
</style>
