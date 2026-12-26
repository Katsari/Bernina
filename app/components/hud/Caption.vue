<script setup lang="ts">
import { inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { state } from '~/engine/api/state'
import { HUD_UI } from '~/data/hud'
import { CAPTION_SHOW_S, CAPTIONS, CaptionTracker, type Caption } from '~/data/captions'

/** Milliseconds a caption may wait behind a dialog before it is dropped as stale. */
const STALE_MS = 10_000
const TICK_MS = 250

const ui = inject(HUD_UI)!
const tracker = new CaptionTracker()
const on = ref(false)
const title = ref('')
const text = ref('')
let pending: { caption: Caption; since: number; pinned: boolean } | null = null
let hideAt = 0
let pinned = false
let tick: ReturnType<typeof setInterval> | null = null

function busy(): boolean {
  return (
    !ui.hudVisible.value ||
    ui.menuOpen.value ||
    ui.sheetOpen.value ||
    ui.journalOpen.value ||
    ui.hintOpen.value ||
    state.photoUrl !== '' ||
    state.photoMode ||
    state.intro !== 'off'
  )
}

function hide() {
  on.value = false
  ui.captionOn.value = false
  pinned = false
}

watch(
  () => state.rideChainage,
  (chainage) => {
    const caption = tracker.update(chainage)
    if (caption && ui.captionsOn.value) pending = { caption, since: performance.now(), pinned: false }
  },
)
watch(
  () => state.camera,
  (camera) => {
    if (camera === 'ride') return
    tracker.reset()
    pending = null
    if (!pinned) hide()
  },
)
watch(ui.captionsOn, (value) => {
  if (value) return
  pending = null
  hide()
})

function update() {
  const now = performance.now()
  if (on.value && (now >= hideAt || busy())) hide()
  if (!pending) return
  if (now - pending.since > STALE_MS) {
    pending = null
    return
  }
  if (busy()) return
  title.value = pending.caption.title
  text.value = pending.caption.text
  pinned = pending.pinned
  pending = null
  hideAt = now + CAPTION_SHOW_S * 1000
  on.value = true
  ui.captionOn.value = true
}

onMounted(() => {
  tick = setInterval(update, TICK_MS)
  // Test hook for `npm run hud`: shows a caption by id outside a ride.
  ;(window as unknown as { __showCaption?: (id: string) => boolean }).__showCaption = (id) => {
    const caption = CAPTIONS.find((c) => c.id === id)
    if (!caption || !ui.captionsOn.value) return false
    pending = { caption, since: performance.now(), pinned: true }
    update()
    return true
  }
})
onBeforeUnmount(() => {
  if (tick) clearInterval(tick)
  ui.captionOn.value = false
})
</script>

<template>
  <aside class="caption hud-surface" :class="{ 'caption--on': on }" :aria-hidden="!on" role="status">
    <p class="caption__title">{{ title }}</p>
    <p class="caption__text">{{ text }}</p>
  </aside>
</template>

<style scoped>
.caption {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(var(--space-5) + env(safe-area-inset-bottom));
  width: fit-content;
  max-width: min(520px, calc(100vw - 240px));
  margin: 0 auto;
  padding: var(--space-2) var(--space-4) var(--space-3);
  line-height: var(--leading);
  opacity: 0;
  visibility: hidden;
  transform: translateY(8px);
  transition:
    opacity 0.6s ease,
    transform 0.6s ease,
    visibility 0s linear 0.6s;
  pointer-events: none;
  user-select: none;
}

.caption--on {
  opacity: 1;
  visibility: visible;
  transform: none;
  transition:
    opacity 0.6s ease,
    transform 0.6s ease;
}

.caption p {
  margin: 0;
}

.caption__title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-md);
  font-weight: 600;
}

.caption__title::before {
  content: '';
  flex: none;
  width: 3px;
  height: 14px;
  border-radius: 2px;
  background: var(--red);
}

.caption__text {
  margin-top: var(--space-1);
  padding-left: 11px;
  font-size: var(--text-sm);
}

@media (pointer: coarse) {
  .caption {
    top: var(--msg-top);
    right: var(--msg-right);
    bottom: auto;
    left: var(--msg-left);
    width: auto;
    max-width: none;
    transform: translateY(-8px);
  }

  .caption--on {
    transform: none;
  }
}
</style>

<style>
/* The caption and tip share the touch message band, so they hide while a notice, the sound chip or
   the controls list shows. Not scoped: those siblings are reachable only through `:has` on the HUD box. */
@media (pointer: coarse) {
  .stage__hud:has(> .notice--on, > .edge-hint--on, > .chip, > .hint-wrap > .hint--on) > .caption--on,
  .stage__hud:has(> .chip) > .tip--on,
  .stage__hud:has(> .hint-wrap > .hint--on) > .notice--on {
    opacity: 0;
    visibility: hidden;
  }
}

@media (pointer: coarse) and (orientation: landscape) {
  .stage__hud:has(> .caption--on) .pilot__tape {
    visibility: hidden;
  }
}
</style>
