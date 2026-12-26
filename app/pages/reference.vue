<script setup lang="ts">
// Dev-only legacy WebGL reference engine.
import { startEngine } from '~/engine-webgl'
</script>

<template>
  <GameStage :start="startEngine" />
</template>
