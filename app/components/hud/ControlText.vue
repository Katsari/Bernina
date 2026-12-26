<script setup lang="ts">
import { computed } from 'vue'
import { controlParts } from '~/data/glyphs'

const props = defineProps<{ text: string }>()
const parts = computed(() => controlParts(props.text))
</script>

<template>
  <template v-for="(part, i) in parts" :key="i"><HudPadGlyph v-if="part.glyph" :glyph="part.glyph" /><template v-else>{{ part.text }}</template></template>
</template>
