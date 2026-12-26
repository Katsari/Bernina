/**
 * Two fetches of the shared noise: cheaper per vertex than hashing, and the
 * second, at a scale that does not divide the first, hides the tiling.
 */
import { Vector4 } from 'three'
import { GUST_AXIS, GUST_GROUP_SCALE, GUST_REACH, GUST_TILE_ACROSS, GUST_TILE_ALONG, WIND_SHOW_POWER, advanceGust, gustAt, type WindNoise } from '../../engine/weather/wind'

export { GUST_REACH, GUST_SPEED_CALM, GUST_SPEED_STORM, TREE_GUST_LEAN, windShow, type WindNoise } from '../../engine/weather/wind'

export const windUniforms = {
  /** Drift of the gusts (x along, y across the wind) and of the groups (z, w), in noise tiles, each wrapped at 1. */
  uGust: { value: new Vector4(0, 0, 0, 0) },
  uGustStrength: { value: 0.35 },
}

/** Needs `uLookNoise` declared before it. */
export const WIND_PARS = /* glsl */ `
  uniform vec4 uGust;
  uniform float uGustStrength;
  float windTexel(float s, float t, float fine) {
    vec4 c = textureLod(uLookNoise, vec2(s, t), 0.0);
    return mix(c.g, c.g * 0.7 + c.b * 0.3, fine);
  }
  // The gust at a world point, 0 to strength. u, v: the gust drift; gu, gv: the group drift.
  float windGustAt(float x, float z, float u, float v, float gu, float gv, float strength) {
    float s = (x * ${GUST_AXIS[0].toFixed(3)} + z * ${GUST_AXIS[1].toFixed(3)}) / ${GUST_TILE_ALONG.toFixed(1)};
    float t = (z * ${GUST_AXIS[0].toFixed(3)} - x * ${GUST_AXIS[1].toFixed(3)}) / ${GUST_TILE_ACROSS.toFixed(1)};
    float gust = windTexel(s - u, t - v, 1.0);
    float group = windTexel(s * ${GUST_GROUP_SCALE.toFixed(3)} - gu, t * ${GUST_GROUP_SCALE.toFixed(3)} - gv, 0.0);
    return strength * smoothstep(0.42, 0.8, gust * (0.45 + 1.1 * group));
  }
  float windShow(float s) {
    return pow(max(s, 0.0), ${WIND_SHOW_POWER.toFixed(2)});
  }
  float windGust(vec2 p) {
    return windGustAt(p.x, p.y, uGust.x, uGust.y, uGust.z, uGust.w, uGustStrength);
  }
`

/** Runs in `LOOK_GROUND`, where `gP`, `gGreen` and `gCol` are in scope. */
export const WIND_GROUND = /* glsl */ `
  if (gGreen > 0.0 && uGustStrength > 0.0) {
    float wFar = 1.0 - smoothstep(${(GUST_REACH * 0.6).toFixed(1)}, ${GUST_REACH.toFixed(1)}, length(vLookWorld - cameraPosition));
    if (wFar > 0.0) gCol *= 1.0 + windShow(windGust(gP)) * gGreen * wFar * vec3(0.24, 0.2, 0.08);
  }
`

export function addWindUniforms(uniforms: Record<string, { value: unknown }>): void {
  Object.assign(uniforms, windUniforms)
}

/**
 * @param strength 0 calm to 1 storm; 0 also stops the colour waves.
 * @param dirX, dirZ Unit direction the wind blows toward.
 */
export function updateWind(dt: number, strength: number, dirX: number, dirZ: number): void {
  advanceGust(windUniforms.uGust.value, dt, strength, dirX, dirZ)
  windUniforms.uGustStrength.value = strength
}

/** The GPU's `windGust` on the CPU; too slow for per-frame loops over many points. */
export function windGustCpu(noise: WindNoise, x: number, z: number): number {
  return gustAt(noise, windUniforms.uGust.value, windUniforms.uGustStrength.value, x, z)
}
