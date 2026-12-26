/**
 * A golden eagle's measurements, in metres: a mid-size adult female. Bone
 * lengths are Royal BC Museum female means; feather counts and lengths come
 * from USFWS eagle feather guides.
 *
 * The bird's own frame: +Z forward (toward the bill), +Y up, +X the bird's
 * left. The origin is the middle of the trunk, near its centre of mass.
 */
export const EAGLE = {
  /** Humerus, ulna and carpometacarpus (the hand), and the outer digit past it. */
  humerus: 0.195,
  ulna: 0.224,
  hand: 0.108,
  digit: 0.055,
  /** Femur, tibiotarsus (the drumstick) and tarsometatarsus (the visible leg). */
  femur: 0.131,
  tibia: 0.171,
  tarsus: 0.103,
  /** Culmen, from the cere to the tip of the hook. */
  bill: 0.047,
  /** Hind talon along its curve. */
  hallucalTalon: 0.055,
  /** Middle toe without its talon. */
  middleToe: 0.062,
  /** The ten primaries from p1 (innermost) to p10, root to tip, quill included. */
  primaries: [0.35, 0.37, 0.39, 0.42, 0.45, 0.49, 0.52, 0.53, 0.5, 0.4],
  /** Primaries with notched vanes that open into the "fingers" (p4 to p10). */
  firstFinger: 3,
  secondaryCount: 14,
  /** Secondary length at the wrist end and at the elbow end. */
  secondaryOuter: 0.33,
  secondaryInner: 0.34,
  rectrixCount: 12,
  /** Central and outer tail feather lengths. */
  tailCentral: 0.37,
  tailOuter: 0.345,
  /** Trunk: half width at the shoulders, half depth at the keel, and its length from breast to vent. */
  trunkHalfWidth: 0.085,
  trunkHalfDepth: 0.085,
  trunkLength: 0.34,
  /** Head: half width over the eyes, and skull length without the bill. */
  headHalfWidth: 0.036,
  skull: 0.083,
  /** Radius of the eye's visible cornea. */
  eye: 0.0098,
} as const
