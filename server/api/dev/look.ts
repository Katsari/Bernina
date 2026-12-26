/**
 * The live tuning panel's file access, on the dev server only: GET lists the
 * values of the three look files as they are on disk now, and POST
 * `{ file, changes }` writes changed values back into one of them. The
 * colour rules in `palette.ts` are never offered or written. Builds are
 * static, so no built site has this route.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { lookEntries, writeLook, type LookValue } from '../../utils/look-source'

/** Look file name to the object it exports. */
const LOOK_FILES = { frame: 'FRAME_LOOK', surfaces: 'SURFACES_LOOK', air: 'AIR_LOOK' } as const
type LookFile = keyof typeof LOOK_FILES

function isLookFile(name: unknown): name is LookFile {
  return typeof name === 'string' && Object.hasOwn(LOOK_FILES, name)
}

const pathOf = (file: LookFile): string => join(process.cwd(), 'app/engine/painterly/look', `${file}.ts`)

export default defineEventHandler(async (event) => {
  if (!import.meta.dev) throw createError({ statusCode: 404 })
  if (event.method === 'GET') {
    return Promise.all(
      (Object.keys(LOOK_FILES) as LookFile[]).map(async (file) => ({ file, exportName: LOOK_FILES[file], entries: lookEntries(await readFile(pathOf(file), 'utf8')) })),
    )
  }
  if (event.method === 'POST') {
    const body = await readBody<{ file?: unknown; changes?: unknown }>(event)
    if (!isLookFile(body.file) || typeof body.changes !== 'object' || body.changes === null) throw createError({ statusCode: 400, statusMessage: 'expected { file: frame|surfaces|air, changes: { path: value } }' })
    const path = pathOf(body.file)
    try {
      const written = writeLook(await readFile(path, 'utf8'), body.changes as Record<string, LookValue>)
      await writeFile(path, written)
      return { file: body.file, entries: lookEntries(written) }
    } catch (error) {
      throw createError({ statusCode: 400, statusMessage: error instanceof Error ? error.message : String(error) })
    }
  }
  throw createError({ statusCode: 405 })
})
