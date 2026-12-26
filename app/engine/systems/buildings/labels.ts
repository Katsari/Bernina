/**
 * Station names over the tallest building by each station, shown within
 * 240 m and faded out by 300 m. DOM elements over the canvas, as the peak
 * boards are, so the text stays sharp at any render scale and nothing of
 * them enters the scene's depth, normals or temporal history.
 */
import { Vector3, type PerspectiveCamera } from 'three/webgpu'

const FULL_DISTANCE = 240
const FADE_DISTANCE = 300
/** Ground samples along the sight line to a label, checked at the 5 Hz tick. */
const SIGHT_SAMPLES = 16

export interface LabelSpot {
  name: string
  /** World position of the name's middle; moved in place when the building under it is re-grounded. */
  position: Vector3
}

/** Where the names are drawn: DOM elements over the canvas in the page, nothing in Node. */
export interface LabelView {
  /** CSS pixels of the drawn view. */
  readonly width: number
  readonly height: number
  /** Shows name `k` centred at (x, y) CSS pixels with an opacity of 0 to 1; 0 hides it. */
  place(k: number, x: number, y: number, opacity: number): void
  dispose(): void
}

/** Makes the view for the names, in order, over `canvas`. */
export type LabelViewMaker = (canvas: HTMLCanvasElement, names: readonly string[]) => LabelView

interface Label {
  /** 0 hidden to 1 fully shown, from the distance and the sight line; set at the tick. */
  target: number
  written: number
}

export class StationLabels {
  /** Set by the binding: photo mode, the pause, the intro and the view under water hide every name. */
  hidden = false
  private readonly labels: Label[]
  private readonly scratch = new Vector3()

  /** With no `view` (Node) nothing is ever shown. */
  constructor(
    private readonly spots: LabelSpot[],
    private readonly view: LabelView | null,
    private readonly heightAt: (x: number, z: number) => number,
  ) {
    this.labels = spots.map(() => ({ target: 0, written: 0 }))
  }

  /** At 5 Hz: which names are near enough and in sight. Returns how many show. */
  update(camera: Vector3): number {
    let shown = 0
    this.labels.forEach((label, k) => {
      const at = this.spots[k]!.position
      const d = at.distanceTo(camera)
      const fade = d <= FULL_DISTANCE ? 1 : d >= FADE_DISTANCE ? 0 : (FADE_DISTANCE - d) / (FADE_DISTANCE - FULL_DISTANCE)
      label.target = !this.hidden && fade > 0 && this.inSight(camera, at) ? fade : 0
      if (label.target > 0) shown++
    })
    return shown
  }

  /** False when the drawn ground rises over the line from the eye to the name. */
  private inSight(from: Vector3, to: Vector3): boolean {
    for (let k = 1; k < SIGHT_SAMPLES; k++) {
      const t = k / SIGHT_SAMPLES
      const x = from.x + (to.x - from.x) * t
      const z = from.z + (to.z - from.z) * t
      if (this.heightAt(x, z) > from.y + (to.y - from.y) * t) return false
    }
    return true
  }

  /** Every frame, after the cameras, so a name does not trail its building. */
  place(camera: PerspectiveCamera): void {
    const view = this.view
    if (!view) return
    this.labels.forEach((label, k) => {
      const ndc = label.target > 0 ? this.scratch.copy(this.spots[k]!.position).project(camera) : null
      const opacity = ndc && ndc.z < 1 ? Math.round(label.target * 100) / 100 : 0
      if (opacity === 0 && label.written === 0) return
      label.written = opacity
      view.place(k, ndc ? ((ndc.x + 1) / 2) * view.width : 0, ndc ? ((1 - ndc.y) / 2) * view.height : 0, opacity)
    })
  }

  dispose(): void {
    this.view?.dispose()
  }
}
