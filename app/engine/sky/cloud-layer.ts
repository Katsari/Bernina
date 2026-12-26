/**
 * What the weather makes of the cloud layer: how much of the sky it covers,
 * where its bases and tops are, whether it heaps into cumulus, spreads into a
 * grey deck or towers into storm cells. The drift is the wind's
 * (`weather/wind.ts`). No three.js, so
 * `npm run test:clouds` checks it in Node; the weather system writes the
 * result into the frame uniforms and the clouds pass draws it.
 *
 * Heights are invented from descriptions of the Alpine summer, not measured:
 * fair-weather cumulus bases near 3,650 m over the Engadin, low enough
 * that the Bernina summits reach into them, grey decks low
 * enough to hide the high peaks, storm cells topping out near 9,000 m.
 */

export interface CloudLayerParams {
  /** Share of the sky the layer covers, 0 none to 1 closed. */
  coverage: number
  /** World Y of the cloud bases and of the highest tops, metres. */
  baseY: number
  topY: number
  /** Extinction inside a cloud at full density, per metre. */
  extinction: number
  /** 0 heaped cumulus to 1 a flat, even deck. */
  stratus: number
  /** 0 to 1: towering cells with spreading tops. */
  towers: number
  /** 0 bright white to 1 the dark grey of a rain deck: how little light gets through to the bases. */
  gloom: number
}

/** The weather's cloud values that shape the layer, as the living day blends them. */
export interface CloudWeather {
  /** 0.22 clear, 1 overcast and every wet weather. */
  cloud: number
  /** 1 in rain, 1.5 in a storm. */
  rain: number
  /** 1 in snow. */
  snow: number
  /** 1 in a storm. */
  gust: number
  /** 0 clear to about 0.9 in a storm. */
  grey: number
}

/** Cloud cover under which the sky is empty. */
const EMPTY_BELOW = 0.04
/** Coverage of the clear sky's fair-weather cumulus, and of a closed deck. */
const FAIR_COVERAGE = 0.24
const FULL_COVERAGE = 1
/** Metres above sea level. */
const FAIR_BASE = 3650
const FAIR_DEPTH = 1600
const DECK_BASE = 3000
const DECK_DEPTH = 1700
const RAIN_BASE = 2750
const STORM_BASE = 2900
const STORM_TOP = 9000
/** Extinction per metre: fair cumulus let light a few hundred metres in; rain decks far less. */
const FAIR_EXTINCTION = 0.02
const WET_EXTINCTION = 0.045
/** Share of the fair-weather cumulus kept at night, when the day's warmth that builds them is gone. */
const NIGHT_FAIR = 0.55
/** Share of a grey deck's gloom that falling snow takes away. */
const SNOW_GLOOM_CUT = 0.6

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t

/**
 * The layer for a weather, blended as the weather blends.
 * @param day 1 by day to 0 at night.
 * @param elevationOffset Metres above sea level at world Y 0.
 */
export function cloudLayerFor(weather: CloudWeather, day: number, elevationOffset: number, out: CloudLayerParams = emptyLayer()): CloudLayerParams {
  const cover = weather.cloud
  // From clear (0.22) up to a closed sky (1); fog days (0.1) keep only a few.
  const fair = smoothstep(EMPTY_BELOW, 0.22, cover)
  const closing = smoothstep(0.3, 1, cover)
  const wet = Math.min(weather.rain, 1)
  const towers = weather.gust
  const nightKeep = mix(1, NIGHT_FAIR, (1 - day) * (1 - closing))
  out.coverage = mix(FAIR_COVERAGE * fair, FULL_COVERAGE, closing) * nightKeep
  // A closed sky is a deck; a storm breaks it into towers again.
  out.stratus = smoothstep(0.55, 0.95, cover) * (1 - towers)
  out.towers = towers
  const deckBase = mix(DECK_BASE, RAIN_BASE, wet)
  const base = mix(mix(FAIR_BASE, deckBase, closing), STORM_BASE, towers)
  const depth = mix(mix(FAIR_DEPTH, DECK_DEPTH, closing), STORM_TOP - STORM_BASE, towers)
  out.baseY = base - elevationOffset
  out.topY = base + depth - elevationOffset
  out.extinction = mix(FAIR_EXTINCTION, WET_EXTINCTION, Math.max(wet, weather.grey * closing))
  // A snow deck is thinner and paler than a rain deck: painted snow skies stay light.
  const snowLight = 1 - SNOW_GLOOM_CUT * Math.min(weather.snow, 1)
  out.gloom = Math.min(1, weather.grey * closing * 0.9 * snowLight + wet * 0.1)
  return out
}

export function emptyLayer(): CloudLayerParams {
  return { coverage: 0, baseY: 0, topY: 1, extinction: FAIR_EXTINCTION, stratus: 0, towers: 0, gloom: 0 }
}

/** Metres across one tile of each noise the clouds read: coverage, shape and edge detail. Each divides `DRIFT_WRAP` (`weather/wind.ts`), so the wrap never shows. */
export const CLOUD_TILES = { coverage: 20_480, shape: 5_120, detail: 1_280 } as const
