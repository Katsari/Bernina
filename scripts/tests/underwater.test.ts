/**
 * Under the lakes: sight by kind of water, the dive going in and coming out,
 * fish that stay in the water, and swimming. Run with `npm run test:underwater`.
 */
import { readFileSync } from 'node:fs'
import { PerspectiveCamera } from 'three/webgpu'
import { loadWorldData } from '../../app/engine/world-data'
import { FishSchools, schoolPlans, SURFACE_CLEAR, BED_CLEAR, TOP_SPEED, TURN_RATE, type LakeWater } from '../../app/engine/underwater/fish-schools'
import { LENS_DRY, lakeSurfaceAt, nearPlaneFor, UnderwaterView, type UnderwaterLight } from '../../app/engine/underwater/view'
import { DaylightSample, dayTimeOf, sampleDaylight, type TimeOfDay } from '../../app/engine/weather/daylight'
import { Flyer, FlightControls, SWIM } from '../../app/engine/flight/flyer'
import { ATLAS_METRES } from '../../app/engine/water/depth-atlas'
import { resnap } from '../../app/engine/water/rivers'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { DiveEffects } from '../../app/engine/systems/underwater/effects'
import { LakeLife } from '../../app/engine/systems/underwater/lake-life'
import { fishGeometry } from '../../app/engine/systems/underwater/models/fish-shape'
import { pondweedGeometry, stonewortGeometry, sunkenLogGeometry } from '../../app/engine/systems/underwater/models/lake-plants'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const data = await loadWorldData(fetchBytes)
const { field, atlas } = data
atlas.fillDepth(field)
const names = data.lakes.header.names
const ground = { height: (x: number, z: number) => field.sampleHeight(x, z) }
for (const ribbon of data.ribbons) resnap(ribbon, field, -Infinity, -Infinity, Infinity, Infinity, ground)
const view = new UnderwaterView(atlas, data.ribbons)
const effects = new DiveEffects(createFrameUniforms())

/** The light as the frame uniforms carry it: the daylight keyframes with the engine's gains. */
function lightAt(time: TimeOfDay): UnderwaterLight {
  const d = sampleDaylight(dayTimeOf(time), new DaylightSample())
  const sun = 2 * (1 - d.night * 0.5) * d.sunIntensity
  return {
    sun: [d.sunLinear.r * sun, d.sunLinear.g * sun, d.sunLinear.b * sun],
    zenith: [d.zenithLinear.r * 1.8, d.zenithLinear.g * 1.8, d.zenithLinear.b * 1.8],
    sunDirection: [d.sun.x, d.sun.y, d.sun.z],
    night: d.night,
    frozen: false,
  }
}
let light = lightAt('noon')

/** What the old reference `Water` reported, from the view. */
function debugState() {
  const rect = view.lake >= 0 ? atlas.rects[view.lake] : undefined
  return {
    underwater: view.underwater,
    depth: view.depth,
    color: [view.colour[0], view.colour[1], view.colour[2]] as [number, number, number],
    lake: rect ? names[rect.lake] ?? '' : '',
    kind: view.kind,
    sight: view.sight,
    dives: view.dives,
    surfacings: view.surfacings,
  }
}
function lensState() {
  return { ...effects.shown(), wet: view.wet }
}

/** The deepest texel of a lake, as world x and z, and its rect index. */
function deepest(name: string): { k: number; x: number; z: number } {
  const k = atlas.rects.findIndex((r) => names[r.lake] === name && r.name === name)
  const r = atlas.rects[k]!
  let best = { x: 0, z: 0, d: -Infinity }
  for (let j = 0; j < r.h; j++) {
    for (let i = 0; i < r.w; i++) {
      const t = (r.v + j) * atlas.width + r.u + i
      if (atlas.shore[t]! <= 0) continue
      const x = r.x0 + i * ATLAS_METRES
      const z = r.z0 + j * ATLAS_METRES
      const d = r.surface - field.sampleHeight(x, z)
      if (d > best.d) best = { x, z, d }
    }
  }
  return { k, x: best.x, z: best.z }
}

/** A texel 15 to 30 m from the shore, where the water is shallow and fish meet the bed and the shore. */
function shallow(name: string): { k: number; x: number; z: number } {
  const k = atlas.rects.findIndex((r) => names[r.lake] === name && r.name === name)
  const r = atlas.rects[k]!
  for (let j = 0; j < r.h; j++) {
    for (let i = 0; i < r.w; i++) {
      const d = atlas.shore[(r.v + j) * atlas.width + r.u + i]!
      if (d > 15 && d < 30) return { k, x: r.x0 + i * ATLAS_METRES, z: r.z0 + j * ATLAS_METRES }
    }
  }
  return deepest(name)
}

const camera = new PerspectiveCamera(60, 16 / 9, 2, 60000)
let clock = 1000
let frames = 0
/** One frame at 60 Hz with the camera where it is; the lake list follows at 5 Hz, as in the engine. */
function frame(): void {
  clock += 1000 / 60
  const p = camera.position
  if (frames++ % 12 === 0) view.tick(clock, p.x, p.y, p.z)
  view.update(clock, p.x, p.y, p.z, light)
  effects.update(view, camera, clock, clock / 1000, view.surfaceY - field.sampleHeight(p.x, p.z))
}
/** Runs `seconds` of frames. */
function run(seconds: number): void {
  for (let t = 0; t < seconds * 60; t++) frame()
}
function place(x: number, y: number, z: number): void {
  camera.position.set(x, y, z)
  camera.lookAt(x + 10, y, z)
  camera.updateMatrixWorld()
}

// Sight: a few metres under the surface of each lake, once the dive's churn has settled.
const sights: Record<string, number> = {}
for (const name of ['Lago Bianco', 'Lago di Poschiavo', 'St. Moritzersee/Lej da San Murezzan', 'Lej da Staz']) {
  const at = deepest(name)
  const surface = atlas.rects[at.k]!.surface
  place(at.x, surface + 20, at.z)
  run(0.5)
  place(at.x, surface - 3, at.z)
  run(3)
  const state = debugState()
  sights[name] = state.sight
  console.log(`     ${name}: ${state.kind}, sight ${state.sight.toFixed(1)} m, fog colour ${state.color.map((c) => c.toFixed(3)).join(' ')}`)
  check(`${name}: under water after the dive`, state.underwater === 1 && state.lake === name, `${state.underwater} in ${state.lake}`)
}
check('clear Lago di Poschiavo sees farther than milky Lago Bianco', sights['Lago di Poschiavo']! > 2 * sights['Lago Bianco']!, `${sights['Lago di Poschiavo']!.toFixed(1)} against ${sights['Lago Bianco']!.toFixed(1)} m`)
check('clear St. Moritzersee sees farther than the bog lake Lej da Staz', sights['St. Moritzersee/Lej da San Murezzan']! > sights['Lej da Staz']!)

// Skimming the surface: no underwater view while the eye is above it, and the near plane never reaches it.
{
  const at = deepest('Lago Bianco')
  const surface = atlas.rects[at.k]!.surface
  let worst = 0
  let nearOk = true
  for (const above of [0.25, 0.4, 1, 2.5, 6]) {
    for (const pitch of [0, -0.5, -1.2]) {
      camera.position.set(at.x, surface + above, at.z)
      camera.lookAt(at.x + 10 * Math.cos(pitch), surface + above + 10 * Math.sin(pitch), at.z)
      camera.updateMatrixWorld()
      run(0.1)
      worst = Math.max(worst, view.underwater)
      if (!(nearPlaneFor(view.clearance) < view.clearance)) nearOk = false
    }
  }
  check('skimming: no underwater tint while the eye is above the surface, looking level or down', worst === 0, `underwater ${worst}`)
  check('skimming: the near plane stays closer than the surface, so the view is never cut through it', nearOk)
  const flyer = new Flyer((x, z) => field.sampleHeight(x, z), { half: field.half })
  flyer.setWater(() => surface)
  const idle = new FlightControls()
  flyer.teleport(at.x, surface + 0.3, at.z, 0, 0)
  flyer.throttle = 0
  let inBand = 0
  for (let t = 0; t < 60 * 6; t++) {
    flyer.update(1 / 60, idle)
    if (Math.abs(flyer.position.y - surface) < SWIM.surfaceBand - 1e-3) inBand++
  }
  check('skimming: a hover at the surface keeps the eye out of the waterline band', inBand === 0, `${inBand} frames in the band`)
}

// The light of the hour reaches under the surface.
{
  const at = deepest('Lago di Poschiavo')
  const surface = atlas.rects[at.k]!.surface
  const luma = (c: [number, number, number]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
  const colourAt = (time: 'noon' | 'golden' | 'night') => {
    light = lightAt(time)
    place(at.x, surface - 4, at.z)
    run(1.5)
    return debugState().color
  }
  const noon = colourAt('noon')
  const golden = colourAt('golden')
  const night = colourAt('night')
  light = lightAt('noon')
  check('daylight: under water is darker at night than at noon', luma(night) < luma(noon) * 0.3, `${luma(night).toFixed(4)} against ${luma(noon).toFixed(4)}`)
  check('daylight: golden hour is warmer than noon under water', golden[0] / Math.max(golden[2], 1e-4) > noon[0] / Math.max(noon[2], 1e-4), `red over blue ${(golden[0] / golden[2]).toFixed(3)} against ${(noon[0] / noon[2]).toFixed(3)}`)
}

// No regular wave drawn on the view or on the surface from below.
{
  const materials = readFileSync('app/engine/materials/nodes/underwater.ts', 'utf8')
  const lens = materials.slice(materials.indexOf('export function createLensMaterial('))
  const water = readFileSync('app/engine/materials/nodes/water.ts', 'utf8')
  const underside = water.slice(water.indexOf('function underside('))
  check('no sine-shaped highlight on the view or under the surface', lens.length > 0 && !/\bsin\s*\(/.test(lens) && underside.length > 0 && !/\bsin\(/.test(underside))
}

// The dive both ways, in Lago di Poschiavo.
{
  const at = deepest('Lago di Poschiavo')
  const surface = atlas.rects[at.k]!.surface
  place(at.x, surface + 30, at.z)
  run(1)
  const before = debugState()
  let entered = 0
  let surfaced = 0
  let firstBubbles = false
  let churnSight = Infinity
  // Down through the surface at 8 m/s, a second under, then back up.
  for (let t = 0; t < 60 * 5; t++) {
    const y = surface + 30 - t * (8 / 60)
    if (y < surface - 6) break
    place(at.x, y, at.z)
    frame()
    if (view.entered) {
      entered++
      firstBubbles = effects.shown().bubbles
    }
    if (view.underwater > 0.5) churnSight = Math.min(churnSight, debugState().sight)
  }
  const down = debugState()
  run(2)
  const settled = debugState()
  let surfacedAt = -1
  let wetAfter = lensState()
  for (let t = 0; t < 60 * 3; t++) {
    const y = surface - 6 + t * (6 / 60)
    place(at.x, y, at.z)
    frame()
    if (view.surfaced) {
      surfaced++
      surfacedAt = t
    }
    if (surfacedAt >= 0 && t === surfacedAt + 12) wetAfter = lensState()
  }
  const up = debugState()
  run(LENS_DRY + 0.5)
  const dried = lensState()
  check('dive: dry in the air before', before.underwater === 0, `${before.underwater}`)
  check('dive: going in fires once, with bubbles and the churn', entered === 1 && firstBubbles, `${entered} entries`)
  check('dive: the churn closes the view in, then it clears', churnSight < settled.sight * 0.6 && settled.sight > 25, `${churnSight.toFixed(1)} then ${settled.sight.toFixed(1)} m`)
  check('dive: under water at the bottom', down.underwater === 1 && down.depth > 4, `${down.depth.toFixed(1)} m deep`)
  check('dive: coming out fires once, and the view is wet', surfaced === 1 && up.underwater === 0 && wetAfter.lens && wetAfter.wet > 0.5, `${surfaced} surfacings, wet ${wetAfter.wet.toFixed(2)}`)
  check('dive: the view dries off', !dried.lens && dried.wet === 0)
  check('dive: counted both ways', up.dives - before.dives === 1 && up.surfacings - before.surfacings === 1)
}

// Fish: two minutes round a swimmer, out in the lake and near its shore, with every fish in the water.
for (const [name, where] of [['Lago di Poschiavo', 'deep'], ['Lago di Poschiavo', 'shallow'], ['Lago Bianco', 'shallow'], ['Lej Nair', 'deep'], ['Lej da Staz', 'shallow']] as const) {
  const at = where === 'deep' ? deepest(name) : shallow(name)
  const rect = atlas.rects[at.k]!
  const lake: LakeWater = { bed: (x, z) => field.sampleHeight(x, z), surface: rect.surface, shore: (x, z) => atlas.shoreIn(at.k, x, z) }
  const label = `${name}, ${where}`
  const schools = new FishSchools(schoolPlans(name, false), 3)
  let eye = { x: at.x, y: rect.surface - 3, z: at.z }
  schools.place(lake, eye.x, eye.z)
  let worstTop = Infinity
  let worstBed = Infinity
  let worstShore = Infinity
  let visits = 0
  let placed = 0
  let worstStep = 0
  let worstTurn = 0
  for (let t = 0; t < 60 * 120; t++) {
    // The swimmer circles slowly, and every 20 s swims right up to the nearest fish.
    const a = t / (60 * 30)
    const swimY = Math.max(rect.surface - 3, lake.bed(at.x, at.z) + 1)
    eye = { x: at.x + Math.cos(a) * 25, y: swimY, z: at.z + Math.sin(a) * 25 }
    if (lake.shore(eye.x, eye.z) < 5) eye = { x: at.x, y: swimY, z: at.z }
    if (t % (60 * 20) === 0) {
      let best = 0
      let d = Infinity
      for (let k = 0; k < schools.count; k++) {
        const dd = Math.hypot(schools.position[k * 3]! - eye.x, schools.position[k * 3 + 2]! - eye.z)
        if (dd < d) {
          d = dd
          best = k
        }
      }
      eye = { x: schools.position[best * 3]! + 1.5, y: schools.position[best * 3 + 1]!, z: schools.position[best * 3 + 2]! }
      visits++
    }
    const before = schools.position.slice()
    const yawBefore = schools.yaw.slice()
    const respawns = schools.respawns
    schools.step(1 / 60, lake, eye.x, eye.z)
    if (schools.respawns === respawns) {
      for (let k = 0; k < schools.count; k++) {
        if (!schools.active(schools.school[k]!)) continue
        const moved = Math.hypot(schools.position[k * 3]! - before[k * 3]!, schools.position[k * 3 + 1]! - before[k * 3 + 1]!, schools.position[k * 3 + 2]! - before[k * 3 + 2]!)
        worstStep = Math.max(worstStep, moved)
        let turned = Math.abs(schools.yaw[k]! - yawBefore[k]!)
        turned = Math.min(turned, Math.PI * 2 - turned)
        worstTurn = Math.max(worstTurn, turned)
      }
    }
    for (let k = 0; k < schools.count; k++) {
      if (!schools.active(schools.school[k]!)) continue
      placed++
      const x = schools.position[k * 3]!
      const y = schools.position[k * 3 + 1]!
      const z = schools.position[k * 3 + 2]!
      worstTop = Math.min(worstTop, lake.surface - y)
      worstBed = Math.min(worstBed, y - lake.bed(x, z))
      worstShore = Math.min(worstShore, lake.shore(x, z))
    }
  }
  check(`${label}: every fish stays under the surface`, worstTop >= SURFACE_CLEAR - 1e-3, `closest ${worstTop.toFixed(2)} m`)
  check(`${label}: every fish stays over the bed`, worstBed >= BED_CLEAR - 0.05 || worstBed >= Math.min(BED_CLEAR, worstTop) - 0.05, `closest ${worstBed.toFixed(2)} m`)
  check(`${label}: every fish stays in the lake`, worstShore > 0, `closest to shore ${worstShore.toFixed(1)} m`)
  const top = Math.max(...schoolPlans(name, false).map((p) => p.cruise)) * TOP_SPEED
  check(`${label}: fish glide, never jumping further than their top speed in a frame, with the swimmer beside them ${visits} times`, worstStep <= (top / 60) * 1.05 + 1e-4, `largest step ${(worstStep * 100).toFixed(2)} cm, top speed gives ${((top / 60) * 100).toFixed(2)} cm`)
  check(`${label}: fish turn, never flip, frame to frame`, worstTurn <= TURN_RATE / 60 + 1e-4, `largest turn ${(worstTurn * 180 / Math.PI).toFixed(2)} degrees`)
  check(`${label}: fish are in the water to swim`, placed > 0)
  check(`${label}: no school moves home within 40 m of the swimmer`, schools.closestRehome >= 40, `${schools.respawns} moves, closest ${schools.closestRehome.toFixed(0)} m`)
}

// A long straight swim at full speed down Lago di Poschiavo: schools ahead are reached and passed, those left far behind move ahead, never in sight.
{
  const at = deepest('Lago di Poschiavo')
  const rect = atlas.rects[at.k]!
  const lake: LakeWater = { bed: (x, z) => field.sampleHeight(x, z), surface: rect.surface, shore: (x, z) => atlas.shoreIn(at.k, x, z) }
  // The longest line of open water through the deepest point.
  let best = { a: 0, run: 0 }
  for (let a = 0; a < Math.PI; a += Math.PI / 36) {
    let run = 0
    for (let d = -2000; d <= 2000; d += 8) if (lake.shore(at.x + Math.sin(a) * d, at.z + Math.cos(a) * d) > 25) run++
    if (run > best.run) best = { a, run }
  }
  const dir = { x: Math.sin(best.a), z: Math.cos(best.a) }
  let back = 0
  while (lake.shore(at.x - dir.x * (back + 8), at.z - dir.z * (back + 8)) > 25) back += 8
  const schools = new FishSchools(schoolPlans('Lago di Poschiavo', false), 5)
  let eye = { x: at.x - dir.x * back, z: at.z - dir.z * back }
  schools.place(lake, eye.x, eye.z)
  let metres = 0
  let reached = 0
  let chases = 0
  let longestChase = 0
  let chase = -1
  let chaseTime = 0
  let framesWithFishInSight = 0
  let frames = 0
  const sight = rect.visibility
  const caught = new Set<number>()
  // Along the line; a fish seen ahead is chased straight at full speed until the swimmer is on it.
  while (lake.shore(eye.x + dir.x * 10, eye.z + dir.z * 10) > 25 && metres < 1500) {
    let close = Infinity
    for (let k = 0; k < schools.count; k++) {
      const dx = schools.position[k * 3]! - eye.x
      const dz = schools.position[k * 3 + 2]! - eye.z
      const d = Math.hypot(dx, dz)
      close = Math.min(close, d)
      if (chase < 0 && d < sight && dx * dir.x + dz * dir.z > 0 && !caught.has(schools.school[k]!)) {
        chase = k
        chaseTime = 0
        chases++
      }
    }
    if (close < sight) framesWithFishInSight++
    let heading = dir
    if (chase >= 0) {
      const dx = schools.position[chase * 3]! - eye.x
      const dz = schools.position[chase * 3 + 2]! - eye.z
      const d = Math.hypot(dx, dz)
      chaseTime += 1 / 60
      if (d < 1 || chaseTime > 30) {
        if (d < 1) reached++
        longestChase = Math.max(longestChase, chaseTime)
        caught.add(schools.school[chase]!)
        chase = -1
      } else heading = { x: dx / d, z: dz / d }
    }
    eye = { x: eye.x + heading.x * (SWIM.speed / 60), z: eye.z + heading.z * (SWIM.speed / 60) }
    metres += SWIM.speed / 60
    const before = schools.respawns
    schools.step(1 / 60, lake, eye.x, eye.z)
    // A school that moved home is new water to find.
    if (schools.respawns !== before) caught.clear()
    frames++
  }
  const open = chase >= 0 ? 1 : 0
  console.log(`     swam ${metres.toFixed(0)} m in ${(frames / 60).toFixed(0)} s, fish within sight ${((framesWithFishInSight / frames) * 100).toFixed(0)} % of the time`)
  check('long swim: every fish chased at full speed is caught', chases >= 3 && reached === chases - open, `${reached} of ${chases - open} caught, the longest chase ${longestChase.toFixed(1)} s`)
  check('long swim: schools left behind move home ahead, never within 40 m', schools.respawns > 0 && schools.closestRehome >= 40, `${schools.respawns} moves, closest ${schools.closestRehome.toFixed(0)} m`)
}

// Swimming: slow under the surface, back to flight speed above it.
{
  const at = deepest('Lago di Poschiavo')
  const surface = atlas.rects[at.k]!.surface
  const flyer = new Flyer((x, z) => field.sampleHeight(x, z), { half: field.half })
  flyer.setWater(lakeSurfaceAt(atlas))
  const controls = new FlightControls()
  flyer.teleport(at.x, surface - 5, at.z, 0, 0)
  for (let t = 0; t < 60 * 4; t++) flyer.update(1 / 60, controls)
  const swimming = flyer.speed
  const swim = flyer.swim
  flyer.teleport(at.x, surface + 60, at.z, 0, 0)
  for (let t = 0; t < 60 * 4; t++) flyer.update(1 / 60, controls)
  check('swimming: under water the pace eases to a swimmer\'s', swim > 0.99 && Math.abs(swimming - SWIM.speed) < 0.5, `${swimming.toFixed(2)} m/s`)
  check('swimming: above water the flight speed returns', flyer.swim < 0.01 && flyer.speed > 10, `${flyer.speed.toFixed(1)} m/s`)
  // Diving in at speed brakes hard.
  flyer.teleport(at.x, surface + 3, at.z, 0, -0.5)
  flyer.throttle = 1
  let v0 = flyer.speed
  for (let t = 0; t < 60 * 1.5; t++) flyer.update(1 / 60, controls)
  check('swimming: the water brakes a dive within a second and a half', flyer.speed < v0 * 0.35, `${v0.toFixed(1)} to ${flyer.speed.toFixed(1)} m/s`)
  v0 = 0
}

// The bed round a swimmer in the shallows of clear Lago di Poschiavo: fish, plants and stones drawn, nothing from the air.
{
  const at = shallow('Lago di Poschiavo')
  const life = new LakeLife(atlas, (x, z) => field.sampleHeight(x, z), names, createFrameUniforms())
  life.update(1 / 60, at.x, at.z, -1, false)
  const dry = life.stats()
  for (let t = 0; t < 60; t++) life.update(1 / 60, at.x, at.z, at.k, true)
  const wet = life.stats()
  check('lake life: nothing drawn from the air', dry.lakeLifeDraws === 0, `${dry.lakeLifeDraws} draws`)
  check('lake life: fish, plants and a bed under a swimmer, in six draws at most', wet.fishDrawn! > 0 && wet.lakePlants! > 0 && wet.lakeLifeDraws! <= 6,
    `${wet.fishDrawn} fish, ${wet.lakePlants} plants, ${wet.lakeStones} stones, ${wet.lakeLogs} logs, ${wet.lakeLifeDraws} draws`)
  check('lake life: every drawn fish is in the lake', life.drawnFish().fish.every((v, i) => i % 4 !== 1 || v < atlas.rects[at.k]!.surface))
  life.dispose()
}

// Models: enough shape to read well close up, cheap enough to draw many.
for (const [label, geometry, most] of [
  ['brown trout', fishGeometry('trout'), 1600],
  ['Arctic char', fishGeometry('char'), 1600],
  ['stonewort clump', stonewortGeometry(), 700],
  ['pondweed stand', pondweedGeometry(), 700],
  ['sunken log', sunkenLogGeometry(), 700],
] as const) {
  const tris = geometry.getIndex()!.count / 3
  check(`${label}: ${tris} triangles, under ${most}`, tris > 100 && tris < most)
}

console.log(failures === 0 ? 'PASS' : `FAIL: ${failures} check(s)`)
process.exit(failures === 0 ? 0 : 1)
