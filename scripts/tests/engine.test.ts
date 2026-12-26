/**
 * The WebGPU engine's plumbing in Node: the system registry's order and
 * tick rate, the streamer's budget, typed events, and the HUD's nearest
 * station, the URL options, the ground layers, and the start held behind
 * the loading screen, and the WebGPU device's limits. Run with `npm run test:engine`.
 */
import { SystemRegistry, TICK_SECONDS, type Registered } from '../../app/engine/systems/registry'
import { EngineEvents } from '../../app/engine/systems/events'
import { HURRY_BUDGET_MS, Streamer, UPLOAD_BUDGET_BYTES } from '../../app/engine/systems/streaming'
import { GpuPacer, MAX_FRAMES_IN_FLIGHT } from '../../app/engine/render/gpu-pacer'
import { CpuProfile, HITCH_MS } from '../../app/engine/systems/cpu-profile'
import { nearestStation, STATION_RANGE } from '../../app/engine/systems/flight/stations'
import { readStartOptions } from '../../app/engine/api/options'
import { GroundLayers } from '../../app/engine/systems/ground'
import { downloadsBefore } from '../../app/engine/api/start-timing'
import { FRAMES_WAIT_MS, QUIET_FRAMES, START_FRAMES, START_WAIT_MS, StartHold, type StartStep } from '../../app/engine/api/start-hold'
import { bindingViewDimension, CORE_FEATURE, ENGINE_LIMITS, exposeBindingViewDimension, GpuUnsupportedError, requestEngineDevice, requestLimits, type GpuAdapterLike, type GpuDeviceLike } from '../../app/engine/render/gpu-device'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

/** Stand-ins for the engine's contexts; the registry only passes them on. */
type Context = Record<string, never>
interface Frame { dt: number }

const calls: string[] = []
function fake(name: string, settled = true): Registered<Context, Frame> {
  return {
    name,
    async init() {
      await new Promise((resolve) => setTimeout(resolve, name === 'a' ? 20 : 0))
      calls.push(`init ${name}`)
    },
    update: () => calls.push(`update ${name}`),
    tick: () => calls.push(`tick ${name}`),
    resize: (w, h) => calls.push(`resize ${name} ${w}x${h}`),
    settled: () => settled,
    dispose: () => calls.push(`dispose ${name}`),
  }
}

const registry = new SystemRegistry<Context, Frame>().register(fake('a')).register(fake('b', false))
let twice = false
try {
  registry.register(fake('a'))
} catch {
  twice = true
}
check('a name registers once', twice)
await registry.init({})
check('init runs in order, each awaited', calls.join(',') === 'init a,init b', calls.join(','))
check('init times each system', [...registry.initMs.keys()].join(',') === 'a,b' && registry.initMs.get('a')! >= 15, JSON.stringify([...registry.initMs]))
let late = false
try {
  registry.register(fake('c'))
} catch {
  late = true
}
check('nothing registers after init', late)

const frame: Frame = { dt: 0.016 }
calls.length = 0
registry.frame(frame, 0.016)
check('the first frame updates then ticks, in order', calls.join(',') === 'update a,update b,tick a,tick b', calls.join(','))
calls.length = 0
let ticks = 0
for (let k = 0; k < 60; k++) {
  registry.frame(frame, 1 / 60)
  ticks = calls.filter((c) => c === 'tick a').length
}
check(`ticks run at about ${1 / TICK_SECONDS} Hz`, ticks === 4 || ticks === 5, `${ticks} ticks in a second`)
{
  let together = 0
  for (let k = 0; k < 120; k++) {
    calls.length = 0
    registry.frame(frame, 1 / 60)
    if (calls.includes('tick a') && calls.includes('tick b')) together++
  }
  check('after the first frame the systems tick in different frames', together === 0, `${together} frames ticked both`)
}
{
  const before = registry.ticks()
  for (let k = 0; k < 13; k++) registry.frame(frame, 1 / 60)
  const after = registry.ticks()
  check('ticks counts each system\'s ticks, and every count grows within one period', before.length === 2 && after.every((n, k) => n > before[k]!), `${before.join(',')} to ${after.join(',')}`)
}
calls.length = 0
registry.resize(1920, 1080)
check('resize reaches every system', calls.join(',') === 'resize a 1920x1080,resize b 1920x1080')
check('unsettled names the systems still working', registry.unsettled().join(',') === 'b')
calls.length = 0
registry.dispose()
check('dispose runs in reverse order', calls.join(',') === 'dispose b,dispose a', calls.join(','))

const events = new EngineEvents()
const seen: number[] = []
const off = events.on('tileArrived', ({ r, c }) => seen.push(r * 10 + c))
events.emit('tileArrived', { r: 1, c: 2 })
off()
events.emit('tileArrived', { r: 3, c: 4 })
check('an event reaches its handler until it unsubscribes', seen.join(',') === '12')

let now = 0
const streamer = new Streamer(() => now)
let steps = 0
const stop = streamer.schedule(() => {
  steps++
  now += 1
  return true
}, 4)
streamer.run()
check('a job runs until its budget is spent', steps === 4, `${steps} steps`)
steps = 0
streamer.hurry = true
streamer.run()
check('hurry raises the budget', steps === HURRY_BUDGET_MS, `${steps} steps`)
streamer.hurry = false
let idle = 0
streamer.schedule(() => {
  idle++
  return false
}, 4)
steps = 0
streamer.run()
check('a job with nothing left runs once a frame', idle === 1 && steps === 4)
stop()
check('stop removes the job', streamer.size === 1)

const order: string[] = []
{
  const uploads = new Streamer(() => 0)
  const first = uploads.claimUpload(UPLOAD_BUDGET_BYTES * 3)
  const second = uploads.claimUpload(1)
  uploads.run()
  const nextFrame = uploads.claimUpload(UPLOAD_BUDGET_BYTES / 2) && uploads.claimUpload(UPLOAD_BUDGET_BYTES / 4) && !uploads.claimUpload(UPLOAD_BUDGET_BYTES / 2)
  uploads.hurry = true
  const hurried = uploads.claimUpload(UPLOAD_BUDGET_BYTES * 4)
  check('a frame uploads its first geometry whatever its size, then within the budget, and anything while hurried', first && !second && nextFrame && hurried)
}
{
  const finish: (() => void)[] = []
  const pacer = new GpuPacer({ onSubmittedWorkDone: () => new Promise<void>((resolve) => finish.push(resolve)) })
  for (let k = 0; k < MAX_FRAMES_IN_FLIGHT; k++) pacer.submitted()
  const held = pacer.behind()
  finish.shift()!()
  await Promise.resolve()
  await Promise.resolve()
  check('the pacer skips a frame while the GPU has the most frames queued, and goes on once one is done', held && !pacer.behind() && pacer.skipped === 1)
  check('without a queue, as on WebGL2, the pacer never skips', (() => {
    const free = new GpuPacer(null)
    for (let k = 0; k < 5; k++) free.submitted()
    return !free.behind()
  })())
}
const selfStopping = new Streamer(() => 0)
const stopFirst: () => void = selfStopping.schedule(() => {
  order.push('first')
  stopFirst()
  return true
}, 4)
selfStopping.schedule(() => {
  order.push('second')
  return false
}, 4)
selfStopping.run()
selfStopping.run()
check('a job that stops itself does not skip the next one', order.join(',') === 'first,second,second' && selfStopping.size === 1, order.join(','))

{
  let clock = 0
  const shared = new Streamer(() => clock)
  shared.frameBudgetMs = 5
  const ran = [0, 0, 0]
  for (let j = 0; j < 3; j++) shared.schedule(() => {
    ran[j]!++
    clock += 1
    return true
  }, 4)
  shared.run()
  check('the jobs share the frame budget', ran.join(',') === '4,1,0', ran.join(','))
  ran.fill(0)
  for (let k = 0; k < 2; k++) shared.run()
  check('the first job turns each frame, so every busy job gets its time', ran.join(',') === '1,4,5', ran.join(','))
  shared.frameBudgetMs = 0
  ran.fill(0)
  shared.run()
  check('the first job in turn runs a step even with no frame budget left', ran.join(',') === '1,0,0', ran.join(','))
  shared.hurry = true
  ran.fill(0)
  shared.run()
  check('hurry lifts the shared limit', ran.join(',') === `${HURRY_BUDGET_MS},${HURRY_BUDGET_MS},${HURRY_BUDGET_MS}`, ran.join(','))
}

{
  let clock = 0
  const profile = new CpuProfile(() => clock)
  const timed = new SystemRegistry<Context, Frame>(profile)
  timed.register({ name: 'slow', init: async () => {}, update: () => { clock += 3 }, tick: () => { clock += 50 }, dispose: () => {} })
  timed.register({ name: 'quick', init: async () => {}, update: () => { clock += 1 }, dispose: () => {} })
  await timed.init({})
  const streamer = new Streamer(() => clock, profile)
  streamer.schedule(() => {
    clock += 2
    return false
  }, 4, 'tiles')
  for (let k = 0; k < 10; k++) {
    timed.frame(frame, k === 0 ? 0.016 : 0.25)
    streamer.run()
    profile.frame(k === 5 ? HITCH_MS + 50 : 16)
  }
  const read = profile.read()
  check('the profile times each system, its tick and each streaming job', read.slots.slow!.mean === 3 && read.slots.quick!.mean === 1 && read.slots['slow tick']!.max === 50 && read.slots['tiles stream']!.mean === 2,
    JSON.stringify(read.slots))
  check('a long gap is kept as a hitch with what ran before it', read.hitches.length === 1 && read.hitches[0]!.wallMs === HITCH_MS + 50 && read.hitches[0]!.slots['slow tick'] === 50,
    JSON.stringify(read.hitches))
  check('reading starts the sums again', profile.read().frames === 0)
}

const stations = [
  { name: 'North', world: [0, 0, -1000] },
  { name: 'Far east', world: [STATION_RANGE + 500, 0, 0] },
]
const fix = nearestStation(stations, 0, 0, { name: null, distance: 0, bearing: 0, y: 0 })
check('the nearest station is named with its compass bearing', fix.name === 'North' && fix.distance === 1000 && Math.round(fix.bearing) === 0, JSON.stringify(fix))
nearestStation(stations, STATION_RANGE + 500, 5000, fix)
check('a station out of range is not named but keeps its bearing', fix.name === null && fix.distance === Infinity && Math.round(fix.bearing) === 0, JSON.stringify(fix))

const plain = readStartOptions('')
check('no query starts at noon from the default preset with detail', plain.preset === null && plain.time === 'noon' && plain.detail, JSON.stringify(plain))
const asked = readStartOptions('?preset=brusio&time=dusk&detail=0')
check('the URL picks the preset, the time and no detail', asked.preset === 'brusio' && asked.time === 'dusk' && !asked.detail, JSON.stringify(asked))
check('an unknown time is noon', readStartOptions('?time=teatime').time === 'noon')
check('the plain start and ?cam=follow follow a train in flight; a preset, a pose or another camera does not',
  plain.follow && plain.camera === 'fly' && readStartOptions('?cam=follow').follow && readStartOptions('?cam=follow').camera === 'fly' &&
    !asked.follow && !readStartOptions('?cam=fly').follow && !readStartOptions('?pose=46.4,9.9,40,46.3,9.8').follow)
check('the town, landmarks and roads can be turned off', (() => {
  const off = readStartOptions('?town=0&landmarks=0&roads=0')
  return !off.town && !off.landmarks && !off.roads
})())

{
  const ground = new GroundLayers((x) => x * 0.1)
  check('with no layers the floor is the terrain and nothing covers it', ground.floorAt(10, 0) === 1 && !ground.covered(10, 0))
  const removeRoof = ground.addFloor((x, z) => (Math.abs(x) < 5 && Math.abs(z) < 5 ? 8 : -Infinity))
  const removeCover = ground.addCover((x) => x > 100)
  check('a roof raises the floor over its footprint only', ground.floorAt(0, 0) === 8 && ground.floorAt(20, 0) === 2)
  const hill = new GroundLayers(() => 12)
  hill.addFloor(() => 8)
  check('a roof under the terrain leaves the terrain as the floor', hill.floorAt(0, 0) === 12)
  check('footprints report where they stand', ground.covered(150, 0) && !ground.covered(50, 0))
  removeRoof()
  removeCover()
  check('removed layers leave the floor and the cover', ground.floorAt(0, 0) === 0 && !ground.covered(150, 0))
}
{
  const ground = new GroundLayers(() => 2)
  ground.addFloor((x, z) => (Math.abs(x) < 9 && Math.abs(z) < 9 ? 10 : -Infinity))
  const removeSlope = ground.addSurface((x, z) => (Math.abs(x) < 5 && Math.abs(z) < 5 ? 6 + (5 - Math.abs(z)) * 0.5 : -Infinity))
  check('a drawn roof is the surface under its outline, not the floor', ground.surfaceAt(0, 0) === 8.5 && ground.surfaceAt(0, 4) === 6.5 && ground.floorAt(0, 4) === 10)
  check('past the roof the surface is the terrain', ground.surfaceAt(7, 0) === 2)
  removeSlope()
  check('a removed surface leaves the terrain', ground.surfaceAt(0, 0) === 2)
}
check('life is on and runs its own clock by default', plain.life && plain.lifeAt === null, JSON.stringify(plain))
const held = readStartOptions('?life=0&lifeAt=42')
check('?life=0 turns life off and ?lifeAt= holds the people clock', !held.life && held.lifeAt === 42, JSON.stringify(held))

{
  // The loading screen waits until every system's view is ready at once, then one warm frame, then ordinary frames until a few in a row build nothing.
  const hold = new StartHold()
  const steps: StartStep[] = []
  const views = [['terrain', 'foliage'], ['foliage'], ['terrain'], []]
  views.forEach((unready, k) => steps.push(hold.step(k * 16, unready)))
  check('the start waits while any system is not ready, one that reopens included', steps.slice(0, 3).every((s) => s === 'wait'), steps.join(' '))
  check('the warm frame comes once every system is ready together', steps[3] === 'warm', steps.join(' '))
  const quiet: StartStep[] = []
  for (let k = 0; k < START_FRAMES + 1; k++) quiet.push(hold.step(200 + k * 16, [], k === 0))
  check(`the warm frame is followed by ${START_FRAMES} drawn frames, then the game shows`, quiet.slice(0, START_FRAMES - 1).every((s) => s === 'wait') && quiet[START_FRAMES - 1] === 'show' && !hold.holding && hold.progress === 1 && !hold.timedOut, quiet.join(' '))
  const building = new StartHold()
  building.step(0, [])
  const late: StartStep[] = []
  for (let k = 0; k < START_FRAMES + QUIET_FRAMES; k++) late.push(building.step(100 + k * 16, k === START_FRAMES - 2 ? ['foliage'] : [], k === START_FRAMES - 1))
  const shownAt = late.indexOf('show')
  check('a frame that builds a shader, or a system that reopens, holds the screen for a few more quiet frames', shownAt === START_FRAMES - 1 + QUIET_FRAMES, `shown after ${shownAt + 1} frames: ${late.join(' ')}`)
  const slow = new StartHold()
  slow.step(0, ['terrain'])
  const stuck = slow.step(START_WAIT_MS - 1, ['terrain'])
  const given = slow.step(START_WAIT_MS, ['terrain'])
  check(`a view still loading after ${START_WAIT_MS / 1000} s is shown anyway, marked timed out`, stuck === 'wait' && given === 'warm' && slow.timedOut, `${stuck} ${given}`)
  const busy = new StartHold()
  busy.step(0, [])
  busy.step(16, [], true)
  check(`frames that keep building show anyway after ${FRAMES_WAIT_MS / 1000} s, with what was unready`, busy.step(16 + FRAMES_WAIT_MS, ['life'], true) === 'show' && busy.timedOut && busy.unready.join() === 'life')
  const bar: number[] = []
  const rising = new StartHold()
  for (const unready of [['a', 'b', 'c', 'd'], ['b', 'c', 'd'], ['c', 'd', 'a'], ['d'], []]) {
    rising.step(0, unready)
    bar.push(rising.progress)
  }
  for (let k = 0; k < START_FRAMES; k++) {
    rising.step(100 + k, [])
    bar.push(rising.progress)
  }
  check('the loading bar only rises, to 1', bar.every((p, k) => k === 0 || p >= bar[k - 1]!) && bar.at(-1) === 1, bar.map((p) => p.toFixed(2)).join(' '))
  check('an unheld start shows at once', new StartHold(false).step(0, ['terrain']) === 'show')
}

{
  // What a browser gives with no limits asked: a compatibility-level device has no storage buffers in the vertex stage.
  const COMPAT_DEFAULTS = { maxStorageBuffersInVertexStage: 0, maxStorageBuffersPerShaderStage: 4 }
  const roomy = Object.fromEntries(Object.entries(ENGINE_LIMITS).map(([name, value]) => [name, value * 2]))
  const asked = requestLimits(roomy)
  check('the device asks for every engine limit by name, at the tested value', asked.ok && Object.entries(ENGINE_LIMITS).every(([name, value]) => asked.limits[name] === value), JSON.stringify(asked))
  const older = requestLimits({ maxStorageBuffersPerShaderStage: 10 })
  check('a limit the browser does not name is not asked for', older.ok && Object.keys(older.limits).join() === 'maxStorageBuffersPerShaderStage', JSON.stringify(older))
  const low = requestLimits({ ...roomy, maxStorageBuffersInVertexStage: 2 })
  check('an adapter below an engine limit is refused', !low.ok && low.reason.includes('maxStorageBuffersInVertexStage'), JSON.stringify(low))

  /** An adapter that hands out a device as a browser does: only the asked limits rise above its defaults. */
  function adapter(features: string[], grantsCore = true): GpuAdapterLike & { asked: Record<string, number> } {
    const made = {
      features: new Set(features),
      limits: roomy,
      asked: {} as Record<string, number>,
      async requestDevice(descriptor: { requiredFeatures: string[]; requiredLimits: Record<string, number> }): Promise<GpuDeviceLike> {
        made.asked = descriptor.requiredLimits
        const core = grantsCore && descriptor.requiredFeatures.includes(CORE_FEATURE)
        return {
          features: new Set(descriptor.requiredFeatures.filter((f) => f !== CORE_FEATURE || core)),
          limits: { ...COMPAT_DEFAULTS, ...descriptor.requiredLimits },
          queue: { onSubmittedWorkDone: async () => {} },
          addEventListener() {},
          createTexture: () => ({}),
          destroy() {},
        }
      },
    }
    return made
  }
  const refusal = async (run: () => Promise<unknown>): Promise<string> => run().then(() => '', (e: unknown) => (e instanceof GpuUnsupportedError ? e.message : `other: ${String(e)}`))
  const core = adapter([CORE_FEATURE, 'timestamp-query'])
  const made = await requestEngineDevice({ requestAdapter: async () => core })
  check('the engine device has the storage buffers foliage needs in the vertex stage', (made.device.limits as Record<string, number>).maxStorageBuffersInVertexStage === ENGINE_LIMITS.maxStorageBuffersInVertexStage && made.device.features.has('timestamp-query') && !made.compatibility)
  check('a browser without WebGPU is refused', (await refusal(() => requestEngineDevice(undefined))) !== '')
  check('no adapter is refused', (await refusal(() => requestEngineDevice({ requestAdapter: async () => null }))) !== '')
  const levels: (string | undefined)[] = []
  const compat = await requestEngineDevice({ requestAdapter: async (o) => (levels.push(o.featureLevel), o.featureLevel ? adapter([]) : null) })
  check('with no core adapter, a compatibility-level one runs, with the engine limits', compat.compatibility && levels.join() === ',compatibility' && (compat.device.limits as Record<string, number>).maxStorageBuffersInVertexStage === ENGINE_LIMITS.maxStorageBuffersInVertexStage, levels.join())
  const upgraded = await requestEngineDevice({ requestAdapter: async (o) => (o.featureLevel ? adapter([CORE_FEATURE]) : null) })
  check('a compatibility-level adapter that offers the core feature gives a core device', !upgraded.compatibility)
  const forced = await requestEngineDevice({ requestAdapter: async () => adapter([CORE_FEATURE]) }, 'compatibility')
  check('`?device=compatibility` gives a compatibility-level device', forced.compatibility && !forced.device.features.has(CORE_FEATURE))
  check('a browser that does not name the core feature runs as core', !(await requestEngineDevice({ requestAdapter: async () => adapter([]) })).compatibility)

  check('an unreported binding view dimension is WebGPU\'s default', bindingViewDimension({ size: { depthOrArrayLayers: 1 } }) === '2d' && bindingViewDimension({ size: [64, 64, 8] }) === '2d-array' && bindingViewDimension({ size: { depthOrArrayLayers: 6 }, textureBindingViewDimension: 'cube' }) === 'cube' && bindingViewDimension({ dimension: '3d', size: [8, 8, 8] }) === '3d')
  const oldBrowser = { createTexture: (_: unknown) => ({}) as { textureBindingViewDimension?: string } }
  exposeBindingViewDimension(oldBrowser)
  const newBrowser = { createTexture: (_: unknown) => ({ textureBindingViewDimension: 'cube' }) as { textureBindingViewDimension?: string } }
  exposeBindingViewDimension(newBrowser)
  check('a texture from a browser that leaves out its binding view dimension gets one; a reported one stays',
    oldBrowser.createTexture({ size: { depthOrArrayLayers: 1 } }).textureBindingViewDimension === '2d' && newBrowser.createTexture({ size: { depthOrArrayLayers: 6 } }).textureBindingViewDimension === 'cube')
}

{
  const at = (startTime: number, responseEnd: number, encodedBodySize = 100) => ({ startTime, responseEnd, encodedBodySize })
  const got = downloadsBefore([at(0, 100), at(50, 150), at(200, 300), at(250, 400), at(500, 600)], 350)
  check('downloads count overlapping spans once and stop at the ready time', got.files === 4 && got.bytes === 400 && got.busyMs === 300 && got.lastMs === 350, JSON.stringify(got))
}
if (failures > 0) {
  console.log(`${failures} check(s) failed`)
  process.exit(1)
}
console.log('engine ok')
