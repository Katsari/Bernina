/**
 * Checks the volumetric clouds' data: the noise cube tiles and spans its
 * range, each weather gives the layer it should (a few fair-weather cumulus
 * when clear, more when partly cloudy, grey decks in rain, towers in a
 * storm), blends between weathers move smoothly, and the drift follows the
 * wind and wraps where the noise repeats.
 *
 * Run: npm run test:clouds
 */
import { CLOUD_NOISE_SIZE, cloudNoiseTexels } from '../../app/engine/sky/cloud-noise'
import { CLOUD_TILES, cloudLayerFor, type CloudWeather } from '../../app/engine/sky/cloud-layer'
import { CloudDrift, DRIFT_WRAP } from '../../app/engine/weather/wind'
import { WEATHER } from '../../app/engine/weather/director'
import { WORLD } from '../../app/engine/geo'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

// The noise cube.
const started = performance.now()
const texels = cloudNoiseTexels()
const noiseMs = performance.now() - started
const n = CLOUD_NOISE_SIZE
check('the noise cube builds in under 150 ms', noiseMs < 150, `${noiseMs.toFixed(0)} ms`)
const at = (x: number, y: number, z: number, c: number) => texels[((z * n + y) * n + x) * 4 + c]!
for (let c = 0; c < 4; c++) {
  let sum = 0
  let low = 255
  let high = 0
  for (let i = c; i < texels.length; i += 4) {
    sum += texels[i]!
    low = Math.min(low, texels[i]!)
    high = Math.max(high, texels[i]!)
  }
  const mean = sum / (texels.length / 4)
  check(`noise channel ${'rgba'[c]} spans its range`, high - low > 180 && mean > 60 && mean < 200, `${low} to ${high}, mean ${mean.toFixed(0)}`)
  // Across the wrap, neighbours differ no more than neighbours inside the cube.
  let inside = 0
  let across = 0
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) {
      inside += Math.abs(at(n / 2, a, b, c) - at(n / 2 - 1, a, b, c)) + Math.abs(at(a, n / 2, b, c) - at(a, n / 2 - 1, b, c)) + Math.abs(at(a, b, n / 2, c) - at(a, b, n / 2 - 1, c))
      across += Math.abs(at(0, a, b, c) - at(n - 1, a, b, c)) + Math.abs(at(a, 0, b, c) - at(a, n - 1, b, c)) + Math.abs(at(a, b, 0, c) - at(a, b, n - 1, c))
    }
  }
  check(`noise channel ${'rgba'[c]} tiles on every axis`, across < inside * 1.3, `step across the wrap ${(across / (3 * n * n)).toFixed(1)}, inside ${(inside / (3 * n * n)).toFixed(1)}`)
}

// The layer for each weather, by day.
const offset = WORLD.elevationOffset
const layer = (w: CloudWeather, day = 1) => ({ ...cloudLayerFor(w, day, offset) })
const clear = layer(WEATHER.clear)
const partly = layer({ ...WEATHER.clear, cloud: 0.6 })
const overcast = layer(WEATHER.overcast)
const rain = layer(WEATHER.rain)
const storm = layer(WEATHER.storm)
const fog = layer(WEATHER.fog)
const asl = (y: number) => Math.round(y + offset)
check('clear weather keeps a few fair-weather cumulus', clear.coverage > 0.2 && clear.coverage < 0.45, `coverage ${clear.coverage.toFixed(2)}`)
check('clear cumulus are heaped, not a deck', clear.stratus < 0.05 && clear.towers === 0)
check('clear cumulus bases between 3,600 and 4,200 m', asl(clear.baseY) >= 3600 && asl(clear.baseY) <= 4200, `${asl(clear.baseY)} to ${asl(clear.topY)} m`)
check('partly cloudy covers more than clear, less than overcast', partly.coverage > clear.coverage + 0.15 && partly.coverage < overcast.coverage, `${partly.coverage.toFixed(2)}`)
check('overcast and rain close the sky with a deck', overcast.coverage > 0.95 && rain.coverage > 0.95 && overcast.stratus > 0.9 && rain.stratus > 0.9)
check('rain decks sit low enough to hide Piz Bernina (4,049 m)', asl(rain.baseY) < 3100 && asl(rain.topY) > 4049, `${asl(rain.baseY)} to ${asl(rain.topY)} m`)
check('rain decks are darker and denser than fair cumulus', rain.gloom > 0.6 && rain.extinction > clear.extinction * 1.5, `gloom ${rain.gloom.toFixed(2)}`)
const snow = layer(WEATHER.snow)
check('snow decks are paler than rain decks', snow.gloom < rain.gloom * 0.5, `snow ${snow.gloom.toFixed(2)}, rain ${rain.gloom.toFixed(2)}`)
check('storms tower past 8,000 m', storm.towers === 1 && asl(storm.topY) > 8000 && storm.stratus === 0, `${asl(storm.baseY)} to ${asl(storm.topY)} m`)
check('fog days carry fewer cumulus than clear', fog.coverage < clear.coverage && fog.coverage > 0, `${fog.coverage.toFixed(2)}`)
const clearNight = layer(WEATHER.clear, 0)
const rainNight = layer(WEATHER.rain, 0)
check('fair cumulus thin out at night but stay for the moon', clearNight.coverage < clear.coverage * 0.7 && clearNight.coverage > clear.coverage * 0.4, `${clearNight.coverage.toFixed(2)}`)
check('a deck stays closed at night', rainNight.coverage > 0.95)

// A weather change moves every value smoothly.
const keys = ['cloud', 'rain', 'gust', 'grey'] as const
let largest = 0
for (const [from, to] of [[WEATHER.clear, WEATHER.storm], [WEATHER.clear, WEATHER.rain], [WEATHER.overcast, WEATHER.clear]] as const) {
  let last = layer(from)
  for (let s = 1; s <= 100; s++) {
    const t = s / 100
    const w = Object.fromEntries(keys.map((k) => [k, from[k] + (to[k] - from[k]) * t])) as unknown as CloudWeather
    const now = layer(w)
    largest = Math.max(largest, Math.abs(now.coverage - last.coverage), Math.abs(now.baseY - last.baseY) / 1000, Math.abs(now.topY - last.topY) / 6000, Math.abs(now.stratus - last.stratus))
    last = now
  }
}
check('a weather change moves the layer in small steps', largest < 0.05, `largest step ${largest.toFixed(3)} of the range`)

// Drift.
const drift = new CloudDrift()
for (let f = 0; f < 600; f++) drift.advance(0.1, 0.6, 0.8, 0)
check('clouds drift downwind at a calm few m/s', drift.x > 100 && drift.z > drift.x && Math.hypot(drift.x, drift.z) < 60 * 10, `${Math.round(Math.hypot(drift.x, drift.z))} m in 60 s`)
const stormDrift = new CloudDrift()
for (let f = 0; f < 600; f++) stormDrift.advance(0.1, 0.6, 0.8, 1)
check('storm clouds race', Math.hypot(stormDrift.x, stormDrift.z) > 4 * Math.hypot(drift.x, drift.z))
for (let f = 0; f < 100_000; f++) stormDrift.advance(1, 0.6, 0.8, 1)
check('the drift wraps within its range', Math.abs(stormDrift.x) < DRIFT_WRAP && Math.abs(stormDrift.z) < DRIFT_WRAP && stormDrift.evolve < DRIFT_WRAP)
check('every noise tile divides the wrap', Object.values(CLOUD_TILES).every((tile) => DRIFT_WRAP % tile === 0))

console.log(failures === 0 ? 'all clouds checks passed' : `${failures} clouds check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
