// A thumb on the left half of the view is a stick that moves: it slides and climbs in
// flight and walks on a ride. A thumb on the right half looks and steers. Each drag
// is a stick centred where the thumb landed; its rings are DOM elements over the
// canvas, so they cost no draw call and follow the finger with no Vue round trip.
// HUD pieces sit above the canvas and take their own touches.
import type { FlightControls } from './flyer'

const STICK_RADIUS = 60
/** Deflection under this fraction reads as zero, so a resting thumb does not drift. */
const DEAD_ZONE = 0.12

interface Finger {
  id: number
  startX: number
  startY: number
  x: number
  y: number
  zone: number
}

/** Fingers tracked at once. More than this on a phone is a palm. */
const MAX_FINGERS = 5

const ZONE_NONE = 0
const ZONE_MOVE = 1
const ZONE_LOOK = 2

interface Marker {
  ring: HTMLDivElement
  knob: HTMLDivElement
  finger: number
}

function shape(v: number): number {
  const a = Math.abs(v)
  if (a < DEAD_ZONE) return 0
  const s = Math.min((a - DEAD_ZONE) / (1 - DEAD_ZONE), 1)
  return Math.sign(v) * s
}

/** Handlers run on every touchmove and allocate nothing but the knob's transform string. */
export class TouchControls {
  private readonly controls: FlightControls
  private readonly target: HTMLElement
  private readonly fingers: Finger[] = []
  private count = 0
  private readonly move: Marker
  private readonly look: Marker
  private left = 0
  private top = 0
  private width = 1
  private height = 1
  private ringX = 0
  private ringY = 0

  constructor(target: HTMLElement, controls: FlightControls) {
    this.target = target
    this.controls = controls
    for (let k = 0; k < MAX_FINGERS; k++) this.fingers.push({ id: -1, startX: 0, startY: 0, x: 0, y: 0, zone: ZONE_NONE })
    this.move = this.marker('touch-stick', 0.55, 0.6)
    this.look = this.marker('touch-look', 0.35, 0.45)
    this.measure()
    addEventListener('resize', this.measure)
    target.addEventListener('touchstart', this.start, { passive: false })
    target.addEventListener('touchmove', this.moved, { passive: false })
    target.addEventListener('touchend', this.end, { passive: false })
    target.addEventListener('touchcancel', this.end, { passive: false })
  }

  private marker(name: string, ringAlpha: number, knobAlpha: number): Marker {
    const ring = document.createElement('div')
    const knob = document.createElement('div')
    ring.className = name
    const common = 'position:absolute;left:0;top:0;pointer-events:none;border-radius:50%;display:none;'
    ring.style.cssText =
      common +
      `width:${STICK_RADIUS * 2}px;height:${STICK_RADIUS * 2}px;margin:-${STICK_RADIUS}px 0 0 -${STICK_RADIUS}px;` +
      `border:2px solid rgba(255,255,255,${ringAlpha});background:rgba(20,30,40,0.18);box-sizing:border-box;`
    knob.style.cssText = common + `width:44px;height:44px;margin:-22px 0 0 -22px;background:rgba(255,255,255,${knobAlpha});`
    ;(this.target.parentElement ?? document.body).append(ring, knob)
    return { ring, knob, finger: -1 }
  }

  private readonly measure = (): void => {
    const box = this.target.getBoundingClientRect()
    const parentBox = (this.target.parentElement ?? document.body).getBoundingClientRect()
    this.left = box.left
    this.top = box.top
    this.width = box.width
    this.height = box.height
    this.ringX = box.left - parentBox.left
    this.ringY = box.top - parentBox.top
  }

  private find(id: number): number {
    for (let k = 0; k < this.count; k++) if (this.fingers[k]!.id === id) return k
    return -1
  }

  private readonly start = (event: TouchEvent): void => {
    event.preventDefault()
    this.measure()
    const list = event.changedTouches
    for (let t = 0; t < list.length; t++) {
      if (this.count >= MAX_FINGERS) break
      const touch = list[t]!
      const finger = this.fingers[this.count++]!
      finger.id = touch.identifier
      finger.x = finger.startX = touch.clientX - this.left
      finger.y = finger.startY = touch.clientY - this.top
      finger.zone = finger.x < this.width / 2 ? ZONE_MOVE : ZONE_LOOK
    }
    this.apply()
  }

  private readonly moved = (event: TouchEvent): void => {
    event.preventDefault()
    const list = event.changedTouches
    for (let t = 0; t < list.length; t++) {
      const touch = list[t]!
      const k = this.find(touch.identifier)
      if (k < 0) continue
      const finger = this.fingers[k]!
      finger.x = touch.clientX - this.left
      finger.y = touch.clientY - this.top
    }
    this.apply()
  }

  private readonly end = (event: TouchEvent): void => {
    event.preventDefault()
    const list = event.changedTouches
    for (let t = 0; t < list.length; t++) {
      const k = this.find(list[t]!.identifier)
      if (k < 0) continue
      // Swap the last live finger into the gap; the objects stay in the pool.
      const gone = this.fingers[k]!
      this.fingers[k] = this.fingers[this.count - 1]!
      this.fingers[this.count - 1] = gone
      gone.id = -1
      this.count--
    }
    this.apply()
  }

  private apply(): void {
    const c = this.controls
    c.touchTurn = c.touchPitch = c.touchLift = c.touchStrafe = 0
    const hadMove = this.move.finger >= 0
    const hadLook = this.look.finger >= 0
    this.move.finger = this.look.finger = -1
    for (let k = 0; k < this.count; k++) {
      const finger = this.fingers[k]!
      // A second thumb in the same half is ignored, not averaged in.
      if (finger.zone === ZONE_MOVE && this.move.finger < 0) {
        this.move.finger = k
        c.touchStrafe = shape((finger.x - finger.startX) / STICK_RADIUS)
        c.touchLift = shape(-(finger.y - finger.startY) / STICK_RADIUS)
      } else if (finger.zone === ZONE_LOOK && this.look.finger < 0) {
        this.look.finger = k
        c.touchTurn = shape((finger.x - finger.startX) / STICK_RADIUS)
        c.touchPitch = shape(-(finger.y - finger.startY) / STICK_RADIUS)
      }
    }
    this.draw(this.move, hadMove)
    this.draw(this.look, hadLook)
  }

  private draw(marker: Marker, had: boolean): void {
    if (marker.finger < 0) {
      if (had) {
        marker.ring.style.display = 'none'
        marker.knob.style.display = 'none'
      }
      return
    }
    const finger = this.fingers[marker.finger]!
    let dx = finger.x - finger.startX
    let dy = finger.y - finger.startY
    const d = Math.hypot(dx, dy)
    if (d > STICK_RADIUS) {
      dx *= STICK_RADIUS / d
      dy *= STICK_RADIUS / d
    }
    const x = this.ringX + finger.startX
    const y = this.ringY + finger.startY
    if (!had) {
      marker.ring.style.transform = `translate(${x}px,${y}px)`
      marker.ring.style.display = 'block'
      marker.knob.style.display = 'block'
    }
    marker.knob.style.transform = `translate(${x + dx}px,${y + dy}px)`
  }

  dispose(): void {
    removeEventListener('resize', this.measure)
    this.target.removeEventListener('touchstart', this.start)
    this.target.removeEventListener('touchmove', this.moved)
    this.target.removeEventListener('touchend', this.end)
    this.target.removeEventListener('touchcancel', this.end)
    for (const marker of [this.move, this.look]) {
      marker.ring.remove()
      marker.knob.remove()
    }
    this.controls.touchTurn = this.controls.touchPitch = this.controls.touchLift = this.controls.touchStrafe = 0
  }
}
