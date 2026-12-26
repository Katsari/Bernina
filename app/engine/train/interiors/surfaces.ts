/**
 * What the interior builders write for the interior materials: `aSurface`
 * picks a painted pattern worked out from the mesh's own coordinates, and
 * `aSegment` on glass names the window a pane belongs to, so a window in a
 * tunnel can turn dark.
 */

export const SURFACE_ATTRIBUTE = 'aSurface'
export const SEGMENT_ATTRIBUTE = 'aSegment'

export const SURFACE = {
  plain: 0,
  /** Woven seat cloth: a check of light blue threads with pale dashes, as on the Allegra's seats. */
  fabric: 1,
  /** Quilted leather: shallow seams across the cushion. */
  leather: 2,
  /** Hard floor with a faint fleck. */
  floor: 3,
  /** A lamp diffuser: glows at night, pale by day. */
  lamp: 4,
  /** Carpet runner: soft stripes along the car. */
  carpet: 5,
  /** Perforated ceiling panel. */
  perforated: 6,
  /** Ribbed rubber floor, ribs across the car. */
  ribbed: 7,
  /** RhB blue seat cloth: thin pale stripes across a backrest and along a cushion. */
  striped: 8,
  /** Light oak panel with shallow grooves along the car. */
  oak: 9,
  /** The panorama coach's carpet: long criss-cross lines in red and blue. */
  carpetLines: 10,
} as const

/** Windows a pane can belong to, one bit each. */
export const MAX_SEGMENTS = 24
