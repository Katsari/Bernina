// The music engine as an AudioWorkletProcessor. Loaded by `audioWorklet.addModule`
// from its own bundle, so it may import only DOM-free code.
import { Engine } from './dsp/engine'
import { PROCESSOR } from './protocol'

declare const sampleRate: number
declare const currentFrame: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor()
}
declare function registerProcessor(name: string, processor: new (options: { processorOptions?: { seed?: number; master?: number } }) => AudioWorkletProcessor): void

/** Blocks between stats posts: about half a second. */
const STATS_EVERY = 187

class MusicProcessor extends AudioWorkletProcessor {
  private readonly engine: Engine
  private blocks = 0

  constructor(options: { processorOptions?: { seed?: number; master?: number } }) {
    super()
    this.engine = new Engine(sampleRate, options.processorOptions?.seed ?? 1)
    this.engine.master = options.processorOptions?.master ?? 1
    this.port.onmessage = (event: MessageEvent) => {
      if (event.data instanceof Float64Array) this.engine.push(event.data)
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]!
    const left = out[0]!
    const right = out[1] ?? left
    this.engine.process(left, right, left.length, currentFrame)
    if (++this.blocks >= STATS_EVERY) {
      this.blocks = 0
      this.port.postMessage(this.engine.stats)
    }
    return true
  }
}

registerProcessor(PROCESSOR, MusicProcessor)
