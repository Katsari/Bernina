<script setup lang="ts">
import { computed, inject } from 'vue'
import { state } from '~/engine/api/state'
import { ENGINE_COMMAND, HUD_UI } from '~/data/hud'

const send = inject(ENGINE_COMMAND)!
const ui = inject(HUD_UI, null)

const away = computed(() =>
  Boolean(
    ui?.menuOpen.value
    || ui?.sheetOpen.value
    || ui?.journalOpen.value
    || ui?.mapOpen.value
    || state.paused
    || state.photoUrl !== '',
  ),
)

const gearLabel = computed(() => (state.driveGear < 0 ? 'R' : String(state.driveGear)))
const gearSpoken = computed(() => (state.driveGear < 0 ? 'Reverse gear' : `Gear ${state.driveGear}`))
const rpmPct = computed(() => `${Math.round(Math.min(1, Math.max(0, state.driveRpmNorm)) * 100)}%`)
const redline = computed(() => state.driveRpmNorm > 0.86)
const camLabel = computed(() => {
  if (state.driveCamView === 'hood') return 'Hood'
  if (state.driveCamView === 'bumper') return 'Bumper'
  return 'Chase'
})
const showResetHint = computed(() => state.driveOffRoad || state.driveFlipped)

const SURFACE_LABELS: Record<string, string> = {
  asphalt: 'Asphalt',
  bridge: 'Bridge',
  gravel: 'Gravel',
  grass: 'Meadow',
  rock: 'Rock',
  snow: 'Snow',
  mud: 'Mud',
  water: 'Water',
}

const surfaceLabel = computed(() => SURFACE_LABELS[state.driveSurface] ?? 'Road')
const gripState = computed(() => {
  if (state.driveGripPct < 45) return 'slip'
  if (state.driveGripPct < 78) return 'warn'
  return 'ok'
})

function wheelClass(grip: number): string {
  if (grip < 0.42) return 'drive-hud__tire--slip'
  if (grip < 0.76) return 'drive-hud__tire--warn'
  return ''
}
</script>

<template>
  <div class="drive-hud">
    <div v-if="state.driveResetFade > 0.001" class="drive-hud__fade" :style="{ opacity: state.driveResetFade }" aria-hidden="true" />

    <div class="drive-hud__cluster" :class="{ 'drive-hud__cluster--away': away }">
      <button
        v-if="showResetHint"
        type="button"
        class="drive-hud__hint hud-surface"
        aria-label="Reset car to road"
        aria-keyshortcuts="R"
        @click="send({ name: 'driveReset' })"
      >
        <kbd>R</kbd>
        <span>Reset to road</span>
      </button>

      <section class="drive-hud__gauge hud-surface" aria-label="Car telemetry">
        <div class="drive-hud__primary">
          <div class="drive-hud__header">
            <div class="drive-hud__speed-group" :aria-label="`${state.driveSpeedKmh} kilometres an hour`">
              <span class="drive-hud__speed">{{ state.driveSpeedKmh }}</span>
              <span class="drive-hud__unit">km/h</span>
            </div>
            <span
              class="drive-hud__gear"
              :class="{ 'drive-hud__gear--rev': state.driveGear < 0 }"
              :aria-label="gearSpoken"
            >{{ gearLabel }}</span>
          </div>

          <div class="drive-hud__rpm" aria-hidden="true">
            <div class="drive-hud__rpm-fill" :class="{ 'drive-hud__rpm-fill--red': redline }" :style="{ width: rpmPct }" />
          </div>
        </div>

        <div class="drive-hud__traction" :aria-label="`${surfaceLabel}, ${state.driveGripPct}% grip`">
          <div class="drive-hud__tires" aria-hidden="true">
            <span class="drive-hud__tire" :class="wheelClass(state.driveWheelGripFL)" />
            <span class="drive-hud__tire" :class="wheelClass(state.driveWheelGripFR)" />
            <span class="drive-hud__tire" :class="wheelClass(state.driveWheelGripRL)" />
            <span class="drive-hud__tire" :class="wheelClass(state.driveWheelGripRR)" />
          </div>
          <div class="drive-hud__surface-group">
            <span class="drive-hud__surface">{{ surfaceLabel }}</span>
            <span class="drive-hud__grip-label">Grip</span>
          </div>
          <span class="drive-hud__grip-val" :class="`drive-hud__grip-val--${gripState}`">{{ state.driveGripPct }}%</span>
        </div>

        <div class="drive-hud__controls">
          <button
            type="button"
            class="drive-hud__btn"
            :aria-label="`Switch camera view, currently ${camLabel}`"
            aria-keyshortcuts="V"
            @click="send({ name: 'driveCamera' })"
          >
            <kbd>V</kbd>
            <span>{{ camLabel }}</span>
          </button>
          <button
            type="button"
            class="drive-hud__btn"
            aria-label="Reset car to road"
            aria-keyshortcuts="R"
            @click="send({ name: 'driveReset' })"
          >
            <kbd>R</kbd>
            <span>Road</span>
          </button>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.drive-hud {
  --drive-ok: #8fd4b2;
  --drive-warn: #f2b857;
  --drive-slip: var(--hud-accent);
  --drive-redline-track: rgba(255, 107, 125, 0.28);

  position: absolute;
  inset: 0;
  pointer-events: none;
}

@media (prefers-color-scheme: light) {
  .drive-hud {
    --drive-ok: #1c6b47;
    --drive-warn: #824900;
    --drive-slip: var(--hud-accent);
    --drive-redline-track: rgba(176, 13, 40, 0.22);
  }
}

.drive-hud__fade {
  position: fixed;
  inset: 0;
  background: #0d1014;
  pointer-events: none;
  z-index: 40;
}

.drive-hud__cluster {
  position: absolute;
  right: calc(var(--edge) + env(safe-area-inset-right));
  bottom: calc(var(--edge) + env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--space-2);
  pointer-events: auto;
  user-select: none;
  transition:
    opacity var(--slow) ease,
    visibility 0s;
}

.drive-hud__cluster--away {
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition:
    opacity var(--duration-quick) ease-out,
    visibility 0s linear var(--duration-quick);
}

.drive-hud__hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 5px 10px;
  border-radius: var(--radius-sm);
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  touch-action: manipulation;
  transition:
    background-color var(--fast) ease,
    transform var(--fast) ease;
}

@media (hover: hover) {
  .drive-hud__hint:hover {
    background: var(--hud-panel-strong);
  }
}

.drive-hud__hint:active {
  transform: scale(0.97);
}

.drive-hud__gauge {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  width: 184px;
  padding: var(--space-3) 14px 10px;
  font-variant-numeric: tabular-nums;
}

.drive-hud__primary {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.drive-hud__header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--space-2);
}

.drive-hud__speed-group {
  display: flex;
  align-items: baseline;
  gap: var(--space-1);
}

.drive-hud__speed {
  font-size: 32px;
  font-weight: 600;
  line-height: 0.85;
  letter-spacing: -0.02em;
}

.drive-hud__unit {
  color: var(--hud-dim);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.03em;
}

.drive-hud__gear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 26px;
  height: 26px;
  border: 1px solid var(--hud-border);
  border-radius: var(--radius-sm);
  background: var(--hud-raised);
  color: var(--hud-text);
  font-size: var(--text-sm);
  font-weight: 700;
  line-height: 1;
}

.drive-hud__gear--rev {
  border-color: color-mix(in srgb, var(--drive-warn) 45%, transparent);
  color: var(--drive-warn);
}

.drive-hud__rpm {
  position: relative;
  height: 4px;
  border-radius: var(--radius-pill);
  background: var(--hud-border);
  overflow: hidden;
}

/* Marks the 86%–100% redline band so the track reads as a tachometer even at idle. */
.drive-hud__rpm::after {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 14%;
  background: var(--drive-redline-track);
  pointer-events: none;
}

.drive-hud__rpm-fill {
  position: relative;
  z-index: 1;
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--hud-text);
  opacity: 0.9;
  transition:
    width 80ms linear,
    background-color 120ms ease;
}

.drive-hud__rpm-fill--red {
  background: var(--drive-slip);
  opacity: 1;
}

.drive-hud__traction {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 10px;
}

.drive-hud__tires {
  display: grid;
  grid-template-columns: repeat(2, 5px);
  grid-template-rows: repeat(2, 9px);
  column-gap: 5px;
  row-gap: 4px;
  flex: none;
}

.drive-hud__tire {
  border-radius: 1.5px;
  background: var(--drive-ok);
  transition: background-color 100ms ease;
}

.drive-hud__tire--warn {
  background: var(--drive-warn);
}

.drive-hud__tire--slip {
  background: var(--drive-slip);
}

.drive-hud__surface-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.drive-hud__surface {
  color: var(--hud-text);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.15;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.drive-hud__grip-label {
  color: var(--hud-dim);
  font-size: var(--text-xs);
  font-weight: 500;
  line-height: 1.15;
}

.drive-hud__grip-val {
  color: var(--drive-ok);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1;
  text-align: right;
}

.drive-hud__grip-val--warn {
  color: var(--drive-warn);
}

.drive-hud__grip-val--slip {
  color: var(--drive-slip);
}

/* Negative inline margin keeps visible button content flush with the gauge edges while giving a roomy hit box. */
.drive-hud__controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin: -2px -6px -4px;
}

.drive-hud__btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 4px 6px;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--hud-dim);
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  touch-action: manipulation;
  transition:
    background-color var(--fast) ease,
    color var(--fast) ease,
    transform var(--fast) ease;
}

@media (hover: hover) {
  .drive-hud__btn:hover {
    background: var(--hud-raised);
    color: var(--hud-text);
  }
}

.drive-hud__btn:active {
  background: var(--hud-pressed);
  color: var(--hud-text);
  transform: scale(0.97);
}

.drive-hud kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 19px;
  height: 19px;
  padding: 0 5px;
  border: 1px solid var(--hud-border);
  border-radius: var(--radius-xs);
  background: var(--hud-raised);
  color: var(--hud-text);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: 700;
  line-height: 1;
}

/* Clear the 64px bottom-right Photo shutter button on touch devices. */
@media (pointer: coarse) {
  .drive-hud__cluster {
    bottom: calc(var(--edge) + env(safe-area-inset-bottom) + 76px);
  }

  .drive-hud__btn {
    min-height: 36px;
  }
}
</style>
