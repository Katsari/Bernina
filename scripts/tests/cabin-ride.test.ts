// Run with `npm run test:cablecars`. Drives a cable car ride without a page: the
// cabins on the real ground, the ride camera and the cabin interior.
import { readFileSync } from 'node:fs'
import { type Material, Matrix4, type Mesh, PerspectiveCamera, Quaternion, Scene, Vector3, type WebGPURenderer } from 'three/webgpu'
import { cabinLayout, cabinParts, insideCabinWalk, RAIL_RADIUS, type CabinBox } from '../../app/engine/cablecars/cabin-layout'
import { CableFleet } from '../../app/engine/cablecars/fleet'
import { cycleSeconds, ROPE_TO_CABIN_FLOOR, type CabinState } from '../../app/engine/cablecars/layout'
import { buildCabinInterior } from '../../app/engine/cablecars/stand-in-interior'
import { standInCableModels } from '../../app/engine/cablecars/stand-in-models'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { TIERS } from '../../app/engine/render/settings'
import { CableCarsSystem } from '../../app/engine/systems/cablecars'
import { CABIN_EYE, CABIN_IN, CABIN_OUT, CabinRide, pickRide } from '../../app/engine/systems/cameras/cabin'
import { Glide, Ground } from '../../app/engine/systems/cameras/chase'
import { EXIT_CLEAR } from '../../app/engine/systems/cameras/exit'
import { EngineEvents } from '../../app/engine/systems/events'
import { GroundLayers } from '../../app/engine/systems/ground'
import { Streamer } from '../../app/engine/systems/streaming'
import type { FrameContext, SystemContext } from '../../app/engine/systems/system'
import { loadWorldData } from '../../app/engine/world-data'
import { coplanarOverlaps, sphereDirections, TriangleSoup } from './rays'
import { RIDE_RANGE_M as RIDE_RANGE } from '../../app/data/tips'

declare global {
  // The scripts build has no DOM types; `SystemContext.canvas` only needs the name here.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface HTMLCanvasElement {}
}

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
const terrain = (x: number, z: number) => data.field.sampleHeight(x, z)
const cars = new CableFleet(terrain)
const ground = new Ground(terrain, null)
const ride = new CabinRide(cars, new Glide(ground), terrain)
const camera = new PerspectiveCamera()
const DT = 0.05
const DEG = 180 / Math.PI

check('pick: a train alone in range', pickRide(100, Infinity, RIDE_RANGE) === 'train')
check('pick: a cabin alone in range', pickRide(Infinity, 120, RIDE_RANGE) === 'cable')
check('pick: the nearer of the two', pickRide(140, 90, RIDE_RANGE) === 'cable' && pickRide(60, 90, RIDE_RANGE) === 'train')
check('pick: nothing past the range', pickRide(160, RIDE_RANGE + 1, RIDE_RANGE) === null)

/** Clock seconds when cabin 0 of line `line` leaves the valley station. */
function departure(line: number): number {
  const spec = cars.plans[line]!.spec
  const cycle = cycleSeconds(spec)
  return cycle - spec.phase * cycle + cycle
}

const matrix = new Matrix4()
const inverse = new Matrix4()
const local = new Vector3()
const centre = new Vector3()
const pos = new Vector3()
const quat = new Quaternion()
const forward = new Vector3()
const motion: CabinState = { arc: 0, speed: 0, accel: 0 }

function bodyLocal(index: number, p: Vector3, out: Vector3): Vector3 {
  cars.cabinMatrix(index, matrix)
  return out.copy(p).applyMatrix4(inverse.copy(matrix).invert())
}

function step(dt: number, yaw = 0): boolean {
  cars.advance(dt)
  const alive = ride.update(dt, yaw, 0, pos, quat)
  camera.position.copy(pos)
  return alive
}

for (let line = 0; line < cars.plans.length; line++) {
  const plan = cars.plans[line]!
  const id = plan.data.id
  const index = line * 2
  const size = plan.spec.cabin

  // Mid span, running up.
  cars.time = departure(line) + plan.spec.rideSeconds * 0.3
  centre.set(0, -ROPE_TO_CABIN_FLOOR + size.height / 2, 0).applyMatrix4(cars.cabinMatrix(index, matrix))
  camera.position.copy(centre)
  const side = new Vector3(plan.rightX, 0, plan.rightZ)
  const near = centre.clone().addScaledVector(side, cars.cabinSide(index) * 100)
  const far = centre.clone().addScaledVector(side, cars.cabinSide(index) * (RIDE_RANGE + 60))
  const nearest = ride.nearestTo(near)
  check(`${id}: 100 m beside a cabin finds it`, nearest === index && Math.abs(ride.distance - 100) < 1, `cabin ${nearest}, ${ride.distance.toFixed(1)} m`)
  check(`${id}: 100 m away is in range`, pickRide(Infinity, ride.distance, RIDE_RANGE) === 'cable')
  ride.nearestTo(far)
  check(`${id}: ${RIDE_RANGE + 60} m away is out of range`, pickRide(Infinity, ride.distance, RIDE_RANGE) === null, `${ride.distance.toFixed(0)} m`)

  // Boarding from 100 m out: an ease to the window, then the cut inside.
  ride.begin(index, near, new Quaternion(), false)
  let t = 0
  let lowest = Infinity
  let worstJump = 0
  pos.copy(near)
  const last = new Vector3().copy(near)
  while (ride.phase === 'in' && t < 10) {
    step(DT)
    t += DT
    lowest = Math.min(lowest, pos.y - terrain(pos.x, pos.z))
    if (ride.phase === 'in') worstJump = Math.max(worstJump, pos.distanceTo(last))
    last.copy(pos)
  }
  check(`${id}: boarding takes ${CABIN_IN} s`, Math.abs(t - CABIN_IN) < 2 * DT, `${t.toFixed(2)} s`)
  check(`${id}: boarding stays over the ground`, lowest >= 1.9, `${lowest.toFixed(1)} m`)
  check(`${id}: boarding glides, no jumps`, worstJump < 8, `${worstJump.toFixed(2)} m a step`)
  check(`${id}: after boarding the eye is inside`, ride.contains(pos))

  // Riding: the eye stays put in the cabin while the cabin travels, and faces the way it runs.
  const start = new Vector3().copy(pos)
  const want = ride.eyeLocal(new Vector3())
  let worstEye = 0
  let worstFacing = 0
  let most = 0
  let outside = 0
  for (let k = 0; k < 60 / DT; k++) {
    step(DT)
    bodyLocal(index, pos, local)
    worstEye = Math.max(worstEye, local.distanceTo(want))
    forward.set(0, 0, -1).applyQuaternion(quat).transformDirection(inverse)
    cars.cabinMotion(index, motion)
    if (Math.abs(motion.speed) > 0.1) worstFacing = Math.max(worstFacing, Math.acos(Math.min(1, (forward.x * Math.sign(motion.speed)) / Math.hypot(forward.x, forward.z))))
    most = Math.max(most, Math.abs(cars.cabinSwing(index)))
    if (!ride.contains(pos)) outside++
  }
  check(`${id}: the eye rides with the cabin`, worstEye < 1e-3, `${(worstEye * 1000).toFixed(2)} mm off`)
  check(`${id}: the cabin carried it along the rope`, pos.distanceTo(start) > 200, `${pos.distanceTo(start).toFixed(0)} m in 60 s`)
  check(`${id}: the view faces the way the cabin runs`, worstFacing < 2 / DEG, `${(worstFacing * DEG).toFixed(2)} degrees`)
  check(`${id}: never outside the walls`, outside === 0, `${outside} steps`)
  check(`${id}: the body sways, gently`, most > 0.3 / DEG && most < 6 / DEG, `${(most * DEG).toFixed(2)} degrees at most`)

  // Look round: the whole circle, the eye does not move.
  step(DT, Math.PI)
  bodyLocal(index, pos, local)
  check(`${id}: looking back keeps the eye in place`, local.distanceTo(want) < 1e-3)

  // Getting off: an ease out beside the cabin, clear of it and of the ground.
  ride.leave()
  t = 0
  let alive = true
  worstJump = 0
  let first = true
  last.copy(pos)
  while (alive && t < 10) {
    alive = step(DT)
    t += DT
    if (!first) worstJump = Math.max(worstJump, pos.distanceTo(last))
    first = false
    last.copy(pos)
    if (!Number.isFinite(pos.x + pos.y + pos.z)) break
  }
  const clear = pos.y - terrain(pos.x, pos.z)
  ride.centre(centre)
  check(`${id}: getting off takes ${CABIN_OUT} s`, !alive && Math.abs(t - CABIN_OUT) < 2 * DT, `${t.toFixed(2)} s`)
  check(`${id}: it ends close beside the cabin, outside it`, !ride.contains(pos) && pos.distanceTo(centre) > size.width / 2 + 3 && pos.distanceTo(centre) <= 30, `${pos.distanceTo(centre).toFixed(1)} m from it`)
  check(`${id}: it ends over the ground`, clear >= EXIT_CLEAR - 0.5, `${clear.toFixed(1)} m`)
  check(`${id}: getting off glides, no jumps`, worstJump < 12, `${worstJump.toFixed(2)} m a step`)

  // Getting off anywhere on the line, the stations included.
  let farthest = 0
  let closest = Infinity
  let lowestOff = Infinity
  let inside = 0
  for (let f = 0; f <= 1; f += 0.05) {
    cars.time = departure(line) + plan.spec.rideSeconds * f
    ride.begin(index, near, new Quaternion(), true)
    step(DT)
    ride.leave()
    t = 0
    while (step(DT) && t < 10) t += DT
    ride.centre(centre)
    farthest = Math.max(farthest, pos.distanceTo(centre))
    closest = Math.min(closest, pos.distanceTo(centre))
    lowestOff = Math.min(lowestOff, pos.y - terrain(pos.x, pos.z))
    if (ride.contains(pos)) inside++
  }
  check(`${id}: from any point of the line, it ends within 30 m of the cabin, outside it and over the ground`, farthest <= 30 && closest > size.width / 2 + 3 && inside === 0 && lowestOff >= EXIT_CLEAR - 0.5, `${closest.toFixed(1)} to ${farthest.toFixed(1)} m from it, lowest ${lowestOff.toFixed(1)} m over the ground`)

  // Turning back at the top: the passenger walks to the other end, inside all the way.
  cars.time = departure(line) + plan.spec.rideSeconds - 4
  ride.begin(index, near, new Quaternion(), true)
  let walkedOut = 0
  const before = ride.facing
  for (let k = 0; k < 20 / DT; k++) {
    step(DT)
    if (!ride.contains(pos)) walkedOut++
  }
  check(`${id}: at the top it turns to face down`, before === 1 && ride.facing === -1, `${before} to ${ride.facing}`)
  check(`${id}: the walk stays inside`, walkedOut === 0, `${walkedOut} steps out`)
  bodyLocal(index, pos, local)
  check(`${id}: standing at eye height`, Math.abs(local.y - (-ROPE_TO_CABIN_FLOOR + CABIN_EYE)) < 1e-3)
}

{
  const models = standInCableModels()
  let worst = 0
  let nan = 0
  let tris = 0
  let built = 0
  for (const plan of cars.plans) {
    for (const side of [-1, 1] as const) {
      const { length, width, height } = plan.spec.cabin
      const interior = models.interior(plan.spec, side, 'ride')
      built++
      for (const geometry of [interior.solid, interior.glass]) {
        const p = geometry.getAttribute('position')
        tris += p.count / 3
        for (let i = 0; i < p.count; i++) {
          const x = p.getX(i)
          const y = p.getY(i) + ROPE_TO_CABIN_FLOOR
          const z = p.getZ(i)
          if (!Number.isFinite(x + y + z)) nan++
          worst = Math.max(worst, Math.abs(x) - length / 2, Math.abs(z) - width / 2, -y, y - height)
        }
      }
    }
  }
  check('interior: every vertex a number', nan === 0)
  check('interior: nothing pokes out of the body', worst <= 0.08, `${(worst * 100).toFixed(1)} cm past it`)
  check('interior: four cabins built, triangles reasonable', built === 4 && tris < 4 * 60_000, `${tris} triangles`)
  models.dispose()
}

// The cabin interior's parts: none inside another, no two faces fighting in one
// plane, no outside showing except through glass.
for (const plan of cars.plans) {
  for (const side of [-1, 1] as const) {
    const size = plan.spec.cabin
    const layout = cabinLayout(size, side)
    const id = `${plan.data.id} ${side > 0 ? 'right' : 'left'}`
    const parts = cabinParts(layout)
    const bad: string[] = []
    const cross = (a: CabinBox, b: CabinBox) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1 && a.z0 < b.z1 && b.z0 < a.z1
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) if (cross(parts[i]!, parts[j]!)) bad.push(`${parts[i]!.what} and ${parts[j]!.what}`)
    for (const rail of layout.rails) {
      for (const p of rail) {
        const r = RAIL_RADIUS
        const hit = parts.find((b) => b.what !== 'rail post' && p.x + r > b.x0 && p.x - r < b.x1 && p.y + r > b.y0 && p.y - r < b.y1 && p.z + r > b.z0 && p.z - r < b.z1)
        if (hit) {
          bad.push(`rail at ${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)} through the ${hit.what}`)
          break
        }
      }
    }
    check(`cabin ${id}: no part stands inside another, rails and poles clear of seats and desks`, bad.length === 0, bad.slice(0, 4).join('; '))

    const { solid, glass } = buildCabinInterior(size, side)
    const fights = coplanarOverlaps(solid)
    check(`cabin ${id}: no two faces share a plane (no streaky depth fighting)`, fights.length === 0, fights.slice(0, 4).join('; '))

    const soup = new TriangleSoup()
    soup.add(solid, 0)
    soup.add(glass, 1)
    const grid = soup.grid(0.2)
    const eyes: Vector3[] = []
    for (let x = -size.length / 2; x <= size.length / 2; x += 0.3) {
      for (let z = -size.width / 2; z <= size.width / 2; z += 0.3) if (insideCabinWalk(layout, x, z)) eyes.push(new Vector3(x, -ROPE_TO_CABIN_FLOOR + CABIN_EYE, z))
    }
    for (const seat of layout.seats) eyes.push(new Vector3(seat.x, -ROPE_TO_CABIN_FLOOR + seat.top + 0.72, seat.z))
    let leaks = 0
    for (const eye of eyes) for (const d of sphereDirections(400)) if (!grid.cast(eye.x, eye.y, eye.z, d[0], d[1], d[2])) leaks++
    check(`cabin ${id}: every ray out of the shell passes through glass`, leaks === 0, `${eyes.length} eyes, ${leaks} leaks`)
    solid.dispose()
    glass.dispose()
  }
}

// From outside, a near cabin shows its interior through see-through panes; far off it keeps the painted panes.
{
  const scene = new Scene()
  const context: SystemContext = {
    renderer: null as unknown as WebGPURenderer,
    precompile: async () => undefined,
    scene,
    camera: new PerspectiveCamera(60, 16 / 9, 2, 60_000),
    canvas: null as unknown as HTMLCanvasElement,
    uniforms: createFrameUniforms(),
    events: new EngineEvents(),
    data,
    streaming: new Streamer(),
    heightAt: terrain,
    floorAt: terrain,
    surfaceAt: terrain,
    covered: () => false,
    ground: new GroundLayers(terrain),
  }
  const system = new CableCarsSystem({ models: standInCableModels, hold: null })
  await system.init(context)
  const fleet = system.fleet!
  const view = new PerspectiveCamera(60, 16 / 9, 2, 60_000)
  const frame = (tier: 'high' | 'ultra'): FrameContext => ({ dt: 0, time: 0, now: 0, camera: view, settings: TIERS[tier] })
  const interiors = () => scene.getObjectByName('cablecars')!.children.filter((c) => c.name === 'cable-interior' && c.visible) as Mesh[]
  const panes = scene.getObjectByName('cable-cabin-glass') as Mesh
  const ropes = scene.getObjectByName('cable-ropes') as Mesh
  const at = fleet.cabinMiddle(0, new Vector3())
  view.position.copy(at).add(new Vector3(0, -3, 30))
  system.update(frame('high'))
  const near = interiors().length
  const perCabin = near > 0 ? interiors()[0]!.geometry.getAttribute('position').count / 3 : Infinity
  view.position.copy(at).add(new Vector3(0, -3, 600))
  system.update(frame('high'))
  const far = interiors().length
  view.position.copy(at).add(new Vector3(0, -3, 30))
  system.hideInterior(0)
  system.update(frame('high'))
  const ridden = interiors().length
  system.hideInterior(-1)
  system.update(frame('high'))
  check('outside: a near cabin shows its interior, a far one does not, a ridden one draws its own', near >= 1 && far === 0 && ridden === near - 1, `${near} near, ${far} far, ${ridden} while riding`)
  check('outside: panes drawn see-through in their own pass; interiors light, about 4000 triangles a cabin', panes.visible && (panes.material as Material).transparent && perCabin < 5000, `${perCabin.toFixed(0)} triangles a cabin`)
  check('outside: the ropes cast no shadow, the cabins and halls do', !ropes.castShadow && (scene.getObjectByName('cable-cabins') as Mesh).castShadow && (scene.getObjectByName('cable-stations') as Mesh).castShadow)
  const stats = system.stats()
  check('draw calls: halls, ropes, cabins and their panes, plus interiors near', Number(stats.cableDrawCalls) === 4 + near, `${stats.cableDrawCalls}, ${stats.cableTriangles} triangles`)
  const moved = fleet.cabinMiddle(0, new Vector3())
  context.events.emit('groundChanged', { x0: at.x - 10, z0: at.z - 10, x1: at.x + 10, z1: at.z + 10 })
  check('a change of the ground under a line leaves it unsettled until it is planned again', !system.settled())
  system.tick({ ...frame('high'), now: performance.now() + 1000 })
  check('planned again, it waits for the next tick to build its meshes', !system.settled())
  system.tick({ ...frame('high'), now: performance.now() + 1200 })
  check('and built, it settles with the cabin where it was', system.settled() && fleet.cabinMiddle(0, new Vector3()).distanceTo(moved) < 0.5)
  system.dispose()
}

// Walking in the cabin: W A S D moves the eye about the floor, never through a
// rail, desk, seat or pole; Space sits in the nearest seat; walking gets up again.
{
  const line = 0
  const index = line * 2
  const plan = cars.plans[line]!
  cars.time = departure(line) + plan.spec.rideSeconds * 0.4
  ride.begin(index, pos, quat, true)
  step(0)
  const layout = ride.layout
  const parts = cabinParts(layout)
  let off = 0
  let into = 0
  let travelled = 0
  const seen = new Set<string>()
  let yaw = 0
  const eye = new Vector3()
  for (let k = 0; k < 2400; k++) {
    // Wander: a slow turn, with the keys held in turn.
    if (k % 120 === 0) yaw += 1.3
    const [f, r] = [[1, 0], [1, 0.4], [-0.6, 1], [0.3, -1]][Math.floor(k / 300) % 4]!
    travelled += ride.walk(f, r, yaw, DT)
    step(DT, yaw)
    ride.eyeLocal(eye)
    const y = eye.y + ROPE_TO_CABIN_FLOOR
    if (!insideCabinWalk(layout, eye.x, eye.z)) off++
    if (parts.some((b) => eye.x > b.x0 && eye.x < b.x1 && eye.z > b.z0 && eye.z < b.z1 && y > b.y0)) into++
    seen.add(`${Math.round(eye.x)},${Math.round(eye.z)}`)
  }
  check('cabin walk: W A S D gets up from the window and walks the floor', ride.stance === 'walk' && travelled > 20 && seen.size >= 6, `${travelled.toFixed(1)} m over ${seen.size} square metres`)
  check('cabin walk: the eye stays inside the rails, clear of desks, seats and poles', off === 0 && into === 0, `${off} steps off the floor, ${into} into a part`)
  ride.sit()
  ride.eyeLocal(eye)
  const seat = layout.seats[ride.seat]
  const seated = ride.stance === 'seat' && !!seat && Math.hypot(eye.x - seat.x, eye.z - seat.z) < 0.2 && eye.y + ROPE_TO_CABIN_FLOOR < 1.3
  ride.walk(0.1, 0, yaw, DT)
  const stillSeated = ride.stance === 'seat'
  ride.walk(1, 0, yaw, DT)
  check('cabin walk: sitting takes the nearest seat at seat height; a push on the stick gets up again', seated && stillSeated && ride.stance === 'walk', `stance ${ride.stance}`)
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`}`)
if (failures > 0) process.exit(1)
