// Keys are read from `event.code`, the physical key, so WASD sits in the same place
// on AZERTY or Dvorak.
import { state } from '../api/state'
import { DragSteer } from './drag'
import type { FlightControls } from './flyer'

/** Wheel travel that doubles or halves the throttle, in CSS pixels: about six notches of a mouse wheel. */
const WHEEL_PIXELS_PER_OCTAVE = 600
const LINE_PIXELS = 33
const PAGE_PIXELS = 800

const HANDLED = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Space', 'ShiftLeft', 'ShiftRight',
  'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5',
])

export class KeyboardMouse {
  private readonly held = new Set<string>()
  private readonly controls: FlightControls
  private readonly canvas: HTMLCanvasElement
  private readonly onPreset: (index: number) => void
  private readonly drag: DragSteer
  capture = false

  constructor(canvas: HTMLCanvasElement, controls: FlightControls, onPreset: (index: number) => void) {
    this.canvas = canvas
    this.controls = controls
    this.onPreset = onPreset
    this.drag = new DragSteer(canvas, controls, () => !this.capture && document.pointerLockElement !== canvas)
    addEventListener('keydown', this.keyDown)
    addEventListener('keyup', this.keyUp)
    addEventListener('blur', this.blur)
    canvas.addEventListener('pointerdown', this.pointerDown)
    canvas.addEventListener('click', this.click)
    canvas.addEventListener('wheel', this.wheel, { passive: false })
    document.addEventListener('mousemove', this.mouseMove)
  }

  setCapture(on: boolean): void {
    this.capture = on
    if (!on && document.pointerLockElement === this.canvas) document.exitPointerLock()
    if (on) this.drag.stop()
  }

  private readonly keyDown = (event: KeyboardEvent): void => {
    if (!HANDLED.has(event.code) || event.ctrlKey || event.metaKey || event.altKey) return
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    event.preventDefault()
    if (event.code.startsWith('Digit')) {
      if (!event.repeat) this.onPreset(Number(event.code.slice(5)) - 1)
      return
    }
    if (event.code === 'KeyE' && !event.repeat) this.controls.actionPresses++
    if (event.code === 'KeyQ' && !event.repeat) this.controls.tailwindPresses++
    this.held.add(event.code)
    this.apply()
  }

  private readonly keyUp = (event: KeyboardEvent): void => {
    if (!this.held.delete(event.code)) return
    this.apply()
  }

  /** A key released while another window had focus never sends keyup. */
  private readonly blur = (): void => {
    this.held.clear()
    this.apply()
  }

  /**
   * A HUD button clicked last keeps the keyboard focus, and Space would press
   * it again. A press on the view gives the keys back to flying.
   */
  private readonly pointerDown = (): void => {
    const focused = document.activeElement
    if (focused instanceof HTMLElement && focused !== document.body) focused.blur()
  }

  private readonly click = (event: MouseEvent): void => {
    // A tap on a touch laptop also sends a click; only a mouse captures.
    if ((event as PointerEvent).pointerType === 'touch') return
    if (this.capture && document.pointerLockElement !== this.canvas) {
      // Rejected without a user gesture or in some embedded frames; the keys
      // still fly, so a failure is not an error.
      Promise.resolve(this.canvas.requestPointerLock()).catch(() => {})
    }
  }

  private readonly mouseMove = (event: MouseEvent): void => {
    if (document.pointerLockElement !== this.canvas) return
    this.controls.mouseX += event.movementX
    this.controls.mouseY += event.movementY
  }

  private readonly wheel = (event: WheelEvent): void => {
    // Ctrl or a pinch on a touchpad zooms the page; that stays the browser's.
    if (event.ctrlKey) return
    event.preventDefault()
    // Paused, nothing reads the steps, and they would all land at once on resume.
    if (state.paused) return
    const unit = event.deltaMode === 1 ? LINE_PIXELS : event.deltaMode === 2 ? PAGE_PIXELS : 1
    // Rolling away from you, a negative delta, speeds up.
    this.controls.throttleSteps -= (event.deltaY * unit) / WHEEL_PIXELS_PER_OCTAVE
  }

  /** No arrays, since it runs on every key event. */
  private axis(minus: boolean, plus: boolean): number {
    return (plus ? 1 : 0) - (minus ? 1 : 0)
  }

  private apply(): void {
    const c = this.controls
    const h = this.held
    c.turn = this.axis(h.has('ArrowLeft'), h.has('ArrowRight'))
    c.pitch = this.axis(h.has('ArrowDown'), h.has('ArrowUp'))
    c.throttle = this.axis(h.has('KeyS'), h.has('KeyW'))
    c.strafe = this.axis(h.has('KeyA'), h.has('KeyD'))
    c.lift = this.axis(
      h.has('ShiftLeft') || h.has('ShiftRight') || h.has('KeyQ'),
      h.has('Space') || h.has('KeyE'),
    )
    c.keySpace = h.has('Space')
    c.keyShift = h.has('ShiftLeft') || h.has('ShiftRight')
  }

  dispose(): void {
    removeEventListener('keydown', this.keyDown)
    removeEventListener('keyup', this.keyUp)
    removeEventListener('blur', this.blur)
    this.canvas.removeEventListener('pointerdown', this.pointerDown)
    this.canvas.removeEventListener('click', this.click)
    this.canvas.removeEventListener('wheel', this.wheel)
    document.removeEventListener('mousemove', this.mouseMove)
    this.drag.dispose()
    if (document.pointerLockElement === this.canvas) document.exitPointerLock()
  }
}

/** Only real events count: the page's own synthetic keys, sent for a controller's buttons, must not switch it back. */
export class InputWatch {
  constructor() {
    addEventListener('keydown', this.key, { capture: true })
    addEventListener('pointerdown', this.pointer, { capture: true })
    addEventListener('pointermove', this.move, { capture: true, passive: true })
    addEventListener('wheel', this.wheel, { capture: true, passive: true })
  }

  private readonly key = (event: KeyboardEvent): void => {
    if (event.isTrusted && state.input !== 'keyboard') state.input = 'keyboard'
  }

  private readonly pointer = (event: PointerEvent): void => {
    if (!event.isTrusted) return
    const device = event.pointerType === 'touch' ? 'touch' : 'keyboard'
    if (state.input !== device) state.input = device
  }

  /** A mouse nudged by a desk bump is not a switch; a real move is. */
  private readonly move = (event: PointerEvent): void => {
    if (!event.isTrusted || event.pointerType === 'touch' || state.input === 'keyboard') return
    if (Math.abs(event.movementX) + Math.abs(event.movementY) > 6) state.input = 'keyboard'
  }

  private readonly wheel = (event: WheelEvent): void => {
    if (event.isTrusted && state.input !== 'keyboard') state.input = 'keyboard'
  }

  dispose(): void {
    removeEventListener('keydown', this.key, { capture: true })
    removeEventListener('pointerdown', this.pointer, { capture: true })
    removeEventListener('pointermove', this.move, { capture: true })
    removeEventListener('wheel', this.wheel, { capture: true })
  }
}
