/**
 * Landing spots in Node: the reach gates (cone, distance, closing speed,
 * descent and climb), the choice between kinds, moving spots scored in the
 * carrier's frame, the touchdown check (slope, water, roads, the track,
 * wing room, roofs), open ground ahead, and crags found on a hillside.
 * Run with `npm run test:bird`.
 */
import { PERCH, checkTouchdown, findCrags, findGroundSpot, pickSpot, scoreSpot, type Cover, type PerchGround, type PerchSpot, type Seeker } from '../../app/engine/bird/perch'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const spot = (x: number, y: number, z: number, kind: PerchSpot['kind'] = 'crag', vx = 0, vz = 0): PerchSpot =>
  ({ kind, x, y, z, vx, vz, approach: NaN, carrier: -1, room: 1 })
/** Flying north (+Z) at 13.5 m/s, 30 m up. */
const eagle: Seeker = { x: 0, y: 30, z: 0, vx: 0, vy: 0, vz: 13.5 }

check('a spot straight ahead at 60 m is in reach', Number.isFinite(scoreSpot(eagle, spot(0, 0, 60))))
check('a spot behind is not', scoreSpot(eagle, spot(0, 0, -60)) === -Infinity)
check('a spot under 18 m away is not', scoreSpot(eagle, spot(0, 25, 12)) === -Infinity)
check('a spot past 150 m is not', scoreSpot(eagle, spot(0, 0, 170)) === -Infinity)
check('a spot 45 degrees off the motion is not', scoreSpot(eagle, spot(50, 0, 50)) === -Infinity)
check('a spot far below, steeper than 45 degrees, is not', scoreSpot(eagle, spot(0, -40, 40)) === -Infinity)
check('a spot well above the eagle is not', scoreSpot(eagle, spot(0, 50, 60)) === -Infinity)
check('a spot a little above, within the speed to climb, is', Number.isFinite(scoreSpot(eagle, spot(0, 33, 60))))
check('a crag beats open ground at the same place', scoreSpot(eagle, spot(0, 0, 60, 'crag')) > scoreSpot(eagle, spot(0, 0, 60, 'ground')))
check('of two crags, the one nearer the line of flight wins', pickSpot(eagle, [spot(25, 0, 60), spot(3, 0, 60)])?.x === 3)

// Moving spots are scored by the eagle's motion relative to them.
check('a train running away faster than the eagle is not in reach', scoreSpot(eagle, spot(0, 0, 60, 'train', 0, 16)) === -Infinity)
check('a train running at the eagle closes too fast', scoreSpot(eagle, spot(0, 0, 60, 'train', 0, -16)) === -Infinity)
check('a train running ahead slower than the eagle is', Number.isFinite(scoreSpot(eagle, spot(0, 0, 60, 'train', 0, 6))))
check('a train crossing ahead is judged where the eagle meets it', scoreSpot(eagle, spot(30, 0, 60, 'train', -8, 0)) > scoreSpot(eagle, spot(30, 0, 60, 'train', 8, 0)))

/** A test world: flat meadow at 0 with features laid on it. */
function world(features: { height?: (x: number, z: number) => number; roof?: (x: number, z: number) => number; cover?: (x: number, z: number) => Cover } = {}): PerchGround {
  const ground = features.height ?? (() => 0)
  return {
    groundAt: ground,
    surfaceAt: (x, z) => Math.max(ground(x, z), features.roof?.(x, z) ?? -Infinity),
    coverAt: (x, z) => features.cover?.(x, z) ?? 'open',
  }
}

check('flat open meadow takes a touchdown', checkTouchdown(world(), 0, 0).ok)
const steep = checkTouchdown(world({ height: (x) => x * 0.8 }), 0, 0)
check('a 39 degree slope is too steep', !steep.ok && steep.reason === 'steep', steep.reason)
check('a 20 degree slope is fine', checkTouchdown(world({ height: (x) => x * 0.36 }), 0, 0).ok)
check('water is refused', checkTouchdown(world({ cover: () => 'water' }), 0, 0).reason === 'water')
check('a road under a wingtip is refused', checkTouchdown(world({ cover: (x) => (x > 0.9 ? 'road' : 'open') }), 0, 0).reason === 'road')
check('the track and its wires are refused', checkTouchdown(world({ cover: (x) => (x < -0.9 ? 'track' : 'open') }), 0, 0).reason === 'track')
check('trees are refused', checkTouchdown(world({ cover: () => 'trees' }), 0, 0).reason === 'trees')
const cramped = checkTouchdown(world({ height: (x, z) => (Math.hypot(x - 1, z) < 0.3 ? 1.2 : 0) }), 0, 0)
check('a rock rising into the wings is refused', !cramped.ok && cramped.reason === 'cramped', cramped.reason)
const house = world({ roof: (x, z) => (Math.abs(x) < 6 && Math.abs(z) < 6 ? 7 : -Infinity), cover: (x, z) => (Math.abs(x) < 7 && Math.abs(z) < 7 ? 'house' : 'open') })
const roof = checkTouchdown(house, 0, 0)
check('a flat roof takes a touchdown', roof.ok && roof.roof && roof.y === 7)
check('the street beside a house is refused', !checkTouchdown(house, 6.5, 0).ok)

// Open ground ahead: past a lake, never on it.
const lake = world({ cover: (_x, z) => (z > 25 && z < 66 ? 'water' : 'open') })
const low: Seeker = { x: 0, y: 25, z: 0, vx: 0, vy: 0, vz: 13 }
const past = findGroundSpot(low, lake)
check('open ground ahead is found past a lake', past !== null && past.z >= 66 && past.kind === 'ground', past ? `${past.z.toFixed(0)} m` : 'none')
check('flying 300 m up, no ground is offered', findGroundSpot({ ...low, y: 300 }, world()) === null)
const roofSpot = findGroundSpot(low, world({ roof: (x, z) => (Math.abs(z - 56) < 8 && Math.abs(x) < 8 ? 6 : -Infinity), cover: (x, z) => (Math.abs(z - 56) < 9 && Math.abs(x) < 9 ? 'house' : 'open') }))
check('a roof ahead counts as a roof', roofSpot !== null && (roofSpot.kind === 'roof' || roofSpot.z > 65), roofSpot ? `${roofSpot.kind} at ${roofSpot.z.toFixed(0)}` : 'none')

// Crags: a knob on a hillside rising to the north.
const knob = (x: number, z: number): number => z * 0.25 + 14 * Math.exp(-((x - 100) ** 2 + (z - 100) ** 2) / (2 * 9 ** 2))
const crags = findCrags(world({ height: knob }), 0, 0, 200)
const found = crags.find((c) => Math.hypot(c.x - 100, c.z - 100) < 8)
check('the knob is found as a crag', found !== undefined, `${crags.length} spots`)
if (found) {
  // The open side is downhill, south of the knob, so the approach heads north (heading near 0).
  const off = Math.abs(Math.atan2(Math.sin(found.approach), Math.cos(found.approach)))
  check('its approach comes up from the open side, below it', off < 0.9, `${(found.approach * 180 / Math.PI).toFixed(0)} degrees`)
  check('the spot is on its top', found.y > knob(100, 100) - 0.5, `${found.y.toFixed(1)} m`)
}
check('plain hillside has no crags', crags.filter((c) => Math.hypot(c.x - 100, c.z - 100) > 40).length === 0, `${crags.length}`)
check('spots keep their spacing', crags.every((a, i) => crags.every((b, j) => i === j || Math.hypot(a.x - b.x, a.z - b.z) >= 40)))
void PERCH

if (failures > 0) {
  console.log(`\n${failures} perch check(s) failed`)
  process.exit(1)
}
console.log('\nall perch checks passed')
