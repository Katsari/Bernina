/**
 * Upper Engadine summer rain is mostly short showers and afternoon storms, so
 * the streaks near the camera stay a light veil and a storm reads at a
 * distance, as curtains. No three.js: `npm run test:weather` holds the screen
 * cover under fixed limits.
 */

export type RainStreakLayer = 'near' | 'mid'

export interface RainLayerSpec {
  /** Instances at a storm's peak on desktop high. Every fourth near instance is a splash. */
  count: number
  radius: number
  mobileRadius: number
  /** Where the layer starts to show, in metres. The near plane is 2 m out. */
  inner: number
  opacity: number
  bright: number
  /** Streak width in metres at `seed.w` 0 and 1: near drops are drawn a touch larger and softer. */
  width: [number, number]
}

export const RAIN_LAYERS: Record<RainStreakLayer, RainLayerSpec> = {
  near: { count: 2600, radius: 12, mobileRadius: 9, inner: 2.4, opacity: 0.36, bright: 1.7, width: [0.007, 0.012] },
  mid: { count: 5200, radius: 45, mobileRadius: 28, inner: 9, opacity: 0.23, bright: 1.45, width: [0.004, 0.007] },
}

/** Distant rain curtains, one instanced draw call: at a storm's peak, and in a shower. */
export const CURTAIN_COUNT = 14
export const CURTAIN_COUNT_MOBILE = 8
export const CURTAINS_IN_SHOWER = 4
/** Curtains stand this far from the camera, in metres: past the streaks, inside the fog. */
export const CURTAIN_NEAR = 1600
export const CURTAIN_FAR = 6500
/** Seconds a curtain lives, least and most, fading in and out over `CURTAIN_FADE`. */
export const CURTAIN_LIFE: [number, number] = [55, 120]
export const CURTAIN_FADE = 14

/**
 * Terminal speed of an average raindrop, in m/s. Drops of 1 to 3 mm fall at
 * about 4 to 8 m/s, larger ones up to 9 m/s (Gunn and Kinzer 1949); each drop
 * varies from 0.8 to 1.15 times this.
 */
export const RAIN_SPEED = 8
/** Shutter time a streak spans, in seconds: a film camera at 1/30 s. */
export const RAIN_EXPOSURE = 1 / 30

/** Share of the storm's peak drops a shower shows at its fullest, and at its thinnest. */
const SHOWER_PEAK = 0.4
const SHOWER_LOW = 0.16
/** Share of the storm's peak drops in the lull between two gusts. */
const STORM_LULL = 0.3
export const RANK_BAND = 0.06

/** Two waves of about 70 s and 29 s, so the pulse never repeats in a way anyone notices. */
export function showerPulse(seconds: number): number {
  const a = Math.sin((seconds * 2 * Math.PI) / 71)
  const b = Math.sin((seconds * 2 * Math.PI) / 29 + 1.3)
  const w = 0.5 + 0.5 * (0.65 * a + 0.35 * b)
  // Smoothed so the thick and thin spells last longer than the turns between them.
  return w * w * (3 - 2 * w)
}

/** @param rain 0 to 1.5: 1 is rain, 1.5 a storm. @param seconds Any running clock, for the shower pulse. */
export function rainDensity(rain: number, gust: number, seconds: number): number {
  if (rain <= 0) return 0
  const shower = Math.min(rain, 1) * (SHOWER_LOW + (SHOWER_PEAK - SHOWER_LOW) * showerPulse(seconds))
  const storm = stormShare(rain)
  const burst = STORM_LULL + (1 - STORM_LULL) * Math.min(Math.max(gust, 0), 1)
  return shower + (burst - shower) * storm
}

/** How far the rain is from plain rain toward a storm, 0 to 1. */
export function stormShare(rain: number): number {
  return Math.min(Math.max((rain - 1) / 0.5, 0), 1)
}

export function curtainsWanted(rain: number, count: number): number {
  if (rain <= 0.05) return 0
  const shower = Math.min(CURTAINS_IN_SHOWER, count) * Math.min(rain, 1)
  return Math.round(shower + (count - shower) * stormShare(rain))
}

export const CURTAIN_OPACITY_SHOWER = 0.35
export const CURTAIN_OPACITY_STORM = 0.55

export function curtainOpacity(rain: number): number {
  return CURTAIN_OPACITY_SHOWER + (CURTAIN_OPACITY_STORM - CURTAIN_OPACITY_SHOWER) * stormShare(rain)
}

/**
 * A curtain's colour over the haze behind it: a small step darker, more in
 * a storm, so it reads as a veil of rain against the sky and never as a bar.
 */
export const CURTAIN_SHADE_SHOWER = 0.82
export const CURTAIN_SHADE_STORM = 0.76

export function curtainShade(rain: number): number {
  return CURTAIN_SHADE_SHOWER + (CURTAIN_SHADE_STORM - CURTAIN_SHADE_SHOWER) * stormShare(rain)
}

/** The most a curtain's top leans downwind of its foot, as a slope: about 15 degrees. */
export const CURTAIN_MOST_LEAN = 0.27
/** Metres the foot sinks below the ground, so its fade meets the valley floor and not a cut. */
export const CURTAIN_FOOT_SINK = 120

/**
 * World Y where rain leaves the cloud: the grey deck's base when there is a
 * deck, else the cloud layer's base. @param deckCover 0 when no deck shows.
 */
export function curtainTop(cloudBaseY: number, deckCover: number, deckBaseY: number): number {
  return deckCover > 0 ? Math.min(cloudBaseY, deckBaseY) : cloudBaseY
}

/** One curtain: foot centre, foot height (world Y), width in metres, life in seconds. Its top is `curtainTop`. */
export interface CurtainPlace {
  x: number
  z: number
  foot: number
  width: number
  life: number
}

/**
 * Most curtains stand in the half of the world the camera faces; of four
 * candidates the lowest ground wins, so showers hang over the valleys.
 */
export function placeCurtain(
  random: () => number,
  eyeX: number,
  eyeZ: number,
  forwardX: number,
  forwardZ: number,
  groundAt: (x: number, z: number) => number,
  out: CurtainPlace,
): CurtainPlace {
  const heading = Math.atan2(forwardZ, forwardX)
  const ahead = random() < 0.65
  let best = Infinity
  for (let k = 0; k < 4; k++) {
    const angle = ahead ? heading + (random() - 0.5) * 2.6 : random() * 2 * Math.PI
    const d = CURTAIN_NEAR + (CURTAIN_FAR - CURTAIN_NEAR) * Math.pow(random(), 0.8)
    const x = eyeX + Math.cos(angle) * d
    const z = eyeZ + Math.sin(angle) * d
    const ground = groundAt(x, z)
    if (ground < best) {
      best = ground
      out.x = x
      out.z = z
    }
  }
  out.foot = best - CURTAIN_FOOT_SINK
  out.width = 700 + 1100 * random()
  out.life = CURTAIN_LIFE[0] + (CURTAIN_LIFE[1] - CURTAIN_LIFE[0]) * random()
  return out
}

/**
 * A curtain's alpha at opacity 1, the same as its fragment shader. Densest
 * under the cloud base, fading toward the ground and to both sides, with
 * broad soft streaks and no hard edge anywhere.
 * @param u Across the card, 0 to 1. @param v Foot 0 to top 1. @param seed 0 to 1. @param seconds Curtain clock.
 */
export function curtainProfile(u: number, v: number, seed: number, seconds: number): number {
  const s = seed * 40
  const edge = 0.06 * Math.sin(v * 3 + s) + 0.03 * Math.sin(v * 7 + s * 1.7)
  const body = smoothstep(0, 0.42, u + edge) * (1 - smoothstep(0.58, 1, u - edge))
  const foot = smoothstep(0, 0.6, v)
  const top = 1 - smoothstep(0.96, 1, v)
  const streaks = 0.82 + 0.18 * Math.sin(u * 11 + s + v * 2.5) * Math.sin(u * 4.3 - s * 0.6)
  const spells = 0.85 + 0.15 * Math.sin(v * 4 + seconds * 0.35 + s * 0.3)
  return body * foot * top * streaks * spells
}

/** Mean of `curtainProfile` over the card, averaged over seeds and time. */
export function curtainProfileMean(): number {
  const n = 48
  let sum = 0
  for (let k = 0; k < 8; k++) {
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) sum += curtainProfile((i + 0.5) / n, (j + 0.5) / n, k / 8 + 0.03, k * 9.1)
    }
  }
  return sum / (8 * n * n)
}

/**
 * Mean darkening the curtains add over the screen, as a share of the sky's
 * brightness, for a camera 300 m over flat ground looking level, 60 degree
 * field, 16:9, under a cloud base `baseAbove` metres over the ground.
 */
export function estimateCurtainView(rain: number, fogDensity: number, count = CURTAIN_COUNT, trials = 40, baseAbove = 1500): number {
  const tanHalf = Math.tan(Math.PI / 6)
  const aspect = 16 / 9
  const eyeHeight = 300
  const profile = curtainProfileMean()
  const wanted = curtainsWanted(rain, count)
  let s = 0x51ed27
  const random = () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
  const place: CurtainPlace = { x: 0, z: 0, foot: 0, width: 0, life: 0 }
  let total = 0
  for (let t = 0; t < trials; t++) {
    let cover = 0
    for (let i = 0; i < wanted; i++) {
      placeCurtain(random, 0, 0, 0, -1, () => 0, place)
      const depth = -place.z
      if (depth <= 0) continue
      const d = Math.hypot(place.x, place.z)
      const halfW = depth * tanHalf * aspect
      const halfH = depth * tanHalf
      const left = Math.max(place.x - place.width / 2, -halfW)
      const right = Math.min(place.x + place.width / 2, halfW)
      if (right <= left) continue
      const bottom = Math.max(place.foot - eyeHeight, -halfH)
      const top = Math.min(baseAbove - eyeHeight, halfH)
      if (top <= bottom) continue
      const fog = 1 - Math.exp(-fogDensity * fogDensity * d * d)
      const step = curtainOpacity(rain) * (1 - curtainShade(rain))
      cover += ((right - left) / (2 * halfW)) * ((top - bottom) / (2 * halfH)) * profile * step * (1 - 0.5 * fog)
    }
    total += cover
  }
  return total / trials
}

/** A deterministic unit-cube scatter, so every visit shows the same field. */
export function seeds(count: number, salt: number, stride = 3): Float32Array {
  const out = new Float32Array(count * stride)
  let s = 0x2545f491 ^ salt
  for (let k = 0; k < out.length; k++) {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    out[k] = (s >>> 0) / 4294967296
  }
  return out
}

export const RAIN_SEED_SALT: Record<RainStreakLayer, number> = { near: 3, mid: 4 }

export interface RainView {
  /** Streaks on screen that a viewer can see, per million pixels. */
  streaksPerMegapixel: number
  coverage: number
  /** The same, in the busiest tenth of the screen by rows and columns. */
  peakCoverage: number
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/**
 * Replays the rain shaders on the CPU for a still camera at 1920 by 1080, 60
 * degree field, looking along -Z with the wind across the view. Splashes are
 * left out.
 */
export function estimateRainView(density: number, wind: number, mobile = false, phoneShare = 0.6): RainView {
  const width = 1920
  const height = 1080
  const tanHalf = Math.tan(Math.PI / 6)
  const pixel = (2 * tanHalf) / height
  const aspect = width / height
  const grid = 10
  const cells = new Float64Array(grid * grid)
  let streaks = 0
  let covered = 0
  for (const layer of ['near', 'mid'] as RainStreakLayer[]) {
    const spec = RAIN_LAYERS[layer]
    const radius = mobile ? spec.mobileRadius : spec.radius
    const max = Math.max(1, Math.round(spec.count * (mobile ? phoneShare : 1)))
    const seed = seeds(max, RAIN_SEED_SALT[layer], 4)
    const side = 2 * radius
    for (let i = 0; i < max; i++) {
      if (layer === 'near' && i % 4 === 3) continue
      const rank = i / max
      const shown = 1 - smoothstep(density - RANK_BAND, density, rank)
      if (shown <= 0) continue
      const x = (seed[i * 4]! - 0.5) * side
      const y = (seed[i * 4 + 1]! - 0.5) * side
      const z = (seed[i * 4 + 2]! - 0.5) * side
      const w = seed[i * 4 + 3]!
      if (z >= -0.1) continue
      const dist = Math.hypot(x, y, z)
      let fade = (1 - smoothstep(radius * 0.6, radius, dist)) * smoothstep(spec.inner, spec.inner * 1.5, dist)
      if (fade <= 0) continue
      const depth = -z
      const sx = x / (depth * tanHalf * aspect)
      const sy = y / (depth * tanHalf)
      if (Math.abs(sx) > 1 || Math.abs(sy) > 1) continue
      const speed = RAIN_SPEED * (0.8 + 0.35 * w)
      const rel = Math.hypot(wind, speed)
      const streak = Math.min(Math.max(rel * RAIN_EXPOSURE, 0.12), 6)
      const real = spec.width[0] + (spec.width[1] - spec.width[0]) * w
      const pixelWide = dist * pixel * 1.1
      fade *= Math.min(Math.max((real / pixelWide) * 2.5 + 0.35, 0), 1)
      // The streak lies across the view: wind blows across, the drop falls down.
      const lengthPx = streak / (depth * pixel)
      const widthPx = Math.max(real, pixelWide) / (depth * pixel)
      // Mean of the streak's profile over its quad: along times across.
      const alpha = spec.opacity * fade * shown * 0.6 * 0.7
      if (alpha * Math.min(widthPx, 3) >= 0.02) streaks++
      const area = lengthPx * widthPx * alpha
      covered += area
      const col = Math.min(grid - 1, Math.floor(((sx + 1) / 2) * grid))
      const row = Math.min(grid - 1, Math.floor(((sy + 1) / 2) * grid))
      cells[row * grid + col]! += area
    }
  }
  const cellArea = (width * height) / (grid * grid)
  const sorted = Array.from(cells).sort((a, b) => b - a)
  const top = sorted.slice(0, grid * grid / 10).reduce((s, v) => s + v, 0) / (cellArea * grid * grid / 10)
  return {
    streaksPerMegapixel: streaks / ((width * height) / 1e6),
    coverage: covered / (width * height),
    peakCoverage: top,
  }
}
