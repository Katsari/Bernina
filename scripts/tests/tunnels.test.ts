// Run with `npm run test:track`. The WebGPU engine's tunnel plans, tubes, light and tube cut on the real world data.
import { readFileSync } from 'node:fs'
import { Vector3, Vector4 } from 'three'
import { openWorld, streamRest } from '../../app/engine/world-data'
import { sampleHeight } from '../../app/engine/terrain/heightfield'
import { portalFaces } from '../../app/engine/track/portal-faces'
import { portalOpening } from '../../app/engine/systems/track/portal'
import { CONTACT_HEIGHT } from '../../app/engine/systems/track/catenary'
import { HALF_WIDTH, PANTOGRAPH_BASE, ROOF_TOP } from '../../app/engine/train/cars'
import { buildTube, PROFILE_POINTS, tubeProfile } from '../../app/engine/systems/track/tube'
import { TUBE_SURFACE } from '../../app/engine/materials/nodes/track-surfaces'
import { MAX_EXPOSURE_GAIN, RiderLight } from '../../app/engine/track/rider-light'
import { insideTubeCut, layTubeCut, TUBE_CUT_POINTS, TUBE_CUT_RUNS } from '../../app/engine/track/tube-cut'
import { CROWN, daylightAt, planTunnels, sideAt, TUBE, tubeAt, type TubeHit } from '../../app/engine/track/tunnel-plan'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const focus = { x: 2076, z: -1904 }
const data = await openWorld(fetchBytes, focus)
await streamRest(fetchBytes, data, focus)
const { line, field } = data
const faces = portalFaces(line, field)
const plans = planTunnels(line, faces, sampleHeight)
check('a tube plan for every tunnel of the line', plans.length === line.tunnels.length && plans.length > 0, `${plans.length} of ${line.tunnels.length}`)

const p = new Vector3()
const t = new Vector3()
const side = new Vector3()
const WALLS = new Set<number>([TUBE_SURFACE.rock, TUBE_SURFACE.masonry, TUBE_SURFACE.concrete, TUBE_SURFACE.opening])
// Metres. The body is 2.65 m wide; a car's middle or end leaves the curve by
// up to half a metre on the 45 m curves, so the walls keep 0.5 m more.
const BODY_CLEAR = HALF_WIDTH + 0.5
const BODY_TOP = ROOF_TOP + 0.2 + 0.3
let triangles = 0
let worstGap = Infinity
let worstHug = 0
let lowCrown = 0
let rings = 0
for (const plan of plans) {
  const span = line.tunnels[plan.index]!
  const tube = buildTube(line, plan, () => false)
  const count = tube.indices.length / 3
  triangles += count
  const from = faces[2 * plan.index]!.chainage
  const to = faces[2 * plan.index + 1]!.chainage
  check(`${span.name || 'tunnel ' + plan.index}: tube built from portal face to face`, count > 100 && Math.abs(plan.start - from) < 0.01 && Math.abs(plan.end - to) < 0.01 && to - from > 0.7 * (span.end - span.start), `${count} triangles, ${(plan.end - plan.start).toFixed(0)} m of ${(span.end - span.start).toFixed(0)} m mapped`)

  let intrude = 0
  let stray = 0
  for (let i = 0; i < tube.positions.length / 3; i++) {
    const kind = Math.round(tube.tunnel[i * 4 + 1]!)
    const s = tube.tunnel[i * 4 + 2]!
    line.pointAtChainage(s, p)
    sideAt(line, s, t, side)
    const x = tube.positions[i * 3]! + tube.origin.x - p.x
    const y = tube.positions[i * 3 + 1]! + tube.origin.y - p.y
    const z = tube.positions[i * 3 + 2]! + tube.origin.z - p.z
    const u = x * side.x + z * side.z
    if (WALLS.has(kind)) {
      worstHug = Math.max(worstHug, Math.abs(u) - TUBE.halfWidth)
      if (Math.abs(u) > TUBE.halfWidth + 0.45 || y < TUBE.floor - 0.05 || y > CROWN + 0.45) stray++
      if (y > 0 && y < BODY_TOP && Math.abs(u) < BODY_CLEAR) intrude++
      if (y >= BODY_TOP && y < PANTOGRAPH_BASE + 0.2 + 1.9 && Math.abs(u) < 1.0) intrude++
      if (y > 0 && y < BODY_TOP) worstGap = Math.min(worstGap, Math.abs(u) - HALF_WIDTH)
    } else if (kind === TUBE_SURFACE.walkway || kind === TUBE_SURFACE.bed) {
      if (y > TUBE.ballastTop + 0.01) intrude++
    } else if (kind === TUBE_SURFACE.steel && Math.abs(u) < 0.6) {
      // Brackets and wire sit at or above the contact wire.
      if (y < CONTACT_HEIGHT - 0.02) intrude++
    }
  }
  check(`${span.name || 'tunnel ' + plan.index}: walls hug the track`, stray === 0, `${stray} vertices off the profile`)
  check(`${span.name || 'tunnel ' + plan.index}: nothing in the car or pantograph envelope`, intrude === 0, `${intrude} vertices inside`)

  for (let s = plan.start + 1; s < plan.end - 1; s += 2) {
    line.pointAtChainage(s, p)
    rings++
    if (sampleHeight(p.x, p.z) < p.y + CROWN) lowCrown++
  }
}
check('the walls stay clear of a car body', worstGap > 0.5, `closest ${worstGap.toFixed(2)} m past the body side`)
console.log(`     ${triangles} triangles for all ${plans.length} tubes; widest rock ${worstHug.toFixed(2)} m past the profile`)
console.log(`     crown above the ground at ${lowCrown} of ${rings} rings (${((100 * lowCrown) / rings).toFixed(1)} %): there the outer shell shows`)

// The portal opening sits inside the tube, so the tube's first ring hides behind the wall.
{
  const hole = portalOpening()
  const tube = tubeProfile(0)
  let outside = 0
  for (let i = 0; i < PROFILE_POINTS; i++) {
    const ro = Math.hypot(hole[i * 2]!, hole[i * 2 + 1]! - 1.8)
    const rt = Math.hypot(tube[i * 2]!, tube[i * 2 + 1]! - 1.8)
    if (ro >= rt) outside++
  }
  check('the portal opening is inside the tube', outside === 0, `${outside} points outside`)
}

// Light: bright at a mouth, dark deep in rock, and smooth in between.
for (const plan of plans) {
  const name = line.tunnels[plan.index]!.name || `tunnel ${plan.index}`
  const mouth = daylightAt(plan, plan.start + 1)
  let deepest = 1
  let steepest = 0
  let previous = daylightAt(plan, plan.start)
  for (let s = plan.start + 0.5; s <= plan.end; s += 0.5) {
    const d = daylightAt(plan, s)
    deepest = Math.min(deepest, d)
    steepest = Math.max(steepest, Math.abs(d - previous))
    previous = d
  }
  const long = plan.end - plan.start > 80 && plan.galleries.length === 0
  check(`${name}: light at the mouth over deep inside, smooth`, mouth > 0.85 && mouth > deepest && steepest < 0.06 && (!long || deepest < 0.05), `mouth ${mouth.toFixed(2)}, deepest ${deepest.toFixed(3)}, largest step per 0.5 m ${steepest.toFixed(3)}`)
}

// A rider through the longest tunnel at 30 km/h: the level and exposure move smoothly and stay in range.
{
  const plan = plans.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a))
  const rider = new RiderLight()
  const dt = 1 / 60
  let stepLevel = 0
  let stepExposure = 0
  let lowest = 1
  let highestExposure = 1
  let found = 0
  let lastLevel = 1
  let lastExposure = 1
  const eye = new Vector3()
  for (let s = plan.start - 40; s < plan.end + 60; s += 8.3 * dt) {
    line.pointAtChainage(s, eye)
    eye.y += 2.2
    const target = rider.sample(plans, eye.x, eye.y, eye.z)
    if (rider.inside) found++
    rider.update(dt, target)
    stepLevel = Math.max(stepLevel, Math.abs(rider.level - lastLevel))
    stepExposure = Math.max(stepExposure, Math.abs(rider.exposure - lastExposure))
    lowest = Math.min(lowest, rider.level)
    highestExposure = Math.max(highestExposure, rider.exposure)
    lastLevel = rider.level
    lastExposure = rider.exposure
  }
  check('the rider is found inside the tube along the whole tunnel', found > ((plan.end - plan.start) / 8.3) * 60 * 0.95, `${found} frames inside`)
  check('the rider light dims deep inside and changes smoothly', lowest < 0.1 && stepLevel < 0.03, `lowest ${lowest.toFixed(3)}, largest step ${stepLevel.toFixed(4)} per frame`)
  check('the eye adapts without a flash', highestExposure <= 1 + MAX_EXPOSURE_GAIN + 1e-6 && stepExposure < 0.02, `highest exposure ${highestExposure.toFixed(2)}, largest step ${stepExposure.toFixed(4)}`)
  check('the rider ends back in daylight', rider.level > 0.95, `level ${rider.level.toFixed(3)}`)
}

// Point queries: on the centreline inside, off to the side outside.
{
  const hit: TubeHit = { plan: plans[0]!, chainage: 0, u: 0, v: 0 }
  let missed = 0
  let false_ = 0
  for (const plan of plans) {
    const s = (plan.start + plan.end) / 2
    line.pointAtChainage(s, p)
    if (!tubeAt(plans, p.x, p.y + 2, p.z, hit) || hit.plan !== plan) missed++
    sideAt(line, s, t, side)
    if (tubeAt(plans, p.x + side.x * 8, p.y + 2, p.z + side.z * 8, hit)) false_++
    if (tubeAt(plans, p.x, p.y + 20, p.z, hit)) false_++
  }
  check('a point in each tube is found, points beside or above are not', missed === 0 && false_ === 0, `${missed} missed, ${false_} false`)
}

// The terrain is a heightfield, so near a mouth it passes through the tube;
// the terrain shader leaves out what lies inside the arch.
{
  const q = new Vector3()
  let inside = 0
  let kept = 0
  const where: string[] = []
  const cutPoints = Array.from({ length: TUBE_CUT_POINTS * TUBE_CUT_RUNS }, () => new Vector3())
  const cutSpheres = Array.from({ length: TUBE_CUT_RUNS }, () => new Vector4())
  for (const plan of plans) {
    layTubeCut(line, plan, cutPoints, cutSpheres)
    let keptHere = 0
    for (let s = plan.start; s <= plan.end; s += 0.5) {
      line.pointAtChainage(s, p)
      sideAt(line, s, t, side)
      for (let u = -TUBE.halfWidth + 0.1; u < TUBE.halfWidth; u += 0.4) {
        q.set(p.x + side.x * u, 0, p.z + side.z * u)
        q.y = sampleHeight(q.x, q.z)
        const v = q.y - p.y
        const over = Math.max(v - TUBE.springline, 0)
        if (v <= TUBE.floor + 0.1 || u * u + over * over >= (TUBE.halfWidth - 0.1) ** 2) continue
        inside++
        if (!insideTubeCut(q, cutPoints, cutSpheres)) keptHere++
      }
    }
    if (keptHere) where.push(`${line.tunnels[plan.index]!.name || 'tunnel ' + plan.index}: ${keptHere}`)
    kept += keptHere
  }
  layTubeCut(line, null, cutPoints, cutSpheres)
  check('terrain inside a tube is always within the cut the terrain leaves out', inside > 0 && kept === 0, `${inside} terrain points inside tubes, ${kept} kept${where.length ? ': ' + where.join(', ') : ''}`)
}

// Every avalanche gallery shows its open bays: on the valley side the ground
// stays under the sill from the pillars out, and that side is the lower one.
{
  const sill = 0.85
  const reach = [TUBE.halfWidth + 1, TUBE.halfWidth + 3, TUBE.halfWidth + 6]
  let galleries = 0
  const buried: string[] = []
  const wrongSide: string[] = []
  for (const plan of plans) {
    for (const g of plan.galleries) {
      galleries++
      const name = `${line.tunnels[plan.index]!.name || 'tunnel ' + plan.index} at ${g.start.toFixed(0)} m`
      let worst = -Infinity
      let valley = 0
      let hill = 0
      // The last metres at an end that runs on into rock rise into the hill's cover.
      for (let s = g.start + 10; s <= g.end - 10; s += 2) {
        line.pointAtChainage(s, p)
        sideAt(line, s, t, side)
        for (const u of reach) worst = Math.max(worst, sampleHeight(p.x + side.x * u * g.open, p.z + side.z * u * g.open) - p.y)
        valley += sampleHeight(p.x + side.x * 40 * g.open, p.z + side.z * 40 * g.open)
        hill += sampleHeight(p.x - side.x * 40 * g.open, p.z - side.z * 40 * g.open)
      }
      if (worst > sill) buried.push(`${name}: ${worst.toFixed(1)} m`)
      if (valley >= hill) wrongSide.push(name)
    }
  }
  check('every gallery\'s valley side is open: the ground stays under the sill from the pillars out', galleries >= 8 && buried.length === 0, `${galleries} galleries${buried.length ? ', buried: ' + buried.join(', ') : ''}`)
  check('every gallery opens toward the lower side', wrongSide.length === 0, wrongSide.join(', '))
}

if (failures > 0) {
  console.log(`${failures} failed`)
  process.exit(1)
}
console.log('all tunnel checks passed')
