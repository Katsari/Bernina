/**
 * Race leg progression: the first leg starts unlocked, and each following leg
 * unlocks once the previous leg earns at least bronze. Pure, no three.js.
 */
import { medalFor, type LegPar } from './medals'

/** What the chain needs of a leg: its id and its two stations. */
export interface ChainLeg {
  id: string
  from: string
  to: string
}

/** Index in `legs` of the leg that starts where `leg` finishes, or -1 at the end of the line's raced legs. */
export function nextLegIndex(legs: readonly ChainLeg[], leg: ChainLeg): number {
  return legs.findIndex((l) => l.from === leg.to)
}

/**
 * For each of `legs` in line order, whether it is open: the first always,
 * each later one once the one before it has a bronze. `best` gives a leg's
 * best time in seconds, NaN for none; `par` its par, null when it has none.
 */
export function openLegs(legs: readonly ChainLeg[], best: (id: string) => number, par: (id: string) => Pick<LegPar, 'gold' | 'silver' | 'bronze'> | null): boolean[] {
  return legs.map((_leg, i) => {
    if (i === 0) return true
    const before = legs[i - 1]!
    const p = par(before.id)
    return p !== null && medalFor(best(before.id), p) !== ''
  })
}
