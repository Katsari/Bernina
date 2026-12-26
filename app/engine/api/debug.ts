/**
 * The window hooks shots, tests and the measuring script read, and the GPU
 * pass times for the debug overlay. Installed by `startEngine` and removed
 * by its `dispose`. They ship in every build, because the shots and the
 * start test run against the built site.
 */
import { Vector2, type Object3D } from 'three/webgpu'
import type { RenderGraph } from '../render/pipeline'
import type { FrameScan } from '../render/frame-scan'
import type { GpuPassProfiler, PassTimes } from '../render/profiler'
import type { GpuRenderer } from '../render/renderer'
import type { RenderSettings } from '../render/settings'
import type { CpuProfile, CpuProfileRead } from '../systems/cpu-profile'
import { BuildWatch, type LateBuild } from '../render/build-watch'
import { DrawCensus, type CensusLine } from '../render/draw-census'
import { hasVertices } from '../render/warm'
import { state } from './state'

export interface EngineMeasure extends PassTimes {
  backend: string
  adapter: string
  timestamps: boolean
  settings: RenderSettings
  passNames: string[]
  width: number
  height: number
  frames: number
  meanFrameMs: number
  triangles: number
  drawCalls: number
}

export interface EngineProfile {
  cpu: CpuProfileRead
  /** GPU ms per pass, sampled every half second over the same frames. */
  gpu: PassTimes
  /** Shader and pipeline builds over the same frames, the last 500. */
  builds: LateBuild[]
}

/** One frame of `__engine.trace`. */
export interface FrameTraceEntry {
  /** The frame's `requestAnimationFrame` time, ms; the same number a page's own callback gets that frame. */
  now: number
  /** Wall ms since the frame before. */
  wallMs: number
  tier: string
  /** Drawing buffer pixels. */
  width: number
  height: number
  /** CPU ms per slot this frame (systems, ticks, streaming jobs, render), slots under 0.5 ms left out. */
  slots: Record<string, number>
  /** Shader and pipeline builds this frame, the other tier's warming included, and their main-thread ms. */
  builds: number
  buildMs: number
  drawCalls: number
  triangles: number
  geometries: number
  textures: number
  /** The tier governor's smoothed frame ms, or -1 without one. */
  governorMs: number
}

export interface EngineDebug {
  /** Starts summing CPU ms per system and GPU ms per pass from this frame. */
  startProfile(): void
  /** The sums since `startProfile`, and stops. */
  stopProfile(): EngineProfile
  /** Objects under each child of the scene: all, visible, those whose matrix is composed every frame, and visible shadow casters. */
  census(): Record<string, { objects: number; visible: number; autoMatrix: number; casters: number }>
  /** Waits `frames` frames and `samples` GPU timestamp readbacks (20 if not given), then resolves the mean frame time and GPU ms per pass over them. */
  measure(frames: number, samples?: number): Promise<EngineMeasure>
  /** Names of the systems still loading or building. */
  unsettled(): string[]
  /** Frames the engine has run since it started, those left undrawn under the loading screen included. */
  frames(): number
  /** `tick` calls so far of each system that ticks; once every entry has grown, every system has planned for the camera as it is now. */
  ticks(): number[]
  /** NaN, infinite and negative pixel counts in the last frame's scene colour and pass targets; empty before the graph exists. */
  scanFrame(): Promise<Record<string, FrameScan>>
  /** The menu's quality choice. */
  setQuality(level: 'auto' | 'low' | 'medium' | 'high' | 'ultra'): void
  /** Builds the other tier in idle frames, as a dedicated GPU does on its own; `__sceneStats().otherTierCompileMs` turns non-zero when done. */
  warmOtherTier(): void
  /** In the next frame, draws the other tier's render graph once, empty, as its warming does, before the frame on screen. */
  drawOtherTier(): void
  /** The builds after the start since the last read, the last 500 of them. */
  builds(): LateBuild[]
  /** Starts or stops keeping a `FrameTraceEntry` for every frame; starting clears what was kept. */
  trace(on: boolean): void
  /** The frames kept since the trace started. */
  traceRead(): FrameTraceEntry[]
  /** Holds every moving thing still (flyer, trains, wind, clouds) while frames and streaming go on, without the pause menu; for comparing frames. */
  freeze(on: boolean): void
  /** Names of the meshes drawn in the last frame's scene, visible down from the scene; unnamed ones as their type. */
  shownNames(): string[]
  /** Names of the visible meshes that have no vertices to draw. */
  emptyMeshes(): string[]
  /**
   * Takes every object named `name`, or named with it and a dash before
   * more, out of the camera's layer (`masked`) or puts it back, so a test can
   * tell what draws a pixel. Returns the objects changed.
   */
  mask(name: string, masked: boolean): number
  /** The next whole frame's draws by camera, object and material, most first. */
  drawList(): Promise<CensusLine[]>
}

declare global {
  interface Window {
    __sceneReady?: boolean
    __sceneSettled?: boolean
    __sceneStats?: () => Record<string, number | string>
    __engine?: EngineDebug
  }
}

export function installDebug(debug: EngineDebug, stats: () => Record<string, number | string>): void {
  window.__sceneReady = false
  window.__sceneSettled = false
  window.__sceneStats = stats
  window.__engine = debug
}

export function removeDebug(): void {
  delete window.__sceneReady
  delete window.__sceneSettled
  delete window.__sceneStats
  delete window.__engine
}

/** Seconds between two GPU timestamp readbacks. */
const PROFILE_SECONDS = 0.5
/**
 * Frames between two readbacks at most. three.js keeps 1,024 passes of
 * timestamps and starts over when full, keeping only what follows, so a
 * fast display at half a second a readback lost every pass but the last.
 */
const PROFILE_FRAMES = 12

/** What the hooks read from the engine, live: the renderer and graph come and go. */
export interface DebugSource {
  readonly gpu: GpuRenderer | null
  readonly graph: RenderGraph | null
  readonly settings: RenderSettings
  readonly systems: readonly string[]
  readonly cpu: CpuProfile
  readonly scene: Object3D
  readonly loadError: string
  /** Names of what still loads or builds, 'first frame' included. */
  unsettled(): string[]
  ticks(): number[]
  /** The tier governor's smoothed frame ms, -1 without one. */
  governorMs(): number
  /** Every system binding's stats. */
  systemStats(): Record<string, number | string>
  setQuality(level: 'auto' | 'low' | 'medium' | 'high' | 'ultra'): void
  warmOtherTier(): void
  drawOtherTier(): void
  freeze(on: boolean): void
}

/** The window hooks and the GPU pass profiler of one mounted engine. */
export class EngineDebugHooks {
  private profiler: GpuPassProfiler | null = null
  private builds: BuildWatch | null = null
  private sampling = false
  private recording: number[] | null = null
  private tracing: FrameTraceEntry[] | null = null
  private traced: FrameTraceEntry[] = []
  private traceBuilds = 0
  private traceBuildMs = 0
  private readonly traceSize = new Vector2()
  private sinceProfile = 0
  private framesSinceProfile = 0
  private profiling = false
  private frameCount = 0
  private drawCensus: { census: DrawCensus; done: (lines: CensusLine[]) => void } | null = null

  constructor(private readonly source: DebugSource) {
    installDebug({
      measure: (frames, samples) => this.measure(frames, samples),
      unsettled: () => source.unsettled(),
      frames: () => this.frameCount,
      ticks: () => source.ticks(),
      startProfile: () => this.startProfile(),
      stopProfile: () => this.stopProfile(),
      census: () => this.census(),
      scanFrame: () => source.graph?.scan() ?? Promise.resolve({}),
      setQuality: (level) => source.setQuality(level),
      warmOtherTier: () => source.warmOtherTier(),
      drawOtherTier: () => source.drawOtherTier(),
      builds: () => this.builds?.read() ?? [],
      trace: (on) => {
        if (on) this.traced = []
        this.tracing = on ? this.traced : null
        this.traceBuilds = this.builds?.total ?? 0
        this.traceBuildMs = this.builds?.totalMs ?? 0
      },
      traceRead: () => this.traced,
      freeze: (on) => source.freeze(on),
      shownNames: () => this.shownNames(),
      emptyMeshes: () => this.emptyMeshes(),
      mask: (name, masked) => this.mask(name, masked),
      drawList: () => this.drawList(),
    }, () => this.stats())
  }

  /** Takes ownership of `profiler`, null when the GPU has no timestamp queries, and of `builds`. */
  attach(profiler: GpuPassProfiler | null, builds: BuildWatch | null = null): void {
    this.profiler?.dispose()
    this.profiler = profiler
    this.builds?.dispose()
    this.builds = builds
  }

  /** Once a frame after it is drawn; `ms` is the frame's wall time, `now` its animation frame time. */
  frame(ms: number, now: number): void {
    this.frameCount++
    this.countDraws()
    this.recording?.push(ms)
    if (this.tracing) this.traceFrame(ms, now, this.tracing)
    this.sinceProfile += ms / 1000
    if (this.sinceProfile < PROFILE_SECONDS && ++this.framesSinceProfile < PROFILE_FRAMES) return
    this.sinceProfile = 0
    this.framesSinceProfile = 0
    this.profile()
  }

  private traceFrame(ms: number, now: number, into: FrameTraceEntry[]): void {
    const renderer = this.source.gpu?.renderer
    if (!renderer) return
    renderer.getDrawingBufferSize(this.traceSize)
    const builds = this.builds?.total ?? 0
    const buildMs = this.builds?.totalMs ?? 0
    into.push({
      now,
      wallMs: Math.round(ms * 10) / 10,
      tier: this.source.settings.tier,
      width: this.traceSize.x,
      height: this.traceSize.y,
      slots: this.source.cpu.frameSlots(0.5),
      builds: builds - this.traceBuilds,
      buildMs: Math.round((buildMs - this.traceBuildMs) * 10) / 10,
      drawCalls: renderer.info.render.drawCalls,
      triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      governorMs: this.source.governorMs(),
    })
    this.traceBuilds = builds
    this.traceBuildMs = buildMs
  }

  markReady(): void {
    window.__sceneReady = true
    this.builds?.arm()
  }

  /** Call at the HUD rate; `__sceneSettled` turns true once and stays. */
  checkSettled(): void {
    if (!window.__sceneSettled && this.source.unsettled().length === 0) window.__sceneSettled = true
  }

  /** Reads the last resolved frame's pass times into the HUD; one readback at a time. */
  private profile(): void {
    const profiler = this.profiler
    if (!profiler || this.sampling) return
    this.sampling = true
    profiler.sample().then(() => {
      this.sampling = false
      if (this.profiler !== profiler || this.recording || this.profiling) return
      const times = profiler.read()
      state.gpuMs = times.frameMs
      state.gpuPasses = Object.entries(times.passes).map(([name, ms]) => ({ name, ms }))
      profiler.reset()
    }).catch(() => {
      this.sampling = false
    })
  }

  private drawList(): Promise<CensusLine[]> {
    const renderer = this.source.gpu?.renderer
    if (!renderer || this.drawCensus) return Promise.resolve([])
    return new Promise((done) => {
      this.drawCensus = { census: new DrawCensus(renderer), done }
    })
  }

  /** Counting starts at the end of one frame and stops at the end of the next, so it holds exactly one frame. */
  private countDraws(): void {
    const counting = this.drawCensus
    if (!counting) return
    if (!counting.census.counting) {
      counting.census.start()
      return
    }
    this.drawCensus = null
    counting.done(counting.census.stop())
  }

  private census(): Record<string, { objects: number; visible: number; autoMatrix: number; casters: number }> {
    const counts: Record<string, { objects: number; visible: number; autoMatrix: number; casters: number }> = {}
    for (const child of this.source.scene.children) {
      const key = `${child.name || child.type} ${child.id}`
      const count = { objects: 0, visible: 0, autoMatrix: 0, casters: 0 }
      child.traverseVisible((o) => {
        if ((o as { isMesh?: boolean }).isMesh && o.castShadow) count.casters++
      })
      child.traverse((o) => {
        count.objects++
        if (o.visible) count.visible++
        if (o.matrixAutoUpdate) count.autoMatrix++
      })
      counts[key] = count
    }
    return counts
  }

  private shownNames(): string[] {
    const names = new Set<string>()
    this.source.scene.traverseVisible((o) => {
      if ((o as { isMesh?: boolean }).isMesh) names.add(o.name || o.type)
    })
    return [...names].sort()
  }

  private emptyMeshes(): string[] {
    const names: string[] = []
    this.source.scene.traverseVisible((o) => {
      if ((o as { isMesh?: boolean }).isMesh && !hasVertices(o)) names.push(o.name || o.type)
    })
    return names
  }

  private mask(name: string, masked: boolean): number {
    let changed = 0
    this.source.scene.traverse((o) => {
      if (o.name !== name && !o.name.startsWith(`${name}-`)) return
      if (masked) o.layers.disable(0)
      else o.layers.enable(0)
      changed++
    })
    return changed
  }

  private startProfile(): void {
    this.profiling = true
    this.source.cpu.read()
    this.builds?.read()
    this.profiler?.reset()
  }

  private stopProfile(): EngineProfile {
    this.profiling = false
    const gpu = this.profiler?.read() ?? { frameMs: 0, frameMedianMs: 0, passes: {}, samples: 0 }
    this.profiler?.reset()
    return { cpu: this.source.cpu.read(), gpu, builds: this.builds?.read() ?? [] }
  }

  private async measure(count: number, wanted = 20): Promise<EngineMeasure> {
    const { gpu, graph } = this.source
    if (!gpu || !graph) throw new Error(this.source.loadError || 'engine not started')
    const times: number[] = []
    this.recording = times
    // Wait out a readback begun before the measure, so its frames do not count.
    while (this.sampling) await new Promise((resolve) => setTimeout(resolve, 20))
    const profiler = this.profiler
    profiler?.reset()
    let samples = 0
    // A readback that finds no resolved frame adds no sample, so the tries are capped.
    while (times.length < count || (profiler && profiler.samples < wanted && samples < wanted * 4)) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      if (profiler) {
        this.sampling = true
        await profiler.sample().finally(() => (this.sampling = false))
      }
      samples++
    }
    this.recording = null
    const steady = times.slice(3)
    const size = gpu.renderer.getDrawingBufferSize(new Vector2())
    const result: EngineMeasure = {
      backend: gpu.backend,
      adapter: gpu.adapter,
      timestamps: gpu.timestamps,
      settings: this.source.settings,
      passNames: [...graph.passes],
      width: size.x,
      height: size.y,
      frames: steady.length,
      meanFrameMs: Math.round((steady.reduce((a, b) => a + b, 0) / Math.max(steady.length, 1)) * 100) / 100,
      triangles: gpu.renderer.info.render.triangles,
      drawCalls: gpu.renderer.info.render.drawCalls,
      ...(profiler?.read() ?? { frameMs: 0, frameMedianMs: 0, passes: {}, samples: 0 }),
    }
    profiler?.reset()
    return result
  }

  private stats(): Record<string, number | string> {
    const { gpu, graph, settings } = this.source
    return {
      engine: 'webgpu',
      backend: gpu?.backend ?? '',
      adapter: gpu?.adapter ?? '',
      tier: settings.tier,
      passes: graph ? graph.passes.join(', ') : '',
      systems: this.source.systems.join(', '),
      unsettled: this.source.unsettled().join(', '),
      loadError: this.source.loadError,
      gpuUnsupported: state.gpuUnsupported,
      gpuErrors: gpu?.errors.count ?? 0,
      gpuFramesSkipped: gpu?.pacer.skipped ?? 0,
      gpuFirstErrors: gpu?.errors.first.join(' | ') ?? '',
      vertexStorageBuffers: gpu?.vertexStorageBuffers ?? 0,
      compatibility: gpu?.compatibility ? 1 : 0,
      time: state.time,
      dayTime: state.dayTime,
      fps: state.fps,
      frameTime: state.frameTime,
      gpuMs: state.gpuMs,
      drawCalls: state.drawCalls,
      triangles: state.triangles,
      lateBuilds: this.builds?.count ?? 0,
      ...this.source.systemStats(),
    }
  }

  dispose(): void {
    this.attach(null)
    removeDebug()
    state.gpuMs = 0
    state.gpuPasses = []
  }
}
