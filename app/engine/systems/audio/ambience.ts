// Wind and rain follow Farnell ("Designing Sound", MIT Press 2010). Thunder is brown
// noise through a low-pass that closes with distance, since air absorbs the highs first.
import { Gate } from './gate'
import type { NoiseBuffers } from './noise'

export interface AmbienceInputs {
  speed: number
  height: number
  altitude: number
  /** 0 dawn to 1 night, as `state.dayTime`. */
  dayTime: number
  /** Rain rate, 0 dry to 1.5 storm. */
  rain: number
  wind: number
  storm: number
  snow: number
  gust: number
  forest: number
  river: number
  shore: number
  overLake: boolean
  /** Left -1 to right 1, toward the nearer river or shore. */
  waterPan: number
  fall: number
  fallPan: number
  hum: number
  /** Left -1 to right 1, toward the cableway drive heard. */
  humPan: number
}

export interface AmbienceLevels {
  wind: number
  whistle: number
  water: number
  falls: number
  hum: number
  birds: number
  crickets: number
  rain: number
}

/** Concurrent thunder rolls. A fourth strike reuses the oldest voice. */
const THUNDER_VOICES = 3
export const SPEED_OF_SOUND = 343

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

interface Bird {
  carrier: OscillatorNode
  modDepth: GainNode
  modulator: OscillatorNode
  envelope: GainNode
  panner: StereoPannerNode
  next: number
}

interface Cricket {
  envelope: GainNode
  next: number
}

interface Thunder {
  envelope: GainNode
  filter: BiquadFilterNode
  panner: StereoPannerNode
  gate: Gate
}

/** Seconds after a strike's sound arrives that its roll may still be heard. */
const THUNDER_TAIL = 12

export class Ambience {
  readonly levels: AmbienceLevels = { wind: 0, whistle: 0, water: 0, falls: 0, hum: 0, birds: 0, crickets: 0, rain: 0 }
  private readonly sources: AudioScheduledSourceNode[] = []
  private readonly windGain: GainNode
  private readonly windFilter: BiquadFilterNode
  private readonly whistleGain: GainNode
  private readonly whistleFilters: BiquadFilterNode[] = []
  private readonly waterGain: GainNode
  private readonly waterFilter: BiquadFilterNode
  private readonly waterPanner: StereoPannerNode
  private readonly fallGain: GainNode
  private readonly fallPanner: StereoPannerNode
  private readonly humGain: GainNode
  private readonly humPanner: StereoPannerNode
  private readonly birdsGain: GainNode
  private readonly birds: Bird[] = []
  private readonly cricketsGain: GainNode
  private readonly crickets: Cricket[] = []
  private readonly washGain: GainNode
  private readonly washTop: BiquadFilterNode
  private readonly bodyGain: GainNode
  private readonly dropsGain: GainNode
  private readonly dropsFilter: BiquadFilterNode
  private readonly thunders: Thunder[] = []
  readonly thunderBus: GainNode
  private nextThunder = 0
  private thunderUntil = 0
  private readonly whistleGate: Gate
  private readonly waterGate: Gate
  private readonly fallGate: Gate
  private readonly humGate: Gate
  private readonly birdsGate: Gate
  private readonly cricketsGate: Gate
  private readonly washGate: Gate
  private readonly bodyGate: Gate
  private readonly dropsGate: Gate

  constructor(
    private readonly context: AudioContext,
    buffers: NoiseBuffers,
    destination: AudioNode,
    /** Cut silent layers off, so they cost nothing; see `Gate`. */
    sleepy = false,
  ) {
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
    const loop = (buffer: AudioBuffer) => {
      const s = context.createBufferSource()
      s.buffer = buffer
      s.loop = true
      this.sources.push(s)
      return s
    }
    const white = loop(buffers.white)
    const brown = loop(buffers.brown)

    this.windFilter = filter('lowpass', 400, 0.5)
    this.windGain = gain()
    white.connect(this.windFilter).connect(this.windGain).connect(destination)
    this.whistleGain = gain()
    this.whistleGate = new Gate<AudioNode>(this.whistleGain, destination, sleepy)
    for (const q of [14, 22]) {
      const f = filter('bandpass', 800, q)
      white.connect(f).connect(this.whistleGain)
      this.whistleFilters.push(f)
    }

    this.waterFilter = filter('bandpass', 520, 0.6)
    this.waterGain = gain()
    brown.connect(this.waterFilter)
    const sparkle = gain(0.08)
    white.connect(filter('bandpass', 2200, 1.2)).connect(sparkle).connect(this.waterFilter)
    this.waterPanner = context.createStereoPanner()
    this.waterFilter.connect(this.waterGain).connect(this.waterPanner)
    this.waterGate = new Gate<AudioNode>(this.waterPanner, destination, sleepy)

    this.fallGain = gain()
    this.fallPanner = context.createStereoPanner()
    white.connect(filter('highpass', 300, 0.5)).connect(filter('lowpass', 3200, 0.5)).connect(this.fallGain)
    const fallBody = gain(1.6)
    brown.connect(filter('lowpass', 500, 0.6)).connect(fallBody).connect(this.fallGain)
    this.fallGain.connect(this.fallPanner)
    this.fallGate = new Gate<AudioNode>(this.fallPanner, destination, sleepy)

    // Cableway hum: the drive's 100 Hz mains buzz and a fifth above, muffled.
    this.humGain = gain()
    const humTone = filter('lowpass', 380, 0.8)
    this.humPanner = context.createStereoPanner()
    humTone.connect(this.humGain).connect(this.humPanner)
    this.humGate = new Gate<AudioNode>(this.humPanner, destination, sleepy)
    for (const [pitch, level] of [[100, 1], [150, 0.4]] as const) {
      const tone = context.createOscillator()
      tone.type = 'sawtooth'
      tone.frequency.value = pitch
      tone.connect(gain(level)).connect(humTone)
      this.sources.push(tone)
    }

    this.birdsGain = gain()
    this.birdsGate = new Gate<AudioNode>(this.birdsGain, destination, sleepy)
    for (let k = 0; k < 2; k++) {
      const carrier = context.createOscillator()
      carrier.frequency.value = 3000
      const modulator = context.createOscillator()
      modulator.frequency.value = 30
      const modDepth = gain()
      modulator.connect(modDepth).connect(carrier.frequency)
      const envelope = gain()
      const panner = context.createStereoPanner()
      carrier.connect(envelope).connect(panner).connect(this.birdsGain)
      this.sources.push(carrier, modulator)
      this.birds.push({ carrier, modDepth, modulator, envelope, panner, next: 0 })
    }

    // Crickets: a sine near 4.5 kHz pulsed about 30 times a second by a
    // square wave, gated into short chirps.
    this.cricketsGain = gain()
    this.cricketsGate = new Gate<AudioNode>(this.cricketsGain, destination, sleepy)
    for (const [pitch, pulse, pan] of [
      [4400, 29, -0.6],
      [4750, 34, 0.5],
    ] as const) {
      const carrier = context.createOscillator()
      carrier.frequency.value = pitch
      const lfo = context.createOscillator()
      lfo.type = 'square'
      lfo.frequency.value = pulse
      // 0.5 plus half the square wave: pulses between 0 and 1.
      const pulser = gain(0.5)
      const lfoDepth = gain(0.5)
      lfo.connect(lfoDepth).connect(pulser.gain)
      const envelope = gain()
      const panner = context.createStereoPanner()
      panner.pan.value = pan
      carrier.connect(pulser).connect(envelope).connect(panner).connect(this.cricketsGain)
      this.sources.push(carrier, lfo)
      this.crickets.push({ envelope, next: 0 })
    }

    // Rain: a pink wash from about 400 Hz to 8 kHz with gentle slopes, a
    // brown body for heavy rain, and sparse drops through a low-pass that
    // closes further over water.
    this.washTop = filter('lowpass', 8000, 0.5)
    this.washGain = gain()
    loop(buffers.pink).connect(filter('highpass', 400, 0.5)).connect(this.washTop).connect(this.washGain)
    this.washGate = new Gate<AudioNode>(this.washGain, destination, sleepy)
    this.bodyGain = gain()
    brown.connect(filter('lowpass', 900, 0.5)).connect(this.bodyGain)
    this.bodyGate = new Gate<AudioNode>(this.bodyGain, destination, sleepy)
    this.dropsFilter = filter('lowpass', 2500, 0.5)
    this.dropsGain = gain()
    loop(buffers.drops).connect(this.dropsFilter).connect(this.dropsGain)
    this.dropsGate = new Gate<AudioNode>(this.dropsGain, destination, sleepy)

    this.thunderBus = gain(1)
    this.thunderBus.connect(destination)
    for (let k = 0; k < THUNDER_VOICES; k++) {
      const f = filter('lowpass', 300, 1.1)
      const envelope = gain()
      const panner = context.createStereoPanner()
      brown.connect(f).connect(envelope).connect(panner)
      this.thunders.push({ envelope, filter: f, panner, gate: new Gate<AudioNode>(panner, this.thunderBus, sleepy) })
    }

    for (const source of this.sources) {
      if (source instanceof AudioBufferSourceNode && source.buffer) source.start(0, Math.random() * source.buffer.duration)
      else source.start()
    }
  }

  set(now: number, input: AmbienceInputs): void {
    const levels = this.levels
    const gust = input.gust
    const deaden = 1 - 0.45 * input.snow

    // Wind grows with air speed and height: calm and low near the ground,
    // loud and bright when high and fast. Never fully silent.
    const air = clamp01(input.speed / 70)
    const high = clamp01(input.height / 1200)
    const intensity = 0.12 + 0.35 * input.wind + 0.55 * air + 0.35 * high + 0.3 * input.storm
    const swell = 0.75 + 0.5 * gust * (0.5 + input.storm)
    levels.wind = (0.035 + 0.16 * intensity) * swell * deaden
    this.windGain.gain.setTargetAtTime(levels.wind, now, 0.25)
    this.windFilter.frequency.setTargetAtTime((220 + 1500 * intensity * swell) * deaden, now, 0.3)
    const whistle = clamp01((input.speed - 12) / 45) * 0.6 + smooth(150, 900, input.height) * 0.5 + input.storm * 0.4
    levels.whistle = 0.05 * whistle * (0.3 + gust) * deaden
    if (this.whistleGate.set(now, levels.whistle)) {
      this.whistleGain.gain.setTargetAtTime(levels.whistle, now, 0.3)
      const pitch = 500 + 700 * whistle + 400 * gust
      this.whistleFilters[0]!.frequency.setTargetAtTime(pitch, now, 0.4)
      this.whistleFilters[1]!.frequency.setTargetAtTime(pitch * 1.61, now, 0.5)
    }

    const low = 1 - smooth(20, 220, input.height)
    const riverNear = 1 - smooth(30, 300, input.river)
    const shoreNear = 1 - smooth(10, 200, input.shore)
    const lapping = 0.85 + 0.15 * Math.sin(now * 0.9) * Math.sin(now * 0.37)
    levels.water = (0.1 * riverNear + 0.05 * shoreNear) * low * lapping
    if (this.waterGate.set(now, levels.water)) {
      this.waterGain.gain.setTargetAtTime(levels.water, now, 0.4)
      this.waterFilter.frequency.setTargetAtTime(riverNear > shoreNear ? 620 : 380, now, 1)
      this.waterPanner.pan.setTargetAtTime(input.waterPan, now, 0.4)
    }
    levels.falls = 0.22 * input.fall
    if (this.fallGate.set(now, levels.falls)) {
      this.fallGain.gain.setTargetAtTime(levels.falls, now, 0.3)
      this.fallPanner.pan.setTargetAtTime(input.fallPan, now, 0.3)
    }
    levels.hum = 0.03 * input.hum
    if (this.humGate.set(now, levels.hum)) {
      this.humGain.gain.setTargetAtTime(levels.hum, now, 0.3)
      this.humPanner.pan.setTargetAtTime(input.humPan, now, 0.3)
    }

    const t = input.dayTime
    const day = smooth(0.0, 0.08, t) * (1 - smooth(0.72, 0.84, t))
    const birdsOn = clamp01(input.forest * 1.6) * day * (1 - smooth(50, 250, input.height)) * (1 - clamp01(input.rain * 1.5)) * (1 - input.snow)
    levels.birds = 0.05 * birdsOn
    if (this.birdsGate.set(now, levels.birds)) this.birdsGain.gain.setTargetAtTime(levels.birds, now, 0.5)
    if (birdsOn > 0.05) this.scheduleBirds(now, birdsOn)

    const night = smooth(0.78, 0.9, t)
    const cricketsOn = night * (1 - smooth(40, 200, input.height)) * (1 - smooth(1500, 1900, input.altitude)) * (1 - clamp01(input.rain * 2)) * (1 - input.snow)
    levels.crickets = 0.025 * cricketsOn
    if (this.cricketsGate.set(now, levels.crickets)) this.cricketsGain.gain.setTargetAtTime(levels.crickets, now, 0.5)
    if (cricketsOn > 0.05) this.scheduleCrickets(now)

    // Rain: the wash carries it, drifting slowly as showers thicken and
    // thin. A storm adds body and gust swells, not more drops.
    const r = input.rain
    const rainSwell = 1 + (gust - 0.5) * 0.6 * input.storm
    const drift = 0.85 + 0.15 * Math.sin(now * 0.07) * Math.sin(now * 0.13 + 1)
    const onWater = input.overLake ? 0.6 : 1
    const wash = 0.16 * Math.pow(clamp01(r / 1.5), 0.8) * rainSwell * drift * onWater
    levels.rain = wash
    if (this.washGate.set(now, wash)) {
      this.washGain.gain.setTargetAtTime(wash, now, 0.6)
      this.washTop.frequency.setTargetAtTime(input.overLake ? 5000 : 8000, now, 0.8)
    }
    const body = 0.1 * clamp01(r - 0.6) * rainSwell * onWater
    if (this.bodyGate.set(now, body)) this.bodyGain.gain.setTargetAtTime(body, now, 0.6)
    // Drops stay faint and sparse under the wash, whatever the rain rate.
    const drops = 0.04 * smooth(0, 0.4, r) * onWater
    if (this.dropsGate.set(now, drops)) {
      this.dropsGain.gain.setTargetAtTime(drops, now, 0.6)
      this.dropsFilter.frequency.setTargetAtTime(input.overLake ? 1200 : 2500, now, 0.8)
    }
    const rolling = now < this.thunderUntil ? 1 : 0
    for (const voice of this.thunders) voice.gate.set(now, rolling)
  }

  /** Layers joined to the output, of all that can be cut off. */
  awake(): { awake: number; of: number } {
    const gates = [this.whistleGate, this.waterGate, this.fallGate, this.humGate, this.birdsGate, this.cricketsGate, this.washGate, this.bodyGate, this.dropsGate, ...this.thunders.map((t) => t.gate)]
    return { awake: gates.filter((g) => g.awake).length, of: gates.length }
  }

  private scheduleBirds(now: number, activity: number): void {
    for (let b = 0; b < this.birds.length; b++) {
      const bird = this.birds[b]!
      if (now < bird.next) continue
      const start = now + 0.05 + Math.random() * 0.2
      const notes = 3 + Math.floor(Math.random() * 5)
      const base = 2600 + Math.random() * 2200
      const trill = Math.random() < 0.4
      bird.modulator.frequency.setValueAtTime(20 + Math.random() * 40, start)
      bird.modDepth.gain.setValueAtTime(trill ? 150 + Math.random() * 300 : 0, start)
      bird.panner.pan.setValueAtTime(Math.random() * 1.6 - 0.8, start)
      const f = bird.carrier.frequency
      const g = bird.envelope.gain
      let at = start
      for (let n = 0; n < notes; n++) {
        const length = 0.05 + Math.random() * 0.09
        const from = base * (0.85 + Math.random() * 0.3)
        f.setValueAtTime(from, at)
        f.exponentialRampToValueAtTime(from * (0.7 + Math.random() * 0.6), at + length)
        g.setValueAtTime(0, at)
        g.linearRampToValueAtTime(1, at + 0.01)
        g.linearRampToValueAtTime(0, at + length)
        at += length + 0.03 + Math.random() * 0.08
      }
      bird.next = at + (2 + Math.random() * 6) / (0.4 + activity)
    }
  }

  private scheduleCrickets(now: number): void {
    for (let c = 0; c < this.crickets.length; c++) {
      const cricket = this.crickets[c]!
      if (now < cricket.next) continue
      const at = now + 0.05
      const g = cricket.envelope.gain
      g.setValueAtTime(0, at)
      g.linearRampToValueAtTime(1, at + 0.015)
      g.setValueAtTime(1, at + 0.09)
      g.linearRampToValueAtTime(0, at + 0.11)
      // Now and then a longer pause, so two crickets do not settle into a loop.
      cricket.next = at + 0.6 + Math.random() * 0.5 + (Math.random() < 0.15 ? 2 + Math.random() * 3 : 0)
    }
  }

  /** Starts when the sound would arrive. Returns the delay, in seconds. */
  thunder(distance: number): number {
    const now = this.context.currentTime
    const d = Math.max(distance, 200)
    const delay = d / SPEED_OF_SOUND
    const voice = this.thunders[this.nextThunder]!
    this.nextThunder = (this.nextThunder + 1) % THUNDER_VOICES
    const at = now + delay
    this.thunderUntil = Math.max(this.thunderUntil, at + THUNDER_TAIL)
    for (const v of this.thunders) v.gate.set(now, 1)
    const level = Math.min(0.9, 0.9 * Math.pow(1500 / d, 0.7))
    const cutoff = Math.max(110, Math.min(1200, (900 * 1500) / d))
    const g = voice.envelope.gain
    const f = voice.filter.frequency
    g.cancelScheduledValues(now)
    f.cancelScheduledValues(now)
    g.setValueAtTime(g.value, now)
    g.setValueAtTime(0, at)
    voice.panner.pan.setValueAtTime(Math.random() * 1.4 - 0.7, at)
    // A near strike opens with a brighter crack before the roll.
    f.setValueAtTime(d < 2500 ? cutoff * 2.5 : cutoff, at)
    f.setTargetAtTime(cutoff * 0.6, at + 0.3, 1.5)
    g.linearRampToValueAtTime(level, at + (d < 2500 ? 0.03 : 0.4))
    // The roll: a few swells as sound arrives from different parts of the channel.
    let t = at + 0.5
    const swells = 3 + Math.floor(Math.random() * 3)
    for (let k = 0; k < swells; k++) {
      t += 0.4 + Math.random() * 1.1
      g.linearRampToValueAtTime(level * (0.35 + Math.random() * 0.55), t)
    }
    g.setTargetAtTime(0, t, 1.2)
    return delay
  }

  dispose(): void {
    for (const source of this.sources) {
      source.stop()
      source.disconnect()
    }
    this.sources.length = 0
  }
}
