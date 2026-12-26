/**
 * Name and height boards over the notable peaks in view, with a stalk down
 * to the summit, placed so no two overlap and faded in and out. DOM
 * elements over the canvas, not sprites, so the text stays sharp at any
 * render scale.
 */
import { Vector3, type PerspectiveCamera } from 'three/webgpu'
import { PLACES_PATH, type PlacesFile } from '../../photo/places'
import type { FetchBytes } from '../../terrain/heightfield'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { FrameContext, System, SystemContext } from '../system'
import { labelText, notablePeaks, selectLabels, sightClear, type LabelCandidate, type NotablePeak, type RawPeak } from './select'

const RANGE = 25_000
/** The haze lets through at least this share of a summit's light, or it gets no board: one over a hidden peak reads as a mistake. */
const MIN_AIR = 0.2
const RECHECK_MS = 1000
const FADE_S = 0.45
const INK = '#f5f1e8'

interface Look {
  max: number
  checksPerTick: number
  fontPx: number
  height: number
  stalks: number[]
}

const LOOK: Look = { max: 8, checksPerTick: 6, fontPx: 13, height: 18, stalks: [34, 62] }

interface Slot {
  el: HTMLDivElement
  text: HTMLSpanElement
  stalk: HTMLDivElement
  /** Index into `peaks`, or -1 while free. */
  peak: number
  alpha: number
  target: number
  written: number
}

export interface PeaksOptions {
  /** Boards shown at the start; the `peakLabels` command switches them. */
  on: boolean
  fetchBytes: FetchBytes
}

export class PeaksSystem implements System {
  readonly name = 'peaks'
  peaks: NotablePeak[] = []
  /** Set by the binding: photo mode, the pause, the intro and the view under water hide every board. */
  hidden = false
  private layer: HTMLDivElement | null = null
  private readonly slots: Slot[] = []
  private readonly look = LOOK
  private font = ''
  private widths: number[] = []
  private clear: boolean[] = []
  private checkedAt: number[] = []
  private anchors: Vector3[] = []
  private readonly scratch = new Vector3()
  private enabled: boolean
  private shownHidden = false
  private width = 1
  private height = 1
  private heightAt: (x: number, z: number) => number = () => 0
  private uniforms: FrameUniforms | null = null
  private disposed = false

  constructor(private readonly options: PeaksOptions) {
    this.enabled = options.on
  }

  async init(context: SystemContext): Promise<void> {
    this.heightAt = context.heightAt
    this.uniforms = context.uniforms
    const canvas = context.canvas
    // Boards only; the photo names come from the same file through the photo system.
    this.options
      .fetchBytes(PLACES_PATH)
      .then((bytes) => {
        if (!this.disposed) this.build(canvas, (JSON.parse(new TextDecoder().decode(bytes)) as PlacesFile).peaks)
      })
      .catch(() => {})
  }

  private build(canvas: HTMLCanvasElement, raw: readonly RawPeak[]): void {
    this.peaks = notablePeaks(raw)
    const family = getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim() || 'sans-serif'
    this.font = `600 ${this.look.fontPx}px ${family}`
    this.widths = this.peaks.map(() => 0)
    this.clear = this.peaks.map(() => false)
    this.checkedAt = this.peaks.map(() => -Infinity)
    this.anchors = this.peaks.map((p) => new Vector3(p.x, p.y, p.z))

    const layer = document.createElement('div')
    layer.className = 'peaks'
    layer.setAttribute('aria-hidden', 'true')
    layer.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;'
    canvas.insertAdjacentElement('afterend', layer)
    this.layer = layer
    for (let k = 0; k < this.look.max * 2; k++) {
      const el = document.createElement('div')
      el.className = 'peak-label'
      el.style.cssText =
        'position:absolute;left:0;top:0;display:none;flex-direction:column;align-items:center;opacity:0;will-change:transform;'
      const text = document.createElement('span')
      text.className = 'peak-label__text'
      text.style.cssText =
        `font:${this.font};line-height:${this.look.height}px;color:${INK};white-space:nowrap;letter-spacing:0.01em;` +
        'text-shadow:0 1px 2px rgba(0,0,0,0.6),0 0 6px rgba(0,0,0,0.3);'
      const stalk = document.createElement('div')
      stalk.style.cssText = 'width:1px;background:rgba(245,241,232,0.75);box-shadow:0 0 2px rgba(0,0,0,0.35);'
      el.append(text, stalk)
      layer.append(el)
      this.slots.push({ el, text, stalk, peak: -1, alpha: 0, target: 0, written: 0 })
    }
    this.measure()
  }

  private measure(): void {
    const context = document.createElement('canvas').getContext('2d')
    if (context) context.font = this.font
    this.peaks.forEach((p, k) => {
      const text = labelText(p)
      this.widths[k] = Math.ceil(context ? context.measureText(text).width : text.length * this.look.fontPx * 0.55) + 4
    })
  }

  setEnabled(on: boolean): void {
    this.enabled = on
  }

  get shown(): number {
    return this.slots.filter((s) => s.peak >= 0 && s.alpha > 0).length
  }

  tick(frame: FrameContext): void {
    if (this.layer) this.think(frame.camera, this.hidden, frame.now)
  }

  /** Share of a summit's light the haze lets through at `distance` metres. */
  private air(distance: number): number {
    const half = this.uniforms?.hazeHalfDistance.value ?? Infinity
    return Math.pow(0.5, distance / half)
  }

  private think(camera: PerspectiveCamera, hidden: boolean, now: number): void {
    const layer = this.layer!
    this.shownHidden = hidden
    layer.style.visibility = hidden ? 'hidden' : 'visible'
    if (hidden) {
      for (const s of this.slots) this.release(s)
      return
    }
    this.width = layer.clientWidth || 1
    this.height = layer.clientHeight || 1
    const placedPeaks = new Set<number>()
    const stalkOf = new Map<number, number>()
    if (this.enabled) {
      const candidates: LabelCandidate[] = []
      const due: number[] = []
      const from = camera.position
      for (let k = 0; k < this.peaks.length; k++) {
        const p = this.peaks[k]!
        const d = Math.hypot(p.x - from.x, p.y - from.y, p.z - from.z)
        if (d > RANGE || this.air(d) < MIN_AIR) continue
        const ndc = this.scratch.copy(this.anchors[k]!).project(camera)
        const inView = ndc.z < 1 && Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1
        if (!inView) continue
        if (now - this.checkedAt[k]! > RECHECK_MS) due.push(k)
        candidates.push({
          index: k,
          ele: p.ele,
          sx: ((ndc.x + 1) / 2) * this.width,
          sy: ((1 - ndc.y) / 2) * this.height,
          inView,
          clear: this.clear[k]!,
          width: this.widths[k]!,
        })
      }
      // Oldest first, a few per tick: a peak coming into view waits at most
      // a few ticks, and a steady view costs a few rays per board per second.
      due.sort((a, b) => this.checkedAt[a]! - this.checkedAt[b]!)
      for (const k of due.slice(0, this.look.checksPerTick)) {
        const ground = this.heightAt(this.peaks[k]!.x, this.peaks[k]!.z)
        // The drawn summit can sit below the surveyed one; the stalk ends on the drawn one.
        if (ground > this.peaks[k]!.y - 150) this.anchors[k]!.y = Math.min(ground, this.peaks[k]!.y)
        this.clear[k] = sightClear(from, this.anchors[k]!, this.heightAt, 24, 4)
        this.checkedAt[k] = now
      }
      for (const c of candidates) c.clear = this.clear[c.index]!
      const placed = selectLabels(candidates, {
        max: this.look.max,
        height: this.look.height,
        stalks: this.look.stalks,
        gap: 6,
        viewWidth: this.width,
        viewHeight: this.height,
      })
      for (const p of placed) {
        placedPeaks.add(p.index)
        stalkOf.set(p.index, p.stalk)
      }
    }
    for (const s of this.slots) {
      if (s.peak < 0) continue
      if (placedPeaks.has(s.peak)) {
        s.target = 1
        s.stalk.style.height = `${stalkOf.get(s.peak)}px`
        placedPeaks.delete(s.peak)
      } else s.target = 0
    }
    for (const k of placedPeaks) {
      const s = this.slots.find((slot) => slot.peak < 0)
      if (!s) break
      s.peak = k
      s.alpha = 0
      s.target = 1
      s.text.textContent = labelText(this.peaks[k]!)
      s.stalk.style.height = `${stalkOf.get(k)}px`
      s.el.style.display = 'flex'
    }
  }

  private release(s: Slot): void {
    s.peak = -1
    s.alpha = 0
    s.target = 0
    s.written = 0
    s.el.style.opacity = '0'
    s.el.style.display = 'none'
  }

  /** Runs every frame, after the cameras, so a board does not trail its summit by a frame. */
  update(frame: FrameContext): void {
    if (!this.layer || this.shownHidden) return
    const camera = frame.camera
    camera.updateMatrixWorld()
    const step = Math.min(frame.dt > 0 ? frame.dt : 1 / 60, 0.1) / FADE_S
    for (const s of this.slots) {
      if (s.peak < 0) continue
      s.alpha = s.target > s.alpha ? Math.min(s.target, s.alpha + step) : Math.max(s.target, s.alpha - step)
      if (s.alpha <= 0 && s.target === 0) {
        this.release(s)
        continue
      }
      const ndc = this.scratch.copy(this.anchors[s.peak]!).project(camera)
      if (ndc.z >= 1) {
        s.el.style.opacity = '0'
        s.written = 0
        continue
      }
      const x = ((ndc.x + 1) / 2) * this.width
      const y = ((1 - ndc.y) / 2) * this.height
      s.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-100%)`
      const opacity = Math.round(s.alpha * 100) / 100
      if (opacity !== s.written) {
        s.el.style.opacity = String(opacity)
        s.written = opacity
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.layer?.remove()
  }
}
