<script setup lang="ts">
import type { Medal } from '~/engine/api/state'

const props = withDefaults(
  defineProps<{
    medal: Medal
    /** Width and height in CSS pixels. */
    size?: number
    /** Spoken name; without one the medal is decoration beside its own words. */
    label?: string
  }>(),
  { size: 20, label: '' },
)
</script>

<template>
  <svg
    class="medal"
    :class="props.medal ? `medal--${props.medal}` : 'medal--none'"
    viewBox="0 0 24 24"
    :width="props.size"
    :height="props.size"
    :role="props.label ? 'img' : undefined"
    :aria-label="props.label || undefined"
    :aria-hidden="props.label ? undefined : 'true'"
  >
    <template v-if="props.medal">
      <path class="medal__strap" d="M5.6 1h4.6l3 8.4-4.2 1.4z" />
      <path class="medal__strap medal__strap--back" d="M13.8 1h4.6l-3.4 9.8-4.2-1.4z" />
      <circle class="medal__rim" cx="12" cy="15.4" r="7.4" />
      <circle class="medal__face" cx="12" cy="15.4" r="5.7" />
      <path class="medal__star" d="M12 11.6l1.1 2.3 2.5.3-1.8 1.7.5 2.5-2.3-1.2-2.3 1.2.5-2.5-1.8-1.7 2.5-.3z" />
      <path class="medal__shine" d="M7.4 13.2a5.2 5.2 0 0 1 3.4-3" />
    </template>
    <template v-else>
      <path class="medal__empty" d="M5.6 1h4.6l2.4 6.8M18.4 1h-4.6l-1.2 3.4" />
      <circle class="medal__empty" cx="12" cy="15.4" r="6.8" />
    </template>
  </svg>
</template>

<style scoped>
.medal {
  flex: none;
  overflow: visible;
}

.medal__strap {
  fill: var(--red);
}

.medal__strap--back {
  fill: var(--red-deep);
}

.medal__shine {
  fill: none;
  stroke: rgb(255 255 255 / 0.55);
  stroke-width: 1.2;
  stroke-linecap: round;
}

.medal--gold {
  --medal-face: #e8c36a;
  --medal-rim: #b0852a;
  --medal-star: #c49434;
}

.medal--silver {
  --medal-face: #c9d0d7;
  --medal-rim: #7a838c;
  --medal-star: #9aa3ac;
}

.medal--bronze {
  --medal-face: #cf9562;
  --medal-rim: #87512e;
  --medal-star: #a86b3d;
}

.medal__rim {
  fill: var(--medal-rim);
}

.medal__face {
  fill: var(--medal-face);
}

.medal__star {
  fill: var(--medal-star);
}

.medal__empty {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-dasharray: 2.2 2;
  stroke-linecap: round;
  opacity: 0.55;
}
</style>
