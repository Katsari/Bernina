import type { Nuxt, NuxtPage } from '@nuxt/schema'
import type { Plugin } from 'vite'
import { BRAND } from './app/data/brand'

/**
 * Stops the build from emitting its own copies of the Draco decoder.
 *
 * Three's `DRACOLoader` names its decoder files with `new URL(..., import.meta.url)`, so Vite
 * emits five hashed copies into `_nuxt/` that are never fetched, because the loader is pointed
 * at `/draco/`. Rewriting those constants to the served path removes the copies.
 */
function dracoFromPublicOnly(): Plugin {
  /** Three 0.1xx builds five decoder paths from `import.meta.url`; one survivor keeps Vite emitting that file. */
  const EXPECTED_REWRITES = 5

  /**
   * Quote style, `.toString()`, `.href` and the `gltf/` subfolder are all
   * optional, so an upstream edit to any of them still matches and the count
   * below stays meaningful.
   */
  const ASSET_URL =
    /new URL\(\s*(['"])[^'"]*libs\/draco\/(?:gltf\/)?([\w.]+)\1\s*,\s*import\.meta\.url\s*\)(?:\.toString\(\)|\.href)?/g

  return {
    name: 'bernina-draco-from-public-only',
    enforce: 'pre',
    transform(code: string, id: string) {
      const normalised = id.split('\\').join('/')
      const isDracoLoader =
        normalised.includes('three/examples/jsm/loaders/DRACOLoader') ||
        normalised.includes('three/addons/loaders/DRACOLoader')
      if (!isDracoLoader) return null

      let rewrites = 0
      const out = code.replace(ASSET_URL, (_match, _quote: string, file: string) => {
        rewrites++
        return JSON.stringify(`/draco/${file}`)
      })

      // A missed rewrite ships extra decoder copies (278 KB brotli) that the JS limit alone does not catch.
      if (rewrites < EXPECTED_REWRITES) {
        throw new Error(
          `bernina-draco-from-public-only rewrote ${rewrites} of ${EXPECTED_REWRITES} ` +
            `decoder paths in ${id}. The three release probably changed how DRACOLoader ` +
            'names its default decoder files. Update ASSET_URL and EXPECTED_REWRITES in ' +
            'nuxt.config.ts, then confirm `npm run build` emits no _nuxt/draco* file.',
        )
      }

      return { code: out, map: null }
    },
  }
}

/** Lab pages under `pages/lab/` and the WebGL reference engine at `/reference` are dev-server tools and never ship. */
function devPagesInDevOnly(_options: unknown, nuxt: Nuxt): void {
  if (nuxt.options.dev) return
  nuxt.hook('pages:extend', (pages: NuxtPage[]) => {
    // The hook hands over the list itself, so it is filtered in place.
    const kept = pages.filter((page) => !page.path.startsWith('/lab/') && page.path !== '/reference')
    pages.splice(0, pages.length, ...kept)
  })
}

/** The served icon set. `npm run icons` draws it and the other concepts; copy one here to switch. */
/**
 * The PWA module writes `manifest.webmanifest` into builds only; on the dev
 * server the link would load the page itself, which the browser reports as
 * a manifest syntax error.
 */
function manifestInBuildsOnly(_options: unknown, nuxt: Nuxt): void {
  if (!nuxt.options.dev) return
  const head = nuxt.options.app.head
  head.link = (head.link ?? []).filter((link) => link.rel !== 'manifest')
}

const ICONS = '/icons'

const DAY = 24 * 60 * 60

export default defineNuxtConfig({
  compatibilityDate: '2026-09-20',

  modules: ['@vite-pwa/nuxt', devPagesInDevOnly, manifestInBuildsOnly],

  // The whole site is one WebGL page. Server rendering would only produce an
  // empty canvas, so it is off everywhere.
  ssr: false,

  devtools: { enabled: false },

  nitro: {
    preset: 'static',
  },

  app: {
    head: {
      title: BRAND.name,
      htmlAttrs: { lang: 'en' },
      meta: [
        { charset: 'utf-8' },
        {
          name: 'viewport',
          content: 'width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no',
        },
        { name: 'description', content: BRAND.tagline },
        { name: 'color-scheme', content: 'light dark' },
        { name: 'theme-color', content: BRAND.themeColor },
        { name: 'apple-mobile-web-app-title', content: BRAND.name },
      ],
      // `display=swap` so a slow font never blocks the world. The stylesheet loads as print-only and
      // switches itself on, so the loading screen paints without waiting for another origin.
      link: [
        { rel: 'icon', href: `${ICONS}/favicon.ico`, sizes: '32x32' },
        { rel: 'icon', href: `${ICONS}/favicon.svg`, type: 'image/svg+xml' },
        { rel: 'apple-touch-icon', href: `${ICONS}/apple-touch-icon.png` },
        { rel: 'manifest', href: '/manifest.webmanifest' },
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
        {
          rel: 'stylesheet',
          href: 'https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Source+Sans+3:wght@400;600;700&display=swap',
          media: 'print',
          onload: "this.media='all'",
        },
      ],
    },
  },

  spaLoadingTemplate: 'spa-loading-template.html',

  css: ['~/assets/css/app.css'],

  vite: {
    plugins: [dracoFromPublicOnly()],
    build: {
      // `BERNINA_UNMINIFIED=1 npm run build` keeps function names, for CPU profiles of the built site.
      minify: process.env.BERNINA_UNMINIFIED !== '1',
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes('node_modules/three/')) return 'three'
          },
        },
      },
    },
  },

  typescript: {
    strict: true,
  },

  pwa: {
    // `app/plugins/pwa.client.ts` registers the worker once the first frame is up and applies
    // updates only on the loading screen, so the module's own plugin and prompt are off.
    registerType: 'prompt',
    injectRegister: false,
    client: { registerPlugin: false },
    includeManifestIcons: false,
    manifest: {
      id: '/',
      name: BRAND.name,
      short_name: BRAND.name,
      description: BRAND.description,
      lang: 'en',
      categories: ['games', 'travel'],
      start_url: '/',
      scope: '/',
      // Browsers that know `display_override` open full screen; the rest fall back to standalone.
      display: 'standalone',
      display_override: ['fullscreen', 'standalone'],
      orientation: 'any',
      theme_color: BRAND.themeColor,
      background_color: BRAND.backgroundColor,
      icons: [
        { src: `${ICONS}/pwa-192x192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: `${ICONS}/pwa-512x512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: `${ICONS}/maskable-512x512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        { src: `${ICONS}/monochrome-512x512.png`, sizes: '512x512', type: 'image/png', purpose: 'monochrome' },
      ],
    },
    workbox: {
      // Everything the game needs to start and play offline. The swissALTI3D detail tiles and the
      // map sheet are only fetched near the camera or on demand, so they are cached as they are used.
      globPatterns: ['**/*.{html,js,css,wasm,woff,woff2,webp,png,svg,ico,json,bin,glb}'],
      globIgnores: ['200.html', '404.html', 'data/detail/**', 'data/map/**', 'models/fixtures/**'],
      maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      navigateFallback: '/',
      cleanupOutdatedCaches: true,
      // Takes the first visit's page too, so detail tiles fetched later in that session are kept.
      clientsClaim: true,
      skipWaiting: false,
      runtimeCaching: [
        {
          urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/data\/(detail|map)\//.test(url.pathname),
          handler: 'StaleWhileRevalidate',
          options: {
            cacheName: 'bernina-streamed',
            expiration: { maxEntries: 400, maxAgeSeconds: 60 * DAY, purgeOnQuotaError: true },
            cacheableResponse: { statuses: [200] },
          },
        },
        {
          urlPattern: ({ url }) => url.origin === 'https://fonts.googleapis.com',
          handler: 'StaleWhileRevalidate',
          options: { cacheName: 'google-fonts-css', expiration: { maxEntries: 4 } },
        },
        {
          urlPattern: ({ url }) => url.origin === 'https://fonts.gstatic.com',
          handler: 'CacheFirst',
          options: {
            cacheName: 'google-fonts',
            expiration: { maxEntries: 16, maxAgeSeconds: 365 * DAY },
            cacheableResponse: { statuses: [0, 200] },
          },
        },
      ],
    },
  },
})
