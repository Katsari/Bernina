// The music engine behind the worklet: a time-ordered queue of note records, fixed
// voice pools per instrument family, cost accounting against the unit limit, four
// buses, the shared reverb and a low-cut on the sum. It never allocates while
// rendering, and renders exact zeros when nothing sounds.
import {
  BUSES,
  Bus,
  C_BUS,
  C_HUSH,
  C_REVERB,
  CHORUS_COST,
  F_SLUR,
  INST_BUS,
  INST_COST,
  Inst,
  INSTRUMENTS,
  R_DUR,
  R_FLAGS,
  R_HZ,
  R_INST,
  R_PAN,
  R_PART,
  R_TIME,
  R_VEL,
  RECORD,
  REVERB_COST,
  Room,
  UNIT_LIMIT,
  type EngineStats,
} from '../protocol'
import { BowedVoice, CELLO, VIOLIN } from './bowed'
import { Chorus } from './chorus'
import { ClarinetVoice } from './clarinet'
import { Fdn } from './fdn'
import { ALPHORN, CORNET, FLUGELHORN, HORN, HornVoice, TUBA } from './horn'
import { CELESTA, CHURCH_BELL, GLASS, ModalVoice } from './modal'
import { PadVoice } from './pad'
import { buildExcitation, FELT_PIANO, GUITAR, HARP, MANDOLIN, PIZZICATO, PluckVoice, type PluckModel } from './pluck'
import { FISARMONICA, ORGELI, ReedVoice } from './reed'
import { Biquad, panGains } from './util'
import type { Voice } from './voice'

const QUEUE = 1024
/** Below this a decaying voice is silent, about -90 dBFS. */
const SILENT = 3e-5
/** Seconds of quiet before a decaying voice is freed. */
const QUIET_FOR = 0.05
const STEAL_FADE = 0.005
/** Reverb send per bus. */
const SEND = [0.32, 0.28, 0.42, 0.38]

interface Family {
  voices: Voice[]
  /** Prepares a voice for a note of `inst` before `start`. */
  setup(voice: Voice, inst: number): void
}

export class Engine {
  readonly rate: number
  /** Output gain, set so the new score meets the old one's loudness. */
  master = 1
  /** Scales every reverb send; 0 renders dry, for measuring a voice alone. */
  reverbSend = 1
  private readonly slots = new Float64Array(QUEUE * RECORD)
  private readonly free = new Int32Array(QUEUE)
  private freeCount = QUEUE
  private readonly order = new Int32Array(QUEUE)
  private count = 0
  private readonly families: Family[] = []
  private readonly familyOf = new Int8Array(INSTRUMENTS).fill(-1)
  private readonly all: Voice[] = []
  private readonly tmp = new Float64Array(128)
  private readonly busL: Float64Array[] = []
  private readonly busR: Float64Array[] = []
  private readonly busLevel = new Float64Array(BUSES).fill(1)
  private readonly busTarget = new Float64Array(BUSES).fill(1)
  private readonly busTau = new Float64Array(BUSES).fill(0.3)
  private readonly sendL = new Float64Array(128)
  private readonly sendR = new Float64Array(128)
  private readonly mixL = new Float64Array(128)
  private readonly mixR = new Float64Array(128)
  private readonly pan = new Float64Array(2)
  private readonly reverb: Fdn
  private readonly chorus: Chorus
  /** Frames the chorus keeps running after the last pad note, for its delay tail. */
  private chorusLeft = 0
  private reverbOn = false
  private readonly lowCut: Biquad[]
  private readonly shelf: Biquad[]
  private eqOn = false
  private frame = 0
  readonly stats: EngineStats = { units: 0, peakUnits: 0, voices: 0, late: 0, stolen: 0, dropped: 0, reverb: false }

  constructor(rate: number, seed = 1) {
    this.rate = rate
    for (let i = 0; i < QUEUE; i++) this.free[i] = QUEUE - 1 - i
    for (let b = 0; b < BUSES; b++) {
      this.busL.push(new Float64Array(128))
      this.busR.push(new Float64Array(128))
    }
    this.reverb = new Fdn(rate, Room.Valley)
    this.lowCut = [new Biquad().highpass(60, 0.7, rate), new Biquad().highpass(60, 0.7, rate)]
    this.shelf = [new Biquad().lowShelf(160, -2, rate), new Biquad().lowShelf(160, -2, rate)]

    const models: Partial<Record<number, { model: PluckModel; excitation: Float64Array }>> = {
      [Inst.Harp]: { model: HARP, excitation: buildExcitation(HARP, rate, seed + 11) },
      [Inst.Guitar]: { model: GUITAR, excitation: buildExcitation(GUITAR, rate, seed + 12) },
      [Inst.Bass]: { model: PIZZICATO, excitation: buildExcitation(PIZZICATO, rate, seed + 13) },
      [Inst.Mandolin]: { model: MANDOLIN, excitation: buildExcitation(MANDOLIN, rate, seed + 14) },
      [Inst.Piano]: { model: FELT_PIANO, excitation: buildExcitation(FELT_PIANO, rate, seed + 15) },
    }
    const brass: Partial<Record<number, typeof HORN>> = { [Inst.Horn]: HORN, [Inst.Alphorn]: ALPHORN, [Inst.Cornet]: CORNET, [Inst.Flugelhorn]: FLUGELHORN, [Inst.Tuba]: TUBA }
    const voiceSeed = (k: number) => (seed * 131 + k * 7919) >>> 0
    this.addFamily([Inst.Horn, Inst.Alphorn, Inst.Cornet, Inst.Flugelhorn, Inst.Tuba], 6, (k) => new HornVoice(rate, voiceSeed(k)), (voice, inst) => (voice as HornVoice).setModel(brass[inst] ?? HORN))
    this.addFamily([Inst.Clarinet], 3, (k) => new ClarinetVoice(rate, voiceSeed(k)), () => undefined)
    this.addFamily([Inst.Cello, Inst.Violin], 2, (k) => new BowedVoice(rate, voiceSeed(k)), (voice, inst) => (voice as BowedVoice).setModel(inst === Inst.Violin ? VIOLIN : CELLO))
    this.addFamily([Inst.Pad], 8, (k) => new PadVoice(rate, voiceSeed(k)), () => undefined)
    this.addFamily([Inst.Orgeli, Inst.Fisarmonica], 8, (k) => new ReedVoice(rate, voiceSeed(k)), (voice, inst) => (voice as ReedVoice).setModel(inst === Inst.Fisarmonica ? FISARMONICA : ORGELI))
    this.addFamily([Inst.Harp, Inst.Guitar, Inst.Bass, Inst.Mandolin, Inst.Piano], 16, (k) => new PluckVoice(rate, voiceSeed(k)), (voice, inst) => {
      const m = models[inst]!
      ;(voice as PluckVoice).setModel(m.model, m.excitation)
    })
    this.addFamily([Inst.Bell, Inst.Celesta, Inst.Glass], 8, (k) => new ModalVoice(rate, voiceSeed(k)), (voice, inst) =>
      (voice as ModalVoice).setModel(inst === Inst.Bell ? CHURCH_BELL : inst === Inst.Glass ? GLASS : CELESTA),
    )
    this.chorus = new Chorus(rate)
  }

  private addFamily(insts: number[], size: number, make: (k: number) => Voice, setup: Family['setup']): void {
    const voices: Voice[] = []
    for (let k = 0; k < size; k++) {
      const v = make(this.all.length)
      voices.push(v)
      this.all.push(v)
    }
    for (const inst of insts) this.familyOf[inst] = this.families.length
    this.families.push({ voices, setup })
  }

  /** Queues records, `count` of them from the start of `records`. */
  push(records: Float64Array, count = Math.floor(records.length / RECORD)): void {
    for (let r = 0; r < count; r++) {
      const o = r * RECORD
      if (records[o + R_INST] === C_HUSH) this.purge(records[o + R_TIME]!, records[o + R_HZ]!)
      if (this.freeCount === 0) {
        this.stats.dropped++
        continue
      }
      const slot = this.free[--this.freeCount]!
      this.slots.set(records.subarray(o, o + RECORD), slot * RECORD)
      const t = records[o + R_TIME]!
      let at = this.count
      while (at > 0 && this.slots[this.order[at - 1]! * RECORD + R_TIME]! > t) at--
      this.order.copyWithin(at + 1, at, this.count)
      this.order[at] = slot
      this.count++
    }
  }

  /** Drops queued notes from `time` on whose bus is in `mask`. */
  private purge(time: number, mask: number): void {
    let kept = 0
    for (let i = 0; i < this.count; i++) {
      const slot = this.order[i]!
      const o = slot * RECORD
      const inst = this.slots[o + R_INST]!
      if (inst >= 0 && this.slots[o + R_TIME]! >= time && (mask & (1 << INST_BUS[inst]!)) !== 0) this.free[this.freeCount++] = slot
      else this.order[kept++] = slot
    }
    this.count = kept
  }

  /**
   * Renders `frames` (at most 128, even) into `outL` and `outR`, whose first
   * frame is engine frame `startFrame`: context time times the sample rate.
   */
  process(outL: Float32Array, outR: Float32Array, frames: number, startFrame: number): void {
    this.frame = startFrame
    for (let b = 0; b < BUSES; b++) {
      this.busL[b]!.fill(0, 0, frames)
      this.busR[b]!.fill(0, 0, frames)
    }
    let pos = 0
    let sounding = false
    while (pos < frames) {
      while (this.count > 0) {
        const slot = this.order[0]!
        const at = Math.round(this.slots[slot * RECORD + R_TIME]! * this.rate)
        if (at > startFrame + pos) break
        if (at < startFrame - 128 && this.slots[slot * RECORD + R_INST]! >= 0) this.stats.late++
        this.order.copyWithin(0, 1, this.count)
        this.count--
        this.free[this.freeCount++] = slot
        this.dispatch(slot * RECORD)
      }
      let end = frames
      if (this.count > 0) {
        const at = Math.round(this.slots[this.order[0]! * RECORD + R_TIME]! * this.rate) - startFrame
        if (at < end) end = Math.max(pos + 1, at)
      }
      if (this.renderVoices(pos, end)) sounding = true
      pos = end
    }

    let voices = 0
    for (const v of this.all) if (v.active) voices++
    this.stats.voices = voices
    if (!sounding && voices === 0 && !this.reverbOn) {
      if (this.eqOn) {
        for (const f of this.lowCut) f.reset()
        for (const f of this.shelf) f.reset()
        this.eqOn = false
      }
      outL.fill(0, 0, frames)
      outR.fill(0, 0, frames)
      this.updateUnits()
      return
    }
    this.mix(outL, outR, frames)
    this.updateUnits()
  }

  private mix(outL: Float32Array, outR: Float32Array, frames: number): void {
    const mixL = this.mixL
    const mixR = this.mixR
    const sendL = this.sendL
    const sendR = this.sendR
    mixL.fill(0, 0, frames)
    mixR.fill(0, 0, frames)
    sendL.fill(0, 0, frames)
    sendR.fill(0, 0, frames)
    const blockTime = frames / this.rate
    for (let b = 0; b < BUSES; b++) {
      const from = this.busLevel[b]!
      const to = from + (this.busTarget[b]! - from) * (1 - Math.exp(-blockTime / Math.max(0.005, this.busTau[b]!)))
      this.busLevel[b] = to
      if (from === 0 && to === 0) continue
      const step = (to - from) / frames
      const send = SEND[b]! * this.reverbSend
      const l = this.busL[b]!
      const r = this.busR[b]!
      if (b === Bus.Pads && this.chorusLeft > 0) {
        this.chorus.process(l, r, frames)
        this.chorusLeft -= frames
        if (this.chorusLeft <= 0) this.chorus.clear()
      }
      let g = from
      for (let i = 0; i < frames; i++) {
        g += step
        const x = l[i]! * g
        const y = r[i]! * g
        mixL[i]! += x
        mixR[i]! += y
        sendL[i]! += x * send
        sendR[i]! += y * send
      }
    }
    this.reverb.process(sendL, sendR, mixL, mixR, frames)
    this.reverbOn = this.reverb.level > SILENT || this.anyActive()
    if (!this.reverbOn) this.reverb.clear()
    const [c0, c1] = this.lowCut
    const [s0, s1] = this.shelf
    const m = this.master
    for (let i = 0; i < frames; i++) {
      outL[i] = s0!.run(c0!.run(mixL[i]!)) * m
      outR[i] = s1!.run(c1!.run(mixR[i]!)) * m
    }
    this.eqOn = true
  }

  private anyActive(): boolean {
    for (const v of this.all) if (v.active) return true
    return false
  }

  /** Renders every sounding voice into its bus. Returns whether any sounded. */
  private renderVoices(from: number, to: number): boolean {
    const tmp = this.tmp
    const pan = this.pan
    let any = false
    for (const v of this.all) {
      if (!v.active) continue
      any = true
      v.render(tmp, from, to)
      let peak = 0
      if (v.fadeLeft >= 0) {
        for (let i = from; i < to; i++) {
          const g = v.fadeLeft > 0 ? (v.fadeLeft / v.fadeLength) * v.fadeFrom : 0
          tmp[i]! *= g
          if (v.fadeLeft > 0) v.fadeLeft--
        }
        if (v.fadeLeft === 0) v.active = false
      }
      for (let i = from; i < to; i++) {
        const a = tmp[i]!
        if (a > peak) peak = a
        else if (-a > peak) peak = -a
      }
      if (v.canEnd() && peak < SILENT) {
        v.quiet += to - from
        if (v.quiet > QUIET_FOR * this.rate) v.active = false
      } else v.quiet = 0
      if (v.bus === Bus.Pads) this.chorusLeft = Math.round(0.03 * this.rate)
      panGains(v.pan, pan)
      const gl = pan[0]!
      const gr = pan[1]!
      const l = this.busL[v.bus]!
      const r = this.busR[v.bus]!
      for (let i = from; i < to; i++) {
        l[i]! += tmp[i]! * gl
        r[i]! += tmp[i]! * gr
      }
    }
    return any
  }

  private dispatch(o: number): void {
    const s = this.slots
    const inst = s[o + R_INST]!
    if (inst < 0) {
      this.control(o)
      return
    }
    const family = this.families[this.familyOf[inst] ?? -1]
    if (!family || !(s[o + R_HZ]! > 0) || !(s[o + R_VEL]! > 0)) return
    const part = s[o + R_PART]!
    let voice: Voice | null = null
    let legato = false
    if (part >= 0) {
      for (const v of family.voices) {
        if (v.active && v.fadeLeft < 0 && v.inst === inst && v.part === part) {
          voice = v
          legato = (s[o + R_FLAGS]! & F_SLUR) !== 0
          break
        }
      }
    }
    if (!voice) {
      if (!this.makeRoom(inst)) {
        this.stats.dropped++
        return
      }
      voice = this.freeVoice(family)
      family.setup(voice, inst)
      voice.inst = inst
      voice.part = part
      voice.bus = INST_BUS[inst]!
      voice.cost = INST_COST[inst]!
      voice.fadeLeft = -1
      voice.quiet = 0
      voice.decaying = false
      voice.startFrame = this.frame
    }
    voice.pan = s[o + R_PAN]!
    voice.active = true
    voice.start(s, o, legato)
    this.updateUnits()
  }

  /** Frees units for a note of `inst` by fading out the oldest decaying bell, pluck or accompaniment chord, then the oldest pad note. */
  private makeRoom(inst: number): boolean {
    const need = INST_COST[inst]!
    for (let pass = 0; pass < 2; pass++) {
      while (this.unitsWith(need) > UNIT_LIMIT) {
        let oldest: Voice | null = null
        for (const v of this.all) {
          if (!v.active || v.fadeLeft >= 0) continue
          const ok = pass === 0 ? (v.bus === Bus.Percussion || v.bus === Bus.Accompaniment) && v.decaying : v.bus === Bus.Pads
          if (ok && (!oldest || v.startFrame < oldest.startFrame)) oldest = v
        }
        if (!oldest) break
        this.fade(oldest, STEAL_FADE)
        this.stats.stolen++
      }
    }
    return this.unitsWith(need) <= UNIT_LIMIT || INST_BUS[inst] === Bus.Soloists
  }

  private unitsWith(cost: number): number {
    const u = this.currentUnits()
    return u > 0 ? u + cost : cost + REVERB_COST
  }

  private freeVoice(family: Family): Voice {
    let pick: Voice | null = null
    for (const v of family.voices) {
      if (!v.active) return v
      if (!pick || (v.decaying && !pick.decaying) || (v.decaying === pick.decaying && v.startFrame < pick.startFrame)) pick = v
    }
    // Every voice of the family sounds: the oldest restarts at once.
    this.stats.stolen++
    return pick!
  }

  private fade(v: Voice, seconds: number): void {
    const n = Math.max(1, Math.round(seconds * this.rate))
    const current = v.fadeLeft >= 0 ? (v.fadeLeft / v.fadeLength) * v.fadeFrom : 1
    v.fadeFrom = current
    v.fadeLength = n
    v.fadeLeft = n
  }

  private control(o: number): void {
    const s = this.slots
    const id = s[o + R_INST]!
    if (id === C_REVERB) this.reverb.setRoom(s[o + R_HZ]! as Room)
    else if (id === C_BUS) {
      const b = s[o + R_HZ]!
      this.busTarget[b] = s[o + R_VEL]!
      this.busTau[b] = s[o + R_DUR]!
    } else if (id === C_HUSH) {
      const mask = s[o + R_HZ]!
      for (const v of this.all) if (v.active && (mask & (1 << v.bus)) !== 0) this.fade(v, Math.max(STEAL_FADE, s[o + R_DUR]!))
    }
  }

  /** Units of the voices not fading out, plus the reverb whenever anything sounds, plus the chorus while pads sound. */
  private currentUnits(): number {
    let units = 0
    let pads = false
    for (const v of this.all) {
      if (!v.active || v.fadeLeft >= 0) continue
      units += v.cost
      if (v.bus === Bus.Pads) pads = true
    }
    return (units > 0 || this.reverbOn ? units + REVERB_COST : 0) + (pads ? CHORUS_COST : 0)
  }

  private updateUnits(): void {
    const u = this.currentUnits()
    this.stats.units = u
    if (u > this.stats.peakUnits) this.stats.peakUnits = u
    this.stats.reverb = this.reverbOn
  }
}
