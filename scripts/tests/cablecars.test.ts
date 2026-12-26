// Run with `npm run test:cablecars`.
import { readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { toWorld } from '../../app/engine/geo'
import { CableFleet } from '../../app/engine/cablecars/fleet'
import {
  ACCEL,
  CABLE_LINES,
  CABLE_SPECS,
  cabinAt,
  clearanceAt,
  cycleSeconds,
  ROPE_TO_CABIN_FLOOR,
  ropeY,
  uAtArc,
  type CabinState,
  type LinePlan,
} from '../../app/engine/cablecars/layout'
import { clearStationParts, lineFrame, ropeSegments } from '../../app/engine/cablecars/stations'
import { FOOTING, legSpread } from '../../app/engine/cablecars/stand-in-meshes'
import { standInCableModels } from '../../app/engine/cablecars/stand-in-models'
import { CABLE_BONE_ATTRIBUTE, CABLE_FINISH_ATTRIBUTE, CABLE_GLASS_ATTRIBUTE, CABLE_PART_ATTRIBUTE, PART } from '../../app/engine/cablecars/surfaces'
import { humGain } from '../../app/engine/cablecars/sound'
import { loadWorldData } from '../../app/engine/world-data'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

/** OSM node coordinates (way 29389746 and 29389767), copied from the Overpass response. */
const OSM_NODES: Record<string, [number, number][]> = {
  diavolezza: [
    [46.4409867, 9.9834511], [46.4373792, 9.9811716], [46.4323665, 9.978015],
    [46.4237316, 9.9725666], [46.4166342, 9.9680899], [46.4123945, 9.9654146],
  ],
  lagalb: [[46.4367735, 9.9947717], [46.4337229, 10.0068892], [46.432085, 10.0133716], [46.4299355, 10.0219158]],
}
/** Sourced top station heights, metres above sea (skiresort.info). */
const TOP_SOURCE: Record<string, number> = { diavolezza: 2978, lagalb: 2893 }
const ON_GROUND = 1
const OSM_MATCH = 3

const data = await loadWorldData(fetchBytes)
const field = data.field
let lift = 0
let liftBox = [0, 0, 0, 0]
const ground = (x: number, z: number) =>
  field.sampleHeight(x, z) + (x >= liftBox[0]! && x <= liftBox[2]! && z >= liftBox[1]! && z <= liftBox[3]! ? lift : 0)

const cars = new CableFleet(ground)

for (const line of CABLE_LINES) {
  const nodes = OSM_NODES[line.id]!
  check(`${line.id}: ${nodes.length} OSM nodes`, line.points.length === nodes.length, `${line.points.length}`)
  let worst = 0
  line.points.forEach((p, i) => {
    const w = toWorld(nodes[i]![0], nodes[i]![1])
    worst = Math.max(worst, Math.hypot(w.x - p.x, w.z - p.z))
  })
  check(`${line.id}: nodes where OSM puts them`, worst < 0.2, `${worst.toFixed(2)} m`)
}

function stationsAndPylons(label: string): void {
  for (const [k, box] of cars.stations.entries()) {
    const plan = cars.plans[k >> 1]!
    const f = lineFrame(plan, box.x, box.z)
    let low = Infinity
    let float = -Infinity
    for (let a = box.a0; a <= box.a1; a += 1) {
      for (let b = box.b0; b <= box.b1; b += 1) {
        const p = f(a, 0, b)
        const g = ground(p[0]!, p[2]!)
        low = Math.min(low, g)
        float = Math.max(float, box.base - g)
      }
    }
    const name = `${plan.data.id} ${k % 2 ? 'top' : 'valley'} station`
    check(`${label}${name} plinth never above the ground`, float <= 0, `${float.toFixed(2)} m`)
    check(`${label}${name} plinth within ${ON_GROUND} m of the lowest ground`, low - box.base <= ON_GROUND, `${(low - box.base).toFixed(2)} m`)
  }
  for (const plan of cars.plans) {
    for (const s of plan.supports) {
      if (s.kind !== 'pylon') continue
      const f = lineFrame(plan, s.x, s.z)
      const spread = legSpread(s.rope - 1.9 - s.ground)
      let worst = 0
      for (const [i, j] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const leg = f(i! * spread, 0, j! * spread)
        const g = ground(leg[0]!, leg[2]!)
        for (const [di, dj] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          const corner = f(i! * spread + di! * FOOTING.half, 0, j! * spread + dj! * FOOTING.half)
          const gc = ground(corner[0]!, corner[2]!)
          worst = Math.max(worst, g + FOOTING.over - gc - ON_GROUND, g - FOOTING.under - gc)
        }
      }
      check(`${label}${plan.data.id} pylon ${s.u.toFixed(0)} m on the ground`, worst <= 0, `footing corner ${worst.toFixed(2)} m off`)
    }
  }
}
stationsAndPylons('')

const state: CabinState = { arc: 0, speed: 0, accel: 0 }
const other: CabinState = { arc: 0, speed: 0, accel: 0 }
for (const plan of cars.plans) {
  const id = plan.data.id
  const spec = plan.spec
  const p0 = plan.supports[0]!
  // Plan line against every OSM node, including the untagged vertex dropped from Lagalb.
  let off = 0
  for (const [lat, lon] of OSM_NODES[id]!) {
    const w = toWorld(lat, lon)
    off = Math.max(off, Math.abs((w.x - p0.x) * plan.rightX + (w.z - p0.z) * plan.rightZ))
  }
  check(`${id}: rope in plan within ${OSM_MATCH} m of the OSM line`, off <= OSM_MATCH, `${off.toFixed(2)} m`)
  const top = plan.supports[plan.supports.length - 1]!
  const pylons = plan.supports.filter((s) => s.kind === 'pylon').map((s) => (s.rope - s.ground).toFixed(0))
  console.log(
    `     ${id}: rope ${plan.ropeLength.toFixed(0)} m, cruise ${plan.cruise.toFixed(2)} m/s, ` +
      `valley ${(p0.ground + 400).toFixed(0)} m, top ${(top.ground + 400).toFixed(0)} m (source ${TOP_SOURCE[id]} m), pylons ${pylons.join(', ')} m`,
  )
  check(`${id}: top station ground within 30 m of the sourced height`, Math.abs(top.ground + 400 - TOP_SOURCE[id]!) < 30)
  check(`${id}: cruise under the sourced top speed`, plan.cruise > 0 && plan.cruise <= spec.topSpeed, plan.cruise.toFixed(2))

  const segs: number[][][] = []
  ropeSegments(plan, [cars.stations[cars.plans.indexOf(plan) * 2]!, cars.stations[cars.plans.indexOf(plan) * 2 + 1]!], (a, b) => segs.push([a, b]))
  const onRope = (p: Vector3) => {
    let best = Infinity
    for (const [a, b] of segs) {
      const dx = b![0]! - a![0]!
      const dy = b![1]! - a![1]!
      const dz = b![2]! - a![2]!
      const len2 = dx * dx + dy * dy + dz * dz
      const t = Math.max(0, Math.min(1, ((p.x - a![0]!) * dx + (p.y - a![1]!) * dy + (p.z - a![2]!) * dz) / len2))
      best = Math.min(best, Math.hypot(p.x - a![0]! - dx * t, p.y - a![1]! - dy * t, p.z - a![2]! - dz * t))
    }
    return best
  }

  const index = cars.plans.indexOf(plan) * 2
  const cycle = cycleSeconds(spec)
  const start = -spec.phase * cycle
  let worstRope = 0
  let worstClear = Infinity
  let worstSum = 0
  const p = new Vector3()
  for (let t = 0; t < cycle; t += 3.7) {
    cars.time = start + t
    for (const which of [0, 1] as const) worstRope = Math.max(worstRope, onRope(cars.cabinPoint(index + which, p)))
    cabinAt(plan, start + t, 0, state)
    cabinAt(plan, start + t, 1, other)
    worstSum = Math.max(worstSum, Math.abs(state.arc + other.arc - plan.ropeLength))
  }
  check(`${id}: cabins on the drawn rope`, worstRope < 0.1, `${worstRope.toFixed(3)} m`)
  check(`${id}: cabins move in opposite directions`, worstSum < 1e-6)
  for (let u = 0; u <= plan.length; u += 2) {
    const need = clearanceAt(Math.min(u, plan.length - u))
    if (!Number.isFinite(need)) continue
    for (const side of [-1, 1]) {
      const b = (side * spec.trackGap) / 2
      const x = p0.x + plan.dirX * u + plan.rightX * b
      const z = p0.z + plan.dirZ * u + plan.rightZ * b
      worstClear = Math.min(worstClear, ropeY(plan, u) - ROPE_TO_CABIN_FLOOR - ground(x, z) - need)
    }
  }
  check(`${id}: cabin floors clear the ground`, worstClear >= -0.05, `${worstClear.toFixed(2)} m spare`)

  cabinAt(plan, start, 0, state)
  check(`${id}: cabin 0 starts in the valley station`, state.arc === 0 && state.speed === 0)
  cabinAt(plan, start + spec.rideSeconds, 0, state)
  check(`${id}: a ride takes the sourced ${spec.rideSeconds} s`, Math.abs(state.arc - plan.ropeLength) < 1e-6)
  cabinAt(plan, start + spec.rideSeconds / 2, 0, state)
  cabinAt(plan, start + spec.rideSeconds / 2, 1, other)
  const mid = plan.ropeLength / 2
  check(`${id}: the cabins pass at the middle`, Math.abs(state.arc - mid) < 0.5 && Math.abs(other.arc - mid) < 0.5, `${state.arc.toFixed(1)} and ${other.arc.toFixed(1)} of ${plan.ropeLength.toFixed(0)} m`)
  check(`${id}: passing cabins keep apart`, spec.trackGap - spec.cabin.width >= 2 + 1.7 * 0, `${(spec.trackGap - spec.cabin.width).toFixed(1)} m between bodies`)
  const u = uAtArc(plan, state.arc)
  check(`${id}: passing point mid-line in plan`, Math.abs(u - plan.length / 2) < plan.length * 0.08, `${u.toFixed(0)} of ${plan.length.toFixed(0)} m`)
  const dwell = cycle / 2 - spec.rideSeconds
  check(`${id}: dwell ${spec.dwellSeconds} s`, Math.abs(dwell - spec.dwellSeconds) < 1e-9 && ACCEL > 0)
}

{
  const models = standInCableModels()
  cars.time = 100
  cars.advance(0.016)
  const rope = cars.cabinPoint(0, new Vector3())
  const cabin = models.cabin(cars.cabinPlan(0).spec, cars.cabinSide(0))
  const part = cabin.getAttribute(CABLE_PART_ATTRIBUTE)
  const position = cabin.getAttribute('position')
  const drawn = new Vector3()
  let near = Infinity
  let lowest = Infinity
  for (let v = 0; v < position.count; v++) {
    drawn.fromBufferAttribute(position, v).applyMatrix4(cars.matrices[part.getX(v) === PART.carriage ? 1 : 0]!)
    near = Math.min(near, drawn.distanceTo(rope))
    lowest = Math.min(lowest, drawn.y - rope.y)
  }
  check('cabin mesh hangs from its rope point', near < 1 && lowest < -ROPE_TO_CABIN_FLOOR && lowest > -ROPE_TO_CABIN_FLOOR - 1, `${near.toFixed(2)} m, lowest ${lowest.toFixed(2)} m`)
  const named = [CABLE_GLASS_ATTRIBUTE, CABLE_FINISH_ATTRIBUTE, CABLE_PART_ATTRIBUTE].every((name) => cabin.getAttribute(name)?.count === position.count)
  check('a cabin model carries its panes, finishes and parts, not bones', named && !cabin.getAttribute(CABLE_BONE_ATTRIBUTE), `${position.count} vertices`)
  const statics = models.statics(cars.plans, cars.stations, ground)
  check('the halls and pylons carry panes and finishes', statics.getAttribute(CABLE_FINISH_ATTRIBUTE)?.count === statics.getAttribute('position').count, `${statics.getAttribute('position').count / 3} triangles`)
  const interior = models.interior(cars.cabinPlan(0).spec, cars.cabinSide(0), 'outside')
  check('the lighter interior seen from outside is built', interior.solid.getAttribute('position').count > 0 && interior.glass.getAttribute('position').count > 0)
  console.log(`     moving cabins at ${cars.time.toFixed(0)} s: ${cars.moving} of ${cars.cabinCount}`)
  statics.dispose()
  models.dispose()
}

lift = 6
liftBox = [-4000, -10000, 2000, -5000]
cars.replan(ground)
stationsAndPylons('after a ground change: ')

const packed = data.buildings!
const centres = packed.metres('centres')
const size = packed.metres('size')
const height = packed.metres('height')
const flags = (packed.raw.flags as Uint8Array | undefined) ?? new Uint8Array(packed.header.count)
const cleared = clearStationParts(centres, size, height, flags)
check('building parts on the four station footprints cleared', cleared >= 4, `${cleared}`)
let intruders = 0
for (const [k, box] of cars.stations.entries()) {
  const plan: LinePlan = cars.plans[k >> 1]!
  for (let i = 0; i < packed.header.count; i++) {
    if (size[i * 2]! < 0.1) continue
    const dx = centres[i * 2]! - box.x
    const dz = centres[i * 2 + 1]! - box.z
    const a = dx * plan.dirX + dz * plan.dirZ
    const b = dx * plan.rightX + dz * plan.rightZ
    if (a > box.a0 && a < box.a1 && b > box.b0 && b < box.b1) intruders++
  }
}
check('no other building centre inside a station hall', intruders === 0, `${intruders}`)
check('two lines with specs', CABLE_LINES.every((line) => CABLE_SPECS[line.id] !== undefined))

{
  const s = CABLE_LINES[0]!.points[0]!
  const near = humGain(s.x + 10, ground(s.x, s.z) + 8, s.z, ground)
  const far = humGain(s.x + 400, ground(s.x, s.z) + 8, s.z, ground)
  check('station hum close by, silent 400 m off', near > 0.8 && far === 0, `${near.toFixed(2)}, ${far}`)
  const toward = { x: 0, z: 0 }
  humGain(s.x + 60, ground(s.x, s.z) + 8, s.z, ground, toward)
  check('the hum comes from the station', Math.abs(toward.x + 60) < 1 && Math.abs(toward.z) < 1, `${toward.x.toFixed(1)}, ${toward.z.toFixed(1)}`)
}

if (failures > 0) {
  console.log(`${failures} failed`)
  process.exit(1)
}
console.log('all passed')
