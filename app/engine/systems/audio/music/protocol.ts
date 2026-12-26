// The records the conductor posts to the music worklet. Shared by both sides, so it
// holds only numbers. Times are context seconds in a Float64Array: a Float32 time
// loses a millisecond after about two hours of play.

/** The worklet processor's registered name. */
export const PROCESSOR = 'bernina-music'

/** Doubles per record. */
export const RECORD = 14
export const R_TIME = 0
/** An instrument id, or a negative control id. */
export const R_INST = 1
export const R_HZ = 2
/** 0 to 1. */
export const R_VEL = 3
/** Seconds the note is held; plucks and bells ring on past it. */
export const R_DUR = 4
export const R_FLAGS = 5
/** -1 left to 1 right. */
export const R_PAN = 6
/** A monophonic line: a note on the same part and instrument takes over that voice. -1 for none. */
export const R_PART = 7
/** 0 to 1 through the phrase. */
export const R_PHRASE = 8
/** Vibrato depth in cents, rate in hertz, and onset in seconds after the note starts. */
export const R_VIB_DEPTH = 9
export const R_VIB_RATE = 10
export const R_VIB_ONSET = 11
/** Seconds a slurred note takes to glide from the last pitch. */
export const R_GLIDE = 12
/** Instrument-specific: pluck position, bell size, bow pressure. 0 means the voice's default. */
export const R_EXTRA = 13

/** The note is slurred from the previous note of its part: no new attack. */
export const F_SLUR = 1
export const F_ACCENT = 2
export const F_STACCATO = 4
export const F_TENUTO = 8
/** A soft, breathy onset. */
export const F_SOFT = 16

export const Inst = {
  Horn: 0,
  Alphorn: 1,
  Clarinet: 2,
  Cello: 3,
  Violin: 4,
  Pad: 5,
  Orgeli: 6,
  Fisarmonica: 7,
  Harp: 8,
  Guitar: 9,
  Bass: 10,
  Mandolin: 11,
  Bell: 12,
  Celesta: 13,
  Glass: 14,
  Piano: 15,
  Cornet: 16,
  Flugelhorn: 17,
  Tuba: 18,
} as const
export type Inst = (typeof Inst)[keyof typeof Inst]
export const INSTRUMENTS = 19

export const Bus = {
  Soloists: 0,
  Accompaniment: 1,
  Pads: 2,
  Percussion: 3,
} as const
export type Bus = (typeof Bus)[keyof typeof Bus]
export const BUSES = 4

/** The bus each instrument plays into. */
export const INST_BUS: readonly Bus[] = [
  Bus.Soloists, // horn
  Bus.Soloists, // alphorn
  Bus.Soloists, // clarinet
  Bus.Soloists, // cello
  Bus.Soloists, // violin
  Bus.Pads, // pad
  Bus.Accompaniment, // örgeli
  Bus.Soloists, // fisarmonica
  Bus.Percussion, // harp
  Bus.Percussion, // guitar
  Bus.Percussion, // pizzicato bass
  Bus.Percussion, // mandolin
  Bus.Percussion, // bell
  Bus.Percussion, // celesta
  Bus.Percussion, // glass
  Bus.Accompaniment, // felt piano
  Bus.Soloists, // cornet
  Bus.Soloists, // flugelhorn
  Bus.Soloists, // tuba
]

/**
 * Cost units per sounding voice: nanoseconds per frame on a reference
 * low-power laptop CPU (Node 22, 48 kHz), the larger of the planned figure
 * and the measured one. `scripts/music-lab.ts --cpu` measures them.
 */
export const INST_COST: readonly number[] = [75, 75, 105, 235, 235, 50, 60, 70, 45, 45, 45, 45, 85, 85, 85, 50, 75, 75, 75]
/** The reverb at half rate, and the pad section's chorus. */
export const REVERB_COST = 70
export const CHORUS_COST = 15
/** The most the sounding voices and the reverb may cost at once. */
export const UNIT_LIMIT = 600

/** Controls: a record whose instrument id is one of these. */
export const C_REVERB = -1
/** R_HZ holds the bus, R_VEL the level, R_DUR the fade time constant in seconds. */
export const C_BUS = -2
/**
 * Drops every queued note from R_TIME on whose bus is in the R_HZ bit mask,
 * and releases the sounding ones over R_DUR seconds. Notes posted later are kept.
 */
export const C_HUSH = -3

export const Room = {
  Valley: 0,
  Descent: 1,
  Church: 2,
  Forest: 3,
  Piazza: 4,
} as const
export type Room = (typeof Room)[keyof typeof Room]

/** What the worklet reports back about twice a second. */
export interface EngineStats {
  units: number
  peakUnits: number
  voices: number
  /** Notes that arrived after their start time. */
  late: number
  stolen: number
  dropped: number
  reverb: boolean
}
