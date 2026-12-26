<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import { state } from '~/engine/api/state'
import { HUD_UI } from '~/data/hud'
import { DISCOVERIES, discoveryHint, type DiscoveryId } from '~/data/tips'
import { controlDevice, say } from '~/data/controls'
import { CHIP_ICONS, LIVING_HINT, needIcon, needLabel } from '~/data/postcards'
import { ALBUM_MAX, STAR_MAX } from '~/engine/missions/album'
import { MEDAL_NAMES, medalLabel, raceClock, raceDate } from '~/data/race'

const ui = inject(HUD_UI)!
const postcards = computed(() => state.journal.filter((entry) => entry.kind === 'postcard'))
const open = computed(() => postcards.value.filter((entry) => !entry.earned))
const taken = computed(() => postcards.value.filter((entry) => entry.earned))
const livingNote = computed(() => open.value.some((entry) => entry.needs.some((need) => need.startsWith('time:') || need.startsWith('weather:'))))
const animals = computed(() => state.journal.filter((entry) => entry.kind === 'animal'))
const earned = computed(() => state.journal.filter((entry) => entry.earned).length)
const PAGES = ['album', 'photos', 'discoveries', 'races'] as const
const page = ref<(typeof PAGES)[number]>('album')
const device = computed(() => controlDevice(state.input, state.padFamily))
const discoveries = computed(() => DISCOVERIES.map((d) => ({ ...d, hint: discoveryHint(d, device.value, state.eagle), earned: ui.discoveries.value.includes(d.id) })))
const photoModeHow = computed(() => say(device.value, 'Press O', 'Hold the Photo button', (b) => `Press ${b('west')}`))
const discovered = computed(() => discoveries.value.filter((d) => d.earned).length)
const races = computed(() =>
  state.raceStarts.map((leg) => ({
    ...leg,
    title: `${leg.from} to ${leg.to}`,
    pars: (['gold', 'silver', 'bronze'] as const).map((medal) => ({ medal, name: MEDAL_NAMES[medal], time: raceClock(leg[medal]) })),
  })),
)
const medals = computed(() => races.value.filter((leg) => leg.medal).length)

const viewing = ref<number | null>(null)
const albumPhotos = computed(() =>
  state.album.map((photo, index) => ({
    id: photo.id,
    thumb: photo.thumb,
    full: photo.full,
    title: photo.place || `Photo ${state.album.length - index}`,
    place: photo.place,
    date: photo.date,
    album: true,
    starred: photo.starred,
  })),
)
const postcardPhotos = computed(() =>
  [...taken.value, ...animals.value.filter((entry) => entry.earned)]
    .filter((entry) => entry.thumb)
    .map((entry) => ({ id: entry.photo, thumb: entry.thumb, full: entry.full, title: entry.title, place: entry.title, date: entry.date, album: false, starred: false })),
)
const viewerPhotos = computed(() => (page.value === 'photos' ? albumPhotos.value : postcardPhotos.value))
const starred = computed(() => state.album.filter((photo) => photo.starred).length)
function view(id: string) {
  const at = viewerPhotos.value.findIndex((photo) => photo.id === id)
  if (at >= 0) viewing.value = at
}
watch([() => ui.journalOpen.value, page], () => (viewing.value = null))

const SKETCHES: Record<DiscoveryId, string> = {
  ride: 'M14 10h36v16H14z M14 20h36 M20 10v10 M30 10v10 M40 10v10 M18 30l-3 4 M46 30l3 4 M6 34h52',
  cable: 'M4 31L60 5 M4 34L60 8 M30 19v4 M26 19h8 M22 23h16v10H22z M22 27h16 M30 27v6',
  pilot: 'M6 22h18 M40 22h18 M28 22h8 M32 6v4 M22 7l1 3 M42 7l-1 3 M12 7l2 3 M52 7l-2 3',
  cinematic: 'M16 14h32v18H16z M16 14l4-7h28l0 7 M24 7l4 7 M34 7l4 7',
  storm: 'M18 20a8 8 0 0 1 4-14a10 10 0 0 1 18 2a7 7 0 0 1 4 12z M32 22l-4 7h6l-4 7',
  night: 'M36 6a12 12 0 1 0 12 18a10 10 0 0 1-12-18z M50 8v4 M48 10h4 M16 10v3 M14.5 11.5h3',
  lake: 'M4 14h56 M8 20c4-3 8-3 12 0s8 3 12 0 8-3 12 0 8 3 12 0 M14 28c4-3 8-3 12 0s8 3 12 0 8-3 12 0',
  brusio: 'M6 32c10 0 14-4 20-8 M26 24c8-6 20-6 20 2s-12 8-18 2-2-14 8-14 M36 14c8 0 18 2 22 8',
}
</script>

<template>
  <Transition name="journal">
  <div
    v-show="ui.journalOpen.value"
    id="hud-journal"
    class="journal"
    role="dialog"
    aria-modal="true"
    aria-label="Journal"
    @click.self="ui.journalOpen.value = false"
  >
    <section class="journal__card hud-surface">
      <header class="journal__head">
        <h2 class="journal__title">Journal</h2>
        <p v-if="page === 'album'" class="journal__count"><b>{{ earned }}</b> of {{ state.journal.length }} found</p>
        <p v-else-if="page === 'photos'" class="journal__count"><b>{{ state.album.length }}</b> of {{ ALBUM_MAX }} kept</p>
        <p v-else-if="page === 'discoveries'" class="journal__count"><b>{{ discovered }}</b> of {{ discoveries.length }} done</p>
        <p v-else class="journal__count"><b>{{ medals }}</b> of {{ races.length }} medals won</p>
        <button type="button" class="journal__close hud-round" aria-label="Close the journal" @click="ui.journalOpen.value = false">
          <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </header>
      <div class="journal__tabs" role="tablist" aria-label="Journal pages" :style="{ '--index': PAGES.indexOf(page), '--count': PAGES.length }">
        <span class="journal__pill" aria-hidden="true" />
        <button type="button" role="tab" class="journal__tab" :class="{ 'journal__tab--on': page === 'album' }" :aria-selected="page === 'album'" @click="page = 'album'">
          Postcards
        </button>
        <button type="button" role="tab" class="journal__tab" :class="{ 'journal__tab--on': page === 'photos' }" :aria-selected="page === 'photos'" @click="page = 'photos'">
          Photos
        </button>
        <button
          type="button"
          role="tab"
          class="journal__tab"
          :class="{ 'journal__tab--on': page === 'discoveries' }"
          :aria-selected="page === 'discoveries'"
          @click="page = 'discoveries'"
        >
          Discoveries
        </button>
        <button type="button" role="tab" class="journal__tab" :class="{ 'journal__tab--on': page === 'races' }" :aria-selected="page === 'races'" @click="page = 'races'">
          Races
        </button>
      </div>
      <Transition name="journal-page" mode="out-in">
      <div :key="page" class="journal__page">
      <template v-if="page === 'races'">
        <p class="journal__note">Each leg keeps your best time. Medals come from it and the current par times.</p>
        <ol v-if="races.length > 0" class="journal__races">
          <li v-for="leg in races" :key="leg.id" class="journal__race" :class="{ 'journal__race--shut': !leg.open }">
            <div class="journal__race-leg">
              <p class="journal__race-name">{{ leg.title }}</p>
              <p v-if="!leg.open" class="journal__race-sub">
                <svg class="journal__lock" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7 11V8a5 5 0 0 1 10 0v3 M5.5 11h13v9h-13z" /></svg>
                Opens with a bronze on the leg before
              </p>
              <p v-else-if="Number.isFinite(leg.bestAt)" class="journal__race-sub">Flown {{ raceDate(leg.bestAt) }}</p>
            </div>
            <div v-if="leg.open" class="journal__race-best">
              <HudMedal :medal="leg.medal" :size="32" :label="Number.isFinite(leg.best) ? medalLabel(leg.medal) : 'No medal yet'" />
              <span v-if="Number.isFinite(leg.best)" class="journal__race-time">{{ raceClock(leg.best) }}</span>
              <span v-else class="journal__race-none">No time yet</span>
            </div>
            <ul v-if="leg.open" class="journal__race-pars" :aria-label="`${leg.title} medal times`">
              <li v-for="p in leg.pars" :key="p.medal" class="journal__race-par"><HudMedal :medal="p.medal" :size="16" />{{ p.name }} {{ p.time }}</li>
            </ul>
          </li>
        </ol>
        <p v-else class="journal__note">The races show once the line has loaded.</p>
      </template>
      <ul v-else-if="page === 'discoveries'" class="journal__grid journal__discoveries">
        <li v-for="entry in discoveries" :key="entry.id" class="journal__item" :class="{ 'journal__item--earned': entry.earned }">
          <div class="journal__thumb journal__thumb--sketch" aria-hidden="true">
            <svg viewBox="0 0 64 36" width="64" height="36"><path :d="SKETCHES[entry.id]" /></svg>
          </div>
          <span v-if="entry.earned" class="journal__stamp" aria-label="done">✓</span>
          <p class="journal__name">{{ entry.title }}</p>
          <p v-if="!entry.earned" class="journal__hint"><HudControlText :text="entry.hint" /></p>
        </li>
      </ul>
      <template v-else-if="page === 'photos'">
        <p v-if="state.album.length > 0" class="journal__note journal__album-note" :class="{ 'journal__album-note--full': state.album.length >= ALBUM_MAX }">
          <template v-if="state.album.length >= ALBUM_MAX">{{ state.album.length }} of {{ ALBUM_MAX }}, oldest will be replaced. </template>
          Starred photos are always kept: {{ starred }} of {{ STAR_MAX }} starred.
        </p>
        <ul v-if="state.album.length > 0" class="journal__grid journal__photos">
          <li v-for="photo in albumPhotos" :key="photo.id" class="journal__item journal__item--earned">
            <button type="button" class="journal__open" :aria-label="`Open ${photo.title}`" @click="view(photo.id)">
              <img class="journal__thumb" :src="photo.thumb" :alt="photo.title">
            </button>
            <span v-if="photo.starred" class="journal__star" aria-label="starred">
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z" /></svg>
            </span>
          </li>
        </ul>
        <p v-else class="journal__note journal__photos-empty">None yet. <HudControlText :text="photoModeHow" /> for photo mode: frames, filters and a free camera. The last {{ ALBUM_MAX }} shots are kept here, full size.</p>
      </template>
      <template v-else>
        <h3 class="journal__section hud-label">To take <span class="journal__tally">{{ open.length }}</span></h3>
        <p v-if="livingNote" class="journal__note">{{ LIVING_HINT }}</p>
        <ul v-if="open.length > 0" class="journal__missions">
          <li v-for="entry in open" :key="entry.id" class="journal__mission">
            <p class="journal__name">{{ entry.title }}</p>
            <ul class="journal__needs" :aria-label="`${entry.title} needs`">
              <li v-for="need in entry.needs" :key="need" class="journal__need">
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path :d="CHIP_ICONS[needIcon(need)]" /></svg>
                {{ needLabel(need) }}
              </li>
              <li v-if="entry.needs.length === 0" class="journal__need journal__need--any">Any time, any weather</li>
            </ul>
            <p class="journal__hint"><HudControlText :text="entry.hint" /></p>
          </li>
        </ul>
        <p v-else class="journal__note">Every postcard is taken.</p>
        <h3 class="journal__section hud-label">Taken <span class="journal__tally">{{ taken.length }}</span></h3>
        <ul v-if="taken.length > 0" class="journal__grid journal__taken">
          <li v-for="entry in taken" :key="entry.id" class="journal__item journal__item--earned">
            <button v-if="entry.thumb" type="button" class="journal__open" :aria-label="`Open ${entry.title}`" @click="view(entry.photo)">
              <img class="journal__thumb" :src="entry.thumb" :alt="entry.title">
            </button>
            <div v-else class="journal__thumb journal__thumb--empty" aria-hidden="true">
              <svg viewBox="0 0 64 36" width="64" height="36"><path d="M2 32l14-16 8 8 12-18 12 14 6-4 8 16z" /></svg>
            </div>
            <span class="journal__stamp" aria-label="taken">✓</span>
            <p class="journal__name">{{ entry.title }}</p>
          </li>
        </ul>
        <p v-else class="journal__note">None yet. Line up a postcard spot until the chip names it, then take the photo.</p>
        <h3 class="journal__section hud-label">Animals</h3>
        <ul class="journal__grid">
          <li v-for="entry in animals" :key="entry.id" class="journal__item" :class="{ 'journal__item--earned': entry.earned }">
            <button v-if="entry.earned && entry.thumb" type="button" class="journal__open" :aria-label="`Open ${entry.title}`" @click="view(entry.photo)">
              <img class="journal__thumb" :src="entry.thumb" :alt="entry.title">
            </button>
            <div v-else class="journal__thumb journal__thumb--empty" aria-hidden="true">
              <svg viewBox="0 0 64 36" width="64" height="36"><path d="M2 32l14-16 8 8 12-18 12 14 6-4 8 16z" /></svg>
            </div>
            <span v-if="entry.earned" class="journal__stamp" aria-label="found">✓</span>
            <p class="journal__name">{{ entry.title }}</p>
            <p v-if="!entry.earned" class="journal__hint"><HudControlText :text="entry.hint" /></p>
          </li>
        </ul>
      </template>
      </div>
      </Transition>
    </section>
    <HudPhotoViewer v-model="viewing" :photos="viewerPhotos" />
  </div>
  </Transition>
</template>

<style scoped>
.journal {
  position: absolute;
  inset: 0;
  z-index: 9;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: calc(var(--edge) + env(safe-area-inset-top)) calc(var(--edge) + env(safe-area-inset-right))
    calc(var(--edge) + env(safe-area-inset-bottom)) calc(var(--edge) + env(safe-area-inset-left));
  background: var(--hud-scrim);
  pointer-events: auto;
}

.journal-enter-active,
.journal-enter-active .journal__card {
  transition:
    opacity var(--duration-fast) var(--ease-smooth-out),
    transform var(--duration-fast) var(--ease-smooth-out);
}

.journal-leave-active,
.journal-leave-active .journal__card {
  transition:
    opacity var(--duration-quick) var(--ease-smooth-out),
    transform var(--duration-quick) var(--ease-smooth-out);
}

.journal-enter-from,
.journal-leave-to {
  opacity: 0;
}

.journal-enter-from .journal__card {
  transform: scale(0.96);
}

.journal-leave-to .journal__card {
  transform: scale(0.98);
}

.journal-page-enter-active {
  transition:
    opacity var(--duration-fast) var(--ease-smooth-out),
    transform var(--duration-fast) var(--ease-smooth-out);
}

.journal-page-leave-active {
  transition: opacity var(--duration-stagger) linear;
}

.journal-page-enter-from {
  opacity: 0;
  transform: translateY(var(--distance-micro));
}

.journal-page-leave-to {
  opacity: 0;
}

.journal__card {
  width: min(980px, 100%);
  max-height: 100%;
  overflow: auto;
  padding: var(--space-4) var(--space-5) var(--space-5);
  border-radius: var(--radius-lg);
  background: var(--hud-panel-strong);
}

.journal__head {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: baseline;
  column-gap: var(--space-3);
}

.journal__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: var(--leading-tight);
}

.journal__count {
  margin: 0;
  color: var(--hud-dim);
  font-size: var(--text-sm);
}

.journal__close {
  grid-column: 3;
  align-self: center;
}

.journal__count b {
  color: var(--hud-accent);
}

.journal__tabs {
  position: relative;
  display: grid;
  grid-template-columns: repeat(var(--count), minmax(0, 1fr));
  width: min(540px, 100%);
  margin: var(--space-4) 0 var(--space-5);
  padding: 3px;
  border-radius: var(--radius-sm);
  background: var(--hud-raised);
}

.journal__pill {
  position: absolute;
  top: 3px;
  bottom: 3px;
  left: 3px;
  width: calc((100% - 6px) / var(--count));
  border-radius: var(--radius-xs);
  background: var(--hud-selected);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
  transform: translateX(calc(var(--index) * 100%));
  transition: transform var(--duration-fast) var(--ease-smooth-out);
  pointer-events: none;
}

.journal__tab {
  position: relative;
  min-width: 0;
  min-height: 32px;
  padding: 0 var(--space-2);
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--hud-dim);
  font: inherit;
  font-size: var(--text-sm);
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  touch-action: manipulation;
  transition:
    color var(--duration-quick) ease-out,
    transform var(--duration-quick) var(--ease-smooth-out);
}

.journal__tab:active {
  transform: scale(0.96);
}

@media (hover: hover) {
  .journal__tab:hover {
    color: var(--hud-text);
  }
}

.journal__tab:focus-visible,
.journal__tab[data-pad-focus] {
  outline: 2px solid var(--red);
  outline-offset: -2px;
}

.journal__tab--on {
  color: var(--hud-text);
}

@media (pointer: coarse) {
  .journal__tab {
    min-height: var(--target);
  }
}

@media (prefers-reduced-motion: reduce) {
  .journal__pill {
    transition: none;
  }
}

.journal__album-note {
  margin-bottom: var(--space-3);
}

.journal__album-note--full {
  color: var(--hud-text);
}

.journal__star {
  position: absolute;
  top: var(--space-3);
  right: var(--space-3);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 2px solid var(--paper);
  border-radius: 50%;
  background: #f0d048;
  color: #3a2f10;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
}

.journal__star svg {
  fill: currentColor;
}

.journal__thumb--sketch {
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1.5px dashed var(--paper-edge);
  background: #efe9de;
}

.journal__thumb--sketch svg {
  width: 60%;
  height: auto;
  fill: none;
  stroke: #b9b1a3;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.journal__item--earned .journal__thumb--sketch {
  border-style: solid;
  background: #e4eef6;
}

.journal__item--earned .journal__thumb--sketch svg {
  stroke: var(--ink);
}

.journal__section {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: var(--space-5) 0 var(--space-3);
}

.journal__section:first-child,
.journal__tabs + .journal__section {
  margin-top: 0;
}

.journal__tally {
  min-width: 24px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-pill);
  line-height: 20px;
  background: var(--hud-raised);
  color: var(--hud-text);
  text-align: center;
  letter-spacing: 0;
}

.journal__note {
  margin: 0 0 var(--space-3);
  color: var(--hud-dim);
  font-size: var(--text-sm);
  line-height: var(--leading);
}

.journal__missions {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr));
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.journal__mission {
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--hud-border);
  border-left: 3px solid var(--red);
  border-radius: var(--radius-sm);
  background: var(--hud-raised);
}

.journal__mission .journal__name {
  margin: 0;
  color: var(--hud-text);
}

.journal__mission .journal__hint {
  margin: var(--space-2) 0 0;
  color: var(--hud-dim);
  font-size: var(--text-sm);
}

.journal__needs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin: var(--space-2) 0 0;
  padding: 0;
  list-style: none;
}

.journal__need {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  min-height: 24px;
  padding: 0 var(--space-2);
  border: 1px solid var(--hud-border);
  border-radius: var(--radius-pill);
  color: var(--hud-text);
  font-size: var(--text-xs);
  font-weight: 600;
}

.journal__need svg {
  flex: none;
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.journal__need--any {
  color: var(--hud-dim);
}

.journal__races {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.journal__race {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(140px, auto) minmax(0, 1.6fr);
  align-items: center;
  gap: var(--space-4);
  min-height: 64px;
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--hud-border);
  border-radius: var(--radius-sm);
  background: var(--hud-raised);
}

.journal__race--shut {
  grid-template-columns: minmax(0, 1fr);
  color: var(--hud-dim);
}

.journal__race-name {
  margin: 0;
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-weight: 600;
  line-height: 1.25;
}

.journal__race-sub {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin: var(--space-1) 0 0;
  color: var(--hud-dim);
  font-size: var(--text-xs);
}

.journal__lock {
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linejoin: round;
}

.journal__race-best {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.journal__race-time {
  font-size: var(--text-lg);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.journal__race-none {
  color: var(--hud-dim);
  font-size: var(--text-sm);
}

.journal__race-pars {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--space-1) var(--space-3);
  margin: 0;
  padding: 0;
  color: var(--hud-dim);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  list-style: none;
}

.journal__race-par {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  white-space: nowrap;
}

@media (max-width: 720px) {
  .journal__race {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--space-2) var(--space-3);
  }

  .journal__race-pars {
    grid-column: 1 / -1;
    justify-content: flex-start;
  }
}

.journal__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
  gap: var(--space-4);
  margin: 0;
  padding: 0;
  list-style: none;
}

.journal__item {
  position: relative;
  padding: var(--space-2) var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--paper);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.18);
  color: var(--ink);
  text-shadow: none;
}

.journal__open {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: none;
  cursor: zoom-in;
}

.journal__open:focus-visible {
  outline: 2px solid var(--red);
  outline-offset: 2px;
}

.journal__thumb {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  border-radius: 2px;
}

.journal__thumb--empty {
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1.5px dashed var(--paper-edge);
  background: #efe9de;
}

.journal__thumb--empty svg {
  fill: none;
  stroke: #b9b1a3;
  stroke-width: 2;
  stroke-linejoin: round;
}

.journal__stamp {
  position: absolute;
  top: var(--space-3);
  right: var(--space-3);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 2px solid var(--paper);
  border-radius: 50%;
  background: var(--red);
  color: var(--on-red);
  font-size: var(--text-sm);
  font-weight: 700;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
}

.journal__name {
  margin: var(--space-2) var(--space-1) 0;
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-weight: 600;
  line-height: 1.25;
}

.journal__item:not(.journal__item--earned) .journal__name {
  color: var(--ink-dim);
}

.journal__hint {
  margin: var(--space-1) var(--space-1) 0;
  color: var(--ink-dim);
  font-size: var(--text-xs);
  line-height: var(--leading);
}

@media (max-height: 500px) {
  .journal__grid {
    grid-template-columns: repeat(auto-fill, minmax(144px, 1fr));
  }
}

@media (max-width: 480px) {
  .journal__card {
    padding: var(--space-3) var(--space-3) var(--space-4);
  }

  .journal__grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-3);
  }
}
</style>
