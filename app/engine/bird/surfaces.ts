/**
 * What each vertex of the eagle is, for its material: the attribute names
 * the mesh writes and the material reads, and the surface codes.
 *
 * `aSurface`: x the surface code, y a random number per feather or part (0
 * to 1), z the feather's length in metres (0 off feathers), w a share that
 * depends on the surface: a flight feather's place in its row (0 innermost,
 * 1 outermost), a covert's row (0 lesser to 1 greater).
 * `aFeatherUv`: on feathers x along the shaft (0 root, 1 tip), y across
 * the vanes (-1 the trailing edge, 0 the shaft, 1 the leading edge) and z
 * the same across in metres; on the body and limbs x along and y round the
 * part, in metres, and z 0; on the bill z is the cosine round the mandible,
 * 1 on its ridge and -1 along its cutting edge.
 */
export const SURFACE_ATTRIBUTE = 'aSurface'
export const FEATHER_UV_ATTRIBUTE = 'aFeatherUv'

export const SURFACE = {
  /** Contour feathering of the trunk, neck and head, drawn as a pattern. */
  body: 0,
  primary: 1,
  secondary: 2,
  /** Tertials and scapulars: the long feathers over the wing's root. */
  scapular: 3,
  covert: 4,
  /** The ridged skin of the wing's leading edge and its lesser coverts. */
  wingBase: 5,
  rectrix: 6,
  /** Tail coverts above and below. */
  tailCovert: 7,
  /** The long golden feathers of the crown, nape and hind neck. */
  hackle: 8,
  /** The feathered "trousers" and tarsus. */
  trouser: 9,
  bill: 10,
  cere: 11,
  eye: 12,
  foot: 13,
  talon: 14,
  alula: 15,
  /** Contour feathers over the body, as cards; w 1 on the lance-shaped nape feathers. */
  contour: 16,
} as const

export type SurfaceCode = (typeof SURFACE)[keyof typeof SURFACE]

/** Surfaces drawn as thin feather cards, which take light through their edges and fade to the sky's light when seen from below. */
export function isFeatherCard(code: number): boolean {
  return code === SURFACE.primary || code === SURFACE.secondary || code === SURFACE.scapular || code === SURFACE.covert
    || code === SURFACE.rectrix || code === SURFACE.tailCovert || code === SURFACE.hackle || code === SURFACE.alula || code === SURFACE.contour
}
