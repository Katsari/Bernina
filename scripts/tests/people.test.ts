// Run with `npm run test:life`. People on the desktop and phone profiles:
// feet on the drawn surface, clear of every track, station people on the platform side.
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { planStreets, STREET_LIFT, StreetCover } from '../../app/engine/buildings/streets'
import { HUMAN_REACH, legForward } from '../../app/engine/animals/gait'
import { STAFF_PACE, stretchPoint } from '../../app/engine/life/placement'
import { RAIL_KEEP_OUT } from '../../app/engine/life/rails'
import { lifeRules } from '../../app/engine/life/rules'
import { LIFE_REACH } from '../../app/engine/life/tiers'
import type { PersonKind } from '../../app/engine/systems/life/people'
import { TRAIN_CLEARANCE_HALF_WIDTH } from '../../app/engine/terrain/corridor'
import { lineTimetable, TrackFrame } from '../../app/engine/train/layout'
import { loopOffset } from '../../app/engine/train/timetable'
import { data, ground, standInModels, startLife } from './life-world'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const started = performance.now()
const line = data.line
const stretches = planStreets(data.streets!)
const cover = new StreetCover(stretches)
const centres = data.buildings.metres('centres')

// Every track centre, main line and passing loops, a metre apart, found by brute force on a grid.
const table = lineTimetable(line)
const frame = new TrackFrame(line, table)
const CELL = 20
const rails = new Map<number, number[]>()
const key = (x: number, z: number) => Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)
function addRail(x: number, z: number, y: number, loop: number): void {
  const k = key(x, z)
  let list = rails.get(k)
  if (!list) rails.set(k, (list = []))
  list.push(x, z, y, loop)
}
{
  const p = new Vector3()
  for (let arc = 0; arc <= line.length; arc += 1) {
    line.pointAt(arc, p)
    addRail(p.x, p.z, p.y, 0)
    if (loopOffset(table, arc) > 0) {
      frame.point(arc, -1, p)
      addRail(p.x, p.z, p.y, 1)
    }
  }
}
/** Distance to the nearest track centre, and whether that is the main line. */
function railDistance(x: number, z: number): { d: number; y: number } {
  let d = Infinity
  let y = 0
  const cx = Math.floor(x / CELL)
  const cz = Math.floor(z / CELL)
  for (let a = -1; a <= 1; a++) {
    for (let b = -1; b <= 1; b++) {
      const list = rails.get((cx + a) * 100003 + cz + b)
      if (!list) continue
      for (let i = 0; i < list.length; i += 4) {
        const e = Math.hypot(list[i]! - x, list[i + 1]! - z)
        if (e < d) {
          d = e
          y = list[i + 2]!
        }
      }
    }
  }
  return { d, y }
}
/** Signed offset to the right of the main line facing Tirano, from the nearest main-line point. */
function mainSide(x: number, z: number): number {
  let best = Infinity
  let side = 0
  const p = new Vector3()
  const t = new Vector3()
  for (let i = 0; i < line.chainages.length; i++) {
    const d = Math.hypot(line.points[i * 3]! - x, line.points[i * 3 + 2]! - z)
    if (d < best) {
      best = d
      line.pointAtChainage(line.chainages[i]!, p)
      line.tangentAtChainage(line.chainages[i]!, t)
      side = (x - p.x) * -t.z + (z - p.z) * t.x
    }
  }
  return side
}

/** The ground a sole should rest on: terrain, a street ribbon, or ballast within the drawn bed. */
function surface(x: number, z: number): number {
  let y = ground(x, z)
  if (cover.covers(x, z)) y += STREET_LIFT
  const r = railDistance(x, z)
  if (r.d < 1.35) y = Math.max(y, r.y + 0.05)
  return y
}

check('the keep-out is wider than a car body with room to spare', RAIL_KEEP_OUT >= TRAIN_CLEARANCE_HALF_WIDTH + 1, `${RAIL_KEEP_OUT} m against ${TRAIN_CLEARANCE_HALF_WIDTH.toFixed(2)} m`)

const camera = new PerspectiveCamera(60, 16 / 9, 1, 60000)
const noon = lifeRules({ season: 'summer', dayTime: 0.5, weather: 'clear' })

const models = await standInModels()
for (const tier of ['high', 'ultra'] as const) {
  const profile = tier
  const reach = LIFE_REACH[tier]
  const life = (await startLife({ models, tier })).life.people!

  // Placement: paths walked, waiting spots and pacing lines all clear of every track.
  let pathNear = Infinity
  const walker = { x: 0, z: 0, dx: 0, dz: 0 }
  for (const party of life.parties) {
    const s = stretches[party.stretch]!
    for (let u = party.from; u <= party.to; u += 1) {
      stretchPoint(s, u, walker)
      pathNear = Math.min(pathNear, railDistance(walker.x, walker.z).d)
    }
  }
  check(`${profile}: hiker paths keep ${RAIL_KEEP_OUT} m from every track`, pathNear >= RAIL_KEEP_OUT, `nearest ${pathNear.toFixed(1)} m, ${life.parties.length} parties`)
  let stationNear = Infinity
  for (const w of life.waiting) stationNear = Math.min(stationNear, railDistance(w.x, w.z).d)
  for (const s of life.staff) for (let u = 0; u <= STAFF_PACE; u += 0.25) stationNear = Math.min(stationNear, railDistance(s.x + s.ax * u, s.z + s.az * u).d)
  check(`${profile}: station staff and waiting hikers keep ${RAIL_KEEP_OUT} m from the main track and the loops`, stationNear >= RAIL_KEEP_OUT && life.staff.length >= 15 && life.waiting.length >= 9, `nearest ${stationNear.toFixed(1)} m, ${life.staff.length} staff, ${life.waiting.length} waiting`)

  // Platform side: the side of the station building, nearest footprint centre within 60 m, facing the track.
  let wrongSide = 0
  let wrongFacing = 0
  let decided = 0
  for (const st of line.stations) {
    const [sx, , sz] = st.world
    let nearest = 60
    let bx = NaN
    let bz = NaN
    for (let i = 0; i < centres.length; i += 2) {
      const d = Math.hypot(centres[i]! - sx, centres[i + 1]! - sz)
      if (d < nearest && railDistance(centres[i]!, centres[i + 1]!).d >= RAIL_KEEP_OUT + 0.4) {
        nearest = d
        bx = centres[i]!
        bz = centres[i + 1]!
      }
    }
    const people = [...life.waiting.filter((w) => w.station === st.name), ...life.staff.filter((s) => s.station === st.name)]
    if (Number.isNaN(bx) || people.length === 0) continue
    decided++
    const buildingSide = Math.sign(mainSide(bx, bz))
    for (const person of people) {
      if (Math.sign(mainSide(person.x, person.z)) !== buildingSide) wrongSide++
      const toward = -Math.sign(mainSide(person.x, person.z))
      const t = new Vector3()
      line.tangentAtChainage(st.chainage, t)
      const len = Math.hypot(t.x, t.z)
      const facing = Math.sin(person.yaw) * (-t.z / len) * toward + Math.cos(person.yaw) * (t.x / len) * toward
      if (facing < 0.8) wrongFacing++
    }
  }
  check(`${profile}: station people on the station building's side of the track`, wrongSide === 0 && decided >= 10, `${wrongSide} on the far side, ${decided} stations with a building`)
  check(`${profile}: station people face the track`, wrongFacing === 0, `${wrongFacing} turned away`)

  // Drawn people: planted feet on the surface, bodies clear of the tracks.
  let worstBelow = 0
  let worstAbove = 0
  let worstWhat = ""
  let seen = 0
  let drawnNear = Infinity
  const counted: Record<PersonKind, number> = { hiker: 0, waiting: 0, staff: 0 }
  life.probe = (kind, x, y, z, yaw, walk, phase, size) => {
    counted[kind]++
    seen++
    drawnNear = Math.min(drawnNear, railDistance(x, z).d)
    const fx = Math.sin(yaw)
    const fz = Math.cos(yaw)
    const sx = Math.cos(yaw)
    const sz = -Math.sin(yaw)
    const feet: [number, number][] = []
    if (walk < 0.05) {
      feet.push([0.095 * size, 0], [-0.095 * size, 0])
    } else {
      let q = (phase + Math.PI / 2) % (2 * Math.PI)
      if (q < 0) q += 2 * Math.PI
      const left = q - Math.PI / 2 >= Math.PI / 2
      feet.push([(left ? 0.095 : -0.095) * size, walk * HUMAN_REACH * size * legForward(left ? phase : phase + Math.PI)])
    }
    for (const [side, ahead] of feet) {
      const gap = y - surface(x + fx * ahead + sx * side, z + fz * ahead + sz * side)
      worstBelow = Math.min(worstBelow, gap)
      if (gap > worstAbove || gap < worstBelow) worstWhat = `${kind} walk ${walk.toFixed(2)} covers ${cover.covers(x, z)} ground slope ${(Math.abs(ground(x + 1, z) - ground(x - 1, z)) / 2).toFixed(2)}`
      worstAbove = Math.max(worstAbove, gap)
    }
  }
  const look = (x: number, z: number) => {
    const y = ground(x, z)
    camera.position.set(x + 20, y + 40, z + 20)
    camera.lookAt(x, y, z)
    camera.updateMatrixWorld()
  }
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += 0.2) {
      life.think(noon)
      for (let f = 0; f < 12; f++) life.update(1 / 60, camera, reach)
    }
  }
  for (const st of line.stations) {
    look(st.world[0], st.world[2])
    for (let k = 0; k < 6; k++) run(10)
  }
  for (const party of life.parties) {
    const s = stretches[party.stretch]!
    for (let u = party.from; u <= party.to; u += 150) {
      stretchPoint(s, u, walker)
      look(walker.x, walker.z)
      run(2)
    }
  }
  check(`${profile}: people drawn at stations and on paths`, counted.hiker > 50 && counted.waiting > 0 && counted.staff > 0, JSON.stringify(counted))
  check(`${profile}: no planted foot more than 5 cm below or above the surface`, seen > 0 && worstBelow > -0.05 && worstAbove < 0.05, `lowest ${(worstBelow * 100).toFixed(1)} cm, highest ${(worstAbove * 100).toFixed(1)} cm over ${seen} people, worst ${worstWhat}`)
  check(`${profile}: nobody drawn within ${RAIL_KEEP_OUT} m of a track`, drawnNear >= RAIL_KEEP_OUT, `nearest ${drawnNear.toFixed(1)} m`)
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)
