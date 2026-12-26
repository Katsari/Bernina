<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { raceLive, state } from '~/engine/api/state'
import { ENGINE_COMMAND } from '~/data/hud'
import { controlDevice, isPad } from '~/data/controls'
import { padToken } from '~/engine/flight/pad-map'
import { MEDAL_NAMES, arcPath, medalLabel, failReason, finishLabel, finishMarkAt, raceClock, raceNotice, raceTopLine, resultMargin, resultSplit, startHint } from '~/data/race'

/** The arcs are read about 15 times a second; the engine writes them every frame. */
const ARC_MS = 66
/** Arc geometry in the SVG's own units: a smile under the eagle, stamina on the left, flow on the right. */
const ARC = { cx: 80, cy: 6, r: 58, gap: 10, sweep: 62 } as const

const send = inject(ENGINE_COMMAND)!
const r = computed(() => state.race)
const device = computed(() => controlDevice(state.input, state.padFamily))
const readyKey = computed(() => (isPad(device.value) ? padToken(device.value, 'north') : 'Enter'))
const pad = computed(() => isPad(device.value))

const top = computed(() => raceTopLine(r.value))
const landKey = computed(() => (isPad(device.value) ? padToken(device.value, 'south') : device.value === 'touch' ? 'the Land button' : 'E'))
const hint = computed(() => (state.eagle ? startHint(r.value.startNear, landKey.value) : ''))
// The last hint stays written while it fades out.
const hintShown = ref('')
watch(hint, (text) => {
  if (text) hintShown.value = text
})
const notice = computed(() => raceNotice(r.value))
// The notice stays written while it fades out.
const noticeShown = ref('')
watch(notice, (text) => {
  if (text) noticeShown.value = text
})
const results = computed(() => r.value.phase === 'finished' || r.value.phase === 'failed')
const medalName = computed(() => (r.value.medal ? MEDAL_NAMES[r.value.medal] : ''))
const pars = computed(() =>
  (['gold', 'silver', 'bronze'] as const).map((medal) => ({ medal, name: MEDAL_NAMES[medal], time: raceClock(r.value[medal]) })),
)

const stamina = ref({ path: '', full: true })
const flow = ref({ path: '', full: false })
const arcsOn = computed(() => r.value.phase === 'racing')
const staminaTrack = arcPath(ARC.cx, ARC.cy, ARC.r, ARC.gap, ARC.sweep, 1)
const flowTrack = arcPath(ARC.cx, ARC.cy, ARC.r, -ARC.gap, -ARC.sweep, 1)

// The finish's mark follows the gate on every animation frame; its words change at the arcs' rate.
const mark = ref<HTMLElement | null>(null)
const markText = ref('')
const markOn = ref(false)
let frame = 0
function placeMark() {
  frame = requestAnimationFrame(placeMark)
  const el = mark.value
  const on = raceLive.finishOn && r.value.to !== ''
  if (on !== markOn.value) markOn.value = on
  if (!el || !on) return
  const at = finishMarkAt(raceLive.finishX, raceLive.finishY, raceLive.finishAhead, raceLive.finishSide)
  el.style.left = `${at.left * 100}%`
  el.style.top = `${at.top * 100}%`
  el.classList.toggle('race__finish--edge', at.edge)
}
function readMark() {
  if (markOn.value) markText.value = finishLabel(r.value.to, raceLive.finishDistance)
}

let timer: ReturnType<typeof setInterval> | null = null
function readArcs() {
  if (!arcsOn.value) return
  const s = raceLive.stamina
  const f = raceLive.flow
  stamina.value = { path: arcPath(ARC.cx, ARC.cy, ARC.r, ARC.gap, ARC.sweep, s), full: s >= 0.999 }
  flow.value = { path: arcPath(ARC.cx, ARC.cy, ARC.r, -ARC.gap, -ARC.sweep, f), full: f >= 0.999 }
}
onMounted(() => {
  timer = setInterval(() => {
    readArcs()
    readMark()
  }, ARC_MS)
  frame = requestAnimationFrame(placeMark)
})
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
  cancelAnimationFrame(frame)
})
</script>

<template>
  <div class="race">
    <p class="race__top" :class="{ 'race__top--on': top !== '' }" role="status">{{ top }}</p>

    <p class="race__hint" :class="{ 'race__hint--on': hint !== '' }" :aria-hidden="hint === ''" role="status"><HudControlText :text="hintShown" /></p>

    <p ref="mark" class="race__finish" :class="{ 'race__finish--on': markOn }" :aria-hidden="!markOn"><span class="race__finish-dot" aria-hidden="true" />{{ markText }}</p>

    <p class="race__notice" :class="{ 'race__notice--on': notice !== '' }" :aria-hidden="notice === ''" role="status">{{ noticeShown }}</p>

    <svg class="race__arcs" :class="{ 'race__arcs--on': arcsOn }" viewBox="0 0 160 70" aria-hidden="true">
      <g class="race__arc" :class="{ 'race__arc--full': stamina.full }">
        <path class="race__track" :d="staminaTrack" />
        <path class="race__fill race__fill--stamina" :d="stamina.path" />
      </g>
      <g class="race__arc" :class="{ 'race__arc--full': flow.full }">
        <path class="race__track" :d="flowTrack" />
        <path class="race__fill race__fill--flow" :d="flow.path" />
      </g>
    </svg>

    <section v-if="r.phase === 'perch'" class="race__card hud-surface" aria-labelledby="race-title">
      <h2 id="race-title" class="race__title">{{ r.from }} to {{ r.to }}</h2>
      <p class="race__best"><HudMedal v-if="Number.isFinite(r.best)" :medal="r.bestMedal" :size="20" :label="medalLabel(r.bestMedal)" />{{ Number.isFinite(r.best) ? `Best ${raceClock(r.best)}` : 'No time yet' }}</p>
      <ul v-if="Number.isFinite(r.gold)" class="race__pars">
        <li v-for="p in pars" :key="p.medal" class="race__par"><HudMedal :medal="p.medal" :size="16" />{{ p.name }} {{ p.time }}</li>
      </ul>
      <div v-if="device === 'touch'" class="race__actions race__ready">
        <button type="button" class="race__button race__button--main" @click="send({ name: 'raceReady' })">Get ready</button>
      </div>
      <p v-else class="race__keys"><template v-if="pad"><HudControlText :text="`${readyKey} get ready`" /></template><template v-else><kbd>{{ readyKey }}</kbd> get ready</template></p>
    </section>

    <section v-if="results" class="race__card race__results hud-surface" role="dialog" aria-labelledby="race-result">
      <template v-if="r.phase === 'finished'">
        <HudMedal class="race__medal-icon" :medal="r.medal" :size="48" />
        <p id="race-result" class="race__medal" :class="r.medal ? `race__medal--${r.medal}` : ''">{{ medalName || 'No medal' }}</p>
        <p class="race__time">{{ raceClock(r.time) }}</p>
        <p class="race__line">{{ resultSplit(r) }}</p>
        <p v-if="resultMargin(r)" class="race__line race__line--dim">{{ resultMargin(r) }}</p>
        <p v-if="r.newBest" class="race__line race__line--dim">New best</p>
        <p v-else-if="Number.isFinite(r.best)" class="race__line race__line--dim">Best {{ raceClock(r.best) }}</p>
      </template>
      <template v-else>
        <p id="race-result" class="race__medal">{{ failReason(r.end) }}</p>
      </template>
      <div class="race__actions">
        <button v-if="r.next" type="button" class="race__button race__button--main race__button--wide" @click="send({ name: 'raceContinue' })">Continue to {{ r.next }}<kbd v-if="device === 'keyboard'">Enter</kbd><HudControlText v-else-if="pad" :text="readyKey" /></button>
        <button type="button" class="race__button" :class="{ 'race__button--main': !r.next }" @click="send({ name: 'raceRetry' })">Retry<kbd v-if="device === 'keyboard'">Backspace</kbd></button>
        <button type="button" class="race__button" @click="send({ name: 'raceLeave' })">Leave</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.race {
  position: absolute;
  inset: 0;
  pointer-events: none;
  --race-flow: #8fd6cf;
  --race-gold: #e8c36a;
  --race-silver: #c9ced4;
  --race-bronze: #c98c5a;
}

.race__top {
  position: absolute;
  top: calc(var(--edge) + env(safe-area-inset-top));
  left: 50%;
  margin: 0;
  transform: translateX(-50%);
  color: var(--hud-text);
  font-size: var(--text-lg);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-shadow: var(--hud-shadow);
  opacity: 0;
  transition: opacity var(--duration-fast) ease-out;
}

.race__top--on {
  opacity: 1;
}

.race__finish {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  transform: translate(-50%, -100%);
  color: var(--race-gold);
  font-size: var(--text-sm);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  text-shadow: var(--hud-shadow);
  opacity: 0;
  transition: opacity var(--duration-fast) ease-out;
}

.race__finish--on {
  opacity: 0.9;
}

.race__finish--on.race__finish--edge {
  opacity: 0.7;
}

.race__finish-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--race-gold);
  box-shadow: 0 0 6px var(--race-gold);
}

.race__hint {
  position: absolute;
  bottom: calc(var(--edge) + 112px + env(safe-area-inset-bottom));
  left: 50%;
  max-width: calc(100vw - 160px);
  margin: 0;
  transform: translateX(-50%);
  color: var(--hud-text);
  font-size: var(--text-md);
  text-align: center;
  text-shadow: var(--hud-shadow);
  opacity: 0;
  transition: opacity var(--duration-slow) ease-out;
}

.race__hint--on {
  opacity: 0.9;
}

.race__notice {
  position: absolute;
  top: 30%;
  left: 50%;
  max-width: calc(100vw - 160px);
  margin: 0;
  transform: translateX(-50%);
  color: var(--hud-text);
  font-size: var(--text-lg);
  font-weight: 600;
  text-align: center;
  white-space: nowrap;
  text-shadow: var(--hud-shadow);
  opacity: 0;
  transition: opacity var(--duration-slow) ease-out;
}

.race__notice--on {
  opacity: 0.9;
}

.race__arcs {
  position: absolute;
  top: 57%;
  left: 50%;
  width: 160px;
  height: 70px;
  transform: translateX(-50%);
  opacity: 0;
  transition: opacity var(--duration-slow) ease-out;
}

.race__arcs--on {
  opacity: 1;
}

.race__arc {
  transition: opacity var(--duration-slow) ease-out;
}

.race__arc--full {
  opacity: 0;
}

.race__track,
.race__fill {
  fill: none;
  stroke-linecap: round;
  stroke-width: 4;
}

.race__track {
  stroke: var(--hud-track);
}

.race__fill--stamina {
  stroke: var(--hud-text);
}

.race__fill--flow {
  stroke: var(--race-flow);
}

.race__card {
  position: absolute;
  bottom: calc(var(--edge) + var(--space-5) + env(safe-area-inset-bottom));
  left: 50%;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: min(440px, calc(100vw - 2 * var(--edge)));
  padding: var(--space-4) var(--space-5);
  transform: translateX(-50%);
  border-radius: var(--radius-lg);
  text-align: center;
  pointer-events: auto;
}

.race__title {
  margin: 0 0 var(--space-1);
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: 600;
  line-height: var(--leading-tight);
}

.race__best {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.race__medal-icon {
  margin-bottom: var(--space-1);
  filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.3));
}

.race__best,
.race__line {
  margin: 0;
  font-size: var(--text-md);
  font-variant-numeric: tabular-nums;
}

.race__line--dim {
  color: var(--hud-dim);
  font-size: var(--text-sm);
}

.race__pars {
  display: flex;
  gap: var(--space-3);
  margin: var(--space-2) 0 0;
  padding: 0;
  color: var(--hud-dim);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  list-style: none;
}

.race__par {
  display: flex;
  align-items: center;
  gap: var(--space-1);
}


.race__keys {
  margin: var(--space-3) 0 0;
  color: var(--hud-dim);
  font-size: var(--text-sm);
}

.race__medal {
  margin: 0;
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: 600;
}

.race__medal--gold {
  color: var(--race-gold);
}

.race__medal--silver {
  color: var(--race-silver);
}

.race__medal--bronze {
  color: var(--race-bronze);
}

.race__time {
  margin: var(--space-1) 0;
  font-size: var(--text-2xl);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.race__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  width: 100%;
  margin-top: var(--space-4);
}

.race__button {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-height: var(--target);
  padding: 0 var(--space-3);
  border: 0;
  border-radius: var(--radius);
  background: var(--hud-raised);
  color: var(--hud-text);
  font: inherit;
  font-size: var(--text-md);
  font-weight: 600;
  cursor: pointer;
}

.race__button--main {
  background: var(--hud-pressed);
}

.race__button--wide {
  flex-basis: 100%;
}

.race__button kbd {
  color: var(--hud-dim);
  font-size: var(--text-xs);
  font-weight: 400;
}

@media (prefers-reduced-motion: reduce) {
  .race__top,
  .race__notice,
  .race__arcs,
  .race__arc {
    transition: none;
  }
}
</style>
