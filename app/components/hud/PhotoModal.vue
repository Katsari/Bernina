<script setup lang="ts">
import { inject } from 'vue'
import { state } from '~/engine/api/state'
import { ENGINE_COMMAND } from '~/data/hud'
import { BRAND } from '~/data/brand'

const send = inject(ENGINE_COMMAND)!
</script>

<template>
  <div v-if="state.photoUrl" class="photo" role="dialog" aria-modal="true" aria-label="Photo" @click.self="send({ name: 'closePhoto' })">
    <figure class="photo__card">
      <img class="photo__image" :src="state.photoUrl" :alt="state.photoResult">
      <figcaption class="photo__caption">{{ state.photoResult }}</figcaption>
      <div class="photo__actions">
        <span class="photo__mark">{{ BRAND.name }}</span>
        <a class="photo__button photo__button--main" :href="state.photoUrl" :download="state.photoTitle">Download</a>
        <button v-if="!state.photoMode" type="button" class="photo__button" title="Frames, filters and a free camera (O)" @click="send({ name: 'photoMode', on: true })">Photo mode</button>
        <button type="button" class="photo__button" @click="send({ name: 'closePhoto' })">{{ state.photoMode ? 'Back' : 'Close' }}</button>
      </div>
    </figure>
  </div>
</template>

<style scoped>
.photo {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: calc(var(--edge) + env(safe-area-inset-top)) calc(var(--edge) + env(safe-area-inset-right))
    calc(var(--edge) + env(safe-area-inset-bottom)) calc(var(--edge) + env(safe-area-inset-left));
  background: var(--hud-scrim);
  -webkit-backdrop-filter: blur(3px);
  backdrop-filter: blur(3px);
  pointer-events: auto;
  animation: photo-in 0.35s ease;
}

.photo__card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  max-width: min(960px, 100%);
  max-height: 100%;
  margin: 0;
  padding: var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--paper);
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.35);
  color: var(--ink);
  animation: photo-card-in 0.3s cubic-bezier(0.2, 0.8, 0.2, 1);
}

.photo__image {
  display: block;
  min-height: 0;
  max-width: 100%;
  max-height: calc(100vh - 160px);
  object-fit: contain;
  border-radius: var(--radius-xs);
}

.photo__caption {
  padding: 0 var(--space-1);
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-weight: 500;
  line-height: var(--leading);
}

.photo__caption::before {
  content: '';
  display: block;
  width: 28px;
  height: 3px;
  margin-bottom: var(--space-2);
  border-radius: 2px;
  background: var(--red);
}

.photo__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--space-2);
}

.photo__mark {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding-left: var(--space-1);
  margin-right: auto;
  color: var(--ink-dim);
  font-family: var(--font-display);
  font-size: var(--text-sm);
  font-weight: 600;
}

.photo__mark::before {
  content: '';
  width: 3px;
  height: 12px;
  border-radius: 2px;
  background: var(--red);
}

.photo__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 104px;
  min-height: var(--target-lg);
  padding: 0 var(--space-4);
  border: 1px solid var(--paper-edge);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--ink);
  font: inherit;
  font-size: var(--text-md);
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
  transition:
    background-color var(--fast) ease,
    transform var(--fast) ease;
}

@media (hover: hover) {
  .photo__button:hover {
    background: var(--paper-edge);
  }
}

.photo__button:active {
  transform: scale(0.97);
}

.photo__button--main {
  border-color: var(--red);
  background: var(--red);
  color: var(--on-red);
}

.photo__button--main:hover {
  border-color: var(--red-deep);
  background: var(--red-deep);
}

@keyframes photo-in {
  from {
    opacity: 0;
  }
}

@keyframes photo-card-in {
  from {
    opacity: 0;
    transform: translateY(12px);
  }
}
</style>
