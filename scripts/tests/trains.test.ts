// Run with `npm run test:trains`.
import { readFileSync } from 'node:fs'
import { InstancedMesh, Matrix4, PerspectiveCamera, Scene, Vector3, type MeshBasicMaterial, type WebGPURenderer } from 'three/webgpu'
import { toWorld } from '../../app/engine/geo'
import { sampleHeight } from '../../app/engine/terrain/heightfield'
import { TRAIN_CLEARANCE_HALF_WIDTH } from '../../app/engine/terrain/corridor'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { TIERS } from '../../app/engine/render/settings'
import { RideInteriors } from '../../app/engine/systems/cameras/interiors'
import { EngineEvents } from '../../app/engine/systems/events'
import { Streamer } from '../../app/engine/systems/streaming'
import { MAP_TRAINS } from '../../app/engine/api/state'
import { GroundLayers } from '../../app/engine/systems/ground'
import type { FrameContext, SystemContext } from '../../app/engine/systems/system'
import { TrainsSystem } from '../../app/engine/systems/trains'
import { SOLID_WALL, type SolidKind } from '../../app/engine/solid-boxes'
import { TRAIN_CAR_HEIGHT, TRAIN_SOLID_ID_BASE, trainSolids } from '../../app/engine/train/solids'
import { TRAIN_LEVELS } from '../../app/engine/train/levels'
import { standInInteriorModels, standInTrainModels } from '../../app/engine/train/stand-in-models'
import { carPlan, seatBox, VARIANTS } from '../../app/engine/train/interiors/plans'
import { buildOutsideCar } from '../../app/engine/train/interiors/outside'
import { buildSeat } from '../../app/engine/train/interiors/seats'
import { portalFaces } from '../../app/engine/track/portal-faces'
import { WIRE_GAP, ZIGZAG } from '../../app/engine/systems/track/catenary'
import { CONTACT_HEIGHT } from '../../app/engine/track/heights'
import { RAIL_TOP } from '../../app/engine/train/cars'
import { KIND } from '../../app/engine/train/builder'
import { BODY_ABOVE_WHEEL, bodyHalfWidth, buildCarGeometries, HALF_WIDTH, PANTOGRAPH_HEIGHT, SIDE_WINDOWS } from '../../app/engine/train/cars'
import { blankLettering } from '../../app/engine/train/lettering'
import {
  arcOfChainage,
  CAB_ENDS,
  CAR_LENGTHS,
  CAR_MODELS,
  CAR_GAP,
  CONSISTS,
  LOOP_SIDES,
  lineTimetable,
  MAX_CARS,
  TrackFrame,
  UNIT_CARS,
  UNIT_COUNT,
  type CarLayout,
} from '../../app/engine/train/layout'
import {
  DAY,
  LINE_SPEED,
  loopOffset,
  LOOP_SPACING,
  newPosition,
  setSeason,
  timeAtArc,
  trainAt,
  type TrainPosition,
} from '../../app/engine/train/timetable'
import { openWorld } from '../../app/engine/world-data'

declare global {
  // The scripts build has no DOM types; `SystemContext.canvas` only needs the name here.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface HTMLCanvasElement {}
}

/** Half the width of the pantograph head, in metres. */
const PANTOGRAPH_HALF_HEAD = 0.72
/** Half the width of the gangway bellows, in metres. */
const BELLOWS_HALF = 0.62
/** Half the width of a body at its very end, where the end bevel pulls it in, in metres. */
const END_HALF = HALF_WIDTH * 0.955

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

check('the map has a marker for every train unit', MAP_TRAINS >= UNIT_COUNT, `${MAP_TRAINS} markers, ${UNIT_COUNT} units`)

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const hm = (s: number) => {
  const d = ((s % DAY) + DAY) % DAY
  return `${String(Math.floor(d / 3600)).padStart(2, '0')}:${String(Math.floor((d % 3600) / 60)).padStart(2, '0')}`
}

const started = performance.now()
const data = await openWorld(fetchBytes, { x: 0, z: 0 }, true)
const { line } = data
const table = lineTimetable(line)
const frame = new TrackFrame(line, table)
const crossingStops = table.stops.filter((s) => s.crossing)
console.log(
  `loaded in ${((performance.now() - started) / 1000).toFixed(1)} s; line ${line.length.toFixed(0)} m, run ${hm(table.runTime)} end to end, ` +
    `speed scales ${table.scales.map((s) => s.toFixed(2)).join(' ')}`,
)
console.log(`     crossings: ${crossingStops.map((s) => `${s.name} (${hm(s.arrive)} to ${hm(s.depart)} after St. Moritz)`).join(', ')}`)

{
  let ok = true
  for (const kind of Object.keys(CONSISTS) as (keyof typeof CONSISTS)[]) {
    const cars = CONSISTS[kind].cars
    if (kind === 'heritage-abe44') {
      // ABe 4/4 III 56 alone at the head, a cab at each end; its coaches make it run round.
      if (CAR_MODELS[cars[0]!.model] !== 'abe44' || cars.slice(1).some((c) => CAR_MODELS[c.model] !== 'coach') || CONSISTS[kind].bothCabs) ok = false
      continue
    }
    const head = cars[0]!
    const allegraTail = cars[2]!
    if (head.model !== 0 || head.reversed || allegraTail.model !== 0 || !allegraTail.reversed || cars[1]!.model !== 1) ok = false
    if (CONSISTS[kind].bothCabs !== (cars.length === 3)) ok = false
  }
  check(
    'consists: each starts with an Allegra, cab first and a turned cab third, or with ABe 4/4 III 56; a lone Allegra reverses, a unit with coaches runs round',
    ok,
    Object.values(CONSISTS).map((c) => `${c.kind} ${c.cars.length} cars ${c.length.toFixed(1)} m`).join('; '),
  )
  check('consists: the Allegra is 49.5 m', Math.abs(CONSISTS.allegra.length - 49.5) < 0.05, `${CONSISTS.allegra.length.toFixed(2)} m`)
  check('loops hold the longest train with overrun', table.loopHalf * 2 >= table.trainLength + 40, `straight loop ${(table.loopHalf * 2).toFixed(0)} m for ${table.trainLength.toFixed(1)} m`)
  check('run time end to end 2 h 15 to 2 h 30', table.runTime >= 8100 && table.runTime <= 9000, hm(table.runTime))
}

const extent = (t: number, p: TrainPosition): [number, number] => [p.middle - table.units[t]!.length / 2, p.middle + table.units[t]!.length / 2]

for (const season of ['summer', 'winter'] as const) {
  setSeason(table, season)
  const pos = Array.from({ length: UNIT_COUNT }, () => newPosition())
  let shared = 0
  let sharedAt = ''
  let movingSideBySide = 0
  let terminus = 0
  let terminusAt = ''
  let mostActive = 0
  let mostAt = 0
  let expressDown = 0
  let expressUp = 0
  const used = new Map<string, number>()
  const wasRunning = new Array<boolean>(UNIT_COUNT).fill(false)
  for (let time = 0; time < DAY; time += 1) {
    let active = 0
    for (let t = 0; t < UNIT_COUNT; t++) {
      trainAt(table, t, time, pos[t]!)
      if (pos[t]!.active) active++
      const running = pos[t]!.active && pos[t]!.speed > 0
      if (table.units[t]!.express && running && !wasRunning[t] && (pos[t]!.middle < 500 || pos[t]!.middle > line.length - 500)) {
        if (pos[t]!.direction > 0) expressDown++
        else expressUp++
      }
      wasRunning[t] = running
    }
    if (active > mostActive) {
      mostActive = active
      mostAt = time
    }
    for (let a = 0; a < UNIT_COUNT; a++) {
      const pa = pos[a]!
      if (!pa.active) continue
      for (let b = a + 1; b < UNIT_COUNT; b++) {
        const pb = pos[b]!
        if (!pb.active) continue
        const [a0, a1] = extent(a, pa)
        const [b0, b1] = extent(b, pb)
        const lo = Math.max(a0, b0)
        const hi = Math.min(a1, b1)
        if (hi < lo - 30) continue
        // At a terminus the two would stand on the one platform track.
        if (pa.stoppedAt === 'St. Moritz' || pa.stoppedAt === 'Tirano' || pb.stoppedAt === 'St. Moritz' || pb.stoppedAt === 'Tirano') {
          terminus++
          if (!terminusAt) terminusAt = `${hm(time)} units ${a} and ${b}`
          continue
        }
        if (hi < lo) continue
        let bad = false
        for (let s = lo; s <= hi; s += 2) {
          if (Math.abs(frame.lateral(s, pa.direction) - frame.lateral(s, pb.direction)) < 4) bad = true
        }
        if (bad) {
          shared++
          if (!sharedAt) sharedAt = `${hm(time)} units ${a} and ${b} at ${(lo / 1000).toFixed(2)} km`
        } else {
          if (pa.speed > 0 && pb.speed > 0) movingSideBySide++
          const k = table.crossings.findIndex((c) => Math.abs(c - (lo + hi) / 2) < table.loopHalf)
          const name = k >= 0 ? table.crossingNames[k]! : `off loop ${((lo + hi) / 2 / 1000).toFixed(2)} km`
          used.set(name, (used.get(name) ?? 0) + 1)
        }
      }
    }
  }
  check(`${season}: a whole day, no two trains ever share track`, shared === 0, shared ? `${shared} s, first ${sharedAt}` : '')
  check(`${season}: a terminus holds one train at a time`, terminus === 0, terminus ? `${terminus} s, first ${terminusAt}` : '')
  check(
    `${season}: trains side by side only on the loops of crossing stations`,
    [...used.keys()].every((k) => !k.startsWith('off loop')),
    `${[...used].map(([k, v]) => `${k} ${Math.round(v / 60)} min`).join(', ')}; side by side while both move ${movingSideBySide} s`,
  )
  check(
    `${season}: most trains on the line at once, and the express and heritage runs`,
    season === 'summer' ? mostActive === 8 && expressDown === 4 && expressUp === 4 : mostActive === 6 && expressDown === 1 && expressUp === 1,
    `${mostActive} at ${hm(mostAt)}; express and heritage ${expressDown} down, ${expressUp} up`,
  )
}
setSeason(table, 'summer')

// A unit with coaches runs round them at a terminus, which moves the cars while it stands.
{
  const step = 0.25
  let worst = 0
  let worstAt = ''
  const p = newPosition()
  const now = new Vector3()
  for (let t = 0; t < UNIT_COUNT; t++) {
    const cars = UNIT_CARS[t]!
    const previous = cars.map(() => new Vector3())
    let wasActive = false
    let wasFacing = 1
    for (let time = 0; time < DAY; time += step) {
      trainAt(table, t, time, p)
      const fresh = !wasActive || p.facing !== wasFacing
      cars.forEach((car, c) => {
        frame.point(p.middle + p.facing * ((car.front + car.rear) / 2), p.direction, now)
        if (!fresh && p.active) {
          const moved = now.distanceTo(previous[c]!)
          if (moved > worst) {
            worst = moved
            worstAt = `unit ${t} ${hm(time)} ${p.stoppedAt || 'running'}`
          }
        }
        previous[c]!.copy(now)
      })
      if (fresh && p.active && wasActive && !p.stoppedAt) worst = Infinity
      wasActive = p.active
      wasFacing = p.facing
    }
  }
  check('whole day: no car jumps, and a run round only while standing', worst <= LINE_SPEED * step * 1.05, `largest move in ${step} s ${worst.toFixed(2)} m (${worstAt}), line speed allows ${(LINE_SPEED * step).toFixed(2)} m`)
}

function carEnds(cars: readonly CarLayout[], middle: number, direction: 1 | -1, facing: 1 | -1) {
  const out: { front: Vector3; rear: Vector3; axis: Vector3; right: Vector3 }[] = []
  const a = new Vector3()
  const b = new Vector3()
  for (const car of cars) {
    frame.point(middle + facing * car.front, direction, a)
    frame.point(middle + facing * car.rear, direction, b)
    const axis = new Vector3().subVectors(a, b).normalize()
    const centre = new Vector3().addVectors(a, b).multiplyScalar(0.5)
    const right = new Vector3().crossVectors(axis, new Vector3(0, 1, 0)).normalize()
    out.push({ front: centre.clone().addScaledVector(axis, car.length / 2), rear: centre.clone().addScaledVector(axis, -car.length / 2), axis, right })
  }
  return out
}

{
  // On straight track the gap is the layout's own, the same between every two cars.
  const gaps = Object.values(CONSISTS).flatMap((c) =>
    c.cars.slice(1).map((car, k) => {
      const ahead = c.cars[k]!
      return Math.round(((ahead.front + ahead.rear) / 2 - ahead.length / 2 - ((car.front + car.rear) / 2 + car.length / 2)) * 1000) / 1000
    }),
  )
  const straightGap = gaps.every((g) => g === gaps[0]) ? gaps[0] : NaN
  let smallest = Infinity
  let largest = 0
  let tightestBody = Infinity
  let tightestWhere = ""
  let tightestBellows = Infinity
  let widestOuter = 0
  let where = ''
  let spiralTightest = Infinity
  const brusio = toWorld(46.2542175, 10.1278742)
  for (const consist of Object.values(CONSISTS)) {
    const half = consist.length / 2
    for (const direction of [1, -1] as const) {
      for (let middle = half + 10; middle < line.length - half - 10; middle += 3) {
        // The loop side only matters near a crossing.
        if (direction < 0 && loopOffset(table, middle - half) === 0 && loopOffset(table, middle + half) === 0) continue
        const ends = carEnds(consist.cars, middle, direction, 1)
        for (let c = 1; c < ends.length; c++) {
          const ahead = ends[c - 1]!
          const behind = ends[c]!
          const gap = ahead.rear.distanceTo(behind.front)
          smallest = Math.min(smallest, gap)
          if (gap > largest) {
            largest = gap
            where = `${consist.kind} at ${(middle / 1000).toFixed(2)} km`
          }
          const along = new Vector3().addVectors(ahead.axis, behind.axis).normalize()
          for (const [w, kind] of [[END_HALF, 'body'], [BELLOWS_HALF, 'bellows']] as const) {
            for (const side of [-1, 1]) {
              const p = ahead.rear.clone().addScaledVector(ahead.right, side * w)
              const q = behind.front.clone().addScaledVector(behind.right, side * w)
              const separation = p.sub(q).dot(along)
              if (kind === "body" && separation < tightestBody) { tightestBody = separation; tightestWhere = `${consist.kind} dir ${direction} at ${(middle / 1000).toFixed(3)} km joint ${c}` }
              else tightestBellows = Math.min(tightestBellows, separation)
              widestOuter = Math.max(widestOuter, separation)
              const centre = ends[c]!.front
              if (Math.hypot(centre.x - brusio.x, centre.z - brusio.z) < 120) spiralTightest = Math.min(spiralTightest, separation)
            }
          }
        }
      }
    }
  }
  check(
    'connected cars: the gap between car ends is the layout gap on straight track and stays between 0.25 and 1.9 m in curves and on loops',
    smallest >= 0.25 && largest <= CAR_GAP + 1.3 && straightGap === CAR_GAP,
    `centre gap ${smallest.toFixed(2)} to ${largest.toFixed(2)} m (${where}); straight ${CAR_GAP} m`,
  )
  check(
    'connected cars: bodies and gangway bellows never pass through each other on the inside of a bend',
    tightestBody > 0.02 && tightestBellows > 0.05 && spiralTightest > 0.02,
    `tightest body corner ${tightestBody.toFixed(2)} m (${tightestWhere}), bellows edge ${tightestBellows.toFixed(2)} m, on the Brusio spiral ${spiralTightest.toFixed(2)} m; widest outer side ${widestOuter.toFixed(2)} m`,
  )
}

const brusio = toWorld(46.2542175, 10.1278742)
let spiralArc = 0
let brusioTime = 0
{
  let nearest = 0
  let best = Infinity
  for (let i = 0; i < line.chainages.length; i++) {
    const d = Math.hypot(line.points[i * 3]! - brusio.x, line.points[i * 3 + 2]! - brusio.z)
    if (d < best) {
      best = d
      nearest = i
    }
  }
  const arc = arcOfChainage(line, line.chainages[nearest]!)
  spiralArc = arc
  const time = timeAtArc(table, arc)
  const pos = trainAt(table, 0, time, newPosition())
  const front = new Vector3()
  const onCurve = new Vector3()
  let worstBogie = 0
  for (const car of UNIT_CARS[0]!) {
    const fa = pos.middle + pos.facing * car.front
    frame.point(fa, pos.direction, front)
    line.pointAt(fa, onCurve)
    worstBogie = Math.max(worstBogie, onCurve.distanceTo(front))
  }
  check('Brusio: train middle on the circular viaduct', best < 80, `${best.toFixed(1)} m from the circle's middle, arc ${arc.toFixed(0)}`)
  check('Brusio: every bogie on the centreline', worstBogie < 0.01, `${(worstBogie * 1000).toFixed(1)} mm`)
  brusioTime = time
  const north = trainAt(table, 0, timeAtArc(table, 38_500, -1), newPosition())
  check('timeAtArc keeps to a named direction', north.direction === -1 && Math.abs(north.middle - 38_500) < 20, `middle ${north.middle.toFixed(0)}, direction ${north.direction}`)
  console.log(`     Brusio mid-spiral trainTime=${time}`)
}

{
  const faces = portalFaces(line, data.field)
  const inTunnel = (s: number) => {
    for (let f = 0; f + 1 < faces.length; f += 2) if (s >= faces[f]!.chainage && s <= faces[f + 1]!.chainage) return true
    return false
  }
  const p = new Vector3()
  const tangent = new Vector3()
  const offsets = [-1, -0.5, 0, 0.5, 1].map((f) => f * TRAIN_CLEARANCE_HALF_WIDTH)
  let over = 0
  let samples = 0
  let nearSpiral = 0
  for (let s = 0; s <= line.chainageLength; s += 1) {
    if (inTunnel(s)) continue
    line.pointAtChainage(s, p)
    line.tangentAtChainage(s, tangent)
    const l = Math.hypot(tangent.x, tangent.z) || 1
    const floor = p.y + RAIL_TOP + BODY_ABOVE_WHEEL
    for (const side of offsets) {
      const ground = sampleHeight(p.x + (-tangent.z / l) * side, p.z + (tangent.x / l) * side)
      samples++
      if (ground <= floor) continue
      over++
      if (Math.abs(arcOfChainage(line, s) - spiralArc) < 400) nearSpiral++
    }
  }
  check('Brusio: car envelope clear of the ground within 400 m of the spiral', nearSpiral === 0, `${nearSpiral} samples inside`)
  check(`whole line: car envelope clear of the ground on open track and bridges`, over === 0, `${over} of ${samples} samples inside`)
  check('the body fits the cleared envelope', HALF_WIDTH < TRAIN_CLEARANCE_HALF_WIDTH, `body half-width ${HALF_WIDTH} m, envelope ${TRAIN_CLEARANCE_HALF_WIDTH} m`)
}

const cars = buildCarGeometries()

const scene = new Scene()
const uniforms = createFrameUniforms()
const context: SystemContext = {
  renderer: null as unknown as WebGPURenderer,
  precompile: async () => undefined,
  scene,
  camera: new PerspectiveCamera(60, 16 / 9, 2, 60_000),
  canvas: null as unknown as HTMLCanvasElement,
  uniforms,
  events: new EngineEvents(),
  data,
  streaming: new Streamer(),
  heightAt: (x, z) => data.field.sampleHeight(x, z),
  floorAt: (x, z) => data.field.sampleHeight(x, z),
  surfaceAt: (x, z) => data.field.sampleHeight(x, z),
  covered: () => false,
  ground: new GroundLayers((x, z) => data.field.sampleHeight(x, z)),
}
const system = new TrainsSystem({ start: { time: 0 }, season: 'summer', models: standInTrainModels, lettering: blankLettering })
await system.init(context)
const fleet = system.fleet!
const meshes = system.drawn!
fleet.holding = true
const group = scene.getObjectByName('trains')!
/** Sets the clock and writes every car; a null camera draws every train near. */
function drawAt(time: number, camera: PerspectiveCamera | null, level = TRAIN_LEVELS.high): void {
  fleet.setTime(time)
  fleet.advance(0)
  meshes.draw(fleet, camera, level, () => 1, new Set())
}

// Seen from outside, each near car shows its real interior through see-through panes.
{
  const camera = new PerspectiveCamera(60, 16 / 9, 2, 20000)
  // Beside the first active train, level with its windows, looking at it.
  drawAt(brusioTime, null)
  const t = fleet.positions.findIndex((p) => p.active)
  const centre = new Vector3().fromArray(fleet.carCentres, t * MAX_CARS * 3)
  camera.position.copy(centre).add(new Vector3(25, 3, 0))
  camera.lookAt(centre)
  camera.updateMatrixWorld()
  const shown = () => VARIANTS.map((v) => group.getObjectByName(`train-interior-${v}`) as InstancedMesh).reduce((n, m) => n + (m.visible ? m.count : 0), 0)
  drawAt(brusioTime, camera, { ...TRAIN_LEVELS.high, interiorRange: 0 })
  const none = shown()
  drawAt(brusioTime, camera, { ...TRAIN_LEVELS.high, interiorRange: 220 })
  const some = shown()
  // Every interior instance stands exactly where a drawn car body stands.
  const bodies: Matrix4[] = []
  for (const model of CAR_MODELS) {
    const mesh = group.getObjectByName(`train-${model}`) as InstancedMesh
    for (let i = 0; i < mesh.count; i++) bodies.push(mesh.getMatrixAt(i, new Matrix4()))
  }
  let unmatched = 0
  const m = new Matrix4()
  let perCar = 0
  for (const variant of VARIANTS) {
    const mesh = group.getObjectByName(`train-interior-${variant}`) as InstancedMesh
    perCar = Math.max(perCar, mesh.geometry.getAttribute('position').count / 3)
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m)
      if (!bodies.some((b) => b.elements.every((e, k) => Math.abs(e - m.elements[k]!) < 1e-6))) unmatched++
    }
  }
  check('outside interiors: drawn only within the range, one per near car, on the car bodies', none === 0 && some > 0 && unmatched === 0, `${some} interiors, ${unmatched} off a body`)
  check('outside interiors: at most 5000 triangles a car', perCar <= 5000, `${perCar} at most`)
  let glassInBody = 0
  let panes = 0
  for (const model of CAR_MODELS) {
    const body = group.getObjectByName(`train-${model}`) as InstancedMesh
    const glass = group.getObjectByName(`train-${model}-glass`) as InstancedMesh
    const kinds = body.geometry.getAttribute('aKind')
    const index = body.geometry.index!
    for (let i = 0; i < index.count; i++) {
      const kind = kinds.getX(index.getX(i))
      if (kind >= KIND.glass && kind <= KIND.cab) glassInBody++
    }
    if (glass.instanceMatrix === body.instanceMatrix && glass.count === body.count && glass.geometry.index!.count > 0 && (glass.material as MeshBasicMaterial).transparent) panes++
  }
  check('outside interiors: the panes leave the body for a see-through pass on the same instances', glassInBody === 0 && panes === CAR_MODELS.length, `${glassInBody} pane corners left in the bodies, ${panes} of ${CAR_MODELS.length} pane passes`)
  // The reduced interior keeps the ride's layout: a seat block stands where every seat of the plan stands.
  const p = new Vector3()
  let missing = 0
  for (const variant of VARIANTS) {
    const plan = carPlan(variant)
    const geometry = buildOutsideCar(variant)
    const pos = geometry.getAttribute('position')
    for (const seat of plan.seats) {
      const box = seatBox(seat)
      let found = false
      for (let i = 0; i < pos.count && !found; i++) {
        p.fromBufferAttribute(pos, i)
        found = p.x > box.x0 && p.x < box.x1 && p.z > box.z0 && p.z < box.z1 && p.y > plan.floor(seat.z) + 0.3 && p.y < plan.floor(seat.z) + box.top
      }
      if (!found) missing++
    }
    geometry.dispose()
  }
  check('outside interiors: every seat of the ride stands in the outside view too', missing === 0, `${missing} missing`)
}
{
  const mesh = group.getObjectByName('train-pantographs') as InstancedMesh
  const matrix = new Matrix4()
  const head = new Vector3()
  const wire = new Vector3()
  const right = new Vector3()
  let worstHeight = 0
  let worstSide = 0
  let heads = 0
  const measure = (time: number) => {
    drawAt(time, null)
    // Instances are written unit by unit, car by car, as here.
    let i = 0
    for (let t = 0; t < UNIT_COUNT; t++) {
      const p = fleet.positions[t]!
      if (!p.active) continue
      for (const car of UNIT_CARS[t]!) {
        if (!car.pantograph) continue
        mesh.getMatrixAt(i++, matrix)
        head.set(0, PANTOGRAPH_HEIGHT, 0).applyMatrix4(matrix)
        const arc = p.middle + (p.facing * (car.front + car.rear)) / 2 + (car.reversed ? -p.facing : p.facing) * car.pantographAt
        frame.point(arc, p.direction, wire)
        frame.tangent(arc, 1, right)
        const height = Math.abs(head.y - (wire.y + CONTACT_HEIGHT))
        const side = Math.abs((head.x - wire.x) * -right.z + (head.z - wire.z) * right.x) + ZIGZAG + WIRE_GAP / 2
        worstHeight = Math.max(worstHeight, height)
        worstSide = Math.max(worstSide, side)
        heads++
      }
    }
    if (i !== mesh.count) worstHeight = Infinity
  }
  for (let time = 30000; time < 30000 + 7200; time += 97) measure(time)
  measure(brusioTime)
  check(
    'pantograph heads touch the contact wire, every train',
    heads > 0 && worstHeight <= 0.05 && worstSide < PANTOGRAPH_HALF_HEAD,
    `${heads} heads: worst ${(worstHeight * 100).toFixed(1)} cm off the wire height; wire at most ${worstSide.toFixed(2)} m from the head's middle, head half-width ${PANTOGRAPH_HALF_HEAD} m`,
  )
  const drawnCars = UNIT_CARS.reduce((n, list) => n + list.length, 0)
  const stats = system.stats()
  check('every car of every running train is drawn once', Number(stats.trainsDrawn) === fleet.positions.filter((p) => p.active).length, `${stats.trainsDrawn} trains, ${drawnCars} cars in the fleet, ${stats.trainTriangles} triangles near`)
}

{
  const p = new Vector3()
  const ahead = new Vector3()
  // The main track's bed is 0.35 m under the curve. Positive is ground above.
  const report = (crossing: number, side: number) => {
    let worst = 0
    for (let s = crossing - table.loopHalf - 60; s <= crossing + table.loopHalf + 60; s += 4) {
      const offset = loopOffset(table, s)
      if (offset < 0.3) continue
      line.pointAt(s + 0.5, ahead)
      line.pointAt(s - 0.5, p)
      const tx = ahead.x - p.x
      const tz = ahead.z - p.z
      const l = Math.hypot(tx, tz)
      line.pointAt(s, p)
      const ground = sampleHeight(p.x + (-tz / l) * offset * side, p.z + (tx / l) * offset * side)
      const error = ground - (p.y - 0.35)
      if (Math.abs(error) > Math.abs(worst)) worst = error
    }
    return worst
  }
  table.crossings.forEach((crossing, k) => {
    const name = table.crossingNames[k]!
    const side = LOOP_SIDES[name] ?? 1
    const chosen = report(crossing, side)
    const other = report(crossing, -side)
    check(
      `loop at ${name}: ground within 1.5 m of the bed on the chosen side`,
      Math.abs(chosen) < 1.5 && Math.abs(chosen) <= Math.abs(other) + 0.05,
      `side ${side}: worst ${chosen.toFixed(2)} m; other side ${other.toFixed(2)} m; spacing ${LOOP_SPACING} m`,
    )
  })
}

// Each interior's windows sit where the outside has glass.
for (const [m, model] of (['allegra-end', 'allegra-middle', 'coach', 'abe44'] as const).entries()) {
  const index = CAR_MODELS.indexOf(model)
  const geometry = cars.near[index]!
  const position = geometry.getAttribute('position')
  const kind = geometry.getAttribute('aKind')
  const openings = SIDE_WINDOWS[model]
  let worst = 0
  let found = 0
  for (const o of openings) {
    let z0 = Infinity
    let z1 = -Infinity
    let y0 = Infinity
    let y1 = -Infinity
    for (let i = 0; i < position.count; i++) {
      const g = kind.getX(i)
      if (g !== KIND.glass && g !== KIND.glassFirst) continue
      const x = position.getX(i)
      const z = position.getZ(i)
      if (x < 1.3 || Math.abs(z - o.z) > o.length / 2 + 0.1 || position.getY(i) < 0.8) continue
      z0 = Math.min(z0, z)
      z1 = Math.max(z1, z)
      y0 = Math.min(y0, position.getY(i))
      y1 = Math.max(y1, position.getY(i))
    }
    if (!Number.isFinite(z0)) continue
    found++
    worst = Math.max(worst, Math.abs((z0 + z1) / 2 - o.z), Math.abs(z1 - z0 - o.length), Math.abs(y0 - o.sill), Math.abs(y1 - o.head))
  }
  check(`interior ${model}: glass outside where the ride interior has windows`, found === openings.length && worst < 0.01, `${found} of ${openings.length} windows, worst difference ${(worst * 100).toFixed(1)} cm`)
  void m
  void MAX_CARS
}

// Behind every side pane of a near car the wall is open, so the pane shows the saloon and never the paint.
for (const [m, model] of CAR_MODELS.entries()) {
  const geometry = cars.near[m]!
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  const kind = geometry.getAttribute('aKind')
  const index = geometry.index!
  const isPane = (v: number) => kind.getX(v) >= KIND.glass && kind.getX(v) <= KIND.cab
  const p = (v: number) => new Vector3().fromBufferAttribute(position, v)
  const walls: [Vector3, Vector3, Vector3][] = []
  const panes: { at: Vector3; side: number }[] = []
  for (let i = 0; i < index.count; i += 3) {
    const [a, b, c] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)]
    if (isPane(a)) {
      if (Math.abs(normal.getX(a)) < 0.99 || Math.abs(position.getX(a)) < HALF_WIDTH + 0.005) continue
      panes.push({ at: p(a).add(p(b)).add(p(c)).divideScalar(3), side: Math.sign(normal.getX(a)) })
    } else if (Math.max(Math.abs(position.getX(a)), Math.abs(position.getX(b)), Math.abs(position.getX(c))) > HALF_WIDTH - 0.35) {
      walls.push([p(a), p(b), p(c)])
    }
  }
  // Inward from each pane, 0.3 m: through the wall and any door leaf, short of the seats.
  const hits = (from: Vector3, side: number) => {
    const d = new Vector3(-side, 0, 0)
    for (const [a, b, c] of walls) {
      const e1 = b.clone().sub(a)
      const e2 = c.clone().sub(a)
      const h = d.clone().cross(e2)
      const det = e1.dot(h)
      if (Math.abs(det) < 1e-9) continue
      const s = from.clone().sub(a)
      const u = s.dot(h) / det
      if (u < 0 || u > 1) continue
      const q = s.cross(e1)
      const v = d.dot(q) / det
      if (v < 0 || u + v > 1) continue
      const t = e2.dot(q) / det
      if (t > 0 && t < 0.3) return true
    }
    return false
  }
  const blocked = panes.filter((pane) => hits(pane.at, pane.side))
  check(`${model}: no wall or door leaf behind a side pane`, panes.length > 0 && blocked.length === 0, `${blocked.length} of ${panes.length} pane triangles blocked`)
}

// Every car end without a cab is a closed panel: its triangles cover the body's section.
{
  const models = CAR_MODELS
  const lengths = CAR_LENGTHS
  const worst: string[] = []
  for (const [m, model] of models.entries()) {
    const g = cars.near[m]!
    const pos = g.getAttribute('position')
    const index = g.index!
    const half = lengths[model] / 2
    let section = 0
    for (let y = 0.3; y < 3.3; y += 0.005) section += 2 * bodyHalfWidth(model, y) * 0.005
    for (const s of ([-1, 1] as const).filter((e) => !CAB_ENDS[model].includes(e))) {
      let area = 0
      for (let t = 0; t < index.count; t += 3) {
        const [a, b, c] = [index.getX(t), index.getX(t + 1), index.getX(t + 2)]
        if (![a, b, c].every((i) => Math.abs(pos.getZ(i) - s * half) < 1e-4)) continue
        const ux = pos.getX(b) - pos.getX(a), uy = pos.getY(b) - pos.getY(a)
        const vx = pos.getX(c) - pos.getX(a), vy = pos.getY(c) - pos.getY(a)
        area += Math.abs(ux * vy - uy * vx) / 2
      }
      if (area < section * 0.93) worst.push(`${model} end ${s}: ${area.toFixed(2)} of ${section.toFixed(2)} m2`)
    }
  }
  check('car ends: every end without a cab is closed', worst.length === 0, worst.join('; '))
}

// Interiors: triangle budget, nothing through the car's skin, seats included.
{
  const INTERIOR_TRIANGLES = 80_000
  const models = standInInteriorModels()
  const interiors = new RideInteriors(uniforms, models)
  const p = new Vector3()
  const m = new Matrix4()
  for (const variant of VARIANTS) {
    const plan = carPlan(variant)
    interiors.show(0, variant)
    const triangles = interiors.triangles(0)
    const built = models.car(variant)
    let worst = 0
    let where = ''
    let bad = 0
    const test = (x: number, y: number, z: number, what: string) => {
      if (!Number.isFinite(x + y + z)) bad++
      const over = Math.max(Math.abs(x) - bodyHalfWidth(plan.model, y), Math.abs(z) - plan.half, 0.3 - y)
      if (over > worst) {
        worst = over
        where = `${what} at ${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)}`
      }
    }
    for (const [g, what] of [[built.solid, 'shell'], [built.glass, 'glass']] as const) {
      const pos = g.getAttribute('position')
      for (let i = 0; i < pos.count; i++) test(pos.getX(i), pos.getY(i), pos.getZ(i), what)
    }
    for (const group of built.seats) {
      const seat = buildSeat(group.kind, group.handle)
      const pos = seat.getAttribute('position')
      for (const matrix of group.matrices) {
        for (let i = 0; i < pos.count; i += 3) test(...p.fromBufferAttribute(pos, i).applyMatrix4(matrix).toArray(), group.kind)
      }
      seat.dispose()
    }
    for (const d of built.doors) {
      const pos = built.doorSolid.getAttribute('position')
      m.makeTranslation(d.x, d.y, d.z)
      for (let i = 0; i < pos.count; i++) test(...p.fromBufferAttribute(pos, i).applyMatrix4(m).toArray(), 'door')
    }
    check(`interior ${variant}: at most ${INTERIOR_TRIANGLES} triangles`, triangles <= INTERIOR_TRIANGLES, `${Math.round(triangles)} triangles, ${plan.seats.length} seats`)
    check(`interior ${variant}: nothing pokes through the car's skin`, worst <= 0.005 && bad === 0, `worst ${(worst * 100).toFixed(1)} cm ${where}`)
  }
  interiors.dispose()
  models.dispose()
}

// A ridden car leaves the drawn trains for the shadow caster layer, and comes back.
{
  drawAt(brusioTime, null)
  const t = fleet.positions.findIndex((p) => p.active)
  const car = fleet.cars[t]![0]!
  const model = CAR_MODELS[car.model]!
  const body = group.getObjectByName(`train-${model}`) as InstancedMesh
  const caster = group.getObjectByName(`train-${model}-caster`) as InstancedMesh
  const before = body.count
  meshes.draw(fleet, null, TRAIN_LEVELS.high, () => 1, new Set([t * MAX_CARS]))
  const hidden = body.count
  const casting = caster.count
  meshes.draw(fleet, null, TRAIN_LEVELS.high, () => 1, new Set())
  check('a hidden car is not drawn but still casts its shadow', hidden === before - 1 && casting === 1 && caster.castShadow && caster.layers.mask !== 1 && body.count === before, `${before} bodies, ${hidden} with one hidden, ${casting} casting`)
}

// Trains in a tunnel near the camera light its walls: window bands and head lamps in the frame uniforms.
{
  const tunnel = line.tunnels.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a))
  const arc = arcOfChainage(line, (tunnel.start + tunnel.end) / 2)
  fleet.setTime(timeAtArc(table, arc, 1))
  fleet.advance(0)
  const t = fleet.positions.findIndex((p) => p.active && Math.abs(p.middle - arc) < 200)
  const centre = new Vector3().fromArray(fleet.carCentres, t * MAX_CARS * 3)
  const camera = context.camera
  camera.position.copy(centre).add(new Vector3(0, 3, 0))
  camera.lookAt(new Vector3().fromArray(fleet.carCentres, (t * MAX_CARS + 1) * 3))
  camera.updateMatrixWorld()
  const frameContext: FrameContext = { dt: 0, time: 0, now: 0, camera, settings: TIERS.high }
  system.update(frameContext)
  const lit = (uniforms.tunnelCarA.array as { w: number }[]).filter((c) => c.w > 0).length
  const heads = (uniforms.tunnelHead.array as { w: number }[]).filter((c) => c.w > 0).length
  const shade = (group.getObjectByName(`train-${CAR_MODELS[fleet.cars[t]![0]!.model]}`) as InstancedMesh).geometry.getAttribute('aInstanceState')
  check(`a train in the ${tunnel.name || 'longest'} tunnel lights its walls and runs dark`, t >= 0 && lit > 0 && heads > 0 && shade.getZ(0) < 0.5, `${lit} lit cars, ${heads} head lamps, daylight on the first car ${shade.getZ(0).toFixed(2)}`)
}

// Solid train colliders: active cars emit SOLID_WALL boxes with accurate dimensions, move with the fleet, and skip distant queries.
{
  drawAt(brusioTime, null)
  const t = fleet.positions.findIndex((p) => p.active)
  const carsOfTrain = fleet.cars[t]!
  const k0 = t * MAX_CARS
  const cx0 = fleet.carCentres[k0 * 3]!
  const cz0 = fleet.carCentres[k0 * 3 + 2]!
  interface RecordedBox {
    kind: SolidKind
    id: number
    x: number
    y: number
    z: number
    ux: number
    uz: number
    halfLength: number
    halfWidth: number
    height: number
  }
  const boxes: RecordedBox[] = []
  const sink = {
    box: (kind: SolidKind, id: number, x: number, y: number, z: number, ux: number, uz: number, halfLength: number, halfWidth: number, height: number) => {
      boxes.push({ kind, id, x, y, z, ux, uz, halfLength, halfWidth, height })
    },
  }
  context.ground.solidsNear(cx0, cz0, 80, sink)
  const firstCar = boxes.find((b) => b.id === TRAIN_SOLID_ID_BASE + k0)
  const allWall = boxes.length >= carsOfTrain.length && boxes.every((b) => b.kind === SOLID_WALL)
  const dimsOk = firstCar !== undefined
    && Math.abs(firstCar.x - cx0) < 1e-3
    && Math.abs(firstCar.z - cz0) < 1e-3
    && Math.abs(Math.hypot(firstCar.ux, firstCar.uz) - 1) < 1e-4
    && Math.abs(firstCar.halfLength - carsOfTrain[0]!.length / 2) < 1e-4
    && Math.abs(firstCar.halfWidth - HALF_WIDTH) < 1e-4
    && firstCar.height >= TRAIN_CAR_HEIGHT - 1e-4
  check('train solids: active cars emit SOLID_WALL boxes with accurate dimensions', allWall && dimsOk, `${boxes.length} boxes near unit ${t}`)

  // Moving the fleet moves the solid boxes.
  fleet.holding = false
  fleet.advance(5)
  fleet.holding = true
  const movedX = fleet.carCentres[k0 * 3]!
  const movedZ = fleet.carCentres[k0 * 3 + 2]!
  boxes.length = 0
  trainSolids(fleet)(movedX, movedZ, 20, sink)
  const movedCar = boxes.find((b) => b.id === TRAIN_SOLID_ID_BASE + k0)
  const movedDist = Math.hypot(movedX - cx0, movedZ - cz0)
  check(
    'train solids: solid boxes track moving train cars',
    movedDist > 10 && movedCar !== undefined && Math.hypot(movedCar.x - movedX, movedCar.z - movedZ) < 1e-3,
    `moved ${movedDist.toFixed(1)} m`,
  )

  // Distant query skips every train.
  boxes.length = 0
  context.ground.solidsNear(cx0 + 50_000, cz0 + 50_000, 10, sink)
  check('train solids: distant queries emit no train boxes', boxes.length === 0, `${boxes.length} boxes`)
}

system.dispose()
{
  let leftover = 0
  const t = fleet.positions.findIndex((p) => p.active)
  const k0 = t * MAX_CARS
  context.ground.solidsNear(fleet.carCentres[k0 * 3]!, fleet.carCentres[k0 * 3 + 2]!, 80, {
    box: () => {
      leftover++
    },
  })
  check('dispose leaves no train in the scene, no lamp lit, and unregisters train solids', scene.getObjectByName('trains') === undefined && (uniforms.tunnelCarA.array as { w: number }[]).every((c) => c.w === 0) && leftover === 0, `${leftover} leftover boxes`)
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
