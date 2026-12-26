/**
 * `TrainPose` only reads the `TrainsView` fields, so a stand-in drives it here without loading
 * any model. Run with `npm run test:cameras`.
 */
import { readFileSync } from 'node:fs'
import { Matrix4, PerspectiveCamera, Sphere, Vector3 } from 'three'
import { Boarding, ROOF_CLEARANCE, ROOF_TOP } from '../../app/engine/systems/cameras/board'
import { Chase, Follow, FOLLOW_FLOOR, Glide, Ground } from '../../app/engine/systems/cameras/chase'
import { Cinematic, TunnelWatch } from '../../app/engine/systems/cameras/cinematic'
import { insideCar, pickSeat, seatEye, TrainWalker } from '../../app/engine/systems/cameras/walker'
import { carPlan, insideWalk, seatBox, variantOf, gangwayOpen, SEAT_CLEAR, WALK_CLEAR, type Box, type CarPlan, VARIANTS } from '../../app/engine/train/interiors/plans'
import { HALF_WIDTH } from '../../app/engine/train/cars'
import { EXIT_CLEAR, insideTrain, TrainExit } from '../../app/engine/systems/cameras/exit'
import { INTRO_CLEAR, INTRO_SECONDS, IntroPath } from '../../app/engine/systems/cameras/intro'
import { toWorld } from '../../app/engine/geo'
import { WORLD_PRESETS } from '../../app/engine-webgl/presets'
import { flightPreset, flightStart, START_PRESET } from '../../app/engine/flight/presets'
import { TrainPose } from '../../app/engine/train/pose'
import { TrainInteriors } from '../../app/engine-webgl/interiors'
import { BODY_ABOVE_WHEEL, RAIL_TOP } from '../../app/engine/train/cars'
import { sampleHeight } from '../../app/engine/terrain/heightfield'
import { arcOfChainage, CAR_MODELS, lineTimetable, MAX_CARS, TrackFrame, UNIT_CARS, UNIT_CONSISTS, UNIT_COUNT } from '../../app/engine/train/layout'
import { newPosition, ROUND_TRIP, SEARCH_FROM, timeAtArc, trainAt, type TrainPosition } from '../../app/engine/train/timetable'
import { loadWorldData } from '../../app/engine/world-data'
import { FlightControls, Flyer } from '../../app/engine/flight/flyer'
import galleryData from '../../app/engine/track/galleries.json'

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
const line = data.line
const table = lineTimetable(line)
const frame = new TrackFrame(line, table)

const stand = {
  line,
  table,
  frame,
  positions: Array.from({ length: UNIT_COUNT }, () => newPosition()),
  cars: UNIT_CARS,
  carCentres: new Float32Array(UNIT_COUNT * MAX_CARS * 3),
}
const CARS = UNIT_CARS[0]!
const FROM = SEARCH_FROM
const UNTIL = SEARCH_FROM + ROUND_TRIP
const front = new Vector3()
const rear = new Vector3()
function place(time: number): void {
  for (let t = 0; t < UNIT_COUNT; t++) {
    const pos = trainAt(table, t, time, stand.positions[t]!)
    const cars = UNIT_CARS[t]!
    for (let c = 0; c < cars.length; c++) {
      frame.point(pos.middle + pos.facing * cars[c]!.front, pos.direction, front)
      frame.point(pos.middle + pos.facing * cars[c]!.rear, pos.direction, rear)
      const o = (t * MAX_CARS + c) * 3
      stand.carCentres[o] = (front.x + rear.x) / 2
      stand.carCentres[o + 1] = (front.y + rear.y) / 2
      stand.carCentres[o + 2] = (front.z + rear.z) / 2
    }
  }
}
const pose = new TrainPose(stand)

function planOf(t: number, c: number): CarPlan {
  return carPlan(variantOf(UNIT_CARS[t]!, c, CAR_MODELS))
}

/** The window seat a ride boards into on `side`, and its eye in the car's frame. */
function rideEye(t: number, c: number, side: number, out: Vector3): Vector3 {
  const plan = planOf(t, c)
  return seatEye(plan, pickSeat(plan, side, 1), out)
}

function sees(from: Vector3, to: Vector3): boolean {
  for (let k = 1; k < 23; k++) {
    const f = k / 24
    if (from.y + (to.y - from.y) * f < sampleHeight(from.x + (to.x - from.x) * f, from.z + (to.z - from.z) * f) + 1.5) return false
  }
  return true
}

for (const [width, height] of [
  [1600, 900],
  [839, 412],
] as const) {
  const camera = new PerspectiveCamera(50, width / height, 2, 60000)
  const cinematic = new Cinematic(line, sampleHeight, (x, z) => data.forest.coverage(x, z))
  const tunnels = new TunnelWatch(pose, line)
  const sphere = new Sphere()
  const head = new Vector3()
  const middle = new Vector3()
  const tail = new Vector3()
  const heading = new Vector3()
  const points = [head, middle, tail]
  const step = 0.5
  let steps = 0
  let outside = 0
  let least = Infinity
  let hidden = 0
  let under = 0
  let blindWatch = 0
  const blindAt = new Set<string>()
  let tunnelsWatched = 0
  let lastSerial = 0
  let first = true
  for (let time = FROM; time < UNTIL; time += step) {
    place(time)
    pose.sphere(0, sphere)
    pose.carCentre(0, 0, head)
    pose.carCentre(0, CARS.length >> 1, middle)
    pose.carCentre(0, CARS.length - 1, tail)
    pose.heading(0, heading)
    cinematic.update(step, camera, sphere, points, heading, first, tunnels.update(0))
    first = false
    steps++
    if (tunnels.hidden) {
      under++
      if (tunnels.serial !== lastSerial) {
        lastSerial = tunnels.serial
        tunnelsWatched++
      }
      if (!sees(camera.position, tunnels.portal[0]!) || !sees(camera.position, tunnels.portal[1]!)) {
        blindWatch++
        blindAt.add(`${Math.round(tunnels.exit.center.x)},${Math.round(tunnels.exit.center.z)} dir ${stand.positions[0]!.direction}`)
      }
      continue
    }
    const margin = cinematic.margin(camera, sphere)
    if (margin < 0) outside++
    least = Math.min(least, margin)
    if (!sees(camera.position, middle)) hidden++
  }
  check(
    `cinematic ${width} by ${height}: train fully in frame over a whole cycle outside tunnels`,
    outside === 0,
    `${steps} steps of ${step} s, ${under} with the whole train in a tunnel, partly outside ${outside}, least margin ${least.toFixed(1)} m, ` +
      `${cinematic.cuts} cuts, ${cinematic.count} spots, middle car hidden by ground in ${((hidden / (steps - under)) * 100).toFixed(1)} % of the other steps (short tunnels included)`,
  )
  check(
    `cinematic ${width} by ${height}: with the train in a tunnel, the spot sees the track past the exit portal`,
    tunnelsWatched > 0 && blindWatch === 0,
    `${tunnelsWatched} tunnels watched, ${blindWatch} of ${under} steps blind${blindAt.size ? `, exits at ${[...blindAt].join('; ')}` : ''}`,
  )
}

{
  const matrix = new Matrix4()
  const expected = new Matrix4()
  const up = new Vector3(0, 1, 0)
  const x = new Vector3()
  const y = new Vector3()
  const z = new Vector3()
  const eye = new Vector3()
  const local = new Vector3()
  const inverse = new Matrix4()
  let worstFrame = 0
  let worstEye = 0
  let leastGap = Infinity
  for (let time = FROM; time < UNTIL; time += 7) {
    place(time)
    for (let t = 0; t < UNIT_COUNT; t++) {
      const pos = stand.positions[t]!
      if (!pos.active) continue
      const cars = UNIT_CARS[t]!
      for (let c = 0; c < cars.length; c++) {
        const plan = planOf(t, c)
        pose.carMatrix(t, c, matrix)
        // `Trains.placeTrain`, written out again: chord between the bogies,
        // up square to it, lifted by rail top plus underframe.
        frame.point(pos.middle + pos.facing * cars[c]!.front, pos.direction, front)
        frame.point(pos.middle + pos.facing * cars[c]!.rear, pos.direction, rear)
        z.subVectors(front, rear).normalize()
        // A turned end car is drawn half a turn round.
        if (cars[c]!.reversed) z.negate()
        x.crossVectors(up, z).normalize()
        y.crossVectors(z, x)
        expected.makeBasis(x, y, z)
        const h = RAIL_TOP + BODY_ABOVE_WHEEL
        expected.setPosition((front.x + rear.x) / 2 + y.x * h, (front.y + rear.y) / 2 + y.y * h, (front.z + rear.z) / 2 + y.z * h)
        for (let k = 0; k < 16; k++) worstFrame = Math.max(worstFrame, Math.abs(matrix.elements[k]! - expected.elements[k]!))
        for (const side of [-1, 1]) {
          const seated = rideEye(t, c, side, new Vector3())
          eye.copy(seated).applyMatrix4(matrix)
          local.copy(eye).applyMatrix4(inverse.copy(matrix).invert())
          worstEye = Math.max(worstEye, local.distanceTo(seated))
          leastGap = Math.min(leastGap, plan.wall - Math.abs(local.x), local.y - plan.floor(local.z), plan.ceiling - local.y, plan.half - Math.abs(local.z))
        }
      }
    }
  }
  check('ride: seat frame equals the drawn coach frame', worstFrame < 1e-9, `largest element difference ${worstFrame.toExponential(1)}`)
  check('ride: eye returns to the seat through the frame and back', worstEye < 1e-6, `${(worstEye * 1000).toExponential(1)} mm`)
  check('ride: eye inside the shell with room for the 5 cm near plane', leastGap > 0.05, `least gap ${leastGap.toFixed(2)} m`)
}

{
  const boarding = new Boarding(pose)
  const ride = new Matrix4()
  const toCar = Array.from({ length: MAX_CARS }, () => new Matrix4())
  const start = new Vector3()
  const end = new Vector3()
  const p = new Vector3()
  const q = new Vector3()
  // The body is 2.65 m wide.
  const halfWidth = 1.325
  let paths = 0
  let skipped = 0
  let overRoof = 0
  let least = Infinity
  let worstAt = ''
  for (let time = FROM; time < UNTIL; time += 211) {
    place(time)
    for (let t = 0; t < UNIT_COUNT; t++) {
      if (!stand.positions[t]!.active) continue
      const cars = UNIT_CARS[t]!
      const halves = cars.map((car) => car.length / 2)
      for (let k = 0; k < cars.length; k++) pose.carMatrix(t, k, toCar[k]!).invert()
      for (let c = 0; c < cars.length; c++) {
        pose.carMatrix(t, c, ride)
        for (const side of [-1, 1]) {
          // The point outside the window, as `Cameras.outsideWindow` sets it.
          const e = rideEye(t, c, side, new Vector3())
          end.set((Math.abs(e.x) + 5) * side, e.y + 0.3, e.z).applyMatrix4(ride)
          for (const across of [-120, -30, -6, 6, 30, 120]) {
            for (const along of [-60, 0, 60]) {
              for (const up of [1, 8, 40]) {
                start.set(across * side, up, along).applyMatrix4(ride)
                // A start beside or on a car, under the height the path
                // clears roofs by, is inside the train on a curve: skip it.
                if (toCar.slice(0, cars.length).some((m, k) => {
                  q.copy(start).applyMatrix4(m)
                  return Math.abs(q.x) < halfWidth + 3 && Math.abs(q.z) < halves[k]! + 3 && q.y < ROOF_TOP + ROOF_CLEARANCE
                })) {
                  skipped++
                  continue
                }
                boarding.begin(start)
                paths++
                let crossed = false
                for (let i = 0; i <= 200; i++) {
                  const u = i / 200
                  boarding.point(t, c, end, u * u * (3 - 2 * u), p)
                  for (let k = 0; k < cars.length; k++) {
                    q.copy(p).applyMatrix4(toCar[k]!)
                    if (Math.abs(q.x) > halfWidth || Math.abs(q.z) > halves[k]!) continue
                    crossed = true
                    const gap = q.y - ROOF_TOP
                    if (gap < least) {
                      least = gap
                      worstAt = `train ${t} coach ${c} side ${side} start ${across},${up},${along} over car ${k} at u ${u.toFixed(2)}`
                    }
                  }
                }
                if (crossed) overRoof++
              }
            }
          }
        }
      }
    }
  }
  check('ride: boarding keeps 2 m over every roof it passes over', overRoof > 0 && least >= 2, `${paths} paths (${skipped} starts in or beside the train skipped), ${overRoof} pass over a roof, least ${least.toFixed(2)} m (${worstAt})`)
}

{
  const ground = new Ground(sampleHeight, (x, z) => data.forest.coverage(x, z))
  const glide = new Glide(ground)
  const step = 1 / 60
  const least = 3
  const station = (name: string) => arcOfChainage(line, line.stations.find((s) => s.name === name)!.chainage)
  const arcs: number[] = []
  for (let i = 0; i < 24; i++) arcs.push(((i + 0.5) / 24) * line.length)
  const cavaglia = station('Cavaglia')
  const brusio = station('Brusio')
  arcs.push(cavaglia + 600, cavaglia + 1400, cavaglia + 2400, brusio + 500, brusio + 1000, brusio + 1500)
  const start = new Vector3()
  const cam = new Vector3()
  const side = new Vector3()
  const probe = new Vector3()

  function lineClearance(from: Vector3, to: Vector3): number {
    const n = Math.max(2, Math.ceil(from.distanceTo(to) / 5))
    let low = Infinity
    for (let k = 1; k < n; k++) {
      probe.lerpVectors(from, to, k / n)
      low = Math.min(low, probe.y - sampleHeight(probe.x, probe.z))
    }
    return low
  }

  for (const [name, make, restFloor] of [
    ['follow', () => new Follow(pose, ground, glide), FOLLOW_FLOOR],
    ['train camera', () => new Chase(pose, ground, glide), 8],
  ] as const) {
    let lowIn = Infinity
    let lowRest = Infinity
    let worst = ''
    let blocked = 0
    let glidePushes = 0
    let chasePushes = 0
    let largestPush = 0
    let longest = 0
    arcs.forEach((arc, i) => {
      // Trains at, ahead of and far from the point, so some starts are
      // beside the train and some across a ridge from it.
      let time = timeAtArc(table, arc) - [0, 40, 150, 600][i % 4]!
      if (time < FROM) time += ROUND_TRIP
      place(time)
      line.pointAt(arc, start)
      line.tangentAt(arc, side)
      const off = [0, 90, -160][i % 3]!
      start.x += -side.z * off
      start.z += side.x * off
      start.y = sampleHeight(start.x, start.z) + 10
      const camera = make()
      camera.begin(pose.nearest(start), start, false, cam)
      if (lineClearance(start, camera.target) < 0) blocked++
      let t = 0
      for (; t < 20 && (camera.entering || t < 8); t += step) {
        time += step
        place(time)
        const entering = camera.entering
        camera.update(step, cam)
        const gap = cam.y - sampleHeight(cam.x, cam.z)
        if (entering && gap < lowIn) {
          lowIn = gap
          worst = `point ${i} at arc ${Math.round(arc)} after ${t.toFixed(2)} s`
        }
        if (!entering) lowRest = Math.min(lowRest, gap)
      }
      longest = Math.max(longest, t)
      glidePushes += camera.glidePushes
      chasePushes += camera.chasePushes
      largestPush = Math.max(largestPush, camera.largestPush)
    })
    check(
      `${name}: from 10 m over the ground at ${arcs.length} points, never under the terrain plus ${least} m`,
      lowIn >= least && lowRest >= least,
      `least ${lowIn.toFixed(1)} m on the way in (${worst}), ${lowRest.toFixed(1)} m once there, ` +
        `${blocked} starts with the straight line to the train through the ground, frames pushed up ${glidePushes} on the glide and ${chasePushes} after (largest ${largestPush.toFixed(2)} m), longest run ${longest.toFixed(1)} s`,
    )
    check(`${name}: once there, at least ${restFloor} m over the terrain`, lowRest >= restFloor - 0.01, `least ${lowRest.toFixed(1)} m`)
  }

  {
    const chase = new Chase(pose, ground, glide)
    place(FROM)
    pose.behind(0, 60, start)
    chase.begin(0, start, true, cam)
    let low = Infinity
    let at = 0
    let steps = 0
    for (let time = FROM; time < UNTIL; time += step) {
      place(time)
      chase.update(step, cam)
      const gap = cam.y - sampleHeight(cam.x, cam.z)
      if (gap < low) {
        low = gap
        at = time
      }
      steps++
    }
    check(
      `train camera: over a whole cycle at 60 Hz, never under the terrain plus ${least} m`,
      low >= least,
      `${steps} steps, least ${low.toFixed(1)} m at ${at.toFixed(0)} s, ${chase.chasePushes} frames pushed up, largest ${chase.largestPush.toFixed(2)} m`,
    )
  }
}

{
  // The returning start: Follow snaps beside the train the preset places, and holds it at a steady distance as it runs and stops.
  const preset = flightPreset(START_PRESET)
  const ground = new Ground(sampleHeight, (x, z) => data.forest.coverage(x, z))
  const follow = new Follow(pose, ground, new Glide(ground))
  const at = flightStart(preset, sampleHeight)
  const eye = new Vector3(at.x, at.y, at.z)
  const aim = new Vector3()
  let time = timeAtArc(table, preset.train!.arc, preset.train!.direction)
  place(time)
  const unit = pose.nearest(eye)
  follow.begin(unit, eye, true, eye)
  const first = eye.distanceTo(follow.aim(aim))
  let near = Infinity
  let far = 0
  let low = Infinity
  const step = 1 / 60
  for (let t = 0; t < 180; t += step) {
    time += step
    place(time)
    follow.update(step, eye)
    const d = eye.distanceTo(follow.aim(aim))
    near = Math.min(near, d)
    far = Math.max(far, d)
    low = Math.min(low, eye.y - sampleHeight(eye.x, eye.z))
  }
  check('follow start: the preset train is followed, snapped about 40 m from its middle car, and kept 25 to 70 m away for 3 minutes',
    unit === 0 && Math.abs(first - 40) < 12 && near >= 25 && far <= 70 && low >= FOLLOW_FLOOR - 0.01,
    `unit ${unit}, ${first.toFixed(1)} m at the start, ${near.toFixed(1)} to ${far.toFixed(1)} m, lowest ${low.toFixed(1)} m over the ground`)
}

{
  const centre = toWorld(WORLD_PRESETS.brusio!.lat, WORLD_PRESETS.brusio!.lon)
  const introGround = new Ground(sampleHeight, (x, z) => data.forest.coverage(x, z))
  const path = new IntroPath(frame, table, introGround, { x: centre.x, z: centre.z })
  const shot = { position: new Vector3(), target: new Vector3() }
  const cams = [
    { name: '16:9', camera: new PerspectiveCamera(60, 16 / 9, 2, 60000) },
    // A phone upright: the cameras widen the vertical angle until 60 degrees fit across.
    { name: 'phone upright', camera: new PerspectiveCamera(85, 412 / 839, 2, 60000) },
  ]
  const previous = new Vector3()
  const before = new Vector3()
  const car = new Vector3()
  const ndc = new Vector3()
  const dt = 1 / 60
  let least = Infinity
  let leastAt = 0
  let fastest = 0
  let hardest = 0
  let hidden = 0
  let outside = 0
  let bothEnds = 0
  let frames = 0
  let lastSpeed = 0
  const endCars = [0, CARS.length - 1]
  const outAt = new Set<string>()
  const trainPos: TrainPosition = newPosition()
  for (let t = 0; t <= INTRO_SECONDS + 1e-6; t += dt) {
    path.pose(t, shot)
    const p = shot.position
    const gap = p.y - sampleHeight(p.x, p.z)
    if (gap < least) {
      least = gap
      leastAt = t
    }
    if (frames >= 1) {
      lastSpeed = p.distanceTo(previous) / dt
      fastest = Math.max(fastest, lastSpeed)
    }
    if (frames >= 2) {
      const a = Math.hypot(p.x - 2 * previous.x + before.x, p.y - 2 * previous.y + before.y, p.z - 2 * previous.z + before.z) / (dt * dt)
      hardest = Math.max(hardest, a)
    }
    before.copy(previous)
    previous.copy(p)
    trainAt(table, 0, path.startTime + t, trainPos)
    let ends = 0
    for (const { camera } of cams) {
      camera.position.copy(p)
      camera.lookAt(shot.target)
      camera.updateMatrixWorld()
      const middle = CARS.length >> 1
      frame.point(trainPos.middle + (trainPos.facing * (CARS[middle]!.front + CARS[middle]!.rear)) / 2, 1, car)
      car.y += 2
      ndc.copy(car).project(camera)
      if (Math.abs(ndc.x) > 0.95 || Math.abs(ndc.y) > 0.95 || ndc.z > 1) {
        outside++
        outAt.add(`${cams.find((c) => c.camera === camera)!.name} ${t.toFixed(0)} s`)
      }
      if (!sees(p, car)) hidden++
      if (camera === cams[0]!.camera) {
        for (const c of endCars) {
          frame.point(trainPos.middle + (trainPos.facing * (CARS[c]!.front + CARS[c]!.rear)) / 2, 1, car)
          ndc.copy(car).project(camera)
          if (Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1) ends++
        }
      }
    }
    if (ends === 2) bothEnds++
    frames++
  }
  check(`first flight: ${INTRO_SECONDS} s, within the 20 to 30 s asked for`, INTRO_SECONDS >= 20 && INTRO_SECONDS <= 30)
  check(`first flight: at 60 Hz never under ${INTRO_CLEAR} m over the terrain`, least >= INTRO_CLEAR, `least ${least.toFixed(1)} m at ${leastAt.toFixed(1)} s`)
  check('first flight: smooth, under 30 m/s and 25 m/s2 on every frame', fastest < 30 && hardest < 25, `fastest ${fastest.toFixed(1)} m/s, hardest ${hardest.toFixed(1)} m/s2`)
  check('first flight: comes to rest where the player takes over', lastSpeed < 1, `${lastSpeed.toFixed(2)} m/s on the last frame`)
  check('first flight: the middle car always in the picture, at 16:9 and upright', outside === 0, `${outside} frames out of ${frames * cams.length}${outAt.size ? `: ${[...outAt].join(', ')}` : ''}`)
  check('first flight: the ground never hides the middle car', hidden === 0, `${hidden} frames hidden`)
  check('first flight: both ends of the train in the 16:9 picture most of the time', bothEnds / frames > 0.6, `${((bothEnds / frames) * 100).toFixed(0)} % of frames`)
  const startArc = path.middleAt(0)
  const endArc = path.middleAt(INTRO_SECONDS)
  const frontReach = endArc + Math.max(...CARS.map((c) => (c.front + c.rear) / 2))
  check('first flight: the train starts on the viaduct and its front passes under it', startArc > 54_900 && startArc < 54_990 && frontReach > 55_235, `middle ${startArc.toFixed(0)} to ${endArc.toFixed(0)}, front reaches ${frontReach.toFixed(0)}`)
}

// Getting off a train ride: close beside the car, over the ground and outside
// every train; from a tunnel, just outside the nearer mouth.
{
  const tunnels = new TunnelWatch(pose, line)
  const exit = new TrainExit(pose, tunnels, sampleHeight)
  const inBridge = (arc: number) => line.bridges.some((b) => arc > arcOfChainage(line, b.start) && arc < arcOfChainage(line, b.end))
  const p = new Vector3()
  const sill = new Vector3()
  const centre = new Vector3()
  const step = new Vector3()
  let cases = 0
  let farthest = 0
  let lowest = Infinity
  let inTrain = 0
  let throughCar = 0
  let bridges = 0
  let tunnelCases = 0
  let portalFarthest = 0
  let portalLowest = Infinity
  for (let time = FROM; time < UNTIL; time += 15) {
    place(time)
    const pos = stand.positions[0]!
    for (let car = 0; car < CARS.length; car++) {
      const layout = CARS[car]!
      const arc = pos.middle + (pos.facing * (layout.front + layout.rear)) / 2
      for (const side of [1, -1]) {
        exit.begin(0, car, side, rideEye(0, car, side, new Vector3()))
        exit.point(p)
        const over = p.y - sampleHeight(p.x, p.z)
        if (insideTrain(pose, p, 1)) inTrain++
        if (exit.portal) {
          tunnelCases++
          frame.point(tunnels.outside(arc, 0), pos.direction, centre)
          portalFarthest = Math.max(portalFarthest, p.distanceTo(centre))
          portalLowest = Math.min(portalLowest, over)
          continue
        }
        cases++
        if (inBridge(arc)) bridges++
        pose.carCentre(0, car, centre)
        farthest = Math.max(farthest, p.distanceTo(centre))
        lowest = Math.min(lowest, over)
        // The ease out runs straight from 5 m outside the window it gets off by.
        exit.start(sill)
        for (let k = 0; k <= 20; k++) {
          if (insideTrain(pose, step.lerpVectors(sill, p, k / 20), 0.3)) {
            throughCar++
            break
          }
        }
      }
    }
  }
  check('ride exit: open track and bridges, within 30 m of the ridden car', cases > 0 && farthest <= 30, `${cases} exits, ${bridges} on bridges, farthest ${farthest.toFixed(1)} m`)
  check('ride exit: on bridges too', bridges > 0, `${bridges}`)
  check(`ride exit: at least ${EXIT_CLEAR - 0.5} m over the terrain`, lowest >= EXIT_CLEAR - 0.5, `lowest ${lowest.toFixed(1)} m`)
  check('ride exit: never in a train, the ridden one or one passing', inTrain === 0, `${inTrain} exits`)
  check('ride exit: the ease out never crosses a car', throughCar === 0, `${throughCar} exits`)
  check('ride exit: in a tunnel, out of the nearer mouth, within 30 m of it and over the ground', tunnelCases > 0 && portalFarthest <= 30 && portalLowest >= EXIT_CLEAR - 0.5, `${tunnelCases} exits, farthest ${portalFarthest.toFixed(1)} m from the mouth, lowest ${portalLowest.toFixed(1)} m`)
}


// Getting off anywhere in any tunnel or gallery: a sound place outside the
// tube, near a mouth, and a sound view of it, whichever way the train runs.
{
  const tunnels = new TunnelWatch(pose, line)
  const exit = new TrainExit(pose, tunnels, sampleHeight)
  const p = new Vector3()
  const aim = new Vector3()
  const sill = new Vector3()
  const q = new Vector3()
  const spans = line.tunnels.map((s) => ({ name: s.name || `tunnel at ${s.start.toFixed(0)}`, start: s.start, end: s.end }))
  const galleries = (galleryData as { galleries: { start: number; end: number; name: string }[] }).galleries
  const places: { name: string; chainage: number }[] = []
  for (const s of spans) for (const f of [0.01, 0.25, 0.5, 0.75, 0.99]) places.push({ name: s.name, chainage: s.start + 1 + (s.end - s.start - 2) * f })
  for (const g of galleries) places.push({ name: g.name || `gallery at ${g.start.toFixed(0)}`, chainage: (g.start + g.end) / 2 })
  /** Least metres from `v` to the track inside the tunnel round `chainage`. */
  const fromBore = (v: Vector3, chainage: number): number => {
    const span = spans.find((s) => chainage > s.start && chainage < s.end)!
    let least = Infinity
    for (let s = span.start; s <= span.end; s += 1) least = Math.min(least, v.distanceTo(line.pointAtChainage(s, q)))
    return least
  }
  const pos = stand.positions[0]!
  const cars = UNIT_CARS[0]!
  let cases = 0
  const bad: string[] = []
  for (const place of places) {
    const arc = arcOfChainage(line, place.chainage)
    for (const direction of [1, -1] as const) {
      for (const car of [0, cars.length - 1]) {
        Object.assign(pos, { direction, facing: 1, speed: 15, active: true, stoppedAt: '' })
        pos.middle = arc - (cars[car]!.front + cars[car]!.rear) / 2
        for (let c = 0; c < cars.length; c++) {
          frame.point(pos.middle + cars[c]!.front, direction, front)
          frame.point(pos.middle + cars[c]!.rear, direction, rear)
          stand.carCentres.set([(front.x + rear.x) / 2, (front.y + rear.y) / 2, (front.z + rear.z) / 2], c * 3)
        }
        for (const side of [1, -1]) {
          cases++
          exit.begin(0, car, side, rideEye(0, car, side, new Vector3()))
          exit.point(p)
          exit.target(aim)
          exit.start(sill)
          const look = aim.clone().sub(p)
          const sound = [p, aim, sill].every((v) => Number.isFinite(v.x + v.y + v.z)) && look.length() > 1
          const clear = fromBore(p, place.chainage)
          if (!sound || !exit.portal || clear < 3 || p.y - sampleHeight(p.x, p.z) < EXIT_CLEAR - 0.5) {
            bad.push(`${place.name} at ${place.chainage.toFixed(0)}, direction ${direction}, car ${car}, side ${side}: ${p.toArray().map((x) => x.toFixed(1)).join(' ')}, ${clear.toFixed(1)} m from the bore`)
          }
        }
      }
    }
  }
  check('ride exit from every tunnel and gallery: a sound place outside the tube and a sound view', bad.length === 0, `${cases} exits${bad.length ? ', ' + bad.length + ' bad: ' + bad.slice(0, 4).join('; ') : ''}`)
}

// The flyer never takes a NaN into its position or speed.
{
  const flyer = new Flyer((x, z) => (x > 100 ? NaN : sampleHeight(x, z)), { half: 20000 })
  const controls = new FlightControls()
  flyer.teleport(0, 2000, 0, 0.3, 0)
  flyer.teleport(NaN, NaN, NaN, NaN, NaN)
  const afterTeleport = [flyer.position.x, flyer.position.y, flyer.position.z, flyer.speed, flyer.heading].every(Number.isFinite)
  flyer.teleport(90, 2000, 0, -Math.PI / 2, 0)
  let sound = true
  for (let i = 0; i < 120; i++) {
    flyer.update(1 / 60, controls)
    sound &&= [flyer.position.x, flyer.position.y, flyer.position.z, flyer.speed, flyer.velocity.length()].every(Number.isFinite)
  }
  check('flyer: a NaN teleport or floor never reaches its position or speed', afterTeleport && sound, `after teleport ${afterTeleport}, flying into a NaN floor ${sound}`)
}

// Ride picks the car nearest the flyer, of any type, and seats the eye inside it.
{
  const beside = new Vector3()
  const matrix = new Matrix4()
  const local = new Vector3()
  const eye = new Vector3()
  const kinds = new Set<string>()
  let cases = 0
  let wrongCar = 0
  let outside = 0
  let inSeat = 0
  let detail = ''
  for (const kind of ['bernina-express', 'allegra-2-coaches'] as const) {
    const t = UNIT_CONSISTS.indexOf(kind)
    for (let time = FROM; time < UNTIL; time += 97) {
      place(time)
      if (!stand.positions[t]!.active) continue
      const cars = UNIT_CARS[t]!
      for (let c = 0; c < cars.length; c++) {
        for (const side of [-1, 1]) {
          pose.carMatrix(t, c, matrix)
          beside.set(side * (HALF_WIDTH + 6), 3, 0).applyMatrix4(matrix)
          // Another train on a passing loop can be nearer; the pick is only defined for this one.
          if (pose.nearest(beside) !== t) continue
          cases++
          const picked = pose.nearestCar(t, beside)
          if (picked !== c) {
            wrongCar++
            detail = `${kind} car ${c} picked ${picked}`
            continue
          }
          const plan = planOf(t, c)
          kinds.add(plan.variant)
          const seat = pickSeat(plan, side, 1)
          seatEye(plan, seat, eye).applyMatrix4(matrix)
          local.copy(eye).applyMatrix4(matrix.clone().invert())
          if (!insideCar(plan, local, 0) || Math.abs(local.x) > plan.wall - 0.1 || Math.abs(local.z) > plan.half - 0.3) outside++
          // Clear of every other seat: the eye is over its own cushion only.
          for (const other of plan.seats) {
            if (other === seat) continue
            const b = seatBox(other)
            if (local.x > b.x0 - 0.05 && local.x < b.x1 + 0.05 && local.z > b.z0 - 0.05 && local.z < b.z1 + 0.05 && local.y - plan.floor(local.z) < b.top + 0.05) inSeat++
          }
        }
      }
    }
  }
  check('ride: beside each car of a mixed train, Ride picks that car', cases > 50 && wrongCar === 0, `${cases} cases, ${wrongCar} wrong ${detail}`)
  check('ride: every kind of car is ridden: Allegra end and middle, coach, panorama first and second', kinds.size === 5, [...kinds].join(', '))
  check('ride: the seated eye is inside the picked car and clear of every other seat', outside === 0 && inSeat === 0, `${outside} outside, ${inSeat} inside another seat`)
}

// The interior is drawn only with the eye inside the ridden car: never from the
// boarding point outside the window or where the ride lets the eye off.
{
  const interiors = new TrainInteriors()
  const hiddenAtStart = interiors.scene.children.filter((c) => c.type === 'Group').every((g) => !g.visible)
  interiors.show(0, 'coach')
  const shown = interiors.plan(0) !== null
  interiors.show(0, null)
  const hiddenAgain = interiors.plan(0) === null
  interiors.dispose()
  let wrong = 0
  let cases = 0
  const eye = new Vector3()
  for (const variant of VARIANTS) {
    const plan = carPlan(variant)
    for (const side of [-1, 1]) {
      seatEye(plan, pickSeat(plan, side, 1), eye)
      cases++
      if (!insideCar(plan, eye)) wrong++
      const outside = new Vector3((Math.abs(eye.x) + 5) * side, eye.y + 0.3, eye.z)
      const off = new Vector3((HALF_WIDTH + 7) * side, eye.y + 2.5, eye.z)
      if (insideCar(plan, outside) || insideCar(plan, off)) wrong++
    }
  }
  check('interior: slots start hidden, show while riding and hide again', hiddenAtStart && shown && hiddenAgain)
  check('interior: drawn for the seated eye, not from the boarding or getting-off points', wrong === 0, `${cases} seats, ${wrong} wrong`)
}

// Each car's walkable floor is one piece, from gangway to gangway (or cab), on a 2.5 cm grid.
for (const variant of VARIANTS) {
  const plan = carPlan(variant)
  const step = 0.025
  const nx = Math.ceil(2.4 / step)
  const nz = Math.ceil(((plan.half + 0.35) * 2) / step)
  const at = (i: number, j: number) => [-1.2 + i * step, -(plan.half + 0.35) + j * step] as const
  const seen = new Uint8Array(nx * nz)
  let regions = 0
  let reach = [Infinity, -Infinity]
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nz; j++) {
      const [x, z] = at(i, j)
      if (seen[i * nz + j] || !insideWalk(plan, x, z)) continue
      regions++
      const stack = [i * nz + j]
      seen[i * nz + j] = 1
      while (stack.length > 0) {
        const k = stack.pop()!
        const a = Math.floor(k / nz)
        const b = k % nz
        reach = [Math.min(reach[0]!, at(a, b)[1]), Math.max(reach[1]!, at(a, b)[1])]
        for (const [c, d] of [[a + 1, b], [a - 1, b], [a, b + 1], [a, b - 1]] as const) {
          if (c < 0 || d < 0 || c >= nx || d >= nz || seen[c * nz + d]) continue
          const [x2, z2] = at(c, d)
          if (!insideWalk(plan, x2, z2)) continue
          seen[c * nz + d] = 1
          stack.push(c * nz + d)
        }
      }
    }
  }
  const [rear, front] = plan.ends
  const ends = (rear.cab ? reach[0]! < rear.wall + 0.5 : reach[0]! < -plan.half) && (front.cab ? reach[1]! > front.wall - 0.5 : reach[1]! > plan.half)
  check(`walk ${variant}: the walkable floor is one piece from end to end`, regions === 1 && ends, `${regions} pieces, z ${reach[0]!.toFixed(2)} to ${reach[1]!.toFixed(2)}, rear wall ${rear.wall.toFixed(2)}`)
}

// Walking: a long random walk through the whole train while it runs, never
// leaving the walkable floor, crossing only open gangways.
{
  const walker = new TrainWalker(pose)
  const matrix = new Matrix4()
  const local = new Vector3()
  const eye = new Vector3()
  const turned = { yaw: 0 }
  let seed = 7
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const grow = (b: Box, by: number): Box => ({ x0: b.x0 - by, x1: b.x1 + by, z0: b.z0 - by, z1: b.z1 + by, top: b.top })
  const blocks = (plan: CarPlan): Box[] => [...plan.seats.map((s) => grow(seatBox(s), SEAT_CLEAR - 0.02)), ...[...plan.tables, ...plan.obstacles].map((b) => grow(b, WALK_CLEAR - 0.02))]
  // A walker who keeps walking one way and turns back at a shut end, with a little sideways wander.
  for (const [kind, start, group] of [['bernina-express', 1, [0, 1, 2]], ['bernina-express', 4, [3, 4, 5, 6]], ['allegra-2-coaches', 3, [3, 4]]] as const) {
    const t = UNIT_CONSISTS.indexOf(kind)
    const cars = UNIT_CARS[t]!
    let time = FROM
    place(time)
    while (!stand.positions[t]!.active || stand.positions[t]!.speed < 5) {
      time += 5
      place(time)
    }
    const startPlan = planOf(t, start)
    walker.begin(t, start, startPlan.walk[0]!.x0, startPlan.walk[0]!.z0 + 0.3)
    let yaw = 0
    let still = 0
    let steps = 0
    let offWalk = 0
    let intoThings = 0
    let outsideCar = 0
    let closedCrossings = 0
    let curved = 0
    const visited = new Set<number>()
    const dt = 1 / 30
    for (let k = 0; k < 30 * 60 * 12; k++) {
      const right = Math.sin(k * 0.013) * 0.15 + (random() - 0.5) * 0.1
      time += dt
      place(time)
      const before = walker.car
      const moved = walker.step(1, right, yaw, dt, turned)
      if (walker.car !== before) {
        yaw = turned.yaw
        if (!gangwayOpen(cars, Math.min(before, walker.car), CAR_MODELS)) closedCrossings++
      }
      still = moved < 0.2 * dt ? still + dt : 0
      if (still > 1.5) {
        yaw += Math.PI
        still = 0
      }
      visited.add(walker.car)
      steps++
      const plan = walker.plan
      const w = walker.walk
      if (!insideWalk(plan, w.x, w.z)) offWalk++
      for (const b of blocks(plan)) {
        if (w.x > b.x0 && w.x < b.x1 && w.z > b.z0 && w.z < b.z1) intoThings++
      }
      // The eye in the world, back in the car it is in, with the train where it is now.
      pose.carMatrix(t, walker.car, matrix)
      w.eye(eye, 1).applyMatrix4(matrix)
      local.copy(eye).applyMatrix4(matrix.invert())
      if (!insideCar(plan, local, 0)) outsideCar++
      if (Math.abs(pose.curvature(t, walker.car)) > 1 / 300) curved++
    }
    const name = `walk ${kind} from car ${start}`
    check(`${name}: ${steps} steps, the eye stays on the walkable floor, clear of seats, tables and cabinets`, offWalk === 0 && intoThings === 0, `${offWalk} off the floor, ${intoThings} into something`)
    check(`${name}: stays inside the car while the train runs curves`, outsideCar === 0 && curved > 100, `${outsideCar} outside, ${curved} steps on curves`)
    check(`${name}: reaches every car behind open gangways (${group.join(', ')}) and no other`, closedCrossings === 0 && [...visited].sort().join() === [...group].join(), `visited cars ${[...visited].sort().join(', ')}`)
  }
  // The Allegra's turned end car has its cab against the first trailing car: no way through.
  for (const kind of ['bernina-express', 'allegra-coach'] as const) {
    const cars = UNIT_CARS[UNIT_CONSISTS.indexOf(kind)]!
    check(`walk ${kind}: gangways open inside the Allegra, shut at its cab, open between trailing coaches`,
      gangwayOpen(cars, 0, CAR_MODELS) && gangwayOpen(cars, 1, CAR_MODELS) && !gangwayOpen(cars, 2, CAR_MODELS) && (cars.length < 5 || gangwayOpen(cars, 3, CAR_MODELS)))
  }
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall camera checks passed')
