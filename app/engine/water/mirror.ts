/**
 * The lake mirror's sums in plain TypeScript, so `npm run test:water` checks
 * them in Node: the reflected ray, the march along it, and the weights that
 * fade the mirrored scene out toward the screen's edges and where the ray
 * turns back toward the eye. The lake reflection pass
 * (`render/passes/lake-reflection.ts`) runs the same sums on the GPU. No
 * three.js.
 */

/**
 * The mirror's numbers. `steps` points march the reflected ray from `near`
 * to `far` metres, each the same ratio farther than the last, then `refine`
 * halvings close in on the hit. A hit counts only if the ray then lies
 * behind the scene by less than `hitSteps` refined steps plus `hitDepth` of
 * its distance. Where the sky the water mirrored is over `landRatio`
 * times the pixel's brightness, the pixel is land seen past the shore and
 * keeps its colour. `edge` is the share of the screen over which
 * the mirror fades out at each side and the bottom, `top` at the top. `turnFrom` and
 * `turnTo` are the cosines between the reflected ray and the view's forward
 * axis over which the mirror fades in. `tint` makes the mirrored scene
 * darker and a little cooler than the scene itself, linear RGB. `dabPixels`
 * is how many output pixels a stroke inside a gust patch shifts the mirror
 * up or down. `gustKeepsSky` is the share of its sky a gust patch keeps, so
 * the rough patches still read as cool flat shapes over the mirrored slopes.
 */
export const LAKE_MIRROR = {
  steps: 22,
  near: 4,
  far: 24_000,
  refine: 5,
  hitSteps: 3,
  hitDepth: 0.004,
  landRatio: 1.5,
  edge: 0.05,
  top: 0.1,
  turnFrom: 0.05,
  turnTo: 0.3,
  tint: [0.78, 0.82, 0.88] as readonly [number, number, number],
  dabPixels: 5,
  gustKeepsSky: 0.6,
} as const

/** Ratio between one march point's distance and the next. */
export const MIRROR_GROWTH = Math.pow(LAKE_MIRROR.far / LAKE_MIRROR.near, 1 / (LAKE_MIRROR.steps - 1))

/** Metres along the reflected ray of march point `i`, 0 to `steps - 1`. */
export function mirrorMarch(i: number): number {
  return LAKE_MIRROR.near * Math.pow(MIRROR_GROWTH, i)
}

/** A level surface's reflection of the unit direction from the eye to the water `[x, y, z]`, Y up. */
export function mirrorRay(view: readonly [number, number, number]): [number, number, number] {
  return [view[0], -view[1], view[2]]
}

/** A point mirrored through the level water surface at `height` metres. */
export function mirrorPoint(point: readonly [number, number, number], height: number): [number, number, number] {
  return [point[0], 2 * height - point[1], point[2]]
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/**
 * Share kept toward one side: the fade over `edge` counts only the way the
 * ray came nearer that side (`to`, 0 at the side) than the water it left
 * (`from`). A level mirror's ray runs up the screen, so a lake at the side
 * of the screen keeps its mirror there instead of fading in a pale strip.
 */
function sideFade(to: number, from: number): number {
  const { edge } = LAKE_MIRROR
  return smoothstep(0, edge, to + edge - Math.min(from, edge))
}

/**
 * Share of the mirrored scene kept where the ray met it at screen position
 * `u`, `v` (0 to 1, v down from the top), having left the water at `fromU`,
 * `fromV`. The top fades over its own wider band from the very edge, since
 * the ray leaves the screen there most often.
 */
export function mirrorEdgeFade(u: number, v: number, fromU: number, fromV: number): number {
  return sideFade(u, fromU) * sideFade(1 - u, 1 - fromU) * smoothstep(0, LAKE_MIRROR.top, v) * sideFade(1 - v, 1 - fromV)
}

/** Share kept for a reflected ray at cosine `ahead` to the view's forward axis: none for a ray turning back past the eye. */
export function mirrorTurnFade(ahead: number): number {
  return smoothstep(LAKE_MIRROR.turnFrom, LAKE_MIRROR.turnTo, ahead)
}
