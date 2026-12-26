<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import { state } from '~/engine/api/state'
import { ENGINE_COMMAND } from '~/data/hud'
import { STAR_MAX } from '~/engine/missions/album'
import { photoStore } from '~/engine/missions/idb'
import { photoFileName } from '~/engine/photo/names'

interface ViewerPhoto {
  /** Id in the photo store, '' when the photo has no record there. */
  id: string
  /** Small picture shown until the full file has loaded, and downloaded when there is none. */
  thumb: string
  full: boolean
  title: string
  place: string
  date: string
  /** Only photo mode shots can be starred and deleted; postcards are progress. */
  album: boolean
  starred: boolean
}

const props = defineProps<{
  photos: ViewerPhoto[]
}>()
const index = defineModel<number | null>({ required: true })
const send = inject(ENGINE_COMMAND)!

const photo = computed(() => (index.value === null ? null : (props.photos[index.value] ?? null)))
const count = computed(() => props.photos.length)
const confirming = ref(false)
const starFull = computed(() => !photo.value?.starred && state.album.filter((p) => p.starred).length >= STAR_MAX)

// The full file from the photo store is both shown and downloaded. A photo without one offers
// its small picture as a PNG.
const fileUrl = ref('')
const fileType = ref('')
let serial = 0
function dropFile() {
  if (fileUrl.value) URL.revokeObjectURL(fileUrl.value)
  fileUrl.value = ''
  fileType.value = ''
}
function smallAsPng(thumb: string, mine: number) {
  const image = new Image()
  image.onload = () => {
    if (mine !== serial) return
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    canvas.getContext('2d')?.drawImage(image, 0, 0)
    canvas.toBlob((blob) => {
      if (blob && mine === serial) {
        fileUrl.value = URL.createObjectURL(blob)
        fileType.value = blob.type
      }
    }, 'image/png')
  }
  image.src = thumb
}
watch(
  () => (photo.value ? `${photo.value.id} ${photo.value.thumb.length} ${photo.value.full}` : ''),
  () => {
    dropFile()
    confirming.value = false
    const shown = photo.value
    if (!shown) return
    const mine = ++serial
    if (!shown.full || !shown.id) {
      smallAsPng(shown.thumb, mine)
      return
    }
    photoStore()
      .then((store) => store.full(shown.id))
      .then((blob) => {
        if (mine !== serial) return
        if (!blob) return smallAsPng(shown.thumb, mine)
        fileUrl.value = URL.createObjectURL(blob)
        fileType.value = blob.type
      })
      .catch(() => {
        if (mine === serial) smallAsPng(shown.thumb, mine)
      })
  },
  { immediate: true },
)
const fileName = computed(() => (photo.value ? photoFileName(photo.value.place, photo.value.date, fileType.value === 'image/jpeg' ? 'jpg' : 'png') : ''))
const shownUrl = computed(() => (fileUrl.value && photo.value?.full ? fileUrl.value : (photo.value?.thumb ?? '')))

watch(count, (n) => {
  if (index.value === null) return
  if (n === 0) index.value = null
  else if (index.value >= n) index.value = n - 1
})

function close() {
  index.value = null
}
function step(by: number) {
  if (index.value === null || count.value < 2) return
  index.value = (index.value + by + count.value) % count.value
}
function toggleStar() {
  const shown = photo.value
  if (!shown?.album || starFull.value) return
  send({ name: 'photoStar', id: shown.id, on: !shown.starred })
}
function remove() {
  const shown = photo.value
  if (!shown?.album) return
  confirming.value = false
  send({ name: 'photoDelete', id: shown.id })
}

// Keys go to the viewer alone while it is open: the capture phase on the
// window runs before the page's shortcuts and the flight controls, so
// Escape closes the viewer and leaves the journal open behind it.
function onKey(event: KeyboardEvent) {
  if (index.value === null || event.ctrlKey || event.metaKey || event.altKey) return
  if (event.code === 'Escape' && confirming.value) confirming.value = false
  else if (event.code === 'Escape') close()
  else if (event.code === 'ArrowLeft') step(-1)
  else if (event.code === 'ArrowRight') step(1)
  else return
  event.stopPropagation()
  event.preventDefault()
}
watch(
  () => index.value !== null,
  (open) => (open ? addEventListener('keydown', onKey, { capture: true }) : removeEventListener('keydown', onKey, { capture: true })),
  { immediate: true },
)

/** A horizontal swipe this long, in CSS pixels, moves to the next photo. */
const SWIPE = 40
/** A press that moves less than this, in CSS pixels, is a tap. */
const TAP = 10
let downX: number | null = null
let downY = 0
let downOnBackdrop = false
function onDown(event: PointerEvent) {
  downX = event.clientX
  downY = event.clientY
  downOnBackdrop = event.target === event.currentTarget
}
// The backdrop closes on pointerup, not click: the flight controls cancel
// touchend on the page, and a cancelled touchend fires no click on phones.
function onUp(event: PointerEvent) {
  if (downX === null) return
  const dx = event.clientX - downX
  const dy = event.clientY - downY
  downX = null
  if (Math.abs(dx) >= SWIPE && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1)
  else if (downOnBackdrop && event.target === event.currentTarget && Math.hypot(dx, dy) < TAP) {
    close()
    swallowClickAt(event.clientX, event.clientY)
  }
}
// The tap's own click can come after the viewer is gone and land on the
// journal's backdrop, closing the journal too. Only that click is dropped.
function swallowClickAt(x: number, y: number) {
  const stop = (event: MouseEvent) => {
    if (Math.hypot(event.clientX - x, event.clientY - y) >= TAP) return
    event.stopPropagation()
    event.preventDefault()
  }
  addEventListener('click', stop, { capture: true })
  setTimeout(() => removeEventListener('click', stop, { capture: true }), 500)
}

onBeforeUnmount(() => {
  removeEventListener('keydown', onKey, { capture: true })
  serial++
  dropFile()
})
</script>

<template>
  <div
    v-if="photo"
    class="viewer"
    role="dialog"
    aria-modal="true"
    :aria-label="photo.title"
    @pointerdown="onDown"
    @pointerup="onUp"
    @pointercancel="downX = null"
  >
    <figure class="viewer__card">
      <img class="viewer__image" :src="shownUrl" :alt="photo.title" draggable="false">
      <figcaption v-if="confirming" class="viewer__bar" role="alertdialog" aria-label="Delete this photo?">
        <span class="viewer__title">Delete this photo? It cannot be undone.</span>
        <span class="viewer__actions">
          <button type="button" class="viewer__button viewer__button--danger viewer__confirm" @click="remove">Delete</button>
          <button type="button" class="viewer__button" @click="confirming = false">Keep</button>
        </span>
      </figcaption>
      <figcaption v-else class="viewer__bar">
        <span class="viewer__title">{{ photo.title }}<span v-if="count > 1" class="viewer__count">{{ index! + 1 }} of {{ count }}</span></span>
        <span class="viewer__actions">
          <button v-if="count > 1" type="button" class="viewer__button viewer__button--icon" aria-label="Previous photo" @click="step(-1)">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
          </button>
          <button v-if="count > 1" type="button" class="viewer__button viewer__button--icon" aria-label="Next photo" @click="step(1)">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
          </button>
          <button
            v-if="photo.album"
            type="button"
            class="viewer__button viewer__button--icon viewer__star"
            :class="{ 'viewer__star--on': photo.starred }"
            :aria-pressed="photo.starred"
            :disabled="starFull"
            :aria-label="photo.starred ? 'Unstar this photo' : 'Star this photo to always keep it'"
            :title="starFull ? `${STAR_MAX} photos are starred. Unstar one first.` : photo.starred ? 'Starred: always kept' : 'Star to keep it when the album is full'"
            @click="toggleStar"
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z" /></svg>
          </button>
          <button v-if="photo.album" type="button" class="viewer__button viewer__button--icon viewer__delete" aria-label="Delete this photo" title="Delete" @click="confirming = true">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 7h14 M10 7V4.5h4V7 M7 7l1 13h8l1-13 M10.5 11v5.5 M13.5 11v5.5" /></svg>
          </button>
          <a class="viewer__button viewer__button--main viewer__download" :class="{ 'viewer__button--wait': !fileUrl }" :href="fileUrl || undefined" :download="fileName">Download</a>
          <button type="button" class="viewer__button" aria-label="Close the photo" @click="close">Close</button>
        </span>
      </figcaption>
    </figure>
  </div>
</template>

<style scoped>
.viewer {
  position: fixed;
  inset: 0;
  z-index: 11;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: calc(var(--edge) + env(safe-area-inset-top)) calc(var(--edge) + env(safe-area-inset-right))
    calc(var(--edge) + env(safe-area-inset-bottom)) calc(var(--edge) + env(safe-area-inset-left));
  background: rgba(8, 11, 15, 0.82);
  pointer-events: auto;
  touch-action: pan-y;
  animation: viewer-in 0.25s ease;
}

.viewer__card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  width: min(100%, (100dvh - 100px) * 16 / 9);
  margin: 0;
}

.viewer__image {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: contain;
  margin: 0 auto;
  border-radius: var(--radius-lg);
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.45);
  user-select: none;
}

.viewer__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-4);
  color: #f5f1e8;
}

.viewer__title {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
  font-size: var(--text-md);
  font-weight: 600;
}

.viewer__count {
  color: #c9c3b6;
  font-size: var(--text-sm);
  font-weight: 500;
}

.viewer__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.viewer__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: var(--target);
  min-height: var(--target);
  padding: 0 var(--space-4);
  border: 1px solid rgba(245, 241, 232, 0.35);
  border-radius: var(--radius-pill);
  background: rgba(8, 11, 15, 0.5);
  color: #f5f1e8;
  font: inherit;
  font-size: var(--text-md);
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
  transition:
    background-color var(--fast) ease,
    border-color var(--fast) ease,
    transform var(--fast) ease;
}

.viewer__button:active:not(:disabled) {
  transform: scale(0.96);
}

.viewer__button--icon {
  padding: 0;
}

.viewer__button svg {
  width: var(--icon);
  height: var(--icon);
  fill: none;
  stroke: currentColor;
  stroke-width: var(--icon-stroke);
  stroke-linecap: round;
  stroke-linejoin: round;
}

.viewer__button--main {
  border-color: var(--red);
  background: var(--red);
  color: var(--on-red);
}

.viewer__button--danger {
  border-color: var(--red);
  background: var(--red);
  color: var(--on-red);
}

.viewer__button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.viewer__star--on {
  border-color: #f0d048;
  color: #f0d048;
}

.viewer__star--on svg {
  fill: currentColor;
}

.viewer__button--wait {
  opacity: 0.6;
  pointer-events: none;
}

@media (hover: hover) {
  .viewer__button:hover {
    border-color: #f5f1e8;
  }

  .viewer__button--main:hover {
    border-color: var(--red-deep);
    background: var(--red-deep);
  }
}

.viewer__button:focus-visible {
  outline: 2px solid var(--red);
  outline-offset: 2px;
}

@keyframes viewer-in {
  from {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .viewer {
    animation: none;
  }
}
</style>
