/**
 * The per-vertex attributes the track, tunnel and wire materials read, and
 * what their values mean. Plain constants with no imports, so the mesh
 * builders and the old engine's landmarks can share them without the
 * materials.
 *
 * `aMasonry` (kind, u, v, w):
 * - plain: the vertex colour, painted or galvanised steel.
 * - ballast: u, v unused; the stones read the world x and z.
 * - stone: coursed stone. u runs along the face and v up it, in metres.
 * - ring: arch ring. u is the arc length along the intrados and v the
 *   distance out from it, in metres; w is the ring's thickness.
 * - rail: u is 1 on the worn running head and 0 on the web and foot.
 * - sleeper: weathered timber; u runs along the sleeper in metres.
 */

export const MASONRY_ATTRIBUTE = 'aMasonry'

export const SURFACE_PLAIN = 0
export const SURFACE_BALLAST = 1
export const SURFACE_STONE = 2
export const SURFACE_RING = 3
export const SURFACE_RAIL = 4
export const SURFACE_SLEEPER = 5

/** Metres. Brusio's granite blocks, measured from photos. */
export const COURSE_HEIGHT = 0.45
export const BLOCK_LENGTH = 0.75
/** Width of a wedge stone at the intrados, in metres. */
export const VOUSSOIR_WIDTH = 0.42

/** `aTunnel` (daylight share, surface kind, chainage in metres, v): what a tube vertex is. */
export const TUNNEL_ATTRIBUTE = 'aTunnel'

/** `aTunnel.y`. */
export const TUBE_SURFACE = {
  rock: 0,
  masonry: 1,
  concrete: 2,
  /** Gallery wall on the valley side: pillars with bright openings between. */
  opening: 3,
  walkway: 4,
  /** Ballast with sleepers painted across it. */
  bed: 5,
  rail: 6,
  niche: 7,
  cable: 8,
  steel: 9,
} as const

/** A wire ribbon's direction along the wire, and which edge of the ribbon a vertex is (-1 or 1). */
export const WIRE_TANGENT = 'aWireTangent'
export const WIRE_SIDE = 'aWireSide'
