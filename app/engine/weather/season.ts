/** No three.js scene and no DOM, so `npm run test:weather` checks the seasons in Node. */
import type { Season } from '../api/state'
import { AIR_LOOK } from '../painterly/look/air'

/**
 * Snowline in winter, in metres above sea level: under Tirano (430 m), the
 * lowest ground in the box, so snow lies down to every valley floor.
 * Invented, for the look the season asks for; a real winter in Tirano is
 * often green.
 */
export const WINTER_SNOWLINE = 300

export interface SeasonLook {
  /** 0 to 1: larches gold and orange, meadows straw. */
  autumn: number
  /** 0 to 1: larches bare. The snow itself comes from the snowline. */
  winter: number
  grass: boolean
  flowers: boolean
  frozen: boolean
  /** Snow on the ballast, walls and viaducts of the line, 0 to 1. */
  trackSnow: number
  /**
   * Snow on the trees' upward faces, 0 to 1, at least. Short of full, so a
   * winter forest stays dark green under white instead of turning pale;
   * a snowfall still whitens it all the way.
   */
  treeSnow: number
  cows: boolean
}

const LOOKS: Record<Season, SeasonLook> = {
  summer: { autumn: 0, winter: 0, grass: true, flowers: true, frozen: false, trackSnow: 0, treeSnow: 0, cows: true },
  autumn: { autumn: 1, winter: 0, grass: true, flowers: false, frozen: false, trackSnow: 0, treeSnow: 0, cows: true },
  winter: { autumn: 0, winter: 1, grass: false, flowers: false, frozen: true, trackSnow: 1, treeSnow: 0.3, cows: false },
}

export function seasonLook(season: Season): SeasonLook {
  return LOOKS[season]
}

export function seasonSnowline(season: Season, weatherSnowline: number): number {
  return season === 'winter' ? Math.min(weatherSnowline, WINTER_SNOWLINE) : weatherSnowline
}

/** 0 to 1: the thin mist on the valley floors at clock `hour` in clear air, in any season; grey weather brings its own. */
export function morningMist(hour: number, grey: number): number {
  const fog = AIR_LOOK.valleyFog
  if (hour <= fog.mistFrom || hour >= fog.mistTo) return 0
  const rise = hour < fog.mistPeak ? (hour - fog.mistFrom) / (fog.mistPeak - fog.mistFrom) : (fog.mistTo - hour) / (fog.mistTo - fog.mistPeak)
  return fog.morningMist * rise * rise * (3 - 2 * rise) * (1 - Math.min(Math.max(grey, 0), 1))
}

/**
 * Valley fog of a cold, clear morning, 0 to 1: autumn and winter nights
 * fill the valleys with fog that burns off by mid-morning. Grey weather
 * mixes the air, so none forms under it.
 * @param hour Clock hour, summer time.
 * @param grey 0 clear to 1 the greyest weather.
 */
export function coldMorningFog(look: SeasonLook, hour: number, grey: number): number {
  const fog = AIR_LOOK.valleyFog
  const cold = Math.max(look.autumn, look.winter)
  if (cold <= 0 || hour <= fog.coldFrom || hour >= fog.coldTo) return 0
  const rise = hour < fog.coldPeak ? (hour - fog.coldFrom) / (fog.coldPeak - fog.coldFrom) : (fog.coldTo - hour) / (fog.coldTo - fog.coldPeak)
  const shape = rise * rise * (3 - 2 * rise)
  return fog.coldMorning * cold * shape * (1 - Math.min(Math.max(grey, 0), 1))
}
