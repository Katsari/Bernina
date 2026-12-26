/**
 * The composition root of the WebGPU engine: it makes the renderer, the
 * frame uniforms, the world systems and the render graph, and runs the
 * frame loop. The systems come from `api/bindings/`, which also route their
 * commands and HUD fields; the window hooks are in `api/debug.ts`.
 */
import { PerspectiveCamera, Scene, type Object3D } from 'three/webgpu'
import { createGpuRenderer, type GpuRenderer } from '../render/renderer'
import { createOverlay } from '../render/overlay'
import { GpuUnsupportedError } from '../render/gpu-device'
import { GpuPassProfiler } from '../render/profiler'
import { BuildWatch } from '../render/build-watch'
import { beginNodeFrame } from '../render/precompile'
import { gpuClass, TierGovernor, ultraCostFactor } from '../render/governor'
import { readRenderOverrides, readRenderSettings, settingsForTier, tierForQuality, TIERS, type CanvasBox, type CanvasSize, type RenderSettings, type Tier } from '../render/settings'
import { createFrameUniforms } from '../lighting/frame-uniforms'
import { skyBackground } from '../lighting/sky'
import { SystemRegistry } from '../systems/registry'
import { EngineEvents } from '../systems/events'
import { Streamer } from '../systems/streaming'
import { CpuProfile, type CpuProfileRead } from '../systems/cpu-profile'
import { GroundLayers } from '../systems/ground'
import type { FrameContext, SystemContext } from '../systems/system'
import { openWorld, type WorldData } from '../world-data'
import type { BindingInputs } from './binding'
import { createBindings, flightFocus } from './bindings'
import { EngineDebugHooks } from './debug'
import { ShotHooks } from './shot-hooks'
import { clearEngineState, FrameMeter, writeMapLive, writeReadyState, writeStartState, writeTierState } from './hud-state'
import { readStartOptions } from './options'
import { downloadsBefore, type Downloads } from './start-timing'
import { StartHold } from './start-hold'
import { TierRigs, type TierRig } from './tier-rigs'
import { state } from './state'
import type { Engine, EngineCommand, EngineStart } from './commands'
import { applyLookSet } from '../painterly/look/overrides'

/**
 * Metres. The near plane stays out at 2 m for depth precision across the view.
 * The far plane stands well past the far terrain ring (up to about 70 km away):
 * depth within 2 km of the far plane reads as sky, and ridges there went
 * unhazed, as bright green strips on the horizon.
 */
const NEAR = 2
const FAR = 90_000
/** Seconds; a longer frame is treated as this long, so a stall does not throw the flyer. */
const MAX_DT = 0.1
/** ms after the game shows by which the other tier may start to build in play, even if the world round the player has not settled. */
const OTHER_TIER_AFTER_MS = 3000
/** ms a warming step of the other tier may add to its passes in play, one step in `WARM_EVERY` frames. */
const WARM_STEP_MS = 8
const WARM_EVERY = 8
/** ms a warming step may add every frame while the player has paused or has the settings menu open. */
const WARM_IDLE_MS = 40
/** ms between two looks for objects the other tier has not drawn. */
const WARM_RESCAN_MS = 5000
/**
 * ms after the game shows during which streaming has `CATCH_UP_BUDGET_MS`
 * a frame, or until the world round the player settles: the start waits
 * only for the opening view, so the rest of the box arrives in the first
 * seconds of flight.
 */
const CATCH_UP_MS = 20_000
const CATCH_UP_BUDGET_MS = 8
/** Seconds between two writes of the HUD's numbers. */
const STATE_SECONDS = 0.2

/** The start's shader and pipeline builds, for the stats; ms. */
/** Main-thread ms per slot from the first frame to the warm frame, largest first, slots under 50 ms left out. */
function settleCpu(read: CpuProfileRead): string {
  return Object.entries(read.slots)
    .map(([name, times]) => [name, Math.round(times.mean * read.frames)] as const)
    .filter(([, ms]) => ms >= 50)
    .sort((a, b) => b[1] - a[1])
    .map(([name, ms]) => `${name} ${ms}`)
    .join(', ') + ` over ${read.frames} frames, ${Math.round(read.meanWallMs * read.frames)} ms`
}

function buildStats(builds: BuildWatch | null): Record<string, number> {
  const totals = builds?.startTotals()
  if (!totals) return {}
  return {
    startBuilds: totals.node.n + totals.program.n + totals.pipeline.n,
    startBuildNodeMs: totals.node.ms,
    startBuildProgramMs: totals.program.ms,
    startBuildPipelineMs: totals.pipeline.ms,
  }
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const response = await fetch(path)
  if (!response.ok) throw new Error(`${path}: ${response.status}`)
  return response.arrayBuffer()
}

/**
 * Mounts the engine on `canvas` and starts loading at once; the HUD sees
 * `state.ready` once the opening view is built and its pipelines with it
 * (`api/start-hold.ts`). The URL options in `api/options.ts` and the render
 * settings in `render/settings.ts` are read once, here. Call `dispose()` before the canvas is removed.
 */
export function startEngine(canvas: HTMLCanvasElement, start: EngineStart = {}): Engine {
  // The browser keeps 250 resource timings by default; the start fetches more, and its download time is read from them.
  performance.setResourceTimingBufferSize(2000)
  const readers: ((canvas: HTMLCanvasElement) => void)[] = []
  applyLookSet(location.search)
  const inputs: BindingInputs = { options: readStartOptions(location.search), start, fetchBytes, readFrame: (read) => readers.push(read), sceneDepth: () => rigs?.current?.graph.sceneDepth ?? null }
  let overrides = readRenderOverrides(location.search)
  let settings: RenderSettings = readRenderSettings(location.search)
  const uniforms = createFrameUniforms()
  const scene = new Scene()
  const overlay = createOverlay()
  // The scene pass and each shadow cascade would walk every matrix again; once a frame is enough.
  scene.matrixWorldAutoUpdate = false
  scene.backgroundNode = skyBackground(uniforms)
  const camera = new PerspectiveCamera(60, 1, NEAR, FAR)
  const events = new EngineEvents()
  const cpu = new CpuProfile()
  const renderSlot = cpu.slot('render')
  const warmSlot = cpu.slot('other tier warm')
  const streaming = new Streamer(cpu.clock, cpu)
  const bindings = createBindings(inputs)
  const registry = new SystemRegistry<SystemContext, FrameContext>(cpu)
  for (const binding of bindings) registry.register(binding.system)

  let gpu: GpuRenderer | null = null
  let rigs: TierRigs | null = null
  let governor: TierGovernor | null = null
  /** A `?tier=` in the URL or a shot pins the tier; the governor then only watches. */
  const tierPinned = new URLSearchParams(location.search).has('tier') || inputs.options.shot
  if (!tierPinned && start.ultra?.on) settings = settingsForTier('ultra', settings.backend, overrides)
  let data: WorldData | null = null
  let disposed = false
  let loadError = ''
  let paused = false
  /** Paused by the player or in the settings menu, not frozen by a test: the other tier may build at full speed. */
  let playerPaused = false
  let settingsOpen = false
  let gameTime = 0
  let last = -1
  let sinceState = STATE_SECONDS
  let drawn = false
  let mapLiveOn = false
  const hold = new StartHold()
  const warmQueue: TierRig[] = []
  // ms since the page opened: the engine mounted, the GPU device made, the world data opened, every system built, the opening view in, the warm frame drawn and the screen lifted.
  const startTimes = { engineMs: Math.round(performance.now()), deviceMs: 0, worldMs: 0, systemsMs: 0, settledAtMs: 0, warmedAtMs: 0, shownAtMs: 0, firstFrameMs: 0, settleMs: 0, warmMs: 0, warmShown: 0, readyMs: 0, timedOut: false, gpuClass: '', otherTierMs: 0, passesMs: 0, settleCpu: '' }
  let downloads: Downloads | null = null
  let builds: BuildWatch | null = null
  /** Each `SystemContext.precompile` call: the root's name, the objects drawn and the ms it took. */
  const precompiled: { name: string; objects: number; ms: number }[] = []
  /** False until every system's `init` has returned; `resize` waits for it. */
  let systemsUp = false
  let lastSwitchMs = 0
  /** When the other tier's warming began, -1 before. */
  let otherTierFrom = -1
  let warmAsked = false
  let drawOtherAsked = false
  let frames = 0
  let passesQueued = false
  let lastWarmScan = 0
  const meter = new FrameMeter()
  const frameContext: FrameContext = { dt: 0, time: 0, now: 0, camera, settings }
  const debug = new EngineDebugHooks({
    get gpu() {
      return gpu
    },
    get graph() {
      return rigs?.current?.graph ?? null
    },
    get settings() {
      return settings
    },
    systems: registry.names,
    cpu,
    scene,
    get loadError() {
      return loadError
    },
    unsettled: () => (drawn ? registry.unsettled() : [...registry.unsettled(), 'first frame']),
    ticks: () => registry.ticks(),
    setQuality: (level) => setTier(level),
    warmOtherTier: () => {
      warmAsked = true
    },
    drawOtherTier: () => {
      drawOtherAsked = true
    },
    freeze: (on) => {
      paused = on
    },
    governorMs: () => governor?.readout().smoothedMs ?? -1,
    systemStats: () => Object.assign({
      startEngineMs: startTimes.engineMs,
      startDeviceMs: startTimes.deviceMs,
      startWorldMs: startTimes.worldMs,
      startSystemsMs: startTimes.systemsMs,
      startSettledAtMs: startTimes.settledAtMs,
      startWarmedAtMs: startTimes.warmedAtMs,
      startShownAtMs: startTimes.shownAtMs,
      startSystemInit: [...registry.initMs].map(([name, ms]) => `${name} ${ms}`).join(', '),
      startDownloadFiles: downloads?.files ?? 0,
      startDownloadBytes: downloads?.bytes ?? 0,
      startDownloadBusyMs: downloads?.busyMs ?? 0,
      startDownloadLastMs: downloads?.lastMs ?? 0,
      ...buildStats(builds),
      startPrecompiles: precompiled.map((p) => `${p.name} ${p.objects} objects ${p.ms} ms`).join(', '),
      startPrecompileMs: precompiled.reduce((sum, p) => sum + p.ms, 0),
      startFirstFrameMs: startTimes.firstFrameMs,
      startSettleMs: startTimes.settleMs,
      startSettleCpu: startTimes.settleCpu,
      startTimedOut: startTimes.timedOut ? 1 : 0,
      startWarmMs: startTimes.warmMs,
      otherTierCompileMs: startTimes.otherTierMs,
      otherTierLeft: rigs?.warmingLeft ?? 0,
      startOtherPassesMs: startTimes.passesMs,
      startWarmShown: startTimes.warmShown,
      startGpuClass: startTimes.gpuClass,
      tierSwitchMs: lastSwitchMs,
      tierAuto: governor?.auto ? 1 : 0,
      governor: governor ? JSON.stringify(governor.readout()) : '',
      startReadyMs: startTimes.readyMs,
      startReadyAt: [...hold.readyAt].map(([name, ms]) => `${name} ${ms}`).join(', '),
      startHeldFrames: hold.framesDrawn,
      startUnready: hold.unready.join(', '),
      viewUnready: registry.unreadyInView().join(', '),
    }, ...bindings.map((binding) => binding.stats?.() ?? {})),
  })
  const shots = new ShotHooks({
    counts: () => {
      const info = gpu?.renderer.info
      return { calls: info?.render.drawCalls ?? 0, triangles: info?.render.triangles ?? 0, geometries: info?.memory.geometries ?? 0, textures: info?.memory.textures ?? 0 }
    },
    // Not `state.paused`: that opens the pause dialog over the view.
    pause: (on) => {
      paused = on
    },
    moveToShot,
    lineEnds: () => {
      const stations = data?.line.stations
      if (!stations || stations.length < 2) return null
      const a = stations[0]!.world
      const b = stations[stations.length - 1]!.world
      return [a[0]!, a[2]!, b[0]!, b[2]!]
    },
    heightAt: (x, z) => data?.field.sampleHeight(x, z) ?? 0,
    stats: () => window.__sceneStats?.() ?? {},
  }, inputs.options.shot)
  writeStartState(settings)

  /** Draws with `settings` from now on, reusing the tier's rig when it has one. */
  function applySettings(next: RenderSettings): void {
    settings = next
    frameContext.settings = settings
    streaming.frameBudgetMs = settings.streamingMs
    writeTierState(settings)
    if (!rigs) return
    const began = performance.now()
    const size = rigs.use(settings)
    if (size) resized(size)
    lastSwitchMs = Math.round(performance.now() - began)
  }

  function switchTier(tier: Tier): void {
    if (tier === settings.tier) return
    applySettings(settingsForTier(tier, settings.backend, overrides))
    governor?.set(tier)
  }

  function setTier(level: Parameters<typeof tierForQuality>[0]): void {
    state.quality = level === 'low' || level === 'medium' ? level : 'high'
    state.qualityAuto = level === 'auto'
    if (governor) governor.auto = level === 'auto'
    // Auto keeps the tier drawn now and lets the governor move it.
    if (level !== 'auto') switchTier(tierForQuality(level))
    state.ultra = settings.tier === 'ultra'
  }

  let box: CanvasBox = { width: innerWidth, height: innerHeight, pixelRatio: devicePixelRatio || 1, deviceWidth: 0, deviceHeight: 0 }

  /** The canvas fills its parent; its size comes from there, in device pixels where the browser reports them. */
  function observed(entries: ResizeObserverEntry[]): void {
    const parent = canvas.parentElement
    const entry = entries[entries.length - 1]
    const device = entry?.devicePixelContentBoxSize?.[0]
    box = {
      width: parent?.clientWidth || innerWidth,
      height: parent?.clientHeight || innerHeight,
      pixelRatio: devicePixelRatio || 1,
      deviceWidth: device?.inlineSize ?? 0,
      deviceHeight: device?.blockSize ?? 0,
    }
    const size = rigs?.resize(box)
    if (size) resized(size)
  }

  /** The canvas takes its CSS size, so each drawn pixel is one screen pixel; it may overhang its box by a few pixels on the right and bottom. */
  function resized(size: CanvasSize): void {
    canvas.style.width = `${size.cssWidth}px`
    canvas.style.height = `${size.cssHeight}px`
    const { width, height } = size
    camera.aspect = width / Math.max(height, 1)
    camera.updateProjectionMatrix()
    if (systemsUp) registry.resize(width, height)
  }

  /** Every binding's part of a pinned shot, in update order, so each sees the camera the ones before it placed. */
  function placeShot(next: ReturnType<typeof readStartOptions>): void {
    const heightAt = (x: number, z: number): number => data?.field.sampleHeight(x, z) ?? 0
    for (const binding of bindings) {
      binding.shot?.(next, { camera, heightAt })
      camera.updateMatrixWorld()
    }
  }

  /** `__setShot`: the render settings the URL pins, then every system, as a fresh page with `search` would start. */
  function moveToShot(search: string): void {
    if (!data) throw new Error('world not ready')
    overrides = readRenderOverrides(search)
    const next = readRenderSettings(search)
    if (JSON.stringify(next) !== JSON.stringify(settings)) {
      rigs?.clear()
      applySettings(next)
      governor?.set(next.tier)
    }
    applyLookSet(search)
    placeShot(readStartOptions(search))
  }

  function writeState(made: GpuRenderer): void {
    for (const binding of bindings) binding.writeState?.()
    meter.write(made.renderer.info.render)
    if (shots.maySettle()) debug.checkSettled()
  }

  function frame(now: number): void {
    if (!gpu || !rigs) return
    if (gpu.pacer.behind()) return
    const workStart = cpu.clock()
    const wallDt = last < 0 ? 0 : Math.min((now - last) / 1000, 1)
    last = now
    cpu.frame(wallDt * 1000)
    // The world stands still under the loading screen, so the game shows the start exactly as placed.
    const dt = paused || hold.holding || bindings.some((binding) => binding.holdsWorld?.()) ? 0 : Math.min(wallDt, MAX_DT)
    gameTime += dt
    frameContext.dt = dt
    frameContext.time = gameTime
    frameContext.now = now
    registry.frame(frameContext, wallDt)
    streaming.run()
    uniforms.time.value = gameTime
    const renderStart = cpu.clock()
    const buildsBefore = builds?.total ?? 0
    let warmMs = 0
    rigs.place()
    scene.updateMatrixWorld()
    // Covered by the loading screen, frames while the view streams in are left undrawn so streaming has the time; the warm frame builds what a draw would.
    const undrawn = hold.settling
    const warming = undrawn ? undefined : warmQueue.shift()
    if (warming) {
      startTimes.settledAtMs = Math.round(performance.now())
      startTimes.warmShown = rigs.warm(warming)
      startTimes.warmMs = Math.round(cpu.clock() - renderStart)
      startTimes.warmedAtMs = Math.round(performance.now())
    } else if (passesQueued && !undrawn) {
      // The other tier's passes, the frame after the warm; its objects build in idle frames after the start.
      passesQueued = false
      const other = rigs.other((tier) => settingsForTier(tier, settings.backend, overrides))
      if (other) rigs.warmPasses(other)
      startTimes.passesMs = Math.round(cpu.clock() - renderStart)
    } else if (drawOtherAsked && !undrawn) {
      drawOtherAsked = false
      const other = rigs.other((tier) => settingsForTier(tier, settings.backend, overrides))
      if (other) rigs.warmPasses(other)
      else rigs.render()
    } else if (!undrawn) {
      const idle = playerPaused || settingsOpen
      if (!hold.holding && (++frames % WARM_EVERY === 0 || idle)) {
        const warmStart = cpu.clock()
        warmOtherTier(now, idle)
        warmMs = cpu.clock() - warmStart
        cpu.add(warmSlot, warmMs)
      }
      rigs.render()
    }
    const renderMs = cpu.clock() - renderStart
    gpu.pacer.submitted()
    cpu.add(renderSlot, renderMs - warmMs)
    if (readers.length > 0) for (const read of readers.splice(0)) read(canvas)
    meter.add(wallDt * 1000)
    debug.frame(wallDt * 1000, now)
    shots.frame(wallDt * 1000, cpu.clock() - workStart, renderMs)
    if (mapLiveOn) writeMapLive(camera.position, state.heading)
    sinceState += wallDt
    if (sinceState >= STATE_SECONDS) {
      sinceState = 0
      writeState(gpu)
    }
    if (!drawn) {
      drawn = true
      // Not `now`: that is when the browser began the frame, which can be before the systems finished.
      startTimes.firstFrameMs = Math.round(performance.now())
    }
    if (hold.holding) holdStart(now, (builds?.total ?? 0) !== buildsBefore)
    else {
      if (streaming.frameBudgetMs > settings.streamingMs && (now - startTimes.readyMs > CATCH_UP_MS || (sinceState === 0 && registry.unsettled().length === 0))) streaming.frameBudgetMs = settings.streamingMs
      steer(wallDt, renderMs)
    }
  }

  /**
   * The other tier's pipelines, built a small batch at a time, so a later
   * switch builds nothing. Building costs frames, so in play it runs only
   * while the governor expects a change; while the player has paused or has
   * the settings menu open (`idle`), where a switch is chosen, it runs every
   * frame with a larger batch.
   */
  function warmOtherTier(now: number, idle: boolean): void {
    if (!rigs) return
    if (!warmAsked && !idle && !governor?.wantsOther) return
    if (!idle && otherTierFrom < 0 && registry.unsettled().length > 0 && now - startTimes.readyMs < OTHER_TIER_AFTER_MS) return
    const other = rigs.other((tier) => settingsForTier(tier, settings.backend, overrides))
    if (!other) return
    if (otherTierFrom < 0 || (rigs.warmingLeft === 0 && now - lastWarmScan >= WARM_RESCAN_MS)) {
      if (otherTierFrom < 0) {
        otherTierFrom = now
        const passStart = cpu.clock()
        rigs.warmPasses(other)
        startTimes.passesMs = Math.round(cpu.clock() - passStart)
      }
      lastWarmScan = now
      rigs.startWarming(other)
    }
    const rig = rigs
    const budget = idle ? WARM_IDLE_MS : WARM_STEP_MS
    if (builds) builds.aside(() => rig.warmStep(budget))
    else rig.warmStep(budget)
    if (rigs.warmingLeft === 0 && startTimes.otherTierMs === 0) startTimes.otherTierMs = Math.round(now - otherTierFrom)
  }

  function steer(wallDt: number, renderMs: number): void {
    if (governor && gpu) {
      const otherReady = otherTierFrom >= 0 && rigs !== null && rigs.warmingLeft === 0
      const change = governor.update({ frameMs: wallDt * 1000, gpuMs: gpu.timestamps && state.gpuMs > 0 ? state.gpuMs : null, renderMs }, otherReady)
      if (change) {
        applySettings(settingsForTier(change, settings.backend, overrides))
        state.ultra = change === 'ultra'
      }
    }
  }

  /**
   * Keeps the loading screen up, streaming at full speed, until the opening
   * view is built at its final level and a few drawn frames in a row build
   * no shader or pipeline. `built` is true when this frame built one.
   */
  function holdStart(now: number, built: boolean): void {
    const step = hold.step(now, registry.unreadyInView(), built)
    state.startProgress = hold.progress
    if (step === 'warm' && rigs) {
      startTimes.settleMs = Math.round(hold.settledMs)
      startTimes.settleCpu = settleCpu(cpu.read())
      startTimes.timedOut = hold.timedOut
      if (rigs.current) warmQueue.push(rigs.current)
    }
    if (step !== 'show') return
    startTimes.timedOut = hold.timedOut
    startTimes.readyMs = Math.round(now)
    startTimes.shownAtMs = Math.round(performance.now())
    downloads = downloadsBefore(performance.getEntriesByType('resource') as PerformanceResourceTiming[], now)
    streaming.hurry = false
    streaming.frameBudgetMs = Math.max(settings.streamingMs, CATCH_UP_BUDGET_MS)
    writeReadyState()
    debug.markReady()
    shots.markReady()
  }

  /**
   * On auto, a dedicated GPU starts on Ultra. Chosen before the systems
   * start, so what they precompile builds for that tier. No frame is
   * measured yet: the adapter's name decides, and the governor steps down
   * within seconds if Ultra runs slow, or up from High on an unnamed GPU
   * with room.
   */
  function chooseStartTier(made: GpuRenderer): void {
    startTimes.gpuClass = gpuClass(made.adapter)
    if (!governor?.auto || settings.tier === 'ultra') return
    if (governor.roomForUltra(null, 0)) {
      switchTier('ultra')
      state.ultra = true
    }
  }

  /** `SystemContext.precompile`: during the systems' `init` only, `root` drawn once in the tier the game starts on. */
  async function precompile(root: Object3D): Promise<void> {
    if (systemsUp || !rigs || !gpu) return
    const began = performance.now()
    beginNodeFrame(gpu.renderer)
    const objects = rigs.precompile(root)
    precompiled.push({ name: root.name || root.type, objects, ms: Math.round(performance.now() - began) })
  }

  const resizeObserver = new ResizeObserver(observed)
  const observedElement = canvas.parentElement ?? canvas
  try {
    resizeObserver.observe(observedElement, { box: 'device-pixel-content-box' })
  } catch {
    resizeObserver.observe(observedElement)
  }

  async function boot(): Promise<void> {
    // Until the game shows the loading screen covers it, so streaming may take whole frames.
    streaming.hurry = true
    state.gpuUnsupported = ''
    const made = await createGpuRenderer(canvas, { backend: settings.backend, timestamps: true, deviceMode: inputs.options.device })
    if (disposed) {
      made.dispose()
      return
    }
    gpu = made
    // Made before the systems, so the start's builds, their precompiles among them, are timed too.
    builds = new BuildWatch(made.renderer)
    startTimes.deviceMs = Math.round(performance.now())
    state.startProgress = 0.1
    // The loading screen stays up until the opening view is final anyway, so every tile is written before the first frame and the ground is built once.
    const world = await openWorld(fetchBytes, flightFocus(inputs), true)
    if (disposed) {
      world.cancelled = true
      return
    }
    data = world
    startTimes.worldMs = Math.round(performance.now())
    const renderer = made.renderer
    const heightAt = (x: number, z: number): number => world.field.sampleHeight(x, z)
    const ground = new GroundLayers(heightAt)
    state.startProgress = 0.25
    // The rigs come before the systems, which precompile through the one the game starts on.
    rigs = new TierRigs(renderer, scene, camera, uniforms, overlay)
    rigs.resize(box)
    const ratio = Math.min(devicePixelRatio || 1, TIERS.ultra.maxPixelRatio)
    governor = new TierGovernor(gpuClass(made.adapter), ultraCostFactor(TIERS.high.sceneScale, Math.min(devicePixelRatio || 1, TIERS.high.maxPixelRatio), TIERS.ultra.sceneScale, ratio), settings.tier)
    governor.auto = !tierPinned
    applySettings(settings)
    chooseStartTier(made)
    await registry.init({
      renderer, scene, camera, canvas, uniforms, events, data: world, streaming, heightAt, ground, overlay,
      floorAt: (x, z, y) => ground.floorAt(x, z, y),
      surfaceAt: (x, z) => ground.surfaceAt(x, z),
      covered: (x, z) => ground.covered(x, z),
      precompile,
    })
    if (disposed) return
    systemsUp = true
    startTimes.systemsMs = Math.round(performance.now())
    state.startProgress = 0.4
    // A pinned shot starts as `__setShot` would move a loaded world there, so the two agree.
    if (inputs.options.shot) placeShot(inputs.options)
    applySettings(settings)
    state.ultra = settings.tier === 'ultra'
    debug.attach(made.timestamps ? new GpuPassProfiler(renderer) : null, builds)
    renderer.setAnimationLoop(frame)
  }

  boot().catch((error: unknown) => {
    if (disposed) return
    loadError = error instanceof Error ? error.message : String(error)
    if (error instanceof GpuUnsupportedError) {
      state.gpuUnsupported = loadError
      console.warn(`no WebGPU for the game: ${loadError}`)
      return
    }
    console.error(`engine failed to start: ${loadError}`)
  })

  /** The commands the loop itself owns; false for a system's. */
  function engineCommand(command: EngineCommand): boolean {
    switch (command.name) {
      case 'quality':
        setTier(command.level)
        return true
      case 'pause':
        paused = command.on
        playerPaused = command.on
        state.paused = command.on
        return true
      case 'settingsOpen':
        settingsOpen = command.on
        return true
      case 'mapLive':
        mapLiveOn = command.on
        if (command.on) writeMapLive(camera.position, state.heading)
        return true
      case 'readFrame':
        readers.push(command.read)
        return true
      case 'rebuildLook':
        rigs?.clear()
        applySettings(settings)
        return true
      case 'sound':
        if (command.volume !== undefined) state.soundVolume = Math.min(Math.max(command.volume, 0), 1)
        if (command.muted !== undefined) state.soundMuted = command.muted
        if (command.musicVolume !== undefined) state.musicVolume = Math.min(Math.max(command.musicVolume, 0), 1)
        if (command.music !== undefined) state.musicOn = command.music
        return true
      default:
        return false
    }
  }

  return {
    /** A command no system takes is ignored. */
    command(command: EngineCommand): void {
      if (engineCommand(command)) return
      for (const binding of bindings) if (binding.command?.(command)) return
    },
    dispose(): void {
      disposed = true
      resizeObserver.disconnect()
      gpu?.renderer.setAnimationLoop(null)
      shots.dispose()
      debug.dispose()
      rigs?.dispose()
      rigs = null
      registry.dispose()
      for (const binding of bindings) binding.dispose?.()
      events.clear()
      uniforms.dispose()
      if (data) data.cancelled = true
      gpu?.dispose()
      clearEngineState()
    },
  }
}
