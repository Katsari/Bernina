<script setup lang="ts">
/** A dark face with a light rim reads on dark and light panels alike. */
import { computed } from 'vue'
import type { FacePosition, Glyph } from '~/data/glyphs'

const props = defineProps<{ glyph: Glyph }>()

const DOTS: Record<FacePosition, [number, number]> = { north: [12, 3.6], east: [20.4, 12], south: [12, 20.4], west: [3.6, 12] }
const ARMS = { up: 'M9.5 3h5v6h-5z', down: 'M9.5 15h5v6h-5z', left: 'M3 9.5h6v5H3z', right: 'M15 9.5h6v5h-6z' } as const

const style = computed(() => ({ width: `${(props.glyph.width / 24) * 1.35}em` }))
const cx = computed(() => props.glyph.width / 2)
const dots = computed(() =>
  (Object.keys(DOTS) as FacePosition[]).map((p) => ({ p, x: DOTS[p][0], y: DOTS[p][1], on: p === props.glyph.position })),
)
</script>

<template>
  <svg class="pad-glyph" :style="style" :viewBox="`0 0 ${glyph.width} 24`" role="img" :aria-label="glyph.name">
    <template v-if="glyph.kind === 'symbol'">
      <circle class="pad-glyph__face" cx="12" cy="12" r="10.6" />
      <path v-if="glyph.symbol === 'cross'" :stroke="glyph.color" class="pad-glyph__mark" d="M7.6 7.6l8.8 8.8M16.4 7.6l-8.8 8.8" />
      <circle v-else-if="glyph.symbol === 'circle'" :stroke="glyph.color" class="pad-glyph__mark" cx="12" cy="12" r="5" />
      <rect v-else-if="glyph.symbol === 'square'" :stroke="glyph.color" class="pad-glyph__mark" x="7.4" y="7.4" width="9.2" height="9.2" />
      <path v-else :stroke="glyph.color" class="pad-glyph__mark" d="M12 6.4l5.6 9.4H6.4z" />
    </template>
    <template v-else-if="glyph.kind === 'disc'">
      <circle cx="12" cy="12" r="10.6" :fill="glyph.color" class="pad-glyph__disc" />
      <text x="12" y="16.3" class="pad-glyph__letter pad-glyph__letter--dark">{{ glyph.label }}</text>
    </template>
    <template v-else-if="glyph.kind === 'cluster'">
      <circle class="pad-glyph__face" cx="12" cy="12" r="11.2" />
      <circle v-for="d in dots" :key="d.p" :cx="d.x" :cy="d.y" :r="d.on ? (glyph.label ? 2.3 : 3.5) : 1.6" :class="d.on ? 'pad-glyph__lit' : 'pad-glyph__dot'" />
      <text v-if="glyph.label" x="12" y="15.6" class="pad-glyph__letter">{{ glyph.label }}</text>
    </template>
    <template v-else-if="glyph.kind === 'shoulder'">
      <rect class="pad-glyph__face" x="1.2" y="5" :width="glyph.width - 2.4" height="14" rx="7" />
      <text :x="cx" y="15.8" class="pad-glyph__label">{{ glyph.label }}</text>
    </template>
    <template v-else-if="glyph.kind === 'trigger'">
      <path class="pad-glyph__face" :d="`M1.2 22.5V11Q1.2 2 10 2H${glyph.width - 10}Q${glyph.width - 1.2} 2 ${glyph.width - 1.2} 11V22.5Z`" />
      <text :x="cx" y="16.6" class="pad-glyph__label">{{ glyph.label }}</text>
    </template>
    <template v-else-if="glyph.kind === 'small'">
      <circle class="pad-glyph__face" cx="12" cy="12" r="9" />
      <path v-if="glyph.icon === 'lines'" class="pad-glyph__line" d="M8 8.8h8M8 12h8M8 15.2h8" />
      <path v-else-if="glyph.icon === 'view'" class="pad-glyph__line pad-glyph__thin" d="M7.5 7.8h6v5h-6zM10.5 11.2h6v5h-6z" />
      <path v-else-if="glyph.icon === 'plus'" class="pad-glyph__line" d="M12 7.5v9M7.5 12h9" />
      <path v-else-if="glyph.icon === 'minus'" class="pad-glyph__line" d="M7.5 12h9" />
      <path v-else-if="glyph.icon === 'share'" class="pad-glyph__line pad-glyph__thin" d="M12 6.8v7.2M9.2 9.4L12 6.6l2.8 2.8M8 12.6v4.4h8v-4.4" />
      <circle v-else class="pad-glyph__lit" cx="12" cy="12" r="3.4" />
    </template>
    <template v-else-if="glyph.kind === 'touchpad'">
      <rect class="pad-glyph__face" x="1.2" y="4" :width="glyph.width - 2.4" height="16" rx="4" />
      <path class="pad-glyph__line pad-glyph__thin" :d="`M${cx} 7.5v9`" />
    </template>
    <template v-else-if="glyph.kind === 'stick'">
      <circle class="pad-glyph__face" cx="12" cy="12" r="10.6" />
      <circle class="pad-glyph__ring" cx="12" cy="12" r="7" />
      <text x="12" y="15.4" class="pad-glyph__label" :class="{ 'pad-glyph__label--small': (glyph.label ?? '').length > 1 }">{{ glyph.label }}</text>
    </template>
    <template v-else>
      <path class="pad-glyph__face" d="M8.6 1.6h6.8v7h7v6.8h-7v7H8.6v-7h-7V8.6h7z" />
      <path v-if="glyph.arm" class="pad-glyph__lit" :d="ARMS[glyph.arm]" />
    </template>
  </svg>
</template>

<style scoped>
.pad-glyph {
  display: inline-block;
  height: 1.35em;
  margin: 0 0.12em;
  vertical-align: -0.34em;
  overflow: visible;
}

.pad-glyph__face {
  fill: #1c232b;
  stroke: rgba(245, 241, 232, 0.9);
  stroke-width: 1.2;
}

.pad-glyph__disc {
  stroke: rgba(12, 16, 20, 0.55);
  stroke-width: 1;
}

.pad-glyph__mark {
  fill: none;
  stroke-width: 2.2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.pad-glyph__line {
  fill: none;
  stroke: #f5f1e8;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.pad-glyph__thin {
  stroke-width: 1.3;
}

.pad-glyph__ring {
  fill: none;
  stroke: rgba(245, 241, 232, 0.5);
  stroke-width: 1;
}

.pad-glyph__dot {
  fill: rgba(245, 241, 232, 0.45);
}

.pad-glyph__lit {
  fill: #f5f1e8;
}

.pad-glyph__letter,
.pad-glyph__label {
  fill: #f5f1e8;
  font-family: system-ui, sans-serif;
  font-weight: 700;
  text-anchor: middle;
}

.pad-glyph__letter {
  font-size: 12px;
}

.pad-glyph__letter--dark {
  fill: #10151a;
}

.pad-glyph__label {
  font-size: 9.5px;
  letter-spacing: 0.02em;
}

.pad-glyph__label--small {
  font-size: 7.5px;
}
</style>
