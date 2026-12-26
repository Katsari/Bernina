// The race HUD's words and numbers. No Vue or DOM, so `npm run test:bird` checks them in Node.
import type { Medal, RacePhaseName, RaceReadout } from '../engine/api/state'

/** Phases with the race under way or its results up: Retry and Leave race apply. */
export const RACE_RUNNING: readonly RacePhaseName[] = ['ready', 'racing', 'finished', 'failed']

/** True while the race HUD replaces the flight readouts: from getting ready to the results. */
export function raceShowing(phase: RacePhaseName): boolean {
  return RACE_RUNNING.includes(phase)
}

/** "4:47.3" for 287.3 s, tenths always shown; "-" for NaN. */
export function raceClock(seconds: number): string {
  if (!Number.isFinite(seconds)) return '-'
  const tenths = Math.round(Math.max(0, seconds) * 10)
  const m = Math.floor(tenths / 600)
  const s = (tenths - m * 600) / 10
  return `${m}:${s.toFixed(1).padStart(4, '0')}`
}

/** "+2.3 s" ahead, "−4.1 s" behind (a minus sign), "0.0 s" level; '' for NaN. */
export function raceSplit(seconds: number): string {
  if (!Number.isFinite(seconds)) return ''
  const tenths = Math.round(seconds * 10)
  if (tenths === 0) return '0.0 s'
  return `${tenths > 0 ? '+' : '−'}${(Math.abs(tenths) / 10).toFixed(1)} s`
}

/** Seconds after the drop the head start notice shows. */
export const LEAD_SHOWN = 5

/** "The train has a 1.4 km head start" for a lead of 1,380 m, in tenths of a kilometre from 1 km, whole tens of metres under it; '' for NaN. */
export function raceLead(metres: number): string {
  if (!Number.isFinite(metres)) return ''
  if (metres < 5) return 'The train is leaving the station'
  const far = metres >= 950 ? `${(Math.round(metres / 100) / 10).toFixed(1)} km` : `${Math.max(10, Math.round(metres / 10) * 10)} m`
  return `The train has a ${far} head start`
}

/** The head start notice: shown for the first `LEAD_SHOWN` seconds of racing, '' otherwise. */
export function raceNotice(r: Pick<RaceReadout, 'phase' | 'time' | 'lead'>): string {
  return (r.phase === 'ready' || r.phase === 'racing') && r.time < LEAD_SHOWN ? raceLead(r.lead) : ''
}

export const MEDAL_NAMES: Record<Exclude<Medal, ''>, string> = { gold: 'Gold', silver: 'Silver', bronze: 'Bronze' }

/** The spoken name of a medal icon: "Gold medal", or "No medal yet". */
export function medalLabel(medal: Medal): string {
  return medal ? `${MEDAL_NAMES[medal]} medal` : 'No medal yet'
}

/** "11 Oct 2026" for a date in milliseconds since 1970, in the player's time zone; '' for NaN. */
export function raceDate(ms: number): string {
  if (!Number.isFinite(ms)) return ''
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

/** What a race start on the map says: "Race Ospizio Bernina to Alp Grüm, best silver. Start here", or how a closed leg opens. */
export function raceStartLabel(start: { from: string; to: string; open: boolean; medal: Medal }): string {
  const leg = `${start.from} to ${start.to}`
  if (!start.open) return `Race ${leg}: opens with a bronze on the leg before`
  return `Race ${leg}${start.medal ? `, best ${MEDAL_NAMES[start.medal].toLowerCase()}` : ''}. Start here`
}

/** The line under the results' time: the split against the train. */
export function resultSplit(r: Pick<RaceReadout, 'split'>): string {
  if (!Number.isFinite(r.split)) return ''
  const s = (Math.abs(Math.round(r.split * 10)) / 10).toFixed(1)
  return r.split >= 0 ? `${s} s ahead of the train` : `The train won by ${s} s`
}

/** "0.8 s from gold", or '' at gold or with no par. */
export function resultMargin(r: Pick<RaceReadout, 'nextMedal' | 'nextMargin'>): string {
  if (!r.nextMedal || !Number.isFinite(r.nextMargin)) return ''
  return `${(Math.ceil(r.nextMargin * 10) / 10).toFixed(1)} s from ${MEDAL_NAMES[r.nextMedal].toLowerCase()}`
}

/** The calm hint near a start perch: "Race to Ospizio Bernina: land on the glowing mast (E)"; '' when no leg is near. `key` names the landing key or button. */
export function startHint(to: string, key: string): string {
  return to ? `Race to ${to}: land on the glowing mast (${key})` : ''
}

/** Why a leg failed, in a few words. */
export function failReason(end: RaceReadout['end']): string {
  if (end === 'early') return 'Left the perch before the drop'
  if (end === 'landed') return 'Landed short of the finish'
  return 'The race ended'
}

/** The top edge's line while racing: the split, or since when the train has stood at the finish. */
export function raceTopLine(r: Pick<RaceReadout, 'phase' | 'split' | 'trainArrived' | 'time' | 'bronze'>): string {
  if (r.phase !== 'racing') return ''
  if (r.trainArrived && Number.isFinite(r.bronze)) return `The train came in ${Math.max(0, r.time - r.bronze).toFixed(1)} s ago`
  return raceSplit(r.split)
}

/**
 * The SVG path of an arc on a circle of radius `r` round (cx, cy) filled to
 * `share` (0 to 1) of `sweep` degrees, starting `start` degrees clockwise
 * from straight down; a negative sweep runs counter-clockwise. Empty for a
 * share of 0.
 */
export function arcPath(cx: number, cy: number, r: number, start: number, sweep: number, share: number): string {
  const s = Math.min(1, Math.max(0, share))
  if (s <= 0) return ''
  const a0 = ((start + 90) * Math.PI) / 180
  const a1 = ((start + 90 + sweep * s) * Math.PI) / 180
  const x0 = cx + r * Math.cos(a0)
  const y0 = cy + r * Math.sin(a0)
  const x1 = cx + r * Math.cos(a1)
  const y1 = cy + r * Math.sin(a1)
  const large = Math.abs(sweep * s) > 180 ? 1 : 0
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${large} ${sweep > 0 ? 1 : 0} ${x1.toFixed(2)} ${y1.toFixed(2)}`
}

/** Where the finish's mark may sit, as shares of the view: the side margins, the band it keeps within, and the horizon line it rests on when the gate is out of view. */
export const FINISH_MARK = { left: 0.06, right: 0.94, top: 0.12, bottom: 0.7, horizon: 0.42 } as const

/**
 * Where the finish's mark sits, as shares of the view from the left and the
 * top: over the gate while it is ahead, kept inside the band; otherwise on
 * the horizon at the edge the gate lies toward (`side` -1 left, 1 right).
 * `edge` is true when the mark is held at an edge rather than over the gate.
 */
export function finishMarkAt(x: number, y: number, ahead: boolean, side: number): { left: number; top: number; edge: boolean } {
  const m = FINISH_MARK
  if (!ahead) return { left: side < 0 ? m.left : m.right, top: m.horizon, edge: true }
  const left = Math.min(m.right, Math.max(m.left, x))
  const top = Math.min(m.bottom, Math.max(m.top, y))
  return { left, top, edge: left !== x || top !== y }
}

/** "Ospizio Bernina · 1.2 km", in whole tens of metres under 1 km; the name alone for NaN. */
export function finishLabel(name: string, metres: number): string {
  if (!Number.isFinite(metres)) return name
  const far = metres >= 1000 ? `${(metres / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(metres / 10) * 10)} m`
  return `${name} · ${far}`
}
