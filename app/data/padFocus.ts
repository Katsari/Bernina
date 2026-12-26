/** Controller focus inside the open panel, marked by `data-pad-focus`. */
import { nextInDirection, type NavDirection } from './padNav'

/** The panels, topmost first: the first one on screen takes the D-pad. */
const PANELS = ['.viewer', '.photo', '.map', '.hint', '#hud-menu', '.sheet-wrap', '#hud-journal', '.pause']
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [role="slider"], [tabindex]:not([tabindex="-1"])'

function shown(el: Element): boolean {
  // Not opacity: a panel fading in already takes the D-pad. One fading out
  // (Vue's `*-leave-active` class) is already gone.
  return el.checkVisibility({ checkVisibilityCSS: true }) && el.getBoundingClientRect().width > 0 && !el.closest('[class*="-leave-active"]')
}

export function openPanel(): HTMLElement | null {
  for (const selector of PANELS) {
    const el = document.querySelector<HTMLElement>(selector)
    if (el && shown(el)) return el
  }
  return null
}

function items(panel: HTMLElement): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(shown)
}

/** By index, so focus returns even when the panel below was rebuilt meanwhile. */
const lastFocus = new Map<string, number>()

function panelKey(panel: HTMLElement): string {
  return PANELS.find((s) => panel.matches(s)) ?? ''
}

function mark(el: HTMLElement, panel: HTMLElement): void {
  lastFocus.set(panelKey(panel), items(panel).indexOf(el))
  document.querySelector('[data-pad-focus]')?.removeAttribute('data-pad-focus')
  el.setAttribute('data-pad-focus', '')
  el.focus({ preventScroll: false })
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

function start(panel: HTMLElement, list: HTMLElement[]): HTMLElement | undefined {
  const marked = panel.querySelector<HTMLElement>('[data-pad-start]')
  return marked && list.includes(marked) ? marked : list[0]
}

function current(panel: HTMLElement): HTMLElement | null {
  const active = document.activeElement
  return active instanceof HTMLElement && panel.contains(active) && shown(active) ? active : null
}

/** A slider in focus takes left and right as its own steps. */
export function padMove(panel: HTMLElement, direction: NavDirection): void {
  const list = items(panel)
  if (list.length === 0) return
  const at = current(panel)
  if (!at) {
    mark(remembered(panel) ?? start(panel, list)!, panel)
    return
  }
  if (at instanceof HTMLInputElement && at.type === 'range' && (direction === 'left' || direction === 'right')) {
    if (direction === 'left') at.stepDown()
    else at.stepUp()
    at.dispatchEvent(new Event('input', { bubbles: true }))
    at.dispatchEvent(new Event('change', { bubbles: true }))
    return
  }
  const rects = list.map((el) => el.getBoundingClientRect())
  const next = nextInDirection(at.getBoundingClientRect(), rects, direction)
  if (next >= 0) mark(list[next]!, panel)
}

export function padConfirm(panel: HTMLElement): void {
  const at = current(panel)
  if (at) at.click()
  else {
    const first = remembered(panel) ?? start(panel, items(panel))
    if (first) mark(first, panel)
  }
}

function remembered(panel: HTMLElement): HTMLElement | null {
  const index = lastFocus.get(panelKey(panel))
  return index === undefined || index < 0 ? null : (items(panel)[index] ?? null)
}

export function padRestore(): void {
  const panel = openPanel()
  if (!panel) {
    lastFocus.clear()
    return
  }
  if (current(panel)) return
  const el = remembered(panel)
  if (el) mark(el, panel)
}
