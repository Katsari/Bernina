/** The ballast bed's cross-section, in metres from the track's curve and its centre line. */

export const BALLAST_TOP_V = 0.05
export const BALLAST_FOOT_V = -0.45
/** Sleepers are 1.8 m across; the ballast top reaches this far past each end, the shoulder that holds them. */
export const SLEEPER_ACROSS = 1.8
const BALLAST_SHOULDER = 0.35
/** Half the width of the ballast top. */
export const BED_HALF = SLEEPER_ACROSS / 2 + BALLAST_SHOULDER
/** Horizontal run of each sloped side of the bed: about 1 in 1.6. */
export const BALLAST_SLOPE_RUN = 0.8
/** Retaining walls at the bed's foot stand where the ground lies at least this far under it, and sink this far into the ground. */
export const WALL_MIN_GAP = 0.2
export const WALL_FOOTING = 0.5
