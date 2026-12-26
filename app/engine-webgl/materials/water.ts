/**
 * The uniforms the reference engine's underwater effects share. The lakes
 * and rivers themselves are drawn by the WebGPU engine.
 */
import { Color, Vector2, Vector3, Vector4 } from 'three'
import { palette } from '../../engine/palette'

/** Lit houses whose streaks the old water shader drew. */
export const WATER_LIGHTS = 16

export type WaterUniforms = ReturnType<typeof createWaterUniforms>

export function createWaterUniforms() {
  return {
    uTime: { value: 0 },
    uSunDirection: { value: new Vector3(0, 1, 0) },
    uSunColor: { value: new Color(1, 1, 1) },
    uSkyZenith: { value: new Color(palette.skyZenithNoon) },
    uSkyHorizon: { value: new Color(palette.skyHorizonNoon) },
    uShallow: { value: new Color(palette.waterShallow) },
    uDeep: { value: new Color(palette.waterDeep) },
    uMilky: { value: new Color(palette.waterMilky) },
    uFoam: { value: new Color(palette.waterFoam) },
    uBed: { value: new Color(palette.waterBed) },
    uRiverShallow: { value: new Color(palette.riverShallow) },
    uRiverBed: { value: new Color(palette.riverBed) },
    uWaves: { value: 1 },
    uRain: { value: 0 },
    uNight: { value: 0 },
    uSecondLayer: { value: 1 },
    uLights: { value: Array.from({ length: WATER_LIGHTS }, () => new Vector4(0, 0, 0, 0)) },
    uLightColor: { value: new Color(palette.litWindow) },
    uLightPosition: { value: new Vector4(0, 0, 0, 0) },
    uLightPositionColor: { value: new Color(palette.dragonGlow) },
    uShadowDisc: { value: new Vector4(0, 0, 0, 0) },
    uUnderDeep: { value: new Color(palette.waterUnderDeep) },
    uUnderMilky: { value: new Color(palette.waterUnderMilky) },
    uUnderNow: { value: new Color(palette.waterUnderShallow) },
    uMud: { value: new Color(palette.lakeMud) },
    uAlgae: { value: new Color(palette.lakeAlgae) },
    uFrozen: { value: 0 },
    uIce: { value: new Color(palette.snow) },
    uIceBlue: { value: new Color(palette.glacier) },
    uWetStone: { value: new Color(palette.waterWetStone) },
    uMoonGlint: { value: new Color(palette.waterMoonGlint) },
    // x, y: unit direction the wind blows toward, world x and z; z: strength, 0 calm to 1 storm.
    uWind: { value: new Vector3(0.7, 0.7, 0.35) },
    uLakeDrift: { value: new Vector2() },
    uFineDrift: { value: new Vector2() },
    uPawDrift: { value: new Vector2() },
  }
}
