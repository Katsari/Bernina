/** A value set from the URL at load is applied at once and pins both the clock and the weather. */
import {
  Color,
  Group,
  Vector3,
  type DirectionalLight,
  type HemisphereLight,
  type Mesh,
  type MeshBasicMaterial,
} from 'three'
import type { Flyer } from '../../engine/flight/flyer'
import { palette } from '../../engine/palette'
import { paintSky } from '../sky'
import { state, type QualityLevel, type Season, type Weather } from '../../engine/api/state'
import type { lookUniforms } from '../materials/look'
import { glassSky } from '../materials/glass'
import { updateWind } from '../materials/wind'
import { SNOWLINE } from '../terrain/chunks'
import type { Trains } from '../train'
import type { World } from '../world'
import { dialToHour, formatHour, START_HOUR } from '../../engine/weather/clock'
import { DaylightSample, sampleDaylight, timeNameOf } from '../../engine/weather/daylight'
import { dateSeed, LivingDay, windStrength, type WeatherParams } from '../../engine/weather/director'
import { LiveFeed, liveStatus, zurichOffsetHours } from '../../engine/weather/live'
import { createNightSkyState, gameMoment, moonVisibility, nightSkyAt, starVisibility } from './night-sky'
import { seasonLook, seasonSnowline } from '../../engine/weather/season'
import { VillageLights } from './villages'

export { WEATHERS } from '../../engine/weather/director'

/**
 * Snowline while it snows, in metres above sea level. Low enough to whiten
 * Ospizio Bernina (2,253 m) and Alp Grüm, high enough to leave Poschiavo
 * (1,014 m) green. Invented; there is no snowfall data.
 */
const SNOW_SNOWLINE = 1600
/** Sky light the autumn ground throws back: straw. Invented to match the ground. */
const AUTUMN_GROUND = 0xb09a55
/** Valley fog: top in metres above sea level and strength. Invented: a little above the Val Poschiavo floors, as radiation fog. */
const VALLEY_FOG_TOP = 1250
const VALLEY_FOG_STRENGTH = 1
/** How often a flowing clock moves the light, in seconds. The sun turns 0.03 degrees a step. */
const TIME_TICK_S = 0.25
/** Degrees the sun turns before the terrain shading is re-baked. */
const REBAKE_DEGREES = 2
/** And no more often than this, so dragging the slider does not queue a rebuild per frame, in seconds. */
const REBAKE_INTERVAL = 0.5
/** Storm wind on the flyer, in m/s: steady, and the most a gust adds. */
const STORM_WIND = 5
const STORM_GUST = 9
/**
 * Seconds between two lightning strikes in a full storm, least and most.
 * Invented: an Alpine thunderstorm overhead gives a few strikes a minute.
 */
const LIGHTNING_GAP_MIN = 7
const LIGHTNING_GAP_MAX = 22
const LIGHTNING_NEAR = 1500
const LIGHTNING_FAR = 8000
/** Length of one flash, in seconds: a return stroke and one or two restrikes. */
const FLASH_SECONDS = 0.2
const FLASH_SKY = 2.6
const FLASH_DOME = 1.8
const FLASH_FOG = 1.7

declare global {
  interface Window {
    /** Test hook: a lightning flash now; `hold` keeps it at its peak until called again with false. */
    __lightning?: (hold?: boolean) => void
    /** Test hook: false hides the stars, Milky Way and moon, to time their cost. */
    __nightSky?: (on: boolean) => void
  }
}

/** Lit coach window glow at full night, times the lit window colour, so the train is the brightest warm thing. */
const TRAIN_GLOW = 1.0

export interface AtmosphereLights {
  sun: DirectionalLight
  hemisphere: HemisphereLight
  sky: Mesh
  fog: Color
}

export class Atmosphere {
  readonly light = new DaylightSample()
  fogFactor = 1
  readonly group = new Group()

  private dayTime: number
  private weather: Weather
  readonly living: LivingDay
  private readonly live = new LiveFeed()
  private readonly current: WeatherParams
  private snowline: number
  private sinceTick = 0
  private liveMinute = -1
  private liveShown: object | null = null
  private liveFailed = false
  private readonly daylight = new DaylightSample()
  private dirty = true
  private world: World | null = null
  private trains: Trains | null = null
  private flyer: Flyer | null = null
  private villages: VillageLights | null = null
  private readonly bakedSun = new Vector3()
  private readonly bakedFog = new Color(-1, -1, -1)
  private sinceBake = Infinity
  private clock = 0
  readonly windDir = new Vector3(0.8, 0, 0.6)
  windNow = 0
  private readonly windVector = new Vector3()
  private readonly glow = new Color()
  private readonly litWindow = new Color(palette.litWindow)
  private readonly meadow = new Color(palette.meadow)
  private readonly summerGround = new Color(palette.meadow)
  private readonly autumnGround = new Color(AUTUMN_GROUND)
  private readonly winterGround = new Color(palette.snow)
  private season: Season = 'summer'
  private readonly white = new Color(1, 1, 1)
  private readonly nightGround = new Color(palette.fogNight)
  private readonly grey = new Color()
  private lastZenith = -1
  private lastHorizon = -1
  private lastFog = -1
  /** Called per strike with its distance in metres, so the audio can delay the thunder by distance / 343 m/s. */
  onLightning: ((distanceMetres: number) => void) | null = null
  private untilStrike = LIGHTNING_GAP_MIN
  private sinceFlash = Infinity
  private flashHeld = false
  private flashShown = 0
  private strikeSeed = 0x9e3779b9
  private readonly nightSky = createNightSkyState()
  private readonly startDayUtc: number
  private readonly zurichOffset: number
  private nightSkyOn = true

  constructor(
    private readonly lights: AtmosphereLights,
    dayTime: number,
    weather: Weather,
    mobile: boolean,
    living = false,
  ) {
    this.living = new LivingDay({
      hour: living ? START_HOUR : dialToHour(dayTime),
      weather,
      seed: dateSeed(new Date()),
      flowing: living,
      changing: living,
    })
    this.dayTime = living ? this.living.dial : dayTime
    this.weather = this.living.shown
    this.current = this.living.params
    this.snowline = this.snowlineNow()
    this.group.name = 'weather'
    this.writeState()
    this.compute()
    const now = new Date()
    this.startDayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
    this.zurichOffset = zurichOffsetHours(now) ?? 2
    window.__lightning = (hold = false) => this.strike(hold)
    window.__nightSky = (on) => {
      this.nightSkyOn = on
    }
  }

  strike(hold = false): void {
    this.flashHeld = hold
    this.sinceFlash = 0
    this.onLightning?.(LIGHTNING_NEAR + (LIGHTNING_FAR - LIGHTNING_NEAR) * this.random())
  }

  /** A small xorshift, so strikes need no Math.random and replay the same way. */
  private random(): number {
    let x = this.strikeSeed
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    this.strikeSeed = x >>> 0
    return this.strikeSeed / 4294967296
  }

  private static flashAt(t: number): number {
    if (t < 0 || t >= FLASH_SECONDS) return 0
    if (t < 0.05) return 1
    if (t < 0.08) return 0.3
    if (t < 0.13) return 0.85
    return 0.85 * (1 - (t - 0.13) / (FLASH_SECONDS - 0.13))
  }

  setTime(dayTime: number): void {
    const t = Math.min(Math.max(dayTime, 0), 1)
    this.setLive(false)
    this.living.setDial(t)
    if (t === this.dayTime) return
    this.dayTime = t
    this.dirty = true
    this.writeState()
  }

  setWeather(weather: Weather): void {
    this.setLive(false)
    this.living.pin(weather)
    this.weather = this.living.shown
    this.dirty = true
    this.writeState()
  }

  setSeason(season: Season): void {
    this.season = season
    state.season = season
    this.meadow.copy(season === 'winter' ? this.winterGround : season === 'autumn' ? this.autumnGround : this.summerGround)
    this.snowline = this.snowlineNow()
    this.dirty = true
  }

  setTimeFlowing(on: boolean): void {
    if (on) this.setLive(false)
    this.living.clock.flowing = on
    this.writeState()
  }

  setWeatherChanging(on: boolean): void {
    if (!on) this.setLive(false)
    this.living.setChanging(on)
    this.writeState()
  }

  setLive(on: boolean): void {
    if (on === this.live.on) return
    this.live.setOn(on)
    this.living.live = null
    this.liveMinute = -1
    this.liveShown = null
    if (on) this.living.setChanging(true)
    this.living.clock.flowing = !on
    this.writeState()
  }

  /**
   * Call right after `updateLook`: writes the weather's valley fog and cloud
   * over the look uniforms. Allocates nothing.
   */
  shapeLook(u: typeof lookUniforms, elevationOffset: number, underwater: number): void {
    const look = seasonLook(this.season)
    u.uLookSeason.value.set(look.autumn, look.winter, 0, 0)
    if (look.winter > 0) {
      // A winter sun is whiter, or a snowy valley under warm light reads as sand.
      u.uLookWarm.value.lerp(this.white, 0.6 * look.winter)
      u.uLookGrade.value.y *= 1 - 0.7 * look.winter
    }
    const w = this.current
    const cloud = u.uLookCloud.value
    // Only ever raises the cover, so the look module's own cover for each weather stands.
    cloud.z = Math.max(cloud.z, w.cloud)
    this.shapeNightSky(u, cloud.z, underwater)
    const v = w.valley
    if (v <= 0.001) return
    const air = u.uLookAir.value
    air.z += (VALLEY_FOG_TOP - elevationOffset - air.z) * v
    air.w += (VALLEY_FOG_STRENGTH * (1 - underwater) - air.w) * v
  }

  private shapeNightSky(u: typeof lookUniforms, cover: number, underwater: number): void {
    const clock = this.living.clock
    const sky = nightSkyAt(gameMoment(this.startDayUtc, clock.day, clock.hour, this.zurichOffset), this.nightSky)
    const on = this.nightSkyOn && underwater < 0.5 ? 1 : 0
    const night = this.light.night
    const moon = moonVisibility(night, cover, this.fogFactor) * on
    u.uLookNight.value.set(starVisibility(night, cover, this.fogFactor) * on, this.clock, sky.moonLit * moon, moon)
    u.uLookMoon.value.set(sky.moonDir[0], sky.moonDir[1], sky.moonDir[2])
    u.uLookMoonSun.value.set(sky.sunDir[0], sky.sunDir[1], sky.sunDir[2])
    u.uLookStars.value.fromArray(sky.stars)
  }

  private snowlineNow(): number {
    return seasonSnowline(this.season, SNOWLINE + (SNOW_SNOWLINE - SNOWLINE) * this.living.snowCover)
  }

  private snowAmount(): number {
    return Math.min(1, Math.max(0, (SNOWLINE - this.snowline) / (SNOWLINE - SNOW_SNOWLINE)))
  }

  setQuality(_level: QualityLevel): void {}

  get sunShadowStrength(): number {
    const clear = Math.min(Math.max((this.current.sun - 0.35) / 0.5, 0), 1)
    return clear * (1 - this.light.night)
  }

  attachWorld(world: World): void {
    this.world = world
    this.bakedSun.copy(this.light.sun)
    this.bakedFog.copy(this.light.fogLinear)
    world.relight(this.light.sun, this.light.fog)
    this.dirty = true
  }

  attachTrains(trains: Trains): void {
    this.trains = trains
    this.dirty = true
  }

  attachFlyer(flyer: Flyer): void {
    this.flyer = flyer
  }

  private writeState(): void {
    state.dayTime = this.dayTime
    state.time = timeNameOf(this.dayTime)
    state.weather = this.weather
    state.clockHour = this.living.clock.hour
    state.timeFlowing = this.living.clock.flowing
    state.weatherChanging = this.living.changing
    state.liveOn = this.live.on
  }

  private advanceDay(dt: number): void {
    const live = this.live
    const living = this.living
    if (live.on) {
      live.update(dt)
      const hour = live.hour(Date.now())
      if (hour !== null) living.setHour(hour)
      living.live = live.reading
      const minute = Math.floor(living.clock.hour * 60)
      if (minute !== this.liveMinute || live.reading !== this.liveShown || live.failed !== this.liveFailed) {
        this.liveMinute = minute
        this.liveShown = live.reading
        this.liveFailed = live.failed
        state.liveStatus = liveStatus(formatHour(living.clock.hour), live.reading, live.failed)
      }
    } else if (state.liveStatus !== '') state.liveStatus = ''

    if (living.update(dt)) this.dirty = true
    this.sinceTick += dt
    if ((living.clock.flowing || live.on) && this.sinceTick >= TIME_TICK_S) {
      this.sinceTick = 0
      const dial = living.dial
      if (dial !== this.dayTime) {
        this.dayTime = dial
        this.dirty = true
      }
      this.weather = living.shown
      this.writeState()
    } else if (living.shown !== this.weather) {
      this.weather = living.shown
      this.writeState()
    }
  }

  private compute(): void {
    const day = sampleDaylight(this.dayTime, this.daylight)
    const w = this.current
    const out = this.light
    out.sun.copy(day.sun)
    out.sunLinear.copy(day.sunLinear)
    out.sunIntensity = day.sunIntensity * w.sun
    out.hemisphereIntensity = day.hemisphereIntensity * w.sky
    out.night = day.night
    const greyShare = w.grey * (1 - 0.5 * day.night)
    this.toGrey(out.zenithLinear, day.zenithLinear, greyShare, w.greyLevel)
    this.toGrey(out.horizonLinear, day.horizonLinear, greyShare, w.greyLevel)
    this.toGrey(out.fogLinear, day.fogLinear, greyShare, w.greyLevel)
    this.fogFactor = w.fog
  }

  private toGrey(out: Color, from: Color, share: number, level: number): void {
    const lum = 0.2126 * from.r + 0.7152 * from.g + 0.0722 * from.b
    this.grey.setRGB(lum * 0.9 * level, lum * 0.96 * level, lum * 1.06 * level)
    out.copy(from).lerp(this.grey, share)
  }

  /**
   * Every frame. Allocates nothing.
   *
   * @param pixel World size of one screen pixel one metre from the camera.
   */
  frame(dt: number, pixel: number, pixelRatio: number, underwater: number): void {
    this.clock = (this.clock + dt) % 10000
    this.advanceDay(dt)
    this.snowline = this.snowlineNow()
    if (this.dirty) {
      this.dirty = false
      this.compute()
      this.apply()
    }

    // Gusts: two slow waves, squared so the peaks are short and the lulls long.
    const t = this.clock
    const wave = 0.5 + 0.5 * (0.6 * Math.sin(t * 0.37) + 0.4 * Math.sin(t * 1.13 + 2))
    const gust = wave * wave
    const turn = 0.8 + 0.25 * Math.sin(t * 0.05)
    this.windDir.set(Math.cos(turn), 0, Math.sin(turn))
    const w = this.current
    const stormSpeed = w.gust * (STORM_WIND + STORM_GUST * gust)
    this.windVector.copy(this.windDir).multiplyScalar(stormSpeed)
    this.flyer?.applyWind(this.windVector)
    const wind = windStrength(w, dialToHour(this.dayTime), gust)
    this.windNow = wind
    updateWind(dt, wind, this.windDir.x, this.windDir.z)
    this.world?.water.setWind(this.windDir.x, this.windDir.z, wind)

    const world = this.world
    if (world) {
      const snowline = world.terrain.material.userData.snowline as { value: number } | undefined
      if (snowline) snowline.value = this.snowline
      const night = world.terrain.material.userData.night as { value: number } | undefined
      if (night) night.value = this.light.night
      const wet = world.terrain.material.userData.wet as { value: number } | undefined
      if (wet) wet.value = w.wet
      const houses = world.data.buildings
      if (!this.villages && houses) {
        // The lights read only the base height, element 13 of each wall matrix.
        const centres = houses.metres('centres')
        const bases = new Float32Array(centres.length * 8)
        for (let i = 0; i < centres.length / 2; i++) bases[i * 16 + 13] = world.data.field.sampleHeight(centres[i * 2]!, centres[i * 2 + 1]!)
        this.villages = new VillageLights(centres, bases)
        this.group.add(this.villages.points)
      }
      this.villages?.setNight(this.light.night, pixelRatio)
      this.rebake(dt)
    }

    this.lightning(dt)
  }

  /** The flash is a boost on the sky light, dome and fog, which reach every material with no extra pass. Allocates nothing. */
  private lightning(dt: number): number {
    const storm = this.current.gust
    if (storm > 0.5 && dt < 1) {
      this.untilStrike -= dt
      if (this.untilStrike <= 0) {
        this.untilStrike = LIGHTNING_GAP_MIN + (LIGHTNING_GAP_MAX - LIGHTNING_GAP_MIN) * this.random()
        this.strike()
      }
    }
    this.sinceFlash += dt
    const flash = this.flashHeld ? 1 : Atmosphere.flashAt(this.sinceFlash)
    if (flash === 0 && this.flashShown === 0) return 0
    this.flashShown = flash
    const { hemisphere, sky, fog } = this.lights
    hemisphere.intensity = this.light.hemisphereIntensity * (1 + (FLASH_SKY - 1) * flash)
    ;(sky.material as MeshBasicMaterial).color.setScalar(1 + (FLASH_DOME - 1) * flash)
    fog.copy(this.light.fogLinear).multiplyScalar(1 + (FLASH_FOG - 1) * flash)
    return flash
  }

  private apply(): void {
    const light = this.light
    const { sun, hemisphere, sky, fog } = this.lights
    sun.position.copy(light.sun).multiplyScalar(10000)
    sun.color.copy(light.sunLinear)
    sun.intensity = light.sunIntensity
    // At night the sky light leans to the zenith's deep blue, so the ground reads blue, not dim green.
    hemisphere.color.copy(light.horizonLinear).lerp(light.zenithLinear, 0.5 * light.night)
    hemisphere.groundColor.copy(this.meadow).lerp(this.nightGround, light.night)
    hemisphere.intensity = light.hemisphereIntensity
    fog.copy(light.fogLinear)
    const zenith = light.skyZenith
    const horizon = light.skyHorizon
    const below = light.fog
    if (zenith !== this.lastZenith || horizon !== this.lastHorizon || below !== this.lastFog) {
      this.lastZenith = zenith
      this.lastHorizon = horizon
      this.lastFog = below
      paintSky(sky, zenith, horizon, below)
    }

    const water = this.world?.water
    if (water) {
      water.setLighting(light)
      const open = seasonLook(this.season).frozen ? 0 : 1
      water.uniforms.uWaves.value = this.current.waves * open
      water.uniforms.uRain.value = this.current.rain * open
      water.uniforms.uFrozen.value = 1 - open
    }
    glassSky.zenith.value.copy(light.zenithLinear)
    glassSky.horizon.value.copy(light.horizonLinear)
    glassSky.night.value = light.night
    const trains = this.trains
    if (trains) {
      trains.sky.zenith.value.copy(light.zenithLinear)
      trains.sky.horizon.value.copy(light.horizonLinear)
      trains.windowGlow.value.copy(this.glow.copy(this.litWindow).multiplyScalar(TRAIN_GLOW * light.night))
    }
  }

  private rebake(dt: number): void {
    this.sinceBake += dt
    if (this.sinceBake < REBAKE_INTERVAL || !this.world) return
    const turned = this.bakedSun.dot(this.light.sun) < Math.cos((REBAKE_DEGREES * Math.PI) / 180)
    const f = this.light.fogLinear
    const b = this.bakedFog
    // The far ring is mostly fog anyway; only a visible change is worth a rebuild.
    const fogMoved = Math.abs(f.r - b.r) + Math.abs(f.g - b.g) + Math.abs(f.b - b.b) > 0.03
    if (!turned && !fogMoved) return
    this.sinceBake = 0
    this.bakedSun.copy(this.light.sun)
    this.bakedFog.copy(f)
    this.world.relight(this.light.sun, this.light.fog)
  }

  dispose(): void {
    delete window.__lightning
    delete window.__nightSky
    this.live.setOn(false)
    this.villages?.dispose()
    this.group.removeFromParent()
  }
}

