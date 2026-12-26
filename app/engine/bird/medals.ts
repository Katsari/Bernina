/**
 * Race leg medals from `par.json`: gold is par, silver a share over gold,
 * bronze the train arrival. Saves store times only so updating par thresholds
 * never mutates saved runs. Pure, no three.js.
 */
import parData from './par.json'

export type Medal = '' | 'bronze' | 'silver' | 'gold'

/** Silver as a share of gold, and the train's arrival as a share of gold, both timed from the drop: the head start is set so the train arrives then. */
export interface ParRule {
  silver: number
  train: number
}

/** One leg's par, seconds. */
export interface LegPar {
  id: string
  /** The bot's flight from the end of its drop into the finish gate. */
  flight: number
  /** The drop off the start perch, to flying speed. */
  drop: number
  headStart: number
  gold: number
  silver: number
  /** The race train's run, from leaving the start to standing at the finish. */
  bronze: number
}

/** Whole seconds of head start that put the train's arrival, from the drop, at `PAR_RULE.train` times gold or later. */
export function headStartFor(trainRun: number, drop: number, flight: number): number {
  return Math.max(0, Math.floor(trainRun - PAR_RULE.train * (drop + flight)))
}

export function legPar(id: string, trainRun: number, drop: number, flight: number, headStart: number): LegPar {
  const fromDrop = drop + flight
  return { id, flight, drop, headStart, gold: headStart + fromDrop, silver: headStart + fromDrop * PAR_RULE.silver, bronze: trainRun }
}

/** The medal a race time of `time` seconds wins: bronze only strictly before the train. */
export function medalFor(time: number, par: Pick<LegPar, 'gold' | 'silver' | 'bronze'>): Medal {
  if (!Number.isFinite(time)) return ''
  if (time <= par.gold) return 'gold'
  if (time <= par.silver) return 'silver'
  if (time < par.bronze) return 'bronze'
  return ''
}

/** The next medal above the one `time` wins and the seconds it misses it by; '' and NaN at gold. */
export function nextMedalFor(time: number, par: Pick<LegPar, 'gold' | 'silver' | 'bronze'>): { medal: Medal; margin: number } {
  const won = medalFor(time, par)
  if (won === 'gold' || !Number.isFinite(time)) return { medal: '', margin: NaN }
  if (won === 'silver') return { medal: 'gold', margin: time - par.gold }
  if (won === 'bronze') return { medal: 'silver', margin: time - par.silver }
  return { medal: 'bronze', margin: time - par.bronze }
}

interface ParTable {
  rule: ParRule
  fingerprint: string
  legs: LegPar[]
}

/** The par table `scripts/par.ts` writes; `test:bird` fails when it no longer matches the flight. */
export const PAR_TABLE = parData as unknown as ParTable

export const PAR_RULE: Readonly<ParRule> = PAR_TABLE.rule

const FROM_DROP = new Map(
  PAR_TABLE.legs.map((l) => [l.id, { ...l, gold: l.gold - l.headStart, silver: l.silver - l.headStart, bronze: l.bronze - l.headStart }]),
)

/** Leg `id`'s par with gold, silver and bronze in seconds from the drop, or null when it has none. */
export function parOf(id: string): LegPar | null {
  return FROM_DROP.get(id) ?? null
}

/** Seconds of head start leg `id`'s par was flown with, or NaN when it has none. */
export function headStartOf(id: string): number {
  return FROM_DROP.get(id)?.headStart ?? NaN
}
