// Run with `npm run test:life`.
// The life system in Node on the real world: cows, eagles and choughs where
// they belong and behaving, hikers, staff and paragliders, the rules for
// season, light and weather, the stand-in bodies and their rigs, and the
// worst case of each tier against the triangle and draw-call caps.
import { BufferAttribute, BufferGeometry, Vector3 } from 'three/webgpu'
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import draco3d from 'draco3dgltf'
import { COW_HIGH, COW_LOW, EAGLE_CLEARANCE, highestUnder } from '../../app/engine/animals/wild-placement'
import { HUMAN_REACH, legForward, strideLength } from '../../app/engine/animals/gait'
import { pointInRing } from '../../app/engine/foliage/placement'
import { WORLD } from '../../app/engine/geo'
import { FEEL } from '../../app/engine/flight/flyer'
import { HIKE_CLASSES, stretchPoint } from '../../app/engine/life/placement'
import { RAIL_KEEP_OUT } from '../../app/engine/life/rails'
import { lifeRules, type LifeRules } from '../../app/engine/life/rules'
import { LIFE_CAPACITY, LIFE_CAPS, LIFE_REACH, type LifeTier } from '../../app/engine/life/tiers'
import { planStreets, StreetCover } from '../../app/engine/buildings/streets'
import { LIFE_ATTRIBUTES } from '../../app/engine/materials/nodes/life'
import { TIER_LIMITS } from '../../app/engine/render/settings'
import { GLIDER_CLEARANCE } from '../../app/engine/systems/life/people'
import { HIKER_LOOKS, personGeometry, STAFF_LOOKS } from '../../app/engine/systems/life/models/people'
import { ANIMAL_RIGS, rigAnimal } from '../../app/engine/systems/life/models/rig'
import { GROUND_MEADOW, slopeClass } from '../../app/engine/terrain/chunk-build'
import { data, field, ground, site, standInModels, startLife } from './life-world'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const started = performance.now()
const elevation = (x: number, z: number) => ground(x, z) + WORLD.elevationOffset
const stretches = planStreets(data.streets!)
const cover = new StreetCover(stretches)

function inLake(x: number, z: number): boolean {
  const coords = data.lakes.metres('coords')
  const offsets = data.lakes.raw.offsets as Int32Array
  for (let p = 0; p + 1 < offsets.length; p++) if (pointInRing(coords, offsets[p]!, offsets[p + 1]!, x, z)) return true
  return false
}
const trackPoints: number[] = []
{
  const p = new Vector3()
  for (let s = 0; s <= data.line.length; s += 5) {
    data.line.pointAt(s, p)
    trackPoints.push(p.x, p.z)
  }
}
function trackDistance(x: number, z: number): number {
  let best = Infinity
  for (let i = 0; i < trackPoints.length; i += 2) best = Math.min(best, (trackPoints[i]! - x) ** 2 + (trackPoints[i + 1]! - z) ** 2)
  return Math.sqrt(best)
}
function segmentDistance(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax
  const dz = bz - az
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1)))
  return Math.hypot(px - ax - t * dx, pz - az - t * dz)
}
function polylineDistance(line: Float32Array, x: number, z: number): number {
  let best = Infinity
  for (let i = 0; i + 3 < line.length; i += 2) best = Math.min(best, segmentDistance(x, z, line[i]!, line[i + 1]!, line[i + 2]!, line[i + 3]!))
  return best
}
function cowTrouble(x: number, z: number): string {
  const e = elevation(x, z)
  if (e > COW_HIGH + 1 || e < COW_LOW - 1) return `at ${e.toFixed(0)} m`
  if (inLake(x, z)) return 'in a lake'
  if (site.building(x, z)) return 'in a building'
  if (cover.covers(x, z)) return 'on a street'
  if (trackDistance(x, z) < 10) return 'on the track'
  return ''
}

const models = await standInModels()
const started2 = performance.now()
const lifeRun = await startLife({ models })
console.log(`     placed the animals and people in ${(performance.now() - started2).toFixed(0)} ms`)
const animals = lifeRun.life.animals!
const wild = animals.wild
const camera = lifeRun.camera
const SUMMER_NOON: LifeRules = lifeRules({ season: 'summer', dayTime: 0.45, weather: 'clear' })
const HIGH = LIFE_REACH.high
const flyer = new Vector3(0, 1e5, 0)
const right = new Vector3(1, 0, 0)
function run(seconds: number, rules = SUMMER_NOON): void {
  for (let t = 0; t < seconds; t += 0.2) {
    animals.think(flyer, right, rules, HIGH)
    for (let f = 0; f < 12; f++) animals.update(1 / 60, camera, HIGH)
  }
}
function look(x: number, y: number, z: number, from: Vector3): void {
  camera.position.copy(from)
  camera.lookAt(x, y, z)
  camera.updateMatrixWorld()
}

const cowCount = wild.herds.reduce((n, h) => n + h.cows.length / 3, 0)
check('cow herds placed', wild.herds.length >= 12 && cowCount >= 80, `${wild.herds.length} herds, ${cowCount} cows`)
let cowBad = ''
let highest = 0
for (const h of wild.herds) {
  for (let c = 0; c < h.cows.length / 3; c++) {
    const x = h.cows[c * 3]!
    const z = h.cows[c * 3 + 1]!
    highest = Math.max(highest, elevation(x, z))
    cowBad ||= cowTrouble(x, z)
    if (slopeClass(field, x, z, 0) !== GROUND_MEADOW) cowBad ||= 'not on meadow'
  }
}
check('every cow on pasture below 2200 m, none in water, on a street, a building or the track', cowBad === '', cowBad || `highest ${highest.toFixed(0)} m`)
const nearAlp = ['Alp Grüm', 'Bernina Lagalb'].map((name) => {
  const st = data.line.stations.find((s) => s.name === name)!
  return Math.min(...wild.herds.map((h) => Math.hypot(h.x - st.world[0], h.z - st.world[2])))
})
check('a herd near Alp Grüm and one near Bernina Lagalb', nearAlp.every((d) => d < 2500), nearAlp.map((d) => `${d.toFixed(0)} m`).join(', '))
const edge = field.half - FEEL.edgeLimit
check('every herd, eagle and flock where the flyer can reach', [...wild.herds, ...wild.circles, ...wild.flocks].every((p) => Math.abs(p.x) < edge && Math.abs(p.z) < edge))
check('four bells per herd', wild.bellHerds.length === wild.herds.length && wild.bellHerds.every((b) => b.cows.length === 4 && b.live.length === 12))

const h0 = wild.herds[0]!
look(h0.x, ground(h0.x, h0.z), h0.z, new Vector3(h0.x + 60, ground(h0.x, h0.z) + 40, h0.z + 60))
flyer.set(h0.x + 300, ground(h0.x, h0.z) + 200, h0.z)
let wanderBad = ''
let moved = 0
const cowsBefore = Array.from({ length: h0.cows.length / 3 }, (_, k) => wild.cowState(k))
for (let m = 0; m < 20; m++) {
  run(30)
  for (let k = 0; k < h0.cows.length / 3; k++) {
    const c = wild.cowState(k)
    wanderBad ||= cowTrouble(c.x, c.z)
  }
}
for (let k = 0; k < h0.cows.length / 3; k++) moved = Math.max(moved, Math.hypot(wild.cowState(k).x - cowsBefore[k]!.x, wild.cowState(k).z - cowsBefore[k]!.z))
check('cows wander and stay on allowed ground', moved > 2 && wanderBad === '', wanderBad || `farthest ${moved.toFixed(1)} m in 10 minutes`)
const live = wild.bellHerds[0]!.live
check('bells hang on the drawn cows', Math.hypot(live[0]! - wild.cowState(0).x, live[2]! - wild.cowState(0).z) < 0.01)
run(0.2)
check('cows drawn near the camera in summer', wild.drawn().cows > 0, `${wild.drawn().cows} drawn`)
const winter = lifeRules({ season: 'winter', dayTime: 0.45, weather: 'clear' })
run(0.4, winter)
check('no cows in winter', wild.drawn().cows === 0 && wild.count('cow') === 0)

let eagleBad = ''
for (const c of wild.circles) {
  const top = highestUnder(site, c.x, c.z, c.radius)
  if (c.y - 25 - top < EAGLE_CLEARANCE - 1) eagleBad ||= `circle ${(c.y - top).toFixed(0)} m over the ground`
  let ring = 0
  for (let k = 0; k < 8; k++) ring += ground(c.x + Math.cos((k * Math.PI) / 4) * 250, c.z + Math.sin((k * Math.PI) / 4) * 250)
  if (ground(c.x, c.z) - ring / 8 < 30) eagleBad ||= 'circle not over a ridge'
}
check('eagles circle above ridges, clear of the ground', wild.circles.length >= 5 && eagleBad === '', eagleBad || `${wild.circles.length} eagles`)
const eaglePosition = new Vector3()
let eagleLow = Infinity
for (let s = 0; s < 120; s++) {
  run(1)
  for (let k = 0; k < wild.circles.length; k++) {
    wild.eaglePosition(k, eaglePosition)
    eagleLow = Math.min(eagleLow, eaglePosition.y - ground(eaglePosition.x, eaglePosition.z))
  }
}
check('flying eagles stay 90 m or more over the ground', eagleLow >= 90, `lowest ${eagleLow.toFixed(0)} m`)
check('eagles perched on crags', wild.perches.length >= 2 && wild.perches.every((p) => slopeClass(field, p.x, p.z, 0) !== GROUND_MEADOW))
check('choughs round summits near the line', wild.flocks.length >= 4 && wild.flocks.every((f) => f.ground + WORLD.elevationOffset > 2550))
const afternoon = lifeRules({ season: 'summer', dayTime: 0.5, weather: 'clear' })
const e0 = wild.circles[0]!
look(e0.x, e0.y, e0.z, new Vector3(e0.x + 400, e0.y + 50, e0.z + 400))
run(0.4, afternoon)
check('eagles drawn over their ridge on a fair afternoon', wild.drawn().eagles >= 1)
run(0.4, lifeRules({ season: 'summer', dayTime: 1, weather: 'clear' }))
check('no eagles at night', wild.drawn().eagles === 0 && wild.drawn().choughs === 0)

const life = lifeRun.life.people!
const klass = data.streets!.raw.klass as Uint8Array
const partyClasses = life.parties.map((p) => data.streets!.header.classes[klass[p.stretch]!]!)
check('hiker parties on foot paths and farm tracks', life.parties.length >= 20 && partyClasses.every((c) => HIKE_CLASSES.includes(c)), `${life.parties.length} parties: ${[...new Set(partyClasses)].join(', ')}`)

const lifeRulesNoon = lifeRules({ season: 'summer', dayTime: 0.5, weather: 'clear' })
function runLife(seconds: number, rules = lifeRulesNoon): void {
  for (let t = 0; t < seconds; t += 0.2) {
    life.think(rules)
    for (let f = 0; f < 12; f++) life.update(1 / 60, camera, HIGH)
  }
}
const station = data.line.stations.find((st) => st.name === 'Alp Grüm')!
look(station.world[0], station.world[1], station.world[2], new Vector3(station.world[0] + 40, station.world[1] + 30, station.world[2] + 40))
runLife(0.4)
check('staff drawn at a station by day', life.drawn().staff > 0)
{
  const p0 = life.parties[0]!
  const s0 = stretches[p0.stretch]!
  const spot = { x: 0, z: 0, dx: 0, dz: 0 }
  // `start` only offsets the walk, so the party can be anywhere on its path: look along all of it.
  let seenAt = -1
  for (let s = 0; s <= s0.along[s0.along.length - 1]! && seenAt < 0; s += 25) {
    stretchPoint(s0, s, spot)
    look(spot.x, ground(spot.x, spot.z), spot.z, new Vector3(spot.x + 30, ground(spot.x, spot.z) + 60, spot.z + 30))
    runLife(0.2)
    if (life.drawn().hikers > 0) seenAt = s
  }
  check('hikers drawn on their path by day', seenAt >= 0, `${life.drawn().hikers} drawn ${seenAt} m along`)
}
runLife(0.4, lifeRules({ season: 'summer', dayTime: 1, weather: 'clear' }))
check('no hikers, staff or paragliders at night', life.drawn().hikers === 0 && life.drawn().staff === 0 && life.drawn().paragliders === 0)

let pathFar = 0
const walker = { x: 0, z: 0, dx: 0, dz: 0 }
for (const party of life.parties) {
  const s = stretches[party.stretch]!
  for (let t = 0; t < s.along[s.along.length - 1]!; t += 20) {
    stretchPoint(s, t, walker)
    if (polylineDistance(s.centre, walker.x, walker.z) > 0.5) pathFar++
  }
}
check('hikers walk on their path', pathFar === 0)

check('two paraglider sites, launches well above their landings', life.gliders.length === 2 && life.gliders.every((g) => g.launch.y - g.landing.y > 300), life.gliders.map((g) => `${(g.launch.y - g.landing.y).toFixed(0)} m`).join(', '))
let gliderLow = Infinity
const glider = new Vector3()
for (let s = 0; s < 800; s += 5) {
  runLife(5)
  for (let g = 0; g < life.gliders.length; g++) {
    for (let k = 0; k < life.gliders[g]!.count; k++) {
      if (Number.isNaN(life.gliderPosition(g, k, glider))) continue
      gliderLow = Math.min(gliderLow, glider.y - ground(glider.x, glider.z))
    }
  }
}
check('paragliders stay above the ground', gliderLow >= GLIDER_CLEARANCE - 0.01, `lowest ${gliderLow.toFixed(0)} m`)

const staffBad = life.staff.filter((s) => trackDistance(s.x, s.z) < RAIL_KEEP_OUT || trackDistance(s.x, s.z) > 22 || site.building(s.x, s.z))
check('staff on every open station, beside the track and not on it', life.staff.length >= 15 && staffBad.length === 0, `${life.staff.length} staff, ${staffBad.length} misplaced ${staffBad.map((s) => `${s.station} ${trackDistance(s.x, s.z).toFixed(1)} m`).join(', ')}`)
const waitingBad = life.waiting.filter((w) => trackDistance(w.x, w.z) < RAIL_KEEP_OUT || trackDistance(w.x, w.z) > 22 || site.building(w.x, w.z))
check('hikers waiting on the trailhead platforms, beside the track and not on it', life.waiting.length >= 9 && waitingBad.length === 0, `${life.waiting.length} waiting, ${waitingBad.length} misplaced`)

const r = (season: 'summer' | 'autumn' | 'winter', dayTime: number, weather: 'clear' | 'rain' | 'fog' | 'overcast' | 'snow' | 'storm') => lifeRules({ season, dayTime, weather })
check('winter: no cows or paragliders', !r('winter', 0.45, 'clear').cows && !r('winter', 0.5, 'clear').paragliders)
check('summer noon: cows and hikers out', r('summer', 0.45, 'clear').cows && r('summer', 0.45, 'clear').hikers === 1)
check('fair afternoon: eagles in the thermals and paragliders up', r('summer', 0.5, 'clear').eagles === 1 && r('summer', 0.5, 'clear').paragliders)
check('morning: no paragliders, few eagles', !r('summer', 0.15, 'clear').paragliders && r('summer', 0.15, 'clear').eagles < 1)
const night = r('summer', 1, 'clear')
check('night: no hikers, staff, eagles, choughs or paragliders', night.hikers === 0 && !night.staff && night.eagles === 0 && !night.choughs && !night.paragliders)
check('rain: no hikers or paragliders', r('summer', 0.5, 'rain').hikers === 0 && !r('summer', 0.5, 'rain').paragliders)

{
  const looks = [...HIKER_LOOKS, ...STAFF_LOOKS]
  let worstNear = 0
  let worstFar = 0
  let badHeight = 0
  let badChains = 0
  for (const look of looks) {
    for (const near of [true, false]) {
      const g = personGeometry(look, near)
      const position = g.getAttribute('position')
      const chain = g.getAttribute(LIFE_ATTRIBUTES.chain)
      const triangles = position.count / 3
      if (near) worstNear = Math.max(worstNear, triangles)
      else worstFar = Math.max(worstFar, triangles)
      let top = 0
      let bottom = Infinity
      for (let i = 0; i < position.count; i++) {
        top = Math.max(top, position.getY(i))
        bottom = Math.min(bottom, position.getY(i))
        const c = chain.getX(i)
        if (c < 0 || c > 5 || c !== Math.round(c)) badChains++
      }
      // Hats add a few centimetres over the 1.75 m body.
      if (top < 1.72 || top > 1.84 || bottom < -0.005 || bottom > 0.01) badHeight++
      g.dispose()
    }
  }
  check('people 1.75 m tall with hats, soles on the ground', badHeight === 0, `${badHeight} of ${looks.length * 2}`)
  check('every vertex of a person on a rig chain', badChains === 0, `${badChains} vertices`)
  check('people within their triangle budgets: near 3,200, far 600', worstNear <= 3200 && worstFar <= 600, `near ${worstNear}, far ${worstFar}`)
  const bare = personGeometry({ ...HIKER_LOOKS[0]!, hat: 'none', hair: 'crop', pack: 'none' }, true)
  let crown = 0
  const bp = bare.getAttribute('position')
  for (let i = 0; i < bp.count; i++) crown = Math.max(crown, bp.getY(i))
  const chin = 1.633 - 0.111
  check('head about an eighth of the height', (crown - chin) / crown > 0.12 && (crown - chin) / crown < 0.14, `${((crown - chin) / crown).toFixed(3)}`)
}
{
  // A planted foot keeps its place on the ground while the body walks on:
  // over the stance half of a stride the foot's forward offset from the hip
  // falls exactly as fast as the body advances.
  let slide = 0
  for (const walk of [0.55, 0.8, 1]) {
    const stride = strideLength(HUMAN_REACH, walk)
    for (let phase = Math.PI / 2 + 0.01; phase < (3 * Math.PI) / 2 - 0.01; phase += 0.01) {
      const body = (phase / (2 * Math.PI)) * stride
      const foot = body + walk * HUMAN_REACH * legForward(phase)
      const start = (Math.PI / 2 / (2 * Math.PI)) * stride + walk * HUMAN_REACH
      slide = Math.max(slide, Math.abs(foot - start))
    }
  }
  check('planted feet do not slide over the stance', slide < 1e-9, `${(slide * 1000).toFixed(3)} mm`)
}
{
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() })
  const specs = [['cow', ANIMAL_RIGS.cow], ['cow-b', ANIMAL_RIGS.cow], ['ibex', ANIMAL_RIGS.ibex], ['bernese', ANIMAL_RIGS.dog]] as const
  for (const [file, spec] of specs) {
    const doc = await io.read(`public/models/animals/${file}.glb`)
    const pos: number[] = []
    for (const mesh of doc.getRoot().listMeshes()) {
      for (const prim of mesh.listPrimitives()) {
        const a = prim.getAttribute('POSITION')!
        for (let i = 0; i < a.getCount(); i++) pos.push(...(a.getElement(i, []) as number[]))
      }
    }
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3))
    rigAnimal(g, spec)
    const chain = g.getAttribute(LIFE_ATTRIBUTES.chain)
    const counts = new Array(7).fill(0) as number[]
    let legHigh = 0
    for (let i = 0; i < chain.count; i++) {
      const c = chain.getX(i)
      counts[c]!++
      if (c >= 1 && c <= 4 && pos[i * 3 + 1]! > spec.legTop + spec.band) legHigh++
    }
    const legs = counts.slice(1, 5).every((n) => n > 20) && Math.abs(counts[1]! - counts[2]!) <= counts[1]! * 0.2
    const tail = 'tail' in spec ? counts[6]! > 0 : true
    check(`${file}: legs, head${'tail' in spec ? ' and tail' : ''} split out, legs below the belly`, legs && counts[5]! > 20 && tail && legHigh === 0, counts.map((n, k) => `${k}:${n}`).join(' '))
  }
}

const names = lifeRun.life.meshes().map((m) => m.name)
check('one draw per body, and a second far one for the bodies that cast only near', names.length === 6 * 2 + 2 + (HIKER_LOOKS.length + STAFF_LOOKS.length) * 3 + 2 && new Set(names).size === names.length, names.join(', '))

{
  // The worst case of each tier: at the busiest place on the line for each kind, everything within reach drawn at once.
  const triangles = (body: BufferGeometry) => body.getAttribute('position').count / 3
  const densest = (spots: { x: number; z: number }[], within: number) =>
    spots.reduce((most, a) => Math.max(most, spots.filter((b) => Math.hypot(a.x - b.x, a.z - b.z) <= within).length), 0)
  const cows = wild.herds.flatMap((h) => Array.from({ length: h.cows.length / 3 }, (_, k) => ({ x: h.cows[k * 3]!, z: h.cows[k * 3 + 1]! })))
  const goats = [...animals.where('ibex'), ...animals.where('chamois')]
  const stationPeople = [...life.staff, ...life.waiting]
  // A party of up to three may walk past a station group.
  const people = (within: number) => densest(stationPeople, within) + 3
  const everyone = life.parties.reduce((n, p) => n + p.size, 0) + stationPeople.length
  const nearBody = Math.max(...[...models.hikers, ...models.staff].map((look) => triangles(look.near)))
  const farBody = Math.max(...[...models.hikers, ...models.staff].map((look) => triangles(look.far)))
  const goat = Math.max(triangles(models.ibex), triangles(models.chamois))
  const meshes = lifeRun.life.meshes()
  const casting = meshes.filter((m) => m.castShadow).length
  for (const tier of ['high', 'ultra'] as LifeTier[]) {
    const reach = LIFE_REACH[tier]
    const caps = LIFE_CAPS[tier]
    const limits = TIER_LIMITS[tier]
    const near = Math.min(people(reach.peopleNear), caps.peopleNear)
    const scene = Math.min(densest(cows, reach.cows), caps.cows) * triangles(models.cow) + densest(goats, reach.herds) * goat + triangles(models.dog)
      + 4 * triangles(models.eagle) + near * nearBody + everyone * farBody + 8 * (triangles(models.glider.near) + triangles(models.glider.far))
      + 12 * triangles(models.soaringEagle) + caps.choughs * triangles(models.chough)
    const casters = 3 * (densest(cows, reach.shadows) * triangles(models.cow) + densest(goats, reach.shadows) * goat + triangles(models.dog)
      + triangles(models.eagle) + near * nearBody + people(reach.shadows) * farBody + 2 * triangles(models.glider.near))
    const draws = meshes.length + 3 * casting
    // Life takes a tenth of the scene pass's triangles and a fifth of the casters'; the rest is the world's.
    check(`${tier}: the worst case stays within a tenth of the scene's triangles, a fifth of the casters' and a third of the draws`,
      scene < limits.sceneTriangles / 10 && casters < limits.shadowTriangles / 5 && draws < limits.drawCalls / 3,
      `scene ${(scene / 1e3).toFixed(0)} k, casters ${(casters / 1e3).toFixed(0)} k, ${draws} draws with shadows if every body shows`)
  }
  check('the instance buffers hold the most any tier draws', LIFE_CAPACITY.peopleNear >= LIFE_CAPS.ultra.peopleNear && LIFE_CAPACITY.people >= LIFE_CAPS.high.people)
}

{
  // The tick follows the tier the engine draws at.
  const ultra = await startLife({ models: await standInModels(), tier: 'ultra' })
  ultra.run(0.2)
  check('the system reads its tier from the frame', ultra.life.stats().lifeTier === 'ultra' && lifeRun.life.stats().lifeTier === 'high')
  let barks = 0
  ultra.events.on('dogBarked', () => barks++)
  const dog = ultra.life.animals!.dogPosition
  ultra.look(dog.x + 30, dog.y + 5, dog.z, dog.x, dog.y, dog.z)
  ultra.run(0.4)
  check('the dog barks through an event when the flyer comes near', barks === 1, `${barks} barks`)
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
