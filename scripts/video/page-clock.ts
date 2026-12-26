/**
 * The page side of the recorder, installed before any page script runs.
 *
 * Time: `performance.now()` and `requestAnimationFrame` run on a virtual
 * clock. While `free`, every real animation frame advances it by exactly one
 * video frame, so the world loads and settles as usual. While recording,
 * nothing advances until `__vclock.step()`, which runs one frame of exactly
 * 1/60 s. CSS animations and transitions are held and moved to the same
 * clock, so the HUD animates at video speed however long a capture takes.
 *
 * Sound: with `audioSeconds` set, the page's `AudioContext` is an
 * `OfflineAudioContext` of that length that reports itself running. It
 * renders only when `__vaudio.advance()` asks, one video frame at a time,
 * so the game's own sound follows the recorded frames exactly.
 *
 * Runs in the page: it must not reference anything outside the function.
 */
// The scripts compile without the DOM library, so the page's globals are loosely typed here.
declare const document: any
declare const performance: { now(): number }
type FrameCallback = (time: number) => void

export interface ClockOptions {
  fps: number
  /** Seconds of offline audio to allocate, or 0 for no sound capture. */
  audioSeconds: number
  sampleRate: number
}

export function installClock(options: ClockOptions): void {
  const w = globalThis as any
  const realNow = performance.now.bind(performance)
  const realRaf = w.requestAnimationFrame.bind(w)
  const frameMs = 1000 / options.fps
  let vnow = realNow()
  let realStart = realNow()
  let manual = false
  let nextId = 1
  let queue = new Map<number, FrameCallback>()

  // Work inside a frame still sees time pass, so budgets measured with
  // `performance.now()` end, but never past the next frame.
  performance.now = () => vnow + Math.min(Math.max(realNow() - realStart, 0), frameMs * 0.75)
  w.requestAnimationFrame = (callback: FrameCallback) => {
    const id = nextId++
    queue.set(id, callback)
    return id
  }
  w.cancelAnimationFrame = (id: number) => {
    queue.delete(id)
  }

  function runFrame(): void {
    vnow += frameMs
    realStart = realNow()
    const due = queue
    queue = new Map()
    for (const callback of due.values()) {
      try {
        callback(vnow)
      } catch (error) {
        console.error(error)
      }
    }
  }

  const heldSince = new WeakMap<object, number>()
  function syncAnimations(): void {
    for (const animation of document.getAnimations()) {
      if (!heldSince.has(animation)) heldSince.set(animation, vnow - Number(animation.currentTime ?? 0))
      const t = vnow - heldSince.get(animation)!
      const end = animation.effect?.getComputedTiming().endTime
      if (typeof end === 'number' && Number.isFinite(end) && t >= end) {
        animation.finish()
      } else {
        animation.pause()
        animation.currentTime = t
      }
    }
  }

  function pump(): void {
    if (!manual) runFrame()
    realRaf(pump)
  }
  realRaf(pump)

  w.__vclock = {
    manual(on: boolean) {
      manual = on
    },
    step(frames = 1) {
      for (let i = 0; i < frames; i++) runFrame()
      syncAnimations()
    },
    now: () => vnow,
  }

  if (options.audioSeconds <= 0) return
  const Offline = w.OfflineAudioContext
  const rate = options.sampleRate
  let context: any = null
  let nativeResume: (() => Promise<void>) | null = null
  let rendering: Promise<any> | null = null
  let frames = 0
  let pieces: string[] = []
  function Shim(): unknown {
    const c = new Offline(2, Math.ceil(options.audioSeconds * rate), rate)
    nativeResume = c.resume.bind(c)
    Object.defineProperty(c, 'state', { get: () => 'running' })
    c.resume = () => Promise.resolve()
    context = c
    return c
  }
  w.AudioContext = Shim
  w.webkitAudioContext = Shim

  const quantum = 128 / rate
  w.__vaudio = {
    ready: () => context !== null,
    /** Renders `count` more video frames of sound; the time is exact on the frame count, rounded to a render quantum. */
    async advance(count = 1) {
      if (!context) return
      frames += count
      const target = Math.floor(frames / options.fps / quantum) * quantum
      if (target <= context.currentTime + 1e-9) return
      const reached = context.suspend(target)
      if (!rendering) rendering = context.startRendering()
      else await nativeResume!()
      await reached
    },
    seconds: () => frames / options.fps,
    /** Renders the rest into 16-bit stereo PCM, base64, in pieces of `chunk` bytes; returns how many. */
    async finish(chunk: number) {
      if (!context) return 0
      if (!rendering) rendering = context.startRendering()
      else void nativeResume!()
      const buffer = await rendering
      const left = buffer.getChannelData(0)
      const right = buffer.getChannelData(1)
      const pcm = new Int16Array(left.length * 2)
      for (let i = 0; i < left.length; i++) {
        pcm[i * 2] = Math.max(-1, Math.min(1, left[i]!)) * 32767
        pcm[i * 2 + 1] = Math.max(-1, Math.min(1, right[i]!)) * 32767
      }
      const bytes = new Uint8Array(pcm.buffer)
      pieces = []
      for (let at = 0; at < bytes.length; at += chunk) {
        let text = ''
        const part = bytes.subarray(at, Math.min(at + chunk, bytes.length))
        for (let i = 0; i < part.length; i += 0x8000) text += String.fromCharCode(...part.subarray(i, i + 0x8000))
        pieces.push(btoa(text))
      }
      return pieces.length
    },
    piece: (index: number) => pieces[index] ?? '',
  }
}
