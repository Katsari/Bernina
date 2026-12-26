/**
 * The gouache air holds to the painter's colour rules: day skies and haze
 * in the palette's hues, a clear golden sky warm only round the sun, warm
 * light and cool blue-violet shadow tints at every hour, stronger at golden
 * hour and softer under grey weather.
 *
 *   npx tsx scripts/tests/air.test.ts
 */
import { COLOR_KEYS, hexToLinear, luminance, newColorSample, sampleColorScript, type Rgb } from '../../app/engine/lighting/color-script'
import { goldenShare, newPaintTints, paintTints } from '../../app/engine/lighting/paint-tint'
import { GROUND_ALBEDO, afterglowShare, alpenglowShare, lightOfHour, newHourLight } from '../../app/engine/lighting/hour-light'
import { sunPosition, newSunPosition } from '../../app/engine/lighting/sun-path'
import { AIR_LOOK } from '../../app/engine/painterly/look/air'
import { GOLDEN, KEY_TARGETS, SHADOW_HUE, SURFACES, WEATHER_TARGETS } from '../../app/engine/painterly/look/palette'
import { coldMorningFog, morningMist, seasonLook } from '../../app/engine/weather/season'
import { WindField } from '../../app/engine/weather/wind'
import { WEATHER, WEATHERS } from '../../app/engine/weather/director'
import { cloudLayerFor } from '../../app/engine/sky/cloud-layer'
import { skyRise } from '../../app/engine/sky/sky-gradient'
import { buildValleyFloor, fogOfHour, fogTopAbove, valleyFloorAt } from '../../app/engine/weather/valley-floor'
import { CLOUD_PEAKS, pickCloudPeaks, type CloudPeak } from '../../app/engine/sky/cloud-peaks'
import { PAINTED_CLOUDS, PaintedCloudField, highSunShare, newPaintedCloudList, newPaintedCloudLight, paintedCloudLight } from '../../app/engine/sky/painted-clouds'
import { CLOUD_ATLAS_PATH, CLOUD_SPRITES } from '../../app/engine/sky/cloud-atlas'
import { cloudNoiseTexels } from '../../app/engine/sky/cloud-noise'
import { MOON_RADIUS } from '../../app/engine/materials/nodes/lib/night-sky'
import { gladeHalfAngle, gladeShare, gladeSlope } from '../../app/engine/water/moon-glade'
import { FRAME_LOOK } from '../../app/engine/painterly/look/frame'
import { readFileSync } from 'node:fs'
import sharp from 'sharp'

let failed = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  ${detail}` : ''}`)
}

/** OKLab lightness, chroma and hue in degrees of a linear colour. */
function oklch(rgb: Readonly<Rgb>): { L: number; C: number; h: number } {
  const [r, g, b] = rgb
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return { L, C: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 }
}
const hexLch = (hex: number) => oklch(hexToLinear(hex))
const show = (c: { L: number; C: number; h: number }) => `L ${c.L.toFixed(2)} C ${c.C.toFixed(3)} h ${c.h.toFixed(0)}`
/** Hue within `[from - margin, to + margin]`, for ranges that may pass 360. */
function hueIn(h: number, range: readonly [number, number], margin = 0): boolean {
  const from = range[0] - margin
  const to = range[1] + margin
  return (h >= from && h <= to) || (h + 360 >= from && h + 360 <= to)
}

const key = (name: string) => COLOR_KEYS.find((k) => k.name === name)!
const GOLDEN_SHADE_HUE = KEY_TARGETS.golden!.shadow.h

// Skies are drawn before the tone map, so they may be deeper than the
// palette's on-screen range; hue is what carries through, so hue is checked.
for (const name of ['morning', 'noon', 'afternoon']) {
  const k = key(name)
  const zenith = hexLch(k.skyZenith)
  const horizon = hexLch(k.skyHorizon)
  const haze = hexLch(k.haze)
  check(`${name}: zenith in its key's sky hues (margin 15)`, hueIn(zenith.h, KEY_TARGETS[name]!.skyZenith.h, 15), show(zenith))
  check(`${name}: horizon in its key's horizon hues (margin 10)`, hueIn(horizon.h, KEY_TARGETS[name]!.skyHorizon.h, 10), show(horizon))
  check(`${name}: haze in the far ridges' hues`, hueIn(haze.h, SURFACES.farRidge.h), show(haze))
  check(`${name}: haze no more saturated than twice the far ridge`, haze.C <= 2 * SURFACES.farRidge.C[1], show(haze))
}
{
  const golden = key('golden')
  const zenith = hexLch(golden.skyZenith)
  const horizon = hexLch(golden.skyHorizon)
  const glow = hexLch(golden.glow)
  check('golden: clear blue-green sky away from the sun', hueIn(zenith.h, KEY_TARGETS.golden!.skyZenith.h) && hueIn(horizon.h, KEY_TARGETS.golden!.skyHorizon.h), `${show(zenith)} ${show(horizon)}`)
  check('golden: the glow round the sun is warm (margin 15)', hueIn(glow.h, GOLDEN.skyHorizon.h, 15) && golden.glowStrength >= 1, show(glow))
}
for (const k of COLOR_KEYS) {
  const shade = hexLch(k.shadowTint)
  if (k.name === 'golden') check('golden: shade hue teal', hueIn(shade.h, GOLDEN_SHADE_HUE), show(shade))
  else check(`${k.name}: shade hue is blue-violet`, hueIn(shade.h, SHADOW_HUE), show(shade))
}

{
  const sample = newColorSample()
  const tints = newPaintTints()
  const deg = Math.PI / 180
  const at = (hour: number, elevation: number, grey: number) => {
    sampleColorScript(hour, sample)
    paintTints(elevation, sample.shadowTint, sample.night, grey, tints)
    return { light: oklch(tints.light), shadow: oklch(tints.shadow), lightRgb: [...tints.light] as Rgb, veil: tints.veil }
  }
  const noon = at(13.4, 66 * deg, 0)
  const golden = at(20, 8 * deg, 0)
  const overcast = at(13.4, 66 * deg, 0.6)
  check('noon: lit sides lean warm', noon.lightRgb[0] > noon.lightRgb[2], show(noon.light))
  check('golden: lit sides warmer than at noon', golden.light.C > noon.light.C && golden.lightRgb[0] / golden.lightRgb[2] > noon.lightRgb[0] / noon.lightRgb[2], show(golden.light))
  check('golden: shadows more coloured than at noon', golden.shadow.C > noon.shadow.C, `${show(golden.shadow)} vs ${show(noon.shadow)}`)
  check('golden: shade veils more of a surface\'s own hue than at noon, overcast less', golden.veil > noon.veil && overcast.veil < noon.veil && golden.veil <= 1, `${golden.veil.toFixed(2)}, ${noon.veil.toFixed(2)}, ${overcast.veil.toFixed(2)}`)
  check('overcast: both tints softer than clear', overcast.light.C < noon.light.C && overcast.shadow.C < noon.shadow.C)
  let worst = ''
  let shadowCool = true
  let gentle = true
  for (let hour = 0; hour < 24; hour += 0.5) {
    for (const grey of [0, 0.5, 0.9]) {
      const t = at(hour, (60 * Math.sin(((hour - 7) / 14) * Math.PI)) * deg, grey)
      // Teal at golden hour, blue-violet otherwise.
      if (!hueIn(t.shadow.h, [GOLDEN_SHADE_HUE[0], SHADOW_HUE[1]])) {
        shadowCool = false
        worst = `${hour} h grey ${grey}: ${show(t.shadow)}`
      }
      if (t.light.C > 0.1 || t.shadow.C > 0.12) {
        gentle = false
        worst = `${hour} h grey ${grey}: lit ${show(t.light)} shade ${show(t.shadow)}`
      }
    }
  }
  check('shadow tints stay cool all day, in every weather: teal to blue-violet', shadowCool, worst)
  check('the tints are never over-saturated (chroma at most 0.1 lit, 0.12 shade)', gentle, worst)
  check('golden share: full low, none high, none after sunset', goldenShare(3 * deg) > 0.95 && goldenShare(40 * deg) === 0 && goldenShare(-6 * deg) === 0)
}

{
  const autumn = seasonLook('autumn')
  const peak = AIR_LOOK.valleyFog.coldPeak
  check('cold mornings: fog seas in autumn and winter at dawn', coldMorningFog(autumn, peak, 0) > 0.5 && coldMorningFog(seasonLook('winter'), peak, 0) > 0.5)
  check('cold mornings: none in summer, none by noon, none under grey weather',
    coldMorningFog(seasonLook('summer'), peak, 0) === 0 && coldMorningFog(autumn, 12, 0) === 0 && coldMorningFog(autumn, peak, 1) === 0)
}

{
  // Two summits on a rolling plain: one 4,000 m, one 3,400 m, and a 2,500 m hill that catches none.
  const offset = 400
  const bump = (x: number, z: number, cx: number, cz: number, top: number) => top * Math.exp(-((x - cx) ** 2 + (z - cz) ** 2) / (2 * 1500 ** 2))
  const heightAt = (x: number, z: number) => 1800 - offset + bump(x, z, 3000, -2000, 2200) + bump(x, z, -6000, 5000, 1600) + bump(x, z, 8000, 8000, 700)
  const peaks: CloudPeak[] = Array.from({ length: CLOUD_PEAKS }, () => ({ x: 0, y: 0, z: 0, hold: 0 }))
  pickCloudPeaks(heightAt, 0, 0, offset, peaks)
  const held = peaks.filter((p) => p.hold > 0)
  check('cloud peaks: both high summits found, highest first, the low hill left out', held.length === 2 && held[0]!.y > held[1]!.y,
    held.map((p) => `${Math.round(p.x)},${Math.round(p.z)} ${Math.round(p.y + offset)} m hold ${p.hold.toFixed(2)}`).join('; '))
  check('cloud peaks: each within a grid step of its summit', Math.hypot(held[0]!.x - 3000, held[0]!.z + 2000) <= AIR_LOOK.clouds.peakGrid && Math.hypot(held[1]!.x + 6000, held[1]!.z - 5000) <= AIR_LOOK.clouds.peakGrid)
  check('cloud peaks: the higher summit holds more cloud', held[0]!.hold > held[1]!.hold)
}

{
  // Alpenglow: the sun just over the horizon turns pink and orange; the high sun is left as it is.
  const sun = newSunPosition()
  let evening = 20
  for (let h = 20; h < 21.5; h += 1 / 120) if (sunPosition(h, sun).elevation * (180 / Math.PI) > 1.5) evening = h
  const light = newHourLight()
  lightOfHour(evening, light)
  const glow = oklch(light.keyLight)
  check('alpenglow: the low sun is in the alpenglow hues (margin 15)', hueIn(glow.h, GOLDEN.alpenglow.h, 15), `${evening.toFixed(2)} h, ${show(glow)}`)
  check('alpenglow: full just over the horizon, none at noon or after dusk', alpenglowShare((1.5 * Math.PI) / 180) > 0.95 && alpenglowShare((40 * Math.PI) / 180) === 0 && alpenglowShare((-3 * Math.PI) / 180) === 0)
}

{
  // One wind: gusts, clouds and particles move the same way, and all faster in a storm.
  const run = (weather: keyof typeof WEATHER) => {
    const field = new WindField()
    let sameWay = true
    for (let f = 0; f < 600; f++) {
      field.advance(0.1, WEATHER[weather], 15)
      const air = Math.hypot(field.airX, field.airZ)
      if (air > 1e-6 && Math.abs((field.airX * field.dirX + field.airZ * field.dirZ) / air - 1) > 1e-9) sameWay = false
    }
    return { field, sameWay, cloud: Math.hypot(field.clouds.x, field.clouds.z), air: Math.hypot(field.airX, field.airZ) }
  }
  const calm = run('clear')
  const storm = run('storm')
  check('wind: particles blow along the wind', calm.sameWay && storm.sameWay)
  check('wind: clouds drift downwind', calm.field.clouds.x * calm.field.dirX + calm.field.clouds.z * calm.field.dirZ > 0)
  check('wind: a storm moves clouds, gusts and particles faster', storm.cloud > 1.5 * calm.cloud && storm.air > 3 * calm.air && storm.field.strength > calm.field.strength,
    `clouds ${calm.cloud.toFixed(0)} and ${storm.cloud.toFixed(0)} m, particles ${calm.air.toFixed(1)} and ${storm.air.toFixed(1)} m/s`)
  check('wind: a fair afternoon carries particles gently, under 3 m/s', calm.air < 3, `${calm.air.toFixed(1)} m/s`)
}

{
  // Painted clouds: where the volumetric field has cloud, in the sets the hour and weather call for.
  const field = new PaintedCloudField(cloudNoiseTexels())
  const view = { x: 0, y: 2000, z: 0, forwardX: 1, forwardZ: 0, halfFov: 0.8 }
  const layer = (coverage: number) => ({ coverage, baseY: 3250, topY: 4450, towers: 0 })
  const none: CloudPeak[] = []
  const wind = { x: 1, z: 0 }
  const place = (coverage: number, sets: number[], drift = { x: 0, z: 0, evolve: 0 }, peaks = none) => {
    const list = field.update(view, drift, layer(coverage), peaks, wind, sets, newPaintedCloudList())
    return Array.from({ length: list.count }, (_, n) => ({
      x: list.data[n * 8]!, z: list.data[n * 8 + 2]!, sprite: list.data[n * 8 + 5]!, opacity: list.data[n * 8 + 6]!,
      distance: Math.hypot(list.data[n * 8]! - view.x, list.data[n * 8 + 1]! - view.y, list.data[n * 8 + 2]! - view.z),
    }))
  }
  check('painted clouds: a clear layer with no summits draws none', place(0, [1, 0, 0]).length === 0)
  const fair = place(0.3, [1, 0, 0])
  const overcast = place(1, [0, 0, 1])
  check('painted clouds: fair weather draws some, a closed sky more, never past the most', fair.length > 0 && overcast.length > fair.length && overcast.length <= PAINTED_CLOUDS,
    `${fair.length} and ${overcast.length} of ${PAINTED_CLOUDS}`)
  check('painted clouds: laid farthest first', overcast.every((c, i) => i === 0 || c.distance <= overcast[i - 1]!.distance + 1e-6))
  check('painted clouds: noon draws only noon sprites, grey only overcast ones', fair.every((c) => CLOUD_SPRITES[c.sprite]!.set === 'noon') && overcast.every((c) => CLOUD_SPRITES[c.sprite]!.set === 'overcast'))
  check('painted clouds: opacity 0 to 1', overcast.every((c) => c.opacity > 0 && c.opacity <= 1))
  const golden = place(0.3, [0.5, 0.5, 0])
  check('painted clouds: half golden crossfades both sets', golden.some((c) => CLOUD_SPRITES[c.sprite]!.set === 'golden') && golden.some((c) => CLOUD_SPRITES[c.sprite]!.set === 'noon'))
  // The cells ride the drift: sprites move with the field and keep their paintings.
  const moved = place(0.3, [1, 0, 0], { x: 4096 * 5, z: 0, evolve: 0 })
  const key = (list: typeof fair) => list.map((c) => `${Math.round(c.x)},${Math.round(c.z)},${c.sprite}`).sort().join(' ')
  check('painted clouds: a drift of one whole wrap brings the same clouds back', key(moved) === key(fair))
  const peak: CloudPeak[] = [{ x: 8000, y: 2600, z: 0, hold: 1 }]
  check('painted clouds: a summit that holds cloud gets one in a clear sky', place(0, [1, 0, 0], undefined, peak).length === 1)
}

{
  // Fair cumulus by day, as they look over the Alps: bright white tops, a
  // light grey base that is a narrow band of the cloud under a high sun, and
  // longer warm and cool shading only when the sun is low.
  const atlas = await sharp(new URL(`../../public${CLOUD_ATLAS_PATH}`, import.meta.url).pathname).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  const noonPaint: number[] = []
  for (const s of CLOUD_SPRITES) {
    if (s.set !== 'noon') continue
    for (let y = s.y; y < s.y + s.height; y++) {
      for (let x = s.x; x < s.x + s.width; x++) {
        const o = (y * atlas.info.width + x) * 4
        if (atlas.data[o + 3]! < 128) continue
        noonPaint.push(luminance([toLinear(atlas.data[o]! / 255), toLinear(atlas.data[o + 1]! / 255), toLinear(atlas.data[o + 2]! / 255)]))
      }
    }
  }
  noonPaint.sort((a, b) => a - b)
  const paintTop = noonPaint[Math.floor(noonPaint.length * 0.95)]!
  const paintBase = noonPaint[Math.floor(noonPaint.length * 0.1)]!
  const step = (a: number, b: number, x: number): number => {
    const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
    return t * t * (3 - 2 * t)
  }
  const c = AIR_LOOK.clouds
  const brightness = AIR_LOOK.sky.brightness
  const at = (hour: number, gloom = 0) => {
    const light = lightOfHour(hour, newHourLight())
    const sprites = paintedCloudLight(light.solar.y, gloom, light.look.night, newPaintedCloudLight())
    const sun = luminance(light.keyLight)
    const sky = luminance(light.skyFill)
    const lit = (sun * sprites.sun + sky) / Math.PI
    const shade = (sky * c.spriteSky + sun * sprites.scatter) / Math.PI
    const shadeShare = noonPaint.reduce((sum, l) => sum + 1 - step(sprites.bandFrom, sprites.bandTo, l), 0) / noonPaint.length
    const base = paintBase * shade
    return {
      sprites, shadeShare, top: paintTop * lit, base,
      snowInShade: 0.9 * sky / Math.PI,
      zenith: luminance(light.look.skyZenith) * brightness,
      horizon: luminance(light.look.skyHorizon) * brightness,
    }
  }
  const noon = at(13)
  check('fair clouds: at noon the lit top is far brighter than snow in shade', noon.top > 4 * noon.snowInShade, `${noon.top.toFixed(2)} against ${noon.snowInShade.toFixed(2)}`)
  check('fair clouds: at noon the lit top is the brightest thing in the sky, twice the horizon', noon.top > 2 * noon.horizon, `${noon.top.toFixed(2)} against ${noon.horizon.toFixed(2)}`)
  for (const hour of [10, 13, 17]) {
    const now = at(hour)
    check(`fair clouds: at ${hour}:00 shade covers 10 to 25 % of a cloud`, now.shadeShare >= 0.1 && now.shadeShare <= 0.25, now.shadeShare.toFixed(2))
    check(`fair clouds: at ${hour}:00 the base stays well above the sky's darkest blue`, now.base >= 1.2 * now.zenith, `${now.base.toFixed(2)} against ${now.zenith.toFixed(2)}`)
    check(`fair clouds: at ${hour}:00 the base still reads as shade, under half the top`, now.base < 0.5 * now.top, `${now.base.toFixed(2)} against ${now.top.toFixed(2)}`)
  }
  const morning = at(7.5)
  check('fair clouds: a low morning sun keeps the long shading, more than noon', morning.shadeShare >= 0.35 && morning.shadeShare > 2 * noon.shadeShare, `${morning.shadeShare.toFixed(2)} at 7:30`)
  check('fair clouds: the light grows steadily from low to high sun', highSunShare(Math.sin(0.1), 0, 0) < highSunShare(Math.sin(0.5), 0, 0) && highSunShare(Math.sin(0.5), 0, 0) < highSunShare(Math.sin(1.1), 0, 0))
  // Grey and wet decks keep their dark, heavy light; night keeps the moon's.
  const overcastGloom = Math.min(1, WEATHER.overcast.grey * 0.9)
  const grey = at(13, overcastGloom).sprites
  check('heavy clouds: an overcast deck keeps the low-sun light, no fair shine', grey.sun === c.spriteSun && grey.scatter === 0 && grey.bandFrom === c.spriteBandFrom && grey.bandTo === c.spriteBandTo, `gloom ${overcastGloom.toFixed(2)}`)
  check('heavy clouds: night takes none of the high sun\'s light', highSunShare(1, 0, 1) === 0)
  // Edge thinning: the opaque core is kept, the soft edge frays by the fibre under it.
  const thin = (alpha: number, fibre: number): number => alpha * step(fibre * c.edgeBreak, fibre * c.edgeBreak + 1 - c.edgeBreak, alpha)
  check('cloud edges: the opaque core never thins', [0, 0.5, 1].every((f) => thin(1, f) === 1))
  const spread = thin(0.6, 0) - thin(0.6, 1)
  check('cloud edges: a thin edge frays, from kept to mostly gone across the fibres', spread >= 0.4 && thin(0.6, 1) < 0.3, `${thin(0.6, 0).toFixed(2)} to ${thin(0.6, 1).toFixed(2)}`)
}

{
  // The large moon of a painted night, and stars the paint filter leaves as points.
  check('night: the moon is drawn about 0.016 rad in radius', MOON_RADIUS >= 0.015 && MOON_RADIUS <= 0.017, String(MOON_RADIUS))
  const k = FRAME_LOOK.kuwahara
  check('night: a star keeps its colour from a far lower lift than a lamp', k.starFrom > 0 && k.starFrom < k.starFull && k.starFull < k.lampFrom, `${k.starFrom} to ${k.starFull}, lamps from ${k.lampFrom}`)
  const kuwahara = readFileSync(new URL('../../app/engine/render/passes/kuwahara.ts', import.meta.url), 'utf8')
  check('night: the paint and its half-size upsample both keep the sky\'s stars', (kuwahara.match(/starKeep\(inputs, raw,/g) ?? []).length === 2 && kuwahara.includes('starlight: uniforms.starlight'))
}

{
  // The afterglow stays on high ground from golden hour to a few degrees after sunset; the morning mist lies in the valleys on clear mornings.
  const deg = Math.PI / 180
  check('afterglow: none under a high sun, some at golden hour, full just after sunset, gone in the deep twilight',
    afterglowShare(60 * deg) === 0 && afterglowShare(16 * deg) > 0 && afterglowShare(8 * deg) > 0.1 && afterglowShare(-0.5 * deg) > 0.99 && afterglowShare(-6 * deg) === 0,
    [60, 8, -0.5, -6].map((d) => afterglowShare(d * deg).toFixed(2)).join(' '))
  const hour = newHourLight()
  lightOfHour(21, hour)
  const glow = hour.alpenglow
  check('afterglow at sunset is warm, rose over blue', glow[0] > 0 && glow[0] > 1.3 * glow[2], glow.map((c) => c.toFixed(2)).join(' '))
  lightOfHour(13.4, hour)
  check('no afterglow at noon', hour.alpenglow.every((c) => c === 0))
  check('morning mist at dawn and morning, none at noon or under grey weather',
    morningMist(6.25, 0) > 0.15 && morningMist(8.5, 0) > 0.05 && morningMist(8.5, 0) < morningMist(6.25, 0) && morningMist(13.4, 0) === 0 && morningMist(6.25, 1) === 0,
    [6.25, 8.5, 13.4].map((h) => morningMist(h, 0).toFixed(2)).join(' '))
}

{
  // The water shows what the sky shows, never more: on still water the moon's reflected glow is no wider than its glow in the sky.
  const skyGlow = Math.acos(Math.pow(0.5, 1 / AIR_LOOK.sky.aureoleTightness))
  const still = gladeHalfAngle(gladeSlope(1, 0, 0))
  check('moon: reflected glow on still water no wider than the sky\'s', still <= skyGlow, `${(still * 180 / Math.PI).toFixed(2)} deg against ${(skyGlow * 180 / Math.PI).toFixed(2)} deg`)
  check('moon: reflected glow on still water at most twice the disc', still <= 2 * MOON_RADIUS, `${still.toFixed(4)} rad`)
  const breeze = gladeSlope(1, 0.3, 0)
  const storm = gladeSlope(3, 1, 1)
  check('moon: the glade grows with ripples, wind and gusts', still < breeze && breeze < storm && gladeSlope(1, 0.3, 1) > breeze)
  // Seen from the shore, the moon 20 degrees up: water 3 degrees farther along the view against 3 degrees to the side of its mirror point.
  const rad = Math.PI / 180
  const tiltTo = (azimuth: number, down: number, moonUp: number): number => {
    const eye = [-Math.sin(azimuth) * Math.cos(down), Math.sin(down), Math.cos(azimuth) * Math.cos(down)]
    const moon = [0, Math.sin(moonUp), -Math.cos(moonUp)]
    const h = eye.map((c, i) => c + moon[i]!)
    return (h[0]! ** 2 + h[2]! ** 2) / h[1]! ** 2
  }
  const along = gladeShare(tiltTo(0, 17 * rad, 20 * rad), breeze)
  const aside = gladeShare(tiltTo(3 * rad, 20 * rad, 20 * rad), breeze)
  check('moon: the glade is a column, reaching farther along the view than across it', along > 2 * aside, `${along.toFixed(3)} along, ${aside.toFixed(3)} across`)
}

{
  // Weather as drama, modelled at 13:00 on flat ground: the sun through the clouds' shadow against the sky's fill.
  const light = newHourLight()
  lightOfHour(13, light)
  const clouds = AIR_LOOK.clouds
  const sunOnFlat = luminance(light.keyLight) * light.key.y
  // Grey weather turns the sky's light grey and scales it by its grey level (`toGrey` in systems/weather).
  const greyed = (w: (typeof WEATHER)[keyof typeof WEATHER]) => 1 - w.grey + w.grey * w.greyLevel
  const fillOf = (w: (typeof WEATHER)[keyof typeof WEATHER]) => luminance(light.skyFill) * greyed(w) * w.sky
  const ratio = (name: keyof typeof WEATHER, depth: number) => (sunOnFlat * WEATHER[name].sun * (1 - depth)) / fillOf(WEATHER[name])
  const overcast = ratio('overcast', clouds.shadowDepth)
  const rain = ratio('rain', clouds.shadowDepth)
  const snow = ratio('snow', clouds.shadowDepthSnow)
  const stormDeck = ratio('storm', clouds.shadowDepthStorm)
  const stormGap = ratio('storm', 0)
  check('weather: overcast and rain light is shadowless', overcast <= WEATHER_TARGETS.greySunMost && rain <= WEATHER_TARGETS.greySunMost, `sun to sky ${overcast.toFixed(2)}, ${rain.toFixed(2)}`)
  check('weather: snowfall keeps only a soft key', snow <= WEATHER_TARGETS.snowSunMost, snow.toFixed(2))
  check('weather: a storm is shadowless under its deck and sunlit under a gap', stormDeck <= WEATHER_TARGETS.greySunMost && stormGap >= WEATHER_TARGETS.stormGapSunLeast, `${stormDeck.toFixed(2)} under the deck, ${stormGap.toFixed(2)} in a gap`)
  check('weather: clear sun still models the land', ratio('clear', 0) > 4 * WEATHER_TARGETS.stormGapSunLeast / 5, ratio('clear', 0).toFixed(2))
  // The storm deck overhead, as painted-clouds.ts lights it, against a meadow under the deck.
  const storm = WEATHER.storm
  const layer = cloudLayerFor(storm, 1, 400)
  const deck = luminance(light.look.skyHorizon) * greyed(storm) * AIR_LOOK.sky.brightness * (1 - layer.gloom * clouds.deckGloom) * clouds.deckLightStorm * clouds.deckBody * clouds.deckBaseStorm
  const meadow = (luminance(GROUND_ALBEDO) * (fillOf(storm) + sunOnFlat * storm.sun * (1 - clouds.shadowDepthStorm))) / Math.PI
  check('weather: a storm\'s sky is darker than the land under it', deck / meadow < WEATHER_TARGETS.stormSkyOverLandMost, `deck over meadow ${(deck / meadow).toFixed(2)}`)
  check('weather: no weather over-saturates', WEATHERS.every((w) => WEATHER[w].gradeSaturation <= WEATHER_TARGETS.gradeSaturationMost && WEATHER[w].gradeSaturation * Math.max(...COLOR_KEYS.map((k) => k.saturation)) <= WEATHER_TARGETS.gradeSaturationMost * 1.06),
    WEATHERS.map((w) => `${w} ${WEATHER[w].gradeSaturation}`).join(', '))

  // Valley fog: a flat top a few hundred metres over the floor of each valley, clear air on the slopes and passes above it.
  const [least, most] = WEATHER_TARGETS.fogTopAbove
  const tops = [5, 7, 9, 11, 13].map((h) => fogTopAbove(fogOfHour(h)))
  check('fog: the top stands a few hundred metres over the valley floor all morning', tops.every((t) => t >= least && t <= most), tops.map((t) => t.toFixed(0)).join(' '))
  check('fog: thickest at dawn, thinner by midday, thin in the afternoon', fogOfHour(6) === 1 && fogOfHour(13) < 0.6 && fogOfHour(16) < fogOfHour(13))
  // A valley 1000 m above sea level between ridges at 2500 m, and past z 4 km a high pass at 2250 m.
  const valley = (x: number, z: number): number => (z > 4000 ? 2250 : 1000 + Math.min(Math.abs(x) * 0.6, 1500)) - 400
  const grid = buildValleyFloor(valley, 0, 0, 16000, 400)
  const bottom = valleyFloorAt(grid, 0, -4000)
  const slope = valleyFloorAt(grid, 1500, -4000)
  const pass = valleyFloorAt(grid, 0, 7900)
  check('fog: the floor under the valley is the valley floor', Math.abs(bottom.floorY + 400 - 1000) < 60, `${(bottom.floorY + 400).toFixed(0)} m`)
  check('fog: a slope above the valley takes its valley\'s floor, so the top stays flat', Math.abs(slope.floorY - bottom.floorY) < 80, `${(slope.floorY + 400).toFixed(0)} m`)
  check('fog: deep valleys fill, a high pass stays clear', bottom.share > 0.95 && pass.share < 0.1, `${bottom.share.toFixed(2)}, pass ${pass.share.toFixed(2)} at ${(pass.floorY + 400).toFixed(0)} m`)
}

{
  // Winter: a low sun all day, so shadows run long and the light warms by mid-afternoon, while noon stays white and the day keeps its hours.
  const degrees = (radians: number) => (radians * 180) / Math.PI
  const summer = newHourLight()
  const winter = newHourLight()
  const highest = (light: typeof summer, share: number) => Math.max(...Array.from({ length: 121 }, (_, k) => degrees(lightOfHour(11 + k * 0.04, light, 0, share).solar.elevation)))
  const top = highest(winter, 1)
  check(`winter: the sun stands no higher than ${AIR_LOOK.winter.sunHighest} degrees`, Math.abs(top - AIR_LOOK.winter.sunHighest) < 0.5, `${top.toFixed(1)}, summer ${highest(summer, 0).toFixed(1)}`)
  const at = (hour: number, share: number, light: typeof summer) => lightOfHour(hour, light, 0, share).solar
  const sixteen = degrees(at(16, 1, winter).elevation)
  check('winter: the 16:00 sun is low, 20 to 32 degrees', sixteen >= 20 && sixteen <= 32, sixteen.toFixed(1))
  check('winter: noon stays white, the low afternoon sun turns warm', goldenShare(at(13.4, 1, winter).elevation) < 0.1 && goldenShare(at(16, 1, winter).elevation) > 0.15,
    `${goldenShare(at(13.4, 1, winter).elevation).toFixed(2)}, ${goldenShare(at(16, 1, winter).elevation).toFixed(2)}`)
  check('winter: the morning sun is cream, the rose comes only near sunset', alpenglowShare(at(10, 1, winter).elevation, 1) < 0.05 && alpenglowShare(at(19.4, 1, winter).elevation, 1) > 0.4,
    `${alpenglowShare(at(10, 1, winter).elevation, 1).toFixed(2)}, ${alpenglowShare(at(19.4, 1, winter).elevation, 1).toFixed(2)}`)
  const rise = (share: number) => Array.from({ length: 400 }, (_, k) => 4 + k * 0.01).find((hour) => at(hour, share, winter).elevation > 0) ?? 0
  const set = (share: number) => Array.from({ length: 400 }, (_, k) => 23 - k * 0.01).find((hour) => at(hour, share, winter).elevation > 0) ?? 0
  check('winter: sunrise and sunset keep the colour script\'s hours', Math.abs(rise(1) - rise(0)) < 0.02 && Math.abs(set(1) - set(0)) < 0.02)
  const a = at(16, 0, summer)
  const b = at(16, 1, winter)
  check('winter: the sun keeps its bearing', Math.abs(Math.atan2(a.x, -a.z) - Math.atan2(b.x, -b.z)) < 1e-6)
}

{
  // One pixel row at 1080p with a 60 degree view is about 0.001 of the view direction's height.
  const row = 0.001
  const soft = AIR_LOOK.sky.horizonSoft
  for (const curve of new Set(COLOR_KEYS.map((k) => k.skyCurve))) {
    let steepest = 0
    let rising = true
    for (let up = -0.02; up < 0.3; up += row / 4) {
      const step = skyRise(up + row, curve) - skyRise(up, curve)
      steepest = Math.max(steepest, step)
      if (step < -1e-9) rising = false
    }
    check(`sky curve ${curve}: no hard line at the horizon, at most 0.02 of the gradient per pixel row`, steepest <= 0.02, `${steepest.toFixed(4)}, a plain power curve ${(row ** curve).toFixed(3)}`)
    check(`sky curve ${curve}: flat at the horizon from above and below`, skyRise(row / 10, curve) < 1e-3 && skyRise(-0.1, curve) === 0)
    check(`sky curve ${curve}: rises all the way up`, rising)
    const slope = (f: (u: number) => number, u: number) => (f(u + 1e-6) - f(u - 1e-6)) / 2e-6
    check(`sky curve ${curve}: meets the power curve with its value and slope`,
      Math.abs(skyRise(soft - 1e-9, curve) - soft ** curve) < 1e-6 && Math.abs(slope((u) => skyRise(Math.min(u, soft - 1e-9), curve), soft - 2e-6) / (curve * soft ** (curve - 1)) - 1) < 0.01 && skyRise(0.4, curve) === 0.4 ** curve)
  }
}

console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
