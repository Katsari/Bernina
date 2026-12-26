// The light dial (`state.dayTime`) is 0 at dawn (5:45), 0.2 at 9:00, 0.4 at 13:00,
// 0.65 at 19:00, 0.82 at 21:00, 1 from 22:15, and runs on to 1.1 before dawn.
import type { Season, Weather } from '../api/state'

export interface LifeConditions {
  season: Season
  dayTime: number
  weather: Weather
}

export interface LifeRules {
  cows: boolean
  eagles: number
  choughs: boolean
  hikers: number
  paragliders: boolean
  staff: boolean
}

const WET: Weather[] = ['rain', 'snow', 'storm']

/** True between two dial values, where the dial past 1 counts as night. */
function between(dayTime: number, from: number, to: number): boolean {
  return dayTime >= from && dayTime <= to
}

export function lifeRules(c: LifeConditions): LifeRules {
  const winter = c.season === 'winter'
  const autumn = c.season === 'autumn'
  const wet = WET.includes(c.weather)
  const fair = c.weather === 'clear' || c.weather === 'overcast'
  const day = between(c.dayTime, 0.03, 0.8)
  const walking = between(c.dayTime, 0.1, 0.7)
  // Thermals build from late morning and die in the evening.
  const thermals = between(c.dayTime, 0.32, 0.62)
  return {
    cows: !winter,
    eagles: !day ? 0 : thermals && fair ? 1 : wet ? 0 : 0.25,
    choughs: day && c.weather !== 'storm',
    hikers: !walking || wet || c.weather === 'fog' ? 0 : winter ? 0.15 : autumn ? 0.6 : 1,
    paragliders: !winter && thermals && c.weather === 'clear',
    staff: day,
  }
}
