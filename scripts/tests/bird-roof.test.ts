/**
 * The eagle on roofs in Node, on roofs laid out as the village draws them
 * (`roofSurfaceOf`): a steep gable roof is landed on along its ridge, a
 * steep hipped roof too, gentle and flat roofs anywhere with room; never
 * past the eaves or beside a chimney; feet at the surface under each foot
 * on a slope and either side of a ridge; walking keeps to the ridge and
 * stops at the roof's end and edge; the standing camera keeps above the
 * drawn roof and clear of a chimney; and a full flight in, landing on a
 * ridge and taking off again, the camera low beside it and never jumping.
 * Run with `npm run test:bird`.
 */
import { BIRD_DT as DT, testPlay, type TestWorld } from '../lib/bird-world'
import { roofSurfaceOf, type InstanceArrays } from '../../app/engine/buildings/layout'
import { RIDGE_CAP } from '../../app/engine/buildings/house-roof'
import { GroundAnimator, NO_EXTRAS } from '../../app/engine/bird/ground-animator'
import { footLowest } from '../../app/engine/bird/foot-contact'
import { forwardKinematics, solvePose } from '../../app/engine/bird/pose'
import { PERCH, checkTouchdown, findGroundSpot, findRidge, standingSurface, type Cover, type PerchGround, type PerchSpot, type RidgePoint } from '../../app/engine/bird/perch'
import { Walker, type Surface } from '../../app/engine/bird/walk'
import { EAGLE_CAMERA, EagleCameraRig, standingFloor } from '../../app/engine/bird/camera-rig'
import { createEagleState } from '../../app/engine/bird/flight'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}
const cm = (m: number): string => `${(m * 100).toFixed(1)} cm`

interface Roof { x: number; y: number; z: number; angle: number; length: number; rise: number; width: number; hip: number }
/** Eaves at 6 m over flat ground at 0. Gable 0.67, hipped 0.8, gentle 0.4, flat. */
const ROOFS: Record<'gable' | 'hipped' | 'gentle' | 'flat', Roof> = {
  gable: { x: 0, y: 6, z: 60, angle: 0, length: 12, rise: 3, width: 9, hip: 0 },
  hipped: { x: -60, y: 6, z: 60, angle: 0.5, length: 14, rise: 4, width: 10, hip: 0.6 },
  gentle: { x: 60, y: 6, z: 0, angle: 0.7, length: 10, rise: 2, width: 10, hip: 0 },
  flat: { x: -60, y: 6, z: -40, angle: 0.2, length: 12, rise: 0.15, width: 12, hip: 0 },
}
const list = Object.values(ROOFS)
const roofs: InstanceArrays = { place: new Float32Array(list.length * 4), size: new Float32Array(list.length * 4), color: new Float32Array(list.length * 3), extra: { aRoof: { data: new Float32Array(list.length * 4), size: 4 } } }
list.forEach((r, k) => {
  roofs.place.set([r.x, r.y, r.z, r.angle], k * 4)
  roofs.size.set([r.length, r.rise, r.width, 0], k * 4)
  roofs.extra.aRoof!.data.set([0, 0, r.hip, 0], k * 4)
})
/** A chimney on the gentle roof, 0.8 m square, 0.9 m over its ridge. */
const chimney = { x: 60 + Math.cos(0.7) * 2, z: Math.sin(0.7) * 2 }
const gentleRidge = ROOFS.gentle.y + ROOFS.gentle.rise
const chimneyTop = gentleRidge + 0.9

/** (x, z) in roof `r`'s own axes: along its ridge, then across. */
function axes(r: Roof, x: number, z: number): { u: number; v: number } {
  const dx = x - r.x
  const dz = z - r.z
  return { u: dx * Math.cos(r.angle) + dz * Math.sin(r.angle), v: -dx * Math.sin(r.angle) + dz * Math.cos(r.angle) }
}
/** World (x, z) of a point at (u, v) in roof `r`'s axes. */
function at(r: Roof, u: number, v: number): { x: number; z: number } {
  return { x: r.x + u * Math.cos(r.angle) - v * Math.sin(r.angle), z: r.z + u * Math.sin(r.angle) + v * Math.cos(r.angle) }
}
function roofsAt(x: number, z: number): number {
  let top = -Infinity
  for (let k = 0; k < list.length; k++) top = Math.max(top, roofSurfaceOf(roofs, k, x, z))
  const c = axes({ ...ROOFS.gentle, x: chimney.x, z: chimney.z }, x, z)
  if (Math.abs(c.u) <= 0.4 && Math.abs(c.v) <= 0.4) top = Math.max(top, chimneyTop)
  return top
}
const surfaceAt = (x: number, z: number): number => Math.max(0, roofsAt(x, z))
/** Flight's floor: each roof's top, 4 m past its outline, as the village gives the camera. */
const floorAt = (x: number, z: number): number => {
  let top = 0
  for (const r of list) {
    const p = axes(r, x, z)
    // As if every house had a chimney: the case where the camera's floor stands well over the roof.
    if (Math.abs(p.u) <= r.length / 2 + 4 && Math.abs(p.v) <= r.width / 2 + 4) top = Math.max(top, r.y + r.rise + 0.9)
  }
  return top
}
/** Houses and their yards are 'house' to 1 m past the eaves; elsewhere `outside`. */
function coverWith(outside: Cover): (x: number, z: number) => Cover {
  return (x, z) => {
    for (const r of list) {
      const p = axes(r, x, z)
      if (Math.abs(p.u) <= r.length / 2 + 1 && Math.abs(p.v) <= r.width / 2 + 1) return 'house'
    }
    return outside
  }
}
const village = (outside: Cover = 'open'): PerchGround => ({ groundAt: () => 0, surfaceAt, coverAt: coverWith(outside) })
const ground = village()

// Touchdown.
{
  const g = ROOFS.gable
  const face = at(g, 0, -2)
  const steep = checkTouchdown(ground, face.x, face.z)
  check('a 34 degree gable face is too steep to stand on', !steep.ok && steep.reason === 'steep' && steep.roof, steep.reason)
  const ridge: RidgePoint = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 0 }
  const found = findRidge(ground, face.x, face.z, ridge)
  const along = axes(g, ridge.x, ridge.z)
  check('from the face, the ridge above it is found', found && Math.abs(along.v) < 0.005 && Math.abs(ridge.y - (g.y + g.rise + RIDGE_CAP.above)) < 0.005 && Math.abs(Math.abs(ridge.dirX) - 1) < 1e-3, `${cm(Math.abs(along.v))} off the ridge line, ${cm(ridge.y - g.y - g.rise - RIDGE_CAP.above)} off its cap's top`)
  check('the ridge itself takes a touchdown', checkTouchdown(ground, ridge.x, ridge.z).ok)
  const end = at(g, g.length / 2 - 0.2, 0)
  check('the ridge 20 cm from the gable end does not: a foot would be in the air', !checkTouchdown(ground, end.x, end.z).ok)

  const h = ROOFS.hipped
  const hipFace = at(h, 0, 3)
  const hipRidge: RidgePoint = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 0 }
  const hipFound = findRidge(ground, hipFace.x, hipFace.z, hipRidge)
  check('a steep hipped roof has its ridge found too', hipFound && Math.abs(axes(h, hipRidge.x, hipRidge.z).v) < 0.005 && Math.abs(hipRidge.y - h.y - h.rise - RIDGE_CAP.above) < 0.005 && checkTouchdown(ground, hipRidge.x, hipRidge.z).ok)
  const hipEnd = at(h, h.length / 2 - 1, 0)
  check('but not from its sloping end', !findRidge(ground, hipEnd.x, hipEnd.z, hipRidge))

  const n = ROOFS.gentle
  const gentleFace = at(n, -2.5, -2.5)
  const gentle = checkTouchdown(ground, gentleFace.x, gentleFace.z)
  check('a 22 degree roof takes a touchdown on its face, at the drawn surface', gentle.ok && gentle.roof && Math.abs(gentle.y - roofsAt(gentleFace.x, gentleFace.z)) < 1e-6 && gentle.y < gentleRidge - 0.5, `${gentle.reason} at ${gentle.y.toFixed(2)} m`)
  const f = ROOFS.flat
  const flat = checkTouchdown(ground, f.x, f.z)
  check('a flat roof takes a touchdown on its ridge cap', flat.ok && flat.roof && Math.abs(flat.y - (f.y + f.rise + RIDGE_CAP.above)) < 1e-6, flat.reason)
  const aside = at(f, 2, 3)
  const flatAside = checkTouchdown(ground, aside.x, aside.z)
  check('and anywhere else on it', flatAside.ok && flatAside.roof && Math.abs(flatAside.y - roofsAt(aside.x, aside.z)) < 1e-6, flatAside.reason)

  // The chimney stands 2 m along the gentle ridge; 0.7 m from its middle it fills the wings.
  const byChimney = at(n, 2, -0.75)
  const cramped = checkTouchdown(ground, byChimney.x, byChimney.z)
  check('beside a chimney the wings have no room', !cramped.ok && cramped.reason === 'cramped', cramped.reason)

  // Across the gentle roof's long edge to the meadow past the yard: on the roof only where every foot stands on it.
  const half = n.width / 2
  let wrong = 0
  let landed = 0
  for (let v = half - 1.5; v <= half + 1.5; v += 0.02) {
    const p = at(n, -2.5, v)
    const t = checkTouchdown(ground, p.x, p.z)
    if (!t.ok) continue
    landed++
    if (t.roof ? v > half - PERCH.stance : v < half + 1) wrong++
  }
  check('no touchdown past the eaves or with a foot over the edge', wrong === 0 && landed > 0, `${landed} touchdowns, ${wrong} wrong`)
}

// Spots ahead: everything but the roofs is water, so only a roof can be offered.
{
  const wet = village('water')
  const towardGable = { x: 0, y: 20, z: 0, vx: 0, vy: 0, vz: 13 }
  const spot = findGroundSpot(towardGable, wet)
  const g = ROOFS.gable
  const off = spot ? axes(g, spot.x, spot.z) : { u: 0, v: 9 }
  check('flying at a steep gable roof, its ridge is offered', spot !== null && spot.kind === 'roof' && spot.ridge !== undefined && Math.abs(off.v) < 0.01 && Math.abs(spot.y - g.y - g.rise - RIDGE_CAP.above) < 0.01, spot ? `${spot.kind}, ${cm(off.v)} off the ridge` : 'none')
  if (spot) {
    const ridgeHeading = Math.atan2(Math.cos(g.angle), Math.sin(g.angle))
    const turn = Math.atan2(Math.sin(spot.approach - ridgeHeading), Math.cos(spot.approach - ridgeHeading))
    const quarter = Math.abs(turn / (Math.PI / 2) - Math.round(turn / (Math.PI / 2)))
    check('approached along the ridge or across it', quarter < 1e-6, `${(turn * 180 / Math.PI).toFixed(0)} degrees from the ridge`)
  }
  const n = ROOFS.gentle
  const towardGentle = { x: n.x - 60, y: 18, z: n.z - 2, vx: 13, vy: 0, vz: 0 }
  const gentle = findGroundSpot(towardGentle, wet)
  check('flying at a gentle roof, a spot on its face is offered', gentle !== null && gentle.kind === 'roof' && gentle.ridge === undefined && Math.abs(gentle.y - roofsAt(gentle.x, gentle.z)) < 1e-6, gentle ? `${gentle.kind} at ${gentle.y.toFixed(2)} m` : 'none')
}

/** Worst gap between each planted foot's lowest point, as drawn, and the surface under it, metres. */
function footGaps(walker: Walker, animator: GroundAnimator, surface: Surface): { drawn: number; placed: number } {
  const pose = animator.update(walker, DT, NO_EXTRAS)
  const joints = forwardKinematics(solvePose(pose))
  const bodyY = walker.y + walker.bodyY - 0.04 * animator.uprightShare
  let drawn = 0
  let placed = 0
  for (let side = 0; side < 2; side++) {
    const foot = walker.feet[side]!
    if (foot.swing > 0 || walker.hop >= 0) continue
    placed = Math.max(placed, Math.abs(foot.y - surface.heightAt(foot.x, foot.z)))
    drawn = Math.max(drawn, Math.abs(footLowest(joints, side === 0 ? 1 : -1) - (foot.y - bodyY)))
  }
  return { drawn, placed }
}

// Feet on a slope: the eagle stands across the gentle roof's face, so one foot stands higher.
{
  const n = ROOFS.gentle
  const surface = standingSurface(ground, { kind: 'roof', x: 0, y: 0, z: 0, vx: 0, vz: 0, approach: NaN, carrier: -1, room: 1 })
  for (const [name, heading] of [['along the slope', Math.PI / 2 - n.angle], ['down the slope', Math.PI - n.angle]] as const) {
    const walker = new Walker()
    const animator = new GroundAnimator()
    const p = at(n, -2.5, -2.5)
    walker.place(surface, p.x, p.z, heading)
    let worst = { drawn: 0, placed: 0 }
    for (let t = 0; t < 1.5; t += DT) {
      walker.step({ x: 0, z: 0, hop: false }, surface, DT)
      const g = footGaps(walker, animator, surface)
      if (t > 0.5) worst = { drawn: Math.max(worst.drawn, g.drawn), placed: Math.max(worst.placed, g.placed) }
    }
    const rise = Math.abs(walker.feet[0].y - walker.feet[1].y)
    check(`standing ${name} on a 22 degree roof, each foot is within 2 cm of the roof under it`, worst.drawn < 0.02 && worst.placed < 1e-6, `drawn ${cm(worst.drawn)}, feet ${cm(rise)} apart in height`)
  }
}

// On a ridge: along it the feet stand either side, at the same height, the body level.
{
  const g = ROOFS.gable
  const ridgeY = g.y + g.rise + RIDGE_CAP.above
  const spot: PerchSpot = { kind: 'roof', x: g.x, y: ridgeY, z: g.z, vx: 0, vz: 0, approach: Math.PI / 2, carrier: -1, room: 1, ridge: { dirX: 1, dirZ: 0 } }
  const surface = standingSurface(ground, spot)
  for (const [name, heading] of [['along', Math.PI / 2], ['across', 0]] as const) {
    const walker = new Walker()
    const animator = new GroundAnimator()
    walker.place(surface, spot.x, spot.z, heading)
    let worst = 0
    for (let t = 0; t < 1.5; t += DT) {
      walker.step({ x: 0, z: 0, hop: false }, surface, DT)
      if (t > 0.5) worst = Math.max(worst, footGaps(walker, animator, surface).drawn)
    }
    const [l, r] = walker.feet
    const feetOk = walker.feet.every((f) => Math.abs(f.y - surfaceAt(f.x, f.z)) < 1e-4) && Math.abs(l.y - r.y) < 1e-4
    check(`standing ${name} the ridge, both feet at the roof's height under them, within 2 cm as drawn`, feetOk && worst < 0.02 && Math.abs(walker.roll) < 0.01 && Math.abs(walker.slope) < 0.01, `drawn ${cm(worst)}, feet ${cm(ridgeY - walker.feet[0].y)} under the cap's top`)
  }

  // Walking with the stick 30 degrees off the ridge: along the ridge, never off it, and stopped before the gable end.
  const walker = new Walker()
  const animator = new GroundAnimator()
  walker.place(surface, spot.x, spot.z, Math.PI / 2)
  let drift = 0
  let worstFoot = 0
  for (let t = 0; t < 20; t += DT) {
    walker.step({ x: Math.sin(Math.PI / 2 - 0.52), z: Math.cos(Math.PI / 2 - 0.52), hop: false }, surface, DT)
    drift = Math.max(drift, Math.abs(walker.z - g.z))
    const gap = footGaps(walker, animator, surface).drawn
    // Once stopped, an idle action may lift a foot on purpose.
    if (animator.idle.action === null) worstFoot = Math.max(worstFoot, gap)
  }
  const left = g.x + g.length / 2 - walker.x
  check('asked 30 degrees off the ridge, it walks along it and stays on it', drift < 1e-6 && walker.x > g.x + 3, `${cm(drift)} off, ${(walker.x - g.x).toFixed(2)} m along`)
  check('and stops before the gable end', walker.blocked && left > 0 && left < 0.5 && Math.abs(walker.y - ridgeY) < 1e-6, `${cm(left)} from the end`)
  check('its feet stay within 2 cm of the roof while it walks', worstFoot < 0.02, cm(worstFoot))

  const across = new Walker()
  across.place(surface, spot.x, spot.z, Math.PI / 2)
  for (let t = 0; t < 3; t += DT) across.step({ x: 0, z: -1, hop: false }, surface, DT)
  check('asked straight across the ridge, it turns but does not step off', Math.hypot(across.x - spot.x, across.z - spot.z) < 1e-6 && Math.cos(across.heading) < -0.9, `${(across.heading * 180 / Math.PI).toFixed(0)} degrees`)
  for (let t = 0; t < 1; t += DT) across.step({ x: 0, z: -1, hop: true }, surface, DT)
  check('nor hops off it', Math.hypot(across.x - spot.x, across.z - spot.z) < 1e-6)
}

// Walking down a gentle roof: it stops at the eaves, still on the roof.
{
  const n = ROOFS.gentle
  const surface = standingSurface(ground, { kind: 'roof', x: 0, y: 0, z: 0, vx: 0, vz: 0, approach: NaN, carrier: -1, room: 1 })
  const walker = new Walker()
  const p = at(n, -2.5, -2.5)
  const down = Math.PI - n.angle
  walker.place(surface, p.x, p.z, down)
  for (let t = 0; t < 10; t += DT) walker.step({ x: Math.sin(down), z: Math.cos(down), hop: false }, surface, DT)
  const v = axes(n, walker.x, walker.z).v
  check('walking down a gentle roof, it stops at the eaves', walker.blocked && walker.y > n.y - 0.1 && v < -n.width / 2 + 0.6 && v > -n.width / 2, `${cm(n.width / 2 + v)} from the edge`)
}


// The standing camera's floor: close to an open roof slope, lifted beside a chimney.
{
  const floor = standingFloor(surfaceAt)
  const g = ROOFS.gable
  let worstLift = 0
  for (let v = -3.5; v <= 3.5; v += 0.25) {
    for (let u = -4; u <= 4; u += 0.5) {
      const p = at(g, u, v)
      worstLift = Math.max(worstLift, floor(p.x, p.z) - surfaceAt(p.x, p.z))
    }
  }
  check('on an open 34 degree roof the standing camera\'s floor stays within 20 cm of the roof', worstLift < 0.2, cm(worstLift))
  const n = ROOFS.gentle
  let lowest = Infinity
  for (let k = 0; k < 64; k++) {
    // Points 2 cm outside the chimney's square, all round it.
    const a = (k / 64) * Math.PI * 2
    const s = 0.42 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)))
    const p = at({ ...n, x: chimney.x, z: chimney.z }, Math.cos(a) * s, Math.sin(a) * s)
    lowest = Math.min(lowest, floor(p.x, p.z))
  }
  check('2 cm from a chimney\'s wall the camera, at its gap over the floor, is over the chimney\'s top', lowest + EAGLE_CAMERA.orbitFloorGap > chimneyTop, `${cm(lowest + EAGLE_CAMERA.orbitFloorGap - chimneyTop)} over it`)
}

// The orbit round an eagle standing beside the chimney: a full turn, never in the roof or the chimney.
{
  const n = ROOFS.gentle
  const p = at(n, 2, -1.1)
  const y = surfaceAt(p.x, p.z)
  const s = createEagleState(p.x, y + 0.3, p.z, Math.PI / 2 - n.angle, 0)
  const rig = new EagleCameraRig()
  const floor = standingFloor(surfaceAt)
  let deepest = Infinity
  let inChimney = 0
  for (let t = 0; t < 8; t += DT) {
    const pose = rig.update(s, 0, DT, floor, { mode: 'ground', spot: null, orbitYaw: (Math.PI * 2 * DT) / 4, orbitPitch: t < 4 ? 0 : -0.2 * DT, walkHeading: null })
    deepest = Math.min(deepest, pose.y - surfaceAt(pose.x, pose.z))
    const c = axes({ ...n, x: chimney.x, z: chimney.z }, pose.x, pose.z)
    if (Math.abs(c.u) <= 0.45 && Math.abs(c.v) <= 0.45 && pose.y < chimneyTop + 0.05) inChimney++
  }
  check('circling an eagle beside a chimney, the camera never enters the roof or the chimney', deepest > EAGLE_CAMERA.orbitFloorGap - 0.01 && inChimney === 0, `lowest ${cm(deepest)} over the roof, ${inChimney} frames by the chimney`)
}

// Flown in: offered the gable ridge, landed on it, and taken off again with no jump.
function runUntil(p: ReturnType<typeof testPlay>, done: () => boolean, seconds: number): { jump: number; time: number } {
  let worst = 0
  let t = 0
  let last = { x: p.play.frame.x, y: p.play.frame.y, z: p.play.frame.z, vx: p.play.state.vx, vy: p.play.state.vy, vz: p.play.state.vz }
  while (t < seconds && !done()) {
    p.step()
    t += DT
    const f = p.play.frame
    const s = p.play.state
    worst = Math.max(worst, Math.hypot(f.x - last.x - (last.vx + s.vx) * 0.5 * DT, f.y - last.y - (last.vy + s.vy) * 0.5 * DT, f.z - last.z - (last.vz + s.vz) * 0.5 * DT))
    last = { x: f.x, y: f.y, z: f.z, vx: s.vx, vy: s.vy, vz: s.vz }
  }
  return { jump: worst, time: t }
}
{
  const g = ROOFS.gable
  const ridgeY = g.y + g.rise + RIDGE_CAP.above
  const w: TestWorld = { height: () => 0, surface: surfaceAt, floor: floorAt, cover: coverWith('water'), spots: [], train: null, time: 0 }
  const p = testPlay(w)
  p.play.place(0, 20, 0, 0)
  p.step(30)
  const offered = p.play.offered
  check('flying at the gable house, its ridge is offered', offered?.kind === 'roof' && offered.ridge !== undefined, offered?.kind ?? 'none')
  p.controls.actionPresses++
  p.step()
  const flight = runUntil(p, () => p.play.mode !== 'approach', 20)
  const walker = p.play.walker
  check('it lands on the ridge', p.play.mode === 'ground' && Math.abs(walker.y - ridgeY) < 0.005 && Math.abs(walker.z - g.z) < 0.01, `${p.play.mode}, ${cm(walker.y - ridgeY)} off the ridge's height`)
  check('no jump in place through the approach (under 6 cm a frame)', flight.jump < 0.06, cm(flight.jump))
  const settle = runUntil(p, () => false, 1.5)
  check('no jump settling onto its feet (under 3 cm a frame)', settle.jump < 0.03, cm(settle.jump))
  const line = standingSurface(village('water'), p.play.spot!).line
  const placed = walker.feet.every((f) => Math.abs(f.y - surfaceAt(f.x, f.z)) < 1e-4 && f.y > ridgeY - 0.1)
  check('each foot stands on the roof under it', placed, walker.feet.map((f) => cm(ridgeY - f.y)).join(' and ') + " under the cap's top")
  check('the ridge is the line it walks along', line !== undefined && Math.abs(line.dirZ) < 1e-3)
  // Flight's floor here stands 0.9 m over the ridge; the standing camera keeps to the roof instead, low beside the eagle,
  // once it has eased back out from the landing.
  runUntil(p, () => false, 2)
  const cam = p.camera.position
  const look = p.play.frame.y + EAGLE_CAMERA.orbitLookUp
  const far = Math.hypot(cam.x - p.play.frame.x, cam.y - look, cam.z - p.play.frame.z)
  check('standing, the camera stays at its distance, low beside the eagle, under flight\'s floor', far > EAGLE_CAMERA.orbitDistance - 0.05 && cam.y - look < 0.5 && cam.y < floorAt(cam.x, cam.z), `${far.toFixed(2)} m away, ${cm(cam.y - look)} over the eagle's middle, ${cm(floorAt(cam.x, cam.z) - cam.y)} under flight's floor`)
  // A jump is a sudden change in the camera's step from one frame to the next; a steady swing is not.
  let camJump = 0
  let step = { x: 0, y: 0, z: 0 }
  const watch = (first: boolean): void => {
    const was = { x: cam.x, y: cam.y, z: cam.z }
    p.step()
    const now = { x: cam.x - was.x, y: cam.y - was.y, z: cam.z - was.z }
    if (!first) camJump = Math.max(camJump, Math.hypot(now.x - step.x, now.y - step.y, now.z - step.z))
    step = now
  }
  for (let t = 0; t < 0.5; t += DT) watch(t === 0)
  const resting = camJump
  p.play.takeOff()
  const kind = p.play.takeoffKind
  for (let t = 0; t < 4; t += DT) watch(false)
  // The camera kept over flight's floor all along changed its step by 2.7 cm here, from the switch of framing.
  check('taking off, the camera eases from the roof to flight\'s floor with no jump (its step changes under 3 cm a frame)', resting < 0.002 && camJump < 0.03, `${cm(camJump)}, at rest ${cm(resting)}`)
  const lift = runUntil(p, () => p.play.mode !== 'takeoff', 6)
  check('it takes off from the ridge into flight with no jump', p.play.mode === 'flight' && lift.jump < 0.06, `${kind}, ${cm(lift.jump)}`)
  const after = runUntil(p, () => false, 0.5)
  check('flight takes over with no jump', after.jump < 0.06, cm(after.jump))
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall roof landing checks passed')
