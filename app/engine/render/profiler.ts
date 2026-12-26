/**
 * GPU time per render pass from the renderer's timestamp queries, labelled
 * by the name of the target each pass draws into.
 */
import { TimestampQuery, type RenderTarget, type WebGPURenderer } from 'three/webgpu'

/** Private backend members this reads; checked in one place so a three.js update breaks here only. */
interface TimestampInternals {
  get(key: object): { timestampUID?: string }
  updateTimeStampUID(context: object): void
  timestampQueryPool: Record<string, { timestamps: Map<string, number> } | null>
}

interface ContextLike {
  renderTarget?: RenderTarget | null
  isComputeNode?: boolean
}

export interface PassTimes {
  /** Sum of every pass in the sampled frames, ms per frame. */
  frameMs: number
  /** Median over the sampled frames of the sum of every pass, ms. */
  frameMedianMs: number
  /** ms per frame by pass label, in draw order. */
  passes: Record<string, number>
  samples: number
}

function passLabel(context: ContextLike): string {
  if (context.isComputeNode) return 'compute'
  const target = context.renderTarget
  if (!target) return 'screen'
  const name = target.texture?.name || target.depthTexture?.name || 'target'
  return `${name} ${target.width}x${target.height}`
}

/** `uid` ends in `:f<frame>`; the frame number groups the passes of one frame. */
function frameOf(uid: string): number {
  return Number(uid.slice(uid.lastIndexOf(':f') + 2))
}

export class GpuPassProfiler {
  private readonly labels = new Map<string, string>()
  private readonly internals: TimestampInternals
  private readonly originalUpdate: (context: object) => void
  private sums = new Map<string, number>()
  private total = 0
  private frameTotals: number[] = []

  constructor(private readonly renderer: WebGPURenderer) {
    this.internals = renderer.backend as unknown as TimestampInternals
    this.originalUpdate = this.internals.updateTimeStampUID.bind(this.internals)
    this.internals.updateTimeStampUID = (context) => {
      this.originalUpdate(context)
      const uid = this.internals.get(context).timestampUID
      if (uid) this.labels.set(uid, passLabel(context as ContextLike))
    }
  }

  /** Reads back the last resolved frame's passes and adds them to the running means. */
  async sample(): Promise<void> {
    const total = await this.renderer.resolveTimestampsAsync(TimestampQuery.RENDER)
    const pool = this.internals.timestampQueryPool[TimestampQuery.RENDER]
    if (!pool || !total) return
    let last = 0
    for (const uid of pool.timestamps.keys()) last = Math.max(last, frameOf(uid))
    let frame = 0
    for (const [uid, ms] of pool.timestamps) {
      if (frameOf(uid) !== last) continue
      const label = this.labels.get(uid) ?? 'unlabelled'
      this.sums.set(label, (this.sums.get(label) ?? 0) + ms)
      frame += ms
    }
    this.total += frame
    this.frameTotals.push(frame)
    if (this.labels.size > 4096) this.labels.clear()
  }

  reset(): void {
    this.sums = new Map()
    this.total = 0
    this.frameTotals = []
  }

  get samples(): number {
    return this.frameTotals.length
  }

  read(): PassTimes {
    const n = Math.max(this.samples, 1)
    const round = (v: number) => Math.round((v / n) * 100) / 100
    const sorted = [...this.frameTotals].sort((a, b) => a - b)
    const middle = sorted.length / 2
    const median = sorted.length === 0 ? 0 : sorted.length % 2 ? sorted[Math.floor(middle)]! : (sorted[middle - 1]! + sorted[middle]!) / 2
    return {
      frameMs: round(this.total),
      frameMedianMs: Math.round(median * 100) / 100,
      passes: Object.fromEntries([...this.sums].map(([label, ms]) => [label, round(ms)])),
      samples: this.samples,
    }
  }

  dispose(): void {
    this.internals.updateTimeStampUID = this.originalUpdate
  }
}
