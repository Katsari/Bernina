/**
 * The tuning panel's state: every value of the three look files as the dev
 * server reads them from disk when the panel opens, edits written straight
 * into the running look objects (the passes and materials read them every
 * frame, or after the render graphs are rebuilt), and a save that writes
 * the edited values back into the files.
 */
import { computed, ref } from 'vue'
import * as frameLook from '~/engine/painterly/look/frame'
import * as surfacesLook from '~/engine/painterly/look/surfaces'
import * as airLook from '~/engine/painterly/look/air'
import { LOOK_REBUILD_EVENT } from './events'

export type LookValue = number | boolean | string

/** One value as `server/utils/look-source.ts` reads it. */
export interface LookEntry {
  path: string
  value: LookValue
  range?: [number, number]
  comment: string
}

interface LookFileEntries {
  file: LookFileName
  exportName: string
  entries: LookEntry[]
}

export type LookFileName = 'frame' | 'surfaces' | 'air'

const MODULES: Record<LookFileName, Record<string, unknown>> = { frame: frameLook, surfaces: surfacesLook, air: airLook }
const ROUTE = '/api/dev/look'
/** Quiet time after the last edit before the render graphs are rebuilt, ms. */
const REBUILD_DELAY_MS = 350

/**
 * Values read only when a scene material is built, which a graph rebuild
 * does not reach: they show after Save, when the dev server reloads the page.
 * A path ending in a dot covers its whole section.
 */
const READ_AT_MATERIAL_BUILD: Record<LookFileName, readonly string[]> = {
  frame: [],
  surfaces: ['foliage.crownRoundness', 'rock.lichenMetres', 'south.warmFromLat', 'south.warmFullLat', 'terrain.patchMetres', 'terrain.lichenMetres', 'terrain.farBrush'],
  air: ['particles.', 'clouds.shadowDepth', 'alpenglow.colour'],
}

/** Air values the CPU reads each frame; every other air value is baked into a pass and needs a graph rebuild. */
const AIR_READ_EACH_FRAME = ['light.', 'alpenglow.', 'wind.', 'start.']

const matches = (keys: readonly string[], path: string): boolean => keys.some((key) => (key.endsWith('.') ? path.startsWith(key) : path === key))

export function readAtMaterialBuild(file: LookFileName, path: string): boolean {
  return matches(READ_AT_MATERIAL_BUILD[file], path)
}

function bakedIntoPasses(file: LookFileName, path: string): boolean {
  return file === 'air' && !matches(AIR_READ_EACH_FRAME, path)
}

/** The slider's ends: the comment's range, or 0 to twice the value. */
export function sliderRange(entry: LookEntry): [number, number] {
  if (entry.range) return entry.range
  const value = Number(entry.value)
  return value < 0 ? [2 * value, 0] : [0, Math.max(1, 2 * value)]
}

function setIn(root: unknown, path: string, value: LookValue): boolean {
  const keys = path.split('.')
  let node = root as Record<string, unknown> | undefined
  for (const key of keys.slice(0, -1)) node = node?.[key] as Record<string, unknown> | undefined
  const last = keys[keys.length - 1]!
  if (!node || !(last in node)) return false
  node[last] = value
  return true
}

export function useLookPanel() {
  const files = ref<LookFileEntries[]>([])
  /** Values changed since the last load or save, by file, then path. */
  const edits = ref<Record<LookFileName, Record<string, LookValue>>>({ frame: {}, surfaces: {}, air: {} })
  const status = ref('')
  let rebuildTimer: ReturnType<typeof setTimeout> | null = null
  const dirty = computed(() => Object.values(edits.value).some((changes) => Object.keys(changes).length > 0))

  async function load(): Promise<void> {
    status.value = 'reading the look files'
    const response = await fetch(ROUTE)
    if (!response.ok) {
      status.value = `could not read the look files: ${response.status}`
      return
    }
    files.value = (await response.json()) as LookFileEntries[]
    edits.value = { frame: {}, surfaces: {}, air: {} }
    // The files may hold values saved after the page loaded; the running objects take them too.
    for (const { file, exportName, entries } of files.value) for (const entry of entries) setIn(MODULES[file][exportName], entry.path, entry.value)
    status.value = ''
  }

  function edit(file: LookFileName, entry: LookEntry, value: LookValue): void {
    const group = files.value.find((f) => f.file === file)
    if (!group) return
    entry.value = value
    edits.value[file][entry.path] = value
    if (!setIn(MODULES[file][group.exportName], entry.path, value)) {
      status.value = `${file}: ${entry.path} is not in the running module; reload the page to see it`
      return
    }
    if (readAtMaterialBuild(file, entry.path)) {
      status.value = `${entry.path} shows after Save, when the page reloads`
      return
    }
    if (!bakedIntoPasses(file, entry.path)) return
    if (rebuildTimer) clearTimeout(rebuildTimer)
    rebuildTimer = setTimeout(() => dispatchEvent(new Event(LOOK_REBUILD_EVENT)), REBUILD_DELAY_MS)
  }

  async function save(): Promise<void> {
    for (const file of Object.keys(edits.value) as LookFileName[]) {
      const changes = edits.value[file]
      if (Object.keys(changes).length === 0) continue
      const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ file, changes }) })
      if (!response.ok) {
        status.value = `${file} not saved: ${response.statusText}`
        return
      }
      edits.value[file] = {}
    }
    status.value = 'saved'
  }

  return { files, edits, status, dirty, load, edit, save }
}
