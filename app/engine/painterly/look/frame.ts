/**
 * Tuning values of the gouache frame passes (structure tensor, Kuwahara,
 * gouache grade, glow, the occlusion tint), read by `render/`. Owned by the frame worker; the
 * live tuning panel edits them. Plain data.
 *
 * The passes read these every frame, so a change shows at once. Each
 * comment gives the unit and a range the panel's slider uses
 * ("Range a to b."). A colour is a '#rrggbb' string; a switch is a boolean.
 * One key per line, as `server/utils/look-source.ts` reads and saves them.
 */
export const FRAME_LOOK = {
  tensor: {
    /** Gaussian smoothing of the stroke direction, sigma in half-size pixels (two output pixels). Range 0.5 to 4. */
    smoothing: 2,
  },
  kuwahara: {
    /** Brush size: kernel radius in output pixels at 1080p output, scaled with the output height. Range 1 to 8. */
    radius: 1.75,
    /** Eccentricity limit: lower stretches strokes harder along the flow; past about 20 the kernel is round. Range 0.5 to 25. */
    alpha: 2,
    /** Sector weight polynomial: offset along the sector, as a share of the radius. Range 0 to 1. */
    eta: 0.36,
    /** Sector weight polynomial: falloff across the sector. Range 0 to 2. */
    lambda: 0.85,
    /** How strongly the calmest sectors win over the rest; 0 is a plain blur. Range 0 to 40. */
    hardness: 16,
    /** Exponent of the sector variance in the sector weights. Range 2 to 16. */
    sharpness: 12,
    /** Radius share at and nearer than `nearMetres`, so the train, signals and the eagle stay readable. Range 0.2 to 1. */
    nearScale: 0.32,
    /** Metres from the camera within which the radius is `nearScale`. Range 2 to 200. */
    nearMetres: 20,
    /** Radius share at and past `farMetres`, where a painter simplifies most. Range 1 to 3. */
    farScale: 1,
    /** Metres from the camera past which the radius is `farScale`. Range 200 to 20000. */
    farMetres: 4000,
    /** Radius share in the sky. Range 1 to 4. */
    skyScale: 1.6,
    /** Luminance above the mean of its ring at which a pixel starts to keep its own colour, so lamps stay dots. Range 0.05 to 0.6. */
    lampFrom: 0.18,
    /** Luminance above the ring mean at which a pixel keeps its own colour fully. Range 0.1 to 1. */
    lampFull: 0.4,
    /** At night, luminance above the brightest of its ring at which a sky pixel starts to keep its own colour, so stars stay points. Range 0.002 to 0.1. */
    starFrom: 0.01,
    /** The same, at which it keeps its own colour fully. Range 0.01 to 0.3. */
    starFull: 0.05,
    /** How strongly the half-size paint's upsample keeps to the output pixel's own colour, so edges stay sharp; 0 follows depth only. Range 0 to 2000. */
    upsampleEdge: 900,
    /** Luminance below which colour differences count as if lit to it, so a dark frame paints as crisply as noon. Range 0.05 to 0.5. */
    varianceLuma: 0.25,
  },
  grade: {
    /** Power on OKLab lightness before the bands: below 1 lifts the middle values, as opaque paint is lighter than a photo. Range 0.6 to 1.2. */
    lightness: 1.0,
    /** Value bands in OKLab lightness. Range 2 to 8. */
    bands: 5,
    /** Width of the soft step between two bands, as a share of a band. Range 0.05 to 1. */
    bandSoftness: 0.45,
    /** Share of the banded lightness mixed back over the original. Range 0 to 1. */
    bandMix: 0.04,
    /** Hue the darks turn toward, OKLab degrees: blue-violet. Range 200 to 330. */
    shadowHue: 270,
    /** OKLab chroma added in the darkest values. Range 0 to 0.06. */
    shadowChroma: 0.028,
    /** The same at golden hour, lower so a forest in shade keeps its green. Range 0 to 0.06. */
    shadowChromaGolden: 0.02,
    /** OKLab lightness above which the darks get no tint. Range 0.2 to 0.8. */
    shadowEnd: 0.56,
    /** Hue the lights turn toward, OKLab degrees: warm. Range 30 to 110. */
    lightHue: 68,
    /** OKLab chroma added in the lightest values. Range 0 to 0.04. */
    lightChroma: 0.015,
    /** OKLab lightness from which the lights get the warm tint. Range 0.4 to 0.95. */
    lightStart: 0.6,
    /** Chroma gain before the ceiling's soft knee. Range 0.6 to 1.5. */
    saturation: 1.16,
    /** Extra chroma gain on greens, on top of `saturation`: crisp, lush Alpine meadows without neon oversaturation. Range 1 to 2. */
    greenGain: 1.24,
    /** OKLab hue where the green gain starts, degrees; it fades in over 15 degrees below. Range 60 to 120. */
    greenFrom: 95,
    /** OKLab hue where the green gain ends, degrees; it fades out over 15 degrees above. Range 110 to 200. */
    greenTo: 135,
    /** Share of the chroma ceiling where the knee starts compressing. Range 0.4 to 0.95. */
    chromaKnee: 0.84,
    /** Strength of the painted moods' colour lookup tables (`public/textures/painterly/luts/`). Range 0 to 1. */
    lutIntensity: 0.1,
  },
  glow: {
    /** HDR luminance, after exposure, from which a pixel glows: the sun, its reflection on water, lamps. Range 1 to 20. */
    threshold: 2.2,
    /** Luminance over which the glow fades in above the threshold. Range 0 to 4. */
    knee: 1.2,
    /** HDR luminance the glow's source is held to, so the sun does not wash the sky white. Range 4 to 200. */
    cap: 36,
    /** Glow strength in display units. Range 0 to 2. */
    strength: 0.36,
    /** Spread of the halation, 0 tight to 1 wide. Range 0 to 1. */
    spread: 0.55,
    /** Colour the glow is tinted toward. */
    tint: '#ffe6c4',
    /** True adds the glow before the paint, so the Kuwahara paints over it; false adds it after the grade. */
    beforePaint: false,
  },
  occlusion: {
    /** How far screen-space occlusion darkens toward the surface's own hue instead of grey, 0 grey to 1 its hue. Range 0 to 1. */
    hue: 0.6,
  },
}

