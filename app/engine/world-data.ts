// Order matters: the track profile comes from `track.bin` alone, the railway corridor
// is planned from it, and every height block gets the corridor before anyone reads it.
import firstFrame from './data/first-frame.json'
import { unpack, type BuildingHeightsHeader, type BuildingsHeader, type RoadsHeader, type StreetsHeader, type Packed, type PolygonHeader, type TrackHeader } from './data/unpack'
import { decodePng16, decodePngRgba8, type Png16, type PngRgba8 } from './data/png16'
import { applyCorridorTile, planCorridor, type Corridor } from './terrain/corridor'
import { FAR_PATH } from './terrain/far'
import {
  heightfieldFromLow,
  setActiveHeightfield,
  TILES,
  tileOrder,
  tilePath,
  writeTile,
  type FetchBytes,
  Heightfield,
} from './terrain/heightfield'
import { LAND_COVER_PATH, LandCover } from './terrain/land-cover'
import { Mask, polygonMask } from './terrain/masks'
import { buildTrackLine, type TrackLine } from './track/line'
import { applyShoreAfter, applyShoreTile, planShore, type Shore } from './terrain/shore'
import { DepthAtlas } from './water/depth-atlas'
import { atlasOptions, isMilky, lakeSurfaces } from './water/lakes'
import { readBedGrids } from './water/bathymetry'
import { smoothLakes } from './water/rings'
import { buildRivers, type RiverRibbon } from './water/rivers'
import { planRoads, type RoadNetwork } from './roads/network'
import { applyRoadTile, planRoadCorridor, type RoadCorridor } from './roads/corridor'
import { ChannelPlan } from './water/channel'
import { applyRibbonFitTile, FULL_DENSITY, planRibbonFit, roadRibbonPoints, trackRibbonPoints, type RibbonFit } from './terrain/ribbons'
import { passingLoops } from './track/loops'

const STREAM_CONCURRENCY = 4

/** The forest polygons, rasterised into `WorldData.forest`. */
export const FORESTS_PATH = '/data/forests.bin'
/** The glacier polygons, rasterised into `WorldData.glacier`. */
export const GLACIERS_PATH = '/data/glaciers.bin'

const FILES = {
  low: '/data/heightmap/low.png',
  track: '/data/track.bin',
  lakes: '/data/lakes.bin',
  bathymetry: '/data/bathymetry.bin',
  glaciers: GLACIERS_PATH,
  buildings: '/data/buildings.bin',
  buildingHeights: '/data/building-heights.bin',
  streets: '/data/streets.bin',
  forests: FORESTS_PATH,
  rivers: '/data/rivers.bin',
  roads: '/data/roads.bin',
  far: FAR_PATH,
  relief: '/data/relief.png',
  landCover: LAND_COVER_PATH,
} as const

const listed: string[] = [...firstFrame.files, ...firstFrame.deferred]
for (const path of Object.values(FILES)) {
  if (!listed.includes(path)) {
    throw new Error(`${path} is loaded but listed in neither part of first-frame.json`)
  }
}
for (const path of [FILES.low, FILES.track, FILES.lakes, FILES.bathymetry, FILES.glaciers, FILES.rivers, FILES.roads]) {
  if (!firstFrame.files.includes(path)) throw new Error(`${path} is needed for the first frame but listed as deferred`)
}

export interface WorldData {
  field: Heightfield
  line: TrackLine
  corridor: Corridor
  shore: Shore
  atlas: DepthAtlas
  ribbons: RiverRibbon[]
  /** Where the ribbons are cut into the ground: their surfaces and the points the detail patches stay under (`water/channel.ts`). */
  channels: ChannelPlan
  /** The main roads, their car routes and lamps (`roads/network.ts`). Loaded before the first frame, because they shape the terrain. */
  roads: RoadNetwork
  roadCorridor: RoadCorridor
  /** Ribbon points the ground is lowered under after the corridors (`terrain/ribbons.ts`). */
  groundFit: RibbonFit
  forest: Mask
  /** True once `forest` holds the real mask instead of the empty placeholder. */
  forestReady: boolean
  glacier: Mask
  /** What the ground is made of; set before `forestReady`, so the foliage has it when it starts. */
  landCover: LandCover | null
  lakes: Packed<PolygonHeader>
  buildings: Packed<BuildingsHeader> | null
  /** Measured heights for the Swiss buildings, part by part; null until loaded, or when it does not match `buildings`. */
  buildingHeights: Packed<BuildingHeightsHeader> | null
  streets: Packed<StreetsHeader> | null
  /** River centre lines (`water/rivers.ts`). Loaded before the first frame, because the ribbons shape the terrain. */
  rivers: Packed<PolygonHeader> | null
  far: Png16 | null
  tilesLoaded: Uint8Array
  /** Staged streaming only: `field` takes a tile from here once the drawn terrain shows it, so queries agree with the picture. */
  incoming: Heightfield | null
  cancelled: boolean
  prefetched: Map<string, Promise<ArrayBuffer>>
}

/** On the main thread it is one half-second task, so the page runs it in the terrain worker. */
export type RasteriseForest = (buffer: ArrayBuffer) => Promise<Mask>

export interface StreamEvents {
  tile?(r: number, c: number): void
  buildings?(packed: Packed<BuildingsHeader>): void
  forests?(mask: Mask): void
  far?(png: Png16): void
  relief?(png: PngRgba8): void
  landCover?(cover: LandCover): void
  rivers?(packed: Packed<PolygonHeader>): void
}

async function loadTile(fetchBytes: FetchBytes, data: WorldData, r: number, c: number): Promise<void> {
  const index = r * TILES.grid + c
  if (data.tilesLoaded[index]) return
  const target = data.incoming ?? data.field
  const path = tilePath(r, c)
  const bytes = await (data.prefetched.get(path) ?? fetchBytes(path))
  data.prefetched.delete(path)
  await writeTile(target, r, c, bytes)
  shapeTile(target, data, index)
  data.tilesLoaded[index] = 1
}

/** The roads leave every pixel the railway, a lake or a river set; last, the ground is lowered under every ribbon. */
function shapeTile(field: Heightfield, plans: Pick<WorldData, 'shore' | 'corridor' | 'roadCorridor' | 'groundFit'>, tile: number): void {
  applyShoreTile(field, plans.shore, tile)
  applyCorridorTile(field, plans.corridor, tile)
  applyRoadTile(field, plans.roadCorridor, tile)
  applyShoreAfter(field, plans.shore, tile)
  applyRibbonFitTile(field, plans.groundFit, tile)
}

/** Call once the terrain drawn there was built from the staged heights. */
export function commitTile(data: WorldData, r: number, c: number): void {
  const from = data.incoming
  if (!from) return
  const size = TILES.size
  const field = data.field
  for (let y = 0; y < size; y++) {
    const start = (r * size + y) * field.size + c * size
    field.heights.set(from.heights.subarray(start, start + size), start)
  }
  field.refreshDiagonals(c * size, r * size, (c + 1) * size - 1, (r + 1) * size - 1)
}

/**
 * @param whole Every heightmap tile goes into the heights before this returns, not
 *   only the nearest, and the deferred files download meanwhile, for a start that
 *   stays covered until the view is built anyway.
 */
export async function openWorld(fetchBytes: FetchBytes, focus: { x: number; z: number }, whole = false): Promise<WorldData> {
  // The list, not this function, decides what is fetched before the first
  // frame: a file moved from `deferred` to `files` is fetched here and used
  // from here later.
  const prefetched = new Map<string, Promise<ArrayBuffer>>()
  for (const path of firstFrame.files) {
    if (path.startsWith('/data/')) prefetched.set(path, fetchBytes(path))
  }
  // Fetched while the plans below are made, and waited for only where they are read.
  const early = new Map<string, Promise<ArrayBuffer>>()
  if (whole) {
    for (let r = 0; r < TILES.grid; r++) for (let c = 0; c < TILES.grid; c++) early.set(tilePath(r, c), fetchBytes(tilePath(r, c)))
    for (const path of firstFrame.deferred) if (path.startsWith('/data/')) early.set(path, fetchBytes(path))
    for (const promise of early.values()) promise.catch(() => {})
  }
  const get = (path: string) => prefetched.get(path) ?? fetchBytes(path)
  const [field, track, lakes, beds, glaciers, rivers, roadsPacked] = await Promise.all([
    get(FILES.low).then(heightfieldFromLow),
    get(FILES.track).then((b) => unpack<TrackHeader>(b)),
    get(FILES.lakes).then((b) => smoothLakes(unpack<PolygonHeader>(b))),
    get(FILES.bathymetry).then((b) => readBedGrids(unpack(b))),
    get(FILES.glaciers).then((b) => unpack<PolygonHeader>(b)),
    get(FILES.rivers).then((b) => unpack<PolygonHeader>(b)),
    get(FILES.roads).then((b) => unpack<RoadsHeader>(b)),
    ...prefetched.values(),
  ])
  const line = buildTrackLine(track)
  const corridor = planCorridor(field, line, TILES.size)
  const atlas = new DepthAtlas(lakes.metres('coords'), lakes.raw.offsets as Int32Array, lakeSurfaces(lakes), atlasOptions(lakes, beds))
  const milky = new Uint8Array(atlas.rects.map((r) => (isMilky(lakes.header.names[r.lake] ?? '') ? 1 : 0)))
  const roads = planRoads(roadsPacked, line)
  const ribbons = buildRivers(rivers, field, atlas, milky, line, roads)
  const shore = planShore(field, atlas, ribbons, corridor)
  const roadCorridor = planRoadCorridor(field, roads, corridor, shore, line)
  const groundFit = planRibbonFit(field, [
    roadRibbonPoints(roads, FULL_DENSITY),
    trackRibbonPoints(line, passingLoops(line).sideAt, FULL_DENSITY),
  ])
  // Each loaded tile is shaped as it arrives, so only the ones still coarse are shaped here.
  if (!whole) for (let tile = 0; tile < TILES.grid * TILES.grid; tile++) shapeTile(field, { shore, corridor, roadCorridor, groundFit }, tile)
  setActiveHeightfield(field)

  const data: WorldData = {
    field,
    line,
    corridor,
    shore,
    atlas,
    ribbons,
    channels: new ChannelPlan(ribbons, field, line),
    roads,
    roadCorridor,
    groundFit,
    forest: Mask.empty(field.size, field.metresPerPixel),
    forestReady: false,
    // Left to the terrain worker for a whole start, which rasterises it while this thread works.
    glacier: whole ? Mask.empty(field.size, field.metresPerPixel) : polygonMask(glaciers, field),
    landCover: null,
    lakes,
    buildings: null,
    buildingHeights: null,
    streets: null,
    rivers,
    far: null,
    tilesLoaded: new Uint8Array(TILES.grid * TILES.grid),
    incoming: null,
    cancelled: false,
    prefetched: new Map([...prefetched, ...early]),
  }
  const nearest = tileOrder(field, focus).slice(0, whole ? undefined : firstFrame.nearestTiles)
  await Promise.all(nearest.map(({ r, c }) => loadTile(fetchBytes, data, r, c)))
  return data
}

export async function streamRest(
  fetchBytes: FetchBytes,
  data: WorldData,
  focus: { x: number; z: number },
  events: StreamEvents = {},
  options: { rasteriseForest?: RasteriseForest; staged?: boolean; forestDone?: boolean | Promise<void> } = {},
): Promise<void> {
  const { rasteriseForest, staged = false, forestDone = false } = options
  if (staged && !data.incoming) {
    const field = data.field
    data.incoming = new Heightfield(field.size, field.metresPerPixel, field.heights.slice())
  }
  const queue = tileOrder(data.field, focus).filter(({ r, c }) => !data.tilesLoaded[r * TILES.grid + c])
  const workers = Array.from({ length: STREAM_CONCURRENCY }, async () => {
    for (let next = queue.shift(); next && !data.cancelled; next = queue.shift()) {
      await loadTile(fetchBytes, data, next.r, next.c)
      if (data.cancelled) return
      events.tile?.(next.r, next.c)
    }
  })
  const deferred = (async () => {
    const [buildings, heights, forests, streets, landCover] = await Promise.all([
      (data.prefetched.get(FILES.buildings) ?? fetchBytes(FILES.buildings)).then((b) => unpack<BuildingsHeader>(b)),
      (data.prefetched.get(FILES.buildingHeights) ?? fetchBytes(FILES.buildingHeights)).then((b) => unpack<BuildingHeightsHeader>(b)),
      data.prefetched.get(FILES.forests) ?? fetchBytes(FILES.forests),
      (data.prefetched.get(FILES.streets) ?? fetchBytes(FILES.streets)).then((b) => unpack<StreetsHeader>(b)),
      (data.prefetched.get(FILES.landCover) ?? fetchBytes(FILES.landCover)).then(decodePngRgba8),
    ])
    data.landCover = LandCover.fromPng(landCover, data.field.size * data.field.metresPerPixel)
    events.landCover?.(data.landCover)
    // Before the buildings event: the town is built from both.
    data.streets = streets
    data.buildingHeights = heights.header.count === buildings.header.count ? heights : null
    data.buildings = buildings
    events.buildings?.(buildings)
    if (forestDone) {
      await forestDone
      data.forestReady = true
      return
    }
    data.forest = rasteriseForest
      ? await rasteriseForest(forests)
      : polygonMask(unpack<PolygonHeader>(forests), data.field)
    data.forestReady = true
    events.forests?.(data.forest)
  })()
  const far = (async () => {
    data.far = await decodePng16(await (data.prefetched.get(FILES.far) ?? fetchBytes(FILES.far)))
    events.far?.(data.far)
  })()
  const relief = (async () => {
    const png = await decodePngRgba8(await (data.prefetched.get(FILES.relief) ?? fetchBytes(FILES.relief)))
    events.relief?.(png)
  })()
  const rivers = (async () => {
    data.rivers = unpack<PolygonHeader>(await (data.prefetched.get(FILES.rivers) ?? fetchBytes(FILES.rivers)))
    events.rivers?.(data.rivers)
  })()
  await Promise.all([...workers, deferred, far, relief, rivers])
}

export async function loadWorldData(
  fetchBytes: FetchBytes,
  focus: { x: number; z: number } = { x: 0, z: 0 },
): Promise<WorldData & { buildings: Packed<BuildingsHeader>; streets: Packed<StreetsHeader> }> {
  const data = await openWorld(fetchBytes, focus)
  await streamRest(fetchBytes, data, focus)
  return data as WorldData & { buildings: Packed<BuildingsHeader>; streets: Packed<StreetsHeader> }
}
