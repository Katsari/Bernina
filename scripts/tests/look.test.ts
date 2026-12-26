// Run with `npm run test:look`.
// The colour of shade, fog and water at each hour, worked out on the CPU from
// the same uniforms and constants the shaders read. The GLSL it mirrors:
// `RE_Direct_Toon` and `RE_IndirectDiffuse_Toon` and `lookAirDisplay` in
// `materials/look.ts`, and the
// body and mirror the reference engine's water shader had.
import { Color } from 'three'
import { lookUniforms, updateLook } from '../../app/engine-webgl/materials/look'
import { palette } from '../../app/engine/palette'
import { dayTimeOf, DaylightSample, sampleDaylight } from '../../app/engine/weather/daylight'
import { WATER_F0 } from '../../app/engine/water/surface'
import type { TimeOfDay } from '../../app/engine/api/state'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

/** Ramp steps of `getGradientMap` in `materials/index.ts`. */
const RAMP_SHADE = 0.5
const ramp = (x: number) => (x < 0.56 ? RAMP_SHADE : x < 0.7 ? 0.78 : 1)
const WORLD_FOG_DENSITY = 0.00011
const NOON_INTENSITY = 1.7

const saturation = (c: Color) => {
  const max = Math.max(c.r, c.g, c.b)
  return max > 0 ? (max - Math.min(c.r, c.g, c.b)) / max : 0
}
const luminance = (c: Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
const show = (c: Color) => '#' + c.getHexString()
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1)
  return t * t * (3 - 2 * t)
}

const light = new DaylightSample()
function setHour(time: TimeOfDay): DaylightSample {
  const dayTime = dayTimeOf(time)
  sampleDaylight(dayTime, light)
  updateLook(light, 0, dayTime, 1, 0, true, 1600, 900, 0, 0, 0)
  return light
}

/** Flat ground lit by the toon lights, in display (sRGB) values. */
function ground(hex: number): Color {
  const u = lookUniforms
  const r = ramp(light.sun.y * 0.5 + 0.5)
  const lit = smooth(RAMP_SHADE, 1, r)
  const tint = u.uLookCool.value.clone().lerp(u.uLookWarm.value, lit)
  const sun = light.sunLinear.clone().multiplyScalar(light.sunIntensity)
  const direct = sun.multiplyScalar(r).multiply(tint)
  const skyLight = light.horizonLinear.clone().lerp(light.zenithLinear, 0.5 * light.night).multiplyScalar(light.hemisphereIntensity)
  const sky = skyLight.multiply(u.uLookAmbient.value)
  return new Color(hex).multiplyScalar(1 / Math.PI).multiply(direct.add(sky)).convertLinearToSRGB()
}

/** Water seen from `height` metres above, calm, with the reflection image showing sky. */
function water(milky: number, height: number, dist: number): Color {
  const sunHere = light.sunLinear.clone().multiplyScalar(light.sunIntensity / NOON_INTENSITY)
  const clear = new Color(palette.waterShallow).lerp(new Color(palette.waterDeep), 0.9)
  const cloudy = new Color(palette.waterMilky).lerp(new Color(palette.waterShallow), 0.3)
  const body = clear.lerp(cloudy, milky)
  body.multiply(new Color().setScalar(0.35).add(sunHere.clone().multiplyScalar(0.65))).multiplyScalar(1 - 0.5 * light.night)
  const facing = height / Math.hypot(height, dist)
  const fresnel = WATER_F0 + (1 - WATER_F0) * (1 - facing) ** 5
  const sky = new Color(palette.skyHorizonNoon)
  sky.copy(light.horizonLinear).lerp(light.zenithLinear, facing ** 0.45)
  const calm = 0.22 * (1 - 0.4 * milky)
  const strength = Math.max(fresnel * (0.95 - 0.15 * milky), calm)
  return body.lerp(sky, strength).convertLinearToSRGB()
}

/** `lookAirDisplay` with the valley fog share given, in display values. */
function air(c: Color, dist: number, mistShare: number): Color {
  const u = lookUniforms
  const haze = (1 - Math.exp(-dist * u.uLookAir.value.x)) * u.uLookAir.value.y
  const fogColor = light.fogLinear.clone().convertLinearToSRGB()
  const fog = 1 - Math.exp(-((WORLD_FOG_DENSITY * dist) ** 2))
  return c.clone().lerp(u.uLookMist.value, mistShare).lerp(u.uLookHaze.value, haze).lerp(fogColor, fog)
}

// Fog and haze take the colour of the hour.
{
  const sky = (time: TimeOfDay) => {
    setHour(time)
    return { fog: light.fogLinear.clone().convertLinearToSRGB(), haze: lookUniforms.uLookHaze.value.clone(), mist: lookUniforms.uLookMist.value.clone() }
  }
  const limits: [TimeOfDay, number][] = [['dawn', 0.12], ['morning', 0.12], ['noon', 0.12], ['golden', 0.25], ['dusk', 0.15]]
  for (const [time, most] of limits) {
    const c = sky(time)
    const worst = Math.max(saturation(c.fog), saturation(c.haze), saturation(c.mist))
    check(`${time}: fog, haze and valley fog are not saturated`, worst <= most, `fog ${show(c.fog)} haze ${show(c.haze)} mist ${show(c.mist)}, most ${worst.toFixed(2)}`)
  }
  const golden = sky('golden')
  check('golden: fog and haze are warm', golden.fog.r > golden.fog.b && golden.haze.r >= golden.haze.b, `fog ${show(golden.fog)} haze ${show(golden.haze)}`)
  const noon = sky('noon')
  check('noon: fog is a grey-white', luminance(noon.fog) > 0.6 && saturation(noon.fog) < 0.08, show(noon.fog))
  const night = sky('night')
  check('night: fog is blue', night.fog.b > night.fog.r * 1.2, show(night.fog))
}

// Water in a valley seen from above is fogged like the ground and does not
// glow. Lago Bianco's milky water is brighter than its shore by nature.
for (const time of ['golden', 'noon'] as const) {
  setHour(time)
  const height = 1500
  const dist = 3000
  const mistShare = 0.5
  const around = Math.max(luminance(air(ground(palette.meadow), dist, mistShare)), luminance(air(ground(palette.scree), dist, mistShare)))
  for (const [name, milky, most] of [['clear', 0, 1.05], ['milky', 1, 1.2]] as const) {
    const ratio = luminance(air(water(milky, height, dist), dist, mistShare)) / around
    check(`${time}: ${name} water under valley fog is no brighter than the ground around it`, ratio <= most, `${ratio.toFixed(2)} of the ground, at most ${most}`)
  }
}

console.log(failures ? `\n${failures} failed` : '\nall passed')
process.exit(failures ? 1 : 0)
