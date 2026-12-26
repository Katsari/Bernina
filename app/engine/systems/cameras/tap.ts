// Listens without `preventDefault`, so the joystick, the drag and the pinch still see
// every event.

const LAND_WINDOW = 250
const TAP_TIME = 500
/** A finger that moves farther than this, in CSS pixels, makes it a gesture, not a tap. */
const SLOP = 18

export class TwoFingerTap {
  private firstDown = 0
  private fingers = 0
  private peak = 0
  private moved = false
  private readonly startX = [0, 0]
  private readonly startY = [0, 0]
  private readonly ids = [-1, -1]

  constructor(
    private readonly target: HTMLElement,
    private readonly onTap: () => void,
  ) {
    target.addEventListener('touchstart', this.start, { passive: true })
    target.addEventListener('touchmove', this.move, { passive: true })
    target.addEventListener('touchend', this.end, { passive: true })
    target.addEventListener('touchcancel', this.cancel, { passive: true })
  }

  private readonly start = (event: TouchEvent): void => {
    const now = event.timeStamp
    if (this.fingers === 0) {
      this.firstDown = now
      this.peak = 0
      this.moved = false
    }
    const list = event.changedTouches
    for (let i = 0; i < list.length; i++) {
      const touch = list[i]!
      if (this.fingers < 2) {
        this.ids[this.fingers] = touch.identifier
        this.startX[this.fingers] = touch.clientX
        this.startY[this.fingers] = touch.clientY
      }
      this.fingers++
    }
    if (this.fingers > this.peak) this.peak = this.fingers
    if (this.fingers === 2 && now - this.firstDown > LAND_WINDOW) this.moved = true
  }

  private readonly move = (event: TouchEvent): void => {
    const list = event.changedTouches
    for (let i = 0; i < list.length; i++) {
      const touch = list[i]!
      const k = touch.identifier === this.ids[0] ? 0 : touch.identifier === this.ids[1] ? 1 : -1
      if (k < 0) continue
      if (Math.hypot(touch.clientX - this.startX[k]!, touch.clientY - this.startY[k]!) > SLOP) this.moved = true
    }
  }

  private readonly end = (event: TouchEvent): void => {
    this.fingers = Math.max(0, this.fingers - event.changedTouches.length)
    if (this.fingers > 0) return
    const quick = event.timeStamp - this.firstDown <= TAP_TIME
    if (this.peak === 2 && quick && !this.moved) this.onTap()
    this.ids[0] = this.ids[1] = -1
  }

  private readonly cancel = (): void => {
    this.fingers = 0
    this.moved = true
    this.ids[0] = this.ids[1] = -1
  }

  dispose(): void {
    this.target.removeEventListener('touchstart', this.start)
    this.target.removeEventListener('touchmove', this.move)
    this.target.removeEventListener('touchend', this.end)
    this.target.removeEventListener('touchcancel', this.cancel)
  }
}
