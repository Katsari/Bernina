// Layers follow published sources on railway noise and the RhB Allegra: rolling noise
// whose centre rises with speed (rail 500 to 2000 Hz, wheel above 1 kHz), IGBT
// inverter and motor whine, and squeal between 1.5 and 3.5 kHz in curves under 70 m.
import { Gate } from './gate'
import type { NoiseBuffers } from './noise'
import { SQUEAL_PEAK, TRAIN_LEVEL, tractionGains, type TractionGains } from './levels'

/** Horn tones, in hertz. The second is a minor third below the first. Invented: no published Allegra horn pitch was found. */
const HORN_HIGH = 440
const HORN_LOW = 370
/** Motor whine, in hertz per metre a second of train speed. At 35 km/h this gives about 370 Hz. */
const MOTOR_PER_SPEED = 38
/** Inverter tone at standstill and its rise per metre a second, in hertz. */
const INVERTER_BASE = 520
const INVERTER_PER_SPEED = 45
/** Wheel resonances for the squeal, in hertz: inharmonic, as a wheel's modes are. */
const SQUEAL_MODES = [1720, 2350, 3280]
const SQUEAL_MODE_LEVELS = [0.6, 1, 0.35]
const SQUEAL_FADE = 0.3

export interface TrainVoiceParams {
  speed: number
  effort: number
  braking: number
  squeal: number
  gain: number
  cutoff: number
  doppler: number
  pan: number
  interior: boolean
  /** 0 in the open to 1 deep in a tunnel with the listener: the walls send the roar back. */
  enclosed: number
  /** 0 to 1: how much of the train goes to the tunnel reverb, when it or the listener is in a tunnel or gallery. */
  ring: number
}

export class TrainVoice {
  readonly output: GainNode
  private readonly panner: StereoPannerNode
  private readonly air: BiquadFilterNode
  private readonly noise: AudioBufferSourceNode
  private readonly detune: ConstantSourceNode
  private readonly roll: GainNode
  private readonly rollFilter: BiquadFilterNode
  readonly rumble: GainNode
  private readonly rumbleFilter: BiquadFilterNode
  private readonly pantograph: GainNode
  private readonly clickGate: GainNode
  private readonly clickLow: GainNode
  private readonly motor: GainNode
  private readonly motorOsc: OscillatorNode
  private readonly motorOsc2: OscillatorNode
  private readonly inverter: GainNode
  private readonly inverterOsc: OscillatorNode
  readonly squeal: GainNode
  private readonly brake: GainNode
  private readonly hornHigh: GainNode
  private readonly hornLow: GainNode
  readonly hornTap: GainNode
  readonly sources: AudioScheduledSourceNode[] = []
  private readonly outputGate: Gate
  private readonly echoGate: Gate
  private readonly ringSend: GainNode
  private readonly ringGate: Gate
  private wasMoving = false
  private hissUntil = 0
  private readonly traction: TractionGains = { motor: 0, inverter: 0 }

  /**
   * `echo` takes the horn for the valley echo and `reverb` the whole voice in a tunnel. With `sleepy`,
   * a voice no train uses is cut off; see `Gate`.
   */
  constructor(context: AudioContext, buffers: NoiseBuffers, destination: AudioNode, echo: AudioNode, reverb: AudioNode, sleepy = false) {
    const gain = (value = 0) => {
      const g = context.createGain()
      g.gain.value = value
      return g
    }
    const filter = (type: BiquadFilterType, frequency: number, q = 0.7) => {
      const f = context.createBiquadFilter()
      f.type = type
      f.frequency.value = frequency
      f.Q.value = q
      return f
    }
    const oscillator = (type: OscillatorType, frequency: number) => {
      const o = context.createOscillator()
      o.type = type
      o.frequency.value = frequency
      this.detune.connect(o.detune)
      this.sources.push(o)
      return o
    }

    this.output = gain()
    this.panner = context.createStereoPanner()
    this.air = filter('lowpass', 18000, 0.5)
    const mix = gain(TRAIN_LEVEL)
    mix.connect(this.air).connect(this.output).connect(this.panner)
    this.outputGate = new Gate<AudioNode>(this.panner, destination, sleepy)
    this.ringSend = gain()
    this.output.connect(this.ringSend)
    this.ringGate = new Gate<AudioNode>(this.ringSend, reverb, sleepy)

    this.detune = context.createConstantSource()
    this.detune.offset.value = 0
    this.sources.push(this.detune)

    // Each train has its own noise so its Doppler shift moves only its own layers.
    this.noise = context.createBufferSource()
    this.noise.buffer = buffers.whiteMono
    this.noise.loop = true
    this.sources.push(this.noise)

    this.rollFilter = filter('bandpass', 600, 0.8)
    this.roll = gain()
    this.noise.connect(this.rollFilter).connect(this.roll).connect(mix)

    this.rumbleFilter = filter('lowpass', 120, 0.9)
    this.rumble = gain()
    this.noise.connect(this.rumbleFilter).connect(this.rumble).connect(mix)

    this.pantograph = gain()
    this.noise.connect(filter('bandpass', 5200, 1.5)).connect(this.pantograph).connect(mix)

    this.clickGate = gain()
    this.noise.connect(this.clickGate)
    const clickMetal = gain(0.9)
    this.clickGate.connect(filter('bandpass', 1500, 2.5)).connect(clickMetal).connect(mix)
    this.clickLow = gain(1.4)
    this.clickGate.connect(filter('lowpass', 180, 1.2)).connect(this.clickLow).connect(mix)

    this.motor = gain()
    const motorFilter = filter('lowpass', 1400, 1)
    this.motorOsc = oscillator('sawtooth', 100)
    this.motorOsc2 = oscillator('triangle', 200)
    this.motorOsc.connect(motorFilter)
    this.motorOsc2.connect(motorFilter)
    motorFilter.connect(this.motor).connect(mix)
    this.inverter = gain()
    this.inverterOsc = oscillator('sine', INVERTER_BASE)
    this.inverterOsc.connect(this.inverter).connect(mix)

    this.squeal = gain()
    const wobble = context.createOscillator()
    wobble.frequency.value = 3.7
    this.sources.push(wobble)
    const wobbleDepth = gain(9)
    wobble.connect(wobbleDepth)
    SQUEAL_MODES.forEach((mode, i) => {
      const o = oscillator('sine', mode)
      wobbleDepth.connect(o.frequency)
      o.connect(gain(SQUEAL_MODE_LEVELS[i])).connect(this.squeal)
    })
    this.squeal.connect(mix)

    this.brake = gain()
    this.noise.connect(filter('bandpass', 3800, 0.9)).connect(this.brake).connect(mix)

    const hornFilter = filter('lowpass', 2400, 0.8)
    hornFilter.connect(mix)
    this.hornTap = gain()
    hornFilter.connect(this.hornTap)
    this.echoGate = new Gate<AudioNode>(this.hornTap, echo, sleepy)
    this.hornHigh = gain()
    this.hornLow = gain()
    oscillator('sawtooth', HORN_HIGH).connect(this.hornHigh).connect(hornFilter)
    oscillator('sawtooth', HORN_LOW).connect(this.hornLow).connect(hornFilter)

    for (const source of this.sources) {
      // A random start point keeps the two trains' noise from matching.
      if (source === this.noise) this.noise.start(0, Math.random() * buffers.whiteMono.duration)
      else source.start()
    }
  }

  set(now: number, p: TrainVoiceParams): void {
    const v = p.speed
    const moving = v > 0.2 ? 1 : 0
    const running = Math.min(v / 9.7, 1.5)
    const interior = p.interior
    this.outputGate.set(now, p.gain)
    this.echoGate.set(now, p.gain)
    if (this.ringGate.set(now, p.gain * p.ring)) this.ringSend.gain.setTargetAtTime(p.ring, now, 0.15)

    this.output.gain.setTargetAtTime(p.gain, now, 0.05)
    // Inside the coach the walls take the echo too.
    this.hornTap.gain.setTargetAtTime(interior ? 0 : p.gain, now, 0.05)
    this.air.frequency.setTargetAtTime(interior ? 700 + 600 * p.enclosed : p.cutoff, now, 0.1)
    this.panner.pan.setTargetAtTime(interior ? 0 : p.pan, now, 0.1)
    this.noise.playbackRate.setTargetAtTime(p.doppler, now, 0.1)
    this.detune.offset.setTargetAtTime(1200 * Math.log2(p.doppler), now, 0.1)

    // Rolling noise grows about 9 dB per doubling of speed (30 log V), so
    // amplitude goes as speed to the power 1.5.
    this.roll.gain.setTargetAtTime(0.32 * Math.pow(running, 1.5) * moving * (1 + 0.8 * p.enclosed), now, 0.2)
    this.rollFilter.frequency.setTargetAtTime(350 + 70 * v, now, 0.2)
    this.rumble.gain.setTargetAtTime((0.06 + 0.4 * running) * (interior ? 2.2 : 1) * (1 + 0.6 * p.enclosed), now, 0.2)
    this.rumbleFilter.frequency.setTargetAtTime(70 + 9 * v, now, 0.2)
    this.pantograph.gain.setTargetAtTime(0.012 * running * running, now, 0.3)
    this.clickLow.gain.setTargetAtTime(interior ? 3 : 1.4, now, 0.2)

    const motorHz = Math.max(MOTOR_PER_SPEED * v, 30)
    this.motorOsc.frequency.setTargetAtTime(motorHz, now, 0.15)
    this.motorOsc2.frequency.setTargetAtTime(motorHz * 2.02, now, 0.15)
    const traction = tractionGains(v, p.effort, this.traction)
    this.motor.gain.setTargetAtTime(traction.motor, now, 0.2)
    this.inverterOsc.frequency.setTargetAtTime(INVERTER_BASE + INVERTER_PER_SPEED * v, now, 0.15)
    this.inverter.gain.setTargetAtTime(traction.inverter, now, 0.2)

    this.squeal.gain.setTargetAtTime(SQUEAL_PEAK * p.squeal, now, SQUEAL_FADE)
    if (now > this.hissUntil) this.brake.gain.setTargetAtTime(0.05 * p.braking * moving, now, 0.15)

    if (this.wasMoving && !moving) {
      const g = this.brake.gain
      g.cancelScheduledValues(now)
      g.setValueAtTime(0.12, now + 0.02)
      g.setTargetAtTime(0, now + 0.3, 0.4)
      this.hissUntil = now + 2
    }
    this.wasMoving = moving === 1
  }

  /** Call each tick while no train uses the voice. */
  rest(now: number): void {
    this.outputGate.set(now, 0)
    this.echoGate.set(now, 0)
    this.ringGate.set(now, 0)
  }

  get awake(): boolean {
    return this.outputGate.awake
  }

  click(at: number, strength: number): void {
    const g = this.clickGate.gain
    g.setValueAtTime(0, at)
    g.linearRampToValueAtTime(strength, at + 0.002)
    g.setTargetAtTime(0, at + 0.003, 0.012)
  }

  horn(at: number, kind: 'station' | 'tunnel' | 'depart'): number {
    const high = this.hornHigh.gain
    const low = this.hornLow.gain
    high.cancelScheduledValues(at)
    low.cancelScheduledValues(at)
    const level = 0.16
    const blast = (g: AudioParam, start: number, length: number) => {
      g.setValueAtTime(0, start)
      g.linearRampToValueAtTime(level, start + 0.05)
      g.setValueAtTime(level, start + length)
      g.linearRampToValueAtTime(0, start + length + 0.12)
    }
    if (kind === 'depart') {
      blast(high, at, 0.3)
      return 0.42
    }
    const first = kind === 'tunnel' ? 0.7 : 0.45
    blast(high, at, first)
    blast(low, at + first + 0.05, kind === 'tunnel' ? 1.0 : 0.65)
    return first + (kind === 'tunnel' ? 1.2 : 0.85)
  }

  dispose(): void {
    for (const source of this.sources) {
      source.stop()
      source.disconnect()
    }
    this.sources.length = 0
    this.output.disconnect()
    this.panner.disconnect()
    this.hornTap.disconnect()
  }
}
