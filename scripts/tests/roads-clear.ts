/**
 * Clear carriageways for `roads.test.ts`:
 *
 * - Every single-lane run on a two-way road is a hairpin or a road mapped too
 *   narrow for two lanes; none comes from a house.
 * - Every roundabout is a closed ring of pieces, two lanes wide or more, with
 *   no single-lane zone, and the car routes drive round the rings they meet
 *   counterclockwise seen from above.
 * - No house part (after the town's own moves), guard rail, bridge parapet,
 *   pier or gallery pillar stands on any road's asphalt.
 */
import { clearStationParts } from '../../app/engine/cablecars/stations'
import { buildingParts } from '../../app/engine/buildings/layout'
import { keepHousesDry, trimRoadParts } from '../../app/engine/buildings/keep-dry'
import { keepTrackClear } from '../../app/engine/buildings/track-clear'
import { LANDMARK_HASHES } from '../../app/engine/buildings/landmark-models'
import { pierPlacements, railPlacements, RAIL_SEGMENT } from '../../app/engine/roads/furniture'
import { ROAD_FLAG, type RoadNetwork } from '../../app/engine/roads/network'
import { roadStructureSolids } from '../../app/engine/roads/solids'
import { buildLoop } from '../../app/engine/roads/traffic'
import { FixedBoxes, SOLID_WALL } from '../../app/engine/solid-boxes'
import { CURB, GALLERY_HEIGHT, GALLERY_ROOF, GIRDER, PARAPET, PARAPET_WIDTH, PIER_HALF, PILLAR, PILLAR_SPACING } from '../../app/engine/systems/roads/meshes'
import { lineTimetable, TrackFrame } from '../../app/engine/train/layout'
import { fromWorld } from '../../app/engine/geo'
import type { WorldData } from '../../app/engine/world-data'

/** Least asphalt half-width for two lanes, in metres (`CAR_HALF` in `scripts/roads.py`). */
const TWO_LANES = 2.8
/** Spacing of the test points over the asphalt, and how far inside its edge they start, in metres. */
const GRID = 0.5
const INSET = 0.15
/** A solid counts as on the road where it spans from under the deck to this far over it, in metres. */
const OVER_DECK = 2.5
const UNDER_DECK = 0.5

type Check = (label: string, ok: boolean, detail?: string) => void

function place(x: number, z: number): string {
  const g = fromWorld(x, 0, z)
  return `${g.lat.toFixed(5)},${g.lon.toFixed(5)}`
}

/** Walks the asphalt of every open section of every piece in a grid, with its deck height. */
function forAsphalt(network: RoadNetwork, skip: number, visit: (x: number, y: number, z: number, piece: number) => void): void {
  network.pieces.forEach((p, pi) => {
    for (let i = 0; i + 1 < p.n; i++) {
      if ((p.flags[i]! | p.flags[i + 1]!) & skip) continue
      const length = p.along[i + 1]! - p.along[i]!
      const steps = Math.max(1, Math.ceil(length / GRID))
      for (let q = 0; q < steps; q++) {
        const t = q / steps
        const x = p.x[i]! + (p.x[i + 1]! - p.x[i]!) * t
        const y = p.y[i]! + (p.y[i + 1]! - p.y[i]!) * t
        const z = p.z[i]! + (p.z[i + 1]! - p.z[i]!) * t
        const tx = p.tx[i]! + (p.tx[i + 1]! - p.tx[i]!) * t
        const tz = p.tz[i]! + (p.tz[i + 1]! - p.tz[i]!) * t
        const l = Math.hypot(tx, tz) || 1
        const half = p.half[i]! + (p.half[i + 1]! - p.half[i]!) * t - INSET
        for (let o = -half; o <= half + 1e-6; o += GRID) visit(x + (tz / l) * o, y, z - (tx / l) * o, pi)
      }
    }
  })
}

/** Counts asphalt points inside any box of `boxes`, and names the first few places. */
function onAsphalt(network: RoadNetwork, boxes: FixedBoxes, skip: number): { hits: number; places: string[] } {
  let hits = 0
  const places: string[] = []
  const seen = new Set<number>()
  forAsphalt(network, skip, (x, y, z) => {
    let hit = -1
    boxes.layer(x, z, 0, {
      box(_kind, id, bx, by, bz, ux, uz, hl, hw, h) {
        if (hit >= 0 || by > y + OVER_DECK || by + h < y - UNDER_DECK) return
        const dx = x - bx
        const dz = z - bz
        if (Math.abs(dx * ux + dz * uz) < hl && Math.abs(-dx * uz + dz * ux) < hw) hit = id
      },
    })
    if (hit < 0) return
    hits++
    if (!seen.has(hit) && places.length < 4) places.push(place(x, z))
    seen.add(hit)
  })
  return { hits, places }
}

export function clearChecks(data: WorldData, check: Check): void {
  const network = data.roads
  const header = network.header

  {
    const runs = header.narrows ?? []
    const byCause = new Map<string, number>()
    for (const r of runs) byCause.set(r.cause, (byCause.get(r.cause) ?? 0) + r.length)
    for (const r of runs) console.log(`     single-lane ${r.cause} at ${place(r.x, r.z)}: ${r.length.toFixed(0)} m, least half-width ${r.half.toFixed(2)} m`)
    const listed = (x: number, z: number) => runs.some((r) => Math.hypot(r.x - x, r.z - z) < r.length / 2 + 6)
    let unlisted = 0
    let where = ''
    for (const p of network.pieces) {
      for (let i = 0; i < p.n; i++) {
        if (!(p.flags[i]! & ROAD_FLAG.narrow) || p.flags[i]! & ROAD_FLAG.oneway) continue
        if (listed(p.x[i]!, p.z[i]!)) continue
        unlisted++
        where ||= place(p.x[i]!, p.z[i]!)
      }
    }
    const causes = [...byCause].map(([k, v]) => `${k} ${v.toFixed(0)} m`).join(', ')
    check('every single-lane run is a hairpin or a narrow mapped road, none from a house', runs.length > 0 && runs.every((r) => r.cause === 'hairpin' || r.cause === 'width') && unlisted === 0, `${runs.length} runs (${causes}); ${unlisted} narrow sections unaccounted for${where ? ' at ' + where : ''}`)
  }

  {
    const rings = network.rings
    const bad: string[] = []
    rings.forEach((ring, r) => {
      const pieces = network.pieces.filter((p) => p.ring === r)
      const ends = new Map<string, number>()
      const key = (x: number, z: number) => `${Math.round(x * 2)},${Math.round(z * 2)}`
      let thin = Infinity
      for (const p of pieces) {
        for (const e of [0, p.n - 1]) ends.set(key(p.x[e]!, p.z[e]!), (ends.get(key(p.x[e]!, p.z[e]!)) ?? 0) + 1)
        for (let i = 0; i < p.n; i++) thin = Math.min(thin, p.half[i]!)
      }
      const closed = pieces.length > 0 && [...ends.values()].every((n) => n === 2)
      const narrow = pieces.some((p) => p.flags.some((f) => (f & ROAD_FLAG.narrow) !== 0))
      if (!closed || narrow || thin < TWO_LANES) bad.push(`${place(ring.x, ring.z)}: ${pieces.length} pieces, ${closed ? 'closed' : 'open'}, least half-width ${thin.toFixed(2)} m${narrow ? ', single-lane' : ''}`)
    })
    // Rings cut by the edge of the world are open; they are never driven.
    const driven = new Set<number>()
    for (const route of network.routes) for (const part of route.parts) if (network.pieces[part.piece]!.ring >= 0) driven.add(network.pieces[part.piece]!.ring)
    const broken = bad.filter((_, k) => driven.has(k))
    console.log(`     ${rings.length} roundabouts, ${driven.size} driven through${bad.length ? '; not drivable: ' + bad.join('; ') : ''}`)
    check('every driven roundabout is a closed ring two lanes wide', driven.size > 0 && broken.length === 0, broken.join('; '))

    let wrongWay = 0
    let zonesOnRings = 0
    let laps = 0
    for (const route of network.routes) {
      const loop = buildLoop(network, route)
      if (!loop) continue
      for (const [r, ring] of rings.entries()) {
        if (!driven.has(r)) continue
        for (let q = 0; q < loop.n; q++) {
          const d = Math.hypot(loop.x[q]! - ring.x, loop.z[q]! - ring.z)
          if (Math.abs(d - ring.radius) > 1) continue
          const next = (q + 1) % loop.n
          if (Math.abs(Math.hypot(loop.x[next]! - ring.x, loop.z[next]! - ring.z) - ring.radius) > 1) continue
          laps++
          // Counterclockwise seen from above, with x east and z south.
          const cross = (loop.x[q]! - ring.x) * (loop.z[next]! - loop.z[q]!) - (loop.z[q]! - ring.z) * (loop.x[next]! - loop.x[q]!)
          if (cross > 0) wrongWay++
          if (loop.gates.some((g) => loop.u[q]! >= g.enter && loop.u[q]! <= g.exit)) zonesOnRings++
        }
      }
    }
    check('cars go round every roundabout counterclockwise, with no single-lane zone on it', laps > 0 && wrongWay === 0 && zonesOnRings === 0, `${laps} ring steps, ${wrongWay} the wrong way, ${zonesOnRings} in a zone`)
  }

  {
    const parts = buildingParts(data.buildings!, data.buildingHeights)
    clearStationParts(parts.centres, parts.size, parts.height, parts.flags)
    trimRoadParts(parts.centres, parts.size, parts.height, network.trims)
    keepHousesDry(parts.centres, parts.size, parts.height, parts.angle, data.ribbons, (x, z) => data.atlas.shoreSmooth(x, z).d > 0, (x, z, reach) => data.atlas.mayReach(x, z, reach))
    keepTrackClear(data.buildings!, data.line, new TrackFrame(data.line, lineTimetable(data.line)), LANDMARK_HASHES)
    const houses = new FixedBoxes()
    for (let i = 0; i < parts.count; i++) {
      if (parts.size[i * 2]! <= 0.1) continue
      const a = parts.angle[i]!
      const x = parts.centres[i * 2]!
      const z = parts.centres[i * 2 + 1]!
      // Houses stand on the ground, whatever the deck's height over it.
      houses.add(SOLID_WALL, x, -1e5, z, Math.cos(a), Math.sin(a), parts.size[i * 2]! / 2, parts.size[i * 2 + 1]! / 2, 2e5)
    }
    const { hits, places } = onAsphalt(network, houses, ROAD_FLAG.tunnel | ROAD_FLAG.passage | ROAD_FLAG.bridge)
    check('no house part stands on the asphalt, after the town moves them', hits === 0, `${hits} points${places.length ? ' at ' + places.join(', ') : ''}`)
  }

  {
    const rails = new FixedBoxes()
    for (const r of railPlacements(network)) rails.add(SOLID_WALL, r.x, r.y - 0.3, r.z, Math.cos(r.yaw), Math.sin(r.yaw), RAIL_SEGMENT / 2, 0.15, 1.1)
    const { hits, places } = onAsphalt(network, rails, ROAD_FLAG.tunnel | ROAD_FLAG.passage)
    check('no guard rail stands on any road\'s asphalt', hits === 0, `${hits} points of ${rails.size} rail segments${places.length ? ' at ' + places.join(', ') : ''}`)
  }

  {
    const field = data.field
    const piers = network.pieces.flatMap((p) => pierPlacements(p, (x, z) => network.offRail(x, field.sampleHeight(x, z), z, PIER_HALF)).map((pl) => ({ ...pl, ground: field.sampleHeight(pl.x, pl.z) })))
    const shape = { curb: CURB, parapetWidth: PARAPET_WIDTH, parapet: PARAPET, girder: GIRDER, galleryHeight: GALLERY_HEIGHT, galleryRoof: GALLERY_ROOF, pillarSpacing: PILLAR_SPACING, pillar: PILLAR }
    const boxes = roadStructureSolids(network.pieces, shape, piers)
    const { hits, places } = onAsphalt(network, boxes, ROAD_FLAG.tunnel | ROAD_FLAG.passage)
    check('no parapet, pier or gallery pillar stands on any road\'s asphalt', hits === 0, `${hits} points of ${boxes.size} boxes${places.length ? ' at ' + places.join(', ') : ''}`)
  }
}
