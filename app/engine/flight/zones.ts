/**
 * Where thumbs rest, below the info panel and the dock's top buttons. The
 * touch input takes each whole half of the view (`touch.ts`); these bands are
 * the part the HUD keeps clear and the first-time hint draws.
 */
export const PORTRAIT_ZONE_SHARE = 0.45
export const LANDSCAPE_ZONE_SHARE = 0.6
/** The throttle and Photo column: a 12 px margin and 64 px (`Throttle.vue`, `Dock.vue`). */
export const EDGE_PORTRAIT = 76
export const EDGE_LANDSCAPE = 140

export interface ZoneRect {
  x: number
  y: number
  width: number
  height: number
}

export function touchZones(width: number, height: number, inset = 0): { stick: ZoneRect; drag: ZoneRect } {
  const portrait = height > width
  const top = height * (1 - (portrait ? PORTRAIT_ZONE_SHARE : LANDSCAPE_ZONE_SHARE))
  const edge = (portrait ? EDGE_PORTRAIT : EDGE_LANDSCAPE) + inset
  const half = width / 2
  return {
    stick: { x: 0, y: top, width: half, height: height - top },
    drag: { x: half, y: top, width: Math.max(0, width - edge - half), height: height - top },
  }
}
