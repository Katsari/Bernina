import {
  Color,
  DataTexture,
  FloatType,
  Group,
  NearestFilter,
  RGFormat,
  type Camera,
  type Material,
  Vector3,
  type Object3D,
  type Vector4,
} from 'three'
import type { Packed, PolygonHeader } from '../../engine/data/unpack'
import { createWaterUniforms, type WaterUniforms } from '../materials'
import { LOD_STEPS } from '../../engine/terrain/chunk-build'
import { levelHeight, type Heightfield } from '../../engine/terrain/heightfield'
import type { Daylight } from '../../engine/weather/daylight'
import { ATLAS_METRES, DepthAtlas } from '../../engine/water/depth-atlas'
import { atlasOptions, lakeSurfaces } from '../../engine/water/lakes'
import { VillageLights } from './lights'
import { resnap, riverDepthAt, type DrawnGround, type RiverRibbon } from '../../engine/water/rivers'
import { advanceLakeDrift, createLakeDrift } from '../../engine/water/surface'
import { LakeDams } from './dams'
import type { WaterKind } from '../../engine/water/bathymetry'
import { lookUniforms } from '../materials/look'
import { palette } from '../../engine/palette'

const NOON_INTENSITY = 1.7
const SURFACE_MAP_SIZE = 1024
const SURFACE_MAP_REACH = 110
/** FogExp2 leaves 5 % of the colour at sqrt(3) over the density, so the density for a sight of `s` metres is this over `s`. */
const SIGHT_TO_DENSITY = Math.sqrt(3)
/** Metres of sight in a river, which is shallow and carries silt. */
const RIVER_SIGHT = 12
/** Metres below the eye a river is asked about, deeper than any flight over it. */
const RIVER_PROBE = 200
/**
 * Per kind of water: metres over which the light fades with depth, and over
 * which the colour turns from its shallow to its deep shade; how strong the
 * caustics are and how deep they reach; how strong and long the light shafts are.
 */
const UNDER_LOOK: Record<WaterKind, { darken: number; deepen: number; caustic: number; causticDepth: number; shafts: number; shaftLength: number }> = {
  clear: { darken: 40, deepen: 18, caustic: 1, causticDepth: 7, shafts: 1, shaftLength: 20 },
  milky: { darken: 22, deepen: 14, caustic: 0.3, causticDepth: 2, shafts: 0.3, shaftLength: 5 },
  moor: { darken: 12, deepen: 6, caustic: 0.35, causticDepth: 2.5, shafts: 0.45, shaftLength: 7 },
}
/** Milliseconds the churn of a dive takes to clear. */
const CHURN_MS = 250
/** Near plane distance over the eye's clearance from the water surface, so the near plane never reaches it (`nearPlaneFor`). */
const NEAR_SHARE = 0.5
export const NEAR_MIN = 0.1
export const NEAR_AIR = 2

/**
 * Metres. The camera's near plane for an eye `clearance` metres from the
 * nearest water surface, above or below. Kept under the clearance, so the
 * surface is never cut open and the view never shows the water's two sides at once.
 */
export function nearPlaneFor(clearance: number): number {
  return Math.min(NEAR_AIR, Math.max(NEAR_MIN, NEAR_SHARE * Math.abs(clearance)))
}
/** Metres above a lake at which the lake under the camera is known. */
const PREFETCH_HEIGHT = 20
/**
 * Seconds of travel the lake list covers: two 5 Hz ticks and some margin,
 * so a dive at top speed never enters a lake the list has not got yet.
 */
const PREFETCH_SECONDS = 0.6
const MAX_PREFETCH_SPEED = 250

export interface WaterDebugState {
  underwater: number
  /** How far the eye or the near plane is under the surface, in metres; negative above. */
  depth: number
  color: [number, number, number]
  lakes: number
  /** The lake the camera is in, by OSM name; empty in a river or in the air. */
  lake: string
  kind: WaterKind
  /** Metres of sight under water, as the fog draws it now. */
  sight: number
  /** Dives in and out since the page opened. */
  dives: number
  surfacings: number
}

/**
 * What the reference engine keeps of the water while the WebGPU engine draws
 * the lakes, rivers, banks, waterfalls and river mist: village lights, lake life,
 * dams and the view under water.
 */
export class Water {
  readonly group = new Group()
  readonly uniforms: WaterUniforms
  readonly atlas: DepthAtlas
  private rivers: { ribbon: RiverRibbon }[] = []
  private levelAt: ((x: number, z: number) => number) | null = null
  readonly drawnGround: DrawnGround = {
    height: (x, z) => {
      const lod = this.levelAt ? this.levelAt(x, z) : 0
      return lod <= 0 ? this.field.sampleHeight(x, z) : levelHeight(this.field, x, z, LOD_STEPS[lod] ?? 1)
    },
  }
  private readonly lights: VillageLights
  private houses: Float32Array | null = null
  private readonly start = performance.now()
  private lastFrame = NaN
  private readonly drift = createLakeDrift()
  private readonly surfaceTexture: DataTexture
  private readonly lakeNames: readonly string[]
  private daylightLevel = 1
  private night = 0
  underwater = 0
  readonly underwaterColor = new Color()
  underwaterDensity = SIGHT_TO_DENSITY / 30
  /** Kind of water the camera is in, or was last in. */
  kind: WaterKind = 'clear'
  /** World Y of the surface over the camera; -Infinity when there is none. */
  surfaceY = -Infinity
  /** Index into `atlas.rects` of the lake the camera is in, or -1. */
  lakeIndex = -1
  private mobile = false
  /** True for the one frame the camera went under, and the one frame it came out. */
  entered = false
  surfaced = false
  private enteredAt = -Infinity
  private eyeUnder = false
  /** Metres from the eye to the water surface over or under it, signed, positive above; Infinity away from water. */
  clearance = Infinity

  /** True while the eye is under a lake's surface: a swimmer, not a view fogged by a river below. */
  get diving(): boolean {
    return this.eyeUnder
  }
  private dives = 0
  private surfacings = 0
  private readonly shallowColor = new Color()
  private readonly deepColor = new Color()
  private readonly foamColor = new Color(palette.waterFoam)
  private readonly lightTint = new Color()
  private readonly kindColors: Record<WaterKind, [Color, Color]> = {
    clear: [new Color(palette.waterUnderShallow), new Color(palette.waterUnderDeep)],
    milky: [new Color(palette.waterUnderMilky), new Color(palette.waterUnderMilky).multiplyScalar(0.82)],
    moor: [new Color(palette.waterUnderMoor), new Color(palette.waterUnderMoor).multiplyScalar(0.7)],
  }
  private readonly look = new Vector3()
  private readonly candidates = new Int32Array(8)
  private candidateCount = 0
  private readonly lastEye = new Vector3()
  private lastTick = 0
  private depth = -Infinity
  private tintLake = -1
  private bedTint = { value: new Color() }
  private readonly dams: LakeDams | null

  constructor(
    lakes: Packed<PolygonHeader>,
    private readonly field: Heightfield,
    atlas?: DepthAtlas,
  ) {
    this.group.name = 'water'
    this.lakeNames = lakes.header.names
    this.uniforms = createWaterUniforms()
    this.atlas = atlas ?? new DepthAtlas(lakes.metres('coords'), lakes.raw.offsets as Int32Array, lakeSurfaces(lakes), atlasOptions(lakes))
    this.atlas.fillDepth(field)
    this.lights = new VillageLights(this.uniforms.uLights.value)
    const bianco = this.atlas.rects.find((r) => r.name === 'Lago Bianco')
    this.dams = bianco ? new LakeDams(bianco.surface, this.drawnGround.height) : null
    if (this.dams) this.group.add(this.dams.mesh)

    const surfaces = this.atlas.surfaceMap(SURFACE_MAP_SIZE, field.half, SURFACE_MAP_REACH)
    this.surfaceTexture = new DataTexture(surfaces, SURFACE_MAP_SIZE, SURFACE_MAP_SIZE, RGFormat, FloatType)
    // Float textures cannot be filtered everywhere, and a blend between two
    // lakes' surfaces would mean nothing anyway. The terrain shader filters
    // the shore distance itself.
    this.surfaceTexture.minFilter = NearestFilter
    this.surfaceTexture.magFilter = NearestFilter
    this.surfaceTexture.generateMipmaps = false
    this.surfaceTexture.needsUpdate = true
  }

  attachTerrain(material: Material): void {
    const surface = material.userData.lakeSurface as { value: DataTexture | null } | undefined
    const map = material.userData.lakeMap as { value: Vector4 } | undefined
    if (!surface || !map) return
    surface.value = this.surfaceTexture
    const tint = material.userData.lakeTint as { value: Color } | undefined
    if (tint) this.bedTint = tint
    const half = this.field.half
    map.value.set(-half, -half, 1 / (2 * half), SURFACE_MAP_SIZE)
  }

  setRivers(ribbons: RiverRibbon[]): void {
    for (const ribbon of ribbons) resnap(ribbon, this.field, -Infinity, -Infinity, Infinity, Infinity, this.drawnGround)
    this.rivers = ribbons.map((ribbon) => ({ ribbon }))
    if (this.houses) this.setHouses(this.houses)
  }

  setHouses(centres: Float32Array): void {
    this.houses = centres
    this.lights.setHouses(
      centres,
      this.field,
      this.atlas,
      this.rivers.map((r) => r.ribbon),
    )
  }

  /** A streamed tile was committed. Allocates a little; not every frame. */
  heightsChanged(minX: number, minZ: number, maxX: number, maxZ: number): void {
    this.atlas.fillDepth(this.field, minX, minZ, maxX, maxZ)
    this.resnapRivers(minX, minZ, maxX, maxZ)
    this.dams?.rebuild()
  }

  groundChanged(minX: number, minZ: number, maxX: number, maxZ: number): void {
    this.resnapRivers(minX, minZ, maxX, maxZ)
  }

  /** From now on the water lies on the coarse ground a far chunk draws, which skips the river channels' pixels. */
  setLevels(levelAt: (x: number, z: number) => number): void {
    this.levelAt = levelAt
    this.resnapRivers()
  }

  levelChanged(minX: number, minZ: number, maxX: number, maxZ: number): void {
    this.resnapRivers(minX, minZ, maxX, maxZ)
  }

  /** Rivers first, since streams run into them. */
  resnapRivers(minX = -Infinity, minZ = -Infinity, maxX = Infinity, maxZ = Infinity): void {
    for (const { ribbon } of this.rivers) resnap(ribbon, this.field, minX, minZ, maxX, maxZ, this.drawnGround)
  }

  /** The engine calls this five times a second with the same value. */
  setMobile(mobile: boolean): void {
    if (mobile === this.mobile) return
    this.mobile = mobile
  }

  setLighting(light: Daylight): void {
    const u = this.uniforms
    u.uSunDirection.value.copy(light.sun)
    u.uSunColor.value.setHex(light.sunColor).multiplyScalar(light.sunIntensity / NOON_INTENSITY)
    u.uSkyZenith.value.setHex(light.skyZenith)
    u.uSkyHorizon.value.setHex(light.skyHorizon)
    u.uNight.value = light.night
    this.daylightLevel = light.sunIntensity / NOON_INTENSITY
    this.night = light.night
  }

  setWind(dirX: number, dirZ: number, strength: number): void {
    this.uniforms.uWind.value.set(dirX, dirZ, strength)
  }

  setLowDetail(low: boolean): void {
    this.uniforms.uSecondLayer.value = low ? 0 : 1
  }

  /**
   * Every frame. Allocates nothing. The camera is under water when its eye
   * is under a lake's or river's surface; the near plane stays closer than the
   * surface (`nearPlaneFor`), so the view is never split across it.
   */
  frame(now: number, camera: Camera): void {
    this.lookUnder(now, camera)
  }

  private lookUnder(now: number, camera: Camera): void {
    this.uniforms.uTime.value = (now - this.start) / 1000
    const dt = Number.isNaN(this.lastFrame) ? 0 : Math.min(Math.max(now - this.lastFrame, 0), 250) / 1000
    this.lastFrame = now
    const wind = this.uniforms.uWind.value
    advanceLakeDrift(this.drift, wind.x, wind.y, wind.z, dt)
    this.uniforms.uLakeDrift.value.set(this.drift[0]!, this.drift[1]!)
    this.uniforms.uFineDrift.value.set(this.drift[2]!, this.drift[3]!)
    this.uniforms.uPawDrift.value.set(this.drift[4]!, this.drift[5]!)
    const eye = camera.position
    camera.getWorldDirection(this.look)
    const low = eye.y
    let depth = -Infinity
    let lake = -1
    for (let c = 0; c < this.candidateCount; c++) {
      const k = this.candidates[c]!
      if (this.atlas.shoreIn(k, eye.x, eye.z) <= 0) continue
      const d = this.atlas.rects[k]!.surface - low
      if (lake < 0 || d > depth) {
        depth = d
        lake = k
      }
    }
    if (lake >= 0) this.tintLake = lake
    else if (this.candidateCount > 0) this.tintLake = this.candidates[0]!
    let kind: WaterKind = lake >= 0 ? this.atlas.rects[lake]!.water : 'clear'
    let sight = lake >= 0 ? this.atlas.rects[lake]!.visibility : RIVER_SIGHT
    let surface = lake >= 0 ? this.atlas.rects[lake]!.surface : -Infinity
    for (let k = 0; k < this.rivers.length; k++) {
      // Asked from well below, so a ribbon the eye is over answers with a positive number and any other with -1.
      const under = riverDepthAt(this.rivers[k]!.ribbon, eye.x, low - RIVER_PROBE, eye.z)
      if (under <= 0) continue
      const d = under - RIVER_PROBE
      if (d > depth) {
        depth = d
        lake = -1
        kind = 'clear'
        sight = RIVER_SIGHT
        surface = low + d
      }
    }
    this.depth = depth
    this.lakeIndex = lake
    this.clearance = Number.isFinite(depth) ? -depth : Infinity
    this.underwater = depth > 0 ? 1 : 0
    // A dive is the eye itself going through a lake's surface. No river here
    // is deep enough to swim in, so a river only ever fogs the view.
    const eyeUnder = lake >= 0 && eye.y < this.atlas.rects[lake]!.surface
    this.entered = !this.eyeUnder && eyeUnder
    this.surfaced = this.eyeUnder && !eyeUnder
    this.eyeUnder = eyeUnder
    if (this.entered) {
      this.enteredAt = now
      this.dives++
    }
    if (this.surfaced) this.surfacings++
    const u = this.uniforms
    const light = (0.35 + 0.65 * Math.min(this.daylightLevel, 1)) * (1 - 0.5 * this.night)
    const tintKind = this.tintLake >= 0 ? this.atlas.rects[this.tintLake]!.water : kind
    const tintLook = UNDER_LOOK[tintKind]
    const fade = Math.max(Math.exp(-Math.max(depth, 0) / tintLook.darken), 0.33)
    this.bedTint.value.copy(this.kindColors[tintKind][0]).lerp(this.kindColors[tintKind][1], 0.5).multiplyScalar(fade * light)
    lookUniforms.uLookUnder.value = this.underwater
    if (this.underwater <= 0) return
    this.kind = kind
    this.surfaceY = surface
    const look = UNDER_LOOK[kind]
    const [shallow, deep] = this.kindColors[kind]
    const below = Math.max(depth, 0)
    this.shallowColor.copy(shallow)
    this.deepColor.copy(shallow).lerp(deep, 1 - Math.exp(-below / look.deepen))
    const dark = Math.max(Math.exp(-below / look.darken), 0.3)
    // A dive's churn: the water is white with bubbles for a moment, then clears.
    const churn = Math.exp(-Math.max(now - this.enteredAt, 0) / CHURN_MS)
    // Lit by the light of the hour: the sun's colour and strength with some sky, and only a trace at night.
    const sunColour = u.uSunColor.value
    const zenith = u.uSkyZenith.value
    this.lightTint.setRGB(
      Math.min(sunColour.r * 0.75 + zenith.r * 0.35, 1.2),
      Math.min(sunColour.g * 0.75 + zenith.g * 0.35, 1.2),
      Math.min(sunColour.b * 0.75 + zenith.b * 0.35, 1.2),
    ).multiplyScalar(1 - 0.85 * this.night)
    this.underwaterColor.copy(this.deepColor).lerp(this.foamColor, 0.15 * churn).multiplyScalar(dark).multiply(this.lightTint)
    this.underwaterDensity = (SIGHT_TO_DENSITY / sight) * (1 + 1.5 * churn)
    u.uUnderNow.value.copy(this.shallowColor)
  }

  surfaceAt(x: number, z: number): number {
    let y = -Infinity
    for (let c = 0; c < this.candidateCount; c++) {
      const k = this.candidates[c]!
      if (this.atlas.shoreIn(k, x, z) > 0) y = Math.max(y, this.atlas.rects[k]!.surface)
    }
    return y
  }

  update(x: number, z: number, camera: Object3D): void {
    camera.getWorldDirection(this.look)
    this.lights.update(x, z, this.look.x, this.look.z)
    this.findCandidates(camera.position)
  }

  private findCandidates(eye: Vector3): void {
    const now = performance.now()
    const dt = (now - this.lastTick) / 1000
    const moved = Math.hypot(eye.x - this.lastEye.x, eye.y - this.lastEye.y, eye.z - this.lastEye.z)
    // A teleport is not a speed; cap it so a jump does not list every lake.
    const speed = dt > 0 && dt < 1 ? Math.min(moved / dt, MAX_PREFETCH_SPEED) : 0
    this.lastTick = now
    this.lastEye.copy(eye)
    const reach = speed * PREFETCH_SECONDS
    let count = 0
    const rects = this.atlas.rects
    for (let k = 0; k < rects.length && count < this.candidates.length; k++) {
      const r = rects[k]!
      if (eye.y > r.surface + PREFETCH_HEIGHT + reach) continue
      const x1 = r.x0 + (r.w - 1) * ATLAS_METRES
      const z1 = r.z0 + (r.h - 1) * ATLAS_METRES
      if (eye.x < r.x0 - reach || eye.x > x1 + reach || eye.z < r.z0 - reach || eye.z > z1 + reach) continue
      this.candidates[count++] = k
    }
    this.candidateCount = count
  }

  debugState(): WaterDebugState {
    const c = this.underwaterColor
    const rect = this.lakeIndex >= 0 ? this.atlas.rects[this.lakeIndex] : undefined
    return {
      underwater: this.underwater,
      depth: this.depth,
      color: [c.r, c.g, c.b],
      lakes: this.candidateCount,
      lake: rect ? this.lakeNames[rect.lake] ?? '' : '',
      kind: this.kind,
      sight: SIGHT_TO_DENSITY / this.underwaterDensity,
      dives: this.dives,
      surfacings: this.surfacings,
    }
  }

  stats(): Record<string, number | string> {
    return {
      waterLakes: this.atlas.rects.length,
      waterLightHouses: this.lights.houses,
    }
  }

  dispose(): void {
    this.dams?.dispose()
    this.surfaceTexture.dispose()
    this.group.removeFromParent()
  }
}
