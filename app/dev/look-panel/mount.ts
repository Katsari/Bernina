import { createApp } from 'vue'
import LookPanel from '~/components/dev/LookPanel.vue'

/** Mounts the tuning panel as an app of its own over the page, so the game's components never know of it. */
export function mountLookPanel(): void {
  const host = document.createElement('div')
  host.id = 'look-panel'
  document.body.appendChild(host)
  createApp(LookPanel).mount(host)
}
