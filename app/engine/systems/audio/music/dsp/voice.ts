/** One sounding note of an instrument family. The engine owns a fixed pool of them. */
export abstract class Voice {
  inst = -1
  part = -1
  active = false
  /** Past its note-off, or a free-ringing pluck or bell: the first to go when the budget is full. */
  decaying = false
  /** Engine frame the note started on, to find the oldest. */
  startFrame = 0
  cost = 0
  bus = 0
  pan = 0
  /** Samples of a quick fade left after a steal or hush; -1 when not fading. */
  fadeLeft = -1
  fadeFrom = 1
  fadeLength = 1
  /** Consecutive samples below the silence threshold. */
  quiet = 0

  constructor(protected readonly rate: number) {}

  /** Starts a note from record `o` of `rec`. `legato` is true when it follows this voice's last note without a new attack. */
  abstract start(rec: Float64Array, o: number, legato: boolean): void

  /** Writes samples `from` to `to` of `out`, replacing what is there. */
  abstract render(out: Float64Array, from: number, to: number): void

  /** Ends the held part of the note now, as a player lets go. */
  abstract noteOff(): void

  /** Whether a quiet stretch means the note is over. Sustained voices say no until released. */
  canEnd(): boolean {
    return this.decaying
  }
}
