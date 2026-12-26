/**
 * `?lookSet=surfaces.rock.planeBend:0,surfaces.brush.colour:0`: look numbers
 * set in place for a shot, so one loaded world can turn a part of the paint
 * off and on. Values the shader reads every frame show at once; "Read at
 * build" values do not change. Pure, so it is checked in Node.
 */
import { AIR_LOOK } from './air'
import { FRAME_LOOK } from './frame'
import { SURFACES_LOOK } from './surfaces'

const LOOKS: Record<string, object> = { surfaces: SURFACES_LOOK, air: AIR_LOOK, frame: FRAME_LOOK }
/** The value each path held before its first override, so the next shot starts from the look file again. */
const original = new Map<string, number>()

type Section = Record<string, unknown>

function section(path: string): { holder: Section; key: string } | null {
  const parts = path.split('.')
  const key = parts.pop()
  let holder: unknown = LOOKS[parts.shift() ?? '']
  for (const part of parts) holder = holder && typeof holder === 'object' ? (holder as Section)[part] : undefined
  if (!key || !holder || typeof holder !== 'object' || typeof (holder as Section)[key] !== 'number') return null
  return { holder: holder as Section, key }
}

/**
 * Restores every number an earlier call changed, then sets the ones `search`
 * names in its `lookSet` parameter. Unknown paths and values that are not
 * finite numbers are skipped.
 *
 * @returns The paths it set.
 */
export function applyLookSet(search: string): string[] {
  for (const [path, value] of original) {
    const found = section(path)
    if (found) found.holder[found.key] = value
  }
  const set: string[] = []
  for (const pair of (new URLSearchParams(search).get('lookSet') ?? '').split(',')) {
    const [path, raw] = pair.split(':')
    const value = Number(raw)
    const found = path ? section(path) : null
    if (!found || raw === undefined || raw.trim() === '' || !Number.isFinite(value)) continue
    if (!original.has(path!)) original.set(path!, found.holder[found.key] as number)
    found.holder[found.key] = value
    set.push(path!)
  }
  return set
}
