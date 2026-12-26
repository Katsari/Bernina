/**
 * Solid roads, walls and vehicles for the flown eagle in Node: a road
 * bridge's deck and parapets, a street's stone wall and a PostBus at rest
 * and moving each stop the eagle with the usual graze; flying over them and
 * under the bridge stays clear. Also the box collider's distance and
 * normal, the wall's coping as a surface, and the vehicles' boxes from
 * their poses. Run with `npm run test:bird`.
 */
import { createEagleState, stepEagle, type EagleInput, type EagleState, type FlightWorld } from '../../app/engine/bird/flight'
import { newContact } from '../../app/engine/bird/race'
import { ObstacleField } from '../../app/engine/bird/colliders'
import { FixedBoxes, SOLID_WALL, type SolidLayer } from '../../app/engine/solid-boxes'
import { roadDeckFloor } from '../../app/engine/roads/decks'
import { ROAD_FLAG, type RoadPiece } from '../../app/engine/roads/network'
import { roadStructureSolids, vehicleSolids, VEHICLE_POSE, type RoadShape, type VehiclePoses } from '../../app/engine/roads/solids'
import { VEHICLES } from '../../app/engine/roads/traffic'
import { StreetWalls } from '../../app/engine/buildings/wall-solids'
import { MODE_SPAN, R, type LifePlan } from '../../app/engine/buildings/props'
import { PROP, STREET_WALLS } from '../../app/engine/buildings/prop-models'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const DT = 1 / 60
const LEVEL: EagleInput = { turn: 0, pitch: 0, flap: 0.5, brake: 0, dive: false }
const CLIMB: EagleInput = { turn: 0, pitch: 1, flap: 1, brake: 0, dive: false }
const SHAPE: RoadShape = { curb: 0.5, parapetWidth: 0.25, parapet: 0.95, girder: 1.4, galleryHeight: 5.2, galleryRoof: 0.6, pillarSpacing: 6, pillar: 0.5 }

/** A world on flat ground at 0 with the solid layers given, refilled round the eagle each frame as the bird system does. */
function solidWorld(floor: FlightWorld['floorAt'], layers: SolidLayer[]): { world: FlightWorld; field: ObstacleField; near(s: EagleState): void } {
  const field = new ObstacleField()
  const world: FlightWorld = {
    heightAt: () => 0, floorAt: floor, sun: { x: 0, y: 0.8, z: 0.6 }, windDirection: { x: 1, z: 0 }, windSpeed: 0,
    time: 0, elevationOffset: 1800, half: 1e6, obstacles: field,
  }
  return {
    world, field,
    near(s) {
      field.clearBoxes()
      for (const layer of layers) layer(s.x, s.z, 60, field)
    },
  }
}

/** Flies `s` for `seconds`; `each` sees every step. */
function fly(s: EagleState, w: ReturnType<typeof solidWorld>, seconds: number, input: EagleInput, each?: (s: EagleState) => void, before?: (t: number) => void): EagleState {
  for (let t = 0; t < seconds && !s.outland; t += DT) {
    before?.(t)
    w.near(s)
    stepEagle(s, input, w.world, DT)
    each?.(s)
  }
  return s
}

function flyer(x: number, y: number, z: number, heading: number, airspeed = 14): EagleState {
  const s = createEagleState(x, y, z, heading, airspeed)
  s.grace = 0
  return s
}

// The box collider: distance, inside, and the normal out of the nearest face.
{
  const field = new ObstacleField()
  field.box(SOLID_WALL, 1, 0, 0, 0, 1, 0, 2, 0.5, 3)
  const c = newContact()
  field.nearest(-5, 1, 2, 5, 1, 2, 10, c)
  check('a path past a box measures to its face', Math.abs(c.distance - 1.5) < 0.01 && Math.abs(c.nz - 1) < 0.01, `${c.distance.toFixed(3)} n ${c.nx.toFixed(2)},${c.ny.toFixed(2)},${c.nz.toFixed(2)}`)
  field.nearest(-5, 1, 0.3, 5, 1, 0.3, 10, c)
  check('a path through a box is inside it, pushed out the nearest face', c.distance < 0 && c.nz > 0.99, `${c.distance.toFixed(3)} n ${c.nz.toFixed(2)}`)
  field.nearest(0, 5, 0, 0, 4, 0, 10, c)
  check('a path over a box measures to its top', Math.abs(c.distance - 1) < 0.01 && c.ny > 0.99 && c.kind === 'wall', `${c.distance.toFixed(3)} ${c.kind}`)
  const turned = new ObstacleField()
  turned.box(SOLID_WALL, 1, 0, 0, 0, 0, 1, 2, 0.5, 3)
  turned.nearest(3, 1, -5, 3, 1, 5, 10, c)
  check('a box turned along +z measures across its width', Math.abs(c.distance - 2.5) < 0.01 && c.nx > 0.99, `${c.distance.toFixed(3)} n ${c.nx.toFixed(2)}`)
}

// A road bridge along +x at 20 m over flat ground, 6 m of asphalt.
const DECK = 20
function bridgePiece(): RoadPiece {
  const n = 21
  const f = (v: (i: number) => number) => Float32Array.from({ length: n }, (_, i) => v(i))
  return {
    n, x: f((i) => -50 + i * 5), y: f(() => DECK), z: f(() => 0), tx: f(() => 1), tz: f(() => 0),
    half: f(() => 3), shoulder: f(() => 0.5), lane: f(() => 1.5), flags: Uint8Array.from({ length: n }, () => ROAD_FLAG.bridge),
    sides: new Uint8Array(n), along: f((i) => i * 5), klass: 0, ring: -1, headOpen: false, tailOpen: false, box: [-53, -3, 53, 3],
  }
}
{
  const piece = bridgePiece()
  const decks = roadDeckFloor([piece], SHAPE.curb + SHAPE.parapetWidth, SHAPE.girder)
  const floor: FlightWorld['floorAt'] = (x, z, y) => Math.max(0, decks(x, z, y))
  const solids = roadStructureSolids([piece], SHAPE, [{ x: 0, y: DECK, z: 0, yaw: 0, pitch: 0, ground: 0 }])
  check('the bridge has two parapets a segment and its pier', solids.size === 20 * 2 + 1, `${solids.size} boxes`)
  const parapetTop = DECK + SHAPE.parapet
  const edge = 3 + SHAPE.curb + SHAPE.parapetWidth

  // Toward the bridge at the girder's height from afar: the guard lifts it over, as over a railway viaduct; never through.
  {
    const w = solidWorld(floor, [solids.layer])
    let through = false
    const s = fly(flyer(0, DECK - 1, -25, 0), w, 4, LEVEL, (st) => {
      if (st.z > -edge && st.y < parapetTop) through = true
    })
    check('toward a road bridge at the girder: lifted over or grazes, never through', !through, `grazes ${s.grazes}, y ${s.y.toFixed(1)}`)
  }
  // Across at the girder's height from too close to climb: grazes, never through.
  {
    const w = solidWorld(floor, [solids.layer])
    let through = false
    const s = fly(flyer(0, DECK - 1, -edge - 1.5, 0), w, 2, LEVEL, (st) => {
      if (st.z > -edge + 0.5 && st.y < DECK) through = true
    })
    check('into a road bridge\'s side at the girder: grazes, never through', s.grazes > 0 && !through, `grazes ${s.grazes}`)
  }
  // Across just over the deck, under the parapets' top, from too close to climb: the parapet stops it.
  {
    const w = solidWorld(floor, [solids.layer])
    let through = false
    const s = fly(flyer(0, DECK + 0.6, -edge - 1.5, 0), w, 2, LEVEL, (st) => {
      if (Math.abs(st.z) < edge - 0.3 && st.y < parapetTop) through = true
    })
    check('into a road bridge\'s parapet: grazes, never onto the deck under its top', s.grazes > 0 && !through, `grazes ${s.grazes}`)
  }
  // Climbing from under the deck into it: meets the underside, never pops out on top.
  {
    const w = solidWorld(floor, [solids.layer])
    let topped = false
    let lowest = Infinity
    const s = fly(flyer(-30, DECK - 4, 0, Math.PI / 2), w, 3, CLIMB, (st) => {
      if (Math.abs(st.x) < 50 && Math.abs(st.z) < edge && st.y > DECK - SHAPE.girder) topped = true
      lowest = Math.min(lowest, st.y)
    })
    check('climbing under a road bridge meets its underside, never comes out on the deck', !topped && (s.grazes > 0 || s.outland), `grazes ${s.grazes}, outland ${s.outland}, y ${s.y.toFixed(1)}`)
  }
  // Under the bridge, beside the pier: clear.
  {
    const w = solidWorld(floor, [solids.layer])
    const s = fly(flyer(20, 10, -40, 0), w, 5, LEVEL)
    check('under the road bridge stays clear', s.grazes === 0 && !s.outland && s.z > 20, `grazes ${s.grazes}, z ${s.z.toFixed(0)}`)
  }
  // Over the bridge, well above the parapets: clear.
  {
    const w = solidWorld(floor, [solids.layer])
    const s = fly(flyer(0, DECK + 6, -40, 0), w, 5, LEVEL)
    check('over the road bridge stays clear', s.grazes === 0 && !s.outland && s.z > 20, `grazes ${s.grazes}`)
  }
  // Into the pier under the deck: grazes.
  {
    const w = solidWorld(floor, [solids.layer])
    const s = fly(flyer(-20, 8, 0, Math.PI / 2), w, 3, LEVEL)
    check('into a road bridge pier: grazes', s.grazes > 0 || s.outland, `grazes ${s.grazes}`)
  }
  check('the road deck is a surface to stand on', decks(10, 1) === DECK && decks(10, 1, DECK + 0.4) === DECK)
}

// A street's retaining wall, 30 m along x at z = 10 on flat ground.
{
  const boxes = new Float32Array(R)
  boxes.set([MODE_SPAN, -15, 10, 15, 10, 0])
  const plan: LifePlan = { boxes, kinds: Float32Array.from([PROP.retainingWall, 0]), colors: new Uint32Array(1), flags: new Float32Array(0), counts: { flowerBoxes: 0, woodStacks: 0, flags: 0, washingLines: 0, benches: 0, fencePosts: 0, lamps: 0, fountains: 0, signposts: 0, wallSegments: 1 } }
  const walls = new StreetWalls(plan, () => 0)
  const height = STREET_WALLS[PROP.retainingWall]!.height
  const layer: SolidLayer = (x, z, reach, out) => walls.solids(x, z, reach, out)
  check('the wall\'s coping is a surface to stand on', Math.abs(walls.topAt(0, 10.1) - (height + 0.08)) < 1e-3 && walls.topAt(0, 11) === -Infinity, `${walls.topAt(0, 10.1)}`)
  const into = fly(flyer(0, 1, 6, 0, 14), solidWorld(() => 0, [layer]), 2, LEVEL)
  check('into a stone wall at 1 m: grazes', into.grazes > 0 || into.outland, `grazes ${into.grazes}`)
  let through = false
  fly(flyer(0, 1, 6, 0, 14), solidWorld(() => 0, [layer]), 2, LEVEL, (st) => {
    if (st.z > 10.4 && st.y < height) through = true
  })
  check('never through the stone wall below its top', !through)
  const over = fly(flyer(0, 5, -10, 0), solidWorld(() => 0, [layer]), 3, LEVEL)
  check('over the stone wall stays clear', over.grazes === 0 && over.z > 20, `grazes ${over.grazes}`)
}

// A PostBus on a road along z: parked, then driving toward the eagle.
{
  const bus = VEHICLES.findIndex((v) => v.name === 'postbus')
  const vehicles: VehiclePoses = { pose: new Float32Array(2 * VEHICLE_POSE), shown: Uint8Array.from([1, 0]), type: Uint8Array.from([bus, 0]) }
  vehicles.pose.set([0, 0, 0, 0, 1])
  const layer = vehicleSolids(vehicles)
  const v = VEHICLES[bus]!
  {
    const w = solidWorld(() => 0, [layer])
    let through = false
    const s = fly(flyer(-20, 2, 0, Math.PI / 2), w, 3, LEVEL, (st) => {
      if (st.x > v.width / 2 && st.y < v.height && Math.abs(st.z) < v.length / 2) through = true
    })
    check('into a parked PostBus from the side: grazes', (s.grazes > 0 || s.outland) && !through, `grazes ${s.grazes}`)
  }
  {
    const w = solidWorld(() => 0, [layer])
    let z = 40
    const s = fly(flyer(0, 2, -30, 0), w, 3, LEVEL, undefined, () => {
      z -= 15 * DT
      vehicles.pose[2] = z
      vehicles.pose[4] = -1
    })
    check('into a PostBus driving toward it: grazes', s.grazes > 0 || s.outland, `grazes ${s.grazes}, bus at z ${z.toFixed(0)}`)
  }
  {
    vehicles.pose.set([0, 0, 0, 0, 1])
    const s = fly(flyer(-20, 2, 30, Math.PI / 2), solidWorld(() => 0, [layer]), 3, LEVEL)
    check('beside the PostBus stays clear', s.grazes === 0 && !s.outland)
  }
  {
    const s = fly(flyer(-20, v.height + 3, 0, Math.PI / 2), solidWorld(() => 0, [layer]), 3, LEVEL)
    check('over the PostBus stays clear', s.grazes === 0 && !s.outland, `grazes ${s.grazes}`)
  }
  vehicles.shown[0] = 0
  const field = new ObstacleField()
  layer(0, 0, 60, field)
  check('a hidden vehicle has no box', field.solids === 0)
}

// The field is refilled every frame without new arrays once it has grown.
{
  const boxes = new FixedBoxes()
  for (let k = 0; k < 500; k++) boxes.add(SOLID_WALL, (k % 50) * 4, 0, Math.floor(k / 50) * 4, 1, 0, 1, 1, 2)
  const field = new ObstacleField()
  boxes.layer(100, 20, 60, field)
  const first = field.solids
  field.clearBoxes()
  boxes.layer(100, 20, 60, field)
  check('a refill writes the same boxes again', field.solids === first && first > 0, `${first}`)
}

if (failures > 0) {
  console.log(`\n${failures} failure(s)`)
  process.exit(1)
}
console.log('\nall solid checks passed')
