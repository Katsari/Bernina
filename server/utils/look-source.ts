/**
 * Reads and rewrites the tuning values in a look file
 * (`app/engine/painterly/look/*.ts`) as source text, so a save keeps every
 * comment and the layout. The format it understands is one key per line:
 * `key: {` opens a group, `},` closes it, and `key: value,` holds a number,
 * a boolean or a quoted '#rrggbb' colour. A "Range a to b." in the comment
 * above a key gives the panel's slider its ends. Lines in any other form are
 * left alone and not offered.
 */

export type LookValue = number | boolean | string

export interface LookEntry {
  /** Dotted path from the exported object, for example `kuwahara.radius`. */
  path: string
  value: LookValue
  /** The comment's "Range a to b.", if it has one. */
  range?: [number, number]
  /** The comment above the key, without its markers. */
  comment: string
  /** Index of the line that holds the value. */
  line: number
}

const OPEN = /^\s*(?:export\s+const\s+(\w+)\s*(?::[^=]+)?=\s*\{|(\w+)\s*:\s*\{)\s*$/
const CLOSE = /^\s*\}\s*(?:as\s+const)?\s*,?\s*$/
const VALUE = /^(\s*)(\w+)(\s*:\s*)(-?\d+(?:\.\d+)?(?:e-?\d+)?|true|false|'#[0-9a-fA-F]{6}')(\s*,?\s*)$/
const RANGE = /Range (-?\d+(?:\.\d+)?) to (-?\d+(?:\.\d+)?)/

function parseValue(text: string): LookValue {
  if (text === 'true') return true
  if (text === 'false') return false
  if (text.startsWith("'")) return text.slice(1, -1)
  return Number(text)
}

function formatValue(value: LookValue): string {
  if (typeof value === 'string') return `'${value}'`
  if (typeof value === 'boolean') return String(value)
  // Enough digits for any slider step, and no binary noise such as 0.30000000000000004.
  return String(Number(value.toPrecision(6)))
}

/** Every value the format above can read, in file order. Paths start inside the exported object. */
export function lookEntries(source: string): LookEntry[] {
  const entries: LookEntry[] = []
  const stack: string[] = []
  let comment: string[] = []
  let inComment = false
  const lines = source.split('\n')
  lines.forEach((text, line) => {
    const trimmed = text.trim()
    if (trimmed.startsWith('/**') || inComment) {
      if (trimmed.startsWith('/**')) comment = []
      inComment = !trimmed.endsWith('*/')
      comment.push(trimmed.replace(/^\/\*\*|\*\/$|^\*/g, '').trim())
      return
    }
    const open = OPEN.exec(text)
    if (open) {
      stack.push(open[1] ?? open[2]!)
      comment = []
      return
    }
    if (CLOSE.test(text) && stack.length > 0) {
      stack.pop()
      comment = []
      return
    }
    const value = VALUE.exec(text)
    if (value && stack.length > 0) {
      const note = comment.join(' ').trim()
      const range = RANGE.exec(note)
      entries.push({
        path: [...stack.slice(1), value[2]!].join('.'),
        value: parseValue(value[4]!),
        range: range ? [Number(range[1]), Number(range[2])] : undefined,
        comment: note,
        line,
      })
    }
    comment = []
  })
  return entries
}

/**
 * `source` with the values at `changes` (by dotted path) written in. A path
 * the file does not hold, or a value of another type, throws, so a save never
 * half-applies.
 */
export function writeLook(source: string, changes: Record<string, LookValue>): string {
  const lines = source.split('\n')
  const byPath = new Map(lookEntries(source).map((e) => [e.path, e]))
  for (const [path, value] of Object.entries(changes)) {
    const entry = byPath.get(path)
    if (!entry) throw new Error(`no look value at ${path}`)
    if (typeof entry.value !== typeof value) throw new Error(`${path} holds a ${typeof entry.value}, not a ${typeof value}`)
    if (typeof value === 'string' && !/^#[0-9a-fA-F]{6}$/.test(value)) throw new Error(`${path} takes a '#rrggbb' colour`)
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error(`${path} takes a finite number`)
    const match = VALUE.exec(lines[entry.line]!)!
    lines[entry.line] = `${match[1]}${match[2]}${match[3]}${formatValue(value)}${match[5]}`
  }
  return lines.join('\n')
}
