/**
 * How far away and how many of each kind of life are drawn, per desktop
 * tier. High keeps the old desktop distances; Ultra spends its extra on
 * `npm run test:life` checks the worst case of each tier against the triangle
 * and draw call caps.
 */

export type LifeTier = 'high' | 'ultra'

export interface LifeReach {
  /** Metres from a herd's home: ibex and chamois. */
  herds: number
  dog: number
  cows: number
  soaringEagles: number
  perchedEagles: number
  choughs: number
  /** Hikers and station staff, and within `peopleNear` their detailed bodies. */
  people: number
  peopleNear: number
  /** Paragliders, and within `glidersNear` the detailed wing and pilot. */
  gliders: number
  glidersNear: number
  /** Animals and people cast shadows within this; further out a shadow is under a pixel of the far cascades. */
  shadows: number
}

export interface LifeCaps {
  /** Detailed people drawn at once, per look. */
  peopleNear: number
  /** Distant people drawn at once, per look. */
  people: number
  cows: number
  piedCows: number
  choughs: number
}

export const LIFE_REACH: Record<LifeTier, LifeReach> = {
  high: { herds: 2500, dog: 2500, cows: 1100, soaringEagles: 3000, perchedEagles: 1200, choughs: 1500, people: 700, peopleNear: 45, gliders: 4000, glidersNear: 350, shadows: 150 },
  ultra: { herds: 2500, dog: 2500, cows: 1100, soaringEagles: 3000, perchedEagles: 1200, choughs: 1500, people: 700, peopleNear: 90, gliders: 4000, glidersNear: 500, shadows: 300 },
}

export const LIFE_CAPS: Record<LifeTier, LifeCaps> = {
  high: { peopleNear: 12, people: 120, cows: 160, piedCows: 60, choughs: 80 },
  ultra: { peopleNear: 30, people: 120, cows: 160, piedCows: 60, choughs: 80 },
}

/** The most any tier draws, which the instance buffers are sized for. */
export const LIFE_CAPACITY: LifeCaps = {
  peopleNear: Math.max(LIFE_CAPS.high.peopleNear, LIFE_CAPS.ultra.peopleNear),
  people: Math.max(LIFE_CAPS.high.people, LIFE_CAPS.ultra.people),
  cows: Math.max(LIFE_CAPS.high.cows, LIFE_CAPS.ultra.cows),
  piedCows: Math.max(LIFE_CAPS.high.piedCows, LIFE_CAPS.ultra.piedCows),
  choughs: Math.max(LIFE_CAPS.high.choughs, LIFE_CAPS.ultra.choughs),
}
