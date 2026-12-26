/**
 * The baked stroke painting of the line's corridor in
 * `public/textures/painterly/strokes.webp`: a grid of tiles over the world
 * box, each a square layer of lightness ratios. Written by
 * `scripts/painterly/bake-strokes.ts` with `STROKE_RATIO`; edit only the
 * ratio scale here, then bake again.
 */
export const PAINTED_STROKES_FILE = '/textures/painterly/strokes.webp'
/** Tiles per side of the world box. */
export const STROKE_GRID = 5
/** Texels per tile side. */
export const STROKE_TILE = 1024
/** The layer of each tile, rows from the north edge, columns from the west, or -1 where the corridor does not reach. */
export const STROKE_TILES = [0, 1, 2, -1, -1, -1, 3, 4, 5, -1, -1, -1, 6, 7, -1, -1, -1, 8, 9, 10, -1, -1, -1, 11, 12] as const
export const STROKE_LAYERS = 13
/** A texel's byte is `centre + (ratio - 1) * perUnit`. */
export const STROKE_RATIO = { centre: 128, perUnit: 280 } as const
