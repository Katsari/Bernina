/**
 * Off by default. The Open-Meteo request carries only the fixed coordinates
 * of the pass, never anything about the player, and needs no key. Every
 * network and clock call is wrapped, so a failure leaves the simulated day running.
 */
import type { Weather } from '../api/state'
import type { LiveReading } from './director'

/** Ospizio Bernina, the station on the pass. */
export const LIVE_LAT = 46.412
export const LIVE_LON = 10.022
export const LIVE_PLACE = 'Ospizio Bernina'
export const LIVE_URL =
  `https://api.open-meteo.com/v1/forecast?latitude=${LIVE_LAT}&longitude=${LIVE_LON}` +
  '&current=weather_code,cloud_cover&timezone=Europe%2FZurich'
/** Open-Meteo updates its current values every 15 minutes. */
export const LIVE_REFRESH_S = 15 * 60
export const LIVE_RETRY_S = 2 * 60
const TIMEOUT_MS = 10_000

export interface LiveWeather extends LiveReading {
  words: string
}

/** WMO weather interpretation codes, as Open-Meteo documents them, in plain words. */
const CODE_WORDS: Record<number, string> = {
  0: 'clear sky',
  1: 'mainly clear',
  2: 'partly cloudy',
  3: 'overcast',
  45: 'fog',
  48: 'rime fog',
  51: 'light drizzle',
  53: 'drizzle',
  55: 'dense drizzle',
  56: 'freezing drizzle',
  57: 'freezing drizzle',
  61: 'light rain',
  63: 'rain',
  65: 'heavy rain',
  66: 'freezing rain',
  67: 'freezing rain',
  71: 'light snow',
  73: 'snow',
  75: 'heavy snow',
  77: 'snow grains',
  80: 'light showers',
  81: 'showers',
  82: 'heavy showers',
  85: 'light snow showers',
  86: 'snow showers',
  95: 'thunderstorm',
  96: 'thunderstorm with hail',
  99: 'thunderstorm with hail',
}

export function weatherOfCode(code: number): Weather {
  if (code >= 95) return 'storm'
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow'
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain'
  if (code === 45 || code === 48) return 'fog'
  if (code === 3) return 'overcast'
  return 'clear'
}

/** @returns Null when `current.weather_code` is missing or not a number. */
export function mapOpenMeteo(json: unknown): LiveWeather | null {
  const current = (json as { current?: { weather_code?: unknown; cloud_cover?: unknown } } | null)?.current
  const code = current?.weather_code
  if (typeof code !== 'number' || !Number.isFinite(code)) return null
  const cover = typeof current?.cloud_cover === 'number' && Number.isFinite(current.cloud_cover) ? current.cloud_cover : null
  const weather = weatherOfCode(code)
  // Without a cover figure, take the code's own: a few clouds for clear, full for the rest.
  const cloud = cover === null ? (weather === 'clear' ? 0.22 + 0.2 * Math.min(code, 2) : weather === 'fog' ? 0.1 : 1) : Math.min(Math.max(cover / 100, 0), 1)
  return { weather, cloud, words: CODE_WORDS[code] ?? 'unknown weather' }
}

/** The status line: "Live: 14:32, light rain at Ospizio Bernina". */
export function liveStatus(clock: string, reading: LiveWeather | null, failed: boolean): string {
  if (reading) return `Live: ${clock}, ${reading.words} at ${LIVE_PLACE}`
  if (failed) return `Live: ${clock}, no weather feed, so the simulated day`
  return `Live: ${clock}, asking ${LIVE_PLACE} for its weather`
}

/** Hours Europe/Zurich is ahead of UTC: 1 in winter, 2 in summer. Null without time zone data. */
export function zurichOffsetHours(date: Date): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Zurich',
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(date)
    const hour = Number(parts.find((p) => p.type === 'hour')?.value)
    const minute = Number(parts.find((p) => p.type === 'minute')?.value)
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null
    const utc = date.getUTCHours() + date.getUTCMinutes() / 60
    return Math.round((((hour + minute / 60 - utc) % 24) + 24) % 24) % 24
  } catch {
    return null
  }
}

/** @returns Null on any network, HTTP or parse failure. */
export async function fetchLive(fetcher: typeof fetch = fetch): Promise<LiveWeather | null> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const abort = new AbortController()
    timer = setTimeout(() => abort.abort(), TIMEOUT_MS)
    const response = await fetcher(LIVE_URL, { signal: abort.signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
    if (!response.ok) return null
    return mapOpenMeteo(await response.json())
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** The Zurich offset is refreshed with each request, so a frame costs no time zone lookup. */
export class LiveFeed {
  on = false
  reading: LiveWeather | null = null
  failed = false
  private untilFetch = 0
  private pending = false
  /** Bumped when the mode turns off, so a late reply to an old request is dropped. */
  private serial = 0
  private offset: number | null = null

  constructor(private readonly fetcher: typeof fetch | null = typeof fetch === 'function' ? fetch.bind(globalThis) : null) {}

  setOn(on: boolean, now: Date = new Date()): void {
    if (on === this.on) return
    this.on = on
    this.serial++
    this.pending = false
    this.reading = null
    this.failed = false
    this.untilFetch = 0
    if (on) this.offset = zurichOffsetHours(now)
  }

  /** @param dt Real seconds since the last call. */
  update(dt: number): void {
    if (!this.on || this.pending) return
    this.untilFetch -= dt
    if (this.untilFetch > 0) return
    this.pending = true
    const serial = this.serial
    const done = (reading: LiveWeather | null) => {
      if (serial !== this.serial) return
      this.pending = false
      this.reading = reading
      this.failed = reading === null
      this.untilFetch = reading ? LIVE_REFRESH_S : LIVE_RETRY_S
      const offset = zurichOffsetHours(new Date())
      if (offset !== null) this.offset = offset
    }
    if (!this.fetcher) {
      done(null)
      return
    }
    fetchLive(this.fetcher).then(done, () => done(null))
  }

  /** 0 to 24, or null when the time zone is unknown. @param nowMs Unix milliseconds. */
  hour(nowMs: number): number | null {
    if (this.offset === null) return null
    return (((nowMs / 3_600_000 + this.offset) % 24) + 24) % 24
  }
}
