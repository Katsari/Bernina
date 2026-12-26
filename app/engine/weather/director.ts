/**
 * No three.js and no DOM, so `npm run test:weather` runs simulated days in
 * Node. Every probability and hour below is invented from a description of an
 * Alpine summer, not from climate data.
 */
import type { Weather } from '../api/state'
import { DayClock, dialToHour } from './clock'

export const WEATHERS: readonly Weather[] = ['clear', 'fog', 'overcast', 'rain', 'snow', 'storm']

export interface WeatherParams {
  sun: number
  sky: number
  /** How thick the air reads, 1 clear to 2.9 snow: greys the haze and hides the stars. */
  fog: number
  grey: number
  greyLevel: number
  rain: number
  snow: number
  wind: number
  gust: number
  /** Lake wave amplitude, 1 calm to 3 storm. */
  waves: number
  wet: number
  cloud: number
  valley: number
  /** Divides the clear air's haze distances: 1 clear, about 2 in a storm. */
  hazeThickness: number
  /** Multiply the colour script's grade saturation and contrast. */
  gradeSaturation: number
  gradeContrast: number
  /** Stops added to the metered exposure. */
  exposureStops: number
}

// Each weather keeps its own identity, never a darker, greyer clear day. Under a closed deck the sun barely reaches the land, so overcast,
// rain and snow light is soft and shadowless and keeps its hues. Rain is darker and lower than overcast, with deeper wet colour. Fog is a
// layer in the valleys under clear, sunny air. A storm's sun is strong, but the deck's shadow takes it from the land except under its gaps.
// Snowfall veils the distance but keeps forest and rock dark against the snow.
export const WEATHER: Readonly<Record<Weather, Readonly<WeatherParams>>> = {
  clear: { sun: 1, sky: 1, fog: 1, grey: 0, greyLevel: 1, rain: 0, snow: 0, wind: 0.35, gust: 0, waves: 1, wet: 0, cloud: 0.22, valley: 0, hazeThickness: 1, gradeSaturation: 1, gradeContrast: 1, exposureStops: 0 },
  fog: { sun: 1, sky: 1, fog: 1, grey: 0.04, greyLevel: 1.05, rain: 0, snow: 0, wind: 0.12, gust: 0, waves: 1, wet: 0.2, cloud: 0.1, valley: 1, hazeThickness: 1, gradeSaturation: 1, gradeContrast: 1, exposureStops: 0 },
  overcast: { sun: 0.08, sky: 1.15, fog: 1.8, grey: 0.6, greyLevel: 0.95, rain: 0, snow: 0, wind: 0.45, gust: 0, waves: 1.3, wet: 0, cloud: 1, valley: 0, hazeThickness: 1.4, gradeSaturation: 1.08, gradeContrast: 0.95, exposureStops: 0 },
  rain: { sun: 0.05, sky: 0.9, fog: 2.4, grey: 0.82, greyLevel: 0.6, rain: 1, snow: 0, wind: 0.55, gust: 0, waves: 1.6, wet: 1, cloud: 1, valley: 0, hazeThickness: 1.8, gradeSaturation: 1.12, gradeContrast: 1.04, exposureStops: -0.2 },
  snow: { sun: 0.12, sky: 1.25, fog: 2.9, grey: 0.65, greyLevel: 1, rain: 0, snow: 1, wind: 0.3, gust: 0, waves: 1.2, wet: 0, cloud: 1, valley: 0, hazeThickness: 1.6, gradeSaturation: 1, gradeContrast: 1.04, exposureStops: 0.3 },
  storm: { sun: 0.4, sky: 0.8, fog: 2.8, grey: 0.92, greyLevel: 0.4, rain: 1.5, snow: 0, wind: 0.75, gust: 1, waves: 3, wet: 1, cloud: 1, valley: 0, hazeThickness: 2.1, gradeSaturation: 1.1, gradeContrast: 1.12, exposureStops: -0.2 },
}

const PARAM_KEYS = Object.keys(WEATHER.clear) as (keyof WeatherParams)[]

/** Real seconds a change takes. A smoothstep peaks at 1.5 times the average, so no number moves faster than its full change over 67 s. */
export const TRANSITION_S = 100
export const MANUAL_S = 4
export const JUMP_S = 8
/** Real seconds the snowline takes from the summer line to the snowfall line. */
export const SNOWLINE_S = 120

/** Chances per day. One day in 3.5 has an afternoon shower or storm. */
const SHOWER_CHANCE = 0.29
const STORM_SHARE = 0.55
const OVERCAST_CHANCE = 0.14
const FOG_CHANCE = 0.65
const COLD_CHANCE = 0.07
/** Share of days whose fair sky carries a few cirrus wisps; most clear days have none. */
const CIRRUS_CHANCE = 0.3
const STREAK_SHARE = 0.5
/**
 * Hours before a front arrives over which its cirrus thickens: the first
 * wisps half a day ahead, the most two hours ahead, then the grey lid hides them.
 */
const FRONT_LEAD_FIRST = 12
const FRONT_LEAD_MOST = 2
const CIRRUS_S = 60

export interface PlanStep {
  at: number
  weather: Weather
}

export interface DayPlan {
  steps: PlanStep[]
  showers: boolean
  cold: boolean
  cirrus: number
  streaks: number
}

export interface Cirrus {
  wisps: number
  streaks: number
}

/** mulberry32: a small seeded generator, 0 to 1. */
export function random(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function dateSeed(date: Date): number {
  return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate()
}

/** @returns Steps in time order, the first at 0 hours. Allocates; call once a day. */
export function planDay(seed: number, day: number): DayPlan {
  const r = random(Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) + Math.imul(day + 1, 0xc2b2ae35))
  const between = (a: number, b: number) => a + (b - a) * r()
  const cold = r() < COLD_CHANCE
  const overcast = r() < (cold ? 0.6 : OVERCAST_CHANCE)
  const fog = r() < (overcast ? 0.3 : FOG_CHANCE)
  const showers = r() < SHOWER_CHANCE
  const storm = r() < STORM_SHARE

  const steps: PlanStep[] = [{ at: 0, weather: 'clear' }]
  let clearFrom = 0
  if (fog) {
    steps.push({ at: between(2.5, 5), weather: 'fog' })
    clearFrom = between(9.75, 11.5)
    steps.push({ at: clearFrom, weather: 'clear' })
  }
  if (overcast) {
    const from = Math.max(clearFrom + 2, between(8, 11))
    let until = between(18.5, 21)
    steps.push({ at: from, weather: 'overcast' })
    if (cold || showers) {
      const start = between(13, 15.5)
      const end = start + between(2, 3.5)
      steps.push({ at: start, weather: cold ? 'snow' : 'rain' })
      steps.push({ at: end, weather: 'overcast' })
      until = Math.max(until, end + 2)
    }
    steps.push({ at: until, weather: 'clear' })
  } else if (showers) {
    const start = between(13.5, 16.5)
    steps.push({ at: start, weather: cold ? 'snow' : storm ? 'storm' : 'rain' })
    steps.push({ at: start + between(2, 3), weather: 'clear' })
  }
  steps.sort((a, b) => a.at - b.at)
  // A generator of its own, so the weather above keeps the draws it always had.
  const c = random(Math.imul(seed ^ 0x5bd1e995, 0x27d4eb2d) + Math.imul(day + 1, 0x165667b1))
  const fair = c() < CIRRUS_CHANCE
  const cirrus = fair ? 0.2 + 0.3 * c() : 0
  const streaks = fair && c() < STREAK_SHARE ? 0.4 + 0.6 * c() : 0
  return { steps, showers: showers && !overcast, cold, cirrus, streaks }
}

/** Afternoon showers are not fronts: they build from cumulus without cirrus ahead. @returns Infinity when no front is still to come. */
export function hoursToFront(today: DayPlan, tomorrow: DayPlan, hour: number): number {
  for (const step of today.steps) if (step.weather === 'overcast' && step.at > hour) return step.at - hour
  for (const step of tomorrow.steps) if (step.weather === 'overcast') return step.at + 24 - hour
  return Infinity
}

export function cirrusAt(today: DayPlan, tomorrow: DayPlan, hour: number, out: Cirrus = { wisps: 0, streaks: 0 }): Cirrus {
  const lead = hoursToFront(today, tomorrow, hour)
  const front = 1 - smooth((lead - FRONT_LEAD_MOST) / (FRONT_LEAD_FIRST - FRONT_LEAD_MOST))
  out.wisps = Math.max(today.cirrus, front)
  out.streaks = Math.max(today.streaks, 0.8 * front)
  return out
}

export function plannedAt(plan: DayPlan, hour: number): Weather {
  let weather = plan.steps[0]!.weather
  const steps = plan.steps
  for (let i = 0; i < steps.length; i++) if (steps[i]!.at <= hour) weather = steps[i]!.weather
  return weather
}

/**
 * Fair-weather cumulus added to the clear sky's cloud cover at `hour`: none
 * in the morning, building from 10:00 to a peak at 15:30, gone by 20:30.
 */
export function cumulus(hour: number, showers: boolean): number {
  const peak = showers ? 0.42 : 0.28
  if (hour < 10 || hour > 20.5) return 0
  if (hour < 15.5) return peak * smooth((hour - 10) / 5.5)
  return peak * (1 - smooth((hour - 15.5) / 5))
}

function approach(from: number, to: number, k: number): number {
  return Math.abs(to - from) < 1e-4 ? to : from + (to - from) * k
}

function smooth(t: number): number {
  const x = Math.min(Math.max(t, 0), 1)
  return x * x * (3 - 2 * x)
}

/**
 * Under a fair sky the valley wind is near calm in the morning and at night
 * and blows in the afternoon; grey weather keeps its wind all day.
 *
 * @param gustWave The storm gust envelope of the moment, 0 lull to 1 peak.
 */
export function windStrength(w: WeatherParams, hour: number, gustWave: number): number {
  const valley = 0.3 + 0.7 * smooth((hour - 9.5) / 4) * (1 - smooth((hour - 18) / 3))
  const daily = valley + (1 - valley) * Math.max(w.gust, w.grey)
  return Math.min(1, w.wind * daily + w.gust * 0.35 * gustWave)
}

export interface LiveReading {
  weather: Weather
  cloud: number
}

export interface LivingOptions {
  hour: number
  weather: Weather
  seed: number
  flowing: boolean
  changing: boolean
}

/** Allocates nothing per `update`, except once per game day for the new plan. */
export class LivingDay {
  readonly clock: DayClock
  readonly params: WeatherParams
  /** Snow on the ground, 0 summer to 1 the snowfall line. Moves over `SNOWLINE_S`. */
  snowCover: number
  target: Weather
  from: Weather
  changing: boolean
  live: LiveReading | null = null
  readonly cirrus: Cirrus = { wisps: 0, streaks: 0 }
  private readonly cirrusGoal: Cirrus = { wisps: 0, streaks: 0 }
  private plan: DayPlan
  private tomorrow: DayPlan
  private planDayIndex: number
  private readonly start: WeatherParams
  private readonly goal: WeatherParams
  private blendS = 0
  private blendLength = TRANSITION_S
  private readonly seed: number

  constructor(options: LivingOptions) {
    this.seed = options.seed
    this.clock = new DayClock(options.hour, options.flowing)
    this.changing = options.changing
    this.plan = planDay(this.seed, 0)
    this.tomorrow = planDay(this.seed, 1)
    this.planDayIndex = 0
    this.target = this.changing ? plannedAt(this.plan, this.clock.hour) : options.weather
    this.from = this.target
    this.params = { ...WEATHER[this.target] }
    this.start = { ...this.params }
    this.goal = { ...this.params }
    this.blendS = this.blendLength
    this.fillGoal()
    Object.assign(this.params, this.goal)
    this.snowCover = this.target === 'snow' ? 1 : 0
    this.fillCirrus(Infinity)
  }

  get dial(): number {
    return this.clock.dial
  }

  get shown(): Weather {
    return this.blendS < this.blendLength * 0.5 ? this.from : this.target
  }

  get progress(): number {
    return Math.min(this.blendS / this.blendLength, 1)
  }

  /** @returns True when any weather number or the clock moved. */
  update(dt: number): boolean {
    const ticked = this.clock.advance(dt)
    if (this.clock.day !== this.planDayIndex) {
      this.planDayIndex = this.clock.day
      this.plan = this.tomorrow
      this.tomorrow = planDay(this.seed, this.planDayIndex + 1)
    }
    if (this.live) this.retarget(this.live.weather, TRANSITION_S)
    else if (this.changing) this.retarget(plannedAt(this.plan, this.clock.hour), TRANSITION_S)
    this.fillGoal()

    let moved = ticked
    this.blendS = Math.min(this.blendS + Math.max(dt, 0), this.blendLength)
    const s = smooth(this.blendS / this.blendLength)
    for (let i = 0; i < PARAM_KEYS.length; i++) {
      const key = PARAM_KEYS[i]!
      const value = this.start[key] + (this.goal[key] - this.start[key]) * s
      if (value !== this.params[key]) {
        this.params[key] = value
        moved = true
      }
    }
    if (this.fillCirrus(dt)) moved = true
    const snowGoal = this.target === 'snow' ? 1 : 0
    if (this.snowCover !== snowGoal) {
      const step = Math.max(dt, 0) / SNOWLINE_S
      this.snowCover = Math.abs(snowGoal - this.snowCover) <= step ? snowGoal : this.snowCover + Math.sign(snowGoal - this.snowCover) * step
      moved = true
    }
    return moved
  }

  pin(weather: Weather): void {
    this.changing = false
    this.live = null
    this.retarget(weather, MANUAL_S, true)
  }

  setChanging(on: boolean): void {
    this.changing = on
  }

  setDial(dial: number): void {
    this.clock.set(dialToHour(dial))
    if (this.changing && !this.live) this.retarget(plannedAt(this.plan, this.clock.hour), JUMP_S)
    this.fillCirrus(Infinity)
  }

  setHour(hour: number): void {
    this.clock.set(hour)
  }

  get today(): DayPlan {
    return this.plan
  }

  /** A pinned or live weather keeps the day's fair-weather wisps, since no front is coming. */
  private fillCirrus(dt: number): boolean {
    const goal = this.cirrusGoal
    if (this.changing && !this.live) cirrusAt(this.plan, this.tomorrow, this.clock.hour, goal)
    else {
      goal.wisps = this.plan.cirrus
      goal.streaks = this.plan.streaks
    }
    const now = this.cirrus
    if (now.wisps === goal.wisps && now.streaks === goal.streaks) return false
    const k = Math.min(Math.max(dt, 0) / CIRRUS_S, 1)
    now.wisps = approach(now.wisps, goal.wisps, k)
    now.streaks = approach(now.streaks, goal.streaks, k)
    return true
  }

  private retarget(weather: Weather, seconds: number, force = false): void {
    if (weather === this.target && !force) return
    if (weather !== this.target) {
      this.from = this.shown
      this.target = weather
    }
    Object.assign(this.start, this.params)
    this.blendS = 0
    this.blendLength = seconds
  }

  private fillGoal(): void {
    const base = WEATHER[this.target]
    for (let i = 0; i < PARAM_KEYS.length; i++) this.goal[PARAM_KEYS[i]!] = base[PARAM_KEYS[i]!]
    if (this.live) {
      if (this.target === 'clear' || this.target === 'fog') this.goal.cloud = this.live.cloud
      else this.goal.cloud = Math.max(base.cloud, this.live.cloud)
    } else if (this.target === 'clear' && (this.changing || this.clock.flowing)) {
      this.goal.cloud = base.cloud + cumulus(this.clock.hour, this.plan.showers)
    }
  }
}
