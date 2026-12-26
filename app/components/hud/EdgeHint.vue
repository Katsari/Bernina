<script setup lang="ts">
import { state } from '~/engine/api/state'
</script>

<template>
  <!-- Always in the DOM so the opacity transition runs both ways; hidden from assistive tech while faded out. -->
  <p class="edge-hint hud-surface" :class="{ 'edge-hint--on': state.turningBack }" :aria-hidden="!state.turningBack" role="status">
    <svg class="edge-hint__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14l-5-5 5-5M4 9h10a6 6 0 0 1 0 12h-3" /></svg>
    Turning back toward the Bernina line
  </p>
</template>

<style scoped>
.edge-hint {
  position: absolute;
  top: 18%;
  left: 50%;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--target);
  margin: 0;
  padding: var(--space-2) var(--space-4) var(--space-2) var(--space-3);
  transform: translate(-50%, 6px);
  border-radius: var(--radius-pill);
  font-size: var(--text-md);
  font-weight: 600;
  line-height: var(--leading-tight);
  white-space: nowrap;
  opacity: 0;
  transition:
    opacity 0.8s ease,
    transform 0.8s ease;
  pointer-events: none;
  user-select: none;
}

.edge-hint--on {
  opacity: 1;
  transform: translate(-50%, 0);
}

.edge-hint__icon {
  flex: none;
  width: var(--icon-sm);
  height: var(--icon-sm);
  fill: none;
  stroke: var(--hud-accent);
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

@media (max-width: 480px) {
  .edge-hint {
    max-width: calc(100vw - 2 * var(--space-4));
    font-size: var(--text-sm);
    white-space: normal;
  }
}

@media (pointer: coarse) {
  .edge-hint {
    top: var(--msg-top);
    right: var(--msg-right);
    left: var(--msg-left);
    width: fit-content;
    max-width: none;
    margin: 0 auto;
    transform: translateY(6px);
  }

  .edge-hint--on {
    transform: none;
  }
}
</style>
