// A bearing counts as a wall where the ground rises steeply above the listener. The
// share of walled bearings sets the echo level; their mean distance sets the delay.
import { SPEED_OF_SOUND } from './ambience'
import { smooth } from './random'

const BEARINGS = 8
const RINGS = [150, 300, 500, 800]
/** A wall rises at least this steeply from the valley floor (about 17 degrees) ... */
const WALL_SLOPE = 0.3
/** ... and stands at least this far above the listener, in metres. */
const WALL_ABOVE = 60
const WET = 0.55
const PERIOD = 0.5

export class ValleyEcho {
  readonly input: GainNode
  readonly debug = { valley: 0, wall: 0, delay: 0.6, wet: 0 }
  private readonly delay: DelayNode
  private readonly wet: GainNode
  private lastRead = -Infinity

  constructor(context: AudioContext, destination: AudioNode) {
    this.input = context.createGain()
    this.delay = context.createDelay(2.5)
    this.delay.delayTime.value = 0.6
    // Walls return the low and middle of a sound; the highs scatter and the air takes the rest.
    const low = context.createBiquadFilter()
    low.type = 'lowpass'
    low.frequency.value = 1500
    const high = context.createBiquadFilter()
    high.type = 'highpass'
    high.frequency.value = 180
    const feedback = context.createGain()
    feedback.gain.value = 0.32
    this.wet = context.createGain()
    this.wet.gain.value = 0
    this.input.connect(this.delay).connect(low).connect(high).connect(this.wet).connect(destination)
    high.connect(feedback).connect(this.delay)
  }

  set(now: number, x: number, y: number, z: number, ground: (x: number, z: number) => number): void {
    if (now - this.lastRead < PERIOD) return
    this.lastRead = now
    const floor = ground(x, z)
    let walls = 0
    let distance = 0
    for (let b = 0; b < BEARINGS; b++) {
      const angle = (b / BEARINGS) * Math.PI * 2
      const cx = Math.cos(angle)
      const cz = Math.sin(angle)
      for (let r = 0; r < RINGS.length; r++) {
        const d = RINGS[r]!
        const h = ground(x + cx * d, z + cz * d)
        if ((h - floor) / d > WALL_SLOPE && h - y > WALL_ABOVE) {
          walls++
          distance += d
          break
        }
      }
    }
    const valley = walls / BEARINGS
    const debug = this.debug
    debug.valley = valley
    debug.wall = walls > 0 ? distance / walls : 0
    if (walls > 0) debug.delay = Math.min(2.2, Math.max(0.3, (2 * debug.wall) / SPEED_OF_SOUND))
    debug.wet = WET * smooth(0.25, 0.75, valley)
    this.wet.gain.setTargetAtTime(debug.wet, now, 0.8)
    // Slow, so a changing delay bends no pitch that anyone hears.
    this.delay.delayTime.setTargetAtTime(debug.delay, now, 1.5)
  }

  dispose(): void {
    this.input.disconnect()
    this.wet.disconnect()
  }
}
