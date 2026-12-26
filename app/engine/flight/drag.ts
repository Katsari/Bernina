// The press point is the centre of a virtual stick: the cursor's offset sets the turn
// and pitch rates, so a drag never runs into the screen edge.
import { state } from '../api/state'
import type { FlightControls } from './flyer'
import { DRAG_RADIUS, dragAxis } from './stick'

const RING = 9

const SVG = 'http://www.w3.org/2000/svg'

export class DragSteer {
  private readonly canvas: HTMLCanvasElement
  private readonly controls: FlightControls
  private readonly allowed: () => boolean
  private readonly overlay: SVGSVGElement
  private readonly ring: SVGCircleElement
  private readonly halo: SVGCircleElement
  private readonly rim: SVGCircleElement
  private readonly line: SVGLineElement
  private pointer = -1
  private startX = 0
  private startY = 0
  private offsetX = 0
  private offsetY = 0

  /** `allowed` is false while the mouse is captured instead, so a press there locks the pointer. */
  constructor(canvas: HTMLCanvasElement, controls: FlightControls, allowed: () => boolean) {
    this.canvas = canvas
    this.controls = controls
    this.allowed = allowed
    this.overlay = document.createElementNS(SVG, 'svg')
    this.overlay.setAttribute('aria-hidden', 'true')
    this.overlay.classList.add('drag-stick')
    this.overlay.style.cssText =
      'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;overflow:visible;opacity:0;transition:opacity 0.15s ease;'
    // A dark halo under each keeps them readable on snow.
    this.rim = this.circle(DRAG_RADIUS, 'rgba(255,255,255,0.14)', 1)
    this.halo = this.circle(RING, 'rgba(0,0,0,0.28)', 4)
    this.ring = this.circle(RING, 'rgba(255,255,255,0.85)', 1.5)
    this.line = document.createElementNS(SVG, 'line')
    this.line.setAttribute('stroke-linecap', 'round')
    this.line.setAttribute('stroke-width', '2')
    this.line.style.filter = 'drop-shadow(0 0 1.5px rgba(0,0,0,0.45))'
    this.overlay.append(this.rim, this.halo, this.ring, this.line)
    ;(canvas.parentElement ?? document.body).append(this.overlay)
    canvas.addEventListener('pointerdown', this.down)
    canvas.addEventListener('pointermove', this.move)
    canvas.addEventListener('pointerup', this.up)
    canvas.addEventListener('pointercancel', this.up)
    canvas.addEventListener('lostpointercapture', this.up)
    addEventListener('blur', this.stop)
    document.addEventListener('visibilitychange', this.stop)
  }

  get dragging(): boolean {
    return this.pointer >= 0
  }

  private circle(r: number, stroke: string, width: number): SVGCircleElement {
    const c = document.createElementNS(SVG, 'circle')
    c.setAttribute('r', String(r))
    c.setAttribute('fill', 'none')
    c.setAttribute('stroke', stroke)
    c.setAttribute('stroke-width', String(width))
    return c
  }

  private readonly down = (event: PointerEvent): void => {
    if (event.pointerType === 'touch' || event.button !== 0 || this.pointer >= 0) return
    if (!this.allowed() || state.photoMode || state.paused || state.intro !== 'off' || state.camera === 'cinematic') return
    // No text selection or image drag starts under a held button.
    event.preventDefault()
    this.pointer = event.pointerId
    try {
      this.canvas.setPointerCapture(event.pointerId)
    } catch {
      // Without capture the drag still works while the cursor stays over the canvas.
    }
    const parent = (this.canvas.parentElement ?? document.body).getBoundingClientRect()
    this.offsetX = parent.left
    this.offsetY = parent.top
    this.startX = event.clientX
    this.startY = event.clientY
    const x = String(this.startX - this.offsetX)
    const y = String(this.startY - this.offsetY)
    for (const c of [this.rim, this.halo, this.ring]) {
      c.setAttribute('cx', x)
      c.setAttribute('cy', y)
    }
    this.draw(event.clientX, event.clientY)
    this.overlay.style.opacity = '1'
  }

  private readonly move = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointer) return
    // A release outside the window can go unseen when the capture was refused.
    if (state.photoMode || state.paused || (event.buttons & 1) === 0) {
      this.stop()
      return
    }
    this.draw(event.clientX, event.clientY)
  }

  private readonly up = (event: PointerEvent): void => {
    if (event.pointerId === this.pointer) this.stop()
  }

  readonly stop = (): void => {
    if (this.pointer < 0) return
    const id = this.pointer
    this.pointer = -1
    this.controls.dragTurn = this.controls.dragPitch = 0
    this.overlay.style.opacity = '0'
    try {
      if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id)
    } catch {
      // Already released by the browser.
    }
  }

  private draw(clientX: number, clientY: number): void {
    const dx = clientX - this.startX
    const dy = clientY - this.startY
    const c = this.controls
    c.dragTurn = dragAxis(dx)
    c.dragPitch = dragAxis(-dy)
    const d = Math.hypot(dx, dy)
    if (d <= RING + 2) {
      this.line.setAttribute('stroke', 'transparent')
      return
    }
    const strength = Math.min(Math.max(Math.abs(c.dragTurn), Math.abs(c.dragPitch)), 1)
    const k = RING / d
    this.line.setAttribute('x1', String(this.startX - this.offsetX + dx * k))
    this.line.setAttribute('y1', String(this.startY - this.offsetY + dy * k))
    this.line.setAttribute('x2', String(clientX - this.offsetX))
    this.line.setAttribute('y2', String(clientY - this.offsetY))
    this.line.setAttribute('stroke', `rgba(255,255,255,${(0.35 + 0.5 * strength).toFixed(2)})`)
  }

  dispose(): void {
    this.stop()
    this.canvas.removeEventListener('pointerdown', this.down)
    this.canvas.removeEventListener('pointermove', this.move)
    this.canvas.removeEventListener('pointerup', this.up)
    this.canvas.removeEventListener('pointercancel', this.up)
    this.canvas.removeEventListener('lostpointercapture', this.up)
    removeEventListener('blur', this.stop)
    document.removeEventListener('visibilitychange', this.stop)
    this.overlay.remove()
  }
}
