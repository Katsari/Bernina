/**
 * The painted ground textures in `public/textures/painterly/ground.webp`,
 * one cell each, in this order, and the mean linear colour of each, so the
 * terrain can set a texture's mean to a palette colour. Written by
 * `scripts/painterly/pack-kit.py`; do not edit.
 */
export const PAINTED_GROUND_FILE = '/textures/painterly/ground.webp'
export const PAINTED_GROUND_CELL = 512
export const PAINTED_GROUND = {
  meadow: { layer: 0, mean: [0.2359, 0.3708, 0.1016] },
  meadowB: { layer: 1, mean: [0.0477, 0.1416, 0.0889] },
  meadowC: { layer: 2, mean: [0.4988, 0.4469, 0.1744] },
  scree: { layer: 3, mean: [0.2425, 0.2560, 0.2372] },
  rockA: { layer: 4, mean: [0.1376, 0.1603, 0.1692] },
  rockB: { layer: 5, mean: [0.0894, 0.0907, 0.0896] },
  rockC: { layer: 6, mean: [0.4645, 0.3935, 0.2992] },
  snow: { layer: 7, mean: [0.7993, 0.7900, 0.7974] },
  snow2: { layer: 8, mean: [0.6915, 0.7177, 0.8564] },
  forestTop: { layer: 9, mean: [0.0916, 0.1716, 0.1283] },
} as const

export type PaintedGround = keyof typeof PAINTED_GROUND
