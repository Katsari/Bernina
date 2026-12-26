/**
 * The station names as DOM elements over the canvas, styled like the peak
 * boards. Browser only; the buildings system draws through `LabelView`.
 */
import type { LabelView } from '../systems/buildings/labels'

const INK = '#f5f1e8'

export function domLabelView(canvas: HTMLCanvasElement, names: readonly string[]): LabelView {
  const layer = document.createElement('div')
  layer.className = 'station-labels'
  layer.setAttribute('aria-hidden', 'true')
  layer.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;'
  canvas.insertAdjacentElement('afterend', layer)
  const family = getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim() || 'sans-serif'
  const els = names.map((name) => {
    const el = document.createElement('div')
    el.className = 'station-label'
    el.textContent = name
    el.style.cssText =
      `position:absolute;left:0;top:0;display:none;will-change:transform;font:600 15px ${family};color:${INK};` +
      'white-space:nowrap;padding:3px 10px;border-radius:6px;background:rgba(20,24,30,0.55);text-shadow:0 1px 2px rgba(0,0,0,0.6);'
    layer.append(el)
    return el
  })
  return {
    get width() {
      return layer.clientWidth || 1
    },
    get height() {
      return layer.clientHeight || 1
    },
    place(k, x, y, opacity) {
      const el = els[k]
      if (!el) return
      el.style.display = opacity > 0 ? 'block' : 'none'
      if (opacity <= 0) return
      el.style.opacity = String(opacity)
      el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-50%)`
    },
    dispose() {
      layer.remove()
    },
  }
}
