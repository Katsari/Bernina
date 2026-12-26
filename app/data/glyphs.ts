/** Controller button glyphs as `{pad:<family>:<control>}` tokens inside control texts. */
import type { PadFamily } from '../engine/api/state'
import { PAD_BUTTONS, padButtonName, type PadControl } from '../engine/flight/pad-map'

export { padToken, type PadControl } from '../engine/flight/pad-map'

const FAMILIES: readonly string[] = ['playstation', 'xbox', 'nintendo', 'generic']
const CONTROLS: readonly string[] = [...PAD_BUTTONS, 'lstick', 'rstick', 'dpad']

const TOKEN = /\{pad:(\w+):(\w+)\}/g

export type FacePosition = 'south' | 'east' | 'west' | 'north'

/** Drawn in a box 24 units tall and `width` wide. */
export interface Glyph {
  name: string
  kind: 'symbol' | 'disc' | 'cluster' | 'shoulder' | 'trigger' | 'small' | 'touchpad' | 'stick' | 'dpad'
  width: number
  symbol?: 'cross' | 'circle' | 'square' | 'triangle'
  color?: string
  label?: string
  position?: FacePosition
  icon?: 'lines' | 'view' | 'plus' | 'minus' | 'share' | 'home'
  arm?: 'up' | 'down' | 'left' | 'right'
}

export const PLAYSTATION_COLORS = { cross: '#7fb2f0', circle: '#ff6b6b', square: '#f09ad8', triangle: '#3fd6a8' } as const
export const XBOX_COLORS = { A: '#5fc13a', B: '#e8483f', X: '#3d8ff0', Y: '#f4c02e' } as const

const PS_SYMBOL: Record<FacePosition, keyof typeof PLAYSTATION_COLORS> = { south: 'cross', east: 'circle', west: 'square', north: 'triangle' }
const XBOX_LETTER: Record<FacePosition, keyof typeof XBOX_COLORS> = { south: 'A', east: 'B', west: 'X', north: 'Y' }
/** Nintendo prints B at the bottom, A at the right, Y at the left, X at the top. */
const NINTENDO_LETTER: Record<FacePosition, string> = { south: 'B', east: 'A', west: 'Y', north: 'X' }
const GENERIC_FACE: Record<FacePosition, string> = { south: 'bottom face button', east: 'right face button', west: 'left face button', north: 'top face button' }

const SHOULDER_LABELS: Record<PadFamily, Record<'l1' | 'r1' | 'l2' | 'r2', string>> = {
  playstation: { l1: 'L1', r1: 'R1', l2: 'L2', r2: 'R2' },
  xbox: { l1: 'LB', r1: 'RB', l2: 'LT', r2: 'RT' },
  nintendo: { l1: 'L', r1: 'R', l2: 'ZL', r2: 'ZR' },
  generic: { l1: 'LB', r1: 'RB', l2: 'LT', r2: 'RT' },
}

const SMALL_ICONS: Record<PadFamily, Record<'start' | 'select', Glyph['icon']>> = {
  playstation: { start: 'lines', select: 'share' },
  xbox: { start: 'lines', select: 'view' },
  nintendo: { start: 'plus', select: 'minus' },
  generic: { start: 'lines', select: 'view' },
}

function isFace(control: PadControl): control is FacePosition {
  return control === 'south' || control === 'east' || control === 'west' || control === 'north'
}

export function padGlyph(family: PadFamily, control: PadControl): Glyph {
  if (control === 'lstick' || control === 'rstick') return { name: control === 'lstick' ? 'left stick' : 'right stick', kind: 'stick', width: 24, label: control === 'lstick' ? 'L' : 'R' }
  if (control === 'l3' || control === 'r3') return { name: padButtonName(family, control), kind: 'stick', width: 24, label: control === 'l3' ? 'L3' : 'R3' }
  if (control === 'dpad') return { name: 'D-pad', kind: 'dpad', width: 24 }
  if (control === 'up' || control === 'down' || control === 'left' || control === 'right') return { name: padButtonName(family, control), kind: 'dpad', width: 24, arm: control }
  const name = padButtonName(family, control)
  if (isFace(control)) {
    if (family === 'playstation') {
      const symbol = PS_SYMBOL[control]
      return { name, kind: 'symbol', width: 24, symbol, color: PLAYSTATION_COLORS[symbol] }
    }
    if (family === 'xbox') {
      const letter = XBOX_LETTER[control]
      return { name, kind: 'disc', width: 24, label: letter, color: XBOX_COLORS[letter] }
    }
    if (family === 'nintendo') return { name, kind: 'cluster', width: 24, position: control, label: NINTENDO_LETTER[control] }
    return { name: GENERIC_FACE[control], kind: 'cluster', width: 24, position: control }
  }
  if (control === 'l1' || control === 'r1') return { name, kind: 'shoulder', width: 32, label: SHOULDER_LABELS[family][control] }
  if (control === 'l2' || control === 'r2') return { name, kind: 'trigger', width: 32, label: SHOULDER_LABELS[family][control] }
  if (control === 'touchpad' && family === 'playstation') return { name: 'touchpad', kind: 'touchpad', width: 38 }
  if (control === 'home') return { name, kind: 'small', width: 24, icon: 'home' }
  const slot = control === 'start' ? 'start' : 'select'
  return { name: padButtonName(family, control), kind: 'small', width: 24, icon: SMALL_ICONS[family][slot] }
}

function tokenGlyph(family: string, control: string): Glyph | null {
  if (!FAMILIES.includes(family) || !CONTROLS.includes(control)) return null
  return padGlyph(family as PadFamily, control as PadControl)
}

export type ControlPart = { text: string; glyph?: undefined } | { glyph: Glyph; text?: undefined }

export function controlParts(text: string): ControlPart[] {
  const parts: ControlPart[] = []
  let at = 0
  for (const m of text.matchAll(TOKEN)) {
    const glyph = tokenGlyph(m[1]!, m[2]!)
    if (!glyph) continue
    if (m.index! > at) parts.push({ text: text.slice(at, m.index) })
    parts.push({ glyph })
    at = m.index! + m[0].length
  }
  if (at < text.length) parts.push({ text: text.slice(at) })
  return parts
}

export function hasGlyph(text: string): boolean {
  return controlParts(text).some((p) => p.glyph)
}

export function plainControlText(text: string): string {
  return controlParts(text)
    .map((p) => (p.glyph ? p.glyph.name : p.text))
    .join('')
}
