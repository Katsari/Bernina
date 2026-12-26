<script setup lang="ts">
import { computed, ref } from 'vue'
import { credits } from '~/data/credits'

// Licences that require a credit come first so they cannot be missed; CC0 sources follow as thanks.
const groups = computed(() => [
  { head: 'Credits', list: credits.filter((credit) => credit.required) },
  { head: 'With thanks, CC0', list: credits.filter((credit) => !credit.required) },
])
const open = ref<string | null>(null)

function toggle(url: string) {
  open.value = open.value === url ? null : url
}
</script>

<template>
  <div class="credits">
    <section v-for="group in groups" :key="group.head" class="credits__group">
      <h3 class="credits__head hud-label">{{ group.head }}</h3>
      <ul class="credits__list">
        <li v-for="credit in group.list" :key="credit.url" class="credits__item">
          <span class="credits__what">{{ credit.what }}</span>
          <span class="credits__by">
            <a :href="credit.url" target="_blank" rel="noopener noreferrer">{{ credit.author }}</a><span class="credits__licence">{{ credit.licence }}</span>
          </span>
          <template v-if="credit.notice">
            <button
              type="button"
              class="credits__more"
              :class="{ 'credits__more--open': open === credit.url }"
              :aria-expanded="open === credit.url"
              @click="toggle(credit.url)"
            >
              Licence details
              <svg class="credits__chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>
            </button>
            <div class="credits__fold" :class="{ 'credits__fold--open': open === credit.url }">
              <div class="credits__clip">
                <p class="credits__notice">{{ credit.notice }}</p>
              </div>
            </div>
          </template>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.credits__group + .credits__group {
  margin-top: var(--space-5);
}

.credits__head {
  margin: 0 0 var(--space-2);
  padding: 0 var(--space-1);
}

.credits__list {
  margin: 0;
  padding: 0;
  border-radius: var(--radius);
  background: var(--hud-raised);
  list-style: none;
}

.credits__item {
  display: flex;
  flex-direction: column;
  padding: var(--space-2) var(--space-3);
}

.credits__item + .credits__item {
  border-top: 1px solid var(--hud-hairline);
}

.credits__what {
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: var(--leading-tight);
}

/* Two boxes, so a long licence moves under the source whole instead of wrapping round the link. */
.credits__by {
  display: flex;
  flex-wrap: wrap;
  column-gap: var(--space-2);
  margin-top: 2px;
  font-size: var(--text-xs);
  line-height: var(--leading-tight);
}

.credits__licence {
  color: var(--hud-dim);
}

a {
  color: var(--hud-accent);
  font-weight: 600;
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
}

.credits__more {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 2px;
  margin: var(--space-1) 0 0 calc(-1 * var(--space-1));
  padding: 2px var(--space-1);
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--hud-dim);
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 600;
  cursor: pointer;
  transition: color var(--duration-quick) ease-out;
}

@media (hover: hover) {
  .credits__more:hover {
    color: var(--hud-text);
  }
}

.credits__chevron {
  width: var(--icon-sm);
  height: var(--icon-sm);
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
  transition: transform var(--duration-fast) var(--ease-smooth-out);
}

.credits__more--open .credits__chevron {
  transform: scaleY(-1);
}

/* The notice folds by its grid row, so its height needs no measuring. */
.credits__fold {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows var(--duration-fast) var(--ease-smooth-out);
}

.credits__fold--open {
  grid-template-rows: 1fr;
}

.credits__clip {
  overflow: hidden;
}

.credits__notice {
  margin: 0;
  padding-top: var(--space-1);
  color: var(--hud-dim);
  font-size: var(--text-xs);
  line-height: var(--leading);
  opacity: 0;
  visibility: hidden;
  transition:
    opacity var(--duration-quick) ease-out,
    visibility 0s linear var(--duration-fast);
}

.credits__fold--open .credits__notice {
  opacity: 1;
  visibility: visible;
  transition-delay: 0s;
}

@media (prefers-reduced-motion: reduce) {
  .credits__fold,
  .credits__chevron {
    transition: none;
  }
}
</style>
