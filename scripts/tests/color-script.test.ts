// Run with `npm run test:render`.
// The colour script and the physical base in Node: the sun's path over
// Ospizio Bernina on a summer day, its reddening near the horizon, the
// eight keys in order with sane values, the blend between keys, the night
// holding until before dawn, the sun-to-sky ratio at noon, the metered
// exposure keeping noon brighter than night, the moon and its phases,
// a shade fill that keeps hues true, and shaded walls that stay soft.
import { COLOR_KEYS, keysAround, luminance, newColorSample, sampleColorScript, type Rgb } from '../../app/engine/lighting/color-script'
import { meteredExposure } from '../../app/engine/lighting/exposure'
import { linearToOklab } from '../../app/engine/render/gouache-colour'
import { GROUND_BOUNCE_FLOOR, groundBounce, lightOfHour, newHourLight } from '../../app/engine/lighting/hour-light'
import { localSiderealTime, moonLitShare, moonPosition, newSunPosition, sunPosition, sunTransmittance } from '../../app/engine/lighting/sun-path'
import { decodeStars, starCells, STAR_CELLS_DEC, STAR_CELLS_RA } from '../../app/engine/sky/star-map'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const DEG = 180 / Math.PI
const sun = newSunPosition()

{
  // Mid July at 46.4 N: the sun rises about 05:50 and sets about 21:05 summer time, about 67 degrees up at solar noon.
  let rise = 0
  let set = 0
  let highest = -1
  let highestHour = 0
  for (let h = 3; h < 23; h += 1 / 60) {
    const up = sunPosition(h, sun).elevation
    if (!rise && up > 0) rise = h
    if (rise && !set && up < 0) set = h
    if (up > highest) {
      highest = up
      highestHour = h
    }
  }
  check('sunrise between 05:35 and 06:05', rise > 5.58 && rise < 6.08, rise.toFixed(2))
  check('sunset between 20:50 and 21:20', set > 20.83 && set < 21.33, set.toFixed(2))
  check('solar noon near 13:25 and about 66 degrees up', Math.abs(highestHour - 13.42) < 0.2 && Math.abs(highest * DEG - 66) < 2, `${highestHour.toFixed(2)} h, ${(highest * DEG).toFixed(1)} degrees`)
  sunPosition(highestHour, sun)
  check('the noon sun stands in the south (-z is north)', sun.z > 0 && Math.abs(sun.x) < 0.05, `${sun.x.toFixed(3)}, ${sun.z.toFixed(3)}`)
  sunPosition(8.5, sun)
  check('the morning sun stands in the east (+x)', sun.x > 0.5, sun.x.toFixed(2))
  check('the direction is a unit vector', Math.abs(Math.hypot(sun.x, sun.y, sun.z) - 1) < 1e-9)
}

{
  const high: [number, number, number] = [0, 0, 0]
  const low: [number, number, number] = [0, 0, 0]
  const gone: [number, number, number] = [0, 0, 0]
  sunTransmittance(60 / DEG, high)
  sunTransmittance(3 / DEG, low)
  sunTransmittance(-2 / DEG, gone)
  check('a high sun keeps most of its light', high.every((c) => c > 0.8), high.map((c) => c.toFixed(2)).join(' '))
  check('a low sun is dimmer and redder', low[0] < high[0] && low[0] / low[2] > 3 * (high[0] / high[2]), low.map((c) => c.toFixed(3)).join(' '))
  check('a sun below the horizon gives no light', gone.every((c) => c === 0))
}

{
  const hours = COLOR_KEYS.map((key) => key.hour)
  check('eight keys, in order through the day', COLOR_KEYS.length === 8 && hours.every((h, i) => i === 0 || h > hours[i - 1]!), hours.join(' '))
  check('keys are numbered 1 to 8', COLOR_KEYS.every((key, i) => key.order === i + 1))
  check('the anchors and night keep a neutral green grade', ['dawn', 'morning', 'sunset', 'night'].every((name) => {
    const key = COLOR_KEYS.find((k) => k.name === name)!
    return key.greenSaturation === 1 && key.greenValue === 1
  }))
  check('every key has sane numbers', COLOR_KEYS.every((key) =>
    key.hazeStart >= 0 && key.hazeHalf > 1000 && key.hazeHalfHeight > 100 && key.hazeBlue >= 0 && key.hazeBlue <= 1
    && key.saturation > 0.5 && key.saturation < 1.5 && key.contrast > 0.5 && key.contrast < 1.5 && Math.abs(key.exposureBias) <= 2
    && key.greenSaturation >= 1 && key.greenSaturation <= 2.5 && key.greenValue > 0.5 && key.greenValue <= 1
    && key.night >= 0 && key.night <= 1 && key.gradeShadows.every((c) => Math.abs(c) < 0.05) && key.gradeHighlights.every((c) => c > 0.8 && c < 1.2)))

  const sample = newColorSample()
  const noon = COLOR_KEYS.find((key) => key.name === 'noon')!
  const afternoon = COLOR_KEYS.find((key) => key.name === 'afternoon')!
  sampleColorScript((noon.hour + afternoon.hour) / 2, sample)
  check('halfway between two keys blends halfway', Math.abs(sample.hazeStart - (noon.hazeStart + afternoon.hazeStart) / 2) < 1e-6)
  sampleColorScript(noon.hour, sample)
  check('on a key the sample is that key', sample.saturation === noon.saturation && sample.hazeHalf === noon.hazeHalf)
  check('the night holds at 02:00', keysAround(2).a.name === 'night' && keysAround(2).t === 0)
  const before = keysAround(5.5)
  check('before dawn the night turns toward dawn', before.a.name === 'night' && before.b.name === 'dawn' && before.t > 0 && before.t < 1, before.t.toFixed(2))
  check('the blend is continuous across midnight', Math.abs(keysAround(23.99).t - keysAround(0.01).t) < 1e-6)
}

{
  const light = newHourLight()
  const exposureAt = (hour: number): { exposure: number; lit: number; ratio: number; keyUp: number } => {
    lightOfHour(hour, light)
    const key = luminance(light.keyLight)
    const fill = luminance(light.skyFill)
    const exposure = meteredExposure(key, light.key.y, fill, light.look.exposureBias)
    return { exposure, lit: (key * Math.max(light.key.y, 0) + fill) * exposure, ratio: key / fill, keyUp: light.key.y }
  }
  const noon = exposureAt(13.4)
  const night = exposureAt(22.25)
  // A deep royal blue sky gives less fill than a pale one; about 10 to 1 is a clear alpine noon.
  check('noon: the sun is 5 to 12 times the sky fill', noon.ratio > 5 && noon.ratio < 12, noon.ratio.toFixed(1))
  check('noon stays brighter than night on screen', noon.lit > 4 * night.lit, `${noon.lit.toFixed(2)} and ${night.lit.toFixed(2)}`)
  check('night: the moon is the key light, above the horizon', night.keyUp > 0.3)
  check('exposure within its limits all day', Array.from({ length: 96 }, (_, i) => exposureAt(i / 4).exposure).every((e) => e >= 0.1 && e <= 4))
  check('exposure falls as the light rises', meteredExposure(10, 1, 1, 0) < meteredExposure(1, 1, 0.1, 0))
}

{
  // The moon: a full moon stands opposite the sun, a new moon beside it; the first night's moon lights the night key.
  const moon = newSunPosition()
  sunPosition(0.5, sun)
  moonPosition(0.5, 0.5, moon)
  const opposite = sun.x * moon.x + sun.y * moon.y + sun.z * moon.z
  check('a full moon stands opposite the sun', opposite < -0.9, opposite.toFixed(2))
  sunPosition(13, sun)
  moonPosition(13, 0, moon)
  const beside = sun.x * moon.x + sun.y * moon.y + sun.z * moon.z
  check('a new moon stands by the sun', beside > 0.9, beside.toFixed(2))
  check('lit share: 0 new, 1 full, half at the quarters', moonLitShare(0) < 1e-9 && Math.abs(moonLitShare(0.5) - 1) < 1e-9 && Math.abs(moonLitShare(0.25) - 0.5) < 1e-9)
  const light = newHourLight()
  lightOfHour(22.25, light)
  check('the first night: the moon is up and is the key light', light.moon.elevation > 0.2 && luminance(light.keyLight) > 0.05, `${(light.moon.elevation * DEG).toFixed(1)} degrees`)
  check('the first night: stars out', light.starlight > 0.5, light.starlight.toFixed(2))
  lightOfHour(13.4, light)
  check('noon: no stars', light.starlight === 0)
  check('noon: the shade fill stays near neutral, blue under twice red', light.skyFill[2] < 2 * light.skyFill[0], light.skyFill.map((c) => c.toFixed(2)).join(' '))
  lightOfHour(22.25, light, 15)
  check('two weeks on the moon is new or down, and gives little light', luminance(light.keyLight) < 0.03, luminance(light.keyLight).toFixed(3))
}

{
  // The star catalogue and the sky's turn.
  const stars = decodeStars()
  const deg = (r: number) => (r * 180) / Math.PI
  const sirius = stars.reduce((best, star) => (star.v < best.v ? star : best))
  check('the catalogue holds the naked-eye sky, about 5,000 stars', stars.length > 4500 && stars.length < 5500, String(stars.length))
  check('its brightest star is Sirius, where it should be', Math.abs(deg(sirius.ra) - 101.29) < 0.2 && Math.abs(deg(sirius.dec) + 16.72) < 0.2 && sirius.v < -1.3,
    `${deg(sirius.ra).toFixed(2)}, ${deg(sirius.dec).toFixed(2)}, ${sirius.v.toFixed(2)}`)
  const polaris = stars.find((star) => deg(star.dec) > 89 && star.v < 2.2)
  check('Polaris sits by the north celestial pole', polaris !== undefined)
  const cells = starCells(stars)
  const u = Math.floor((sirius.ra / (2 * Math.PI)) * STAR_CELLS_RA)
  const w = Math.floor(((sirius.dec + Math.PI / 2) / Math.PI) * STAR_CELLS_DEC)
  check('Sirius has its cell of the star map', cells[(w * STAR_CELLS_RA + u) * 4 + 2] === Math.round((sirius.v + 2) * 30))
  const lst = deg(localSiderealTime(22.25)) / 15
  check('at 22:15 on 15 July the galactic centre (17.76 h) is near the meridian', Math.abs(lst - 17.76) < 1.5, `${lst.toFixed(2)} h`)
  const turned = localSiderealTime(22.25 + 23.9345) - localSiderealTime(22.25)
  check('the stars turn once in a sidereal day', Math.abs(Math.atan2(Math.sin(turned), Math.cos(turned))) < 0.002)
}

{
  // No key jumps: the sky, the haze and the lit ground change smoothly through the day, as the eye sees them after exposure.
  const light = newHourLight()
  const seen = (hour: number): number[] => {
    lightOfHour(hour, light)
    const exposure = meteredExposure(luminance(light.keyLight), light.key.y, luminance(light.skyFill), light.look.exposureBias)
    const lit = light.skyFill.map((v, i) => v + light.keyLight[i]! * Math.max(light.key.y, 0))
    return [light.look.skyZenith, light.look.skyHorizon, light.look.haze, lit].flatMap((c) => {
      const lab = linearToOklab(...(c.map((v) => v * exposure * 0.3) as Rgb))
      return [lab.L, lab.a, lab.b]
    })
  }
  const change = (a: number[], b: number[]): number => Math.max(...[0, 1, 2, 3].map((k) => Math.hypot(a[k * 3]! - b[k * 3]!, a[k * 3 + 1]! - b[k * 3 + 1]!, a[k * 3 + 2]! - b[k * 3 + 2]!)))
  let worst = 0
  let worstAt = 0
  for (let minute = 0; minute < 24 * 60; minute++) {
    const step = change(seen(minute / 60), seen((minute + 1) / 60))
    if (step > worst) {
      worst = step
      worstAt = minute / 60
    }
  }
  check('no game minute changes the look by more than 0.012 in OKLab', worst < 0.012, `${worst.toFixed(4)} at ${worstAt.toFixed(2)} h`)
  const seam = Math.max(...COLOR_KEYS.map((key) => change(seen(key.hour - 1e-4), seen(key.hour + 1e-4))))
  check('the look is continuous across every key', seam < 1e-3, seam.toExponential(1))
}

{
  // A wall in shade takes half the sky and half the ground under it (the
  // hemisphere fill at a level normal). Soft and cozy: never more than 3
  // stops under flat ground in the sun, at any time of day.
  const light = newHourLight()
  const bounce: Rgb = [0, 0, 0]
  let worst = 0
  let worstHour = 0
  let night = true
  for (let hour = 0; hour < 24; hour += 0.25) {
    lightOfHour(hour, light)
    groundBounce(light.keyLight, light.key.y, light.skyFill, bounce)
    const lit = luminance(light.keyLight) * Math.max(light.key.y, 0) + luminance(light.skyFill)
    const shade = 0.5 * luminance(light.skyFill) + 0.5 * luminance(bounce)
    const stops = Math.log2(lit / shade)
    if (stops > worst) {
      worst = stops
      worstHour = hour
    }
    for (let i = 0; i < 3; i++) if (bounce[i]! < GROUND_BOUNCE_FLOOR[i]!) night = false
  }
  check('a wall in shade stays within 3 stops of sunlit ground all day', worst <= 3, `worst ${worst.toFixed(2)} stops at ${worstHour.toFixed(2)} h`)
  check('the ground light never falls under the fixed fill dawn, dusk and night were set with', night)
}

if (failures > 0) {
  console.log(`${failures} failed`)
  process.exit(1)
}
console.log('all passed')
