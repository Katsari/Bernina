/**
 * The eagle's gait in Node, measured on the drawn legs: long strides at a
 * low cadence, a high foot lift, a deep fold and full extension at the
 * intertarsal joint (the visible backward knee), feet reaching well ahead of
 * and behind the hips; a run in leaps from one foot to the other with long
 * airborne phases; the same strides
 * at 30 and 144 frames a second; and no jumps of the body or the feet from
 * one frame to the next, through stand, walk, run, walk and stop; and a
 * ground camera that does not bounce with the run.
 * Run with `npm run test:bird`.
 */
import { EagleCameraRig } from '../../app/engine/bird/camera-rig'
import { createEagleState } from '../../app/engine/bird/flight'
import { GroundAnimator, NO_EXTRAS } from '../../app/engine/bird/ground-animator'
import { forwardKinematics, solvePose, STAND_HEIGHT } from '../../app/engine/bird/pose'
import { SKELETON, jointIndex } from '../../app/engine/bird/skeleton'
import { Walker, type Surface, type WalkInput } from '../../app/engine/bird/walk'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}
const TO_DEG = 180 / Math.PI
const flat: Surface = { heightAt: () => 0, blocked: () => false }
const KNEE = jointIndex('tibiaL')
const ANKLE = jointIndex('tarsusL')
const BALL = jointIndex('toeL3_0')
const HIP = jointIndex('femurL')

interface Gait {
  /** Left foot touchdown to touchdown, metres, averaged over the last strides. */
  stride: number
  /** Strides a second. */
  cadence: number
  /** Highest a swinging foot rises over the ground, metres. */
  lift: number
  /** Intertarsal angle between the tibiotarsus and the tarsus, least and most, degrees; 180 is straight. */
  bendLeast: number
  bendMost: number
  /** Frames the joint bent the wrong way, heel forward. */
  wrongWay: number
  /** Drawn ball of the left foot ahead of its hip, least and most, metres. */
  reachBack: number
  reachAhead: number
  /** Share of the time with both feet in the air. */
  airborne: number
  /** Body height range and its largest vertical acceleration, metres and m/s². */
  bob: number
  bodyAcc: number
  rollMost: number
  slides: number
  shortfall: number
}

/** Walks (or runs) straight at full stick for `seconds` at `fps`, measuring after the first 1.5 s. */
function measure(run: boolean, fps: number, seconds = 5): Gait {
  const dt = 1 / fps
  const w = new Walker()
  w.place(flat, 0, 0, 0)
  const animator = new GroundAnimator()
  const local = new Float32Array(SKELETON.length * 4)
  const g: Gait = { stride: 0, cadence: 0, lift: 0, bendLeast: 180, bendMost: 0, wrongWay: 0, reachBack: 0, reachAhead: 0, airborne: 0, bob: 0, bodyAcc: 0, rollMost: 0, slides: 0, shortfall: 0 }
  const plants: { t: number; z: number }[] = []
  const heights: number[] = []
  let lowest = Infinity
  let highest = -Infinity
  let last = w.feet.map((f) => ({ x: f.x, y: f.y, z: f.z, swing: f.swing }))
  let frames = 0
  let air = 0
  for (let i = 0; i < seconds * fps; i++) {
    const t = i * dt
    w.step({ x: 0, z: 1, hop: false, run }, flat, dt)
    const pose = animator.update(w, dt, NO_EXTRAS)
    if (last[0]!.swing > 0 && w.feet[0].swing === 0) plants.push({ t, z: w.feet[0].z })
    w.feet.forEach((f, side) => {
      const was = last[side]!
      if (was.swing === 0 && f.swing === 0 && Math.hypot(f.x - was.x, f.y - was.y, f.z - was.z) > 1e-6) g.slides++
    })
    last = w.feet.map((f) => ({ x: f.x, y: f.y, z: f.z, swing: f.swing }))
    if (t < 1.5) continue
    frames++
    if (w.feet[0].swing > 0 && w.feet[1].swing > 0) air++
    const world = forwardKinematics(solvePose(pose, local))
    const at = (j: number) => [world.positions[j * 3 + 1]!, world.positions[j * 3 + 2]!] as const
    const [ky, kz] = at(KNEE)
    const [ay, az] = at(ANKLE)
    const [by, bz] = at(BALL)
    const [, hz] = at(HIP)
    // Both bones in the side plane: up the shin from the ankle, and down the tarsus to the ball.
    const shin = Math.atan2(kz - az, ky - ay)
    const tarsus = Math.atan2(bz - az, by - ay)
    let open = (tarsus - shin) * TO_DEG
    if (open < 0) open += 360
    if (open > 180) g.wrongWay++
    g.bendLeast = Math.min(g.bendLeast, open)
    g.bendMost = Math.max(g.bendMost, Math.min(open, 360 - open))
    g.reachBack = Math.min(g.reachBack, bz - hz)
    g.reachAhead = Math.max(g.reachAhead, bz - hz)
    g.lift = Math.max(g.lift, w.feet[0].y)
    g.rollMost = Math.max(g.rollMost, Math.abs(w.roll) * TO_DEG)
    if (w.feet[0].swing === 0 || w.feet[1].swing === 0) g.shortfall = Math.max(g.shortfall, animator.shortfall)
    const body = w.y + w.bodyY
    heights.push(body)
    lowest = Math.min(lowest, body)
    highest = Math.max(highest, body)
  }
  for (let i = 2; i < heights.length; i++) g.bodyAcc = Math.max(g.bodyAcc, Math.abs(heights[i]! - 2 * heights[i - 1]! + heights[i - 2]!) / (dt * dt))
  g.bob = highest - lowest
  g.airborne = air / frames
  const recent = plants.slice(-4)
  g.stride = (recent[recent.length - 1]!.z - recent[0]!.z) / (recent.length - 1)
  g.cadence = (recent.length - 1) / (recent[recent.length - 1]!.t - recent[0]!.t)
  return g
}

const fmt = (x: number, d = 3) => x.toFixed(d)

// Walking at full stick. Before this gait: 0.25 m strides at 4 a second, a 5 cm lift, the joint between 53 and 115 degrees, the foot never ahead of the hip.
{
  const g = measure(false, 60)
  check('walking, strides of 0.55 m or more', g.stride >= 0.55, `${fmt(g.stride)} m`)
  check('walking, 2 strides a second or fewer', g.cadence <= 2, `${fmt(g.cadence, 2)} a second`)
  check('walking, the foot lifts 7 cm or more', g.lift >= 0.07, `${fmt(g.lift)} m`)
  check('walking, the intertarsal joint folds to 60 degrees or less in the swing and opens to 140 or more', g.bendLeast <= 60 && g.bendMost >= 140, `${fmt(g.bendLeast, 0)} to ${fmt(g.bendMost, 0)} degrees`)
  check('walking, the joint never bends the wrong way', g.wrongWay === 0, `${g.wrongWay} frames`)
  check('walking, the foot reaches 0.2 m ahead of its hip and 0.13 m behind', g.reachAhead >= 0.2 && g.reachBack <= -0.13, `${fmt(g.reachBack)} to ${fmt(g.reachAhead)} m`)
  check('walking, the legs reach the planted feet (short under 5 mm)', g.shortfall < 0.005, `${fmt(g.shortfall * 1000, 1)} mm`)
  check('walking, the body rocks 3 to 9 degrees over the supporting foot', g.rollMost >= 3 && g.rollMost <= 9, `${fmt(g.rollMost, 1)} degrees`)
  check('walking, a gentle bob (under 2.5 cm) with no snap (under 6 m/s²)', g.bob < 0.025 && g.bodyAcc < 6, `${fmt(g.bob)} m, ${fmt(g.bodyAcc, 1)} m/s²`)
  check('walking, planted feet never slide', g.slides === 0, `${g.slides} frames`)
}

// Running with Shift: leaps from one foot to the other.
{
  const g = measure(true, 60)
  check('running, 1.4 m or more a stride (two leaps)', g.stride >= 1.4, `${fmt(g.stride)} m`)
  check('running, both feet in the air 55 % of the time or more', g.airborne >= 0.55, `${fmt(g.airborne * 100, 0)} %`)
  check('running, the body rises and falls 5 cm or more each leap', g.bob >= 0.05, `${fmt(g.bob)} m`)
  check('running, the joint folds and opens (60 and 140 degrees) the right way', g.bendLeast <= 60 && g.bendMost >= 140 && g.wrongWay === 0, `${fmt(g.bendLeast, 0)} to ${fmt(g.bendMost, 0)} degrees`)
  check('running, the legs reach the planted feet and they never slide', g.shortfall < 0.005 && g.slides === 0, `${fmt(g.shortfall * 1000, 1)} mm, ${g.slides} frames`)
}

// The frame rate changes nothing: the same strides at 30 and 144 frames a second.
for (const run of [false, true]) {
  const at60 = measure(run, 60)
  for (const fps of [30, 144]) {
    const g = measure(run, fps)
    const off = Math.abs(g.stride - at60.stride) / at60.stride
    check(`${run ? 'running' : 'walking'} at ${fps} fps, the stride within 2 % of 60 fps`, off < 0.02, `${fmt(g.stride)} m against ${fmt(at60.stride)} m`)
  }
}

// Stand, walk, run, walk, stop, at 30 and 144 frames a second: no jump of the body or the feet between frames.
for (const fps of [30, 144]) {
  const dt = 1 / fps
  const w = new Walker()
  w.place(flat, 0, 0, 0)
  const plan: [number, WalkInput][] = [[0.5, { x: 0, z: 0, hop: false }], [2.5, { x: 0, z: 1, hop: false }], [5, { x: 0, z: 1, hop: false, run: true }], [7, { x: 0, z: 1, hop: false }], [9, { x: 0, z: 0, hop: false }]]
  let body = { x: w.x, y: w.y + w.bodyY, z: w.z }
  let vy = 0
  let worstBody = 0
  let worstAcc = 0
  let worstFoot = 0
  let worstRoll = 0
  let slides = 0
  let last = w.feet.map((f) => ({ x: f.x, y: f.y, z: f.z, swing: f.swing }))
  let roll = w.roll
  for (let t = 0; t < 9; t += dt) {
    w.step(plan.find(([end]) => t < end)![1], flat, dt)
    const now = { x: w.x, y: w.y + w.bodyY, z: w.z }
    const v = Math.hypot(now.x - body.x, now.y - body.y, now.z - body.z) / dt
    worstBody = Math.max(worstBody, v)
    const nvy = (now.y - body.y) / dt
    worstAcc = Math.max(worstAcc, Math.abs(nvy - vy) / dt)
    vy = nvy
    body = now
    worstRoll = Math.max(worstRoll, Math.abs(w.roll - roll) / dt)
    roll = w.roll
    w.feet.forEach((f, side) => {
      const was = last[side]!
      const moved = Math.hypot(f.x - was.x, f.y - was.y, f.z - was.z)
      worstFoot = Math.max(worstFoot, moved / dt)
      if (was.swing === 0 && f.swing === 0 && moved > 1e-6) slides++
    })
    last = w.feet.map((f) => ({ x: f.x, y: f.y, z: f.z, swing: f.swing }))
  }
  // Running at 2.5 m/s the body moves under 3 m/s; a swinging foot peaks near 5 m/s walking and 7.5 m/s hurrying into a run; each landing decelerates the body by about 1.5 g.
  check(`stand, walk, run, walk, stop at ${fps} fps: the body moves under 3 m/s every frame`, worstBody < 3, `${fmt(worstBody, 2)} m/s`)
  check(`... its vertical acceleration stays under 20 m/s², so no snap`, worstAcc < 20, `${fmt(worstAcc, 1)} m/s²`)
  check(`... the feet move under 8 m/s every frame`, worstFoot < 8, `${fmt(worstFoot, 2)} m/s`)
  // The steady rock of 6.3 degrees each way at 1.6 strides a second turns at most about 63 degrees a second.
  check(`... the body rolls under 80 degrees a second`, worstRoll * TO_DEG < 80, `${fmt(worstRoll * TO_DEG, 0)} degrees a second`)
  check(`... planted feet never slide`, slides === 0, `${slides} frames`)
  check(`... and it ends standing`, w.gait === 'still' && Math.abs(w.bodyY - STAND_HEIGHT) < 0.002, `${w.gait}, ${fmt(w.bodyY)} m`)
}

// Running, the ground camera keeps its height: the body rises and falls 6 cm a leap, the view under 3 cm.
{
  const dt = 1 / 60
  const w = new Walker()
  w.place(flat, 0, 0, 0)
  const rig = new EagleCameraRig()
  const s = createEagleState(0, STAND_HEIGHT, 0, 0, 0)
  const focus = { mode: 'ground' as const, spot: null, orbitYaw: 0, orbitPitch: 0, walkHeading: 0 as number | null, gaitBob: 0 }
  let low = Infinity
  let high = -Infinity
  for (let t = 0; t < 5; t += dt) {
    w.step({ x: 0, z: 1, hop: false, run: true }, flat, dt)
    s.x = w.x
    s.z = w.z
    s.y = w.y + w.bodyY
    focus.gaitBob = w.bodyY - STAND_HEIGHT
    const pose = rig.update(s, 0, dt, () => -10, focus)
    if (t > 2) {
      low = Math.min(low, pose.lookY)
      high = Math.max(high, pose.lookY)
    }
  }
  check('running, the ground camera rises and falls under 3 cm', high - low < 0.03, `${((high - low) * 100).toFixed(1)} cm`)
}

if (failures > 0) {
  console.log(`\n${failures} gait check(s) failed`)
  process.exit(1)
}
console.log('\nall gait checks passed')
