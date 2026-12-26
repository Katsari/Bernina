/** `ele` is metres above sea level. */
export interface RawPeak {
  name: string
  ele: number
  x: number
  y: number
  z: number
}

export interface NotablePeak extends RawPeak {
  label: string
  /** Horizontal distance to the nearest higher peak in the file, in metres; Infinity for the highest. */
  isolation: number
}

const MIN_ELE = 2400
// Drops the Bellavista tops and the shoulders beside Piz Bernina.
const MIN_ISOLATION = 1200

// Names as the boards at Diavolezza print them.
const BOARD_NAMES: Record<string, string> = {
  'Pizzo Palù Centrale': 'Piz Palü',
}

export function boardName(name: string): string {
  return BOARD_NAMES[name] ?? name.split('/')[0]!.trim()
}

// Isolation stands in for prominence, which OSM rarely carries.
export function notablePeaks(peaks: readonly RawPeak[]): NotablePeak[] {
  const out: NotablePeak[] = []
  for (const a of peaks) {
    if (a.ele < MIN_ELE) continue
    let isolation = Infinity
    for (const b of peaks) if (b.ele > a.ele) isolation = Math.min(isolation, Math.hypot(a.x - b.x, a.z - b.z))
    if (isolation >= MIN_ISOLATION) out.push({ ...a, label: boardName(a.name), isolation })
  }
  return out.sort((a, b) => b.ele - a.ele)
}

export function labelText(peak: { label: string; ele: number }): string {
  return `${peak.label} ${Math.round(peak.ele)} m`
}

// Skips the first 2 % and last 4 % so the camera's and the summit's own slopes do not count.
export function sightClear(
  from: { x: number; y: number; z: number },
  to: { x: number; y: number; z: number },
  heightAt: (x: number, z: number) => number,
  steps = 24,
  clearance = 4,
): boolean {
  for (let k = 0; k < steps; k++) {
    const t = 0.02 + (0.94 * k) / (steps - 1)
    const x = from.x + (to.x - from.x) * t
    const y = from.y + (to.y - from.y) * t
    const z = from.z + (to.z - from.z) * t
    if (heightAt(x, z) > y + clearance) return false
  }
  return true
}

/** A peak projected for one selection pass. Screen values are CSS pixels from the top left. */
export interface LabelCandidate {
  index: number
  ele: number
  sx: number
  sy: number
  inView: boolean
  clear: boolean
  width: number
}

export interface LabelLayout {
  max: number
  height: number
  stalks: readonly number[]
  gap: number
  viewWidth: number
  viewHeight: number
}

export interface PlacedLabel {
  index: number
  x: number
  y: number
  width: number
  height: number
  stalk: number
}

// A board with no free stalk is dropped, so of two overlapping peaks the lower one goes.
export function selectLabels(candidates: readonly LabelCandidate[], layout: LabelLayout): PlacedLabel[] {
  const placed: PlacedLabel[] = []
  const order = candidates.filter((c) => c.inView && c.clear).sort((a, b) => b.ele - a.ele)
  const g = layout.gap
  for (const c of order) {
    if (placed.length >= layout.max) break
    const x = c.sx - c.width / 2
    for (const stalk of layout.stalks) {
      const y = c.sy - stalk - layout.height
      if (x < 0 || x + c.width > layout.viewWidth || y < 0) continue
      const hit = placed.some(
        (p) =>
          x < p.x + p.width + g &&
          p.x < x + c.width + g &&
          y < p.y + p.height + g &&
          p.y < y + layout.height + g,
      )
      if (hit) continue
      placed.push({ index: c.index, x, y, width: c.width, height: layout.height, stalk })
      break
    }
  }
  return placed
}
