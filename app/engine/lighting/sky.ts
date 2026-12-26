/**
 * The sky: the colour script's zenith-to-horizon gradient, the twilight band
 * on the horizon under the sun (which outlasts the sunset), the glow of the
 * key light through the haze as a soft painted halo, and on top the sun's disc, the moon with its
 * phase, the stars and the Milky Way, all behind the painted clouds
 * (`painted-clouds.ts`). The gradient, band and glow are also
 * what the atmosphere pass fades far ground toward, so ridges melt into the
 * sky behind them instead of into one flat fog colour.
 */
import { Fn, If, cameraProjectionMatrixInverse, cameraWorldMatrix, exp, float, getViewPosition, max, mix, pow, screenUV, select, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import { WORLD } from '../geo'
import { AIR_LOOK } from '../painterly/look/air'
import { hexToLinear } from './color-script'
import { moonDisc, nightSky } from '../materials/nodes/lib/night-sky'
import type { Node } from 'three/webgpu'
import type { FrameUniforms } from './frame-uniforms'

/** Cosine of the sun disc's angular radius, drawn about twice the real 0.27 degrees. */
const SUN_DISC_COS = 0.99996
/** How much brighter than the sun's light the disc is drawn, so it stays white after the tone map. */
const SUN_DISC_GAIN = 12
const skyLook = AIR_LOOK.sky
/** Linear sky radiance along a unit world `direction`: the gradient, the twilight band and the key light's glow. */
export function skyRadiance(uniforms: FrameUniforms) {
  const deepZenith = vec3(...hexToLinear(skyLook.deepZenith))
  return Fn(([direction]: [Node<'vec3'>]) => {
    const up = max(direction.y, 0)
    // Less air overhead the higher the eye, so the zenith deepens toward the peaks.
    const height = smoothstep(skyLook.deepFrom - WORLD.elevationOffset, skyLook.deepTo - WORLD.elevationOffset, uniforms.eyeHeight)
    const zenith = mix(vec3(1), deepZenith, height).mul(uniforms.skyZenith)
    const curve = uniforms.skyCurve
    // `sky/sky-gradient.ts` mirrors this curve for the tests.
    const x = up.div(skyLook.horizonSoft).min(1)
    const eased = pow(float(skyLook.horizonSoft), curve).mul(x).mul(x).mul(float(3).sub(curve).add(curve.sub(2).mul(x)))
    const rise = select(up.lessThan(skyLook.horizonSoft), eased, pow(max(up, skyLook.horizonSoft), curve))
    const gradient = mix(uniforms.skyHorizon, zenith, rise).mul(skyLook.brightness)
    // Under the horizon line, seen from high up, the sky turns into the far haze.
    const sky = mix(gradient, uniforms.hazeColor, float(1).sub(smoothstep(-0.25, 0, direction.y)))
    const flat = vec2(direction.x, direction.z).normalize()
    const solarFlat = vec2(uniforms.solarDirection.x, uniforms.solarDirection.z).normalize()
    const facing = max(flat.dot(solarFlat), 0)
    const band = pow(facing, 3).mul(exp(up.mul(-skyLook.glowFalloff)))
    // A soft painted halo, warm by day, round the key light, and a tight aureole on top.
    const keyCos = max(direction.dot(uniforms.sunDirection), 0)
    const halo = pow(keyCos, skyLook.haloTightness).mul(skyLook.halo).mul(mix(float(1), uniforms.airThickness.mul(skyLook.moonHalo), uniforms.night))
    const aureole = pow(keyCos, skyLook.aureoleTightness).mul(skyLook.aureole)
    const glow = vec3(1).mul(uniforms.paintLightTint).mul(halo).add(aureole).mul(uniforms.sunColor)
    // High-altitude Alpine sky deck: sparse wispy cirrus on clear days, richer altocumulus as cloud cover or low-sun builds.
    const dome = direction.xz.div(up.add(0.14)).mul(0.32).sub(uniforms.cloudDrift.xy.mul(0.000018))
    const warp = uniforms.cloudNoise.sample(vec3(dome.x.mul(0.55), uniforms.cloudDrift.z.mul(0.0001), dome.y.mul(0.55))).level(float(0)).rg
    const c1 = uniforms.cloudNoise.sample(vec3(dome.x.mul(1.8).add(warp.x.mul(0.42)), float(0.25), dome.y.mul(0.58).add(warp.y.mul(0.28)))).level(float(0)).r
    const c2 = uniforms.cloudNoise.sample(vec3(dome.x.mul(3.8).sub(warp.y.mul(0.28)), float(0.65), dome.y.mul(1.25).add(warp.x.mul(0.24)))).level(float(0)).g
    const fairSky = float(1).sub(uniforms.cloudGloom.mul(0.85)).mul(float(1).sub(uniforms.night.mul(0.85)))
    const lowSun = float(1).sub(smoothstep(0.05, 0.38, uniforms.sunDirection.y))
    const weatherBuild = smoothstep(0.18, 0.6, uniforms.cloudCover)
    const horizonFade = smoothstep(0.04, 0.24, up)
    const cirrus = smoothstep(0.66, 0.9, c1.mul(0.62).add(c2.mul(0.38))).mul(horizonFade).mul(fairSky).mul(mix(float(0.14), float(0.28), max(weatherBuild, lowSun)))
    // Broken high altocumulus wave cloudlets: light on clear noon, fuller at golden hour or partly cloudy weather.
    const altoPos = dome.mul(1.15).add(vec2(warp.y, warp.x).mul(0.35))
    const a1 = uniforms.cloudNoise.sample(vec3(altoPos.x, float(0.42), altoPos.y.mul(0.75))).level(float(0))
    const a2 = uniforms.cloudNoise.sample(vec3(altoPos.x.mul(2.4), float(0.78), altoPos.y.mul(2.1))).level(float(0))
    const altoPatch = smoothstep(0.58, 0.8, a1.r).mul(smoothstep(0.5, 0.82, a2.b.mul(0.6).add(a2.a.mul(0.4))))
    const alto = altoPatch.mul(smoothstep(0.08, 0.3, up)).mul(fairSky).mul(mix(float(0.1), float(0.34), max(weatherBuild, lowSun.mul(0.75))))
    const warmLight = vec3(1).mul(uniforms.sunColor).mul(uniforms.paintLightTint)
    const cirrusTint = mix(vec3(0.96, 0.98, 1), warmLight, float(0.35).add(lowSun.mul(0.45))).mul(skyLook.brightness)
    const altoShade = mix(uniforms.skyHorizon.mul(0.78), uniforms.skyGlow.mul(0.75).add(warmLight.mul(0.4)), lowSun)
    const altoLit = mix(altoShade, cirrusTint, smoothstep(0.35, 0.82, a2.r.add(keyCos.mul(0.25))))
    const highClouds = cirrusTint.mul(cirrus).add(altoLit.mul(alto))
    return sky.add(uniforms.skyGlow.mul(band)).add(glow).add(highClouds)
  })
}

/** For `Scene.backgroundNode`: the sky gradient, cirrus, sun disc, stars and moon; volumetric clouds composite in `cloudsPass`. */
export function skyBackground(uniforms: FrameUniforms) {
  const radiance = skyRadiance(uniforms)
  return Fn(() => {
    // From the pixel, not the background sphere's normal: three draws that sphere inside the near plane, and its normals reach the pixels nearly constant.
    const direction = cameraWorldMatrix.mul(vec4(getViewPosition(screenUV, float(1), cameraProjectionMatrixInverse), 0)).xyz.normalize()
    const sunCos = direction.dot(uniforms.solarDirection)
    // The disc follows the true sun; at night `sunColor` is the moon's light, drawn below.
    const sunUp = smoothstep(-0.02, 0, uniforms.solarDirection.y)
    const disc = uniforms.sunColor.mul(smoothstep(SUN_DISC_COS - 0.00002, SUN_DISC_COS, sunCos).mul(SUN_DISC_GAIN).mul(sunUp))
    // The night's work only after dark.
    const night = vec3(0).toVar()
    If(uniforms.starlight.greaterThan(0.001), () => {
      night.assign(nightSky(uniforms, direction).mul(uniforms.starlight))
    })
    // By day the moon is a pale disc, washed out by the blue in front of it.
    const moon = moonDisc(uniforms, direction, true).mul(uniforms.starlight.mul(0.8).add(0.2))
    return vec4(radiance(direction).add(disc).add(night).add(moon), 1)
  })()
}
