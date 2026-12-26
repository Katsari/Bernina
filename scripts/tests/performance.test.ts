/**
 * The quality governor on synthetic frame times: a frame costs
 * `base[level] * (0.3 + 0.7 * scale^2)` ms times a heat factor, shown at the next refresh. The
 * 0.3 is the share of a frame that does not shrink with the pixel count.
 * Run with `npm run test:performance`.
 */
import { PerformanceGovernor } from '../../app/engine-webgl/performance'
import { FrameCap, PHONE_FRAME_MS } from '../../app/engine-webgl/frame-cap'
import { allUltraParts, formatUltraParts, parseUltraParts, renderPlan, shaftStrength, TONE_KNEE, toneCurve, ULTRA_SHAFT_GAIN } from '../../app/engine/render-plan'
import { aimShafts, createFinishMaterial, SHAFT_TAPS_HIGH, SHAFT_TAPS_ULTRA } from '../../app/engine-webgl/materials/finish'
import { PerspectiveCamera, Texture, Vector3, type Vector4 } from 'three'
import type { QualityLevel } from '../../app/engine/api/state'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const RANK: Record<QualityLevel, number> = { low: 0, medium: 1, high: 2 }

interface Change {
  at: number
  quality: QualityLevel
  scale: number
  direction: number
}

interface Device {
  /** Frame cost at full scale per level, in ms. */
  base: Record<QualityLevel, number>
  /** Display refresh interval, in ms. */
  refresh: number
  /** Heat factor at session time `t` ms. */
  heat?: (t: number) => number
}

function random(seed: number): () => number {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** @param frame Frame time in ms for the governor's current state and session time. */
function run(governor: PerformanceGovernor, seconds: number, frame: (quality: QualityLevel, scale: number, t: number) => number, start = 0): { changes: Change[]; end: number } {
  const changes: Change[] = []
  let t = start
  let quality = governor.current.quality
  let scale = governor.current.renderScale
  while (t < start + seconds * 1000) {
    const delta = frame(quality, scale, t)
    t += delta
    const report = governor.update(delta)
    if (report.quality !== quality || report.renderScale !== scale) {
      const up = RANK[report.quality] > RANK[quality] || (report.quality === quality && report.renderScale > scale)
      quality = report.quality
      scale = report.renderScale
      changes.push({ at: t, quality, scale, direction: up ? 1 : -1 })
    }
  }
  return { changes, end: t }
}

function closedLoop(device: Device, seed = 1): (quality: QualityLevel, scale: number, t: number) => number {
  const rng = random(seed)
  return (quality, scale, t) => {
    const cost = device.base[quality] * (0.3 + 0.7 * scale * scale) * (device.heat ? device.heat(t) : 1) + (rng() - 0.5)
    return Math.max(device.refresh, Math.ceil(cost / device.refresh) * device.refresh)
  }
}

/** Changes undone within `window` ms. Moving the other dial the other way is adapting, not flicker. */
function flickers(changes: Change[], window = 30_000, start: Change = { at: 0, quality: 'medium', scale: 1, direction: 0 }): number {
  let count = 0
  for (let k = 1; k < changes.length; k++) {
    const before = k >= 2 ? changes[k - 2]! : start
    const back = changes[k]!.quality === before.quality && changes[k]!.scale === before.scale
    if (back && changes[k]!.at - changes[k - 1]!.at < window) count++
  }
  return count
}

function describe(changes: Change[]): string {
  return changes.map((c) => `${(c.at / 1000).toFixed(0)}s ${c.quality}@${c.scale}`).join(', ') || 'none'
}

function state(governor: PerformanceGovernor): string {
  return `${governor.current.quality}@${governor.current.renderScale}`
}

const PHONE_START: Change = { at: 0, quality: 'low', scale: 1, direction: 0 }

{
  const g = new PerformanceGovernor(false)
  check('desktop: starts on medium at full scale', state(g) === 'medium@1', state(g))
  const { changes } = run(g, 60, () => 30)
  console.log(`     desktop sustained slow: ${describe(changes)}`)
  check('desktop slow: the level drops before the scale', changes.length === 3 && changes[0]!.quality === 'low' && changes[0]!.scale === 1, describe(changes))
  check('desktop slow: ends on low at scale 0.75', state(g) === 'low@0.75', state(g))
  check('desktop slow: never steps up', changes.every((c) => c.direction < 0))
}

{
  const g = new PerformanceGovernor(true)
  check('phone: starts on low at full scale', state(g) === 'low@1', state(g))
  const { changes } = run(g, 60, () => 30)
  console.log(`     phone sustained slow: ${describe(changes)}`)
  check('phone slow: ends on low at scale 0.67, one CSS pixel at the 1.5 cap', state(g) === 'low@0.67', state(g))
  check('phone slow: floor within 9 s', changes.at(-1) !== undefined && changes.at(-1)!.at < 9000, `${changes.at(-1)?.at.toFixed(0)} ms`)
  check('phone slow: never steps up', changes.every((c) => c.direction < 0))
}

{
  const g = new PerformanceGovernor(true)
  const { changes } = run(g, 60, () => 9)
  console.log(`     phone 9 ms: ${describe(changes)}`)
  const medium = changes[0]
  const high = changes[1]
  check('9 ms: two changes', changes.length === 2, `${changes.length}`)
  check('9 ms: medium after 8 s of headroom', medium?.quality === 'medium' && medium.at >= 3000 + 8000 && medium.at < 3000 + 8500, `${medium?.at.toFixed(0)} ms`)
  check('9 ms: high only after 16 s more', high?.quality === 'high' && high.at - medium!.at >= 16_000, `${high ? (high.at - medium!.at).toFixed(0) : '-'} ms`)
}

for (const centre of [17, 12]) {
  const rng = random(7)
  const g = new PerformanceGovernor(true)
  const { changes } = run(g, 300, () => centre + (rng() - 0.5) * 8)
  console.log(`     noise around ${centre} ms: ${describe(changes)}`)
  check(`noise ${centre} ms: at most one change in 5 minutes`, changes.length <= 1, `${changes.length}`)
  check(`noise ${centre} ms: no flicker`, flickers(changes, 30_000, PHONE_START) === 0)
}

{
  const g = new PerformanceGovernor(false)
  const stall = (_q: QualityLevel, _s: number, t: number) => (t < 9000 ? 40 : 16.7)
  const during = run(g, 9, stall)
  check('stall: steps down during the stall, detail first', g.current.detail === 'low' && state(g) === 'medium@1', `${state(g)} detail ${g.current.detail}`)
  const after = run(g, 171, stall, during.end)
  const changes = [...during.changes, ...after.changes]
  console.log(`     desktop loading stall, then 60 fps: ${describe(changes)}`)
  check('stall: back to medium at full scale and detail', state(g) === 'medium@1' && g.current.detail === 'medium', `${state(g)} detail ${g.current.detail}`)
  check('stall: never above medium', changes.every((c) => c.quality !== 'high'))
}

{
  const g = new PerformanceGovernor(true)
  const { changes } = run(g, 180, (_q, _s, t) => (t > 4000 && t < 6000 ? 40 : 16.7))
  console.log(`     phone short stall, then 60 fps: ${describe(changes)}`)
  check('phone stall: steps down during the stall', changes.some((c) => c.direction < 0))
  check('phone stall: back to low at full scale', state(g) === 'low@1', state(g))
}

for (const hz of [60, 120]) {
  const device: Device = { base: { low: 14, medium: 30, high: 45 }, refresh: 1000 / hz }
  const fresh = new PerformanceGovernor(true)
  const alone = run(fresh, 600, closedLoop(device))
  console.log(`     reported phone ${hz} Hz from the start: ${describe(alone.changes)}`)
  check(`reported ${hz} Hz: stays on low at full scale`, alone.changes.length === 0 && state(fresh) === 'low@1', state(fresh))

  const g = new PerformanceGovernor(true)
  g.lockQuality('medium')
  const pinned = run(g, 1, closedLoop(device))
  g.unlockQuality()
  const { changes } = run(g, 600, closedLoop(device), pinned.end)
  const drop = changes.find((c) => c.quality === 'low')
  console.log(`     reported phone ${hz} Hz after auto: ${describe(changes)}`)
  check(`reported ${hz} Hz: low within 2 s of auto`, drop !== undefined && drop.at - pinned.end <= 2000, `${drop ? (drop.at - pinned.end).toFixed(0) : '-'} ms`)
  check(`reported ${hz} Hz: never back to medium`, changes.every((c) => c.quality === 'low' || c.direction < 0))
  check(`reported ${hz} Hz: ends on low`, g.current.quality === 'low', state(g))
}

{
  const g = new PerformanceGovernor(true)
  const { changes } = run(g, 600, closedLoop({ base: { low: 17, medium: 30, high: 45 }, refresh: 16.7 }))
  console.log(`     weak 60 Hz phone: ${describe(changes)}`)
  check('weak: stays on low', changes.every((c) => c.quality === 'low') && g.current.quality === 'low', state(g))
  check('weak: at most two failed trials', flickers(changes, 30_000, PHONE_START) <= 2, `${flickers(changes, 30_000, PHONE_START)}`)
  check('weak: settled after 5 minutes', changes.every((c) => c.at < 300_000), describe(changes.filter((c) => c.at >= 300_000)))
}

{
  const g = new PerformanceGovernor(true)
  const { changes } = run(g, 120, closedLoop({ base: { low: 4, medium: 6, high: 9 }, refresh: 1000 / 120 }))
  console.log(`     strong 120 Hz phone: ${describe(changes)}`)
  check('strong: reaches high', state(g) === 'high@1', state(g))
  check('strong: no flicker', flickers(changes, 30_000, PHONE_START) === 0)
}

{
  const heat = (t: number) => (t < 300_000 ? 1 : 2.4)
  const device: Device = { base: { low: 4, medium: 6, high: 9 }, refresh: 1000 / 120, heat }
  const g = new PerformanceGovernor(true)
  const { changes } = run(g, 900, closedLoop(device))
  const before = changes.filter((c) => c.at < 300_000)
  const after = changes.filter((c) => c.at >= 300_000)
  console.log(`     thermal: before ${describe(before)}; after ${describe(after)}`)
  check('thermal: on high before the heat', before.at(-1)?.quality === 'high')
  check('thermal: steps down within 1 s of the heat', after[0] !== undefined && after[0].direction < 0 && after[0].at - 300_000 <= 1200, `${after[0] ? (after[0].at - 300_000).toFixed(0) : '-'} ms`)
  const hot = closedLoop(device)(g.current.quality, g.current.renderScale, 900_000)
  check('thermal: ends under 20 ms a frame', hot < 20, `${state(g)} at ${hot.toFixed(1)} ms`)
  check('thermal: never steps up after the heat', after.every((c) => c.direction < 0), describe(after))
}

{
  const g = new PerformanceGovernor(true)
  g.lockQuality('high')
  const { changes } = run(g, 60, () => 30)
  check('locked: level stays high', g.current.quality === 'high' && changes.every((c) => c.quality === 'high'), state(g))
  check('locked: scale reaches its floor', g.current.renderScale === 0.67, state(g))
  g.unlockQuality()
  run(g, 30, () => 30)
  check('unlocked: level drops again', g.current.quality !== 'high', state(g))
}

{
  // A lock settles for 1 s, then a slow run of 1 s steps down: the first step lands near 2 s, the next near 4 s.
  const g = new PerformanceGovernor(true)
  g.lockQuality('high')
  const first = run(g, 3, () => 22)
  check('locked phone: first cut is the detail, not the resolution', g.current.detail === 'medium' && state(g) === 'high@1', `${state(g)} detail ${g.current.detail}`)
  const second = run(g, 2, () => 22, first.end)
  check('locked phone: then the scale', g.current.detail === 'medium' && state(g) === 'high@0.84', `${state(g)} detail ${g.current.detail}`)
  const later = run(g, 150, () => 16.7, second.end)
  check('locked phone: steady frames give back the scale, then the detail', later.changes.length === 1 && g.current.detail === 'high' && state(g) === 'high@1', `${describe(later.changes)} detail ${g.current.detail}`)
  const severe = new PerformanceGovernor(true)
  severe.lockQuality('high')
  run(severe, 3, () => 30)
  check('locked phone: a severe run cuts detail and scale together', severe.current.detail === 'medium' && state(severe) === 'high@0.84', `${state(severe)} detail ${severe.current.detail}`)
  const auto = new PerformanceGovernor(true)
  auto.lockQuality('high')
  auto.unlockQuality()
  const dropped = run(auto, 3, () => 22)
  check('auto phone: the level drops before the scale', dropped.changes[0]?.quality === 'medium' && dropped.changes[0].scale === 1, describe(dropped.changes))
}

{
  const g = new PerformanceGovernor(false)
  g.lockQuality('high')
  run(g, 60, () => 30)
  check('locked desktop: detail of the level below, then scale floor 0.75', g.current.renderScale === 0.75 && g.current.detail === 'medium', `${state(g)} detail ${g.current.detail}`)
  const first = new PerformanceGovernor(false)
  first.lockQuality('high')
  const cut = run(first, 6, () => 30)
  check('locked desktop: detail goes before any scale step', cut.changes.length === 0 && first.current.detail === 'medium' && state(first) === 'high@1', `${describe(cut.changes)} detail ${first.current.detail}`)
  const auto = new PerformanceGovernor(false)
  auto.lockQuality('high')
  auto.unlockQuality()
  const steps: string[] = []
  let t = 0
  while (t < 30_000) {
    t += 30
    const report = auto.update(30)
    if (report.changed) steps.push(`${report.quality}/${report.detail}@${report.renderScale}`)
  }
  check(
    'auto desktop: detail, then the level, then the scale',
    steps.slice(0, 4).join(' ') === 'high/medium@1 medium/medium@1 medium/low@1 low/low@1' && steps[4] === 'low/low@0.87',
    steps.join(' '),
  )
  const back = run(auto, 60, () => 8, t)
  check('auto desktop: fast frames give back the scale first', back.changes[0]?.direction === 1 && back.changes[0].quality === 'low', describe(back.changes))
}

{
  const g = new PerformanceGovernor(true)
  g.pin('high', 1)
  const { changes } = run(g, 60, () => 30)
  check('pinned: no change', changes.length === 0)
}

{
  const all = allUltraParts()
  const none = { shadows: false, ao: false, tone: false }
  const high = renderPlan(false, 'high', false, all)
  check('high: finishing pass, no Ultra effect', high.path === 'finish' && !high.shadows && !high.ao && !high.tone, JSON.stringify(high))
  const ultra = renderPlan(false, 'high', true, all)
  check('ultra: shadows, AO and tone on the Ultra path', ultra.path === 'ultra' && ultra.shadows && ultra.ao && ultra.tone, JSON.stringify(ultra))
  check('ultra: shadows alone keep the High pass', renderPlan(false, 'high', true, { ...none, shadows: true }).path === 'finish')
  check('ultra: AO alone takes the Ultra pass', renderPlan(false, 'high', true, { ...none, ao: true }).path === 'ultra')
  check('ultra: all off is High', JSON.stringify(renderPlan(false, 'high', true, none)) === JSON.stringify(high))
  const phone = renderPlan(true, 'high', true, all)
  check('ultra: never on a phone', phone.path === 'direct' && !phone.shadows && !phone.ao && !phone.tone, JSON.stringify(phone))
  check('ultra: needs the high level', renderPlan(false, 'medium', true, all).path === 'direct')
  const g = new PerformanceGovernor(false)
  run(g, 120, () => 5)
  check('ultra: governor on a fast device tops out at high', g.current.quality === 'high', state(g))
  check('ultra: URL parts round trip', formatUltraParts(parseUltraParts('ao,tone')!) === 'ao,tone' && formatUltraParts(parseUltraParts('none')!) === 'none')
  const knee = [0, 0.01, 0.06, 0.3, TONE_KNEE].every((x) => toneCurve(x) === x)
  let rising = true
  for (let x = 0; x < 8; x += 0.01) if (toneCurve(x + 0.01) <= toneCurve(x) || toneCurve(x) >= 1) rising = false
  check('tone: identity to the knee, rising and under 1 above it', knee && rising, `1 -> ${toneCurve(1).toFixed(3)}, 2 -> ${toneCurve(2).toFixed(3)}`)
}

{
  const golden = { sunY: 0.21, night: 0, sun: 1, wet: 0 }
  const noon = { sunY: 0.8, night: 0, sun: 1, wet: 0 }
  const high = shaftStrength('finish', golden)
  check('shafts: on at golden hour on High', high > 0.9, high.toFixed(2))
  check('shafts: off on Low and Medium (the direct path)', shaftStrength('direct', golden) === 0 && shaftStrength('direct', { ...golden, wet: 1 }) === 0)
  check('shafts: off at noon, dry or just after rain', shaftStrength('finish', noon) === 0 && shaftStrength('ultra', { ...noon, wet: 1 }) === 0)
  check('shafts: off at night and under a grey sky', shaftStrength('finish', { ...golden, night: 1 }) === 0 && shaftStrength('finish', { ...golden, sun: 0.3 }) === 0)
  check('shafts: a mid-morning sun after rain', shaftStrength('finish', { sunY: 0.45, night: 0, sun: 1, wet: 1 }) > 0.5 && shaftStrength('finish', { sunY: 0.45, night: 0, sun: 1, wet: 0 }) === 0)
  check('shafts: stronger on Ultra', Math.abs(shaftStrength('ultra', golden) - high * ULTRA_SHAFT_GAIN) < 1e-9 && ULTRA_SHAFT_GAIN > 1)

  const scene = new Texture()
  const finish = createFinishMaterial(scene)
  const defines = Object.keys(finish.defines).sort().join(',')
  check('shafts: High has no Ultra define, only the tap count', defines === 'SHAFT_TAPS' && finish.defines.SHAFT_TAPS === SHAFT_TAPS_HIGH, defines)
  const ultraFinish = createFinishMaterial(scene, { depth: scene, ao: scene })
  check('shafts: Ultra takes more taps', ultraFinish.defines.SHAFT_TAPS === SHAFT_TAPS_ULTRA && SHAFT_TAPS_ULTRA > SHAFT_TAPS_HIGH)
  check('shafts: the block runs only when on', /if \(uShafts\.z > 0\.0\) c \+= lightShafts\(vUv\);/.test(finish.fragmentShader))

  const camera = new PerspectiveCamera(60, 16 / 9, 1, 1000)
  camera.position.set(0, 0, 0)
  camera.lookAt(-1, 0.2, 0)
  camera.updateMatrixWorld()
  const toSun = new Vector3(-1, 0.2, 0.05).normalize()
  const shafts = finish.uniforms.uShafts!.value as Vector4
  aimShafts(finish, camera, toSun, 1)
  check('shafts: aimed at the sun on screen', shafts.z > 0 && Math.abs(shafts.x - 0.5) < 0.1 && Math.abs(shafts.y - 0.5) < 0.1, `${shafts.x.toFixed(2)}, ${shafts.y.toFixed(2)}`)
  aimShafts(finish, camera, toSun.clone().negate(), 1)
  check('shafts: off with the sun behind the camera', shafts.z === 0)
  aimShafts(finish, camera, toSun, 0)
  check('shafts: strength 0 turns the block off', shafts.z === 0)
}

/**
 * A phone under the frame cap: refreshes every `refresh` ms with up to `jitter` ms of timestamp noise,
 * a drawn frame's work takes `cost(quality, scale, t)` ms and the next callback comes at the first
 * refresh after it. Returns the intervals between drawn frames, which the governor is fed.
 */
function cappedRun(governor: PerformanceGovernor | null, seconds: number, cost: (quality: QualityLevel, scale: number, t: number) => number, refresh = 1000 / 60, jitter = 0, seed = 3): { intervals: number[]; changes: number } {
  const cap = new FrameCap(PHONE_FRAME_MS)
  const rng = random(seed)
  const intervals: number[] = []
  let changes = 0
  let tick = 0
  let last = NaN
  while (tick * refresh < seconds * 1000) {
    const now = tick * refresh + (rng() - 0.5) * 2 * jitter
    if (!cap.due(now)) {
      tick++
      continue
    }
    if (!Number.isNaN(last)) {
      intervals.push(now - last)
      if (governor?.update(now - last).changed) changes++
    }
    last = now
    const quality = governor?.current.quality ?? 'low'
    const scale = governor?.current.renderScale ?? 1
    tick = Math.max(tick + 1, Math.ceil((tick * refresh + cost(quality, scale, now)) / refresh))
  }
  return { intervals, changes }
}

{
  const spread = (xs: number[]) => `${Math.min(...xs).toFixed(1)} to ${Math.max(...xs).toFixed(1)} ms`
  const even = cappedRun(null, 20, () => 20)
  check('frame cap: a 60 Hz phone with 20 ms frames draws every other refresh', even.intervals.every((d) => Math.abs(d - 2000 / 60) < 0.01), spread(even.intervals))
  const fast = cappedRun(null, 20, () => 5, 1000 / 120, 1.5)
  const mean = fast.intervals.reduce((a, b) => a + b, 0) / fast.intervals.length
  check('frame cap: a 120 Hz screen with jittery times still gets 30 fps, every fourth refresh', Math.abs(mean - 1000 / 30) < 0.2 && fast.intervals.every((d) => d > 29 && d < 38), `mean ${mean.toFixed(2)} ms, ${spread(fast.intervals)}`)
  const ninety = cappedRun(null, 20, () => 5, 1000 / 90, 1)
  const mean90 = ninety.intervals.reduce((a, b) => a + b, 0) / ninety.intervals.length
  check('frame cap: a 90 Hz screen gets 30 fps, every third refresh', Math.abs(mean90 - 1000 / 30) < 0.2 && ninety.intervals.every((d) => d > 30 && d < 37), `mean ${mean90.toFixed(2)} ms, ${spread(ninety.intervals)}`)
  const stalled = cappedRun(null, 5, (_q, _s, t) => (t > 2000 && t < 2040 ? 45 : 20))
  const after = stalled.intervals.findIndex((d) => d > 40)
  check('frame cap: after a late frame the beat restarts, with no short frame to catch up', after > 0 && stalled.intervals.every((d) => d > 33), `late frame ${stalled.intervals[after]?.toFixed(1)} ms, then ${stalled.intervals.slice(after + 1, after + 4).map((d) => d.toFixed(1)).join(', ')} ms`)

  const steady = new PerformanceGovernor(true)
  steady.capFrames(PHONE_FRAME_MS)
  const held = cappedRun(steady, 180, () => 26)
  check('capped governor: a steady 33 ms at the cap is not slow, nothing is cut', held.changes === 0 && state(steady) === 'low@1', `${held.changes} changes, ${state(steady)} at ${steady.current.frameTime.toFixed(1)} ms`)
  const blind = new PerformanceGovernor(true)
  const cut = cappedRun(blind, 60, () => 26)
  check('without the cap told, the governor would cut a steady 30 fps phone', cut.changes > 0, `${cut.changes} changes, ${state(blind)}`)
  const slow = new PerformanceGovernor(true)
  slow.capFrames(PHONE_FRAME_MS)
  const lagging = cappedRun(slow, 60, (_q, scale) => 42 * (0.3 + 0.7 * scale * scale))
  check('capped governor: a phone that misses the cap still lowers the scale until it holds 30', lagging.changes > 0 && slow.current.renderScale < 1 && slow.current.frameTime < 40, `${lagging.changes} changes, ${state(slow)} at ${slow.current.frameTime.toFixed(1)} ms`)
}

console.log(`\n${failures === 0 ? 'all passed' : `${failures} failed`}`)
process.exit(failures === 0 ? 0 : 1)
