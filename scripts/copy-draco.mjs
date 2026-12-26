#!/usr/bin/env node
/**
 * Copies the Draco decoder out of the installed `three` into `public/draco/`.
 *
 * The decoder has to be served from the site, not a CDN, and it has to match
 * the `DRACOLoader` that loads it. Running this from `postinstall` means a
 * `three` upgrade cannot leave a stale decoder behind.
 *
 * The asm.js fallback `draco_decoder.js` is left out on purpose. It is 512 KB
 * raw and only a browser without WebAssembly would ever ask for it.
 */
import { copyFileSync, mkdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const from = join(root, 'node_modules/three/examples/jsm/libs/draco/gltf')
const to = join(root, 'public/draco')
const FILES = ['draco_wasm_wrapper.js', 'draco_decoder.wasm']

try {
  statSync(from)
} catch {
  console.error(`No Draco decoder at ${from}. Is "three" installed?`)
  process.exit(1)
}

mkdirSync(to, { recursive: true })
for (const file of FILES) {
  copyFileSync(join(from, file), join(to, file))
}
console.log(`Draco decoder copied into public/draco/: ${FILES.join(', ')}`)
