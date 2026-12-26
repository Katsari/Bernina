/**
 * Mounts the live tuning panel on the dev server. The import sits behind
 * `import.meta.dev`, which builds replace with false, so no build carries
 * the panel.
 */
export default defineNuxtPlugin(() => {
  if (!import.meta.dev) return
  void import('~/dev/look-panel/mount').then(({ mountLookPanel }) => mountLookPanel())
})
