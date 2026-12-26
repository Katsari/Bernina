/**
 * The values every node material shares, written once a frame by the
 * lighting and weather systems and read by the material factories as TSL
 * uniform nodes. A factory never makes its own uniform for any of these.
 */
import { Color, Data3DTexture, DataTexture, HalfFloatType, LinearFilter, Matrix4, RepeatWrapping, RGBAFormat, RGFormat, UnsignedByteType, Vector2, Vector3, Vector4 } from 'three/webgpu'
import { decodeStars, starCells, STAR_CELLS_DEC, STAR_CELLS_RA } from '../sky/star-map'
import { texture, texture3D, uniform, uniformArray } from 'three/tsl'
import { CLOUD_NOISE_SIZE, cloudNoiseTexels } from '../sky/cloud-noise'
import { CLOUD_PEAKS } from '../sky/cloud-peaks'
import { PAINTED_CLOUDS } from '../sky/painted-clouds'
import { WORLD } from '../geo'
import { AIR_LOOK } from '../painterly/look/air'
import { createNoiseTexture } from '../materials/nodes/lib/noise'
import { TUBE_CUT_POINTS, TUBE_CUT_RUNS } from '../track/tube-cut'
import { TUNNEL_CARS, TUNNEL_HEADLIGHTS } from '../train/tunnel-lamps'
import { perFrame } from '../materials/nodes/lib/per-frame'

/** World Y of the lowest summer snow on flat ground (Y is elevation minus 400 m). */
export const SUMMER_SNOW_LINE_Y = 2350
export const CAR_TRACK_STAMPS = 32

function fullyLit(): DataTexture {
  const map = new DataTexture(new Uint8Array([0, 0]), 1, 1, RGFormat, UnsignedByteType)
  map.needsUpdate = true
  return map
}

function noValleyFloor(): DataTexture {
  const map = new DataTexture(new Uint16Array([0, 0]), 1, 1, RGFormat, HalfFloatType)
  map.needsUpdate = true
  return map
}

function cloudNoiseCube(): Data3DTexture {
  const cube = new Data3DTexture(cloudNoiseTexels(), CLOUD_NOISE_SIZE, CLOUD_NOISE_SIZE, CLOUD_NOISE_SIZE)
  cube.format = RGBAFormat
  cube.type = UnsignedByteType
  cube.wrapS = RepeatWrapping
  cube.wrapT = RepeatWrapping
  cube.wrapR = RepeatWrapping
  cube.magFilter = LinearFilter
  cube.minFilter = LinearFilter
  cube.unpackAlignment = 1
  cube.needsUpdate = true
  return cube
}

export function createFrameUniforms() {
  const mountainShadowMap = fullyLit()
  const cloudShadowMap = fullyLit()
  const valleyFloorMap = noValleyFloor()
  const starMap = new DataTexture(starCells(decodeStars()), STAR_CELLS_RA, STAR_CELLS_DEC, RGBAFormat, UnsignedByteType)
  starMap.needsUpdate = true
  const noiseMap = createNoiseTexture()
  const cloudNoise = cloudNoiseCube()
  // No painted cloud until the atlas has loaded.
  const clearSprite = new DataTexture(new Uint8Array([200, 205, 215, 0]), 1, 1, RGBAFormat, UnsignedByteType)
  clearSprite.needsUpdate = true
  return {
    /** The 1 by 1 lit map the mountain shadow system puts back when it is disposed. */
    mountainShadowFallback: mountainShadowMap,
    /** Unit vector toward the sun, world space. */
    sunDirection: perFrame(uniform(new Vector3(0, 1, 0))),
    /** Linear sun colour times intensity. */
    sunColor: perFrame(uniform(new Color(1, 1, 1))),
    /** Linear colour of the hemisphere fill from the sky, times its intensity. */
    skyLight: perFrame(uniform(new Color(0.6, 0.7, 0.8))),
    /** Linear colour of the hemisphere fill from the lit ground below (`groundBounce`), times its intensity. */
    groundLight: perFrame(uniform(new Color(0.16, 0.18, 0.1))),
    /** Gouache: the colour lit sides take on, by time of day and weather; white leaves them as lit. */
    paintLightTint: perFrame(uniform(new Color(1, 1, 1))),
    /** Linear illuminance of the alpenglow on high ground facing the low sun, after the weather. */
    alpenglow: perFrame(uniform(new Color(0, 0, 0))),
    /** Unit vector, world space, the gouache light models the land by: the key light leaning toward the horizon. */
    modelLight: perFrame(uniform(new Vector3(0, 1, 0))),
    /** Unit vector, world space, the alpenglow comes from. */
    alpenglowFrom: perFrame(uniform(new Vector3(0, 1, 0))),
    /** Gouache: the cool colour shadows and ambient turn toward, by time of day and weather. */
    paintShadowTint: perFrame(uniform(new Color(0.62, 0.66, 0.86))),
    /** Gouache: share of a shaded surface's own hue turned to grey before the shadow tint, 0 to 1. */
    paintShadeVeil: perFrame(uniform(0.2)),
    /** Gouache: share of the shadow tint's hue that dark surfaces take, 0 to 1. */
    paintShadeDark: perFrame(uniform(1)),
    /** Gouache: how much of each painted mood's lookup table the grade takes, as (noon, golden, grey, none); they add up to 1. */
    paintMood: perFrame(uniform(new Vector4(1, 0, 0, 0))),
    /** Linear sky colour straight up and at the horizon, as drawn. */
    skyZenith: perFrame(uniform(new Color(0.08, 0.27, 0.69))),
    skyHorizon: perFrame(uniform(new Color(0.6, 0.78, 0.91))),
    /** Linear colour far terrain fades toward. */
    hazeColor: perFrame(uniform(new Color(0.8, 0.85, 0.9))),
    /** Metres over which aerial perspective takes away half the contrast. */
    hazeHalfDistance: perFrame(uniform(12_000)),
    /** Metres of height over which the haze thins by half above world Y 0. */
    hazeHalfHeight: perFrame(uniform(1800)),
    /** World Y of the eye: the sky deepens and the air clears as it climbs. */
    eyeHeight: perFrame(uniform(0)),
    /** Unit direction the wind blows toward, world XZ. */
    windDirection: perFrame(uniform(new Vector2(1, 0))),
    /** 0 calm to 1 storm. */
    windStrength: perFrame(uniform(0.3)),
    /** Seconds of game time, frozen while paused. */
    time: perFrame(uniform(0)),
    snowLineY: perFrame(uniform(SUMMER_SNOW_LINE_Y)),
    /**
     * Shadows of the peaks over the box, 0 lit to 1 shadowed, world-fixed:
     * red the previous bake, green the newest. Row 0 is the north edge.
     * The mountain shadow system swaps in its own texture.
     */
    mountainShadow: texture(mountainShadowMap),
    /** Weight of the newest bake (green), 0 to 1, rising while it fades in. */
    mountainShadowBlend: perFrame(uniform(1)),
    /** One over the side of the square the map covers, per metre. */
    mountainShadowScale: perFrame(uniform(1 / WORLD.size)),
    /** The tunnel tube the terrain leaves out, as `track/tube-cut.ts` lays it: centreline points, world metres. */
    tubeCutPoints: perFrame(uniformArray<'vec3'>(Array.from({ length: TUBE_CUT_POINTS * TUBE_CUT_RUNS }, () => new Vector3()), 'vec3')),
    /** Per run of the tube cut: xyz a centre, w a radius holding it all; w 0 for no run. */
    tubeCutSpheres: perFrame(uniformArray<'vec4'>(Array.from({ length: TUBE_CUT_RUNS }, () => new Vector4()), 'vec4')),
    /** The shared look noise (`materials/nodes/lib/noise.ts`). */
    noise: texture(noiseMap),
    /** Drift of the gusts along and across the wind (x, y) and of their groups (z, w), in noise tiles (`weather/wind.ts`). */
    gust: perFrame(uniform(new Vector4(0, 0, 0, 0))),
    /** x: autumn, y: winter, each 0 to 1 (`weather/season.ts`). */
    season: perFrame(uniform(new Vector4(0, 0, 0, 0))),
    /** 0 to 1: fresh snow on the upward faces of trees and rocks. */
    snowDust: perFrame(uniform(0)),
    /** 0 by day to 1 at full night: lit windows, street lamps and headlights follow it. */
    night: perFrame(uniform(0)),
    /** 0 to 1: how strongly lit windows glow, from the hour and the daylight on the ground (`weather/window-light.ts`). */
    windowLight: perFrame(uniform(0)),
    /** Lit coaches in a tunnel near the camera (`train/tunnel-lamps.ts`): xyz one end of the window band, w the lamp strength, 0 off. */
    tunnelCarA: perFrame(uniformArray<'vec4'>(Array.from({ length: TUNNEL_CARS }, () => new Vector4()), 'vec4')),
    /** The other end of each coach's window band. */
    tunnelCarB: perFrame(uniformArray<'vec3'>(Array.from({ length: TUNNEL_CARS }, () => new Vector3()), 'vec3')),
    /** Head lamps of trains in a tunnel near the camera: xyz the lamp, w its strength, 0 off. */
    tunnelHead: perFrame(uniformArray<'vec4'>(Array.from({ length: TUNNEL_HEADLIGHTS }, () => new Vector4()), 'vec4')),
    /** Unit direction each head lamp shines, world space. */
    tunnelHeadDir: perFrame(uniformArray<'vec3'>(Array.from({ length: TUNNEL_HEADLIGHTS }, () => new Vector3(1, 0, 0)), 'vec3')),
    /** 0 dry to 1 soaked: rain darkens and smooths the ground, roofs and roads. */
    wetness: perFrame(uniform(0)),
    /** Metres the valley fog's flat top stands over the local valley floor; it wanders about 60 m either side with the noise. */
    valleyFogAbove: perFrame(uniform(300)),
    /** The valley floor grid (`weather/valley-floor.ts`): r the floor's world Y, g the fog's share. Flat and fogless until the terrain has loaded. */
    valleyFloor: texture(valleyFloorMap),
    valleyFloorFallback: valleyFloorMap,
    /** x, y the grid's middle, world XZ metres; z one over its span, per metre. */
    valleyFloorFrame: perFrame(uniform(new Vector3(0, 0, 1 / WORLD.size))),
    /** 0 none to 1 thick valley fog. */
    valleyFogStrength: perFrame(uniform(0)),
    /** Linear colour of the valley fog. */
    valleyFogColor: perFrame(uniform(new Color(0.8, 0.82, 0.85))),
    /** 0 clear to 1 overcast: the weather's cloud cover, before `cloudLayerFor` shapes it. */
    cloudCover: perFrame(uniform(0.2)),
    /** 0 clear dry air to 1 thick, wet or hazy air: widens the moon's glow in the sky. */
    airThickness: perFrame(uniform(0)),
    /** Share of the low sun's light that outlines ridges and treetops turned toward it, 0 by day to 1 at golden hour. */
    sunRim: perFrame(uniform(0)),
    /** 1 while the eye is under a lake's or river's surface, else 0. */
    underwater: perFrame(uniform(0)),
    /** Linear colour the water fades the view toward, as lit now. */
    underwaterColor: perFrame(uniform(new Color(0.05, 0.2, 0.22))),
    /** Metres of sight under water: past it the view is all `underwaterColor`. */
    underwaterSight: perFrame(uniform(30)),
    /** Unit vector toward the sun, also below the horizon, where `sunDirection` is the moon's. */
    solarDirection: perFrame(uniform(new Vector3(0, 1, 0))),
    /** Power of the sky's horizon-to-zenith blend; under 1 widens the horizon band. */
    skyCurve: perFrame(uniform(0.5)),
    /** Linear radiance of the twilight band on the horizon under the sun. */
    skyGlow: perFrame(uniform(new Color(0, 0, 0))),
    /** Metres of clear air before the haze starts. */
    hazeStart: perFrame(uniform(0)),
    /** 0 grey haze to 1 air that takes blue light out of distant ground about three times as fast as red. */
    hazeBlue: perFrame(uniform(0)),
    /** Scale on the linear scene colour before the tone map. */
    exposure: perFrame(uniform(1)),
    /** The authored look after AgX's curve: saturation and contrast, 1 for none. */
    gradeSaturation: perFrame(uniform(1)),
    gradeContrast: perFrame(uniform(1)),
    /** The look's lift in the shadows (offset) and gain in the highlights (slope), per channel. */
    gradeShadows: perFrame(uniform(new Vector3(0, 0, 0))),
    gradeHighlights: perFrame(uniform(new Vector3(1, 1, 1))),
    /** Unit vector toward the moon, also by day and below the horizon. */
    moonDirection: perFrame(uniform(new Vector3(0, 1, 0))),
    /** 0 by day to 1 in a dark, clear night sky: the stars and the Milky Way. */
    starlight: perFrame(uniform(0)),
    /** Local sidereal time at Ospizio Bernina, radians: the right ascension on the meridian, which turns the stars. */
    siderealTime: perFrame(uniform(0)),
    /** The star catalogue as cells of right ascension and declination (`star-map.ts`), read with `textureLoad`. */
    starMap: texture(starMap),
    /** Saturation and value of greens alone in the grade, 1 for none. */
    gradeGreenSaturation: perFrame(uniform(1)),
    gradeGreenValue: perFrame(uniform(1)),
    /** Photo mode's filter as a colour matrix on the displayed colour (rgb and 1 in, column major); identity outside photo mode. */
    photoFilter: perFrame(uniform(new Matrix4())),
    /** 1 while photo mode shows its filter, else 0, so the output skips the matrix. */
    photoFilterOn: perFrame(uniform(0)),
    /** 1 while photo mode blurs out of focus, else 0; the render graph then shows its output without the depth of field. */
    photoDofOn: perFrame(uniform(0)),
    /** One over the focus distance, per metre; 0 focuses at infinity. */
    photoFocusInverse: perFrame(uniform(0)),
    /** Blur diameter as a share of the frame height, per unit of |1 / focus - 1 / depth| in 1/m: the lens's f squared over its f-number, over the frame. */
    photoDofScale: perFrame(uniform(0)),
    /** Largest blur diameter, as a share of the frame height. */
    photoDofMax: perFrame(uniform(0.03)),
    /**
     * The clouds' shade seen from above, 0 open to 1 no sunlight through, in
     * red, as the share of the sun a column through the cloud layer takes
     * away; centred on `cloudShadowOrigin` with row 0 at the north edge. The
     * clouds pass swaps in its own and puts `cloudShadowFallback` back.
     */
    cloudShadow: texture(cloudShadowMap),
    cloudShadowFallback: cloudShadowMap,
    /** One over the side of the square the cloud shadow map covers, per metre. */
    cloudShadowScale: perFrame(uniform(1 / WORLD.size)),
    /** World Y of the clouds' bases, which the shadows are cast from. */
    cloudShadowY: perFrame(uniform(3500)),
    /** Share of the sun the thickest cloud's shadow takes away, by weather. */
    cloudShadowDepth: perFrame(uniform(AIR_LOOK.clouds.shadowDepth)),
    /** World XZ of the middle of the cloud shadow map, metres. */
    cloudShadowOrigin: perFrame(uniform(new Vector2(0, 0))),
    /** The tiling noise cube the volumetric clouds are carved from (`sky/cloud-noise.ts`). */
    cloudNoise: texture3D(cloudNoise),
    /** The same noise's texels, for placing the painted clouds on the CPU. */
    cloudNoiseTexels: cloudNoise.image.data as Uint8Array,
    /** The cloud layer (`sky/cloud-layer.ts`): share of the sky covered, 0 to 1. */
    cloudCoverage: perFrame(uniform(0)),
    /** World Y of the cloud bases and of the highest tops. */
    cloudBaseY: perFrame(uniform(3500)),
    cloudTopY: perFrame(uniform(4600)),
    /** Extinction inside a cloud at full density, per metre. */
    cloudExtinction: perFrame(uniform(0.02)),
    /** 0 heaped cumulus to 1 a flat deck. */
    cloudStratus: perFrame(uniform(0)),
    /** 0 to 1: towering storm cells with spreading tops. */
    cloudTowers: perFrame(uniform(0)),
    /** 0 white to 1 the dark grey of a rain deck. */
    cloudGloom: perFrame(uniform(0)),
    /** Summits round the eye that catch clouds (`sky/cloud-peaks.ts`): xyz the summit, world metres, w how strongly it holds cloud, 0 none. */
    cloudPeaks: perFrame(uniformArray<'vec4'>(Array.from({ length: CLOUD_PEAKS }, () => new Vector4()), 'vec4')),
    /** The painted cloud sprites, two vec4 each, as `PaintedCloudList` in `sky/painted-clouds.ts` lays them out, farthest first. */
    paintedClouds: perFrame(uniformArray<'vec4'>(Array.from({ length: PAINTED_CLOUDS * 2 }, () => new Vector4()), 'vec4')),
    paintedCloudCount: perFrame(uniform(0, 'int')),
    /** The painted cloud atlas (`sky/cloud-atlas.ts`); clear until it has loaded. */
    paintedCloudAtlas: texture(clearSprite),
    paintedCloudAtlasFallback: clearSprite,
    /** Radians one screen pixel spans, for the sprites' texture level. */
    paintedCloudPixel: perFrame(uniform(0.001)),
    /** The sprites' light, `PaintedCloudLight` in `sky/painted-clouds.ts`: x, y the shade band's paint lightness, z the lit side's sun share, w the sun share scattered into shade. */
    paintedCloudLight: perFrame(uniform(new Vector4(AIR_LOOK.clouds.spriteBandFrom, AIR_LOOK.clouds.spriteBandTo, AIR_LOOK.clouds.spriteSun, 0))),
    /** x how far the sun and shade colours tint the sprites, y the share of the paint's own hue turned grey. */
    paintedCloudTint: perFrame(uniform(new Vector2(AIR_LOOK.clouds.spriteTint, 0))),
    /** The grey deck (`CloudDeck` in `sky/cloud-deck.ts`): x the share of the sky it closes, y its noise threshold, z its world Y, w its darkness. */
    cloudDeck: perFrame(uniform(new Vector4(0, 1, 3000, 0))),
    /** x the spread of the deck's painted values, y the sun leaking through its thin patches, z the noise above which it is painted dark, w 0 to 1 how far it is a storm's towering deck. */
    cloudDeckShape: perFrame(uniform(new Vector4(1, 0, 1, 0))),
    /** Drift of the cloud field: world metres along x and z, and metres its shape has risen (`CloudDrift` in `weather/wind.ts`). */
    cloudDrift: perFrame(uniform(new Vector3(0, 0, 0))),
    /** Drive Mode headlights projected onto roads and terrain: xyz world nose position, w intensity (0 when off). */
    carHeadlightPos: perFrame(uniform(new Vector4(0, 0, 0, 0))),
    /** Drive Mode headlight unit forward direction in world space (xyz). */
    carHeadlightDir: perFrame(uniform(new Vector4(0, 0, 1, 0))),
    carShadowPos: perFrame(uniform(new Vector4(0, 0, 0, 0))),
    carShadowAxis: perFrame(uniform(new Vector4(0, 1, 0, 0))),
    /** Ring buffer of soft-ground wheel track stamps: x, z world metres, z-depth (0..1), 0 unused. */
    carTracks: perFrame(uniformArray<'vec4'>(Array.from({ length: CAR_TRACK_STAMPS }, () => new Vector4(0, 0, 0, 0)), 'vec4')),
    /** 1 while at least one wheel track stamp is active; lets terrain and grass skip the loop when idle. */
    carTracksOn: perFrame(uniform(0)),
    dispose() {
      mountainShadowMap.dispose()
      noiseMap.dispose()
      cloudShadowMap.dispose()
      valleyFloorMap.dispose()
      starMap.dispose()
      cloudNoise.dispose()
      clearSprite.dispose()
    },
  }
}

export type FrameUniforms = ReturnType<typeof createFrameUniforms>
