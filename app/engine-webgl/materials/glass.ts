import { Color } from 'three'
import { palette } from '../../engine/palette'

export const glassSky = {
  zenith: { value: new Color(palette.skyZenithNoon) },
  horizon: { value: new Color(palette.skyHorizonNoon) },
  night: { value: 0 },
  interior: { value: new Color(palette.litWindow) },
}

export function addGlassUniforms(uniforms: Record<string, { value: unknown }>): void {
  uniforms.uGlassZenith = glassSky.zenith
  uniforms.uGlassHorizon = glassSky.horizon
  uniforms.uGlassNight = glassSky.night
  uniforms.uGlassInterior = glassSky.interior
}

export const GLASS_FRAGMENT_PARS = /* glsl */ `
  uniform vec3 uGlassZenith;
  uniform vec3 uGlassHorizon;
  uniform float uGlassNight;
  uniform vec3 uGlassInterior;
`

/** After `emissivemap_fragment`; needs floats `glassMask` and `glassLit`, 0 to 1, in scope. */
export const GLASS_FRAGMENT = /* glsl */ `
  if (glassMask > 0.0) {
    vec3 glassView = normalize(vViewPosition);
    vec3 glassRay = reflect(-glassView, normal);
    float glassUp = inverseTransformDirection(glassRay, viewMatrix).y;
    vec3 glassSkyColour = mix(uGlassHorizon, uGlassZenith, smoothstep(0.0, 0.7, glassUp));
    glassSkyColour = mix(glassSkyColour, uGlassHorizon * 0.32, smoothstep(0.02, -0.2, glassUp));
    glassSkyColour += uGlassHorizon * 0.3 * exp(-abs(glassUp) * 24.0);
    #if NUM_DIR_LIGHTS > 0
      float glassSun = max(dot(glassRay, directionalLights[0].direction), 0.0);
      glassSkyColour += directionalLights[0].color * (pow(glassSun, 260.0) * 1.4 + pow(glassSun, 14.0) * 0.1);
    #endif
    float glassFacing = clamp(dot(glassView, normal), 0.0, 1.0);
    // Capped below a mirror, so tinted glass still reads dark next to the paint.
    float glassFresnel = 0.08 + 0.6 * pow(1.0 - glassFacing, 3.5);
    diffuseColor.rgb *= 1.0 - glassMask * (0.45 + 0.55 * glassFresnel);
    totalEmissiveRadiance += glassSkyColour * glassFresnel * glassMask * (0.85 - 0.5 * uGlassNight);
    totalEmissiveRadiance += uGlassInterior * (0.22 * glassLit * uGlassNight * (1.0 - glassFresnel) * glassMask);
  }
`
