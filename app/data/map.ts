/** The map sheet's contract with `scripts/topomap.py`, and the maths the map component and tests share. */

export type MapLabelKind = 'station' | 'peak' | 'town' | 'village' | 'hamlet' | 'pass' | 'lake' | 'glacier'

export interface MapLabel {
  name: string
  kind: MapLabelKind
  /** World metres. */
  x: number
  z: number
  /** Metres above sea, for peaks and most passes. */
  ele?: number
  /** Lower wins when two labels would overlap. */
  rank: number
}

export interface MapMeta {
  kind: 'map'
  source: string
  image: string
  /** Side of the square sheet in pixels. */
  size: number
  metresPerPixel: number
  /** World x and z of the sheet's edges; north is up, so the top edge is `minZ`. */
  extent: { minX: number; maxX: number; minZ: number; maxZ: number }
  labels: MapLabel[]
}

export const MAP_URL = '/data/map/map.json'

export function toSheet(meta: MapMeta, x: number, z: number): { u: number; v: number } {
  const e = meta.extent
  return { u: ((x - e.minX) / (e.maxX - e.minX)) * meta.size, v: ((z - e.minZ) / (e.maxZ - e.minZ)) * meta.size }
}

export function fromSheet(meta: MapMeta, u: number, v: number): { x: number; z: number } {
  const e = meta.extent
  return { x: e.minX + (u / meta.size) * (e.maxX - e.minX), z: e.minZ + (v / meta.size) * (e.maxZ - e.minZ) }
}

/** Least screen pixels per sheet pixel at which a kind is named. */
export const MIN_SCALE: Record<MapLabelKind, number> = {
  station: 0,
  town: 0,
  village: 0.55,
  peak: 0,
  lake: 0.45,
  glacier: 0.4,
  pass: 0.5,
  hamlet: 1.4,
}

/** Label font sizes in CSS pixels, by kind. */
export const LABEL_SIZE: Record<MapLabelKind, number> = {
  station: 13,
  town: 15,
  village: 13,
  hamlet: 11,
  peak: 11,
  pass: 11,
  lake: 12,
  glacier: 11,
}

export interface PlacedLabel {
  label: MapLabel
  /** Screen box of the text, CSS pixels. */
  left: number
  top: number
  width: number
  height: number
  side: 'right' | 'left' | 'above' | 'below' | 'centre'
  px: number
  py: number
}

export interface LabelView {
  scale: number
  originX: number
  originY: number
  width: number
  height: number
}

/** Text width in CSS pixels. The page measures with the real font; this estimate is for Node. */
export type MeasureText = (text: string, kind: MapLabelKind) => number

export const estimateWidth: MeasureText = (text, kind) => text.length * LABEL_SIZE[kind] * 0.6 + 4

export function labelText(label: MapLabel): string {
  return (label.kind === 'peak' || label.kind === 'pass') && label.ele ? `${label.name} ${label.ele}` : label.name
}

/** Greedy, most important first: right of the point, then left, above and below; dropped when all overlap. */
export function placeLabels(
  meta: MapMeta,
  view: LabelView,
  reserved: readonly { left: number; top: number; width: number; height: number }[] = [],
  measure: MeasureText = estimateWidth,
  limit = 140,
): PlacedLabel[] {
  const placed: PlacedLabel[] = []
  const boxes = reserved.map((b) => ({ ...b }))
  const clear = (l: number, t: number, w: number, h: number) =>
    l >= 2 && t >= 2 && l + w <= view.width - 2 && t + h <= view.height - 2 && boxes.every((b) => l >= b.left + b.width || b.left >= l + w || t >= b.top + b.height || b.top >= t + h)
  for (const label of meta.labels) {
    if (placed.length >= limit) break
    if (view.scale < MIN_SCALE[label.kind]) continue
    const sheet = toSheet(meta, label.x, label.z)
    const px = view.originX + sheet.u * view.scale
    const py = view.originY + sheet.v * view.scale
    if (px < -40 || py < -40 || px > view.width + 40 || py > view.height + 40) continue
    const size = LABEL_SIZE[label.kind]
    const w = measure(labelText(label), label.kind) + 2
    const h = size * 1.3
    const gap = label.kind === 'lake' || label.kind === 'glacier' ? 0 : 7
    const spots: [PlacedLabel['side'], number, number][] =
      label.kind === 'lake' || label.kind === 'glacier'
        ? [['centre', px - w / 2, py - h / 2]]
        : [
            ['right', px + gap, py - h / 2],
            ['left', px - gap - w, py - h / 2],
            ['above', px - w / 2, py - gap - h],
            ['below', px - w / 2, py + gap],
          ]
    for (const [side, left, top] of spots) {
      if (!clear(left, top, w, h)) continue
      placed.push({ label, left, top, width: w, height: h, side, px, py })
      boxes.push({ left: left - 3, top: top - 1, width: w + 6, height: h + 2 })
      boxes.push({ left: px - 4, top: py - 4, width: 8, height: 8 })
      break
    }
  }
  return placed
}
