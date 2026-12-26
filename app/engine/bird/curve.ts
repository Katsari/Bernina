/**
 * A smooth curve through measured or chosen points, for the feel tables of
 * eagle flight (field of view by speed, wind loudness by speed): a cubic
 * that passes through every point and never overshoots between them
 * (Fritsch and Carlson 1980), flat before the first and after the last.
 */
export type Knots = readonly (readonly [number, number])[]

/** The curve through `knots` (x ascending) at `x`. */
export function curveAt(knots: Knots, x: number): number {
  const n = knots.length
  if (x <= knots[0]![0]) return knots[0]![1]
  if (x >= knots[n - 1]![0]) return knots[n - 1]![1]
  let i = 0
  while (x > knots[i + 1]![0]) i++
  const [x0, y0] = knots[i]!
  const [x1, y1] = knots[i + 1]!
  const h = x1 - x0
  const t = (x - x0) / h
  const m0 = slope(knots, i) * h
  const m1 = slope(knots, i + 1) * h
  const t2 = t * t
  const t3 = t2 * t
  return (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * m1
}

/** The tangent at knot `i`: zero at a peak, a valley or an end, else the harmonic mean of the slopes on each side. */
function slope(knots: Knots, i: number): number {
  const n = knots.length
  if (i === 0 || i === n - 1) return 0
  const a = (knots[i]![1] - knots[i - 1]![1]) / (knots[i]![0] - knots[i - 1]![0])
  const b = (knots[i + 1]![1] - knots[i]![1]) / (knots[i + 1]![0] - knots[i]![0])
  if (a * b <= 0) return 0
  return (2 * a * b) / (a + b)
}
