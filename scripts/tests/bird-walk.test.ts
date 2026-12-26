/**
 * The eagle walking in Node: speed, feet that never slide while planted
 * and swing in turn, feet on the surface on uneven ground, a stop at an
 * edge and before a step too high, a hop up onto that step, water refused,
 * turning round, and the feet settling at rest. Run with `npm run test:bird`.
 */
import { RUN, WALK, Walker, type Surface } from '../../app/engine/bird/walk'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}
const DT = 1 / 60

function surface(height: (x: number, z: number) => number, blocked: (x: number, z: number) => boolean = () => false): Surface {
  return { heightAt: height, blocked }
}

interface Run { slides: number; swings: number[]; worstReach: number; offSurface: number; worstRoll: number }

/** Walks `seconds` with the stick at (x, z), tracking the feet. */
function walk(w: Walker, s: Surface, seconds: number, x: number, z: number, hopAt = -1, running = false): Run {
  const run: Run = { slides: 0, swings: [], worstReach: 0, offSurface: 0, worstRoll: 0 }
  let last = w.feet.map((f) => ({ x: f.x, y: f.y, z: f.z, swing: f.swing }))
  let hopped = false
  for (let t = 0; t < seconds; t += DT) {
    const hop = !hopped && hopAt >= 0 && t >= hopAt
    if (hop) hopped = true
    w.step({ x, z, hop, run: running }, s, DT)
    w.feet.forEach((f, i) => {
      const was = last[i]!
      if (w.hop < 0 && was.swing === 0 && f.swing === 0 && Math.hypot(f.x - was.x, f.y - was.y, f.z - was.z) > 1e-6) run.slides++
      if (was.swing === 0 && f.swing > 0) run.swings.push(i)
      if (w.hop < 0) run.worstReach = Math.max(run.worstReach, Math.hypot(f.x - w.x, f.z - w.z))
      if (w.hop < 0 && f.swing === 0) run.offSurface = Math.max(run.offSurface, Math.abs(f.y - s.heightAt(f.x, f.z)))
    })
    run.worstRoll = Math.max(run.worstRoll, Math.abs(w.roll))
    last = w.feet.map((f) => ({ x: f.x, y: f.y, z: f.z, swing: f.swing }))
  }
  return run
}

const flat = surface(() => 0)
{
  const w = new Walker()
  w.place(flat, 0, 0, 0)
  const run = walk(w, flat, 3, 0, 1)
  check('walks 2.4 to 3.0 m in 3 s at full stick (about 1 m/s)', w.z > 2.4 && w.z < 3.0, `${w.z.toFixed(2)} m`)
  check('planted feet never slide', run.slides === 0, `${run.slides} frames`)
  check('the feet swing in turn', run.swings.length >= 8 && run.swings.every((s, i) => i === 0 || s !== run.swings[i - 1]), run.swings.join(''))
  // A long stride lands each foot about a quarter of a metre ahead of its hip, beside the body's middle.
  check('the feet stay within the legs\' reach (0.3 m)', run.worstReach < 0.3, `${run.worstReach.toFixed(3)} m`)
  check('the body sways over the supporting foot, under 9 degrees', run.worstRoll > 0.01 && run.worstRoll < 0.157, `${(run.worstRoll * 180 / Math.PI).toFixed(1)} degrees`)
  walk(w, flat, 1.5, 0, 0)
  const rest = w.feet.map((f, i) => Math.hypot(f.x - (i === 0 ? WALK.hipWidth : -WALK.hipWidth) - w.x, f.z - w.z))
  check('stopped, the feet settle side by side', Math.max(...rest) < WALK.settle + 0.005, rest.map((r) => r.toFixed(3)).join(', '))
}

// Shift: running at about 2.5 m/s in leaps from one foot to the other, never sliding.
{
  const w = new Walker()
  w.place(flat, 0, 0, 0)
  walk(w, flat, 1, 0, 1, -1, true)
  const from = w.z
  let together = 0
  let apart = 0
  let worstBody = 0
  let lowestBody = Infinity
  const landings: number[] = []
  const run: Run = { slides: 0, swings: [], worstReach: 0, offSurface: 0, worstRoll: 0 }
  let last = w.feet.map((f) => ({ x: f.x, y: f.y, z: f.z, swing: f.swing }))
  for (let t = 0; t < 2; t += DT) {
    w.step({ x: 0, z: 1, hop: false, run: true }, flat, DT)
    w.feet.forEach((f, i) => {
      const was = last[i]!
      if (was.swing === 0 && f.swing === 0 && Math.hypot(f.x - was.x, f.y - was.y, f.z - was.z) > 1e-6) run.slides++
      if (f.swing === 0) run.offSurface = Math.max(run.offSurface, Math.abs(f.y))
      run.worstReach = Math.max(run.worstReach, Math.hypot(f.x - w.x, f.z - w.z))
    })
    const [l, r] = w.feet
    if (l.swing > 0 && r.swing > 0) together++
    else if (l.swing === 0 && r.swing === 0) apart++
    const down = w.feet.map((f, i) => last[i]!.swing > 0 && f.swing === 0)
    if (down[0] || down[1]) landings.push(down[0] ? 0 : 1)
    worstBody = Math.max(worstBody, w.bodyY)
    lowestBody = Math.min(lowestBody, w.bodyY)
    last = w.feet.map((f) => ({ x: f.x, y: f.y, z: f.z, swing: f.swing }))
  }
  const speed = (w.z - from) / 2
  check('Shift runs at 2.2 to 2.7 m/s', speed > 2.2 && speed < 2.7, `${speed.toFixed(2)} m/s`)
  check('running, the feet land in turn, one at a time, with both in the air between and never both down', landings.length >= 5 && landings.every((s, i) => i === 0 || s !== landings[i - 1]) && together > 20 && apart === 0, `${landings.join('')}, ${together} frames in the air, ${apart} both down`)
  check('running, planted feet never slide and stand on the ground', run.slides === 0 && run.offSurface < 1e-6, `${run.slides} frames, ${run.offSurface.toFixed(4)} m`)
  check('running, the feet stay within 0.8 m of the body', run.worstReach < 0.8, `${run.worstReach.toFixed(2)} m`)
  // The body runs on bent legs, a little under its standing height, and flies an arc from each landing's dip.
  check('running, the body rises in each leap', worstBody - lowestBody > RUN.bounce && w.running, `${(worstBody - lowestBody).toFixed(3)} m from the dip to the top`)
  walk(w, flat, 1.5, 0, 1)
  check('let go of Shift, it walks again', !w.running && w.speed < WALK.speed + 0.05, `${w.speed.toFixed(2)} m/s`)
}

// Uneven ground: the planted feet stand on the surface.
{
  const bumps = surface((x, z) => 0.05 * Math.sin(x * 9) + 0.04 * Math.cos(z * 7))
  const w = new Walker()
  w.place(bumps, 0, 0, 0.6)
  const run = walk(w, bumps, 4, 0.5, 0.8)
  check('on uneven ground the planted feet stand on it (within 2 mm)', run.offSurface < 0.002, `${(run.offSurface * 1000).toFixed(1)} mm`)
  check('and never slide', run.slides === 0)
}

// An edge: a 3 m drop past z = 1.
{
  const ledge = surface((_x, z) => (z > 1 ? -3 : 0))
  const w = new Walker()
  w.place(ledge, 0, 0, 0)
  walk(w, ledge, 5, 0, 1)
  check('stops at an edge instead of walking off', w.z < 1 && w.y === 0 && w.blocked, `${w.z.toFixed(2)} m`)
}

// A 0.4 m step at z = 0.6: too high to walk up, but a hop takes it.
{
  const step = surface((_x, z) => (z > 0.6 ? 0.4 : 0))
  const w = new Walker()
  w.place(step, 0, 0, 0)
  walk(w, step, 3, 0, 1)
  check('a 0.4 m step stops the walk', w.y === 0 && w.z < 0.6, `${w.z.toFixed(2)} m`)
  let worstJump = 0
  let lastY = w.y
  for (let t = 0; t < 1.2; t += DT) {
    w.step({ x: 0, z: 0, hop: t === 0 }, step, DT)
    worstJump = Math.max(worstJump, Math.abs(w.y - lastY))
    lastY = w.y
  }
  check('a hop takes it', w.y === 0.4 && w.hop < 0, `y ${w.y.toFixed(2)}`)
  check('the hop flies a smooth arc (under 6 cm a frame)', worstJump < 0.06, `${(worstJump * 100).toFixed(1)} cm`)
  const wall = surface((_x, z) => (z > 0.3 ? 2 : 0))
  const v = new Walker()
  v.place(wall, 0, 0, 0)
  v.step({ x: 0, z: 1, hop: true }, wall, DT)
  check('a 2 m wall is too high to hop', v.hop < 0)
}

// Water ahead.
{
  const pond = surface(() => 0, (_x, z) => z > 0.8)
  const w = new Walker()
  w.place(pond, 0, 0, 0)
  walk(w, pond, 4, 0, 1)
  check('stops at water', w.z < 0.8 && w.blocked, `${w.z.toFixed(2)} m`)
}

// Turning round: asked to walk back, it turns first, then walks.
{
  const w = new Walker()
  w.place(flat, 0, 0, 0)
  const run = walk(w, flat, 0.4, 0, -1)
  check('asked to walk behind, it turns before walking off', w.z > -0.15, `${w.z.toFixed(2)} m, heading ${(w.heading * 180 / Math.PI).toFixed(0)}`)
  walk(w, flat, 3, 0, -1)
  check('then walks that way', w.z < -0.8 && Math.abs(Math.abs(w.heading) - Math.PI) < 0.05, `${w.z.toFixed(2)} m`)
  check('turning in place shuffles its feet without sliding', run.slides === 0)
}

if (failures > 0) {
  console.log(`\n${failures} walk check(s) failed`)
  process.exit(1)
}
console.log('\nall walk checks passed')
