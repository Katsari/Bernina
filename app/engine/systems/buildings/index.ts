/**
 * The villages: houses, barns, churches with their towers, stations and
 * the landmark models, lit windows at night, the village streets, and the
 * signs of life round the houses (window boxes, wood stacks, flags,
 * washing, benches, farm fences). Everything waits for `buildings.bin` and
 * `streets.bin`, which stream in after the first frame, and is then laid out
 * through the streamer. Roofs join the flyer's floor, and houses and streets
 * join the footprints other systems keep off, through `SystemContext.ground`.
 */
import { BufferAttribute, Group, InstancedBufferAttribute, Mesh, MeshBasicNodeMaterial, Sprite, Vector3, type BufferGeometry, type Material, type SpriteNodeMaterial, type WebGPURenderer } from 'three/webgpu'
import { instancedBufferAttribute, uniform } from 'three/tsl'
import { placeVillageLights } from '../../buildings/village-lights'
import { BUILDING_DISTANCE, BuildingLayout, buildingParts, stationSpots, type BuildingParts, type InstanceArrays } from '../../buildings/layout'
import { keepHousesDrySteps, trimRoadParts } from '../../buildings/keep-dry'
import { clearStationParts } from '../../cablecars/stations'
import { planStreetsSteps, streetCoverSteps } from '../../buildings/streets'
import { mix } from '../../buildings/styles'
import { placeLitWindows, planLitWindows, type LitWindowPlan } from '../../buildings/windows'
import { StreetWalls } from '../../buildings/wall-solids'
import { MODE_WINDOW, PROP_DISTANCE, R, placeFlag, planLifeSteps, type LifeInput, type LifePlan } from '../../buildings/props'
import { keepTrackClearSteps, type TrackShed } from '../../buildings/track-clear'
import { lineTimetable, TrackFrame } from '../../train/layout'
import { waterAt } from '../../water/rivers'
import {
  BUILD_ATTRIBUTE,
  COLOR_ATTRIBUTE,
  FACADE_ATTRIBUTE,
  ROOF_ATTRIBUTE,
  createBalconyMaterial,
  createChimneyMaterial,
  createLitWindowMaterial,
  createVillageLightMaterial,
  createRoofMaterial,
  createWallMaterial,
  type PlacedOptions,
} from '../../materials/nodes/buildings'
import { FLAG_ATTRIBUTE, STREET_ATTRIBUTE, STREET_HALF_ATTRIBUTE, createFlagMaterial, createStreetMaterial } from '../../materials/nodes/streets'
import type { MaterialHandle } from '../../materials/nodes/handle'
import { PLACE_ATTRIBUTE, SIZE_ATTRIBUTE } from '../../materials/nodes/lib/placed'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { Tier } from '../../render/settings'
import type { BuildingHeightsHeader, BuildingsHeader, Packed } from '../../data/unpack'
import type { Heightfield } from '../../terrain/heightfield'
import type { WorldData } from '../../world-data'
import { BinnedInstances, instancesByTile, TILE_GRID, tileOf, type InstanceSource } from '../binned-instances'
import type { EngineEvents } from '../events'
import type { Streamer } from '../streaming'
import type { FrameContext, System, SystemContext } from '../system'
import { balconyGeometry, chimneyGeometry, flagCloth, houseBox, roofPrism, windowQuad } from './geometry'
import { PropCells } from './prop-cells'
import { LANDMARK_HASHES } from '../../buildings/landmark-models'
import { Landmarks } from './landmarks'
import { StreetMeshes } from './streets'
import { StationLabels, type LabelSpot, type LabelViewMaker } from './labels'
import { staticGroup } from '../static-group'
import { perFrame } from '../../materials/nodes/lib/per-frame'
import { createHouseMaterial, HOUSE_ATTRIBUTE, SURF_ATTRIBUTE } from '../../materials/nodes/houses'
import { HOUSE_CENTRE_ATTRIBUTE } from '../../materials/nodes/buildings'
import { NEAR_REACH, NearHouses } from './near-houses'

/** ms a frame for laying out, building and re-grounding. */
const BUILD_BUDGET_MS = 3
/** ms a frame for building near house models. */
const NEAR_BUDGET_MS = 2.5
/** ms a frame for baking props into their cells. */
const PROP_BUDGET_MS = 1.5
/** Metres within which houses cast shadows, per tier: every caster is drawn into each cascade. */
export const SHADOW_REACH: Record<Tier, number> = { high: 450, ultra: 1200 }
const PROP_SHADOW_REACH: Record<Tier, number> = { high: 90, ultra: 220 }
/**
 * World size of a pixel one metre from the camera at 1080p and the 60 degree
 * lens, and the fewest pixels a lit window may cover: kept at two, a village
 * still shows its lit windows out to the building draw distance.
 */
const PIXEL = 0.00107
const MIN_PIXELS = 2.2
/** Night share over which lit windows are drawn. */
const LIT_FROM = 0.01
/** Metres from a station building's highest point to the middle of its name plate. */
const LABEL_LIFT = 6
/** The landmarks show and hide as whole meshes, so their material draws every vertex. */
const LANDMARK_CUT = 1e7

export interface BuildingsOptions {
  /** False: no houses, streets or props. */
  town: boolean
  /** False: the landmark models hidden. */
  landmarks: boolean
  /** Draws the station names; null shows none, as in Node where there is no page. */
  labelView: LabelViewMaker | null
}

interface Materials {
  walls: MaterialHandle<Material>
  roofs: MaterialHandle<Material>
  chimneys: MaterialHandle<Material>
  balconies: MaterialHandle<Material>
  windows: MaterialHandle<Material>
  houses: MaterialHandle<Material>
  landmarks: MaterialHandle<Material>
  streets: MaterialHandle<Material>
  props: MaterialHandle<Material>
  flags: MaterialHandle<Material>
}

/** The instance sets of the town, made once the layout is done. */
interface Sets {
  walls: BinnedInstances
  roofs: BinnedInstances
  chimneys: BinnedInstances
  balconies: BinnedInstances
  windows: BinnedInstances
}

interface Props {
  plan: LifePlan
  input: LifeInput
  cells: PropCells
  flags: BinnedInstances
  walls: StreetWalls
}

/** What the arrival of the buildings made. */
interface Town {
  parts: BuildingParts
  layout: BuildingLayout
  landmarks: Landmarks
  sets: Sets | null
  windowPlan: LitWindowPlan | null
  streets: StreetMeshes | null
  props: Props | null
  /** Wall instances per terrain tile, towers included. */
  tileParts: Int32Array[]
  stations: { name: string; building: number; x: number; z: number }[]
  labels: StationLabels | null
  labelSpots: (LabelSpot & { building: number })[]
  /** Warm points for villages past the building draw distance at night. */
  villageLights: { sprite: Sprite; material: MaterialHandle<SpriteNodeMaterial> } | null
  near: NearHouses | null
}

interface Live {
  frame: FrameUniforms
  data: WorldData
  events: EngineEvents
  streaming: Streamer
  renderer: WebGPURenderer | null
  materials: Materials
}

/** Runs a sliced job inside the town's work, one slice per step. */
function* slices<T>(steps: Generator<void, T>): Generator<boolean, T> {
  for (let next = steps.next(); ; next = steps.next()) {
    if (next.done) return next.value
    yield true
  }
}

function instanceSource(arrays: InstanceArrays): InstanceSource {
  const source: InstanceSource = {
    [PLACE_ATTRIBUTE]: { data: arrays.place, size: 4 },
    [SIZE_ATTRIBUTE]: { data: arrays.size, size: 4 },
    [COLOR_ATTRIBUTE]: { data: arrays.color, size: 3 },
  }
  for (const [name, extra] of Object.entries(arrays.extra)) source[name] = extra
  return source
}

export class BuildingsSystem implements System {
  readonly name = 'buildings'
  private readonly group = staticGroup()
  private live: Live | null = null
  private town: Town | null = null
  private readonly eye = perFrame(uniform(new Vector3()))
  private readonly shadowReach = perFrame(uniform(SHADOW_REACH.high))
  private readonly propShadowReach = perFrame(uniform(PROP_SHADOW_REACH.high))
  /** Metres from the viewer within which houses are drawn near; 0 until their cells are built. */
  private readonly nearCut = perFrame(uniform(0))
  private nearReach = NEAR_REACH.high
  private stopNear: (() => void) | null = null
  private stopProps: (() => void) | null = null
  private work: Generator<boolean, void> | null = null
  private stopWork: (() => void) | null = null
  /** Frees the one-instance model copies the start built pipelines on. */
  private precompiled: (() => void) | null = null
  private readonly stops: (() => void)[] = []
  /** Terrain tiles whose heights arrived and whose parts wait to be laid out again. */
  private readonly regroundTiles: number[] = []
  private regroundCursor = 0
  /** Parts laid out again since the near models last heard. */
  private readonly nearMoved: number[] = []
  private readonly regrounded = new Set<number>()
  /** The follow-up of a reground, after its tiles: one piece a step, so no step holds a frame for long. */
  private regroundFinish: Generator<void, void> | null = null
  /** World box of ground changed since the last tick; empty while min > max. */
  private readonly changed = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity }
  private readonly camera = new Vector3(Infinity, 0, Infinity)
  private lit = false
  private drawnParts = 0
  private labelsShown = 0
  /** Set by the binding: photo mode, the pause, the intro and the view under water hide the station names. */
  labelsHidden = false
  private canvas: HTMLCanvasElement | null = null
  private heightAt: (x: number, z: number) => number = () => -Infinity
  private error = ''

  constructor(private readonly options: BuildingsOptions) {}

  async init(context: SystemContext): Promise<void> {
    const { uniforms: frame, events, streaming, data, scene, ground } = context
    this.canvas = context.canvas
    this.heightAt = context.heightAt
    const placed: PlacedOptions = { frame, eye: this.eye, reach: BUILDING_DISTANCE, shadowReach: this.shadowReach, cut: this.nearCut }
    const propPlaced: PlacedOptions = { frame, eye: this.eye, reach: PROP_DISTANCE, shadowReach: this.propShadowReach }
    const materials: Materials = {
      walls: createWallMaterial(placed),
      roofs: createRoofMaterial(placed),
      chimneys: createChimneyMaterial(placed),
      balconies: createBalconyMaterial(placed),
      windows: createLitWindowMaterial({ frame, eye: this.eye, reach: BUILDING_DISTANCE, pixel: PIXEL, minPixels: MIN_PIXELS, cut: this.nearCut }),
      houses: createHouseMaterial({ frame, eye: this.eye, cut: this.nearCut }),
      landmarks: createHouseMaterial({ frame, eye: this.eye, cut: uniform(LANDMARK_CUT) }),
      streets: createStreetMaterial(frame),
      props: createHouseMaterial({ frame, eye: this.eye, cut: uniform(PROP_DISTANCE) }),
      flags: createFlagMaterial(propPlaced),
    }
    const live: Live = { frame, data, events, streaming, renderer: context.renderer, materials }
    this.live = live
    this.group.name = 'buildings'
    this.eye.value.copy(context.camera.position)
    if (context.renderer) await this.compile(live, context)
    if (!this.live) return
    scene.add(this.group)
    this.stops.push(
      ground.addFloor((x, z) => (this.town?.layout.ready ? this.town.layout.topAt(x, z) : -Infinity)),
      ground.addSurface((x, z) => (this.town?.layout.ready ? this.town.layout.roofSurfaceAt(x, z) : -Infinity)),
      ground.addSurface((x, z) => this.town?.props?.walls.topAt(x, z) ?? -Infinity),
      ground.addSolids((x, z, reach, out) => {
        if (this.town?.layout.ready) this.town.layout.solids(x, z, reach, out)
        this.town?.props?.walls.solids(x, z, reach, out)
      }),
      ground.addCover((x, z) => {
        const town = this.town
        if (!town) return false
        return (town.layout.ready && town.layout.topAt(x, z) > -Infinity) || (town.streets !== null && town.streets.cover.covers(x, z))
      }),
      events.on('tileArrived', ({ r, c }) => this.tileArrived(r, c)),
      events.on('groundChanged', ({ x0, z0, x1, z1 }) => {
        const box = this.changed
        box.x0 = Math.min(box.x0, x0)
        box.z0 = Math.min(box.z0, z0)
        box.x1 = Math.max(box.x1, x1)
        box.z1 = Math.max(box.z1, z1)
      }),
    )
  }

  /**
   * Builds every material on a one-instance copy of its model, so no house,
   * window or flag stalls a frame with a compile when the town first comes
   * into view. The copies are kept, since three.js drops a build no mesh uses.
   */
  private async compile(live: Live, context: SystemContext): Promise<void> {
    const m = live.materials
    const warm = new Group()
    const made: BufferGeometry[] = []
    const one = (geometry: BufferGeometry, material: Material, extra: Record<string, number>, color = true) => {
      const source: InstanceSource = {
        [PLACE_ATTRIBUTE]: { data: new Float32Array(4), size: 4 },
        [SIZE_ATTRIBUTE]: { data: new Float32Array([1, 1, 1, 0]), size: 4 },
      }
      if (color) source[COLOR_ATTRIBUTE] = { data: new Float32Array(3), size: 3 }
      for (const [name, size] of Object.entries(extra)) source[name] = { data: new Float32Array(size), size }
      const set = new BinnedInstances(geometry, material, source, 1, 1, { name: 'warm', castShadow: true })
      for (const mesh of set.meshes) mesh.visible = true
      warm.add(set.group)
      return set
    }
    const house = { [HOUSE_CENTRE_ATTRIBUTE]: 2 }
    const sets = [
      one(houseBox(), m.walls.material, { [BUILD_ATTRIBUTE]: 4, [FACADE_ATTRIBUTE]: 4, ...house }),
      one(roofPrism(), m.roofs.material, { [ROOF_ATTRIBUTE]: 4, ...house }),
      one(chimneyGeometry(), m.chimneys.material, house),
      one(balconyGeometry(), m.balconies.material, house),
      one(windowQuad(), m.windows.material, house),
      one(flagCloth(), m.flags.material, { [FLAG_ATTRIBUTE]: 2 }),
    ]
    const quad = (material: Material, attributes: Record<string, number>) => {
      const mesh = new Mesh(windowQuad(), material)
      const vertices = mesh.geometry.getAttribute('position').count
      for (const [name, size] of Object.entries(attributes)) mesh.geometry.setAttribute(name, new BufferAttribute(new Float32Array(vertices * size), size))
      made.push(mesh.geometry)
      return mesh
    }
    const street = quad(m.streets.material, { [STREET_ATTRIBUTE]: 4, [STREET_HALF_ATTRIBUTE]: 1 })
    const houseAttributes = { color: 3, [SURF_ATTRIBUTE]: 4, [HOUSE_ATTRIBUTE]: 4 }
    const landmark = quad(m.landmarks.material, houseAttributes)
    const near = quad(m.houses.material, houseAttributes)
    const props = quad(m.props.material, houseAttributes)
    warm.add(street, landmark, near, props)
    warm.traverse((object) => {
      object.frustumCulled = false
      object.castShadow = object instanceof Mesh && object !== street
    })
    await context.precompile(warm)
    this.precompiled = () => {
      for (const set of sets) set.dispose()
      for (const geometry of made) geometry.dispose()
    }
  }

  update(frame: FrameContext): void {
    this.eye.value.copy(frame.camera.position)
    this.town?.labels?.place(frame.camera)
    const near = this.town?.near
    if (near) {
      const { x, z } = frame.camera.position
      this.nearCut.value = near.cutAt(x, z, this.nearReach)
      near.show(x, z, this.nearCut.value)
    } else this.nearCut.value = 0
    const sets = this.town?.sets
    if (!sets) return
    // At most one changed bin a frame in all, so a re-grounded tile never sends a burst.
    if (sets.walls.flush() || sets.roofs.flush() || sets.chimneys.flush() || sets.balconies.flush() || sets.windows.flush()) return
    const props = this.town?.props
    if (props) props.flags.flush()
  }

  tick(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    const tier = frame.settings.tier
    this.shadowReach.value = SHADOW_REACH[tier]
    this.propShadowReach.value = PROP_SHADOW_REACH[tier]
    this.nearReach = NEAR_REACH[tier]
    this.camera.copy(frame.camera.position)
    if (!this.town && live.data.buildings && this.options.town) this.arrive(live)
    const town = this.town
    if (!town) return
    this.applyChangedGround(town)
    const { x, z } = this.camera
    this.lit = live.frame.windowLight.value > LIT_FROM
    if (town.villageLights) town.villageLights.sprite.visible = this.lit
    town.landmarks.update(x, z, !this.options.landmarks)
    const sets = town.sets
    if (sets) {
      const shadowReach = this.shadowReach.value
      this.drawnParts = sets.walls.update(x, z, shadowReach)
      sets.roofs.update(x, z, shadowReach)
      sets.chimneys.update(x, z, shadowReach)
      sets.balconies.update(x, z, shadowReach)
      sets.windows.update(x, z)
      sets.windows.group.visible = this.lit
    }
    town.streets?.update(x, z)
    town.near?.update(x, z, this.nearReach)
    if (town.labels) town.labels.hidden = this.labelsHidden
    this.labelsShown = town.labels?.update(this.camera) ?? 0
    if (town.props) {
      town.props.cells.update(x, z, this.propShadowReach.value)
      town.props.flags.update(x, z, this.propShadowReach.value)
    }
  }

  /** The buildings arrived: they are cleaned up against the roads, the water and the track, then laid out, all through the streamer. */
  private arrive(live: Live): void {
    const { data } = live
    const parts = buildingParts(data.buildings!, data.buildingHeights)
    const landmarks = new Landmarks(data.field, BUILDING_DISTANCE, live.materials.landmarks.material)
    this.group.add(landmarks.group)
    const layout = new BuildingLayout(parts, data.field, landmarks)
    this.town = { parts, layout, landmarks, sets: null, windowPlan: null, streets: null, props: null, tileParts: [], stations: [], labels: null, labelSpots: [], villageLights: this.villageLights(live, parts), near: null }
    this.work = this.build(live, this.town)
    this.stopWork = live.streaming.schedule(() => this.step(), BUILD_BUDGET_MS, 'buildings')
  }

  private villageLights(live: Live, parts: BuildingParts): Town['villageLights'] {
    const spots = placeVillageLights(parts.centres, (x, z) => live.data.field.sampleHeight(x, z))
    if (spots.count === 0) return null
    const material = createVillageLightMaterial(
      live.frame,
      instancedBufferAttribute(new InstancedBufferAttribute(spots.positions, 3)),
      instancedBufferAttribute(new InstancedBufferAttribute(spots.strengths, 1)),
      BUILDING_DISTANCE,
    )
    const sprite = new Sprite(material.material)
    sprite.count = spots.count
    sprite.name = 'village-lights'
    sprite.frustumCulled = false
    sprite.visible = false
    this.group.add(sprite)
    return { sprite, material }
  }

  /** One small piece of the town's work; true while more is waiting now. */
  private step(): boolean {
    try {
      if (this.work) {
        const next = this.work.next()
        if (!next.done) return next.value
        this.work = null
      }
      return this.reground(performance.now() + BUILD_BUDGET_MS)
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
      console.error(`buildings failed: ${this.error}`)
      this.stopWork?.()
      this.stopWork = null
      this.work = null
      return false
    }
  }

  /** Yields true while it has more to do at once, false while it waits for the forests. */
  private *build(live: Live, town: Town): Generator<boolean, void> {
    const { data, materials } = live
    const worldSize = data.field.size * data.field.metresPerPixel
    const parts = town.parts
    const stretches = data.streets ? yield* slices(planStreetsSteps(data.streets)) : null
    clearStationParts(parts.centres, parts.size, parts.height, parts.flags)
    trimRoadParts(parts.centres, parts.size, parts.height, data.roads.trims)
    yield* slices(keepHousesDrySteps(parts.centres, parts.size, parts.height, parts.angle, data.ribbons, (x, z) => data.atlas.shoreSmooth(x, z).d > 0, (x, z, reach) => data.atlas.mayReach(x, z, reach)))
    // Last, so no earlier move puts a wall back on the track.
    yield* slices(keepTrackClearSteps(data.buildings!, data.line, new TrackFrame(data.line, lineTimetable(data.line)), LANDMARK_HASHES, parts.sheds))
    const layout = town.layout
    while (!layout.build(performance.now() + BUILD_BUDGET_MS)) yield true
    for (let i = 0; i < town.parts.count; i++) if (layout.landmarkOf[i]! >= 0) layout.tops[i] = town.landmarks.topOf(layout.landmarkOf[i]!)
    town.tileParts = instancesByTile(layout.walls.place, worldSize)
    town.stations = stationSpots(layout, data.line.stations)
    const { centres } = town.parts
    town.labelSpots = town.stations.map((st) => ({ name: st.name, building: st.building, position: new Vector3(centres[st.building * 2]!, layout.tops[st.building]! + LABEL_LIFT, centres[st.building * 2 + 1]!) }))
    town.labels = new StationLabels(town.labelSpots, this.options.labelView && this.canvas ? this.options.labelView(this.canvas, town.labelSpots.map((spot) => spot.name)) : null, this.heightAt)
    yield true

    const binned = (geometry: BufferGeometry, material: Material, arrays: InstanceArrays, name: string, castShadow: boolean) => {
      const set = new BinnedInstances(geometry, material, instanceSource(arrays), worldSize, BUILDING_DISTANCE, { name, castShadow, receiveShadow: true })
      set.update(this.camera.x, this.camera.z)
      this.group.add(set.group)
      return set
    }
    const walls = binned(houseBox(), materials.walls.material, layout.walls, 'building-walls', true)
    yield true
    const roofs = binned(roofPrism(), materials.roofs.material, layout.roofs, 'building-roofs', true)
    yield true
    const chimneys = binned(chimneyGeometry(), materials.chimneys.material, layout.chimneys, 'building-chimneys', true)
    const balconies = binned(balconyGeometry(), materials.balconies.material, layout.balconies, 'building-balconies', true)
    yield true
    const frames = layout.wallFrames()
    const build = layout.walls.extra[BUILD_ATTRIBUTE]!.data
    const facade = layout.walls.extra[FACADE_ATTRIBUTE]!.data
    const windowPlan = planLitWindows(frames, build, facade, town.parts.hashes, town.parts.count)
    const owners = new Float32Array(windowPlan.owner.length * 2)
    windowPlan.owner.forEach((i, k) => owners.set([town.parts.centres[i * 2]!, town.parts.centres[i * 2 + 1]!], k * 2))
    const lights: InstanceArrays = { place: new Float32Array(windowPlan.owner.length * 4), size: new Float32Array(windowPlan.owner.length * 4), color: new Float32Array(windowPlan.owner.length * 3), extra: { [HOUSE_CENTRE_ATTRIBUTE]: { data: owners, size: 2 } } }
    placeLitWindows(frames, build, facade, windowPlan, lights.place, lights.size)
    const windows = binned(windowQuad(), materials.windows.material, lights, 'building-windows', false)
    windows.group.visible = this.lit
    town.windowPlan = windowPlan
    town.sets = { walls, roofs, chimneys, balconies, windows }
    const near = new NearHouses(layout, materials.houses.material, worldSize, windowPlan, town.stations)
    near.update(this.camera.x, this.camera.z, this.nearReach)
    this.group.add(near.group)
    town.near = near
    this.stopNear = live.streaming.schedule(() => this.nearStep(), NEAR_BUDGET_MS, 'near-houses')
    yield true

    if (stretches) {
      const cover = yield* slices(streetCoverSteps(stretches))
      town.streets = new StreetMeshes(stretches, cover, data.field, materials.streets.material)
      town.streets.update(this.camera.x, this.camera.z)
      this.group.add(town.streets.group)
    }
    const half = worldSize / 2
    live.events.emit('coverChanged', { x0: -half, z0: -half, x1: half, z1: half })
    yield true

    // Benches and fences keep out of the forests, so the props wait for the real forest mask.
    while (!data.forestReady) yield false
    if (!town.streets) return
    const input: LifeInput = {
      field: data.field,
      ...town.parts,
      styles: layout.styles,
      walls: frames,
      build,
      facade,
      stretches: town.streets.stretches,
      cover: town.streets.cover,
      stations: town.stations,
      forest: (x, z) => data.forest.coverage(x, z),
      water: (x, z, margin) => data.atlas.shoreSmooth(x, z).d > -margin || waterAt(data.ribbons, x, z, margin) !== null,
    }
    const plan = yield* slices(planLifeSteps(input))
    yield true
    const f = plan.flags.length / 5
    const flagKinds = new Float32Array(f * 2)
    const flags: InstanceArrays = { place: new Float32Array(f * 4), size: new Float32Array(f * 4), color: new Float32Array(f * 3), extra: { [FLAG_ATTRIBUTE]: { data: flagKinds, size: 2 } } }
    for (let k = 0; k < f; k++) {
      placeFlag(plan, k, data.field, flags.place, flags.size)
      flagKinds[k * 2] = plan.flags[k * 5 + 4]!
      flagKinds[k * 2 + 1] = mix(k, 7)
    }
    const propSet = (geometry: BufferGeometry, material: Material, arrays: InstanceArrays, name: string) => {
      const set = new BinnedInstances(geometry, material, instanceSource(arrays), worldSize, PROP_DISTANCE, { name, castShadow: true, receiveShadow: true })
      set.update(this.camera.x, this.camera.z)
      this.group.add(set.group)
      return set
    }
    const cells = new PropCells(plan, input, materials.props.material, worldSize, PROP_DISTANCE)
    cells.update(this.camera.x, this.camera.z, this.propShadowReach.value)
    this.group.add(cells.group)
    town.props = { plan, input, cells, flags: propSet(flagCloth(), materials.flags.material, flags, 'flags'), walls: new StreetWalls(plan, (x, z) => data.field.sampleHeight(x, z)) }
    this.stopProps = live.streaming.schedule(() => this.propStep(), PROP_BUDGET_MS, 'props')
  }

  private propStep(): boolean {
    const cells = this.town?.props?.cells
    if (!cells) return false
    try {
      return cells.step(performance.now() + 1)
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
      console.error(`props failed: ${this.error}`)
      this.stopProps?.()
      this.stopProps = null
      return false
    }
  }

  private nearStep(): boolean {
    const near = this.town?.near
    if (!near) return false
    try {
      return near.step(performance.now() + 1)
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
      console.error(`near houses failed: ${this.error}`)
      this.stopNear?.()
      this.stopNear = null
      return false
    }
  }

  /** Neighbours too, since their corners and eaves may reach into the tile. */
  private tileArrived(r: number, c: number): void {
    for (let tr = r - 1; tr <= r + 1; tr++) {
      for (let tc = c - 1; tc <= c + 1; tc++) {
        if (tr < 0 || tc < 0 || tr >= TILE_GRID || tc >= TILE_GRID) continue
        const tile = tr * TILE_GRID + tc
        if (!this.regroundTiles.includes(tile)) this.regroundTiles.push(tile)
      }
    }
  }

  /** Lays the parts of arrived tiles out again, then sends the moved instances. Returns true while more waits. */
  private reground(deadline: number): boolean {
    const town = this.town
    const live = this.live
    if (this.regroundFinish) {
      if (!this.regroundFinish.next().done) return true
      this.regroundFinish = null
      return this.regroundTiles.length > 0
    }
    if (!town?.sets || !live || this.regroundTiles.length === 0) return town?.streets?.reground(deadline) ?? false
    const layout = town.layout
    let n = 0
    while (this.regroundTiles.length > 0) {
      const parts = town.tileParts[this.regroundTiles[0]!]!
      while (this.regroundCursor < parts.length) {
        const i = parts[this.regroundCursor++]!
        // Church towers are laid out with their church.
        if (i < layout.count) {
          layout.place(i)
          this.nearMoved.push(i)
        }
        // A part on detailed ground takes up to a millisecond to place, so the clock is read often.
        if (++n % 8 === 0 && performance.now() > deadline) return true
      }
      this.regrounded.add(this.regroundTiles.shift()!)
      this.regroundCursor = 0
    }
    this.regroundFinish = this.finishReground(town, live)
    return true
  }

  /** What follows the houses placed again on new ground: landmarks, labels, the binned sets, lit windows and props, one piece a step. */
  private *finishReground(town: Town, live: Live): Generator<void, void> {
    const layout = town.layout
    const sets = town.sets!
    town.landmarks.reground()
    town.near?.moved(this.nearMoved)
    this.nearMoved.length = 0
    for (let i = 0; i < layout.count; i++) if (layout.landmarkOf[i]! >= 0) layout.tops[i] = town.landmarks.topOf(layout.landmarkOf[i]!)
    for (const spot of town.labelSpots) spot.position.y = layout.tops[spot.building]! + LABEL_LIFT
    const moved = new Set<number>()
    for (const tile of this.regrounded) {
      const r = Math.floor(tile / TILE_GRID)
      const c = tile % TILE_GRID
      for (let tr = Math.max(r - 1, 0); tr <= Math.min(r + 1, TILE_GRID - 1); tr++) {
        for (let tc = Math.max(c - 1, 0); tc <= Math.min(c + 1, TILE_GRID - 1); tc++) moved.add(tr * TILE_GRID + tc)
      }
    }
    yield
    sets.walls.sourceChanged(this.regrounded)
    sets.roofs.sourceChanged(moved)
    yield
    sets.chimneys.sourceChanged(moved)
    sets.balconies.sourceChanged(moved)
    this.regrounded.clear()
    yield
    if (town.windowPlan) {
      const windows = sets.windows.source
      placeLitWindows(layout.wallFrames(), layout.walls.extra[BUILD_ATTRIBUTE]!.data, layout.walls.extra[FACADE_ATTRIBUTE]!.data, town.windowPlan, windows[PLACE_ATTRIBUTE]!.data, windows[SIZE_ATTRIBUTE]!.data)
      sets.windows.sourceChanged(moved)
      yield
    }
    const props = town.props
    if (props) {
      const worldSize = live.data.field.size * live.data.field.metresPerPixel
      props.cells.replace((k, x, z) => props.plan.boxes[k * R] === MODE_WINDOW && moved.has(tileOf(x, z, worldSize)))
    }
  }

  /** Streets, props and flags follow the drawn ground; the houses follow the tiles. */
  private applyChangedGround(town: Town): void {
    const box = this.changed
    if (box.x0 > box.x1) return
    const { x0, z0, x1, z1 } = box
    box.x0 = Infinity
    box.z0 = Infinity
    box.x1 = -Infinity
    box.z1 = -Infinity
    town.streets?.heightsChanged(x0, z0, x1, z1)
    const props = town.props
    const live = this.live
    if (!props || !live) return
    const worldSize = live.data.field.size * live.data.field.metresPerPixel
    props.cells.replace((k, x, z) => props.plan.boxes[k * R] !== MODE_WINDOW && x >= x0 && x <= x1 && z >= z0 && z <= z1)
    const place = props.flags.source[PLACE_ATTRIBUTE]!.data
    const size = props.flags.source[SIZE_ATTRIBUTE]!.data
    const tiles = new Set<number>()
    for (let k = 0; k < place.length / 4; k++) {
      const x = place[k * 4]!
      const z = place[k * 4 + 2]!
      if (x < x0 || x > x1 || z < z0 || z > z1) continue
      placeFlag(props.plan, k, live.data.field, place, size)
      tiles.add(tileOf(x, z, worldSize))
    }
    if (tiles.size > 0) props.flags.sourceChanged(tiles)
  }

  settled(): boolean {
    if (!this.options.town || this.error !== '') return true
    const live = this.live
    const town = this.town
    if (!live || !town) return false
    if (this.work !== null && !(live.data.forestReady === false && town.sets !== null && town.streets !== null)) return false
    if (this.regroundTiles.length > 0 || this.regroundFinish !== null || (town.streets?.regroundPending() ?? 0) > 0) return false
    const sets = town.sets
    if (!sets) return false
    if (town.near?.pending() || town.props?.cells.pending()) return false
    return !sets.walls.pending() && !sets.roofs.pending() && !sets.chimneys.pending() && !sets.balconies.pending() && !sets.windows.pending()
  }

  stats(): Record<string, number | string> {
    const town = this.town
    const sets = town?.sets
    const all = sets ? [sets.walls, sets.roofs, sets.chimneys, sets.balconies, ...(this.lit ? [sets.windows] : [])] : []
    const props = town?.props
    const propCells = props?.cells.stats()
    const near = town?.near?.stats()
    return {
      buildingsLoaded: town?.layout.ready ? 1 : 0,
      buildingParts: town?.parts.count ?? 0,
      buildingsDrawn: this.drawnParts,
      buildingBins: all.reduce((n, set) => n + set.shownBins, 0),
      buildingTriangles: Math.round(all.reduce((n, set) => n + set.shownTriangles(), 0)),
      litWindows: sets?.windows.total ?? 0,
      landmarksDrawn: town?.landmarks.drawn ?? 0,
      landmarkTriangles: town?.landmarks.triangles() ?? 0,
      labelsShown: this.labelsShown,
      streetMeshes: town?.streets?.drawn ?? 0,
      streetStretches: town?.streets?.stretches.length ?? 0,
      props: props ? props.cells.total + props.flags.total : 0,
      propBins: (propCells?.drawn ?? 0) + (props?.flags.shownBins ?? 0),
      propTriangles: propCells?.triangles ?? 0,
      buildingsError: this.error,
      nearHouseCells: near?.cells ?? 0,
      nearHouseTriangles: near?.triangles ?? 0,
      nearHouseCut: Math.round(this.nearCut.value),
    }
  }

  dispose(): void {
    this.stopWork?.()
    this.stopWork = null
    this.stopNear?.()
    this.stopNear = null
    this.stopProps?.()
    this.stopProps = null
    this.work = null
    for (const stop of this.stops.splice(0)) stop()
    const town = this.town
    this.town = null
    if (town) {
      if (town.sets) for (const set of Object.values(town.sets)) set.dispose()
      town.streets?.dispose()
      town.props?.cells.dispose()
      town.props?.flags.dispose()
      town.landmarks.dispose()
      town.near?.dispose()
      town.labels?.dispose()
      if (town.villageLights) {
        town.villageLights.sprite.removeFromParent()
        town.villageLights.material.dispose()
      }
    }
    this.group.removeFromParent()
    this.precompiled?.()
    this.precompiled = null
    const live = this.live
    this.live = null
    if (live) for (const handle of Object.values(live.materials)) handle.dispose()
  }
}

/**
 * Lays every building out at once on the current heights, with the landmark
 * models, and nothing drawn: for Node tests and tools that ask where houses
 * stand. Call after the same clean-ups the system makes, if they matter.
 */
export function layOutBuildings(packed: Packed<BuildingsHeader>, field: Heightfield, heights: Packed<BuildingHeightsHeader> | null = null, sheds: Map<number, TrackShed> = new Map()): { layout: BuildingLayout; landmarks: Landmarks } {
  const landmarks = new Landmarks(field, BUILDING_DISTANCE, new MeshBasicNodeMaterial())
  return { layout: new BuildingLayout({ ...buildingParts(packed, heights), sheds }, field, landmarks).finish(), landmarks }
}
