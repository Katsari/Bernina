// Procedural Web Audio voice for Drive Mode:
// layered 4-cylinder boxer engine synth, tire squeal, off-road rumble,
// wind rush, and metallic impact one-shots.
import type { DriveSoundParams } from '../../drive/sound'
import type { NoiseBuffers } from './noise'

export class CarVoice {
  private readonly master: GainNode
  private readonly oscLow: OscillatorNode
  private readonly oscHigh: OscillatorNode
  private readonly engineFilter: BiquadFilterNode
  private readonly engineGain: GainNode

  private readonly squealSrc: AudioBufferSourceNode
  private readonly squealFilter: BiquadFilterNode
  private readonly squealGain: GainNode

  private readonly windSrc: AudioBufferSourceNode
  private readonly windFilter: BiquadFilterNode
  private readonly windGain: GainNode

  private readonly rumbleSrc: AudioBufferSourceNode
  private readonly rumbleFilter: BiquadFilterNode
  private readonly rumbleGain: GainNode

  private lastImpactAt = -1
  private lastSeenImpactCount = 0
  private lastLandingAt = -1
  private lastSeenLandingCount = 0
  private lastBumpAt = -1
  private lastSeenBumpCount = 0

  constructor(
    private readonly ctx: AudioContext,
    private readonly buffers: NoiseBuffers,
    destination: AudioNode,
  ) {
    this.master = ctx.createGain()
    this.master.gain.value = 0
    this.master.connect(destination)

    // Layered boxer engine: sawtooth fundamental + triangle octave harmonic through load-driven lowpass.
    this.engineFilter = ctx.createBiquadFilter()
    this.engineFilter.type = 'lowpass'
    this.engineFilter.frequency.value = 240
    this.engineFilter.Q.value = 2.2

    this.engineGain = ctx.createGain()
    this.engineGain.gain.value = 0

    this.oscLow = ctx.createOscillator()
    this.oscLow.type = 'sawtooth'
    this.oscLow.frequency.value = 55

    this.oscHigh = ctx.createOscillator()
    this.oscHigh.type = 'triangle'
    this.oscHigh.frequency.value = 110

    const highMix = ctx.createGain()
    highMix.gain.value = 0.55

    this.oscLow.connect(this.engineFilter)
    this.oscHigh.connect(highMix)
    highMix.connect(this.engineFilter)
    this.engineFilter.connect(this.engineGain)
    this.engineGain.connect(this.master)

    this.oscLow.start()
    this.oscHigh.start()

    // Tire squeal: high-Q bandpass filtered noise.
    this.squealSrc = ctx.createBufferSource()
    this.squealSrc.buffer = buffers.white
    this.squealSrc.loop = true
    this.squealFilter = ctx.createBiquadFilter()
    this.squealFilter.type = 'bandpass'
    this.squealFilter.frequency.value = 920
    this.squealFilter.Q.value = 9.0
    this.squealGain = ctx.createGain()
    this.squealGain.gain.value = 0
    this.squealSrc.connect(this.squealFilter)
    this.squealFilter.connect(this.squealGain)
    this.squealGain.connect(this.master)
    this.squealSrc.start()

    // Wind rush at speed.
    this.windSrc = ctx.createBufferSource()
    this.windSrc.buffer = buffers.pink
    this.windSrc.loop = true
    this.windFilter = ctx.createBiquadFilter()
    this.windFilter.type = 'bandpass'
    this.windFilter.frequency.value = 480
    this.windFilter.Q.value = 0.9
    this.windGain = ctx.createGain()
    this.windGain.gain.value = 0
    this.windSrc.connect(this.windFilter)
    this.windFilter.connect(this.windGain)
    this.windGain.connect(this.master)
    this.windSrc.start()

    // Off-road gravel / snow rumble.
    this.rumbleSrc = ctx.createBufferSource()
    this.rumbleSrc.buffer = buffers.pink
    this.rumbleSrc.loop = true
    this.rumbleFilter = ctx.createBiquadFilter()
    this.rumbleFilter.type = 'lowpass'
    this.rumbleFilter.frequency.value = 190
    this.rumbleGain = ctx.createGain()
    this.rumbleGain.gain.value = 0
    this.rumbleSrc.connect(this.rumbleFilter)
    this.rumbleFilter.connect(this.rumbleGain)
    this.rumbleGain.connect(this.master)
    this.rumbleSrc.start()
  }

  update(active: boolean, params: DriveSoundParams, now: number): void {
    const t = Math.max(now, this.ctx.currentTime)
    this.master.gain.setTargetAtTime(active ? 0.42 : 0, t, 0.06)
    if (!active) return

    this.oscLow.frequency.setTargetAtTime(params.engineFreqHz, t, 0.04)
    this.oscHigh.frequency.setTargetAtTime(params.engineFreqHz * 2.01, t, 0.04)
    const cutoff = 180 + params.engineFreqHz * 2.4 + params.engineLoad * 720
    this.engineFilter.frequency.setTargetAtTime(cutoff, t, 0.05)
    this.engineGain.gain.setTargetAtTime(params.engineGain * 0.24, t, 0.05)

    this.squealFilter.frequency.setTargetAtTime(params.squealFreqHz, t, 0.05)
    this.squealGain.gain.setTargetAtTime(params.squealGain * 0.16, t, 0.05)

    this.windGain.gain.setTargetAtTime(params.windGain * 0.14, t, 0.08)
    this.rumbleFilter.frequency.setTargetAtTime(params.rumbleFreqHz, t, 0.06)
    this.rumbleGain.gain.setTargetAtTime(params.rumbleGain * 0.24, t, 0.06)

    if (params.impactCount !== this.lastSeenImpactCount) {
      this.lastSeenImpactCount = params.impactCount
      if (params.impactIntensity > 0.06 && t - this.lastImpactAt > 0.14) {
        this.lastImpactAt = t
        this.triggerImpact(params.impactIntensity, t)
      }
    }
    if (params.landingCount !== this.lastSeenLandingCount) {
      this.lastSeenLandingCount = params.landingCount
      if (params.landingIntensity > 0.12 && t - this.lastLandingAt > 0.18) {
        this.lastLandingAt = t
        this.triggerLanding(params.landingIntensity, t)
      }
    }
    if (params.bumpCount !== this.lastSeenBumpCount) {
      this.lastSeenBumpCount = params.bumpCount
      if (params.bumpIntensity > 0.18 && t - this.lastBumpAt > 0.10) {
        this.lastBumpAt = t
        this.triggerBump(params.bumpIntensity, t)
      }
    }
  }

  private triggerBump(intensity: number, t: number): void {
    // Crisp suspension bump thump for railway crossings, curbs, and sharp off-road ruts.
    const thump = this.ctx.createOscillator()
    const gain = this.ctx.createGain()
    thump.type = 'sine'
    thump.frequency.setValueAtTime(105 + intensity * 35, t)
    thump.frequency.exponentialRampToValueAtTime(38, t + 0.09)
    gain.gain.setValueAtTime(0.24 * intensity, t)
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.11)
    thump.connect(gain)
    gain.connect(this.master)
    thump.start(t)
    thump.stop(t + 0.12)
  }

  private triggerLanding(intensity: number, t: number): void {
    // Deep heavy chassis + hydraulic suspension thud on touchdown.
    const thud = this.ctx.createOscillator()
    const thudGain = this.ctx.createGain()
    thud.type = 'sine'
    thud.frequency.setValueAtTime(88 + intensity * 38, t)
    thud.frequency.exponentialRampToValueAtTime(24, t + 0.24)
    thudGain.gain.setValueAtTime(0.46 * intensity, t)
    thudGain.gain.exponentialRampToValueAtTime(0.001, t + 0.28)
    thud.connect(thudGain)
    thudGain.connect(this.master)
    thud.start(t)
    thud.stop(t + 0.30)

    // Hydraulic damper air-compression hiss.
    const hiss = this.ctx.createBufferSource()
    hiss.buffer = this.buffers.pink
    const hissFilter = this.ctx.createBiquadFilter()
    hissFilter.type = 'bandpass'
    hissFilter.frequency.setValueAtTime(620 + intensity * 450, t)
    hissFilter.Q.value = 1.4
    const hissGain = this.ctx.createGain()
    hissGain.gain.setValueAtTime(0.22 * intensity, t)
    hissGain.gain.exponentialRampToValueAtTime(0.001, t + 0.22)
    hiss.connect(hissFilter)
    hissFilter.connect(hissGain)
    hissGain.connect(this.master)
    hiss.start(t)
    hiss.stop(t + 0.24)

    // Metallic undercarriage bottom-out scrape on hard drops.
    if (intensity > 0.35) {
      const crunch = this.ctx.createBufferSource()
      crunch.buffer = this.buffers.white
      const crunchFilter = this.ctx.createBiquadFilter()
      crunchFilter.type = 'bandpass'
      crunchFilter.frequency.setValueAtTime(1150 + intensity * 700, t)
      crunchFilter.Q.value = 2.0
      const crunchGain = this.ctx.createGain()
      crunchGain.gain.setValueAtTime(0.26 * (intensity - 0.25), t)
      crunchGain.gain.exponentialRampToValueAtTime(0.001, t + 0.24)
      crunch.connect(crunchFilter)
      crunchFilter.connect(crunchGain)
      crunchGain.connect(this.master)
      crunch.start(t)
      crunch.stop(t + 0.26)
    }
  }

  private triggerImpact(intensity: number, t: number): void {
    // Low thump oscillator + short metallic noise burst.
    const thump = this.ctx.createOscillator()
    const thumpGain = this.ctx.createGain()
    thump.type = 'triangle'
    thump.frequency.setValueAtTime(115 + intensity * 45, t)
    thump.frequency.exponentialRampToValueAtTime(34, t + 0.18)
    thumpGain.gain.setValueAtTime(0.32 * intensity, t)
    thumpGain.gain.exponentialRampToValueAtTime(0.001, t + 0.22)
    thump.connect(thumpGain)
    thumpGain.connect(this.master)
    thump.start(t)
    thump.stop(t + 0.24)

    const scrape = this.ctx.createBufferSource()
    scrape.buffer = this.buffers.white
    const filter = this.ctx.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.setValueAtTime(1400 + intensity * 900, t)
    filter.Q.value = 2.5
    const scrapeGain = this.ctx.createGain()
    scrapeGain.gain.setValueAtTime(0.24 * intensity, t)
    scrapeGain.gain.exponentialRampToValueAtTime(0.001, t + 0.26)
    scrape.connect(filter)
    filter.connect(scrapeGain)
    scrapeGain.connect(this.master)
    scrape.start(t)
    scrape.stop(t + 0.28)
  }

  dispose(): void {
    try {
      this.oscLow.stop()
      this.oscHigh.stop()
      this.squealSrc.stop()
      this.windSrc.stop()
      this.rumbleSrc.stop()
    } catch {
      // Already stopped.
    }
    this.master.disconnect()
  }
}
