// A bell is four sine partials at 1, 2.76, 5.4 and 8.9 times its fundamental, the
// inharmonic modes of a struck bell. Only the nearest herd is heard: herds are at
// least 1.5 km apart and a bell fades out by 700 m.
import { WORLD } from '../../geo'
import type { Heightfield } from '../../terrain/heightfield'
import type { Mask } from '../../terrain/masks'
import { Gate } from './gate'
import { clamp01, daylight, SeededRandom, smooth } from './random'

/** Bell partials as multiples of the fundamental, their levels and their decays in seconds. */
const PARTIALS = [1, 2.76, 5.4, 8.9]
const PARTIAL_LEVEL = [1, 0.55, 0.32, 0.16]
const PARTIAL_DECAY = [1.7, 0.95, 0.5, 0.28]
const COWS_PER_HERD = 4
/** Pasture band, metres above sea level. */
const LOW = 1650
const HIGH = 2250
/** Candidate spacing and the least distance between two herds, in metres. */
const GRID = 300
const HERD_SPACING = 1500
const MAX_HERDS = 14
/** Steepest pasture a herd grazes, as the tangent of the slope (about 24 degrees). */
const STEEPEST = 0.45
const NEAR = 20
const SILENT = 700
/** Bus level at full daylight: the bells sit under the wind. */
const LEVEL = 0.05

export interface Herd {
  x: number
  z: number
  y: number
  /** Per cow: offset from the centre in metres, bell pitch in hertz, decay factor, drift phase. */
  cows: { dx: number; dz: number; pitch: number; ring: number; phase: number }[]
  /** x, y, z of each belled cow as drawn, kept up to date by the herd's owner; without it the cows drift round their spots. */
  live?: Float32Array
}

/** Call again when the forest mask arrives. A null `overLake` means unknown. */
export function placeHerds(field: Heightfield, forest: Mask, glacier: Mask, overLake: ((x: number, z: number) => boolean) | null, seed = 7): Herd[] {
  const random = new SeededRandom(seed)
  const candidates: { x: number; z: number; y: number; order: number }[] = []
  const pasture = (x: number, z: number) => {
    const y = field.sampleHeight(x, z)
    const elevation = y + WORLD.elevationOffset
    if (elevation < LOW || elevation > HIGH) return false
    if (forest.coverage(x, z) > 0.12 || glacier.coverage(x, z) > 0.05) return false
    if (overLake?.(x, z)) return false
    const sx = (field.sampleHeight(x + 60, z) - field.sampleHeight(x - 60, z)) / 120
    const sz = (field.sampleHeight(x, z + 60) - field.sampleHeight(x, z - 60)) / 120
    return sx * sx + sz * sz < STEEPEST * STEEPEST
  }
  const edge = field.half - GRID
  for (let z = -edge; z <= edge; z += GRID) {
    for (let x = -edge; x <= edge; x += GRID) {
      if (!pasture(x, z)) continue
      if (!pasture(x + 120, z) || !pasture(x - 120, z) || !pasture(x, z + 120) || !pasture(x, z - 120)) continue
      candidates.push({ x, z, y: field.sampleHeight(x, z), order: random.next() })
    }
  }
  candidates.sort((a, b) => a.order - b.order)
  const herds: Herd[] = []
  for (const c of candidates) {
    if (herds.length >= MAX_HERDS) break
    if (herds.some((h) => Math.hypot(h.x - c.x, h.z - c.z) < HERD_SPACING)) continue
    const base = random.range(430, 700)
    const cows = []
    for (let k = 0; k < COWS_PER_HERD; k++) {
      const angle = random.range(0, Math.PI * 2)
      const r = random.range(8, 60)
      cows.push({ dx: Math.cos(angle) * r, dz: Math.sin(angle) * r, pitch: base * random.range(0.9, 1.12), ring: random.range(0.8, 1.2), phase: random.range(0, 100) })
    }
    herds.push({ x: c.x, z: c.z, y: c.y, cows })
  }
  return herds
}

interface Bell {
  partials: OscillatorNode[]
  envelopes: GainNode[]
  distance: GainNode
  panner: StereoPannerNode
  next: number
  metres: number
}

export class Cowbells {
  readonly levels = { bus: 0, nearest: Infinity, strikes: 0, heard: 0 }
  herds: Herd[] = []
  private readonly bus: GainNode
  private readonly bells: Bell[] = []
  private readonly random = new SeededRandom(91)
  private herd = -1
  private readonly gate: Gate

  /** With `sleepy`, the bells are cut off while no herd is near; see `Gate`. */
  constructor(context: AudioContext, destination: AudioNode, sleepy = false) {
    this.bus = context.createGain()
    this.bus.gain.value = 0
    this.gate = new Gate<AudioNode>(this.bus, destination, sleepy)
    for (let k = 0; k < COWS_PER_HERD; k++) {
      const distance = context.createGain()
      distance.gain.value = 0
      const panner = context.createStereoPanner()
      distance.connect(panner).connect(this.bus)
      const partials: OscillatorNode[] = []
      const envelopes: GainNode[] = []
      for (let p = 0; p < PARTIALS.length; p++) {
        const oscillator = context.createOscillator()
        oscillator.frequency.value = 500 * PARTIALS[p]!
        const envelope = context.createGain()
        envelope.gain.value = 0
        oscillator.connect(envelope).connect(distance)
        oscillator.start()
        partials.push(oscillator)
        envelopes.push(envelope)
      }
      this.bells.push({ partials, envelopes, distance, panner, next: 0, metres: Infinity })
    }
  }

  /** `snow` 0 to 1 keeps the herds in the stable; `rain` 0 to 1.5 keeps fewer cows in the open. */
  set(now: number, x: number, y: number, z: number, rx: number, rz: number, dayTime: number, snow: number, rain: number): void {
    const levels = this.levels
    let best = -1
    let bestD = Infinity
    for (let h = 0; h < this.herds.length; h++) {
      const herd = this.herds[h]!
      const d = Math.hypot(herd.x - x, herd.z - z)
      if (d < bestD) {
        bestD = d
        best = h
      }
    }
    this.herd = bestD < SILENT + 200 ? best : -1
    const on = daylight(dayTime) * (1 - snow) * (1 - 0.5 * clamp01(rain))
    levels.bus = LEVEL * on
    const herd = this.herd >= 0 ? this.herds[this.herd]! : null
    if (!this.gate.set(now, herd ? levels.bus : 0)) {
      levels.nearest = Infinity
      levels.heard = 0
      return
    }
    this.bus.gain.setTargetAtTime(levels.bus, now, 0.5)

    let loudest = 0
    let nearest = Infinity
    for (let k = 0; k < this.bells.length; k++) {
      const bell = this.bells[k]!
      let gain = 0
      let pan = 0
      if (herd) {
        const cow = herd.cows[k]!
        const live = herd.live
        const cx = live ? live[k * 3]! : herd.x + cow.dx + 10 * Math.sin(now * 0.013 + cow.phase)
        const cz = live ? live[k * 3 + 2]! : herd.z + cow.dz + 10 * Math.cos(now * 0.011 + cow.phase * 1.3)
        const cy = live ? live[k * 3 + 1]! : herd.y
        const dx = cx - x
        const dy = cy + 1 - y
        const dz = cz - z
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
        bell.metres = d
        gain = Math.min(1, NEAR / Math.max(d, NEAR)) * (1 - smooth(SILENT * 0.5, SILENT, d))
        const horizontal = Math.hypot(dx, dz) || 1
        pan = ((dx * rx + dz * rz) / horizontal) * 0.75 * Math.min(1, horizontal / 15)
        if (d < nearest) nearest = d
        if (gain > 0.001 && on > 0.05 && now >= bell.next) this.ring(bell, cow.pitch, cow.ring, now)
      }
      if (gain > loudest) loudest = gain
      bell.distance.gain.setTargetAtTime(gain, now, 0.2)
      bell.panner.pan.setTargetAtTime(pan, now, 0.2)
    }
    levels.nearest = nearest
    levels.heard = levels.bus * loudest
  }

  private ring(bell: Bell, pitch: number, ring: number, now: number): void {
    const random = this.random
    let at = now + 0.05 + random.range(0, 0.3)
    // Mostly a step or two with a shake of the head; sometimes a short walk.
    const walk = random.next() < 0.15
    const strikes = walk ? 4 + random.int(4) : 1 + random.int(3)
    // Far bells lose their upper partials first, as air absorbs high frequencies.
    const air = 1 - smooth(60, SILENT, bell.metres)
    for (let s = 0; s < strikes; s++) {
      const strength = random.range(0.45, 1)
      for (let p = 0; p < PARTIALS.length; p++) {
        bell.partials[p]!.frequency.setValueAtTime(pitch * PARTIALS[p]!, at)
        const g = bell.envelopes[p]!.gain
        const peak = PARTIAL_LEVEL[p]! * strength * (p < 2 ? 1 : 0.3 + 0.7 * air)
        g.cancelScheduledValues(at)
        g.setTargetAtTime(peak, at, 0.002)
        // A time constant of a quarter of the decay leaves about 2 % at its end.
        g.setTargetAtTime(0, at + 0.01, (PARTIAL_DECAY[p]! * ring) / 4)
      }
      this.levels.strikes++
      at += walk ? random.range(0.32, 0.42) : random.range(0.16, 0.5)
    }
    bell.next = at + random.range(1.2, walk ? 4 : 7)
  }

  get awake(): boolean {
    return this.gate.awake
  }

  dispose(): void {
    for (const bell of this.bells) {
      for (const oscillator of bell.partials) {
        oscillator.stop()
        oscillator.disconnect()
      }
    }
    this.bells.length = 0
    this.bus.disconnect()
  }
}
