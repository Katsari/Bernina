/**
 * Tuning values of the gouache air (aerial perspective, haze, clouds, sky,
 * wind, particles), read by `lighting/`, `sky/` and `weather/`. Owned by the
 * air worker; the live tuning panel edits them. Plain data.
 *
 * Colours are sRGB '#rrggbb'. Angles are degrees of sun elevation unless a
 * value says otherwise. Heights are metres above sea level. Each comment
 * gives a "Range a to b." for the panel's slider, and each key sits on its
 * own line, as `server/utils/look-source.ts` reads and saves them.
 */
export const AIR_LOOK = {
  /** The painter's push on the light: warm lit sides, cool shadows (`lighting/paint-tint.ts`). */
  light: {
    /** Colour lit sides take on under a high sun. */
    litNoon: '#fff3de',
    /** Colour lit sides take on at golden hour. */
    litGolden: '#ffa962',
    /** Colour lit sides take on by moonlight. */
    litNight: '#dce4ff',
    /** How much of the lit colour reaches the tint, 0 white to 1 the full colour. Range 0 to 1. */
    litStrength: 0.56,
    /** Luminance of the shadow tint, linear: lower makes shadows darker before the material's own light. Range 0.4 to 1. */
    shadeValue: 0.44,
    /** Share of the colour script's shade hue the shadow tint takes by day. Range 0 to 1. */
    shadeStrength: 0.92,
    /** Extra shade hue at golden hour, added to `shadeStrength`. Range 0 to 0.5. */
    shadeGoldenExtra: 0.14,
    /** Blue-violet the shade turns toward at golden hour. */
    shadeGolden: '#4878c4',
    /** Share of that teal at golden hour. Range 0 to 1. */
    shadeGoldenShare: 0.85,
    /** Share of a surface's own hue that shade turns to grey by day, so the cool tint sets the shadow's hue, as a painter mixes it. Range 0 to 1. */
    shadeVeil: 0.28,
    /** The same share at golden hour, when valleys in shade read blue. Range 0 to 1. */
    shadeVeilGolden: 0.8,
    /** Share of the shade tint's hue that dark surfaces such as forest take at golden hour, so a forest in shade stays green; 1 by day. Range 0 to 1. */
    shadeDarkGolden: 0.4,
    /** Most any channel of the shadow tint may stray from grey, as a share of its value: keeps deep hues like the night's blue from over-saturating. Range 0.3 to 1.5. */
    shadeMostStray: 0.9,
    /** Sun elevation where golden hour is full, degrees. Range -2 to 10. */
    goldenLow: 2,
    /** Sun elevation where golden hour has gone, degrees. Range 10 to 40. */
    goldenHigh: 40,
    /** Share of both pushes grey weather takes away at full grey: overcast light is soft. Range 0 to 1. */
    greySoften: 0.45,
    /** Warm light that outlines ridges and treetops turned toward a low sun, as a share of the sun's light. Range 0 to 2. */
    rim: 1.35,
    /** Tightness of that outline to the silhouette, wide to tight. Range 1 to 8. */
    rimTightness: 2.5,
    /** Sun elevation where the outline starts, degrees. Range 10 to 40. */
    rimFrom: 26,
    /** Sun elevation where it is full, degrees. Range 0 to 15. */
    rimFull: 8,
    /** Weather greyness where the grade starts taking the grey mood's lookup table. Range 0 to 0.5. */
    greyMoodFrom: 0.1,
    /** Weather greyness where the grey mood's table is full. Range 0.2 to 1. */
    greyMoodTo: 0.55,
  },
  /** Painted aerial perspective (`lighting/aerial.ts`, `render/passes/atmosphere.ts`). */
  aerial: {
    /** Haze bands from the near slopes to the far ridges: a painter lays depth as a few layers. Range 2 to 6. */
    layers: 4,
    /** Width of the soft step between two bands, as a share of a band, hard to smooth. Range 0.05 to 0.5. */
    layerSoftness: 0.25,
    /** How far the haze follows the bands instead of a smooth fade; 0 turns the layering off. Range 0 to 0.6. */
    layerShare: 0.58,
    /** Top of the hazy valley air, metres above sea level. Range 1000 to 3500. */
    valleyTop: 2300,
    /** How soft that top is, metres. Range 50 to 1500. */
    valleySoft: 500,
    /** Metres of sight in the valley air over which it takes half the contrast: lower is hazier valleys. Range 4000 to 30000. */
    valleyHalf: 9500,
    /** Metres where the veil past the loaded terrain starts. Range 6000 to 30000. */
    veilFrom: 16000,
    /** Metres where that veil is full. Range 10000 to 60000. */
    veilTo: 32000,
    /** Share of the veil at full. Range 0 to 1. */
    veilShare: 0.55,
    /** Sun glowing through haze it backlights, as a share of the sun's light. Range 0 to 0.3. */
    backlight: 0.22,
    /** Tightness of that glow round the sun, wide to tight. Range 2 to 16. */
    backlightTightness: 6,
  },
  /** The sky (`lighting/sky.ts`). */
  sky: {
    /** Gain on the painted sky's gradient only, not the light it throws: rich Alpine cobalt overhead, luminous horizon. Range 0.6 to 2.5. */
    brightness: 1.32,
    /** Eye height where the zenith starts to deepen to its high-altitude blue, metres above sea level. Range 1000 to 3500. */
    deepFrom: 1600,
    /** Eye height where it is fully deep, metres above sea level. Range 2000 to 5000. */
    deepTo: 3200,
    /** What the zenith is multiplied by at full depth, in linear light: deep Alpine cobalt blue. */
    deepZenith: '#7da2ff',
    /** The painted halo round the sun, as a share of the sun's light at its middle. Range 0 to 0.2. */
    halo: 0.03,
    /** Tightness of the halo, wide to tight. Range 4 to 64. */
    haloTightness: 18,
    /** A tight aureole on top, as a share of the sun's light. Range 0 to 0.1. */
    aureole: 0.05,
    /** Tightness of the aureole. Range 100 to 800. */
    aureoleTightness: 320,
    /** Share of the halo the moon keeps in thick, wet or hazy air; in clear dry air it keeps only the aureole, a few of its diameters wide. Range 0 to 1. */
    moonHalo: 0.35,
    /** How fast the twilight band on the horizon fades upward, per unit of the view direction's height. Range 4 to 16. */
    glowFalloff: 7,
    /** View direction height under which the sky's gradient eases flat into the horizon colour (`sky/sky-gradient.ts`). Range 0.02 to 0.1. */
    horizonSoft: 0.05,
  },
  /** Alpenglow: the peaks turn pink and orange round sunrise and sunset (`lighting/hour-light.ts`). */
  alpenglow: {
    /** The colour the low sun's light turns toward. */
    colour: '#ffa47c',
    /** Share of that colour in the sun's hue at full alpenglow. Range 0 to 1. */
    push: 0.84,
    /** The sun's light at full alpenglow over its physical value: a painter pushes it a little. Range 1 to 1.6. */
    gain: 1.38,
    /** Sun elevation where alpenglow starts, degrees. Range -4 to 0. */
    from: -1.5,
    /** Sun elevation where it is full, degrees. Range -1 to 4. */
    full: 1.5,
    /** Sun elevation where it has gone, degrees: golden hour's sun, about 16 degrees up, keeps about two thirds. Range 3 to 40. */
    to: 40,
    /** Colour of the glow that stays on the high snow while the valleys are in shade, and after the sun has set. */
    afterglowColour: '#ff7c5c',
    /** Its light at full, as a share of the noon sun's. Range 0 to 0.3. */
    afterglow: 0.48,
    /** Sun elevation where it starts, degrees. Range 4 to 25. */
    afterglowFrom: 20,
    /** Sun elevation where it is full, degrees: just after sunset in the valleys. Range -3 to 3. */
    afterglowFull: -0.5,
    /** Sun elevation where it has gone, degrees. Range -8 to -2. */
    afterglowTo: -5,
    /** Height above sea level where ground starts to take it, metres. Range 1500 to 3500. */
    heightFrom: 2400,
    /** Height above sea level where ground takes all of it, metres. Range 2000 to 4000. */
    heightFull: 3000,
  },
  /** Painted clouds (`lighting/cloud-volume.ts`, `render/passes/cloud-buffer.ts`, `render/passes/clouds.ts`). */
  clouds: {
    /** How far the fine edge noise eats into a cloud, smooth to frayed. Range 0 to 0.6. */
    edgeErosion: 0.44,
    /** Coverage band over which a cloud goes from nothing to full, hard-edged to soft. Range 0.2 to 0.6. */
    coverSoft: 0.5,
    /** Density a full cloud's core reaches over the shape noise: higher fills the lumps into one mass. Range 1 to 2.5. */
    coreGain: 1.5,
    /** Share of the dark rim on a cloud's lit side: painted clouds keep light edges. Range 0 to 0.7. */
    rim: 0.48,
    /** Share of the light tint on the sunlit tops. Range 0 to 1. */
    litTint: 1,
    /** Share of the shade tint on the undersides. Range 0 to 1. */
    shadeTint: 0.8,
    /** Lowest summit that catches a cloud, metres above sea level. Range 2000 to 4000. */
    peakFrom: 3000,
    /** Summit height that holds the most cloud, metres above sea level. Range 3000 to 4100. */
    peakFull: 3900,
    /** Metres round the eye searched for summits. Range 4000 to 30000. */
    peakReach: 16000,
    /** Spacing of that search grid, metres. Range 200 to 2000. */
    peakGrid: 600,
    /** Metres the eye moves before the summits are searched again. Range 500 to 8000. */
    peakRefresh: 2000,
    /** Radius of the cloud a summit gathers, metres. Range 300 to 4000. */
    peakRadius: 1400,
    /** How far that cloud trails downwind, as a share of its radius. Range 0 to 2. */
    peakTrail: 0.6,
    /** Coverage a summit adds at full hold. Range 0 to 1. */
    peakCover: 0.75,
    /** Share of the sun the thickest cloud's shadow takes away: some light always scatters through. Range 0.4 to 0.9. */
    shadowDepth: 0.85,
    /** The same share under falling snow: a painter keeps a soft key light there, so the snow's landform reads. Range 0 to 0.9. */
    shadowDepthSnow: 0.2,
    /** Share of the sun's light on a painted cloud's lit side. Range 0.2 to 1.5. */
    spriteSun: 0.8,
    /** Share of the sky's light on a painted cloud's shaded side. Range 0.3 to 2. */
    spriteSky: 1.8,
    /** How far the sun and shade colours tint the painted clouds, 0 their own paint only. Range 0 to 1. */
    spriteTint: 0.25,
    /** Lightness of the paint below which a cloud takes only the shade's light. Range 0 to 0.8. */
    spriteBandFrom: 0.35,
    /** Lightness of the paint above which a cloud takes only the sun's light. Range 0.3 to 1. */
    spriteBandTo: 0.8,
    /** Sun elevation where fair clouds start to take the high sun's light, degrees; under it they keep the long warm and cool shading. Range 5 to 30. */
    spriteHighFrom: 15,
    /** Sun elevation where fair clouds take the high sun's light in full, degrees. Range 25 to 60. */
    spriteHighTo: 45,
    /** Share of the sun's light on a fair cloud's lit side under a high sun: the brightest thing in the sky. Range 0.8 to 2.5. */
    spriteSunHigh: 2,
    /** Share of the sun's light that scatters through a fair cloud into its shaded side under a high sun, so the base reads light grey. Range 0 to 1. */
    spriteScatterHigh: 0.6,
    /** `spriteBandFrom` under a high sun: only the darkest paint, near the base, stays in shade. Range 0 to 0.6. */
    spriteBandFromHigh: 0.22,
    /** `spriteBandTo` under a high sun. Range 0.3 to 0.9. */
    spriteBandToHigh: 0.5,
    /** `spriteTint` under a high sun: white clouds, not cream and lavender. Range 0 to 1. */
    spriteTintHigh: 0.1,
    /** Share of the paint's own hue turned grey under a high sun: white tops and neutral grey bases, not cream and cyan. Range 0 to 1. */
    spritePaintGreyHigh: 0.6,
    /** Cloud gloom at which the high sun's fair light is gone, so grey and wet decks stay heavy. Range 0.1 to 0.6. */
    spriteFairGloom: 0.3,
    /** Texture levels above the drawn one at which a sprite's edge is judged thin, so the fibres reach that far into the cloud. Range 0 to 4. */
    edgeReach: 4,
    /** Share of a cloud's soft edge the fibres eat, 0 the painted edge as it is. Range 0 to 0.9. */
    edgeBreak: 0.7,
    /** Metres along one tile of the edge noise, 16 fibres to a tile; fibres are a third as tall as they are long. Range 800 to 12000. */
    edgeFibreTile: 3200,
    /** Metres of air over which a painted cloud fades most of the way into the sky. Range 10000 to 120000. */
    spriteHaze: 45000,
    /** Widest a painted sprite is drawn, degrees from its middle to a corner; a nearer cloud is drawn as several smaller sprites side by side. Range 8 to 20. */
    spriteMostAngle: 13,
    /** Share of the sky an overcast deck closes. Range 0.6 to 1. */
    deckCover: 0.9,
    /** The same under rain. Range 0.6 to 1. */
    deckCoverRain: 0.97,
    /** The same under snow. Range 0.6 to 1. */
    deckCoverSnow: 0.96,
    /** The same in a storm: dark towering masses with almost no bright sky gaps. Range 0.5 to 1. */
    deckCoverStorm: 0.985,
    /** Noise either side of the deck's threshold over which its edge fades, soft to hard. Range 0.005 to 0.06. */
    deckSoft: 0.02,
    /** Spread of the deck's values under rain, snow and storm against overcast's 1. Range 0.2 to 2. */
    deckContrastRain: 0.6,
    deckContrastSnow: 0.35,
    deckContrastStorm: 1.5,
    /** Sun leaking through a storm deck's thin patches near the sun, a bright rim on the dark masses. Range 0 to 2. */
    deckSunLeak: 0.25,
    /** A storm deck's heavy undersides against the sky's light, darker than any other deck's. Range 0.1 to 0.8. */
    deckDarkStorm: 0.2,
    /** Noise over which a storm deck's body darkens into its undersides, so the masses read soft and round, not as flat blotches. Range 0.01 to 0.2. */
    deckHeavySoftStorm: 0.09,
    /** A storm deck's light low over the horizon, where the towers' flanks show, and straight overhead, under their bases, against its body. Range 0.4 to 1.6. */
    deckFlankStorm: 1.15,
    deckBaseStorm: 0.32,
    /** A storm deck's light against an overcast deck's, so the sky reads darker than the land under it. Range 0.2 to 1. */
    deckLightStorm: 0.2,
    /** Share of the sun a storm deck's shadow takes from the land under it; its gaps let the sun through. Range 0.5 to 1. */
    shadowDepthStorm: 0.97,
    /** Metres a snow deck hangs under the layer's base, so it meets the falling snow. Range 0 to 800. */
    deckSnowDrop: 400,
    /** The deck's three painted values against the sky's light: thin patches, the body, the heavy undersides. Range 0.3 to 1.3. */
    deckLight: 1.08,
    deckBody: 0.86,
    deckDark: 0.66,
    /** Share of the horizon sky's hue the deck keeps; the rest is its grey. Range 0 to 1. */
    deckHueKeep: 0.25,
    /** Share of the deck's light its darkness takes away. Range 0 to 0.8. */
    deckGloom: 0.45,
    /** Noise above the threshold where the thin, light edge turns into the body. Range 0 to 0.1. */
    deckThinTo: 0.045,
    /** Share of the deck painted as dark undersides, overcast and storm. Range 0 to 0.6. */
    deckDarkShare: 0.2,
    deckDarkShareStorm: 0.4,
    /** Share of a sprite's own paint turned to the deck's greys under a closed deck, and under a storm's. Range 0 to 1. */
    deckSpriteGrey: 0.6,
    deckSpriteGreyStorm: 0.92,
    /** Metres of air over which the deck fades most of the way into the sky at the horizon. Range 8000 to 60000. */
    deckHaze: 26000,
    /** Metres under the deck's base at which it starts to thin as the eye climbs into it. Range 100 to 1000. */
    deckClimb: 400,
    /** God rays' brightness against the sun's light. Range 0 to 0.3. */
    rays: 0.24,
    /** How fast god rays fade away from the sun across the screen, wide to tight. Range 1 to 4. */
    rayFalloff: 2.1,
  },
  /** The one wind field (`weather/wind.ts`). */
  wind: {
    /** Wind on the particles at full strength, m/s. Range 6 to 24. */
    particleSpeed: 16,
    /** Power the wind strength is raised to for the particles: higher keeps a light wind gentler. Range 1 to 3. */
    particlePower: 2,
  },
  /** Rain, snow, pollen, dust and leaves: few and soft, never noisy (`materials/nodes/weather.ts`, `systems/weather/`). */
  particles: {
    /** Rain colour before the light. */
    rain: '#c4ccd6',
    /** Snow colour before the light. */
    snow: '#f4f6fa',
    /** Pollen and dust colour before the light. */
    pollen: '#f2e2b0',
    /** Gold end of the autumn leaves; each leaf picks a colour between gold and rust. */
    leafGold: '#d8a83c',
    /** Rust end of the autumn leaves. */
    leafRust: '#b85a2a',
    /** Longest a rain stroke is drawn, metres: crisp readable streaks in rain and storms. Range 0.3 to 2. */
    rainStroke: 1.55,
    /** Near the eye a stroke or flake grows this many times wider and fainter; 1 for none. Range 1 to 4. */
    nearBlur: 2.6,
    /** Metres from the eye over which that widening fades out. Range 1 to 20. */
    nearBlurMetres: 6,
    /** Smallest flake, as a share of the mean size. Range 0.3 to 1. */
    snowSmall: 0.55,
    /** Largest flake, as a share of the mean size. Range 1 to 2. */
    snowLarge: 1.6,
    /** Most pollen and dust motes. Range 0 to 2000. */
    motes: 700,
    /** Half the side of the box the motes fill round the eye, metres. Range 5 to 60. */
    moteRadius: 22,
    /** Mote size, metres. Range 0.005 to 0.1. */
    moteSize: 0.03,
    /** Opacity of a mote seen away from the sun. Range 0 to 1. */
    moteShade: 0.12,
    /** Opacity of a mote in a sunbeam toward the sun. Range 0 to 1. */
    moteBeam: 0.75,
    /** How tight that sunbeam is, wide to tight. Range 2 to 16. */
    moteBeamTightness: 5,
    /** Share of the motes shown on a fair summer day; fewer in autumn, none in winter, rain or snow. Range 0 to 1. */
    moteShare: 0.6,
    /** Most falling leaves in autumn. Range 0 to 800. */
    leaves: 260,
    /** Half the side of the leaves' box, metres. Range 5 to 60. */
    leafRadius: 26,
    /** Leaf size, metres. Range 0.02 to 0.2. */
    leafSize: 0.07,
    /** Leaf fall speed, m/s. Range 0.2 to 3. */
    leafFall: 0.9,
  },
  /** Seas of valley fog on cold mornings (`systems/weather/index.ts`, `render/passes/atmosphere.ts`). */
  valleyFog: {
    /** Fog strength on a clear autumn or winter morning. Range 0 to 1. */
    coldMorning: 0.7,
    /** Clock hour the cold-morning fog starts. Range 3 to 8. */
    coldFrom: 5,
    /** Clock hour it is thickest. Range 5 to 10. */
    coldPeak: 7.5,
    /** Clock hour it has gone. Range 8 to 13. */
    coldTo: 10.5,
    /** Share of the shade tint the fog takes where the sun does not reach its top. Range 0 to 1. */
    shade: 0.6,
    /** Thin mist on the valley floors on a clear morning in any season. Range 0 to 1. */
    morningMist: 0.24,
    /** Clock hour the morning mist starts. Range 3 to 6. */
    mistFrom: 4.5,
    /** Clock hour it is thickest. Range 5 to 8. */
    mistPeak: 6.5,
    /** Clock hour it has lifted. Range 8 to 12. */
    mistTo: 10,
  },
  /** The first seconds of a start open on haze and soft light. */
  start: {
    /** How much thicker the haze is at the first frame; 1 for none. Range 1 to 3. */
    haze: 1.8,
    /** Seconds over which it thins to the weather's own. Range 1 to 30. */
    seconds: 12,
  },
  /** Winter light: a low sun all day (`lighting/hour-light.ts`). */
  winter: {
    /** Highest the winter sun stands, degrees: early March over the pass, low enough for long shadows, high enough that noon stays white. Range 15 to 45. */
    sunHighest: 36,
    /** Sun elevation where the alpenglow's rose has gone in winter, degrees: lower than summer's, since the winter sun is low all morning. Range 10 to 40. */
    alpenglowTo: 24,
    /** Exposure stops added in winter, so sunlit snow clears the value band its shade sits in. Range -1 to 1. */
    exposureStops: 0.3,
  },
}
