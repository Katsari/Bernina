<script setup lang="ts">
import { startEngine } from '~/engine/api/start'
</script>

<template>
  <GameStage :start="startEngine" />
</template>
