// The flown eagle's sounds, made in code: the rush of air rising with its
// speed, a low rumble close over a surface, a roar and loose feathers
// fluttering in the stoop, a whoosh past each mast, pillar and coach,
// a soft whoosh on every downstroke, a
// longer one through the landing flare, the thump and scratch of the feet
// on touchdown and push-off, and now and then a thin whistled call. Every
// sound but the wind is placed at the eagle and fades with distance.
import { Gate } from './gate'
import type { NoiseBuffers } from './noise'
import { LIFT_ENTER, beatTimes, callShape, flutterLevel, liftLevel, passHertz, rumbleLevel, windLevel, type EagleSoundState } from '../../bird/sound'
import { CALL_POSE } from '../../bird/call'
import { falloff } from './spatial'

/** Loudest wind, of the effects bus. */
const WIND_LEVEL = 0.42
/** The stoop's roar at full fold and speed. */
const ROAR_LEVEL = 0.3
/** A full downstroke heard at the follow camera's distance. */
const BEAT_LEVEL = 0.32
const FLARE_LEVEL = 0.38
const THUMP_LEVEL = 0.5
const CALL_LEVEL = 0.16
/** The rumble close over a surface, the feathers' flutter in a fast tuck, a pass at 20 m/s, and the soft rising-air entry chime. */
const RUMBLE_LEVEL = 0.32
const FLUTTER_LEVEL = 0.14
const PASS_LEVEL = 0.42
const LIFT_CHIME_LEVEL = 0.065
const LIFT_CHIME_COOLDOWN = 4
/** Flutters a second of loose feathers in the stoop. */
const FLUTTER_RATE = 31
/** Metres within which each sound is at full level, and past which it is silent. */
const NEAR = 5
const BEAT_SILENT = 120
const CALL_SILENT = 700
/** The wind is the air past the eagle; it is heard only with the camera near it. */
const WIND_NEAR = 12

function random(): number {
  return Math.random()
}

export class EagleVoice {
  private readonly sources: AudioBufferSourceNode[] = []
  private readonly extra: OscillatorNode[] = []
  private readonly windGain: GainNode
  private readonly windBand: BiquadFilterNode
  private readonly roarGain: GainNode
  private readonly roarLow: BiquadFilterNode
  private readonly rumbleGain: GainNode
  private readonly flutterGain: GainNode
  private readonly bus: GainNode
  private readonly gate: Gate<AudioNode>
  private readonly times: number[] = []
  private scheduledUntil = 0
  private touchdowns = 0
  private pushes = 0
  private flaring = false
  private calls = 0
  private passes = 0
  private wasOn = false
  private inLift = false
  private lastLiftAt = -Infinity

  constructor(private readonly context: AudioContext, private readonly noise: NoiseBuffers, destination: AudioNode, sleepy = false) {
    this.bus = context.createGain()
    this.gate = new Gate<AudioNode>(this.bus, destination, sleepy)
    const wind = context.createBufferSource()
    wind.buffer = noise.pink
    wind.loop = true
    this.windBand = context.createBiquadFilter()
    this.windBand.type = 'bandpass'
    this.windBand.Q.value = 0.6
    this.windGain = context.createGain()
    this.windGain.gain.value = 0
    wind.connect(this.windBand).connect(this.windGain).connect(this.bus)
    wind.start()
    this.sources.push(wind)
    const roar = context.createBufferSource()
    roar.buffer = noise.brown
    roar.loop = true
    this.roarLow = context.createBiquadFilter()
    this.roarLow.type = 'lowpass'
    this.roarLow.frequency.value = 220
    this.roarGain = context.createGain()
    this.roarGain.gain.value = 0
    roar.connect(this.roarLow).connect(this.roarGain).connect(this.bus)
    roar.start()
    this.sources.push(roar)
    const rumble = context.createBufferSource()
    rumble.buffer = noise.brown
    rumble.loop = true
    const rumbleLow = context.createBiquadFilter()
    rumbleLow.type = 'lowpass'
    rumbleLow.frequency.value = 110
    this.rumbleGain = context.createGain()
    this.rumbleGain.gain.value = 0
    rumble.connect(rumbleLow).connect(this.rumbleGain).connect(this.bus)
    rumble.start(0, 1.3)
    this.sources.push(rumble)
    // Loose feathers: a papery band of noise, its level beaten by a fast tremolo.
    const flutter = context.createBufferSource()
    flutter.buffer = noise.pink
    flutter.loop = true
    const flutterBand = context.createBiquadFilter()
    flutterBand.type = 'bandpass'
    flutterBand.frequency.value = 1300
    flutterBand.Q.value = 1.4
    const tremolo = context.createGain()
    tremolo.gain.value = 0.5
    const beat = context.createOscillator()
    beat.frequency.value = FLUTTER_RATE
    const depth = context.createGain()
    depth.gain.value = 0.5
    beat.connect(depth).connect(tremolo.gain)
    this.flutterGain = context.createGain()
    this.flutterGain.gain.value = 0
    flutter.connect(flutterBand).connect(tremolo).connect(this.flutterGain).connect(this.bus)
    flutter.start(0, 0.7)
    beat.start()
    this.sources.push(flutter)
    this.extra.push(beat)
  }

  dispose(): void {
    for (const source of this.sources) source.stop()
    for (const oscillator of this.extra) oscillator.stop()
    this.bus.disconnect()
  }

  /**
   * Sets the wind and schedules the sounds due before `now + window`, for
   * the eagle in `eagle` heard from a listener at `listener` whose right is
   * (`rightX`, `rightZ`).
   */
  update(eagle: EagleSoundState, listener: { x: number; y: number; z: number }, rightX: number, rightZ: number, now: number, window: number): void {
    const dx = eagle.x - listener.x
    const dy = eagle.y - listener.y
    const dz = eagle.z - listener.z
    const distance = Math.hypot(dx, dy, dz)
    const flat = Math.hypot(dx, dz)
    const pan = flat > 1e-3 ? ((dx * rightX + dz * rightZ) / flat) * 0.7 * Math.min(1, flat / 6) : 0
    const near = eagle.on ? Math.max(0, 1 - distance / WIND_NEAR) : 0
    const wind = windLevel(eagle.airspeed)
    const lift = liftLevel(eagle.rising)
    const windTarget = WIND_LEVEL * wind.gain * near
    const roarTarget = ROAR_LEVEL * eagle.dive * wind.gain * near
    const rumbleTarget = RUMBLE_LEVEL * rumbleLevel(eagle.nearest, eagle.airspeed) * near
    const flutterTarget = FLUTTER_LEVEL * flutterLevel(eagle.airspeed, eagle.dive) * near
    if (!this.gate.set(now, windTarget + roarTarget + (eagle.on ? 1 : 0))) return
    this.rumbleGain.gain.setTargetAtTime(rumbleTarget, now, 0.2)
    this.flutterGain.gain.setTargetAtTime(flutterTarget, now, 0.15)
    this.windGain.gain.setTargetAtTime(windTarget, now, 0.25)
    this.windBand.frequency.setTargetAtTime(wind.hertz + 180 * lift.gain, now, 0.25)
    this.roarGain.gain.setTargetAtTime(roarTarget, now, 0.3)
    this.roarLow.frequency.setTargetAtTime(160 + 240 * eagle.dive, now, 0.3)
    if (!eagle.on || !this.wasOn) {
      this.wasOn = eagle.on
      this.touchdowns = eagle.touchdowns
      this.pushes = eagle.pushes
      this.calls = eagle.calls
      this.passes = eagle.passes
      this.inLift = eagle.rising >= LIFT_ENTER
      this.lastLiftAt = -Infinity
      this.scheduledUntil = now
      if (!eagle.on) return
    }
    if (eagle.rising >= LIFT_ENTER) {
      if (!this.inLift && near > 0 && now - this.lastLiftAt >= LIFT_CHIME_COOLDOWN) {
        this.lastLiftAt = now
        this.liftChime(now + 0.02, LIFT_CHIME_LEVEL * near, pan, lift.hertz)
      }
      this.inLift = true
    } else if (eagle.rising < LIFT_ENTER * 0.5) {
      this.inLift = false
    }
    const near1 = falloff(distance, NEAR, BEAT_SILENT)
    if (eagle.flap > 0.05 && near1 > 0) {
      beatTimes(eagle.flapPhase, eagle.beatRate, window, this.times)
      for (const t of this.times) {
        const at = now + t
        if (at <= this.scheduledUntil) continue
        this.whoosh(at, BEAT_LEVEL * eagle.flap * near1, pan, 360 + 120 * random(), 0.05, 0.24)
      }
    }
    this.scheduledUntil = now + window
    if (eagle.flare > 0.3 && !this.flaring && near1 > 0) this.whoosh(now + 0.02, FLARE_LEVEL * near1, pan, 520, 0.12, 0.55, 1.8)
    this.flaring = eagle.flare > 0.3
    if (eagle.touchdowns !== this.touchdowns) {
      this.touchdowns = eagle.touchdowns
      if (near1 > 0) this.feet(now + 0.01, THUMP_LEVEL * near1, pan, eagle.surface)
    }
    if (eagle.pushes !== this.pushes) {
      this.pushes = eagle.pushes
      if (near1 > 0) this.feet(now + 0.01, THUMP_LEVEL * 0.6 * near1, pan, eagle.surface)
    }
    if (eagle.passes > this.passes) {
      this.passes = eagle.passes
      const speed = eagle.passSpeed
      // A short rush that comes and goes faster the faster the pass, rising in pitch through it, with a low air punch.
      if (near > 0) {
        const power = PASS_LEVEL * Math.min(1.4, speed / 20) * near
        const decay = Math.max(0.12, 3 / Math.max(speed, 1))
        this.whoosh(now + 0.01, power, pan, passHertz(speed, random()), 0.025, decay, 1.65)
        this.whoosh(now + 0.01, power * 0.55, pan, 160 + speed * 2.5, 0.02, decay * 0.85, 0.75)
      }
    } else if (eagle.passes < this.passes) {
      this.passes = eagle.passes
    }
    if (eagle.calls !== this.calls) {
      this.calls = eagle.calls
      const level = CALL_LEVEL * falloff(distance, NEAR, CALL_SILENT)
      // The first note sounds as the beak opens on it.
      if (level > 0.002) this.call(now + Math.max(0.02, CALL_POSE.lead - eagle.callTime), level, pan, eagle.callSeed)
    }
  }

  /** A burst of air: noise through a band at `hertz`, rising over `attack` seconds and dying over `decay`; `sweep` bends the band up through it. */
  private whoosh(at: number, level: number, pan: number, hertz: number, attack: number, decay: number, sweep = 1): void {
    const c = this.context
    const source = c.createBufferSource()
    source.buffer = this.noise.pink
    const band = c.createBiquadFilter()
    band.type = 'bandpass'
    band.Q.value = 0.9
    band.frequency.setValueAtTime(hertz, at)
    band.frequency.exponentialRampToValueAtTime(hertz * sweep, at + attack + decay)
    const gain = c.createGain()
    gain.gain.setValueAtTime(0, at)
    gain.gain.linearRampToValueAtTime(level, at + attack)
    gain.gain.setTargetAtTime(0, at + attack, decay / 3)
    const panner = c.createStereoPanner()
    panner.pan.value = pan
    source.connect(band).connect(gain).connect(panner).connect(this.bus)
    source.start(at, random() * 2)
    source.stop(at + attack + decay * 2)
  }

  /** Soft airy two-note rising chime when entering a thermal or ridge lift. */
  private liftChime(at: number, level: number, pan: number, baseHz: number): void {
    const c = this.context
    const panner = c.createStereoPanner()
    panner.pan.value = pan
    panner.connect(this.bus)
    const ratios = [1, 4 / 3] as const
    for (let i = 0; i < ratios.length; i++) {
      const t = at + i * 0.11
      const osc = c.createOscillator()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(baseHz * ratios[i]!, t)
      const gain = c.createGain()
      gain.gain.setValueAtTime(0, t)
      gain.gain.linearRampToValueAtTime(level * (i === 0 ? 0.85 : 1), t + 0.06)
      gain.gain.setTargetAtTime(0, t + 0.08, 0.14)
      osc.connect(gain).connect(panner)
      osc.start(t)
      osc.stop(t + 0.65)
    }
  }

  /** The feet meeting a surface: a low thump, and a scratch of talons or a tick on metal. */
  private feet(at: number, level: number, pan: number, surface: EagleSoundState['surface']): void {
    const c = this.context
    const panner = c.createStereoPanner()
    panner.pan.value = pan
    panner.connect(this.bus)
    const thump = c.createOscillator()
    thump.frequency.setValueAtTime(95, at)
    thump.frequency.exponentialRampToValueAtTime(50, at + 0.14)
    const thumpGain = c.createGain()
    thumpGain.gain.setValueAtTime(level * (surface === 'metal' ? 0.5 : 1), at)
    thumpGain.gain.setTargetAtTime(0, at, 0.045)
    thump.connect(thumpGain).connect(panner)
    thump.start(at)
    thump.stop(at + 0.3)
    const scratch = c.createBufferSource()
    scratch.buffer = this.noise.white
    const band = c.createBiquadFilter()
    band.type = surface === 'metal' ? 'bandpass' : 'highpass'
    band.frequency.value = surface === 'metal' ? 3300 : surface === 'wood' ? 1400 : 2200
    band.Q.value = surface === 'metal' ? 9 : 0.7
    const scratchGain = c.createGain()
    scratchGain.gain.setValueAtTime(level * (surface === 'metal' ? 0.5 : 0.35), at)
    scratchGain.gain.setTargetAtTime(0, at, surface === 'metal' ? 0.09 : 0.025)
    scratch.connect(band).connect(scratchGain).connect(panner)
    scratch.start(at, random())
    scratch.stop(at + 0.4)
  }

  /** A thin whistled call: a few short notes, each sliding up a little and then down. */
  private call(at: number, level: number, pan: number, seed: number): void {
    const c = this.context
    const shape = callShape(seed)
    const panner = c.createStereoPanner()
    panner.pan.value = pan
    panner.connect(this.bus)
    let t = at
    for (let n = 0; n < shape.notes; n++) {
      const tone = c.createOscillator()
      const overtone = c.createOscillator()
      const gain = c.createGain()
      const overGain = c.createGain()
      overGain.gain.value = 0.22
      for (const [osc, mult] of [[tone, 1], [overtone, 2]] as const) {
        osc.frequency.setValueAtTime(shape.high * 0.94 * mult, t)
        osc.frequency.linearRampToValueAtTime(shape.high * mult, t + shape.length * 0.3)
        osc.frequency.exponentialRampToValueAtTime(shape.low * mult, t + shape.length)
      }
      // Each note a touch softer than the one before, as a call trails off.
      const peak = level * (1 - n * 0.12)
      gain.gain.setValueAtTime(0, t)
      gain.gain.linearRampToValueAtTime(peak, t + 0.02)
      gain.gain.setTargetAtTime(0, t + shape.length * 0.6, shape.length * 0.15)
      tone.connect(gain)
      overtone.connect(overGain).connect(gain)
      gain.connect(panner)
      tone.start(t)
      overtone.start(t)
      tone.stop(t + shape.length + 0.2)
      overtone.stop(t + shape.length + 0.2)
      t += shape.length + shape.gap
    }
  }
}
