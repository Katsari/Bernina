/**
 * The gouache colour rules, as numbers: what each kind of surface may look
 * like on screen after the grade, in OKLab (L lightness 0 to 1, C chroma,
 * h hue in degrees). Measured on the three approved target paintings
 * (village at noon, glacier valley at golden hour, the train in snow) and
 * given a margin, so the game can be checked against them.
 *
 * Owned by the coordinator; the frame, surfaces and air workers read it.
 * Pure data, tested in Node (`scripts/tests/painterly-palette.test.ts`).
 */

/** A range a surface's on-screen colour should fall in. Hue ranges may wrap past 360. */
export interface ColourRule {
  /** Lightness, darkest and brightest. */
  L: readonly [number, number]
  /** Chroma, least and most. */
  C: readonly [number, number]
  /** Hue, from and to, degrees, going up; `to` may be over 360 to wrap. */
  h: readonly [number, number]
  /** Which target painting it was measured on, and how. */
  source: string
}

/** The one colour allowed to be the most saturated in any frame: the train. */
export const TRAIN_RED: ColourRule = { L: [0.4, 0.55], C: [0.125, 0.15], h: [18, 36], source: 'target 3, red pixels of the train, mean L 0.46 C 0.133 h 24' }

/** Nothing but the train may be more saturated than this. */
export const CHROMA_CEILING = 0.12

/** No shadow goes darker than this: gouache shadows are coloured, never black. */
export const DARKEST = 0.28

/** Shadows on snow, ground and clouds turn cool: hue toward blue-violet. */
export const SHADOW_HUE: readonly [number, number] = [240, 320]

/** Day surfaces, measured on target 1 (noon) unless the source says otherwise. */
export const SURFACES = {
  skyZenith: { L: [0.78, 0.88], C: [0.03, 0.07], h: [215, 240], source: 'target 1, L 0.83 C 0.049 h 226' },
  skyHorizon: { L: [0.62, 0.92], C: [0.01, 0.06], h: [220, 250], source: 'target 1 0.67/0.050/233, target 3 haze 0.88/0.019/246' },
  farRidge: { L: [0.68, 0.88], C: [0.02, 0.05], h: [210, 255], source: 'target 1 0.72/0.035/219, target 3 0.85/0.028/248' },
  snowLit: { L: [0.84, 0.98], C: [0, 0.02], h: [0, 360], source: 'target 1 0.84/0.009, target 3 0.97/0.002' },
  snowShade: { L: [0.78, 0.88], C: [0.025, 0.05], h: [250, 285], source: 'target 3, L 0.83 C 0.035 h 266' },
  glacierIce: { L: [0.72, 0.85], C: [0.03, 0.08], h: [185, 210], source: 'target 2, L 0.81 C 0.031 h 199; may go more cyan' },
  meadowLit: { L: [0.58, 0.7], C: [0.08, 0.115], h: [112, 130], source: 'target 1, L 0.64 C 0.103 h 121' },
  meadowShade: { L: [0.42, 0.52], C: [0.05, 0.085], h: [128, 145], source: 'target 1, L 0.46 C 0.073 h 135' },
  forestLit: { L: [0.42, 0.52], C: [0.045, 0.075], h: [126, 145], source: 'target 1, L 0.46 C 0.063 h 136' },
  forestShade: { L: [0.3, 0.46], C: [0.025, 0.055], h: [140, 160], source: 'target 1 0.45/0.047/152, target 2 0.31/0.027/147' },
  rock: { L: [0.58, 0.72], C: [0.01, 0.03], h: [100, 215], source: 'target 3, L 0.69 C 0.018 h 106; grey with warm lichen' },
  roofSlate: { L: [0.6, 0.72], C: [0.01, 0.03], h: [100, 130], source: 'target 1, L 0.68 C 0.017 h 116' },
  roofTerracotta: { L: [0.55, 0.66], C: [0.06, 0.09], h: [45, 60], source: 'target 1, L 0.61 C 0.074 h 53' },
  wallPlaster: { L: [0.72, 0.84], C: [0.03, 0.065], h: [80, 95], source: 'target 1, L 0.77 C 0.057 h 89' },
  river: { L: [0.4, 0.52], C: [0.03, 0.05], h: [205, 225], source: 'target 3, dark teal, L 0.47 C 0.036 h 216' },
  road: { L: [0.45, 0.62], C: [0.01, 0.025], h: [230, 255], source: 'target 3 hue (h 242), darkened below L 0.65' },
} as const satisfies Record<string, ColourRule>

/** Golden hour, measured on target 2: warm lit sides, lavender and blue shadows. */
export const GOLDEN = {
  alpenglow: { L: [0.76, 0.86], C: [0.06, 0.09], h: [28, 45], source: 'target 2, sunlit snow on the peaks, L 0.81 C 0.071 h 35' },
  sunlitSnow: { L: [0.82, 0.9], C: [0.015, 0.035], h: [30, 50], source: 'target 2, L 0.85 C 0.025 h 39' },
  cloudLit: { L: [0.8, 0.9], C: [0.04, 0.07], h: [45, 62], source: 'target 2, peach tops, L 0.85 C 0.056 h 53' },
  cloudShade: { L: [0.7, 0.8], C: [0.03, 0.055], h: [295, 320], source: 'target 2, lavender undersides, L 0.75 C 0.042 h 309' },
  skyUpper: { L: [0.78, 0.86], C: [0.02, 0.04], h: [265, 285], source: 'target 2, L 0.83 C 0.030 h 274' },
  skyHorizon: { L: [0.86, 0.94], C: [0.015, 0.035], h: [35, 55], source: 'target 2, L 0.90 C 0.022 h 43' },
  valleyShade: { L: [0.5, 0.62], C: [0.035, 0.06], h: [245, 265], source: 'target 2, the valley floor in shadow, L 0.57 C 0.047 h 257' },
  meadowLit: { L: [0.46, 0.56], C: [0.035, 0.06], h: [105, 125], source: 'target 2, L 0.51 C 0.048 h 115' },
  forestShade: { L: [0.28, 0.34], C: [0.02, 0.035], h: [140, 155], source: 'target 2, L 0.31 C 0.027 h 147' },
} as const satisfies Record<string, ColourRule>

/**
 * Distance, as a painter layers ridges: from a near forest to a far ridge on
 * target 1, lightness rises about 0.26, chroma falls about 0.03, and hue turns
 * toward the sky's. Each nearer-to-farther layer moves this share of the way.
 */
export const AERIAL = {
  /** Lightness gained from the nearest slope to the farthest ridge. */
  lift: 0.26,
  /** Chroma lost over the same span. */
  fade: 0.03,
  /** Hue of the far ridge the colours turn toward, degrees. */
  towardHue: 225,
} as const

/** The colour of a light as a painter's swatch: scaled until its brightest channel is 1, then in OKLab. Only chroma and hue matter. */
export interface LightRule {
  C: readonly [number, number]
  h: readonly [number, number]
}

/** On-screen targets for one key of the colour script, after the grade. */
export interface KeyTargets {
  skyZenith: ColourRule
  skyHorizon: ColourRule
  /** The key light: the sun, or the moon at night. */
  sun: LightRule
  /** The light in shade, from the sky. */
  shadow: LightRule
  /** Ridges in the near (1 to 3 km), middle (3 to 8 km) and far (past 8 km) layers. */
  haze: { near: ColourRule; mid: ColourRule; far: ColourRule }
  meadowLit: ColourRule
  meadowShade: ColourRule
  forest: ColourRule
  rock: ColourRule
  snowLit: ColourRule
  snowShade: ColourRule
  lake: ColourRule
}

type Range = readonly [number, number]
function rule(L: Range, C: Range, h: Range, source: string): ColourRule {
  return { L, C, h, source }
}

/** Darkest any land may go at blue hour and night, so the valleys still read by moon and sky. */
export const NIGHT_DARKEST = 0.14

/**
 * On-screen OKLab targets for the eight time-of-day keys. Saturation stays
 * under `CHROMA_CEILING` so sunlit meadow stays yellow-green, never emerald.
 */
export const KEY_TARGETS: Readonly<Record<string, KeyTargets>> = {
  dawn: {
    skyZenith: rule([0.6, 0.82], [0.03, 0.08], [250, 300], 'cool lilac-blue overhead, as pale as the painted sky is'),
    skyHorizon: rule([0.76, 0.9], [0.03, 0.08], [25, 80], 'pale peach over the eastern ridges'),
    sun: { C: [0.03, 0.1], h: [40, 80] },
    shadow: { C: [0.02, 0.07], h: [265, 315] },
    haze: {
      near: rule([0.4, 0.56], [0.02, 0.06], [150, 300], 'valley in shade, mist lying on the floor'),
      mid: rule([0.52, 0.68], [0.015, 0.05], [240, 310], 'lilac layers'),
      far: rule([0.62, 0.8], [0.01, 0.045], [250, 330], 'far ridges near the horizon lilac'),
    },
    meadowLit: rule([0.5, 0.64], [0.05, 0.09], [100, 125], 'first light on the upper slopes, pale gold-green'),
    meadowShade: rule([0.36, 0.5], [0.025, 0.06], [145, 195], 'cool mint shade'),
    forest: rule([0.28, 0.4], [0.015, 0.045], [150, 220], 'dark cool masses'),
    rock: rule([0.46, 0.62], [0.01, 0.04], [250, 320], 'lilac rock in shade'),
    snowLit: rule([0.82, 0.94], [0.03, 0.07], [45, 85], 'pale gold on the high peaks only'),
    snowShade: rule([0.66, 0.8], [0.03, 0.06], [265, 305], 'lilac snow in shade'),
    lake: rule([0.42, 0.6], [0.015, 0.05], [240, 320], 'lilac sky in still water'),
  },
  morning: {
    skyZenith: rule([0.58, 0.82], [0.05, 0.115], [236, 260], 'clear deep blue after the night'),
    skyHorizon: rule([0.8, 0.9], [0.02, 0.05], [220, 245], 'pale clean blue'),
    sun: { C: [0.01, 0.045], h: [65, 100] },
    shadow: { C: [0.03, 0.075], h: [240, 275] },
    haze: {
      near: rule([0.45, 0.58], [0.03, 0.07], [140, 200], 'near slopes, long cool shadows'),
      mid: rule([0.58, 0.7], [0.02, 0.05], [200, 245], 'haze lifting off the valleys'),
      far: rule([0.7, 0.84], [0.015, 0.045], [225, 255], 'far ridges clearly blue'),
    },
    meadowLit: rule([0.62, 0.74], [0.08, 0.11], [112, 130], 'dew-bright yellow-green'),
    meadowShade: rule([0.42, 0.54], [0.04, 0.075], [140, 190], 'cool green shade'),
    forest: rule([0.32, 0.46], [0.025, 0.065], [135, 175], 'dark green, cool in shade'),
    rock: rule([0.58, 0.72], [0.01, 0.035], [60, 260], 'grey granite, warm in sun, cool in shade'),
    snowLit: rule([0.9, 0.98], [0, 0.025], [0, 360], 'near white'),
    snowShade: rule([0.76, 0.86], [0.03, 0.06], [250, 280], 'clear blue'),
    lake: rule([0.42, 0.62], [0.03, 0.08], [200, 245], 'blue to teal, the sky in it'),
  },
  noon: {
    skyZenith: rule([0.58, 0.78], [0.07, 0.115], [238, 262], 'deep blue overhead between target 1 (0.74/0.084/238) and Segantini\'s Midday in the Alps (0.53/0.117/265)'),
    skyHorizon: rule([0.8, 0.9], [0.025, 0.06], [225, 250], 'paling to a light blue at the horizon'),
    sun: { C: [0.005, 0.03], h: [60, 100] },
    shadow: { C: [0.03, 0.08], h: [255, 290] },
    haze: {
      near: rule([0.44, 0.58], [0.04, 0.085], [128, 160], 'near forest and slopes, full colour; a sunlit alp at Ospizio measures 0.57/0.081/130'),
      mid: rule([0.58, 0.7], [0.025, 0.06], [170, 235], 'middle ridges turning blue-green'),
      far: rule([0.7, 0.84], [0.02, 0.05], [220, 252], 'far ridges near the sky, target 1 0.72/0.035/219'),
    },
    meadowLit: rule([0.62, 0.74], [0.08, 0.115], [110, 128], 'yellow-green, never emerald; target 1 0.64/0.103/121'),
    meadowShade: rule([0.44, 0.56], [0.045, 0.08], [135, 175], 'cooler green; target 1 0.46/0.073/135'),
    forest: rule([0.36, 0.5], [0.035, 0.075], [128, 160], 'target 1 0.46/0.063/136, darker in shade'),
    rock: rule([0.6, 0.74], [0.01, 0.035], [60, 260], 'grey granite with warm lichen, cool in shade'),
    snowLit: rule([0.9, 0.98], [0, 0.02], [0, 360], 'near white, crisp'),
    snowShade: rule([0.76, 0.86], [0.03, 0.06], [250, 285], 'violet-blue shade on snow'),
    lake: rule([0.42, 0.62], [0.035, 0.085], [200, 245], 'deep blue to teal'),
  },
  afternoon: {
    skyZenith: rule([0.6, 0.8], [0.06, 0.11], [234, 258], 'a little paler than noon'),
    skyHorizon: rule([0.78, 0.88], [0.02, 0.05], [215, 245], 'hazier'),
    sun: { C: [0.015, 0.05], h: [60, 90] },
    shadow: { C: [0.03, 0.075], h: [215, 255] },
    haze: {
      near: rule([0.46, 0.6], [0.035, 0.075], [130, 175], 'near slopes'),
      mid: rule([0.6, 0.72], [0.02, 0.05], [190, 240], 'valley haze building'),
      far: rule([0.72, 0.84], [0.015, 0.045], [215, 250], 'far layers pale'),
    },
    meadowLit: rule([0.6, 0.72], [0.08, 0.11], [104, 124], 'warmer yellow-green'),
    meadowShade: rule([0.42, 0.54], [0.04, 0.075], [150, 205], 'shade turning blue-teal'),
    forest: rule([0.34, 0.48], [0.03, 0.07], [130, 180], 'green, teal in shade'),
    rock: rule([0.58, 0.72], [0.01, 0.04], [55, 240], 'warm grey in sun'),
    snowLit: rule([0.88, 0.97], [0.005, 0.03], [50, 100], 'faintly warm'),
    snowShade: rule([0.74, 0.84], [0.03, 0.06], [235, 275], 'blue'),
    lake: rule([0.42, 0.62], [0.03, 0.08], [200, 245], 'blue-teal'),
  },
  golden: {
    skyZenith: rule([0.6, 0.82], [0.04, 0.1], [215, 262], 'clear blue-green away from the sun'),
    skyHorizon: rule([0.78, 0.93], [0.01, 0.05], [170, 240], 'pale blue-green away from the sun; the warm band round the sun is the glow'),
    sun: { C: [0.06, 0.115], h: [50, 75] },
    shadow: { C: [0.03, 0.075], h: [200, 245] },
    haze: {
      near: rule([0.42, 0.58], [0.025, 0.065], [120, 240], 'slopes raked by amber light or in teal shade'),
      mid: rule([0.56, 0.7], [0.02, 0.055], [200, 270], 'ridges outlined in light over blue layers'),
      far: rule([0.68, 0.84], [0.015, 0.05], [200, 280], 'far layers near the clear sky, warmer toward the sun'),
    },
    meadowLit: rule([0.48, 0.62], [0.045, 0.09], [85, 118], 'gold-green under amber light; target 2 0.51/0.048/115'),
    meadowShade: rule([0.36, 0.5], [0.025, 0.06], [190, 245], 'teal shade; target 2 valley 0.57/0.047/257'),
    forest: rule([0.28, 0.38], [0.02, 0.045], [140, 215], 'dark, teal in shade; target 2 0.31/0.027/147'),
    rock: rule([0.56, 0.72], [0.03, 0.075], [40, 75], 'amber rock faces'),
    snowLit: rule([0.76, 0.9], [0.04, 0.09], [28, 60], 'alpenglow begins; target 2 0.81/0.071/35'),
    snowShade: rule([0.62, 0.78], [0.03, 0.06], [232, 285], 'blue'),
    lake: rule([0.42, 0.66], [0.02, 0.07], [190, 260], 'the clear sky in it, sparkle toward the sun'),
  },
  sunset: {
    skyZenith: rule([0.5, 0.76], [0.03, 0.09], [270, 340], 'violet to rose-violet'),
    skyHorizon: rule([0.68, 0.84], [0.05, 0.1], [30, 65], 'rose and orange'),
    sun: { C: [0.08, 0.12], h: [25, 55] },
    shadow: { C: [0.03, 0.075], h: [262, 300] },
    haze: {
      near: rule([0.32, 0.46], [0.02, 0.055], [200, 290], 'valleys already blue'),
      mid: rule([0.42, 0.56], [0.02, 0.055], [260, 310], 'violet layers'),
      far: rule([0.52, 0.68], [0.02, 0.06], [280, 360], 'far layers rose-violet'),
    },
    meadowLit: rule([0.4, 0.54], [0.04, 0.085], [55, 100], 'last warm light on the upper meadows'),
    meadowShade: rule([0.28, 0.4], [0.02, 0.05], [200, 270], 'blue valley floor'),
    forest: rule([0.2, 0.3], [0.015, 0.04], [180, 260], 'dark blue-green'),
    rock: rule([0.42, 0.6], [0.02, 0.07], [20, 300], 'rose in light, violet in shade'),
    snowLit: rule([0.7, 0.86], [0.06, 0.11], [15, 50], 'alpenglow: rose and orange on the peaks'),
    snowShade: rule([0.5, 0.66], [0.03, 0.065], [265, 300], 'violet'),
    lake: rule([0.36, 0.58], [0.02, 0.07], [0, 360], 'the rose and violet sky in it'),
  },
  blue: {
    skyZenith: rule([0.4, 0.66], [0.05, 0.1], [258, 282], 'one deep blue'),
    skyHorizon: rule([0.5, 0.76], [0.035, 0.08], [250, 290], 'paler blue, an orange band in the north-west'),
    sun: { C: [0.02, 0.07], h: [235, 285] },
    shadow: { C: [0.04, 0.09], h: [255, 285] },
    haze: {
      near: rule([0.28, 0.44], [0.02, 0.07], [220, 280], 'blue land'),
      mid: rule([0.36, 0.56], [0.02, 0.08], [245, 285], 'blue layers'),
      far: rule([0.44, 0.64], [0.025, 0.08], [250, 290], 'nearly the sky'),
    },
    meadowLit: rule([0.28, 0.4], [0.02, 0.05], [180, 260], 'blue-green, by the sky alone'),
    meadowShade: rule([0.22, 0.32], [0.015, 0.045], [220, 275], 'blue'),
    forest: rule([0.16, 0.26], [0.01, 0.04], [190, 270], 'deep blue-green'),
    rock: rule([0.3, 0.44], [0.01, 0.04], [235, 285], 'blue-grey'),
    snowLit: rule([0.56, 0.7], [0.03, 0.065], [250, 285], 'blue snow'),
    snowShade: rule([0.46, 0.6], [0.03, 0.065], [255, 290], 'deeper blue snow'),
    lake: rule([0.3, 0.46], [0.025, 0.07], [245, 290], 'the blue sky in it'),
  },
  night: {
    skyZenith: rule([0.24, 0.48], [0.025, 0.09], [258, 285], 'deep blue, never black'),
    skyHorizon: rule([0.3, 0.5], [0.025, 0.09], [245, 280], 'deep blue at the horizon'),
    sun: { C: [0.02, 0.07], h: [235, 270] },
    shadow: { C: [0.04, 0.09], h: [255, 285] },
    haze: {
      near: rule([0.2, 0.32], [0.015, 0.045], [180, 260], 'moonlit land, readable'),
      mid: rule([0.24, 0.34], [0.015, 0.045], [225, 275], 'ridges in layers'),
      far: rule([0.28, 0.38], [0.015, 0.05], [240, 280], 'far ridges near the night sky'),
    },
    meadowLit: rule([0.28, 0.4], [0.02, 0.05], [170, 230], 'moonlit blue-green'),
    meadowShade: rule([0.18, 0.28], [0.015, 0.04], [215, 270], 'blue shade'),
    forest: rule([0.14, 0.24], [0.01, 0.035], [180, 250], 'dark blue-green masses'),
    rock: rule([0.26, 0.4], [0.005, 0.03], [220, 275], 'blue-grey'),
    snowLit: rule([0.56, 0.72], [0.01, 0.04], [230, 270], 'silver snow'),
    snowShade: rule([0.38, 0.52], [0.02, 0.05], [250, 285], 'blue snow in shade'),
    lake: rule([0.16, 0.3], [0.01, 0.045], [220, 280], 'dark, the moon in it'),
  },
}

/** On-screen targets for one winter moment, after the grade. */
export interface WinterTargets {
  snowLit: ColourRule
  snowShade: ColourRule
  /** Rock bared on crests and steep faces. */
  rock: ColourRule
  /** Conifer forest, the darkest mass. */
  forest: ColourRule
  /** Ridges past 8 km. */
  farRidge: ColourRule
  /** A lake frozen under snow. */
  lake: ColourRule
}

/**
 * A winter painting's value plan: warm white snow in sun, blue-violet snow
 * in shade, rock a clear step darker, dark forest, soft blue-grey distance.
 * Keyed by moment: clear 10:00 and noon, the low sun at 16:00, and a
 * snowfall at noon. Written from target 3 (the train in snow), the Engadin
 * winter photographs on the reference board and Segantini's snow, then
 * given a margin.
 */
export const WINTER_TARGETS: Readonly<Record<'morning' | 'noon' | 'lowSun' | 'snowfall', WinterTargets>> = {
  morning: {
    snowLit: rule([0.86, 0.97], [0.005, 0.035], [55, 100], 'warm white under a low morning sun'),
    snowShade: rule([0.7, 0.84], [0.03, 0.065], [255, 292], 'long blue-violet shadows'),
    rock: rule([0.4, 0.62], [0.01, 0.045], [40, 270], 'a clear step under the snow'),
    forest: rule([0.28, 0.46], [0.015, 0.06], [135, 230], 'dark green, cool in shade'),
    farRidge: rule([0.72, 0.88], [0.015, 0.05], [225, 268], 'soft blue-grey distance'),
    lake: rule([0.76, 0.96], [0, 0.04], [0, 360], 'frozen and white, the snow on it'),
  },
  noon: {
    snowLit: rule([0.88, 0.98], [0, 0.03], [55, 100], 'near white, faintly warm; target 3 0.97/0.002'),
    snowShade: rule([0.72, 0.86], [0.03, 0.06], [255, 290], 'violet-blue; target 3 0.83/0.035/266'),
    rock: rule([0.42, 0.64], [0.01, 0.04], [40, 270], 'grey granite, darker than the snow by a clear step'),
    forest: rule([0.3, 0.48], [0.02, 0.065], [130, 220], 'dark green masses under white'),
    farRidge: rule([0.74, 0.88], [0.015, 0.05], [225, 265], 'blue-grey layers; target 3 0.85/0.028/248'),
    lake: rule([0.78, 0.96], [0, 0.04], [0, 360], 'frozen and white'),
  },
  lowSun: {
    snowLit: rule([0.82, 0.94], [0.02, 0.07], [40, 85], 'cream to gold under the low sun'),
    snowShade: rule([0.62, 0.8], [0.035, 0.07], [258, 300], 'long blue-violet shadows across the valley'),
    rock: rule([0.4, 0.62], [0.015, 0.06], [30, 280], 'warm in light, violet in shade'),
    forest: rule([0.28, 0.44], [0.015, 0.055], [140, 240], 'dark, blue-green in shade'),
    farRidge: rule([0.7, 0.88], [0.015, 0.06], [230, 300], 'blue to lilac distance'),
    lake: rule([0.72, 0.94], [0, 0.05], [0, 360], 'frozen, gold or blue as the snow round it'),
  },
  snowfall: {
    snowLit: rule([0.8, 0.94], [0, 0.03], [220, 280], 'a quiet blue-white'),
    snowShade: rule([0.7, 0.86], [0.01, 0.045], [240, 290], 'soft blue, little step from the lit snow'),
    rock: rule([0.46, 0.68], [0.005, 0.035], [200, 280], 'blue-grey'),
    forest: rule([0.34, 0.6], [0.01, 0.045], [150, 260], 'still dark under the falling snow'),
    farRidge: rule([0.78, 0.92], [0.005, 0.035], [225, 275], 'veiled'),
    lake: rule([0.76, 0.94], [0, 0.035], [0, 360], 'frozen and white'),
  },
}

/** Least lightness step a winter frame keeps between the masses, OKLab L: lit snow over shade, shade over rock, rock over forest. */
export const WINTER_STEPS = { shade: 0.08, rock: 0.12, forest: 0.08, snowfallShade: 0.03 } as const

/**
 * Weather lighting bounds (sun-to-sky-fill ratio on flat ground at 13:00) so
 * each weather keeps a distinct mood.
 */
export const WEATHER_TARGETS = {
  /** Under a closed overcast or rain deck the light is soft and shadowless: the sun at most this share of the fill. */
  greySunMost: 0.3,
  /** Snowfall keeps a soft key so the snow's landform reads, but no hard shadow. */
  snowSunMost: 0.7,
  /** Under a storm's black cloud the land is as shadowless as under overcast; under a gap it is sunlit, the sun at least this many times the fill. */
  stormGapSunLeast: 5,
  /** A storm's deck overhead against a meadow under it, in radiance: under 1, the sky is darker than the land. */
  stormSkyOverLandMost: 1,
  /** Metres the valley fog's flat top stands over the valley floor, from the thick morning to midday. */
  fogTopAbove: [100, 450] as const,
  /** Most chroma gain any weather's grade asks on top of a key's, so no weather over-saturates. */
  gradeSaturationMost: 1.15,
} as const
