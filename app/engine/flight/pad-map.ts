// Most pads arrive with the browser's "standard" mapping. A pad with no mapping is
// read with a small table for the common Linux driver orders.
import type { PadFamily } from '../api/state'
import { STICK_CURVE } from './stick'

export const PAD_BUTTONS = [
  'south', 'east', 'west', 'north',
  'l1', 'r1', 'l2', 'r2',
  'select', 'start', 'l3', 'r3',
  'up', 'down', 'left', 'right',
  'home', 'touchpad',
] as const
export type PadButton = (typeof PAD_BUTTONS)[number]

/** Where each input sits in `Gamepad.buttons` and `Gamepad.axes`; -1 when the pad has none. */
export interface PadLayout {
  name: string
  buttons: Record<PadButton, number>
  lx: number
  ly: number
  rx: number
  ry: number
  /** Triggers read from an axis, -1 released to 1 pressed; -1 when they are buttons. */
  ltAxis: number
  rtAxis: number
  /** The D-pad read from two axes, -1 to 1; -1 when it is buttons. */
  dpadX: number
  dpadY: number
}

function buttons(order: readonly (PadButton | null)[]): Record<PadButton, number> {
  const out = {} as Record<PadButton, number>
  for (const b of PAD_BUTTONS) out[b] = order.indexOf(b)
  return out
}

/** The W3C standard mapping. DualShock 4 and DualSense add the touchpad click as button 17 in Chrome. */
export const STANDARD: PadLayout = {
  name: 'standard',
  buttons: buttons(['south', 'east', 'west', 'north', 'l1', 'r1', 'l2', 'r2', 'select', 'start', 'l3', 'r3', 'up', 'down', 'left', 'right', 'home', 'touchpad']),
  lx: 0,
  ly: 1,
  rx: 2,
  ry: 3,
  ltAxis: -1,
  rtAxis: -1,
  dpadX: -1,
  dpadY: -1,
}

/**
 * A PlayStation pad through the Linux kernel driver with no browser
 * mapping: buttons in the driver's order (Cross, Circle, Triangle, Square),
 * triggers and the D-pad on axes.
 */
export const PLAYSTATION_LINUX: PadLayout = {
  name: 'playstation-linux',
  buttons: buttons(['south', 'east', 'north', 'west', 'l1', 'r1', 'l2', 'r2', 'select', 'start', 'home', 'l3', 'r3']),
  lx: 0,
  ly: 1,
  rx: 3,
  ry: 4,
  ltAxis: 2,
  rtAxis: 5,
  dpadX: 6,
  dpadY: 7,
}

export const XBOX_LINUX: PadLayout = {
  name: 'xbox-linux',
  buttons: buttons(['south', 'east', 'west', 'north', 'l1', 'r1', 'select', 'start', 'home', 'l3', 'r3']),
  lx: 0,
  ly: 1,
  rx: 3,
  ry: 4,
  ltAxis: 2,
  rtAxis: 5,
  dpadX: 6,
  dpadY: 7,
}

const VENDORS: Record<string, PadFamily> = { '054c': 'playstation', '045e': 'xbox', '057e': 'nintendo' }

/** Chrome writes "(... Vendor: 054c ...)", Firefox "054c-09cc-..."; the vendor wins, then the name. */
export function padFamily(id: string): PadFamily {
  const vendor = /vendor:\s*([0-9a-f]{4})/i.exec(id)?.[1] ?? /^([0-9a-f]{1,4})-[0-9a-f]{1,4}-/i.exec(id)?.[1]?.padStart(4, '0')
  const byVendor = vendor ? VENDORS[vendor.toLowerCase()] : undefined
  if (byVendor) return byVendor
  const name = id.toLowerCase()
  if (/dualshock|dualsense|playstation|wireless controller|ps[345]/.test(name)) return 'playstation'
  if (/xbox|x-box|xinput/.test(name)) return 'xbox'
  if (/pro controller|nintendo|joy-con|switch/.test(name)) return 'nintendo'
  return 'generic'
}

export function padLayout(mapping: string, id: string, axes: number): PadLayout {
  if (mapping === 'standard') return STANDARD
  const family = padFamily(id)
  // The driver orders put the triggers on axes 2 and 5, so they need six axes.
  if (axes >= 6 && family === 'playstation') return PLAYSTATION_LINUX
  if (axes >= 6 && family === 'xbox') return XBOX_LINUX
  return STANDARD
}

/** A stick offset under this, of full throw, reads as zero, so a worn stick that rests off centre does not drift. */
export const STICK_DEAD = 0.14
/** Past this the stick counts as fully out, since many never reach 1 on the diagonals. */
export const STICK_FULL = 0.94
/** Past the round dead zone, an axis whose raw offset is under this is dropped, so a sideways push does not creep the nose. */
export const AXIS_SNAP = 0.12
export const TRIGGER_DEAD = 0.06
const TRIGGER_CURVE = 1.3

/** A round dead zone, the rim at `STICK_FULL`, then the mouse drag's curve. */
export function shapeStick(x: number, y: number, out: { x: number; y: number }): void {
  const m = Math.hypot(x, y)
  if (!(m > STICK_DEAD)) {
    out.x = out.y = 0
    return
  }
  const u = Math.min((m - STICK_DEAD) / (STICK_FULL - STICK_DEAD), 1)
  const k = Math.pow(u, STICK_CURVE) / m
  let sx = x * k
  let sy = y * k
  if (Math.abs(x) < AXIS_SNAP) sx = 0
  if (Math.abs(y) < AXIS_SNAP) sy = 0
  out.x = Math.max(-1, Math.min(1, sx))
  out.y = Math.max(-1, Math.min(1, sy))
}

export function shapeTrigger(v: number): number {
  if (!(v > TRIGGER_DEAD)) return 0
  return Math.pow(Math.min((v - TRIGGER_DEAD) / (1 - TRIGGER_DEAD), 1), TRIGGER_CURVE)
}

/** The parts of the Gamepad API read here, so the tests can pass plain objects. */
export interface RawPad {
  readonly id: string
  readonly mapping: string
  readonly axes: readonly number[]
  readonly buttons: readonly { readonly pressed: boolean; readonly value: number }[]
}

export class PadFrame {
  lx = 0
  ly = 0
  rx = 0
  ry = 0
  lt = 0
  rt = 0
  readonly pressed: Record<PadButton, boolean>
  /** Axis triggers read 0 until first moved in some browsers, which would look half pressed. */
  private ltSeen = false
  private rtSeen = false

  constructor() {
    this.pressed = {} as Record<PadButton, boolean>
    for (const b of PAD_BUTTONS) this.pressed[b] = false
  }

  read(pad: RawPad, layout: PadLayout): void {
    const a = pad.axes
    this.lx = a[layout.lx] ?? 0
    this.ly = a[layout.ly] ?? 0
    this.rx = layout.rx >= 0 ? (a[layout.rx] ?? 0) : 0
    this.ry = layout.ry >= 0 ? (a[layout.ry] ?? 0) : 0
    for (const b of PAD_BUTTONS) {
      const i = layout.buttons[b]
      const button = i >= 0 ? pad.buttons[i] : undefined
      this.pressed[b] = button ? button.pressed || button.value > 0.5 : false
    }
    if (layout.ltAxis >= 0) {
      const v = a[layout.ltAxis] ?? -1
      if (v < -0.5) this.ltSeen = true
      this.lt = this.ltSeen ? (v + 1) / 2 : 0
      this.pressed.l2 = this.lt > 0.5
    } else this.lt = pad.buttons[layout.buttons.l2]?.value ?? 0
    if (layout.rtAxis >= 0) {
      const v = a[layout.rtAxis] ?? -1
      if (v < -0.5) this.rtSeen = true
      this.rt = this.rtSeen ? (v + 1) / 2 : 0
      this.pressed.r2 = this.rt > 0.5
    } else this.rt = pad.buttons[layout.buttons.r2]?.value ?? 0
    if (layout.dpadX >= 0) {
      const x = a[layout.dpadX] ?? 0
      const y = a[layout.dpadY] ?? 0
      this.pressed.left = x < -0.5
      this.pressed.right = x > 0.5
      this.pressed.up = y < -0.5
      this.pressed.down = y > 0.5
    }
  }
}

/** What a button asks the page for. Positions, not printed names, so every pad agrees. */
export type PadAction =
  | 'confirm'
  | 'back'
  | 'photoMode'
  | 'journal'
  | 'camera'
  | 'ride'
  | 'sit'
  | 'pause'
  | 'map'
  | 'eagle'
  | 'up'
  | 'down'
  | 'left'
  | 'right'

/** The touchpad and Share both open the map, for a pad whose touchpad the browser does not report. */
export const PAD_ACTIONS: Partial<Record<PadButton, PadAction>> = {
  south: 'confirm',
  east: 'back',
  west: 'photoMode',
  north: 'journal',
  l1: 'camera',
  r1: 'ride',
  l3: 'sit',
  r3: 'eagle',
  start: 'pause',
  select: 'map',
  touchpad: 'map',
  up: 'up',
  down: 'down',
  left: 'left',
  right: 'right',
}

/** What each family prints on each button. Nintendo's south and east read B and A, its west and north Y and X. */
const BUTTON_NAMES: Record<PadFamily, Record<PadButton, string>> = {
  playstation: {
    south: 'Cross', east: 'Circle', west: 'Square', north: 'Triangle',
    l1: 'L1', r1: 'R1', l2: 'L2', r2: 'R2', select: 'Share', start: 'Options', l3: 'L3', r3: 'R3',
    up: 'D-pad up', down: 'D-pad down', left: 'D-pad left', right: 'D-pad right', home: 'PS', touchpad: 'touchpad',
  },
  xbox: {
    south: 'A', east: 'B', west: 'X', north: 'Y',
    l1: 'LB', r1: 'RB', l2: 'LT', r2: 'RT', select: 'View', start: 'Menu', l3: 'LS', r3: 'RS',
    up: 'D-pad up', down: 'D-pad down', left: 'D-pad left', right: 'D-pad right', home: 'Xbox', touchpad: 'View',
  },
  nintendo: {
    south: 'B', east: 'A', west: 'Y', north: 'X',
    l1: 'L', r1: 'R', l2: 'ZL', r2: 'ZR', select: 'Minus', start: 'Plus', l3: 'L stick press', r3: 'R stick press',
    up: 'D-pad up', down: 'D-pad down', left: 'D-pad left', right: 'D-pad right', home: 'Home', touchpad: 'Minus',
  },
  generic: {
    south: 'A', east: 'B', west: 'X', north: 'Y',
    l1: 'LB', r1: 'RB', l2: 'LT', r2: 'RT', select: 'Back', start: 'Start', l3: 'LS', r3: 'RS',
    up: 'D-pad up', down: 'D-pad down', left: 'D-pad left', right: 'D-pad right', home: 'Home', touchpad: 'Back',
  },
}

export type PadControl = PadButton | 'lstick' | 'rstick' | 'dpad'

/** The HUD draws the token as the button's glyph (`data/glyphs.ts`). */
export function padToken(family: PadFamily, control: PadControl): string {
  return `{pad:${family}:${control}}`
}

export function padButtonName(family: PadFamily, button: PadButton): string {
  return BUTTON_NAMES[family][button]
}

export function mapButton(family: PadFamily): PadButton {
  return family === 'playstation' ? 'touchpad' : 'select'
}
