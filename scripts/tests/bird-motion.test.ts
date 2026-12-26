/**
 * The golden eagle's animation in Node: the wingbeat cycle (smooth, closing
 * on itself, the wrist folding on the upstroke), no joint jumping between
 * frames through glides, turns, climbs, brakes, stoops and pull-outs, the
 * head held level in a bank, and the wings folded in the stoop.
 * Run with `npm run test:bird`.
 */
import { EagleAnimator, strokeWing } from '../../app/engine/bird/animator'
import { EAGLE_CAMERA, EagleCameraRig } from '../../app/engine/bird/camera-rig'
import { FeatherFlutter, type FlutterInput } from '../../app/engine/bird/flutter'
import { EAGLE } from '../../app/engine/bird/anatomy'
import { NO_INPUT, bodyPitch, createEagleState, stepEagle, type EagleInput, type FlightWorld } from '../../app/engine/bird/flight'
import { POSES, forwardKinematics, pointOnJoint, solvePose, type BirdPose, type JointWorld } from '../../app/engine/bird/pose'
import { PRIMARY_BIND_ANGLE, SKELETON, featherBindDirection, jointIndex } from '../../app/engine/bird/skeleton'
import { quatAxisAngle, quatMul, quatRotate, type Quat } from '../../app/engine/bird/vec'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const DT = 1 / 60
const DEG = Math.PI / 180
const flat: FlightWorld = {
  heightAt: () => 0, floorAt: () => 0, sun: { x: 0, y: 0.8, z: 0.6 }, windDirection: { x: 1, z: 0 }, windSpeed: 0,
  time: 0, elevationOffset: 2000, half: 1e6,
}

/** The tip of the outermost primary, bird frame. */
function wingtip(world: JointWorld, side: 'L' | 'R'): [number, number, number] {
  const j = jointIndex(`primary${side}10`)
  const s = side === 'L' ? 1 : -1
  const dir = featherBindDirection(s, PRIMARY_BIND_ANGLE[9]!)
  const head = SKELETON[j]!.head
  const length = EAGLE.primaries[9]!
  return pointOnJoint(world, j, [head[0] + dir[0] * length, head[1] + dir[1] * length, head[2] + dir[2] * length])
}
const span = (pose: BirdPose): number => {
  const w = forwardKinematics(solvePose(pose))
  return Math.abs(wingtip(w, 'L')[0]) + Math.abs(wingtip(w, 'R')[0])
}

// The wingbeat cycle.
{
  const a = strokeWing(0, { ...POSES.glide.wingL })
  const b = strokeWing(0.99999, { ...POSES.glide.wingL })
  check('the beat closes on itself', Math.abs(a.lift - b.lift) < 0.01 && Math.abs(a.wrist - b.wrist) < 0.01)
  let worst = 0
  let prev = strokeWing(0, { ...POSES.glide.wingL })
  for (let i = 1; i <= 1000; i++) {
    const next = strokeWing(i / 1000, { ...POSES.glide.wingL })
    worst = Math.max(worst, Math.abs(next.lift - prev.lift), Math.abs(next.wrist - prev.wrist), Math.abs(next.elbow - prev.elbow))
    prev = next
  }
  check('no corner in the beat (under 0.8 degrees a thousandth of a beat)', worst < 0.8, worst.toFixed(3))
  const top = strokeWing(0, { ...POSES.glide.wingL })
  const bottom = strokeWing(0.5, { ...POSES.glide.wingL })
  check('the stroke sweeps 60 to 90 degrees at the shoulder', top.lift - bottom.lift > 60 && top.lift - bottom.lift < 90, `${(top.lift - bottom.lift).toFixed(0)} degrees`)
  const down = { ...POSES.glide, wingL: strokeWing(0.24, { ...POSES.glide.wingL }), wingR: strokeWing(0.24, { ...POSES.glide.wingL }) }
  const up = { ...POSES.glide, wingL: strokeWing(0.7, { ...POSES.glide.wingL }), wingR: strokeWing(0.7, { ...POSES.glide.wingL }) }
  check('the wrist folds on the upstroke: span under 80 % of the downstroke', span(up) < 0.8 * span(down), `${span(up).toFixed(2)} against ${span(down).toFixed(2)} m`)
}

/** Flies a script and animates every frame; `each` sees the pose and flight. */
function animate(script: (t: number) => EagleInput, seconds: number, each: (pose: BirdPose, local: Float32Array, s: ReturnType<typeof createEagleState>, t: number) => void, dt = DT): void {
  const s = createEagleState(0, 1500, 0, 0)
  const animator = new EagleAnimator()
  animator.reset(s)
  const local = new Float32Array(SKELETON.length * 4)
  for (let t = 0; t < seconds; t += dt) {
    stepEagle(s, script(t), flat, dt)
    const pose = animator.update(s, dt, { turbulence: 0.4, look: null })
    solvePose(pose, local)
    each(pose, local, s, t)
  }
}

// No joint jumps: sampled at 240 Hz, where a smooth motion moves a quarter of what it does in a 60 fps frame and a jump does not shrink.
{
  const script = (t: number): EagleInput => {
    if (t < 4) return NO_INPUT
    if (t < 9) return { ...NO_INPUT, turn: 0.8 }
    if (t < 10) return { ...NO_INPUT, turn: -1 }
    if (t < 16) return { ...NO_INPUT, pitch: 1 }
    if (t < 20) return { ...NO_INPUT, brake: 1, turn: 0.5 }
    if (t < 29) return { ...NO_INPUT, dive: true, pitch: -0.5 }
    if (t < 36) return NO_INPUT
    return { ...NO_INPUT, flap: 1, turn: Math.sin(t) }
  }
  const prev = new Float32Array(SKELETON.length * 4)
  let first = true
  let worstWing = 0
  let worstBody = 0
  let worstName = ''
  animate(script, 45, (_pose, local) => {
    if (!first) {
      for (let j = 0; j < SKELETON.length; j++) {
        const dot = Math.abs(prev[j * 4]! * local[j * 4]! + prev[j * 4 + 1]! * local[j * 4 + 1]! + prev[j * 4 + 2]! * local[j * 4 + 2]! + prev[j * 4 + 3]! * local[j * 4 + 3]!)
        const angle = 2 * Math.acos(Math.min(1, dot)) / DEG
        const wing = ['shoulder', 'humerus', 'ulna', 'hand', 'digit', 'alula', 'primary', 'secondary', 'tertial'].includes(SKELETON[j]!.group)
        if (wing && angle > worstWing) worstWing = angle
        if (!wing && angle > worstBody) {
          worstBody = angle
          worstName = SKELETON[j]!.name
        }
      }
    }
    prev.set(local)
    first = false
  }, 1 / 240)
  // The fastest real motion is the hand folding through the upstroke at 2.8 beats a second, about 1,700 degrees a second.
  check('wing joints turn under 8 degrees in 1/240 s, beats included', worstWing < 8, worstWing.toFixed(2))
  check('body, head, tail and leg joints turn under 1.5 degrees in 1/240 s', worstBody < 1.5, `${worstBody.toFixed(2)} (${worstName})`)
}

// The head holds the horizon in a bank.
{
  let bank = 0
  let headRoll = 0
  animate(() => ({ ...NO_INPUT, turn: 0.9 }), 8, (_pose, local, s) => {
    const world = forwardKinematics(local)
    const j = jointIndex('head')
    const q: Quat = [world.rotations[j * 4]!, world.rotations[j * 4 + 1]!, world.rotations[j * 4 + 2]!, world.rotations[j * 4 + 3]!]
    // The bank turns the whole bird about its forward axis; right wing down turns +Y toward -X.
    const banked = quatMul(quatAxisAngle([0, 0, 1], s.bank), q)
    const right = quatRotate(banked, [-1, 0, 0])
    bank = s.bank / DEG
    headRoll = Math.asin(Math.max(-1, Math.min(1, -right[1]))) / DEG
  })
  check('a banked turn of 35 degrees or more', bank > 35, bank.toFixed(0))
  check('the head stays within 12 degrees of level', Math.abs(headRoll) < 12, `${headRoll.toFixed(1)} degrees`)
}

// Folded in the stoop, open in the glide.
{
  let glideSpan = 0
  let diveSpan = 0
  animate((t) => ({ ...NO_INPUT, dive: t > 3 }), 8, (pose, _local, _s, t) => {
    if (Math.abs(t - 2.5) < DT / 2) glideSpan = span(pose)
    if (t > 7.9) diveSpan = span(pose)
  })
  check('gliding span 1.8 to 2.3 m', glideSpan > 1.8 && glideSpan < 2.3, glideSpan.toFixed(2))
  check('the stoop folds the span under 0.9 m', diveSpan < 0.9, diveSpan.toFixed(2))
}

// The cameras over steep ground with random input: never under the floor, never behind a wall, never jumping.
{
  const rugged = (x: number, z: number): number => 700 * Math.sin(x / 310) * Math.cos(z / 420) + 260 * Math.abs(Math.sin(x / 95 + z / 140))
  const w: FlightWorld = { ...flat, heightAt: rugged, floorAt: rugged, windSpeed: 5, half: 6000 }
  for (const view of ['follow', 'back'] as const) {
    const s = createEagleState(0, rugged(0, 0) + 80, 0, 0.3)
    const rig = new EagleCameraRig()
    rig.setView(view)
    let seed = 11
    const random = (): number => {
      seed = (seed * 16807) % 2147483647
      return seed / 2147483647
    }
    let input: EagleInput = NO_INPUT
    let next = 0
    let lowest = Infinity
    let blocked = 0
    let worstJump = 0
    let worstTurn = 0
    let nearest = Infinity
    let farthest = 0
    let px = NaN
    let py = 0
    let pz = 0
    let pdx = 0
    let pdy = 0
    let pdz = 0
    for (let t = 0; t < 300; t += DT) {
      if (t >= next) {
        next = t + 0.5 + random() * 3
        input = { turn: random() * 2 - 1, pitch: random() * 2 - 1.2, flap: 0, brake: random() < 0.2 ? 1 : 0, dive: random() < 0.3 }
      }
      stepEagle(s, input, w, DT)
      const cam = rig.update(s, bodyPitch(s), DT, rugged)
      lowest = Math.min(lowest, cam.y - rugged(cam.x, cam.z))
      const gap = Math.hypot(cam.x - s.x, cam.y - s.y, cam.z - s.z)
      nearest = Math.min(nearest, gap)
      farthest = Math.max(farthest, gap)
      if (view === 'follow') {
        for (let i = 1; i < 8; i++) {
          const f = i / 8
          const x = s.x + (cam.x - s.x) * f
          const z = s.z + (cam.z - s.z) * f
          if (s.y + (cam.y - s.y) * f < rugged(x, z)) {
            blocked++
            break
          }
        }
      }
      const dx = cam.lookX - cam.x
      const dy = cam.lookY - cam.y
      const dz = cam.lookZ - cam.z
      const n = Math.hypot(dx, dy, dz)
      if (!Number.isNaN(px)) {
        // The camera's own move, less the eagle's.
        worstJump = Math.max(worstJump, Math.hypot(cam.x - px - s.vx * DT, cam.y - py - s.vy * DT, cam.z - pz - s.vz * DT))
        worstTurn = Math.max(worstTurn, Math.acos(Math.min(1, (dx * pdx + dy * pdy + dz * pdz) / n)) / DEG)
      }
      px = cam.x
      py = cam.y
      pz = cam.z
      pdx = dx / n
      pdy = dy / n
      pdz = dz / n
    }
    const gap = view === 'follow' ? EAGLE_CAMERA.floorGap : EAGLE_CAMERA.mountFloorGap
    check(`${view}: never closer to the floor than ${gap} m`, lowest >= gap - 1e-6, `${lowest.toFixed(2)} m`)
    if (view === 'follow') {
      check('follow: ground never between the camera and the eagle', blocked === 0, `${blocked} frames`)
      check('follow: 1 to 10 m from the eagle', nearest > 1 && farthest < 10, `${nearest.toFixed(1)} to ${farthest.toFixed(1)} m`)
    } else {
      check('back: on the eagle\'s back, within 0.8 m of its middle', farthest < 0.8, `${farthest.toFixed(2)} m`)
    }
    check(`${view}: never jumps more than 0.7 m a frame beyond the eagle's own move`, worstJump < 0.7, `${worstJump.toFixed(2)} m`)
    check(`${view}: the view turns under 6 degrees a frame`, worstTurn < 6, `${worstTurn.toFixed(2)} degrees`)
  }
}

// The follow camera frames the gliding eagle as a character: its span a fifth to a quarter of a 16:9 frame.
{
  const s = createEagleState(0, 800, 0, 0)
  const rig = new EagleCameraRig()
  let cam = rig.update(s, bodyPitch(s), DT, flat.floorAt)
  for (let t = 0; t < 8; t += DT) {
    stepEagle(s, NO_INPUT, flat, DT)
    cam = rig.update(s, bodyPitch(s), DT, flat.floorAt)
  }
  const depth = Math.hypot(cam.x - s.x, cam.y - s.y, cam.z - s.z)
  const halfWidth = Math.tan((cam.fov * DEG) / 2) * (16 / 9) * depth
  const share = span(POSES.glide) / (2 * halfWidth)
  check('follow: the gliding eagle spans 20 to 28 % of the frame width', share > 0.2 && share < 0.28, `${(share * 100).toFixed(1)} %`)
}

// The fingers and the tail's edges move with the air, each on its own.
{
  const run = (input: FlutterInput, seconds = 6): { most: number; tail: number; jump: number; series: number[][] } => {
    const f = new FeatherFlutter()
    const dt = 1 / 240
    let most = 0
    let tail = 0
    let jump = 0
    let last: number[] | null = null
    const series: number[][] = [[], []]
    for (let t = 0; t < seconds; t += dt) {
      const o = f.update(dt, input)
      if (t < 2) continue
      const now = Array.from(o.primaryLift)
      most = Math.max(most, ...now.map(Math.abs))
      tail = Math.max(tail, ...Array.from(o.rectrixLift).map(Math.abs))
      if (last) jump = Math.max(jump, ...now.map((v, i) => Math.abs(v - last![i]!)))
      last = now
      series[0]!.push(o.primaryLift[7]!)
      series[1]!.push(o.primaryLift[8]!)
    }
    return { most, tail, jump, series }
  }
  const calm = run({ airspeed: 11, turbulence: 0, load: 1, dive: 0, flap: 0 })
  const storm = run({ airspeed: 25, turbulence: 1, load: 1, dive: 0, flap: 0 })
  const stoop = run({ airspeed: 60, turbulence: 1, load: 1, dive: 1, flap: 0 })
  check('smooth soaring keeps the fingers calm (under 1 degree)', calm.most < 1, `${calm.most.toFixed(2)} degrees`)
  check('fast in a storm the fingers tremble (1.5 to 5 degrees)', storm.most > 1.5 && storm.most < 5, `${storm.most.toFixed(2)} degrees`)
  check('and the tail\'s edges with them (1 to 4 degrees)', storm.tail > 1 && storm.tail < 4, `${storm.tail.toFixed(2)} degrees`)
  check('folded in the stoop they lie still', stoop.most < 0.05, `${stoop.most.toFixed(3)} degrees`)
  check('no jump: under 0.6 degrees in 1/240 s', storm.jump < 0.6, `${storm.jump.toFixed(3)} degrees`)
  const [a, b] = storm.series
  const mean = (v: number[]): number => v.reduce((x, y) => x + y, 0) / v.length
  const ma = mean(a!)
  const mb = mean(b!)
  let cov = 0
  let va = 0
  let vb = 0
  for (let i = 0; i < a!.length; i++) {
    cov += (a![i]! - ma) * (b![i]! - mb)
    va += (a![i]! - ma) ** 2
    vb += (b![i]! - mb) ** 2
  }
  const r = cov / Math.sqrt(va * vb)
  check('neighbouring fingers never move in lockstep (correlation under 0.6)', Math.abs(r) < 0.6, `${r.toFixed(2)}`)
  const loaded = new FeatherFlutter()
  for (let t = 0; t < 3; t += 1 / 60) loaded.update(1 / 60, { airspeed: 20, turbulence: 0, load: 2, dive: 0, flap: 0 })
  check('under 2 g the outer fingers bend up about 3 degrees', loaded.out.primaryLift[8]! > 2.4 && loaded.out.primaryLift[8]! < 4.5 && loaded.out.primaryLift[0]! < 0.5, `${loaded.out.primaryLift[8]!.toFixed(2)} at p9, ${loaded.out.primaryLift[0]!.toFixed(2)} at p1`)
}

// Walking, the standing camera swings round behind the eagle's heading in 1 to 2 s; a mouse turn wins, and following starts again about 2 s after it.
{
  const rig = new EagleCameraRig()
  const floor = () => 0
  const s = createEagleState(0, 0.3, 0, 0, 0)
  const bearing = (p: { x: number; z: number; lookX: number; lookZ: number }) => Math.atan2(p.lookX - p.x, p.lookZ - p.z)
  const off = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))
  const focus = { mode: 'ground' as const, spot: null, orbitYaw: 0, orbitPitch: 0, walkHeading: null as number | null }
  // Standing, looking at the eagle from its front (its heading is 0, the camera looks along pi); the first update settles the change to the ground framing.
  rig.update(s, 0, DT, floor, focus)
  rig.setOrbit(Math.PI, 0.06)
  for (let t = 0; t < 2; t += DT) rig.update(s, 0, DT, floor, focus)
  const standing = bearing(rig.update(s, 0, DT, floor, focus))
  check('standing, the camera never turns by itself', off(standing, Math.PI) < 0.01, `${(off(standing, Math.PI) * 57.3).toFixed(1)} degrees from where it was`)
  focus.walkHeading = 0
  let behindAt = NaN
  let halfAt = NaN
  for (let t = 0; t < 4; t += DT) {
    const b = bearing(rig.update(s, 0, DT, floor, focus))
    if (Number.isNaN(halfAt) && off(b, 0) < Math.PI / 2) halfAt = t
    if (Number.isNaN(behindAt) && off(b, 0) < 0.1) behindAt = t
  }
  check('walking, the camera swings round behind the heading, halfway in under 1 s and behind in 1 to 2.5 s', halfAt < 1 && behindAt >= 1 && behindAt <= 2.5, `halfway at ${halfAt.toFixed(2)} s, behind at ${behindAt.toFixed(2)} s`)
  // The player turns it 90 degrees with the mouse over 0.5 s.
  for (let t = 0; t < 0.5; t += DT) {
    focus.orbitYaw = (Math.PI / 2) * (DT / 0.5)
    rig.update(s, 0, DT, floor, focus)
  }
  focus.orbitYaw = 0
  const turned = bearing(rig.update(s, 0, DT, floor, focus))
  let held = 0
  for (let t = 0; t < 1.8; t += DT) held = Math.max(held, off(bearing(rig.update(s, 0, DT, floor, focus)), turned))
  check('a mouse turn wins while walking, and holds for about 2 s', off(turned, 0) > 1.4 && held < 0.02, `${(off(turned, 0) * 57.3).toFixed(0)} degrees off the heading, moved ${(held * 57.3).toFixed(1)} degrees in 1.8 s`)
  for (let t = 0; t < 4; t += DT) rig.update(s, 0, DT, floor, focus)
  const back = bearing(rig.update(s, 0, DT, floor, focus))
  check('then it follows the heading again', off(back, 0) < 0.1, `${(off(back, 0) * 57.3).toFixed(1)} degrees off`)
  check('the walking follow keeps its timing in EAGLE_CAMERA', EAGLE_CAMERA.walkResume === 2)
}

if (failures > 0) {
  console.log(`\n${failures} motion check(s) failed`)
  process.exit(1)
}
console.log('\nall motion checks passed')
