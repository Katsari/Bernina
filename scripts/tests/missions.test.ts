// Run with `npm run test:missions`; the in-page run is `npm run missions`.
import { readFileSync } from 'node:fs'
import { PerspectiveCamera, Quaternion, Sphere, Vector3 } from 'three/webgpu'
import { CHAMOIS_COUNT, IBEX_COUNT, IBEX_FLEE, IBEX_WATCH } from '../../app/engine/systems/life/animals'
import { buildDogRoute, ibexGround, IBEX_LOWEST, placeIbex } from '../../app/engine/animals/placement'
import { lifeRules } from '../../app/engine/life/rules'
import { LIFE_REACH } from '../../app/engine/life/tiers'
import { pointInRing } from '../../app/engine/foliage/placement'
import { toWorld, WORLD } from '../../app/engine/geo'
import { missingNeed, SPOTS } from '../../app/engine/missions/spots'
import { Album, ALBUM_MAX, NOTE_FREED, NOTE_SMALL, overflow, STAR_MAX } from '../../app/engine/missions/album'
import { MemoryStore, type PhotoMeta } from '../../app/engine/missions/store'
import { PhotoCamera, PHOTO_REACH_FREE, PHOTO_REACH_SEAT } from '../../app/engine/photo/camera'
import { cleanName, lookPoint, PlaceNames, type PlacesFile } from '../../app/engine/photo/places'
import { localDate, photoFileName } from '../../app/engine/photo/names'
import { coverCrop } from '../../app/engine/photo/encode-crop'
import { applyMatrix, filterMatrix, invertMatrix, matrixColumns } from '../../app/engine/photo/look'
import { contrastRatio, extractPalette, posterInks } from '../../app/engine/photo/palette'
import { mapPoster, POSTER_INKS, regions, SKY, SKY_DEPTH } from '../../app/engine/photo/poster-map'
import type { PolygonHeader } from '../../app/engine/data/unpack'
import { unpack } from '../../app/engine/data/unpack'
import { data, ground, site, startLife } from './life-world'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const started = performance.now()

const glaciers = unpack<PolygonHeader>(readFileSync('public/data/glaciers.bin').buffer as ArrayBuffer)
function inPolygons(packed: ReturnType<typeof unpack<PolygonHeader>>, x: number, z: number): boolean {
  const coords = packed.metres('coords')
  const offsets = packed.raw.offsets as Int32Array
  for (let p = 0; p + 1 < offsets.length; p++) {
    if (pointInRing(coords, offsets[p]!, offsets[p + 1]!, x, z)) return true
  }
  return false
}
const bc = data.buildings.metres('centres')
const bs = data.buildings.metres('size')
const ba = data.buildings.metres('angle')
function inBuilding(x: number, z: number, margin = 0): boolean {
  for (let i = 0; i < data.buildings.header.count; i++) {
    const dx = x - bc[i * 2]!
    const dz = z - bc[i * 2 + 1]!
    const w = bs[i * 2]! + margin * 2
    const d = bs[i * 2 + 1]! + margin * 2
    if (Math.abs(dx) > w + d || Math.abs(dz) > w + d) continue
    const c = Math.cos(ba[i]!)
    const s = Math.sin(ba[i]!)
    const u = dx * c + dz * s
    const v = -dx * s + dz * c
    if (Math.abs(u) <= w / 2 && Math.abs(v) <= d / 2) return true
  }
  return false
}
function badGround(x: number, z: number): string {
  if (inPolygons(data.lakes, x, z)) return 'lake'
  if (inBuilding(x, z, 0.8)) return 'building'
  if (inPolygons(glaciers, x, z)) return 'glacier'
  return ''
}

const herd = placeIbex(site)
let herdBad = ''
let lowest = Infinity
let closest = Infinity
for (let k = 0; k < IBEX_COUNT; k++) {
  const x = herd[k * 3]!
  const z = herd[k * 3 + 1]!
  herdBad ||= badGround(x, z)
  lowest = Math.min(lowest, ground(x, z) + WORLD.elevationOffset)
  for (let j = 0; j < k; j++) closest = Math.min(closest, Math.hypot(herd[j * 3]! - x, herd[j * 3 + 1]! - z))
}
check(`${IBEX_COUNT} ibex placed`, herd.length === IBEX_COUNT * 3)
check('ibex above 2500 m', lowest >= IBEX_LOWEST, `lowest ${lowest.toFixed(0)} m`)
check('no ibex in a lake, a building or on a glacier', herdBad === '', herdBad)
check('ibex apart', closest >= 5.9, `closest pair ${closest.toFixed(1)} m`)
check('placement is the same twice', placeIbex(site).every((v, i) => v === herd[i]))

const route = buildDogRoute(site, data.line)
let routeBad = ''
let maxStep = 0
for (let k = 0; k < route.length / 2; k++) {
  const x = route[k * 2]!
  const z = route[k * 2 + 1]!
  const bad = badGround(x, z)
  if (bad && !routeBad) routeBad = `${bad} at point ${k}`
  if (k > 0) maxStep = Math.max(maxStep, Math.hypot(x - route[k * 2 - 2]!, z - route[k * 2 - 1]!))
}
check('dog route clear of lakes, buildings and glaciers', routeBad === '', routeBad)
check('dog route has no jump', maxStep < 12, `longest step ${maxStep.toFixed(1)} m of ${route.length / 2} points`)

let barks = 0
const lifeRun = await startLife()
lifeRun.events.on('dogBarked', () => barks++)
const animals = lifeRun.life.animals!
check('every ibex and chamois placed', animals.count('ibex') === IBEX_COUNT && animals.count('chamois') === CHAMOIS_COUNT && animals.count('dog') === 1)

const camera = lifeRun.camera
const flyer = new Vector3()
const right = new Vector3(1, 0, 0)
const reach = LIFE_REACH.high
const noon = lifeRules({ season: 'summer', dayTime: 0.45, weather: 'clear' })
function run(seconds: number): void {
  for (let t = 0; t < seconds; t += 0.2) {
    animals.think(flyer, right, noon, reach)
    for (let f = 0; f < 12; f++) animals.update(1 / 60, camera, reach)
  }
}
const i0 = new Vector3(herd[0]!, ground(herd[0]!, herd[1]!), herd[1]!)
camera.position.set(i0.x + 30, i0.y + 20, i0.z)
camera.updateMatrixWorld()

flyer.set(i0.x + 40, i0.y + 10, i0.z)
run(1)
const watching = window__animals().filter((a) => a.mode === 1).length
check('ibex watch the flyer under 60 m', watching >= 1, `${watching} watching at ${IBEX_WATCH} m range`)

flyer.set(i0.x + 6, i0.y + 3, i0.z)
run(0.4)
const start = new Vector3(animals.ibex.position[0], 0, animals.ibex.position[2])
let offGround = 0
for (let s = 0; s < 40; s++) {
  run(0.2)
  for (let k = 0; k < IBEX_COUNT; k++) {
    const x = animals.ibex.position[k * 3]!
    const z = animals.ibex.position[k * 3 + 2]!
    if (badGround(x, z) || ground(x, z) + WORLD.elevationOffset < IBEX_LOWEST - 1) offGround++
  }
}
const moved = Math.hypot(animals.ibex.position[0]! - start.x, animals.ibex.position[2]! - start.z)
const away = Math.hypot(animals.ibex.position[0]! - flyer.x, animals.ibex.position[2]! - flyer.z)
check('an ibex walks off under 15 m', moved > 3 && away > IBEX_FLEE, `moved ${moved.toFixed(1)} m, now ${away.toFixed(1)} m from the flyer`)
check('walking ibex stay on allowed ground', offGround === 0, `${offGround} bad steps`)
let allowed = 0
for (let k = 0; k < IBEX_COUNT; k++) if (ibexGround(site, animals.ibex.position[k * 3]!, animals.ibex.position[k * 3 + 2]!)) allowed++
check('ibex end on ibex ground', allowed >= IBEX_COUNT - 1, `${allowed} of ${IBEX_COUNT}`)

animals.setDogClock(animals.restClock(1))
flyer.set(0, 10000, 0)
run(0.4)
const dog0 = animals.dogPosition.clone()
camera.position.set(dog0.x, dog0.y + 30, dog0.z)
// Called from 25 m along its own route, so the way there is ground the dog may cross.
let call = 0
for (let k = 0; k < route.length / 2; k++) {
  if (Math.abs(Math.hypot(route[k * 2]! - dog0.x, route[k * 2 + 1]! - dog0.z) - 25) < Math.abs(Math.hypot(route[call * 2]! - dog0.x, route[call * 2 + 1]! - dog0.z) - 25)) call = k
}
flyer.set(route[call * 2]!, ground(route[call * 2]!, route[call * 2 + 1]!) + 3, route[call * 2 + 1]!)
run(2)
const dogMoved = animals.dogPosition.distanceTo(dog0)
const dogTo = Math.hypot(animals.dogPosition.x - flyer.x, animals.dogPosition.z - flyer.z)
check('the dog barks once when the flyer comes under 40 m', barks === 1, `${barks} barks`)
check('the dog trots toward the flyer', dogMoved > 2 && dogTo < 25, `moved ${dogMoved.toFixed(1)} m, ${dogTo.toFixed(1)} m from the flyer`)
run(12)
check('the dog goes back to its route', animals.dogPosition.distanceTo(dog0) < 0.5, `${animals.dogPosition.distanceTo(dog0).toFixed(2)} m from where it left`)
check('no second bark while the flyer stays', barks === 1, `${barks} barks`)

function window__animals(): { mode: number }[] {
  return animals.ibex.list()
}

const lakeCoords = data.lakes.metres('coords')
const lakeOffsets = data.lakes.raw.offsets as Int32Array
const lakeSurfaces = data.lakes.header.surfaceElevation ?? []
/** The ground, or the water's surface over a lake: the terrain holds the lake beds. */
function groundOrWater(x: number, z: number): number {
  for (let p = 0; p < lakeSurfaces.length; p++) {
    if (pointInRing(lakeCoords, lakeOffsets[p]!, lakeOffsets[p + 1]!, x, z)) return Math.max(ground(x, z), lakeSurfaces[p]! - WORLD.elevationOffset)
  }
  return ground(x, z)
}

check('ten postcard spots', SPOTS.length === 10)
check('two spots need an animal', SPOTS.filter((s) => s.subject === 'ibex' || s.subject === 'dog').length === 2)
for (const spot of SPOTS) {
  const at = toWorld(spot.lat, spot.lon, spot.elevation)
  const to = toWorld(spot.lookLat, spot.lookLon, spot.lookElevation)
  const clearance = at.y - ground(at.x, at.z)
  let blocked = 0
  for (let k = 1; k < 95; k++) {
    const f = k / 100
    if (at.y + (to.y - at.y) * f < ground(at.x + (to.x - at.x) * f, at.z + (to.z - at.z) * f) + 1) blocked++
  }
  const pitch = (Math.atan2(to.y - at.y, Math.hypot(to.x - at.x, to.z - at.z)) * 180) / Math.PI
  const lookGround = to.y - groundOrWater(to.x, to.z)
  check(`${spot.id}: clear sight, pitch inside 30 degrees`, blocked === 0 && Math.abs(pitch) < 30 && clearance > 1 && Math.abs(lookGround) < 30,
    `clearance ${clearance.toFixed(0)} m, pitch ${pitch.toFixed(1)}, look point ${lookGround.toFixed(0)} m off the ground, ${blocked} blocked samples`)
  if (spot.subject === 'ibex' || spot.subject === 'dog') {
    const cam = new PerspectiveCamera(60, 16 / 9, 2, 60000)
    cam.position.set(at.x, at.y, at.z)
    cam.lookAt(to.x, to.y, to.z)
    cam.updateMatrixWorld()
    if (spot.subject === 'dog') animals.setDogClock(animals.restClock(1))
    else placeIbexBack()
    animals.update(0, cam, reach)
    const count = animals.count(spot.subject)
    let framed = 0
    const sphere = new Sphere()
    for (let k = 0; k < count; k++) {
      animals.sphere(spot.subject, k, sphere)
      const v = sphere.center.clone().project(cam)
      if (Math.abs(v.x) < 0.95 && Math.abs(v.y) < 0.95 && v.z < 1 && cam.position.distanceTo(sphere.center) < 150) framed++
    }
    check(`${spot.id}: the ${spot.subject} is in the pose's frame`, framed > 0, `${framed} of ${count}`)
  }
}

for (const spot of SPOTS) {
  const at = toWorld(spot.lat, spot.lon, spot.elevation)
  const to = toWorld(spot.lookLat, spot.lookLon, spot.lookElevation)
  const cam = new PerspectiveCamera(60, 16 / 9, 2, 60000)
  cam.position.set(at.x, at.y, at.z)
  cam.lookAt(to.x, to.y, to.z)
  cam.updateMatrixWorld()
  const start = cam.quaternion.clone()
  const seat = spot.camera === 'ride'
  const view = new PhotoCamera()
  view.enter(cam, seat ? PHOTO_REACH_SEAT : PHOTO_REACH_FREE)
  view.apply(cam)
  const same = cam.position.distanceTo(new Vector3(at.x, at.y, at.z)) < 1e-6 && cam.quaternion.angleTo(start) < 1e-5
  view.turn(0.05, 0.02)
  view.setFov(45)
  view.move(0.3, 0.3, 0, seat ? null : ground)
  view.apply(cam)
  const look = new Vector3(to.x - at.x, to.y - at.y, to.z - at.z).normalize()
  const forward = new Vector3(0, 0, -1).applyQuaternion(cam.quaternion)
  const angle = (Math.acos(Math.min(1, forward.dot(look))) * 180) / Math.PI
  const distance = cam.position.distanceTo(new Vector3(at.x, at.y, at.z))
  // The camera the shot is checked with is the one photo mode began in.
  const need = missingNeed(spot, { camera: spot.camera ?? 'fly', time: spot.time ?? 'noon', weather: spot.weather ?? 'clear' }, true)
  check(`${spot.id}: photo mode keeps the pose, a reframed shot still counts`, same && angle <= spot.angleTolerance && distance <= spot.positionTolerance && need === '',
    `angle ${angle.toFixed(2)} of ${spot.angleTolerance}, ${distance.toFixed(2)} of ${spot.positionTolerance} m, need '${need}'`)
}
{
  const at = toWorld(SPOTS[0]!.lat, SPOTS[0]!.lon, SPOTS[0]!.elevation)
  const cam = new PerspectiveCamera(60, 16 / 9, 2, 60000)
  // Five metres over the ground, so the ground, not the reach, stops the drop.
  cam.position.set(at.x, ground(at.x, at.z) + 5, at.z)
  cam.quaternion.copy(new Quaternion())
  const free = new PhotoCamera()
  free.enter(cam, PHOTO_REACH_FREE)
  free.move(5000, 0, 0, ground)
  const far = free.position.distanceTo(free.origin)
  free.move(0, 0, -20000, ground)
  const clearance = free.position.y - ground(free.position.x, free.position.z)
  const seat = new PhotoCamera()
  seat.enter(cam, PHOTO_REACH_SEAT)
  seat.move(40, 25, 3, null)
  const lean = seat.position.distanceTo(seat.origin)
  check('photo camera: free within 150 m and above the ground, a seat only leans', far <= PHOTO_REACH_FREE + 1e-6 && clearance >= 1.49 && lean <= PHOTO_REACH_SEAT + 1e-6,
    `free ${far.toFixed(1)} m, ${clearance.toFixed(2)} m over the ground, seat ${lean.toFixed(2)} m`)
}

{
  const cam = new PerspectiveCamera(60, 16 / 9, 2, 60000)
  cam.rotation.set(0.1, 0.4, 0.3, 'YXZ')
  cam.updateMatrixWorld()
  const view = new PhotoCamera()
  view.enter(cam, PHOTO_REACH_FREE)
  view.apply(cam)
  const up = new Vector3(1, 0, 0).applyQuaternion(cam.quaternion)
  check('photo camera: a banked view comes out level', Math.abs(up.y) < 1e-6, `right vector y ${up.y.toFixed(6)}`)
}

{
  const places = new PlaceNames(data.line.stations, { names: data.lakes.header.names, coords: data.lakes.metres('coords'), offsets: data.lakes.raw.offsets as Int32Array })
  const placesFile = JSON.parse(readFileSync('public/data/places.json', 'utf8')) as PlacesFile
  places.addPoints(placesFile)
  const bernina = placesFile.peaks.find((p) => p.name === 'Piz Bernina')
  check('places.json holds the OSM peaks with heights and the villages', placesFile.peaks.length >= 50 && placesFile.places.length >= 30 && !!bernina && Math.abs(bernina.ele - 4049) < 5 && placesFile.places.some((p) => p.name === 'Poschiavo'),
    `${placesFile.peaks.length} peaks, ${placesFile.places.length} places, Piz Bernina ${bernina?.ele ?? 'missing'} m`)
  const atPeak = places.nameAt(bernina?.x ?? 0, bernina?.z ?? 0)
  const brusio = placesFile.places.find((p) => p.name === 'Brusio')
  const nearBrusio = brusio ? places.nameAt(brusio.x + 40, brusio.z - 30) : ''
  check('photo names include peaks and villages from the data', atPeak === 'Piz Bernina' && nearBrusio === 'Brusio', `at the summit ${atPeak || 'none'}, beside Brusio ${nearBrusio || 'none'}`)
  const named: string[] = []
  let unnamed = 0
  let lake = ''
  for (const spot of SPOTS) {
    const at = toWorld(spot.lat, spot.lon, spot.elevation)
    const to = toWorld(spot.lookLat, spot.lookLon, spot.lookElevation)
    const dir = new Vector3(to.x - at.x, to.y - at.y, to.z - at.z).normalize()
    const hit = lookPoint(at, dir, ground)
    const name = places.nameAt(hit.x, hit.z)
    if (!name) unnamed++
    if (spot.id === 'lago-bianco') lake = name
    named.push(`${spot.id}: ${name || 'none'}`)
  }
  check('every postcard view is named for a place', unnamed === 0, named.join(', '))
  check('the Lago Bianco view is named for the lake', lake === 'Lago Bianco', lake)
  const far = toWorld(46.0, 9.5)
  check('a point far from every place has no name', places.nameAt(far.x, far.z) === '', places.nameAt(far.x, far.z))
  check('place names drop second languages and suffixes', cleanName('St. Moritzersee/Lej da San Murezzan') === 'St. Moritzersee' && cleanName('Tirano RhB') === 'Tirano' && cleanName('Celerina Staz') === 'Celerina')
  const date = localDate(new Date(2026, 8, 24))
  const file = photoFileName('Lago Bianco', date, 'png')
  const none = photoFileName('', date, 'png')
  check('file names read "Bernina - <place> - <date>.png"', file === 'Bernina - Lago Bianco - 2026-09-24.png' && none === 'Bernina - Bernina - 2026-09-24.png', `${file}; ${none}`)
  const wide = coverCrop(2000, 600, 480, 270)
  const tall = coverCrop(900, 1600, 480, 270)
  check('a thumbnail takes the centred 16:9 part of a wide or tall photo', wide.h === 600 && Math.abs(wide.w - 1066.67) < 0.01 && Math.abs(wide.x - 466.67) < 0.01 && wide.y === 0 &&
    tall.w === 900 && tall.h === 506.25 && tall.x === 0 && tall.y === 546.875, `${JSON.stringify(wide)} ${JSON.stringify(tall)}`)

  const sample = new Uint8ClampedArray([200, 120, 60, 255, 30, 90, 180, 255, 128, 128, 128, 255])
  const hinted = sample.slice()
  applyMatrix(hinted, filterMatrix('poster', 0.7))
  const undone = hinted.slice()
  applyMatrix(undone, invertMatrix(filterMatrix('poster', 0.7))!)
  const back = Math.max(...[...undone].map((v, i) => Math.abs(v - sample[i]!)))
  check('the 1920s preview tint undoes to the scene colours before the poster is painted', back <= 2 && invertMatrix(filterMatrix('mono', 1)) === null, `off by ${back}`)
  const columns = matrixColumns(filterMatrix('warm', 1))
  const warm = filterMatrix('warm', 1)
  const red = columns[0]! * 0.5 + columns[4]! * 0.4 + columns[8]! * 0.3 + columns[12]!
  check('the renderer gets the filter as the same map, column-major', Math.abs(red - (warm[0]! * 0.5 + warm[1]! * 0.4 + warm[2]! * 0.3 + warm[4]!)) < 1e-9 && columns[15] === 1, `${red}`)
  let strengthsApart = 0
  for (const filter of ['warm', 'cool', 'mono', 'faded'] as const) {
    const low = sample.slice()
    const high = sample.slice()
    applyMatrix(low, filterMatrix(filter, 0.2))
    applyMatrix(high, filterMatrix(filter, 1))
    if (low.some((v, i) => v !== high[i])) strengthsApart++
  }
  check('each colour filter gives different pixels at 20 and 100 % strength', strengthsApart === 4, `${strengthsApart} of 4`)

  const pixels: number[] = []
  const add = (r: number, g: number, b: number, n: number) => { for (let k = 0; k < n; k++) pixels.push(r + (k % 7), g + (k % 5), b + (k % 3), 255) }
  add(150, 190, 225, 400)
  add(70, 110, 60, 300)
  add(130, 125, 120, 200)
  add(235, 235, 240, 100)
  const palette = extractPalette(pixels, 7)
  const inks = posterInks(palette)
  check('the poster frame inks read on its paper', palette.length >= 4 && contrastRatio(inks.title, inks.paper) >= 4.5 && contrastRatio(inks.second, inks.paper) >= 3,
    `${palette.length} colours, title ${contrastRatio(inks.title, inks.paper).toFixed(1)}:1, second ${contrastRatio(inks.second, inks.paper).toFixed(1)}:1`)
}

{
  const w = 240
  const h = 135
  const src = new Uint8ClampedArray(w * h * 4)
  let seed = 7
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4
      const t = y / 60
      const ridge = 60 + 12 * Math.sin(x / 20)
      let c: number[]
      if (y < ridge) c = [168 + 70 * t, 160 + 50 * t, 190 - 20 * t]
      else if (x > 150 && y > 95) c = [70, 185, 170]
      else c = random() < 0.2 ? [150, 110, 50] : [80 + 40 * random(), 110 + 30 * random(), 50]
      src.set([c[0]!, c[1]!, c[2]!, 255], p)
    }
  }
  const minArea = 40
  const poster = mapPoster(src, w, h, minArea)
  const { start } = regions(poster.labels, w, h)
  let smallest = Infinity
  for (let r = 0; r + 1 < start.length; r++) smallest = Math.min(smallest, start[r + 1]! - start[r]!)
  let flatRows = true
  let steepest = 0
  for (let y = 0; y < 40; y++) {
    for (let x = 1; x < w; x++) {
      const p = (y * w + x) * 4
      if (poster.labels[y * w + x] === SKY && poster.labels[y * w + x - 1] === SKY && poster.rgba[p] !== poster.rgba[p - 4]) flatRows = false
    }
    steepest = Math.max(steepest, Math.abs(poster.rgba[(y + 1) * w * 4]! - poster.rgba[y * w * 4]!))
  }
  const lake = POSTER_INKS[poster.labels[120 * w + 200]!]
  check('poster filter: the sky is one smooth vertical gradient', poster.labels[0] === SKY && flatRows && steepest <= 3 && poster.sky > 0.3 && poster.sky < 0.5,
    `sky ${(poster.sky * 100).toFixed(0)} %, steepest row step ${steepest}`)
  check('poster filter: no island under the smallest area', smallest >= minArea, `smallest ${smallest} px of ${minArea}`)
  check('poster filter: the lake stays turquoise', !!lake && lake[1] > lake[0] + 50 && lake[2] > lake[0] + 40, `${lake}`)

  // The lake lit gold by a low sun, masked as water with a depthless sky: it must still print blue.
  const golden = src.slice()
  const scene = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x
      const ridge = 60 + 12 * Math.sin(x / 20)
      const water = x > 150 && y > 95
      if (water) golden.set([236, 186, 90], p * 4)
      const depth = y < ridge ? SKY_DEPTH : 30000
      scene.set([water ? 255 : 0, depth >> 8, depth & 255, 255], p * 4)
    }
  }
  const masked = mapPoster(golden, w, h, minArea, scene)
  let blue = true
  for (let y = 96; y < h; y++) for (let x = 151; x < w; x++) {
    const ink = POSTER_INKS[masked.labels[y * w + x]!]
    if (!ink || ink[2] < ink[0] + 40) blue = false
  }
  const lakeInks = new Set<string>()
  for (let y = 96; y < h; y++) for (let x = 151; x < w; x++) lakeInks.add(String(POSTER_INKS[masked.labels[y * w + x]!] ?? 'sky'))
  check('poster filter: water from the scene mask prints blue even when lit gold', blue && masked.water > 0.1, `${[...lakeInks].join(' | ')}, water ${(masked.water * 100).toFixed(0)} %`)
  let greens = new Set<number>()
  for (let y = 70; y < 95; y++) for (let x = 0; x < 150; x++) greens.add(masked.labels[y * w + x]!)
  greens = new Set([...greens].filter((l) => { const c = POSTER_INKS[l]; return !!c && c[1] >= c[0] && c[1] >= c[2] }))
  check('poster filter: the slope keeps more than one green', greens.size >= 2, `${greens.size} greens`)
  check('poster filter: 12 to 16 inks', POSTER_INKS.length >= 12 && POSTER_INKS.length <= 16, `${POSTER_INKS.length}`)
}

{
  const shot = (k: number) => ({ place: `Place ${k}`, date: '2026-09-24', time: 1_000_000 + k, thumb: `data:image/jpeg;base64,${'A'.repeat(100)}` })
  const file = (k: number, bytes = 1000) => new Blob([new Uint8Array(bytes).fill(k & 255)], { type: 'image/png' })
  const store = new MemoryStore()
  const album = new Album(store, () => {})
  await album.load({ album: [], cards: new Map() })
  for (let k = 0; k < ALBUM_MAX; k++) await album.addShot(shot(k), file(k))
  const firstIds = album.shots.map((p) => p.id)
  check('album: holds 30 shots, newest first', album.shots.length === ALBUM_MAX && album.shots[0]!.place === `Place ${ALBUM_MAX - 1}`, `${album.shots.length}`)
  const oldest = firstIds[ALBUM_MAX - 1]!
  const second = firstIds[ALBUM_MAX - 2]!
  await album.star(oldest, true)
  await album.star(second, true)
  await album.addShot(shot(100), file(100))
  await album.addShot(shot(101), file(101))
  const kept = new Set(album.shots.map((p) => p.id))
  const stored = await store.all()
  check('album: past 30 the oldest unstarred shots go, file and thumbnail', album.shots.length === ALBUM_MAX && kept.has(oldest) && kept.has(second) &&
    !kept.has(firstIds[ALBUM_MAX - 3]!) && !kept.has(firstIds[ALBUM_MAX - 4]!) && stored.length === ALBUM_MAX && (await store.full(firstIds[ALBUM_MAX - 3]!)) === null,
    `${album.shots.length} shots, ${stored.length} records`)
  for (const p of album.shots.slice(0, STAR_MAX)) await album.star(p.id, true)
  const eleventh = album.shots.find((p) => !p.starred)!
  const refused = !(await album.star(eleventh.id, true))
  check(`album: at most ${STAR_MAX} stars`, album.starred === STAR_MAX && refused, `${album.starred} starred`)
  for (let k = 0; k < ALBUM_MAX; k++) await album.addShot(shot(200 + k), file(200 + k))
  check('album: starred shots outlive a full turn of the cap', album.shots.filter((p) => p.starred).length === STAR_MAX && album.shots.length === ALBUM_MAX && kept.has(oldest) && album.shots.some((p) => p.id === oldest))
  check('overflow: never removes a starred or the kept shot', overflow(album.shots, 0, album.shots[0]!.id).every((id) => id !== album.shots[0]!.id && !album.shots.find((p) => p.id === id)!.starred))
  await album.remove(oldest)
  check('album: a starred shot can be deleted by hand', !album.shots.some((p) => p.id === oldest) && (await store.full(oldest)) === null)

  await album.setCard('lagobianco', shot(300), file(300, 1500))
  await album.setCard('lagobianco', shot(301), file(301, 1600))
  for (let k = 0; k < ALBUM_MAX + 5; k++) await album.addShot(shot(400 + k), file(400 + k))
  const card = album.cards.get('lagobianco')
  const cardFile = await store.full('card:lagobianco')
  check('postcards: one photo each, the latest, never removed by the cap', !!card && card.place === 'Place 301' && cardFile?.size === 1600 &&
    (await store.all()).filter((p: PhotoMeta) => p.kind === 'card').length === 1)
  const bytes = new Uint8Array(await cardFile!.arrayBuffer())
  check('the full file comes back byte for byte', bytes.length === 1600 && bytes.every((b) => b === 301 - 256))

  const small = new MemoryStore(5 * 1150)
  const tight = new Album(small, () => {})
  await tight.load({ album: [], cards: new Map() })
  const notes: string[] = []
  for (let k = 0; k < 8; k++) notes.push(await tight.addShot(shot(k), file(k)))
  check('full disk: the oldest unstarred shots make room for the newest', tight.shots[0]!.place === 'Place 7' && tight.shots[0]!.full && notes.includes(NOTE_FREED) && small.bytes() <= 5 * 1150,
    `${tight.shots.length} kept, notes ${notes.filter(Boolean).length}`)
  for (const p of tight.shots) await tight.star(p.id, true)
  const last = await tight.addShot(shot(9), file(9))
  check('full disk, all starred: the new shot is kept small and the player told', last === NOTE_SMALL && tight.shots[0]!.place === 'Place 9' && !tight.shots[0]!.full, last)

  const legacyStore = new MemoryStore()
  const legacy = new Album(legacyStore, () => {})
  const thumb = 'data:image/jpeg;base64,/9j/'
  await legacy.load({ album: [{ thumb, place: 'Lago Bianco', date: '2026-09-20' }, { thumb, place: 'Alp Grüm', date: '2026-09-19' }], cards: new Map([['lagobianco', thumb]]) })
  await legacy.addShot(shot(1), file(1))
  check('migration: the old album and postcard thumbnails move into the store, oldest last', legacy.shots.length === 3 && legacy.shots[1]!.place === 'Lago Bianco' && legacy.shots[2]!.place === 'Alp Grüm' &&
    !legacy.shots[1]!.full && legacy.cards.get('lagobianco')?.thumb === thumb && (await legacyStore.all()).length === 4)
  const again = new Album(legacyStore, () => {})
  await again.load({ album: [{ thumb, place: 'Lago Bianco', date: '2026-09-20' }], cards: new Map([['lagobianco', thumb]]) })
  check('migration: a second load moves nothing twice', again.shots.length === 3 && (await legacyStore.all()).length === 4)
}

function placeIbexBack(): void {
  for (let k = 0; k < IBEX_COUNT; k++) {
    animals.ibex.position[k * 3] = herd[k * 3]!
    animals.ibex.position[k * 3 + 1] = ground(herd[k * 3]!, herd[k * 3 + 1]!)
    animals.ibex.position[k * 3 + 2] = herd[k * 3 + 1]!
  }
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
