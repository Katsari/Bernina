// Run with `npm run test:weather`.
import { readStartOptions } from '../../app/engine/api/options'
import type { Weather } from '../../app/engine/api/state'
import { DayClock, dialToHour, formatHour, hourToDial, isNightHour, START_HOUR } from '../../app/engine/weather/clock'
import {
  cirrusAt,
  hoursToFront,
  LivingDay,
  planDay,
  TRANSITION_S,
  WEATHER,
  WEATHERS,
  windStrength,
  type WeatherParams,
} from '../../app/engine/weather/director'
import { LIVE_LAT, LIVE_LON, LIVE_URL, LiveFeed, liveStatus, mapOpenMeteo } from '../../app/engine/weather/live'
import { paintedCover } from '../../app/engine-webgl/materials/look'
import { dayTimeOf, sampleDaylight, DaylightSample } from '../../app/engine/weather/daylight'
import { createNightSkyState, GALACTIC, moonVisibility, nightSkyAt, SKY_LAT, starVisibility } from '../../app/engine-webgl/weather/night-sky'
import { seasonLook, seasonSnowline, WINTER_SNOWLINE } from '../../app/engine/weather/season'
import { STREAK_COUNT, streakStrength } from '../../app/engine/weather/streaks'
import { CURL, curlDistanceFade, curlPoint, curlRate, curlShape, curlSize, curlsShown, curlTotalTurn, curlWindow, refPixel, windExposure, windwardRise } from '../../app/engine/weather/curls'
import { curlTints, WindCurls, type CurlAir } from '../../app/engine/systems/weather/curls'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { PerspectiveCamera } from 'three/webgpu'
import { createOverlay } from '../../app/engine/render/overlay'
import { daylightShare, windowLight, WINDOW_DAY_MOST } from '../../app/engine/weather/window-light'
import { lightOfHour, newHourLight } from '../../app/engine/lighting/hour-light'
import { luminance } from '../../app/engine/lighting/color-script'
import { readWindFxOn, writeWindFxOn } from '../../app/data/wind-fx'
import { cruiseSpeed, FEEL } from '../../app/engine/flight/flyer'
import { CURTAIN_COUNT, curtainOpacity, curtainProfile, curtainShade, curtainsWanted, curtainTop, estimateCurtainView, estimateRainView, rainDensity, type RainView } from '../../app/engine/weather/rain'

/** The scene's clear-day FogExp2 density, as `app/engine-webgl/index.ts` sets it. */
const WORLD_FOG_DENSITY = 0.00011

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}
const pct = (x: number) => `${(x * 100).toFixed(1)}%`

{
  const clock = new DayClock(0, true)
  let seconds = 0
  let night = 0
  while (clock.day === 0) {
    if (isNightHour(clock.hour)) night++
    clock.advance(1)
    seconds++
  }
  check('a full day lasts about 30 minutes', Math.abs(seconds - 1800) <= 60, `${(seconds / 60).toFixed(1)} min`)
  // 7.5 night hours at twice the speed of 16.5 day hours.
  const nightShare = night / seconds
  check('night passes twice as fast as day', Math.abs(nightShare - 7.5 / 2 / (16.5 + 7.5 / 2)) < 0.01, `night ${pct(nightShare)} of real time`)
  check('the game starts near 09:00, in the morning light', START_HOUR === 9 && Math.abs(hourToDial(START_HOUR) - 0.2) < 1e-9)
  let worst = 0
  for (let h = 0; h < 24; h += 1 / 60) {
    // 1.1 is the same light as 0, where the dial restarts at 05:45.
    const d = Math.abs(hourToDial(h + 1 / 60) - hourToDial(h))
    worst = Math.max(worst, Math.min(d, 1.1 - d))
  }
  check('the light dial never jumps, midnight and dawn included', worst < 0.01, `largest step a minute ${worst.toFixed(4)}`)
  let roundTrip = 0
  for (let d = 0; d <= 1; d += 0.01) roundTrip = Math.max(roundTrip, Math.abs(hourToDial(dialToHour(d)) - d))
  check('the slider and the clock agree', roundTrip < 1e-9, roundTrip.toExponential(1))
  check('clock format', formatHour(9.5) === '09:30' && formatHour(23.999) === '23:59' && formatHour(24) === '00:00')
}

const SEED = 20260923
const DAYS = 20
const PARAM_KEYS = Object.keys(WEATHER.clear) as (keyof WeatherParams)[]
const span = {} as Record<keyof WeatherParams, number>
for (const key of PARAM_KEYS) {
  const values = WEATHERS.map((w) => WEATHER[w][key])
  span[key] = Math.max(...values) - Math.min(...values)
}

interface Run {
  seconds: Record<Weather, number>
  fogMorning: number
  stormHours: number[]
  segments: { weather: Weather; seconds: number }[]
  showerDays: Set<number>
  worstRate: { key: string; ratio: number }
  trace: number[]
}

function simulate(seed: number): Run {
  const day = new LivingDay({ hour: 0, weather: 'clear', seed, flowing: true, changing: true })
  const seconds = { clear: 0, fog: 0, overcast: 0, rain: 0, snow: 0, storm: 0 } as Record<Weather, number>
  let fogMorning = 0
  const stormHours: number[] = []
  const segments: { weather: Weather; seconds: number }[] = []
  const showerDays = new Set<number>()
  const worstRate = { key: '', ratio: 0 }
  const trace: number[] = []
  const last = { ...day.params }
  let segment = { weather: day.target, seconds: 0 }
  while (day.clock.day < DAYS) {
    day.update(1)
    const w = day.target
    seconds[w]++
    if (w === 'fog' && day.clock.hour >= 2 && day.clock.hour < 12) fogMorning++
    if (w === 'storm') stormHours.push(day.clock.hour)
    if (w === 'rain' || w === 'storm') showerDays.add(day.clock.day)
    if (w !== segment.weather) {
      segments.push(segment)
      segment = { weather: w, seconds: 0 }
    }
    segment.seconds++
    for (const key of PARAM_KEYS) {
      // Per second, against the steepest a smoothstep over the transition allows.
      const ratio = span[key] > 0 ? Math.abs(day.params[key] - last[key]) / (span[key] / TRANSITION_S * 1.5) : 0
      if (ratio > worstRate.ratio) {
        worstRate.ratio = ratio
        worstRate.key = key
      }
      last[key] = day.params[key]
    }
    trace.push(day.params.fog, day.params.cloud)
  }
  segments.push(segment)
  return { seconds, fogMorning, stormHours, segments, showerDays, worstRate, trace }
}

const run = simulate(SEED)
const total = Object.values(run.seconds).reduce((a, b) => a + b, 0)
const share = (w: Weather) => run.seconds[w] / total
console.log(`  shares over ${DAYS} days: ${WEATHERS.map((w) => `${w} ${pct(share(w))}`).join(', ')}`)
check('clear weather most of the time', share('clear') > 0.45, pct(share('clear')))
check('valley fog on many mornings', share('fog') > 0.08 && share('fog') < 0.35, pct(share('fog')))
check('fog mostly in the morning', run.fogMorning / Math.max(run.seconds.fog, 1) > 0.9, `${pct(run.fogMorning / Math.max(run.seconds.fog, 1))} between 02:00 and 12:00`)
check('storms only in the afternoon', run.stormHours.every((h) => h >= 13 && h <= 20),
  run.stormHours.length ? `from ${formatHour(Math.min(...run.stormHours))} to ${formatHour(Math.max(...run.stormHours))}` : 'no storm in these 20 days')
check('snow rare', share('snow') < 0.05, pct(share('snow')))
check('a shower or storm on about one day in three or four', run.showerDays.size >= 3 && run.showerDays.size <= 10, `${run.showerDays.size} of ${DAYS} days`)
const inner = run.segments.slice(1, -1)
const shortest = inner.reduce((a, b) => (b.seconds < a.seconds ? b : a))
check('each weather lasts several minutes', shortest.seconds >= 150, `shortest ${shortest.weather}, ${(shortest.seconds / 60).toFixed(1)} min`)
check('no number changes faster than the transition allows', run.worstRate.ratio <= 1.001, `worst ${run.worstRate.key} at ${run.worstRate.ratio.toFixed(3)} of the limit`)

{
  const N = 2000
  let showers = 0
  let snow = 0
  let fog = 0
  let overcast = 0
  let storms = 0
  let stormOutside = 0
  for (let d = 0; d < N; d++) {
    const plan = planDay(SEED, d).steps
    plan.forEach((step, i) => {
      if (step.weather !== 'storm') return
      storms++
      const end = plan[i + 1]?.at ?? 24
      if (step.at < 13 || end > 20) stormOutside++
    })
    const steps = plan.map((s) => s.weather)
    if (steps.includes('rain') || steps.includes('storm')) showers++
    if (steps.includes('snow')) snow++
    if (steps.includes('fog')) fog++
    if (steps.includes('overcast')) overcast++
  }
  check('over 2000 days: showers or storms on 1 in 3 to 1 in 4', showers / N > 0.22 && showers / N < 0.36, pct(showers / N))
  check('over 2000 days: snow on few days', snow / N < 0.1, pct(snow / N))
  check('over 2000 days: morning fog on most days', fog / N > 0.45 && fog / N < 0.75, pct(fog / N))
  check('over 2000 days: every storm between 13:00 and 20:00', storms > 100 && stormOutside === 0, `${storms} storms, ${stormOutside} outside`)
  check('over 2000 days: overcast now and then', overcast / N > 0.08 && overcast / N < 0.3, pct(overcast / N))
}

{
  const again = simulate(SEED)
  const other = simulate(SEED + 1)
  const same = again.trace.length === run.trace.length && again.trace.every((v, i) => v === run.trace[i])
  const differs = other.trace.some((v, i) => v !== run.trace[i])
  check('a seed reproduces the same days', same)
  check('another seed gives other days', differs)
}

{
  const cases: [string, boolean][] = [
    ['', false],
    ['?living=1', true],
    ['?preset=poschiavo&living=1', true],
    ['?time=noon', false],
    ['?weather=fog', false],
  ]
  for (const [search, living] of cases) check(`URL "${search}": ${living ? 'living' : 'pinned'}`, readStartOptions(search).living === living)
  const options = readStartOptions('?time=morning&weather=fog')
  const day = new LivingDay({ hour: dialToHour(dayTimeOf(options.time)), weather: options.weather, seed: SEED, flowing: options.living, changing: options.living })
  const hour = day.clock.hour
  const before = { ...day.params }
  for (let s = 0; s < 3 * 3600; s++) day.update(1)
  check('pinned by the URL: the clock holds for three hours', day.clock.hour === hour && day.clock.day === 0)
  check('pinned by the URL: the weather holds', day.target === 'fog' && PARAM_KEYS.every((k) => day.params[k] === before[k]))
  check('pinned by the URL: the fog weather is what it asked for', day.params.valley === 1)
  check('fog is a weather in the URL, clear without one', readStartOptions('?weather=fog').weather === 'fog' && readStartOptions('?weather=hail').weather === 'clear')
}

{
  const day = new LivingDay({ hour: 14, weather: 'clear', seed: SEED, flowing: true, changing: true })
  day.pin('snow')
  for (let s = 0; s < 600; s++) day.update(1)
  check('the weather slider pins its weather', day.target === 'snow' && !day.changing)
  check('snow brings the snowline down within two minutes', day.snowCover === 1)
  day.setChanging(true)
  day.update(1)
  check('"changing" hands the weather back to the plan', day.target !== 'snow' || planDay(SEED, 0).steps.some((s) => s.weather === 'snow'))
  const flowing = new LivingDay({ hour: 9, weather: 'clear', seed: SEED, flowing: true, changing: true })
  flowing.setDial(1)
  flowing.update(1)
  check('the time slider jumps and the clock carries on', flowing.clock.hour > 22.25 && flowing.clock.hour < 22.3, formatHour(flowing.clock.hour))
}

{
  const sample = (code: number, cover?: number) => ({
    latitude: 46.41,
    longitude: 10.02,
    current: { time: '2026-09-23T14:30', interval: 900, weather_code: code, ...(cover === undefined ? {} : { cloud_cover: cover }) },
  })
  const cases: [unknown, Weather | null, number | null, string][] = [
    [sample(0, 5), 'clear', 0.05, 'clear sky'],
    [sample(2, 60), 'clear', 0.6, 'partly cloudy'],
    [sample(3, 100), 'overcast', 1, 'overcast'],
    [sample(45, 100), 'fog', 1, 'fog'],
    [sample(61, 90), 'rain', 0.9, 'light rain'],
    [sample(81), 'rain', 1, 'showers'],
    [sample(73, 100), 'snow', 1, 'snow'],
    [sample(95, 100), 'storm', 1, 'thunderstorm'],
    [{ error: true, reason: 'bad request' }, null, null, ''],
    [null, null, null, ''],
    [{ current: { weather_code: 'x' } }, null, null, ''],
  ]
  for (const [json, weather, cloud, words] of cases) {
    const got = mapOpenMeteo(json)
    const ok = weather === null ? got === null : got !== null && got.weather === weather && Math.abs(got.cloud - cloud!) < 1e-9 && got.words === words
    check(`Open-Meteo: ${JSON.stringify((json as { current?: unknown } | null)?.current ?? json)} -> ${weather ?? 'nothing'}`, ok, got ? `${got.weather} ${got.cloud} ${got.words}` : 'null')
  }
  const reading = mapOpenMeteo(sample(61, 90))
  check('status line', liveStatus('14:32', reading, false) === 'Live: 14:32, light rain at Ospizio Bernina', liveStatus('14:32', reading, false))
  const params = new URL(LIVE_URL).searchParams
  check('the request sends only the fixed coordinates of the pass',
    params.get('latitude') === String(LIVE_LAT) && params.get('longitude') === String(LIVE_LON) &&
    [...params.keys()].sort().join() === 'current,latitude,longitude,timezone', [...params.keys()].join())
}

{
  const ok = (async () => new Response(JSON.stringify({ current: { weather_code: 95, cloud_cover: 100 } }), { status: 200 })) as typeof fetch
  const down = (async () => {
    throw new TypeError('offline')
  }) as typeof fetch
  const feed = new LiveFeed(ok)
  feed.setOn(true, new Date('2026-07-01T12:00:00Z'))
  feed.update(1)
  await new Promise((resolve) => setTimeout(resolve, 10))
  check('live: a reply sets the weather', feed.reading?.weather === 'storm' && !feed.failed)
  check('live: Zurich is two hours ahead in summer', feed.hour(Date.parse('2026-07-01T12:30:00Z')) === 14.5, String(feed.hour(Date.parse('2026-07-01T12:30:00Z'))))
  const offline = new LiveFeed(down)
  offline.setOn(true)
  offline.update(1)
  await new Promise((resolve) => setTimeout(resolve, 10))
  check('live: offline falls back to the simulated day', offline.reading === null && offline.failed)
  const day = new LivingDay({ hour: 14, weather: 'clear', seed: SEED, flowing: false, changing: true })
  day.live = feed.reading
  for (let s = 0; s < 200; s++) day.update(1)
  check('live: the reading drives the weather', day.target === 'storm' && day.params.gust === 1)
  day.live = offline.reading
  day.update(1)
  const planned = day.target
  check('live: with no reading the plan takes over again', planned !== 'storm' || planDay(SEED, 0).steps.some((s) => s.weather === 'storm'))
}

{
  const TIRANO = 430
  const summerLine = 2800
  check('seasons: summer keeps the weather snowline', seasonSnowline('summer', summerLine) === summerLine && seasonSnowline('autumn', summerLine) === summerLine)
  check('seasons: winter snow down to every valley floor, under Tirano', seasonSnowline('winter', summerLine) < TIRANO && WINTER_SNOWLINE < TIRANO, `${seasonSnowline('winter', summerLine)} m`)
  check('seasons: a snowfall lower still is kept in winter', seasonSnowline('winter', 200) === 200)
  const summer = seasonLook('summer')
  const autumn = seasonLook('autumn')
  const winter = seasonLook('winter')
  check('seasons: summer is the world as before', summer.autumn === 0 && summer.winter === 0 && summer.grass && summer.flowers && !summer.frozen && summer.trackSnow === 0 && summer.cows)
  check('seasons: autumn colours the larches and meadows, flowers over, cows out', autumn.autumn === 1 && autumn.grass && !autumn.flowers && !autumn.frozen && autumn.cows)
  check('seasons: winter freezes the lakes, snows on the line, hides grass and flowers, no cows', winter.winter === 1 && winter.frozen && winter.trackSnow === 1 && !winter.grass && !winter.flowers && !winter.cows)
  check('first flight: ?introAt= reads seconds', readStartOptions('?introAt=12.5').introAt === 12.5 && readStartOptions('?introAt=-1').introAt === null && readStartOptions('').introAt === null)
}

{
  const light = new DaylightSample()
  // Cover as the frame loop builds it: `updateLook`, then `shapeLook` raising it.
  const sky = (time: 'noon' | 'dusk' | 'night', weather: Weather) => {
    const dayTime = dayTimeOf(time)
    const w = WEATHER[weather]
    const cover = Math.max(paintedCover(w.fog, dayTime), w.cloud)
    const night = sampleDaylight(dayTime, light).night
    return { stars: starVisibility(night, cover, w.fog), moon: moonVisibility(night, cover, w.fog) }
  }
  const noon = sky('noon', 'clear')
  const dusk = sky('dusk', 'clear')
  const night = sky('night', 'clear')
  check('night sky: no stars and no moon at noon', noon.stars === 0 && noon.moon === 0)
  check('night sky: stars partly in at dusk', dusk.stars > 0.1 && dusk.stars < 0.8, dusk.stars.toFixed(2))
  check('night sky: all stars and the moon on a clear night', night.stars > 0.99 && night.moon > 0.99, `${night.stars.toFixed(2)}, ${night.moon.toFixed(2)}`)
  for (const weather of ['overcast', 'rain', 'snow', 'storm'] as Weather[]) {
    const covered = sky('night', weather)
    check(`night sky: nothing shows through ${weather}`, covered.stars === 0 && covered.moon === 0)
  }
  check('night sky: stars over a valley fog layer', sky('night', 'fog').stars > 0.8, sky('night', 'fog').stars.toFixed(2))

  const state = createNightSkyState()
  const at = (iso: string) => nightSkyAt(Date.parse(iso), state)
  const altAz = (v: readonly number[]) => [
    (Math.asin(v[1]!) * 180) / Math.PI,
    (((Math.atan2(v[0]!, -v[2]!) * 180) / Math.PI) + 360) % 360,
  ] as const
  // Phases from the published times (UTC).
  const full = at('2024-01-25T17:54Z').moonLit
  check('moon: full on 2024-01-25 17:54 UTC', full > 0.99, full.toFixed(3))
  const fresh = at('2024-04-08T18:21Z').moonLit
  check('moon: new on 2024-04-08 18:21 UTC, the eclipse', fresh < 0.01, fresh.toFixed(3))
  const quarter = at('2024-01-18T03:53Z')
  check('moon: half lit and waxing at first quarter, 2024-01-18 03:53 UTC', Math.abs(quarter.moonLit - 0.5) < 0.04 && quarter.waxing, quarter.moonLit.toFixed(3))
  // A waxing moon in the evening stands south, lit on its west side, toward the set sun.
  at('2024-01-18T18:00Z')
  const m = state.moonDir
  const s = state.sunDir
  const along = s[0] * m[0] + s[1] * m[1] + s[2] * m[2]
  const litWest = s[0] - m[0] * along < 0
  const [qAlt, qAz] = altAz(m)
  check('moon: the evening quarter moon is lit on its west side', litWest, `alt ${qAlt.toFixed(0)}, az ${qAz.toFixed(0)}`)
  // The January full moon rises in the east at dusk and crosses the meridian high at midnight.
  const [rAlt, rAz] = altAz(at('2024-01-25T16:00Z').moonDir)
  check('moon: rises in the east at dusk', rAz > 40 && rAz < 110 && rAlt < 15, `alt ${rAlt.toFixed(0)}, az ${rAz.toFixed(0)}`)
  const [hAlt, hAz] = altAz(at('2024-01-25T23:30Z').moonDir)
  check('moon: high in the south at midnight', hAlt > 55 && hAlt < 72 && Math.abs(hAz - 180) < 25, `alt ${hAlt.toFixed(0)}, az ${hAz.toFixed(0)}`)

  const star = (iso: string, raDeg: number, decDeg: number) => {
    at(iso)
    const ra = (raDeg * Math.PI) / 180
    const de = (decDeg * Math.PI) / 180
    const e = [Math.cos(de) * Math.cos(ra), Math.cos(de) * Math.sin(ra), Math.sin(de)]
    const w = [0, 1, 2].map((j) => e[0]! * state.stars[j * 3]! + e[1]! * state.stars[j * 3 + 1]! + e[2]! * state.stars[j * 3 + 2]!)
    const g = [0, 1, 2].map((r) => GALACTIC[r * 3]! * e[0]! + GALACTIC[r * 3 + 1]! * e[1]! + GALACTIC[r * 3 + 2]! * e[2]!)
    return { w, g }
  }
  const [pAlt, pAz] = altAz(star('2026-09-24T20:15Z', 37.95, 89.26).w)
  check('stars: the pole star stands north at the latitude', Math.abs(pAlt - SKY_LAT) < 1 && Math.min(pAz, 360 - pAz) < 1.5, `alt ${pAlt.toFixed(1)}, az ${pAz.toFixed(1)}`)
  const centre = star('2024-07-15T21:00Z', 266.405, -28.936)
  const [cAlt, cAz] = altAz(centre.w)
  check('stars: the Milky Way centre is low in the south on a July night', cAlt > 10 && cAlt < 16 && Math.abs(cAz - 180) < 15, `alt ${cAlt.toFixed(1)}, az ${cAz.toFixed(1)}`)
  check('stars: the galactic frame puts that centre on its x axis', centre.g[0]! > 0.9999)
}

{
  const clearMorning = windStrength(WEATHER.clear, 8, 0)
  const clearAfternoon = windStrength(WEATHER.clear, 15, 0)
  const rainMorning = windStrength(WEATHER.rain, 8, 0)
  const stormLull = windStrength(WEATHER.storm, 8, 0)
  const stormPeak = windStrength(WEATHER.storm, 15, 1)
  console.log(`     wind: clear 08:00 ${clearMorning.toFixed(2)}, clear 15:00 ${clearAfternoon.toFixed(2)}, rain 08:00 ${rainMorning.toFixed(2)}, storm ${stormLull.toFixed(2)} to ${stormPeak.toFixed(2)}`)
  check('wind: near calm on a clear morning', clearMorning < 0.15)
  check('wind: a clear afternoon blows', clearAfternoon > 2 * clearMorning)
  check('wind: grey weather keeps its wind in the morning', rainMorning > 0.45)
  check('wind: a storm is the strongest', stormLull > clearAfternoon && stormPeak > 0.95 && stormPeak <= 1)
  let most = 0
  for (const weather of WEATHERS) for (let h = 0; h < 24; h += 0.25) most = Math.max(most, windStrength(WEATHER[weather], h, 1))
  check('wind: never past 1', most <= 1)
}

{
  const days = 400
  let clearDays = 0
  let bareClear = 0
  let thinFair = true
  let fronts = 0
  let fullAhead = 0
  let showerBoost = 0
  let streakDays = 0
  for (let d = 0; d < days; d++) {
    const today = planDay(7, d)
    const tomorrow = planDay(7, d + 1)
    const noon = cirrusAt(today, tomorrow, 12)
    const overcast = today.steps.some((s) => s.weather === 'overcast')
    if (!overcast && hoursToFront(today, tomorrow, 12) > 12) {
      clearDays++
      if (noon.wisps === 0) bareClear++
      if (noon.wisps > 0.5) thinFair = false
    }
    if (today.streaks > 0) streakDays++
    const front = today.steps.find((s) => s.weather === 'overcast')
    if (front && front.at >= 4) {
      fronts++
      const ahead = cirrusAt(today, tomorrow, front.at - 2)
      if (ahead.wisps > 0.95 && ahead.streaks > 0.7) fullAhead++
    }
    // A shower day with no front near: the shower is convection and brings no cirrus.
    if (today.showers && hoursToFront(today, tomorrow, 13) > 12) showerBoost = Math.max(showerBoost, cirrusAt(today, tomorrow, 13).wisps - today.cirrus)
  }
  console.log(`     cirrus: ${bareClear} of ${clearDays} fair days bare at noon, ${fullAhead} of ${fronts} fronts with a full sky 2 h ahead, ${streakDays} of ${days} days with long streaks`)
  check('cirrus: none on most fair days', bareClear / clearDays > 0.6 && bareClear / clearDays < 0.8)
  check('cirrus: fair-weather wisps stay thin', thinFair)
  check('cirrus: a full sky of wisps and streaks two hours ahead of every front', fronts > 20 && fullAhead === fronts)
  check('cirrus: a few days keep long streaks', streakDays > days * 0.08 && streakDays < days * 0.25)
  check('cirrus: afternoon showers are not fronts', showerBoost === 0)
  const far = planDay(7, 0)
  const bare = { ...far, steps: [{ at: 0, weather: 'clear' as Weather }], cirrus: 0, streaks: 0 }
  const early = cirrusAt(bare, { ...bare, steps: [{ at: 0, weather: 'clear' }, { at: 9, weather: 'overcast' }] }, 8)
  check('cirrus: a front 25 h away shows nothing yet', early.wisps === 0, `${early.wisps}`)
  const half = cirrusAt(bare, { ...bare, steps: [{ at: 0, weather: 'clear' }, { at: 3, weather: 'overcast' }] }, 20)
  check('cirrus: seven hours ahead the wisps are coming in', half.wisps > 0.3 && half.wisps < 0.8, `${half.wisps.toFixed(2)}`)

  const living = new LivingDay({ hour: 6, weather: 'clear', seed: 7, flowing: true, changing: true })
  let jump = 0
  let last = living.cirrus.wisps
  for (let t = 0; t < 1822 * 3; t += 1 / 10) {
    living.update(1 / 10)
    jump = Math.max(jump, Math.abs(living.cirrus.wisps - last))
    last = living.cirrus.wisps
  }
  check('cirrus: the living sky never jumps', jump < 0.01, `largest step ${jump.toFixed(4)}`)
  const pinned = new LivingDay({ hour: 12, weather: 'clear', seed: 7, flowing: false, changing: false })
  check('cirrus: a pinned weather shows the day\'s fair wisps only', pinned.cirrus.wisps === pinned.today.cirrus && pinned.cirrus.streaks === pinned.today.streaks)
}

{
  // Shapes: a hook that never closes into a ring, and the closed-form path really is the stroke's length.
  let seed = 0x1234567
  const rnd = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) / 4294967296
  }
  const pt = { x: 0, y: 0, angle: 0 }
  let worstTurn = 0
  let worstGap = Infinity
  let worstLength = 0
  let worstJump = 0
  for (let n = 0; n < 2000; n++) {
    const shape = curlShape(rnd(), rnd(), rnd(), rnd(), rnd() < 0.5 ? -1 : 1)
    worstTurn = Math.max(worstTurn, curlTotalTurn(shape))
    const steps = 2000
    const xs: number[] = []
    const ys: number[] = []
    let length = 0
    let lowAngle = Infinity
    let highAngle = -Infinity
    for (let i = 0; i <= steps; i++) {
      curlPoint(shape, i / steps, pt)
      if (i > 0) {
        const step = Math.hypot(pt.x - xs[i - 1]!, pt.y - ys[i - 1]!)
        length += step
        worstJump = Math.max(worstJump, step * steps)
      }
      xs.push(pt.x)
      ys.push(pt.y)
      lowAngle = Math.min(lowAngle, pt.angle)
      highAngle = Math.max(highAngle, pt.angle)
    }
    worstTurn = Math.max(worstTurn, highAngle - lowAngle)
    worstLength = Math.max(worstLength, Math.abs(length - 1))
    // A closed loop would bring the end back onto the lead.
    for (let i = 0; i < steps * 0.4; i++) worstGap = Math.min(worstGap, Math.hypot(xs[steps]! - xs[i]!, ys[steps]! - ys[i]!))
  }
  const deg = (r: number) => ((r * 180) / Math.PI).toFixed(0)
  console.log(`     curls: most turn ${deg(worstTurn)} degrees, end at least ${worstGap.toFixed(2)} lengths from the lead, path length off by ${pct(worstLength)}`)
  check('curls: no closed loops, every stroke turns at most 330 degrees', worstTurn <= CURL.turnMost + 1e-9, `${deg(worstTurn)} degrees`)
  // An open spiral: no two parts of a stroke cross or touch.
  let crossings = 0
  let tightest = Infinity
  let sShapes = 0
  const segment = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) => {
    const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx)
    const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx)
    const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax)
    return d1 * d2 < 0 && d3 * d4 < 0
  }
  for (let n = 0; n < 300; n++) {
    const shape = curlShape(rnd(), rnd(), rnd(), rnd(), 1)
    if (shape.lead < -CURL.lead[1]) sShapes++
    const steps = 240
    const xs: number[] = []
    const ys: number[] = []
    for (let i = 0; i <= steps; i++) {
      curlPoint(shape, i / steps, pt)
      xs.push(pt.x)
      ys.push(pt.y)
    }
    for (let i = 0; i < steps; i++) {
      for (let j = i + 2; j < steps; j++) {
        if (segment(xs[i]!, ys[i]!, xs[i + 1]!, ys[i + 1]!, xs[j]!, ys[j]!, xs[j + 1]!, ys[j + 1]!)) crossings++
        // Parts of the path a quarter of its length apart along it stay apart on the page.
        if (j - i > steps / 4) tightest = Math.min(tightest, Math.hypot(xs[j]! - xs[i]!, ys[j]! - ys[i]!))
      }
    }
  }
  check('curls: an open spiral, never crossing or touching itself', crossings === 0 && tightest > 0.02, `${crossings} crossings, closest ${tightest.toFixed(3)} lengths`)
  check('curls: some strokes are S-shaped', sShapes > 300 * CURL.sShare * 0.6 && sShapes < 300 * CURL.sShare * 1.4, `${sShapes} of 300`)
  check('curls: the curled end stays clear of the stroke\'s lead', worstGap > 0.15, `${worstGap.toFixed(2)} lengths`)
  check('curls: the path is one stroke length long and unbroken', worstLength < 0.01 && worstJump < 1.05, `${pct(worstLength)}, step ${worstJump.toFixed(3)}`)
  const early = curlWindow(0.1)
  const late = curlWindow(0.9)
  check('curls: drawn on from the start, lifted from the tail', early.tail === 0 && early.head > 0 && late.head === 1 && late.tail > 0.5 && curlWindow(1).tail === 1)
}

{
  // Size by distance, at three fields of view, at every distance a curl can show.
  let lowPx = Infinity
  let highPx = 0
  let lowWidth = Infinity
  let highWidth = 0
  let longest = 0
  for (const fov of [45, 55, 70]) {
    const pixel = refPixel(fov)
    for (let d = CURL.near; d <= CURL.fade[1]; d += 0.5) {
      for (const natural of [CURL.natural[0], (CURL.natural[0] + CURL.natural[1]) / 2, CURL.natural[1], 2.5 + 1]) {
        const size = curlSize(natural, d, pixel)
        const px = size.length / (d * pixel)
        lowPx = Math.min(lowPx, px)
        highPx = Math.max(highPx, px)
        lowWidth = Math.min(lowWidth, size.width / (d * pixel))
        highWidth = Math.max(highWidth, size.width / (d * pixel))
        longest = Math.max(longest, size.length)
      }
    }
  }
  console.log(`     curls: length ${lowPx.toFixed(0)} to ${highPx.toFixed(0)} px, width ${lowWidth.toFixed(1)} to ${highWidth.toFixed(1)} px at 1080 lines, longest ${longest.toFixed(1)} m`)
  check('curls: screen length within range at every distance', lowPx >= CURL.lengthPx[0] - 1e-6 && highPx <= CURL.lengthPx[1] + 1e-6)
  check('curls: stroke width within range at every distance', lowWidth >= CURL.widthPx[0] - 1e-6 && highWidth <= CURL.widthPx[1] + 1e-6)
  check('curls: no stroke longer than its cap in metres', longest <= CURL.lengthMost)
  check('curls: none show within the near limit or past the far fade', curlDistanceFade(CURL.near) === 0 && curlDistanceFade(2) === 0 && curlDistanceFade(CURL.fade[1]) === 0 && curlDistanceFade(20) === 1)
}

{
  const valley = windExposure(0, 1800, 20)
  const ridge = windExposure(80, 2500, 20)
  const rate = (weather: keyof typeof WEATHER, hour: number, exposure: number, gust = 0) => curlRate(windStrength(WEATHER[weather], hour, gust), exposure, WEATHER[weather].grey)
  const morning = rate('clear', 8, ridge)
  const afternoon = rate('clear', 15, valley)
  const afternoonRidge = rate('clear', 15, ridge)
  const gusty = rate('clear', 15, ridge, 1)
  console.log(`     curls per second: clear 08:00 ridge ${morning.toFixed(2)}, 15:00 valley ${afternoon.toFixed(2)}, ridge ${afternoonRidge.toFixed(2)}, ridge in a gust ${gusty.toFixed(2)}`)
  check('curls: a few gentle ones on a ridge on a calm morning, none in a calm valley', morning > 0.5 && morning < 3 && rate('clear', 8, valley) < 0.2, `${morning.toFixed(2)} and ${rate('clear', 8, valley).toFixed(2)}`)
  check('curls: more on ridges than in the valley', afternoonRidge > afternoon * 1.5 && afternoon > 0)
  check('curls: a gusty ridge fits the slots (lives of 2 s at most)', gusty * CURL.life[1] <= CURL.max, `${(gusty * CURL.life[1]).toFixed(0)} of ${CURL.max}`)
  check('curls: none in rain or a storm, or in snowfall; clear, fog and overcast keep them', !curlsShown(WEATHER.rain.rain, WEATHER.rain.snow) && !curlsShown(WEATHER.storm.rain, WEATHER.storm.snow) && !curlsShown(WEATHER.snow.rain, WEATHER.snow.snow) && ['clear', 'fog', 'overcast'].every((w) => curlsShown(WEATHER[w as keyof typeof WEATHER].rain, WEATHER[w as keyof typeof WEATHER].snow)))
  check('curls: the air rises on a windward slope and sinks on a lee slope', windwardRise(0.3, 0, 1, 0) > 0.25 && windwardRise(0.3, 0, -1, 0) < 0 && windwardRise(5, 0, 1, 0) <= 0.6)

  // Spawning: every start outside the near limit, none when off, a few round the eagle on a tailwind.
  const size = 16
  const noise = { data: new Uint8Array(size * size * 4).fill(200), size }
  const slope = (x: number) => 0.3 * x
  const curls = new WindCurls(createOverlay(), noise, (x) => slope(x), (x) => slope(x))
  const eye = new PerspectiveCamera(55, 16 / 9, 0.5, 5000)
  eye.position.set(100, 60, -300)
  eye.lookAt(140, 55, -360)
  eye.updateMatrixWorld()
  const air: CurlAir = { strength: 0.8, dirX: 1, dirZ: 0, drift: { x: 0, y: 0, z: 0, w: 0 }, exposure: 1, grey: 0, on: true, sun: { x: 0.3, y: 0.8, z: 0.5 } }
  let spawned = 0
  let nearest = Infinity
  let longest = 0
  let seen = new Set<string>()
  for (let frame = 0; frame < 600; frame++) {
    curls.update(1 / 60, eye, air)
    for (const c of curls.starts()) {
      const key = `${c.x},${c.y},${c.z}`
      if (seen.has(key)) continue
      seen.add(key)
      spawned++
      nearest = Math.min(nearest, Math.hypot(c.x - eye.position.x, c.y - eye.position.y, c.z - eye.position.z))
      longest = Math.max(longest, c.natural)
    }
  }
  check('curls: start in clear wind, never within the near limit', spawned > 10 && nearest >= CURL.near, `${spawned} started, nearest ${nearest.toFixed(1)} m`)
  check('curls: never more than the slots', curls.live <= CURL.max)
  air.on = false
  for (let frame = 0; frame < 200; frame++) curls.update(1 / 60, eye, air)
  check('curls: none start when off (rain, storm, the menu, under water)', curls.live === 0)
  air.on = true
  air.strength = 0
  seen = new Set<string>()
  const ahead = eye.getWorldDirection(eye.position.clone()).multiplyScalar(14).add(eye.position)
  curls.tailwind({ x: ahead.x, y: ahead.y, z: ahead.z, vx: 12, vy: 0, vz: -15 })
  curls.update(1 / 60, eye, air)
  const round = curls.starts()
  const roundNearest = Math.min(...round.map((c) => Math.hypot(c.x - eye.position.x, c.y - eye.position.y, c.z - eye.position.z)))
  check('curls: a tailwind starts a burst of 6 to 10 round the eagle, outside the near limit', round.length >= 6 && round.length <= 10 && roundNearest >= CURL.near, `${round.length}, nearest ${roundNearest.toFixed(1)} m`)
  for (let frame = 0; frame < 200; frame++) curls.update(1 / 60, eye, air)
  air.on = false
  curls.tailwind({ x: ahead.x, y: ahead.y, z: ahead.z, vx: 12, vy: 0, vz: -15 })
  curls.update(1 / 60, eye, air)
  check('curls: no tailwind curls in rain or a storm', curls.live === 0, `${curls.live} live`)
  // The shader's clock wraps at 1000 s: a finished curl must not be drawn again a wrap later.
  for (let frame = 0; frame < 1001; frame++) curls.update(1, eye, air)
  const lives = curls.mesh.geometry.getAttribute('aCurlLook')
  let replay = 0
  for (let i = 0; i < CURL.max; i++) if (lives.getX(i) > 0) replay++
  check('curls: a finished curl is emptied, so the clock\'s wrap cannot draw it again', curls.live === 0 && replay === 0, `${replay} slots keep a life`)
  curls.dispose()

  const frame = createFrameUniforms()
  frame.sunColor.value.setRGB(3, 2.2, 1.2)
  frame.solarDirection.value.set(0.5, 0.4, 0.3)
  frame.night.value = 0
  curlTints(frame, 0, curls.uniforms)
  const sun = curls.uniforms.sunTint.value
  const shade = curls.uniforms.shadeTint.value
  check('curls: a warm white in sun, cooler and darker in shade', sun.r >= sun.b && sun.r <= 1 && shade.b > shade.r && shade.g + shade.r < sun.g + sun.r)
  const day = curls.uniforms.opacity.value
  frame.night.value = 1
  curlTints(frame, 0, curls.uniforms)
  check('curls: fainter at night, low opacity always', curls.uniforms.opacity.value < day && day <= 0.5, `day ${day.toFixed(2)}`)
}

{
  const cruise = cruiseSpeed(200)
  check('streaks: none at cruise or slower', streakStrength(cruise, cruise) === 0 && streakStrength(cruise * FEEL.minThrottle, cruise) === 0)
  check('streaks: grow with speed to full at full throttle', streakStrength(cruise * 1.5, cruise) > 0 && streakStrength(cruise * 1.5, cruise) < 1 && streakStrength(cruise * FEEL.maxThrottle, cruise) === 1)
  check('streaks: a few dozen quads', STREAK_COUNT <= 40)
  const stored = new Map<string, string>()
  const store = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) }
  const first = readWindFxOn(store)
  writeWindFxOn(false, store)
  const off = readWindFxOn(store)
  writeWindFxOn(true, store)
  check('wind lines switch: on by default, kept per viewer', first && !off && readWindFxOn(store))
}

{
  const fog = (weather: 'rain' | 'storm') => WORLD_FOG_DENSITY * WEATHER[weather].fog
  const showers = [0, 12, 24, 36, 48, 60, 72, 84, 96, 108, 120].map((t) => rainDensity(1, 0, t))
  const showerMax = Math.max(...showers)
  const showerMin = Math.min(...showers)
  const rain = estimateRainView(showerMax, 1.65)
  const stormLull = estimateRainView(rainDensity(1.5, 0, 0), 7.25)
  const storm = estimateRainView(rainDensity(1.5, 1, 0), 16.25)
  const view = (v: RainView) => `${v.streaksPerMegapixel.toFixed(0)} streaks/MP, cover ${(v.coverage * 100).toFixed(3)}%, busiest tenth ${(v.peakCoverage * 100).toFixed(2)}%`
  console.log(`     rain at its thickest: ${view(rain)}`)
  console.log(`     storm lull: ${view(stormLull)}; peak: ${view(storm)}`)
  check('rain: a shower pulses between thin and thick spells', showerMin < showerMax * 0.6, `${showerMin.toFixed(2)} to ${showerMax.toFixed(2)} of the storm's peak drops`)
  check('rain: light, fine streaks (8 to 60 per megapixel)', rain.streaksPerMegapixel < 60 && rain.streaksPerMegapixel > 8)
  check('rain: clearly see-through (streaks cover under 0.04% of the screen)', rain.coverage < 0.0004)
  check('storm: bursts come and go with the gusts', storm.streaksPerMegapixel > stormLull.streaksPerMegapixel * 2)
  check('storm: heavier than rain, but under 160 streaks per megapixel', storm.streaksPerMegapixel > rain.streaksPerMegapixel && storm.streaksPerMegapixel < 160)
  check('storm: a light veil (under 0.12% overall, 0.5% in the busiest tenth)', storm.coverage < 0.0012 && storm.peakCoverage < 0.005)
  const curtainRain = estimateCurtainView(1, fog('rain'))
  const curtainStorm = estimateCurtainView(1.5, fog('storm'))
  console.log(`     distant curtains cover: rain ${(curtainRain * 100).toFixed(2)}%, storm ${(curtainStorm * 100).toFixed(2)}%`)
  check('curtains: a few in a shower, all in a storm, none when dry', curtainsWanted(1, CURTAIN_COUNT) <= 4 && curtainsWanted(1.5, CURTAIN_COUNT) === CURTAIN_COUNT && curtainsWanted(0, CURTAIN_COUNT) === 0)
  check('curtains: a storm shows at a distance but stays a faint veil (0.2% to 2% darker over the screen)', curtainStorm > 0.002 && curtainStorm < 0.02)
  check('curtains: rain shows fewer and fainter ones', curtainRain < curtainStorm * 0.5)
  check('curtains: they hang from the deck base when a deck shows, else from the cloud base', curtainTop(3000, 0.9, 2600) === 2600 && curtainTop(3000, 0, 2600) === 3000)
  const column = (v: number) => {
    let sum = 0
    for (let k = 0; k < 16; k++) sum += curtainProfile(0.5, v, k / 16, k * 7)
    return sum / 16
  }
  const row = (u: number) => {
    let sum = 0
    for (let k = 0; k < 16; k++) sum += curtainProfile(u, 0.8, k / 16, k * 7)
    return sum / 16
  }
  check('curtains: densest under the cloud base and fading toward the ground', column(0.9) > 0.6 && column(0.15) < 0.35 * column(0.9) && column(0) === 0,
    `foot ${column(0.15).toFixed(2)}, under the base ${column(0.9).toFixed(2)}`)
  check('curtains: soft sides, no hard edge', row(0.03) < 0.05 * row(0.5) && row(0.97) < 0.05 * row(0.5) && row(0.25) > 0.2 * row(0.5) && row(0.25) < 0.8 * row(0.5))
  check('curtains: a small step from the sky behind, darker in a storm (at most 15%)', curtainOpacity(1.5) * (1 - curtainShade(1.5)) <= 0.15 && curtainShade(1.5) < curtainShade(1) && curtainShade(1) < 1)
  const through = (weather: 'rain' | 'storm', d: number) => Math.exp(-((fog(weather) * d) ** 2))
  check('air: rain keeps a light haze (over 60% of the view left at 2 km)', through('rain', 2000) > 0.6, pct(through('rain', 2000)))
  check('air: a storm keeps its curtains in view (over 20% left at 4 km)', through('storm', 4000) > 0.2, pct(through('storm', 4000)))
}

{
  const clear = WEATHER.clear
  check('look: clear weather leaves the colour script as it is', clear.hazeThickness === 1 && clear.gradeSaturation === 1 && clear.gradeContrast === 1 && clear.exposureStops === 0)
  const grey = ['overcast', 'rain', 'snow', 'storm'] as const
  check('look: grey weather never lowers saturation', grey.every((w) => WEATHER[w].gradeSaturation >= 1))
  check('look: haze in grey weather keeps at least 45% of the clear distance', grey.every((w) => 1 / WEATHER[w].hazeThickness >= 0.45),
    grey.map((w) => `${w} ${pct(1 / WEATHER[w].hazeThickness)}`).join(', '))
  check('look: exposure moves less than a stop', WEATHERS.every((w) => Math.abs(WEATHER[w].exposureStops) < 1))
}

{
  // Daylight on flat ground under each weather's deck, modelled as `writeLight` meters it.
  const deck: Partial<Record<Weather, [number, number]>> = { overcast: [0.9, 0.72], rain: [0.97, 0.72], snow: [0.96, 0.2], storm: [0.92, 0.97] }
  const glowAt = (weather: Weather, hour: number) => {
    const light = lightOfHour(hour, newHourLight())
    const w = WEATHER[weather]
    const [cover, depth] = deck[weather] ?? [0, 0.72]
    const fill = luminance(light.skyFill)
    const grey = w.grey * (1 - 0.5 * light.look.night)
    const daylight = daylightShare(luminance(light.keyLight), light.key.y, w.sun * (1 - depth * cover), fill * (1 - grey + grey * w.greyLevel) * w.sky, fill)
    return windowLight(light.look.night, daylight)
  }
  const noon = (['clear', 'fog', 'overcast', 'rain', 'snow', 'storm'] as const).map((w) => `${w} ${glowAt(w, 13).toFixed(2)}`).join(', ')
  check('windows: dark by day under a clear sky', glowAt('clear', 13) === 0 && glowAt('fog', 13) === 0, noon)
  check('windows: some glow by day in snowfall and under a storm, a gentle share of the night', glowAt('snow', 13) > 0.1 && glowAt('storm', 13) > glowAt('snow', 13) && glowAt('storm', 13) <= WINDOW_DAY_MOST, noon)
  check('windows: full glow at night whatever the weather', glowAt('clear', 23) === 1 && glowAt('storm', 23) === 1)
  let rising = true
  for (let d = 1; d >= 0; d -= 0.02) if (windowLight(0, d - 0.02) < windowLight(0, d)) rising = false
  check('windows: the glow rises as daylight falls', rising && windowLight(0, 0) === WINDOW_DAY_MOST && windowLight(0, 1) === 0)
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`}`)
if (failures > 0) process.exit(1)
