<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { BRAND } from '~/data/brand'

defineProps<{ reason: string }>()

const link = ref<HTMLAnchorElement | null>(null)
onMounted(() => link.value?.focus())
</script>

<template>
  <div class="unsupported" role="alertdialog" aria-modal="true" aria-labelledby="unsupported-title" aria-describedby="unsupported-note">
    <section class="unsupported__card">
      <p class="unsupported__brand">{{ BRAND.name }}</p>
      <h2 id="unsupported-title" class="unsupported__title">This browser can't fly the full game</h2>
      <p id="unsupported-note" class="unsupported__note">
        It needs WebGPU on a desktop graphics card. The classic version flies the same line and runs everywhere, phones included.
      </p>
      <a ref="link" class="unsupported__go" :href="BRAND.classicUrl">
        Open the classic version
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13 M13 6.5l5.5 5.5-5.5 5.5" /></svg>
      </a>
      <p class="unsupported__hint">A recent Chrome, Edge or Safari on a computer runs the full game.</p>
      <details class="unsupported__why">
        <summary>Why</summary>
        <p>{{ reason }}</p>
      </details>
    </section>
  </div>
</template>

<style scoped>
/* Above the loading poster (z-index 30), which stays behind as the backdrop. */
.unsupported {
  position: fixed;
  inset: 0;
  z-index: 31;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: calc(var(--space-4) + env(safe-area-inset-top)) calc(var(--space-4) + env(safe-area-inset-right))
    calc(var(--space-4) + env(safe-area-inset-bottom)) calc(var(--space-4) + env(safe-area-inset-left));
  background: rgba(30, 40, 48, 0.28);
}

.unsupported__card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  width: min(440px, 100%);
  padding: var(--space-6);
  border-radius: var(--radius-lg);
  background: var(--paper);
  color: var(--ink);
  font-family: var(--font-ui);
  box-shadow: 0 18px 48px rgba(30, 40, 48, 0.28);
}

.unsupported__brand {
  margin: 0;
  color: var(--red);
  font: 700 var(--text-sm) / 1 'Bernina Lettering', 'Oswald', 'Arial Narrow', sans-serif;
  letter-spacing: 0.2em;
  text-transform: uppercase;
}

.unsupported__title {
  margin: var(--space-3) 0 var(--space-2);
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: 1.15;
}

.unsupported__note {
  margin: 0 0 var(--space-5);
  color: var(--ink-dim);
  font-size: 16px;
  line-height: 1.45;
}

.unsupported__go {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 48px;
  padding: 0 var(--space-5);
  border-radius: var(--radius);
  background: var(--red);
  color: #fff;
  font-size: 16px;
  font-weight: 600;
  text-decoration: none;
  transition: background-color 150ms ease-out;
}

.unsupported__go:hover {
  background: var(--red-deep);
}

.unsupported__go:focus-visible {
  outline: 2px solid var(--red);
  outline-offset: 3px;
}

.unsupported__go svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.unsupported__hint {
  margin: var(--space-4) 0 0;
  color: var(--ink-dim);
  font-size: var(--text-sm);
}

.unsupported__why {
  margin-top: var(--space-2);
  color: var(--ink-dim);
  font-size: var(--text-sm);
}

.unsupported__why summary {
  cursor: pointer;
}

.unsupported__why p {
  margin: var(--space-1) 0 0;
  overflow-wrap: anywhere;
}

@media (max-width: 480px) {
  .unsupported__card {
    padding: var(--space-5);
  }

  .unsupported__go {
    align-self: stretch;
    justify-content: center;
  }
}
</style>
