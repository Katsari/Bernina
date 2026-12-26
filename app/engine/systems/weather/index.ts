/**
 * The day and its weather: the living day (`weather/director.ts`) moves the
 * clock and blends between weathers; this system writes the light of the
 * hour, greyed and dimmed by the weather, into the frame uniforms with the
 * haze, valley fog, wind, snow line, wet ground and season, flashes the
 * lightning, sets the cloud layer, moves the one wind field
 * (`weather/wind.ts`) that drives gusts, clouds and particles together, and
 * draws the rain, snow, pollen, dust, falling leaves and wind curls.
 */
import { Color, DataTexture, DataUtils, Group, HalfFloatType, LinearFilter, RGFormat, SRGBColorSpace, TextureLoader, Vector3, type PerspectiveCamera, type Texture, type Vector4 } from 'three/webgpu'
import type { Season, Weather } from '../../api/state'
import { WORLD } from '../../geo'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { NOISE_SIZE, noiseTexels } from '../../materials/nodes/lib/noise'
import { SNOWLINE } from '../../terrain/chunk-build'
import { dialToHour, formatHour, START_HOUR } from '../../weather/clock'
import { timeNameOf, type TimeOfDay } from '../../weather/daylight'
import { groundBounce, lightOfHour, newHourLight } from '../../lighting/hour-light'
import { luminance, type Rgb } from '../../lighting/color-script'
import { newPaintTints, paintTints } from '../../lighting/paint-tint'
import { meteredExposure } from '../../lighting/exposure'
import { localSiderealTime } from '../../lighting/sun-path'
import { dateSeed, LivingDay, type WeatherParams } from '../../weather/director'
import { LiveFeed, liveStatus } from '../../weather/live'
import { coldMorningFog, morningMist, seasonLook, seasonSnowline } from '../../weather/season'
import { buildValleyFloor, fogOfHour, fogTopAbove } from '../../weather/valley-floor'
import { AIR_LOOK } from '../../painterly/look/air'
import { cloudLayerFor, emptyLayer } from '../../sky/cloud-layer'
import { cloudDeckFor, deckNoiseQuantiles, newCloudDeck } from '../../sky/cloud-deck'
import { CLOUD_PEAKS, pickCloudPeaks, type CloudPeak } from '../../sky/cloud-peaks'
import { CLOUD_ATLAS_PATH } from '../../sky/cloud-atlas'
import { PaintedCloudField, newPaintedCloudList, newPaintedCloudLight, paintedCloudLight } from '../../sky/painted-clouds'
import { WindField } from '../../weather/wind'
import { curlsShown, windExposure } from '../../weather/curls'
import { streakStrength } from '../../weather/streaks'
import { daylightShare, windowLight } from '../../weather/window-light'
import { cruiseSpeed } from '../../flight/flyer'
import type { EngineEvents } from '../events'
import type { FrameContext, System, SystemContext } from '../system'
import { Precipitation } from './precipitation'
import { CameraSpeed, SpeedStreaks } from './streaks'
import { curlTints, WindCurls, type CurlAir } from './curls'
import { Drifters } from './drifters'

/**
 * Share of the clear sky's hue that grey weather keeps in the sky and the
 * haze, so a rain sky is a cool slate rather than a flat grey; the sky light
 * keeps less, so the light itself is never blue.
 */
const GREY_HUE_KEEP = 0.22
const GREY_FILL_HUE_KEEP = 0.12
/** Most of the haze's hue that thick air turns grey, and most of the sky low down that takes the haze's colour. */
const THICK_HAZE_GREY = 0.5
const THICK_HORIZON = 0.5
/**
 * At night a cloud deck spreads the moonlight it stops over the whole sky:
 * this share of the lost moonlight comes back as sky fill. The grey
 * weather's darkening mostly lifts too, and its exposure rises a little, so
 * a rainy night stays dark blue rather than black.
 */
const NIGHT_CLOUD_GLOW = 0.7
const NIGHT_GREY_LEVEL_KEEP = 0.7
const NIGHT_GREY_STOPS = 0.5
/** Haze start is thinned by this power of the haze thickness, so the air near the eye stays clear. */
const HAZE_START_POWER = 0.5
/**
 * Snowline while it snows, metres above sea level: low enough to whiten
 * Ospizio Bernina (2,253 m) and Alp Grüm, high enough to leave Poschiavo
 * (1,014 m) green. Invented; there is no snowfall data.
 */
const SNOW_SNOWLINE = 1600
/** Valley fog's brightness over the haze's, and the share of the sun's light its top sends back. */
const VALLEY_FOG_GAIN = 1.2
const VALLEY_FOG_SUN = 0.15
/** Seconds between two lightning strikes in a full storm, least and most: a few a minute overhead. Invented. */
const LIGHTNING_GAP_MIN = 7
const LIGHTNING_GAP_MAX = 22
/** Metres from the camera a strike lands, nearest and farthest. */
const LIGHTNING_NEAR = 1500
const LIGHTNING_FAR = 8000
/** Length of one flash in seconds: a return stroke and one or two restrikes. */
const FLASH_SECONDS = 0.2
/** How much the sky light, the drawn sky and the haze brighten at a flash's peak. */
const FLASH_SKY = 3.6
const FLASH_DOME = 2.2
const FLASH_FOG = 2.2
/** Share of the full rain and snow counts each tier draws. */
const PRECIPITATION_SHARE = { high: 0.7, ultra: 1 } as const
/** Metres round the camera the ground relief is judged over, for the wind's exposure. */
const RELIEF_REACH = 150

export interface WeatherOptions {
  /** The start dial, 0 dawn to 1 night; ignored when `living`. */
  dayTime: number
  weather: Weather
  /** True when the URL names no time or weather: the clock flows from the morning and the weather follows the day's plan. */
  living: boolean
  season: Season
  /** False skips the start's thicker opening haze, so a shot shows the weather's own air. */
  openingHaze: boolean
}

export interface WeatherReadout {
  /** 0 dawn to 1 night, up to 1.1 before dawn. */
  dayTime: number
  time: TimeOfDay
  /** 0 to 24. */
  clockHour: number
  flowing: boolean
  weather: Weather
  changing: boolean
  liveOn: boolean
  liveStatus: string
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

/** The flash of a strike `t` seconds after it, 0 to 1. */
function flashAt(t: number): number {
  if (t < 0 || t >= FLASH_SECONDS) return 0
  if (t < 0.05) return 1
  if (t < 0.08) return 0.3
  if (t < 0.13) return 0.85
  return 0.85 * (1 - (t - 0.13) / (FLASH_SECONDS - 0.13))
}

/** What `init` made; null until then. */
interface Live {
  uniforms: FrameUniforms
  events: EngineEvents
  heightAt: SystemContext['heightAt']
  floorAt: SystemContext['floorAt']
  precipitation: Precipitation
  cameraSpeed: CameraSpeed
  drifters: Drifters
  streaks: SpeedStreaks
  /** Absent where nothing is rendered, as in the Node tests. */
  curls: WindCurls | null
  overlayCamera: PerspectiveCamera | null
  clouds: PaintedCloudField
  deckQuantiles: Float32Array
  /** The painted cloud atlas once loaded. */
  atlas: Texture | null
  /** The valley floor grid the fog lies on, once the terrain has loaded. */
  valleyFloor: DataTexture | null
}

export class WeatherSystem implements System {
  readonly name = 'weather'
  readonly living: LivingDay
  private readonly live = new LiveFeed()
  private readonly group = new Group()
  private made: Live | null = null
  private season: Season
  private shown: Weather
  private readonly hour = newHourLight()
  private readonly tints = newPaintTints()
  private dirty = true
  private liveMinute = -1
  private liveShown: object | null = null
  private liveFailed = false
  private liveText = ''
  private readonly wind = new WindField()
  private readonly windVector = new Vector3()
  private windNow = 0
  private readonly zenith = new Color()
  private readonly horizon = new Color()
  private readonly haze = new Color()
  private readonly fill = new Color()
  /** Scratch for `groundBounce`: sun, sky and the bounce, linear RGB. */
  private readonly bounceIn: [Rgb, Rgb, Rgb] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  private readonly glow = new Color()
  private readonly grey = new Color()
  private readonly scratch = new Color()
  private readonly cloudLayer = emptyLayer()
  private readonly cloudDeck = newCloudDeck()
  private untilStrike = LIGHTNING_GAP_MIN
  private sinceFlash = Infinity
  private flashNow = 0
  private flashHeld = false
  private strikeSeed = 0x9e3779b9
  private strikes = 0
  private underwater = false
  private stopUnderwater: (() => void) | null = null
  private windFx = true
  private cloudless = false
  private flying = true
  /** 0 sheltered to 1 on a ridge, judged at 5 Hz. */
  private exposure = 0
  private stopTailwind: (() => void) | null = null
  private readonly curlAir: CurlAir = { strength: 0, dirX: 1, dirZ: 0, drift: { x: 0, y: 0, z: 0, w: 0 }, exposure: 0, grey: 0, on: false, sun: { x: 0, y: 1, z: 0 } }
  /** Seconds since the system started, for the haze the start opens on. */
  private sinceStart = 0
  /** The weather's haze half distance before the start's haze, metres. */
  private hazeHalf = 12_000
  private valleyFog = 0
  private readonly peaks: CloudPeak[] = Array.from({ length: CLOUD_PEAKS }, () => ({ x: 0, y: 0, z: 0, hold: 0 }))
  private readonly peaksFrom = new Vector3(Infinity, 0, 0)
  private readonly cloudList = newPaintedCloudList()
  private readonly cloudLight = newPaintedCloudLight()
  private readonly forward = new Vector3()
  private pixel = 0.001
  private height = 1080
  private readonly out: WeatherReadout = {
    dayTime: 0, time: 'noon', clockHour: 0, flowing: false, weather: 'clear', changing: false, liveOn: false, liveStatus: '',
  }

  constructor(options: WeatherOptions) {
    this.living = new LivingDay({
      hour: options.living ? START_HOUR : dialToHour(options.dayTime),
      weather: options.weather,
      seed: dateSeed(new Date()),
      flowing: options.living,
      changing: options.living,
    })
    this.season = options.season
    if (!options.openingHaze) this.sinceStart = AIR_LOOK.start.seconds
    this.shown = this.living.shown
    this.group.name = 'weather'
  }

  async init(context: SystemContext): Promise<void> {
    const { uniforms, events, scene, heightAt, floorAt, overlay } = context
    this.made = {
      uniforms, events, heightAt, floorAt,
      precipitation: new Precipitation(this.group, floorAt, uniforms),
      cameraSpeed: new CameraSpeed(),
      drifters: new Drifters(this.group, uniforms),
      streaks: new SpeedStreaks(this.group),
      curls: overlay ? new WindCurls(overlay, { data: noiseTexels(), size: NOISE_SIZE }, heightAt, floorAt) : null,
      overlayCamera: overlay?.camera ?? null,
      clouds: new PaintedCloudField(uniforms.cloudNoiseTexels),
      deckQuantiles: deckNoiseQuantiles(uniforms.cloudNoiseTexels),
      atlas: null,
      valleyFloor: null,
    }
    const made = this.made
    new TextureLoader().load(CLOUD_ATLAS_PATH, (atlas) => {
      if (this.made !== made) {
        atlas.dispose()
        return
      }
      atlas.colorSpace = SRGBColorSpace
      made.atlas = atlas
      uniforms.paintedCloudAtlas.value = atlas
    }, undefined, (error) => console.warn('[weather] cloud atlas', error))
    this.stopUnderwater = events.on('underwaterChanged', ({ under }) => {
      this.underwater = under
    })
    this.stopTailwind = events.on('eagleTailwind', (gust) => made.curls?.tailwind(gust))
    scene.add(this.group)
    this.writeLight(0)
  }

  resize(_width: number, height: number): void {
    this.height = Math.max(height, 1)
  }

  /** The time slider, 0 dawn to 1 night. */
  setDial(dayTime: number): void {
    this.setLive(false)
    this.living.setDial(Math.min(Math.max(dayTime, 0), 1))
    this.dirty = true
  }

  setFlowing(on: boolean): void {
    if (on) this.setLive(false)
    this.living.clock.flowing = on
  }

  setWeather(weather: Weather): void {
    this.setLive(false)
    this.living.pin(weather)
    this.dirty = true
  }

  setChanging(on: boolean): void {
    if (!on) this.setLive(false)
    this.living.setChanging(on)
  }

  /** Follows the real weather and clock at Ospizio Bernina. */
  setLive(on: boolean): void {
    if (on === this.live.on) return
    this.live.setOn(on)
    this.living.live = null
    this.liveMinute = -1
    this.liveShown = null
    if (on) this.living.setChanging(true)
    this.living.clock.flowing = !on
  }

  setSeason(season: Season): void {
    this.season = season
    this.dirty = true
  }

  setWindFx(on: boolean): void {
    this.windFx = on
  }

  /** Holds the sky without volumetric clouds, so tests can measure a view whose light no cloud shadow changes. */
  setCloudless(on: boolean): void {
    this.cloudless = on
    this.dirty = true
  }

  /** True while the player flies free; the speed lines show only then. */
  setFlying(on: boolean): void {
    this.flying = on
  }

  /** A strike now; `hold` keeps the flash at its peak until the next call. */
  strike(hold = false): void {
    this.flashHeld = hold
    this.sinceFlash = 0
    this.strikes++
    this.made?.events.emit('lightningStruck', { distance: LIGHTNING_NEAR + (LIGHTNING_FAR - LIGHTNING_NEAR) * this.random() })
  }

  /** A small xorshift, so strikes replay the same way. */
  private random(): number {
    let x = this.strikeSeed
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    this.strikeSeed = x >>> 0
    return this.strikeSeed / 4294967296
  }

  update(frame: FrameContext): void {
    const made = this.made
    if (!made) return
    const dt = frame.dt
    this.sinceStart += dt
    made.uniforms.eyeHeight.value = frame.camera.position.y
    this.advanceDay(dt)
    const flash = this.lightning(dt)
    this.flashNow = flash
    this.writeLight(flash)

    const w = this.living.params
    const field = this.wind
    field.advance(dt, w, this.living.clock.hour)
    const wind = field.strength
    const gust = field.gust
    this.windNow = wind
    const u = made.uniforms
    u.windDirection.value.set(field.dirX, field.dirZ)
    u.windStrength.value = wind
    u.gust.value.set(field.gusts.x, field.gusts.y, field.gusts.z, field.gusts.w)

    const camera = frame.camera
    this.pixel = (2 * Math.tan((camera.fov * Math.PI) / 360)) / this.height
    this.windVector.set(field.airX, 0, field.airZ)
    made.precipitation.update(dt, camera, {
      rain: w.rain, snow: w.snow, gust, wind: this.windVector, pixel: this.pixel,
      share: PRECIPITATION_SHARE[frame.settings.tier], hidden: this.underwater,
    })
    u.cloudDrift.value.set(field.clouds.x, field.clouds.z, field.clouds.evolve)
    this.placeClouds(camera, field)
    const seasonal = seasonLook(this.season)
    const wet = Math.min(w.rain + w.snow, 1)
    const air = this.underwater ? 0 : 1
    made.drifters.update(dt, {
      windX: field.airX, windZ: field.airZ, pixel: this.pixel,
      motes: air * AIR_LOOK.particles.moteShare * (1 - seasonal.winter) * (1 - 0.5 * seasonal.autumn) * (1 - wet) * (1 - 0.7 * w.grey),
      leaves: air * seasonal.autumn * (1 - Math.min(w.snow, 1)) * (1 - 0.5 * Math.min(w.rain, 1)),
    })
    made.cameraSpeed.update(dt, camera.position)
    const above = camera.position.y - made.heightAt(camera.position.x, camera.position.z)
    const fast = this.flying && this.windFx && !this.underwater ? streakStrength(made.cameraSpeed.speed, cruiseSpeed(above)) : 0
    made.streaks.update(dt, fast, camera.aspect, this.height)
    if (made.curls) this.updateCurls(made, made.curls, frame, field, w)
  }

  private updateCurls(made: Live, curls: WindCurls, frame: FrameContext, field: WindField, w: WeatherParams): void {
    const camera = frame.camera
    if (made.overlayCamera) {
      made.overlayCamera.copy(camera, false)
      made.overlayCamera.updateMatrixWorld()
    }
    const u = made.uniforms
    const a = this.curlAir
    a.strength = field.strength
    a.dirX = field.dirX
    a.dirZ = field.dirZ
    a.drift = u.gust.value
    a.exposure = this.exposure
    a.grey = w.grey
    a.on = this.windFx && !this.underwater && curlsShown(w.rain, w.snow)
    const sun = u.solarDirection.value
    a.sun.x = sun.x
    a.sun.y = sun.y
    a.sun.z = sun.z
    curlTints(u, w.grey, curls.uniforms)
    curls.update(frame.dt, camera, a)
  }

  private placeClouds(camera: FrameContext['camera'], field: WindField): void {
    const made = this.made
    if (!made) return
    const u = made.uniforms
    camera.getWorldDirection(this.forward)
    const flat = Math.hypot(this.forward.x, this.forward.z) || 1
    const halfFov = Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect)
    const layer = this.cloudLayer
    const list = made.clouds.update(
      { x: camera.position.x, y: camera.position.y, z: camera.position.z, forwardX: this.forward.x / flat, forwardZ: this.forward.z / flat, halfFov },
      field.clouds,
      { coverage: u.cloudCoverage.value, baseY: layer.baseY, topY: layer.topY, towers: layer.towers },
      this.peaks,
      { x: field.dirX, z: field.dirZ },
      this.tints.clouds,
      this.cloudList,
    )
    const slots = u.paintedClouds.array as Vector4[]
    for (let n = 0; n < list.count * 2; n++) slots[n]!.fromArray(list.data, n * 4)
    u.paintedCloudCount.value = list.count
    u.paintedCloudPixel.value = this.pixel
  }

  tick(frame: FrameContext): void {
    const made = this.made
    if (!made) return
    const eye = frame.camera.position
    const ground = made.heightAt(eye.x, eye.z)
    // The height lookup reads 0 until the terrain has loaded; real ground is above world Y 0 everywhere.
    if (!made.valleyFloor && ground > 0) this.buildValleyFloor(made)
    let around = 0
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2
      around += made.heightAt(eye.x + Math.cos(a) * RELIEF_REACH, eye.z + Math.sin(a) * RELIEF_REACH) / 4
    }
    this.exposure = windExposure(ground - around, eye.y + WORLD.elevationOffset, eye.y - ground)
    if (Math.hypot(eye.x - this.peaksFrom.x, eye.z - this.peaksFrom.z) > AIR_LOOK.clouds.peakRefresh) {
      this.peaksFrom.copy(eye)
      pickCloudPeaks(made.heightAt, eye.x, eye.z, WORLD.elevationOffset, this.peaks)
      const slots = made.uniforms.cloudPeaks.array as Vector4[]
      this.peaks.forEach((peak, k) => slots[k]!.set(peak.x, peak.y, peak.z, peak.hold))
    }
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
        this.liveText = liveStatus(formatHour(living.clock.hour), live.reading, live.failed)
      }
    } else this.liveText = ''
    if (living.update(dt)) this.dirty = true
    if (living.shown !== this.shown) {
      this.shown = living.shown
      this.made?.events.emit('weatherChanged', { weather: this.shown })
    }
  }

  /** The flash is a boost on the sky light, the drawn sky and the haze, which reach every material with no extra pass. */
  private lightning(dt: number): number {
    if (this.living.params.gust > 0.5 && dt > 0 && dt < 1) {
      this.untilStrike -= dt
      if (this.untilStrike <= 0) {
        this.untilStrike = LIGHTNING_GAP_MIN + (LIGHTNING_GAP_MAX - LIGHTNING_GAP_MIN) * this.random()
        // A strike held open for a test or a shot stays held.
        this.strike(this.flashHeld)
      }
    }
    this.sinceFlash += dt
    return this.flashHeld ? 1 : flashAt(this.sinceFlash)
  }

  /** Allocates nothing. The hour's light is sampled again only when the clock or weather moved. */
  private writeLight(flash: number): void {
    const made = this.made
    if (!made) return
    const u = made.uniforms
    const light = this.hour
    const look = light.look
    const w = this.living.params
    if (this.dirty) {
      this.dirty = false
      lightOfHour(this.living.clock.hour, light, this.living.clock.day, seasonLook(this.season).winter)
      const greyShare = w.grey * (1 - 0.5 * look.night)
      const greyLevel = w.greyLevel + (1 - w.greyLevel) * NIGHT_GREY_LEVEL_KEEP * look.night
      this.toGrey(this.zenith, this.zenith.fromArray(look.skyZenith), greyShare, greyLevel)
      this.toGrey(this.horizon, this.horizon.fromArray(look.skyHorizon), greyShare, greyLevel)
      this.toGrey(this.haze, this.haze.fromArray(look.haze), greyShare, greyLevel)
      // Grey weather and thick air scatter all colours alike.
      const thick = smoothstep(1, 1.6, w.fog)
      this.haze.lerp(this.grey.setScalar(this.haze.r * 0.2126 + this.haze.g * 0.7152 + this.haze.b * 0.0722), THICK_HAZE_GREY * thick)
      this.toGrey(this.fill, this.fill.fromArray(light.skyFill), greyShare, greyLevel, GREY_FILL_HUE_KEEP)
      const fillLuminance = this.fill.r * 0.2126 + this.fill.g * 0.7152 + this.fill.b * 0.0722
      const keyLuminance = light.keyLight[0] * 0.2126 + light.keyLight[1] * 0.7152 + light.keyLight[2] * 0.0722
      const cloudGlow = keyLuminance * (1 - Math.min(w.sun, 1)) * NIGHT_CLOUD_GLOW * look.night
      if (fillLuminance > 0) this.fill.multiplyScalar(1 + cloudGlow / fillLuminance)
      this.glow.fromArray(look.glow).multiplyScalar(1 - greyShare)
      // In thick weather the sky low down is the same grey the far ridges fade into, so no ridge stands cut against it.
      this.horizon.lerp(this.haze, THICK_HORIZON * smoothstep(1, 2.4, w.fog))
      const seasonal = seasonLook(this.season)
      const snowline = seasonSnowline(this.season, SNOWLINE + (SNOW_SNOWLINE - SNOWLINE) * this.living.snowCover)
      u.snowLineY.value = snowline - WORLD.elevationOffset
      u.season.value.set(seasonal.autumn, seasonal.winter, 0, 0)
      u.snowDust.value = Math.max(seasonal.treeSnow, this.living.snowCover)
      // Frozen ground takes no wet sheen.
      u.wetness.value = seasonal.frozen ? 0 : w.wet
      u.cloudCover.value = w.cloud
      u.airThickness.value = smoothstep(1, 2.4, w.fog)
      const layer = cloudLayerFor(w, 1 - look.night, WORLD.elevationOffset, this.cloudLayer)
      u.cloudCoverage.value = this.cloudless ? 0 : layer.coverage
      u.cloudBaseY.value = layer.baseY
      u.cloudTopY.value = layer.topY
      u.cloudExtinction.value = layer.extinction
      u.cloudStratus.value = layer.stratus
      u.cloudTowers.value = layer.towers
      u.cloudGloom.value = layer.gloom
      const deck = cloudDeckFor(w, layer, made.deckQuantiles, this.cloudDeck)
      u.cloudDeck.value.set(this.cloudless ? 0 : deck.cover, deck.threshold, deck.baseY, deck.darkness)
      u.cloudDeckShape.value.set(deck.contrast, AIR_LOOK.clouds.deckSunLeak * Math.min(w.gust, 1), deck.darkFrom, deck.storm)
      u.cloudShadowY.value = layer.baseY
      const snowing = Math.min(w.snow, 1)
      const snowDepth = AIR_LOOK.clouds.shadowDepth + (AIR_LOOK.clouds.shadowDepthSnow - AIR_LOOK.clouds.shadowDepth) * snowing
      u.cloudShadowDepth.value = snowDepth + (AIR_LOOK.clouds.shadowDepthStorm - snowDepth) * deck.storm
      const thicker = Math.max(w.hazeThickness, 1)
      this.hazeHalf = look.hazeHalf / thicker
      u.hazeStart.value = look.hazeStart / Math.pow(thicker, HAZE_START_POWER)
      u.hazeHalfHeight.value = look.hazeHalfHeight
      // Grey weather scatters all colours alike.
      u.hazeBlue.value = look.hazeBlue * (1 - GREY_HUE_KEEP * greyShare) * (1 - THICK_HAZE_GREY * thick)
      u.skyCurve.value = look.skyCurve
      const hour = this.living.clock.hour
      const fogDay = w.valley * fogOfHour(hour)
      u.valleyFogAbove.value = fogTopAbove(fogDay)
      this.valleyFog = Math.max(fogDay, coldMorningFog(seasonal, hour, w.grey), morningMist(hour, w.grey))
      u.night.value = look.night
      u.solarDirection.value.set(light.solar.x, light.solar.y, light.solar.z)
      const sprites = paintedCloudLight(light.solar.y, layer.gloom, look.night, this.cloudLight)
      u.paintedCloudLight.value.set(sprites.bandFrom, sprites.bandTo, sprites.sun, sprites.scatter)
      u.paintedCloudTint.value.set(sprites.tint, sprites.grey)
      u.sunDirection.value.set(light.key.x, light.key.y, light.key.z)
      u.moonDirection.value.set(light.moon.x, light.moon.y, light.moon.z)
      // Clouds and haze hide the stars first.
      u.starlight.value = light.starlight * (1 - greyShare) * (1 - 0.8 * w.cloud)
      u.siderealTime.value = localSiderealTime(this.living.clock.hour, this.living.clock.day)
      u.gradeSaturation.value = look.saturation * w.gradeSaturation
      u.gradeContrast.value = look.contrast * w.gradeContrast
      u.gradeGreenSaturation.value = 1 + (look.greenSaturation - 1) * (1 - 0.5 * greyShare)
      u.gradeGreenValue.value = look.greenValue
      u.gradeShadows.value.fromArray(look.gradeShadows)
      u.gradeHighlights.value.fromArray(look.gradeHighlights)
      u.sunColor.value.fromArray(light.keyLight).multiplyScalar(w.sun)
      u.alpenglow.value.fromArray(light.alpenglow).multiplyScalar(w.sun)
      u.modelLight.value.fromArray(light.model)
      u.alpenglowFrom.value.fromArray(light.glowFrom)
      paintTints(light.solar.elevation, look.shadowTint, look.night, greyShare, this.tints)
      u.paintLightTint.value.fromArray(this.tints.light)
      u.paintShadowTint.value.fromArray(this.tints.shadow)
      u.paintShadeVeil.value = this.tints.veil
      u.paintShadeDark.value = this.tints.dark
      u.paintMood.value.fromArray(this.tints.mood)
      u.sunRim.value = this.tints.rim
      this.fill.multiplyScalar(w.sky)
      const [sunRgb, skyRgb, bounce] = this.bounceIn
      groundBounce(u.sunColor.value.toArray(sunRgb) as Rgb, light.key.y, this.fill.toArray(skyRgb) as Rgb, bounce)
      u.groundLight.value.fromArray(bounce)
      // Metered before any lightning, so a flash lights the scene instead of darkening it.
      // Metered for the land under the clouds, not for the sun in a gap, so a storm's sunlit fields stand out bright.
      const underClouds = 1 - u.cloudShadowDepth.value * Math.max(deck.cover, smoothstep(0.3, 1, w.cloud) * layer.coverage)
      const fillNow = this.fill.r * 0.2126 + this.fill.g * 0.7152 + this.fill.b * 0.0722
      u.windowLight.value = windowLight(look.night, daylightShare(keyLuminance, light.key.y, w.sun * underClouds, fillNow, luminance(light.skyFill)))
      u.exposure.value = meteredExposure(luminance(light.keyLight) * w.sun * underClouds, light.key.y, this.fill.r * 0.2126 + this.fill.g * 0.7152 + this.fill.b * 0.0722, look.exposureBias + w.exposureStops + AIR_LOOK.winter.exposureStops * seasonal.winter + NIGHT_GREY_STOPS * w.grey * look.night)
    }
    u.skyLight.value.copy(this.fill).multiplyScalar(1 + (FLASH_SKY - 1) * flash)
    u.skyZenith.value.copy(this.zenith).multiplyScalar(1 + (FLASH_DOME - 1) * flash)
    u.skyHorizon.value.copy(this.horizon).multiplyScalar(1 + (FLASH_DOME - 1) * flash)
    u.skyGlow.value.copy(this.glow)
    u.hazeColor.value.copy(this.haze).multiplyScalar(1 + (FLASH_FOG - 1) * flash)
    // Valley fog is water droplets: white, lit by the haze round it and by the sun on its top.
    const sun = u.sunColor.value
    const fogLight = (u.hazeColor.value.r * 0.2126 + u.hazeColor.value.g * 0.7152 + u.hazeColor.value.b * 0.0722) * VALLEY_FOG_GAIN
      + (sun.r * 0.2126 + sun.g * 0.7152 + sun.b * 0.0722) * Math.max(u.sunDirection.value.y, 0) * VALLEY_FOG_SUN
    u.valleyFogColor.value.setRGB(fogLight, fogLight, fogLight * 0.98)
    u.valleyFogStrength.value = this.underwater ? 0 : this.valleyFog
    const start = AIR_LOOK.start
    u.hazeHalfDistance.value = this.hazeHalf / (1 + (start.haze - 1) * (1 - smoothstep(0, start.seconds, this.sinceStart)))
  }

  private buildValleyFloor(made: Live): void {
    const grid = buildValleyFloor(made.heightAt, 0, 0, WORLD.size, WORLD.elevationOffset)
    const map = new DataTexture(new Uint16Array(grid.data.length).map((_, k) => DataUtils.toHalfFloat(grid.data[k]!)), grid.cells, grid.cells, RGFormat, HalfFloatType)
    map.minFilter = LinearFilter
    map.magFilter = LinearFilter
    map.needsUpdate = true
    made.valleyFloor = map
    made.uniforms.valleyFloor.value = map
    // Texel centres sit half a texel in from the map's edges.
    made.uniforms.valleyFloorFrame.value.set(grid.centreX, grid.centreZ, (grid.cells - 1) / (grid.span * grid.cells))
  }

  private toGrey(out: Color, from: Color, share: number, level: number, hueKeep = GREY_HUE_KEEP): void {
    const lum = 0.2126 * from.r + 0.7152 * from.g + 0.0722 * from.b
    this.grey.setRGB(lum * 0.9 * level, lum * 0.96 * level, lum * 1.06 * level)
    this.grey.lerp(this.scratch.copy(from).multiplyScalar(level), hueKeep)
    out.copy(from).lerp(this.grey, share)
  }

  readout(): WeatherReadout {
    const out = this.out
    const clock = this.living.clock
    out.dayTime = clock.dial
    out.time = timeNameOf(out.dayTime)
    out.clockHour = clock.hour
    out.flowing = clock.flowing
    out.weather = this.shown
    out.changing = this.living.changing
    out.liveOn = this.live.on
    out.liveStatus = this.liveText
    return out
  }

  stats(): Record<string, number | string> {
    const made = this.made
    const w = this.living.params
    return {
      weather: this.shown,
      weatherTarget: this.living.target,
      weatherRain: Math.round(w.rain * 100) / 100,
      weatherSnow: Math.round(w.snow * 100) / 100,
      weatherWet: Math.round(w.wet * 100) / 100,
      windNow: Math.round(this.windNow * 100) / 100,
      lightningStrikes: this.strikes,
      lightningFlash: Math.round(this.flashNow * 100) / 100,
      precipitationDrawn: made ? made.precipitation.drawn : 0,
      driftersDrawn: made ? made.drifters.drawn : 0,
      rainCurtains: made?.precipitation.curtainsShown ? 1 : 0,
      cloudCoverage: Math.round(this.cloudLayer.coverage * 100) / 100,
      speedStreaks: made?.streaks.on ? 1 : 0,
      windCurls: made?.curls ? made.curls.live : 0,
    }
  }

  dispose(): void {
    this.stopUnderwater?.()
    this.stopTailwind?.()
    this.live.setOn(false)
    this.group.removeFromParent()
    const made = this.made
    this.made = null
    if (!made) return
    made.precipitation.dispose()
    made.drifters.dispose()
    made.streaks.dispose()
    made.curls?.dispose()
    if (made.atlas) {
      if (made.uniforms.paintedCloudAtlas.value === made.atlas) made.uniforms.paintedCloudAtlas.value = made.uniforms.paintedCloudAtlasFallback
      made.atlas.dispose()
    }
    if (made.valleyFloor) {
      if (made.uniforms.valleyFloor.value === made.valleyFloor) made.uniforms.valleyFloor.value = made.uniforms.valleyFloorFallback
      made.valleyFloor.dispose()
    }
  }
}
