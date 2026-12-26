/** Speed lines at the screen edges when the flyer goes fast. No three.js, so `npm run test:weather` checks it in Node. */

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/** Faint lines at the screen edges when the flyer goes fast, one instanced draw. */
export const STREAK_COUNT = 28

/** 0 at cruise, growing past 1.25 times cruise speed, full at 1.9 times. */
export function streakStrength(speed: number, cruise: number): number {
  return smoothstep(1.25, 1.9, speed / Math.max(cruise, 1))
}
