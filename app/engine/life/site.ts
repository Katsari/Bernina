/**
 * The ground animals and people are placed on: the foliage's exclusion data
 * (lakes, rivers, glaciers, forests, the track), with houses, streets, main
 * roads and villages kept clear. The life system and `npm run test:life`
 * build it the same way, so a test answers for the game.
 */
import { planStreetsSteps, StreetCover, streetCoverSteps, type Stretch } from '../buildings/streets'
import type { BuildingsHeader, Packed, PolygonHeader, StreetsHeader } from '../data/unpack'
import { FootprintIndex } from '../foliage/footprints'
import { createSite, type FoliageSite } from '../foliage/placement'
import { villageMask } from '../foliage/village'
import type { Mask } from '../terrain/masks'
import type { Heightfield } from '../terrain/heightfield'
import type { RoadNetwork } from '../roads/network'
import type { TrackLine } from '../track/line'

/** Metres past each wall that count as a house: the roof overhang and a step. */
const HOUSE_MARGIN = 1

export interface LifeGround {
  /** Final heights: every heightmap tile loaded. */
  field: Heightfield
  forest: Mask
  glacier: Mask
  lakes: Packed<PolygonHeader>
  line: TrackLine
  rivers: Packed<PolygonHeader> | null
  buildings: Packed<BuildingsHeader>
  streets: Packed<StreetsHeader>
  roads: RoadNetwork
}

/** The main roads' asphalt and verges, half a metre wider, as the street cover tests them. */
function roadCover(network: RoadNetwork): StreetCover {
  return new StreetCover(network.pieces.map((p) => {
    const centre = new Float32Array(p.n * 2)
    const half = new Float32Array(p.n)
    for (let i = 0; i < p.n; i++) {
      centre[i * 2] = p.x[i]!
      centre[i * 2 + 1] = p.z[i]!
      half[i] = p.half[i]! + p.shoulder[i]! + 0.5
    }
    // The cover reads only the centre line and half-widths.
    return { centre, half } as unknown as Stretch
  }))
}

/**
 * Builds the site a piece a step: the street plan and its cover, shared with
 * the town, come in slices; the houses, the main roads and the villages each
 * take a step. `step` returns true while more is waiting; `site` is set once
 * it returns false.
 */
export class LifeSiteBuilder {
  site: FoliageSite | null = null
  private readonly streets: Generator<void, StreetCover>
  private streetCover: StreetCover | null = null
  private houses: FootprintIndex | null = null
  private roads: StreetCover | null = null
  private village: ReturnType<typeof villageMask> | null = null

  constructor(private readonly ground: LifeGround) {
    const streets = ground.streets
    this.streets = (function* () {
      return yield* streetCoverSteps(yield* planStreetsSteps(streets))
    })()
  }

  step(): boolean {
    if (this.site) return false
    const ground = this.ground
    const field = ground.field
    if (!this.streetCover) {
      const next = this.streets.next()
      if (next.done) this.streetCover = next.value
      return true
    }
    if (!this.houses) {
      this.houses = new FootprintIndex(ground.buildings, field.size * field.metresPerPixel, HOUSE_MARGIN)
      return true
    }
    if (!this.roads) {
      this.roads = roadCover(ground.roads)
      return true
    }
    if (!this.village) {
      this.village = villageMask(ground.buildings.metres('centres'), ground.buildings.metres('size'), field.size, field.metresPerPixel)
      return true
    }
    const { houses, roads, streetCover } = this
    const blocked = (x: number, z: number): boolean => houses!.covers(x, z) || roads!.covers(x, z) || streetCover!.covers(x, z)
    this.site = createSite(field, ground.forest, ground.glacier, ground.lakes, ground.line, blocked, ground.rivers, undefined, this.village!)
    return false
  }
}

/** The whole site at once, for tests and tools. */
export function lifeSite(ground: LifeGround): FoliageSite {
  const builder = new LifeSiteBuilder(ground)
  while (builder.step());
  return builder.site!
}
