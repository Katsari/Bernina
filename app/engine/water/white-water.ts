import type { RiverRibbon } from './rivers'

/** White water at a section of a ribbon, 0 to 1, as the river shader works it out. */
export function whiteWaterAt(ribbon: RiverRibbon, s: number): number {
  const water = ribbon.geometry.getAttribute('aWater')
  const river = ribbon.geometry.getAttribute('aRiver')
  const lake = 1 - ribbon.geometry.getAttribute('aMouth').getX(s * 2)
  return Math.min(1, Math.max(0, water.getZ(s * 2) * lake * 0.8 + river.getW(s * 2) * lake * 0.6))
}
