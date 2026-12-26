/**
 * Drag a touch sheet away to close it: down for a sheet on the bottom edge,
 * right for one on the right edge (a phone on its side). Call it from the
 * sheet's `pointerdown` on its head. A drag past `CLOSE_PX`, or a quick
 * flick, calls `close`; a shorter one lets the sheet settle back.
 */

/** Distance in CSS pixels that closes the sheet. */
const CLOSE_PX = 96
/** Speed in CSS pixels per millisecond that closes the sheet whatever the distance. */
const FLICK_SPEED = 0.6
/** How long the settle back takes, in milliseconds; the close is the sheet's own leave transition. */
const SETTLE_MS = 250

export function dragToDismiss(event: PointerEvent, sheet: HTMLElement, close: () => void): void {
  if (event.button !== 0 || (event.target instanceof Element && event.target.closest('button, a, input, [role="tab"]'))) return
  const head = event.currentTarget as HTMLElement
  const side = matchMedia('(orientation: landscape)').matches
  const at = (e: PointerEvent) => (side ? e.clientX : e.clientY)
  const start = at(event)
  const startTime = event.timeStamp
  let moved = 0
  head.setPointerCapture(event.pointerId)
  sheet.style.transition = 'none'

  const move = (e: PointerEvent) => {
    // Pulling the other way gives a little and stops, so the sheet never leaves its edge.
    const d = at(e) - start
    moved = d >= 0 ? d : -Math.sqrt(-d) * 2
    sheet.style.transform = side ? `translateX(${moved}px)` : `translateY(${moved}px)`
  }
  const end = (e: PointerEvent) => {
    head.removeEventListener('pointermove', move)
    head.removeEventListener('pointerup', end)
    head.removeEventListener('pointercancel', end)
    const speed = moved / Math.max(1, e.timeStamp - startTime)
    sheet.style.transition = ''
    if (e.type === 'pointerup' && (moved > CLOSE_PX || (moved > 16 && speed > FLICK_SPEED))) {
      close()
      // The sheet leaves from where the finger let go; the offset is dropped once it is gone.
      setTimeout(() => (sheet.style.transform = ''), SETTLE_MS + 100)
      return
    }
    sheet.style.transition = `transform ${SETTLE_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`
    sheet.style.transform = ''
    setTimeout(() => (sheet.style.transition = ''), SETTLE_MS)
  }
  head.addEventListener('pointermove', move)
  head.addEventListener('pointerup', end)
  head.addEventListener('pointercancel', end)
}
