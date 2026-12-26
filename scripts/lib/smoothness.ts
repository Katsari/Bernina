/**
 * The arithmetic of the start smoothness probe: frame times per second
 * after the loading screen lifts, the targets they are checked against, and
 * what each long frame did. No browser, so `npm run test:smoothness` checks
 * it in Node.
 */

/** What the page counted between two animation frames: WebGPU calls and bytes, from wrappers round `GPUDevice` and `GPUQueue`. */
export interface GpuCounts {
  renderPipelines: number
  renderPipelinesAsync: number
  computePipelines: number
  computePipelinesAsync: number
  shaderModules: number
  /** Main-thread ms spent inside the pipeline and shader module calls. */
  pipelineCallMs: number
  buffers: number
  /** Bytes of new buffers, and of those filled at creation (geometry uploads). */
  bufferBytes: number
  mappedBytes: number
  textures: number
  textureBytes: number
  /** Bytes written by `writeBuffer`, `writeTexture` and `copyExternalImageToTexture`. */
  writeBufferBytes: number
  writeTextureBytes: number
  submits: number
  /** Compute workgroups dispatched, draws encoded and the instances they ask for (indirect draws count one). */
  workgroups: number
  draws: number
  instances: number
  /** Buffers and textures destroyed. */
  destroyed: number
}

export const GPU_COUNT_KEYS: readonly (keyof GpuCounts)[] = [
  'renderPipelines', 'renderPipelinesAsync', 'computePipelines', 'computePipelinesAsync', 'shaderModules', 'pipelineCallMs',
  'buffers', 'bufferBytes', 'mappedBytes', 'textures', 'textureBytes', 'writeBufferBytes', 'writeTextureBytes', 'submits', 'workgroups', 'draws', 'instances', 'destroyed',
]

/** One animation frame as the page saw it. */
export interface PageFrame {
  /** The frame's `requestAnimationFrame` time, ms. */
  at: number
  /** What happened since the frame before. */
  gpu: GpuCounts
}

/** One frame as the engine traced it (`__engine.traceRead()`). */
export interface EngineFrame {
  now: number
  wallMs: number
  tier: string
  width: number
  height: number
  slots: Record<string, number>
  builds: number
  buildMs: number
  drawCalls: number
  triangles: number
  geometries: number
  textures: number
  governorMs: number
}

/** A garbage collection on the page's main thread, ms in the page's clock. */
export interface GcPause {
  at: number
  ms: number
  name: string
}

export interface SecondRow {
  second: number
  frames: number
  p50: number
  p95: number
  max: number
  over33: number
  over50: number
}

/**
 * ms. A frame counts as over 33 or 50 ms when it is longer by more than
 * 1 ms, so that on a 60 Hz display a frame of exactly two or three
 * refreshes (33.3 and 50.0 ms, with timer jitter) is not counted as over.
 */
export const LONG_MS = 34
export const VERY_LONG_MS = 51

function percentile(sorted: readonly number[], share: number): number {
  if (sorted.length === 0) return 0
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))]!
}

const round = (v: number) => Math.round(v * 10) / 10

/**
 * The frames the engine drew, each with what the page counted since the
 * one drawn before. An animation frame the engine skips draws nothing, so
 * the screen keeps the last picture; timing the page's own animation frames
 * would count it as a frame.
 */
export function drawnFrames(pages: readonly PageFrame[], engine: readonly EngineFrame[]): PageFrame[] {
  const out: PageFrame[] = []
  let p = 0
  for (const e of engine) {
    const gpu = emptyCounts()
    while (p < pages.length && pages[p]!.at <= e.now) {
      for (const key of GPU_COUNT_KEYS) gpu[key] += pages[p]!.gpu[key]
      p++
    }
    out.push({ at: e.now, gpu })
  }
  return out
}

/** Frame ms from consecutive frame times; the first frame has none. */
export function frameTimes(at: readonly number[]): number[] {
  const out: number[] = []
  for (let k = 1; k < at.length; k++) out.push(at[k]! - at[k - 1]!)
  return out
}

/** One row per whole second after `from` (ms), each frame counted in the second its frame ends in. */
export function perSecond(at: readonly number[], from: number, seconds: number): SecondRow[] {
  const buckets: number[][] = Array.from({ length: seconds }, () => [])
  for (let k = 1; k < at.length; k++) {
    const second = Math.floor((at[k]! - from) / 1000)
    if (second >= 0 && second < seconds) buckets[second]!.push(at[k]! - at[k - 1]!)
  }
  return buckets.map((times, second) => summary(times, second))
}

export function summary(times: readonly number[], second = -1): SecondRow {
  const sorted = [...times].sort((a, b) => a - b)
  return {
    second,
    frames: times.length,
    p50: round(percentile(sorted, 0.5)),
    p95: round(percentile(sorted, 0.95)),
    max: round(sorted.at(-1) ?? 0),
    over33: times.filter((t) => t > LONG_MS).length,
    over50: times.filter((t) => t > VERY_LONG_MS).length,
  }
}

/** The targets: in the first 60 s no frame over 50 ms, at most 2 over 33 ms, and every second's p95 within 15 % of the settled p95 (seconds 60 to 90). */
export interface Verdict {
  first: SecondRow
  settled: SecondRow
  worstSecondP95: number
  worstSecond: number
  ok: { noFrameOver50: boolean; atMost2Over33: boolean; p95Within15: boolean }
}

export const P95_MARGIN = 1.15
export const WATCHED_SECONDS = 60
export const SETTLED_FROM = 60

export function verdict(rows: readonly SecondRow[], at: readonly number[], from: number): Verdict {
  const times = (lo: number, hi: number) => {
    const out: number[] = []
    for (let k = 1; k < at.length; k++) {
      const t = at[k]! - from
      if (t >= lo * 1000 && t < hi * 1000) out.push(at[k]! - at[k - 1]!)
    }
    return out
  }
  const first = summary(times(0, WATCHED_SECONDS))
  const settled = summary(times(SETTLED_FROM, rows.length))
  let worst = rows[0] ?? summary([])
  for (const row of rows.slice(0, WATCHED_SECONDS)) if (row.p95 > worst.p95) worst = row
  return {
    first,
    settled,
    worstSecondP95: worst.p95,
    worstSecond: worst.second,
    ok: {
      noFrameOver50: first.over50 === 0,
      atMost2Over33: first.over33 <= 2,
      p95Within15: worst.p95 <= settled.p95 * P95_MARGIN,
    },
  }
}

/** Why a long frame was long, as far as the counters tell. */
export type Cause = 'pipelines' | 'shaders' | 'node builds' | 'uploads' | 'streaming' | 'other tier warm' | 'systems' | 'gpu wait' | 'gc' | 'tier change' | 'unknown'

/** Bytes in one frame that count as an upload burst. */
export const UPLOAD_BURST = 1_000_000
/** ms of a slot group in one frame that counts as its cause. */
export const SLOT_MS = 8
/**
 * ms of the render slot that count as waiting on the GPU: the submit itself
 * takes a few ms, and the slot grows when the GPU queue is full.
 */
export const RENDER_MS = 20
/** Frames after one that made pipelines in which a long frame still counts them: the GPU process compiles them while later frames wait. */
export const PIPELINE_WAIT_FRAMES = 3

export interface LongFrame {
  /** s after the lift. */
  t: number
  /** Page ms when the frame ended. */
  at: number
  ms: number
  causes: Cause[]
  gpu: GpuCounts
  /** The engine frame before the gap: its slots, builds and tier. */
  engine: EngineFrame | null
  gcMs: number
}

/** True for CPU slots of streaming jobs, as `Streamer` names them. */
function isStream(name: string): boolean {
  return name.endsWith(' stream')
}

/**
 * The frames over `LONG_MS` from `from` for `seconds`, each with what the
 * page counted in the gap before it and the engine frame that ran just
 * before the gap (the work the gap waited for).
 */
export function longFrames(pages: readonly PageFrame[], engine: readonly EngineFrame[], gcs: readonly GcPause[], from: number, seconds: number): LongFrame[] {
  const byNow = new Map(engine.map((e) => [e.now, e]))
  const out: LongFrame[] = []
  for (let k = 1; k < pages.length; k++) {
    const page = pages[k]!
    const t = page.at - from
    if (t < 0 || t >= seconds * 1000) continue
    const ms = page.at - pages[k - 1]!.at
    if (ms <= LONG_MS) continue
    const before = byNow.get(pages[k - 1]!.at) ?? null
    const earlier = k >= 2 ? byNow.get(pages[k - 2]!.at) ?? null : null
    const gcMs = gcs.filter((g) => g.at >= pages[k - 1]!.at && g.at < page.at).reduce((sum, g) => sum + g.ms, 0)
    let made = page.gpu
    for (let j = Math.max(1, k - PIPELINE_WAIT_FRAMES); j < k && made === page.gpu; j++) {
      const g = pages[j]!.gpu
      if (g.renderPipelines + g.renderPipelinesAsync + g.computePipelines + g.computePipelinesAsync > 0) made = { ...page.gpu, renderPipelines: page.gpu.renderPipelines + g.renderPipelines, computePipelines: page.gpu.computePipelines + g.computePipelines }
    }
    out.push({ t: round(t / 1000), at: page.at, ms: round(ms), causes: causesOf(made, before, earlier, gcMs), gpu: page.gpu, engine: before, gcMs: round(gcMs) })
  }
  return out
}

export function causesOf(gpu: GpuCounts, engine: EngineFrame | null, earlier: EngineFrame | null, gcMs: number): Cause[] {
  const causes: Cause[] = []
  if (gpu.renderPipelines + gpu.renderPipelinesAsync + gpu.computePipelines + gpu.computePipelinesAsync > 0) causes.push('pipelines')
  else if (gpu.shaderModules > 0) causes.push('shaders')
  if (engine && engine.builds > 0) causes.push('node builds')
  if (gpu.mappedBytes + gpu.writeBufferBytes + gpu.writeTextureBytes + gpu.textureBytes >= UPLOAD_BURST) causes.push('uploads')
  if (engine) {
    const slots = Object.entries(engine.slots)
    const stream = slots.filter(([name]) => isStream(name)).reduce((sum, [, ms]) => sum + ms, 0)
    const systems = slots.filter(([name]) => !isStream(name) && name !== 'render' && name !== 'other tier warm').reduce((sum, [, ms]) => sum + ms, 0)
    if (stream >= SLOT_MS) causes.push('streaming')
    if ((engine.slots['other tier warm'] ?? 0) > 0) causes.push('other tier warm')
    if (systems >= SLOT_MS) causes.push('systems')
    if ((engine.slots.render ?? 0) >= RENDER_MS) causes.push('gpu wait')
    if (earlier && (earlier.tier !== engine.tier || earlier.width !== engine.width || earlier.height !== engine.height)) causes.push('tier change')
  }
  if (gcMs >= 5) causes.push('gc')
  if (causes.length === 0) causes.push('unknown')
  return causes
}

/** Each cause's share of the long frames: frames it was present in, and the ms over `LONG_MS` of those frames. */
export function causeShares(frames: readonly LongFrame[]): { cause: Cause; frames: number; share: number; excessMs: number }[] {
  const by = new Map<Cause, { frames: number; excessMs: number }>()
  for (const frame of frames) {
    for (const cause of frame.causes) {
      const entry = by.get(cause) ?? { frames: 0, excessMs: 0 }
      entry.frames++
      entry.excessMs += frame.ms - LONG_MS
      by.set(cause, entry)
    }
  }
  return [...by.entries()]
    .map(([cause, e]) => ({ cause, frames: e.frames, share: Math.round((e.frames / Math.max(frames.length, 1)) * 100) / 100, excessMs: Math.round(e.excessMs) }))
    .sort((a, b) => b.frames - a.frames)
}

export function emptyCounts(): GpuCounts {
  return Object.fromEntries(GPU_COUNT_KEYS.map((key) => [key, 0])) as unknown as GpuCounts
}

/** Totals of the counts over the frames from `from` for `seconds`. */
export function gpuTotals(pages: readonly PageFrame[], from: number, seconds: number): GpuCounts {
  const total = emptyCounts()
  for (const page of pages) {
    const t = page.at - from
    if (t < 0 || t >= seconds * 1000) continue
    for (const key of GPU_COUNT_KEYS) total[key] += page.gpu[key]
  }
  for (const key of GPU_COUNT_KEYS) total[key] = round(total[key])
  return total
}
