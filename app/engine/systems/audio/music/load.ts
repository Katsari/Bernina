// Kept apart from `index.ts` so the offline renders, which load the worklet from a
// blob, never meet Vite's worker import.
import workletUrl from './worklet?worker&url'
import { ScoreMusic } from './index'

/** False where the browser lacks AudioWorklet, which the composed score runs in. */
export function scoreSupported(): boolean {
  return typeof AudioWorkletNode !== 'undefined'
}

export function loadScore(context: BaseAudioContext, destination: AudioNode, sleepy: boolean, lead: number): Promise<ScoreMusic> {
  return ScoreMusic.create(context, destination, { url: workletUrl, sleepy, lead, seed: 20260927 })
}
