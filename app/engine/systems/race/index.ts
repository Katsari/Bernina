/**
 * Eagle vs Express race coordinator: watches for a start perch, sets the
 * train clock and pinned air behind a fade, runs the timer and split against
 * `bird/leg-race.ts`, and fast-forwards the train to the finish afterward.
 * Talks to eagle, trains, and weather only via `api/bindings/race.ts`.
 */
import { Vector3 } from 'three/webgpu'
import { GhostRecorder, newGhostPose, sampleGhost, type GhostPose, type GhostTrack } from '../../bird/ghost'
import type { GhostStore } from '../../bird/ghost-store'
import { nextLegIndex, openLegs } from '../../bird/leg-chain'
import { raceCourse } from '../../bird/leg-course'
import { LEG_RACE, LegRace, offCourse, racerLanded, type FinishGate, type RaceCourse, type RaceEvent } from '../../bird/leg-race'
import { LEGS, type Leg, type LegAir } from '../../bird/legs'
import type { PerchSpot } from '../../bird/perch'
import { parOf } from '../../bird/medals'
import { BASE_CONDITION, type RaceSaves } from '../../bird/race-saves'
import { laterDeparture, nextDeparture } from '../../train/departures'
import type { TrainFleet } from '../../train/fleet'
import { arcOfChainage } from '../../train/layout'
import type { EngineEvents } from '../events'
import type { FrameContext, System, SystemContext } from '../system'

/** Seconds the screen takes to go dark before a jump, and to clear after it. */
export const RACE_FADE = { out: 0.15, in: 0.15 } as const
/** The race train runs this many times as fast once the eagle is in, until it stands at the finish. */
const CATCH_UP = 4
/** Seconds of train clock a catch-up step may move, as the stepped advance in the trains binding. */
const CATCH_UP_STEP = 0.25
/** Metres from a start perch within which the hint shows and the feather sound plays, and seconds before the sound comes again while the eagle stays near. */
export const START_HINT_REACH = 300
const FEATHER_AGAIN = 12
const NO_SPOTS: readonly PerchSpot[] = []

/** What the race reads and moves of the flown eagle. */
export interface RaceEagle {
  readonly mode: 'flight' | 'approach' | 'ground' | 'takeoff'
  /** The spot flown to or stood on, or null. */
  readonly spot: PerchSpot | null
  readonly state: { x: number; y: number; z: number; stamina: number; flow: number }
  /** As drawn this frame: body middle, heading, bank (radians) and wing fold for a dive, 0 to 1. */
  readonly frame: { x: number; y: number; z: number; yaw: number; roll: number; dive: number }
  readonly race: boolean
  startPerches: readonly PerchSpot[]
  trainPerches: boolean
  standOn(spot: PerchSpot, heading: number): boolean
  takeOff(heading?: number): void
  pinAir(air: LegAir | null): void
  setRace(on: boolean): void
}

/** Values the HUD reads every animation frame, written each frame. */
export interface RaceLive {
  /** 0 clear to 1 dark: the fade over a jump. */
  fade: number
  /** True from getting ready to the results. */
  active: boolean
  /** The flown eagle's stamina and flow, 0 to 1. */
  stamina: number
  flow: number
  /** True while the finish's mark shows: from getting ready until the race ends. */
  finishOn: boolean
  /** Where the middle of the finish gate is in the view, 0 to 1 from the left and from the top; meaningful only when `finishAhead`. */
  finishX: number
  finishY: number
  /** True when the gate is in front of the eye; `finishSide` is -1 when it lies to the left, 1 to the right. */
  finishAhead: boolean
  finishSide: number
  /** Metres from the eye to the gate's middle. */
  finishDistance: number
}

export interface RaceLinks {
  fleet(): TrainFleet | null
  /** The flown eagle, or null while the drone flies. */
  eagle(): RaceEagle | null
  /** A landing spot on a pole top at (x, y, z) beside a track running along (dirX, dirZ). */
  poleTop(x: number, y: number, z: number, dirX: number, dirZ: number): PerchSpot
  /** True holds the time of day and the weather still for the race; false gives back what they did before. */
  holdWeather(on: boolean): void
  live: RaceLive
  /** Glints over these start perches this frame; an empty list hides them. */
  glints(perches: readonly PerchSpot[]): void
  /** Marks this finish gate in the world, or hides it with null. */
  finishGate(gate: FinishGate | null): void
  /** Flies the ghost at `pose` this frame, or hides it. */
  ghost(pose: GhostPose | null): void
  saves: RaceSaves
  ghosts(): Promise<GhostStore>
}

interface RacedLeg {
  leg: Leg
  course: RaceCourse
  spot: PerchSpot
  /** Metres of arc from St. Moritz of the start perch's mast. */
  perchArc: number
  /** True once the leg can be started from its perch and the map: the first leg, or one whose leg before has a bronze. */
  open: boolean
}

export class RaceSystem implements System {
  readonly name = 'race'
  readonly race = new LegRace()
  /** The leg on the card, or null in free flight. */
  current: RacedLeg | null = null
  /** The last thing the race did, and a count of events, for review. */
  lastEvent: RaceEvent = ''
  eventSerial = 0
  /** The finish station of the leg whose start perch the eagle is within `START_HINT_REACH` of in free flight, or ''. */
  startNear = ''
  /** In free flight: metres to the nearest start perch; Infinity otherwise. */
  startDistance = Infinity
  /** Metres along the line from the start perch to the race train's head at the drop; NaN outside a race. */
  lead = NaN
  /** Best time saved for the current leg, seconds, or NaN; and whether the last finish set it. */
  best = NaN
  newBest = false
  /** The best run's ghost for the current leg, once loaded. */
  bestGhost: GhostTrack | null = null
  private readonly recorder = new GhostRecorder()
  private readonly ghostPose = newGhostPose()
  private legs: RacedLeg[] | null = null
  private spots: PerchSpot[] = []
  /** Real seconds into a fade, or -1 with none; the jump runs at its darkest. */
  private fading = -1
  private jumped = false
  /** `FrameContext.now` of the last frame a fade ran, ms. */
  private lastNow = 0
  private pending: { departure: number; unit: number } | null = null
  /** The open leg the map jump puts the eagle on, at the fade's darkest. */
  private jumping: RacedLeg | null = null
  /** Race flight as it was before the race, given back after. */
  private raceFlightBefore = false
  private holding = false
  /** The leg `bestGhost` belongs to. */
  private ghostLeg = ''
  private readonly tangent = new Vector3()
  private readonly gatePoint = new Vector3()
  private readonly forward = new Vector3()
  private readonly toGate = new Vector3()
  private readonly right = new Vector3()
  private events: EngineEvents | null = null
  private wasNear = false
  private featherIn = 0

  constructor(private readonly links: RaceLinks) {}

  async init(context: SystemContext): Promise<void> {
    this.events = context.events
  }

  /** Every raced leg, built once the trains exist. */
  get courses(): readonly RacedLeg[] {
    return this.legs ?? []
  }

  private build(fleet: TrainFleet): RacedLeg[] {
    const out: RacedLeg[] = []
    for (const leg of LEGS) {
      const course = raceCourse(leg, fleet.line, fleet.table)
      if (!course || !leg.race) continue
      const p = course.perch
      fleet.line.tangentAtChainage(leg.race.mastChainage, this.tangent)
      const l = Math.hypot(this.tangent.x, this.tangent.z) || 1
      const spot = this.links.poleTop(p.x, p.y, p.z, this.tangent.x / l, this.tangent.z / l)
      out.push({ leg, course, spot, perchArc: arcOfChainage(fleet.line, leg.race.mastChainage), open: false })
    }
    return out
  }

  /** Works out which legs are open from the saved best times, and the start perches the eagle may land on. */
  private reopen(): void {
    const legs = this.legs
    if (!legs) return
    const open = openLegs(legs.map((l) => l.course), (id) => this.links.saves.best(id), parOf)
    legs.forEach((l, i) => (l.open = open[i]!))
    const spots = legs.filter((l) => l.open).map((l) => l.spot)
    if (spots.length !== this.spots.length || spots.some((s, i) => s !== this.spots[i])) this.spots = spots
  }

  /** The leg after the current one, which Continue races, or null when there is none or it is not open yet. */
  get next(): RacedLeg | null {
    if (!this.current || !this.legs) return null
    const next = this.legs[nextLegIndex(this.legs.map((l) => l.course), this.current.course)]
    return next?.open ? next : null
  }

  /**
   * From the results of a finished leg: the next leg with the same race
   * train, which finishes its stop and leaves the next station. Behind a
   * fade the eagle stands on the next leg's start perch and gets ready.
   * Returns false when there is no next leg or the leg did not finish.
   */
  continueRace(): boolean {
    const fleet = this.links.fleet()
    const next = this.next
    const r = this.race
    if (!fleet || !next || !this.current || r.phase !== 'finished' || this.fading >= 0) return false
    const departure = laterDeparture(fleet.table, this.current.course.from, r.departure, next.course.from, 1)
    if (departure === null) return false
    const unit = r.unit
    this.toPerch(next)
    this.pending = { departure, unit }
    this.fading = 0
    this.jumped = false
    return true
  }

  /** In eagle free flight, or on a perch or the results, puts the eagle on open leg `id`'s start perch behind a fade. Returns false otherwise. */
  jumpTo(id: string): boolean {
    const leg = this.legs?.find((l) => l.course.id === id)
    const phase = this.race.phase
    if (!leg?.open || !this.links.eagle() || this.fading >= 0) return false
    if (phase !== 'off' && phase !== 'perch' && phase !== 'finished' && phase !== 'failed') return false
    this.leave()
    this.jumping = leg
    this.fading = 0
    this.jumped = false
    return true
  }

  /**
   * Gets ready on the start perch, or retries from any later phase with
   * the same race train: starts the fade; the jump runs at its darkest.
   * Returns false when there is nothing to get ready for.
   */
  ready(): boolean {
    const fleet = this.links.fleet()
    const current = this.current
    const phase = this.race.phase
    if (!fleet || !current || phase === 'off' || this.fading >= 0) return false
    if (phase === 'perch') {
      const next = nextDeparture(fleet.table, current.course.from, 1, fleet.time)
      if (!next) return false
      this.pending = { departure: next.time, unit: next.unit }
    } else this.pending = { departure: this.race.departure, unit: this.race.unit }
    this.fading = 0
    this.jumped = false
    return true
  }

  /** Ends the race and gives the world back: free flight. */
  leave(): void {
    const eagle = this.links.eagle()
    if (this.holding) {
      eagle?.pinAir(null)
      if (eagle) {
        eagle.trainPerches = true
        if (eagle.race !== this.raceFlightBefore) eagle.setRace(this.raceFlightBefore)
      }
      this.links.holdWeather(false)
      this.holding = false
    }
    this.fading = -1
    this.pending = null
    this.jumping = null
    this.race.leave()
    this.current = null
    this.lead = NaN
    this.links.ghost(null)
    this.links.finishGate(null)
    this.links.live.finishOn = false
  }

  update(frame: FrameContext): void {
    const live = this.links.live
    const fleet = this.links.fleet()
    const eagle = this.links.eagle()
    if (fleet && !this.legs) {
      this.legs = this.build(fleet)
      this.reopen()
    }
    if (eagle && eagle.startPerches !== this.spots) eagle.startPerches = this.spots
    live.stamina = eagle?.state.stamina ?? 1
    live.flow = eagle?.state.flow ?? 0
    this.fade(frame)
    live.active = this.holding
    this.markStarts(frame, eagle)
    this.markFinish(frame)
    if (!fleet) return
    const race = this.race
    if (!eagle) {
      if (race.phase !== 'off') this.leave()
      return
    }
    if (race.phase === 'off') {
      const on = this.legs?.find((l) => l.open && eagle.mode === 'ground' && eagle.spot === l.spot)
      if (on) this.toPerch(on)
      return
    }
    if (race.phase === 'perch') {
      // While Continue fades, the eagle is not on the next leg's perch yet.
      if (this.fading < 0 && eagle.spot !== this.current?.spot) this.leave()
      return
    }
    if (this.fading >= 0 && !this.jumped) return
    this.replay()
    if (race.phase === 'finished' || race.phase === 'failed') {
      this.catchUp(fleet, frame.dt)
      if (offCourse(this.current!.course, eagle.state.x, eagle.state.z) > LEG_RACE.leaveReach) this.leave()
      return
    }
    const s = eagle.state
    const at = eagle.spot
    const spot = at ? { x: at.x, y: at.y, z: at.z, roof: at.kind === 'roof' } : null
    const event = race.update(fleet.time, { x: s.x, y: s.y, z: s.z, landed: racerLanded(eagle.mode), spot })
    if (event === 'drop') {
      // The thermal clock starts at the drop, as the par bot flies it.
      eagle.pinAir(this.current!.leg.air)
      eagle.takeOff(this.current!.course.perch.heading)
    }
    if (event === 'drop') this.recorder.reset()
    if (race.phase === 'racing') {
      const f = eagle.frame
      this.recorder.record(race.time, f.x, f.y, f.z, f.yaw, f.roll, f.dive)
    }
    if (event === 'finish') {
      this.finished()
      this.events?.emit('raceFinished', { pan: this.panTo(frame, s.x, s.y, s.z) })
    }
    if (event === 'leave') this.leave()
    if (event) {
      this.lastEvent = event
      this.eventSerial++
    }
  }

  /** In free flight: glints over the open legs' start perches, and near one the hint's leg and now and then a feather sound. */
  private markStarts(frame: FrameContext, eagle: RaceEagle | null): void {
    const legs = this.legs
    const free = eagle !== null && legs !== null && this.race.phase === 'off'
    this.links.glints(free ? this.spots : NO_SPOTS)
    this.startNear = ''
    let nearest: RacedLeg | null = null
    let least = Infinity
    if (free) {
      const s = eagle.state
      for (const leg of legs) {
        if (!leg.open) continue
        const d = Math.hypot(leg.spot.x - s.x, leg.spot.y - s.y, leg.spot.z - s.z)
        if (d < least) {
          least = d
          nearest = leg
        }
      }
    }
    this.startDistance = least
    if (!nearest || least > START_HINT_REACH) {
      this.wasNear = false
      return
    }
    this.startNear = nearest.course.to
    this.featherIn -= frame.dt
    if (this.wasNear && this.featherIn > 0) return
    this.wasNear = true
    this.featherIn = FEATHER_AGAIN
    const spot = nearest.spot
    this.events?.emit('startPerchNear', { distance: least, pan: this.panTo(frame, spot.x, spot.y, spot.z) })
  }

  /** From getting ready until the race ends: the finish gate in the world, and where it lies in the view for the HUD's mark. */
  private markFinish(frame: FrameContext): void {
    const live = this.links.live
    const phase = this.race.phase
    const gate = this.current && (phase === 'ready' || phase === 'racing') ? this.current.course.gate : null
    this.links.finishGate(gate)
    live.finishOn = gate !== null
    if (!gate) return
    const camera = frame.camera
    const p = this.gatePoint.set(gate.x, gate.ground + gate.height / 2, gate.z)
    live.finishDistance = p.distanceTo(camera.position)
    camera.getWorldDirection(this.forward)
    live.finishAhead = this.forward.dot(this.toGate.copy(p).sub(camera.position)) > 0
    live.finishSide = this.panTo(frame, p.x, p.y, p.z) < 0 ? -1 : 1
    p.project(camera)
    live.finishX = (p.x + 1) / 2
    live.finishY = (1 - p.y) / 2
  }

  /** -1 left to 1 right of the view, for world point (x, y, z). */
  private panTo(frame: FrameContext, x: number, y: number, z: number): number {
    const eye = frame.camera.position
    this.right.setFromMatrixColumn(frame.camera.matrixWorld, 0)
    const toward = Math.hypot(x - eye.x, y - eye.y, z - eye.z) || 1
    return (this.right.x * (x - eye.x) + this.right.y * (y - eye.y) + this.right.z * (z - eye.z)) / toward
  }

  /** Shows the leg's card and reads its best time and ghost. */
  private toPerch(leg: RacedLeg): void {
    this.current = leg
    this.race.onPerch(leg.course)
    const id = leg.course.id
    this.best = this.links.saves.best(id)
    this.newBest = false
    if (this.bestGhost && this.ghostLeg === id) return
    this.bestGhost = null
    this.ghostLeg = id
    void this.links.ghosts().then((store) => store.load(`${id}/${BASE_CONDITION}`)).then((track) => {
      if (this.ghostLeg === id && !this.bestGhost) this.bestGhost = track
    })
  }

  /** The ghost at this race time, from the drop's moment of the best run on. */
  private replay(): void {
    const phase = this.race.phase
    const ghost = this.bestGhost
    const on = ghost !== null && phase === 'racing' && sampleGhost(ghost, this.race.time, this.ghostPose)
    this.links.ghost(on ? this.ghostPose : null)
  }

  /** Keeps a best time and its ghost. */
  private finished(): void {
    const course = this.current!.course
    this.newBest = this.links.saves.offer(course.id, this.race.finishTime)
    if (!this.newBest) return
    this.reopen()
    this.best = this.race.finishTime
    const track = this.recorder.track()
    if (!track) return
    this.bestGhost = track
    void this.links.ghosts().then((store) => store.save(`${course.id}/${BASE_CONDITION}`, track)).catch(() => {})
  }

  /** Runs the fade; at its darkest, the jump. */
  private fade(frame: FrameContext): void {
    const live = this.links.live
    if (this.fading < 0) {
      live.fade = 0
      this.lastNow = 0
      return
    }
    // Real time, so the fade ends even while paused.
    const step = Math.min(0.1, Math.max(0, (frame.now - (this.lastNow || frame.now)) / 1000))
    this.lastNow = frame.now
    this.fading += step
    if (!this.jumped && this.fading >= RACE_FADE.out) {
      this.jump()
      this.jumped = true
    }
    const t = this.fading
    live.fade = t < RACE_FADE.out ? t / RACE_FADE.out : Math.max(0, 1 - (t - RACE_FADE.out) / RACE_FADE.in)
    if (t >= RACE_FADE.out + RACE_FADE.in) {
      this.fading = -1
      live.fade = 0
    }
  }

  /**
   * Puts the train clock at the end of the leg's head start, so the race
   * train runs ahead on the line, and the eagle on its perch in the leg's
   * air; or, for the map, the eagle on a start perch.
   */
  private jump(): void {
    const fleet = this.links.fleet()
    const eagle = this.links.eagle()
    const jumping = this.jumping
    if (jumping) {
      this.jumping = null
      eagle?.standOn(jumping.spot, jumping.course.perch.heading)
      return
    }
    const current = this.current
    const pending = this.pending
    if (!fleet || !eagle || !current || !pending) return
    const course = current.course
    fleet.setTime(pending.departure + course.headStart)
    fleet.holding = false
    fleet.advance(0)
    const train = fleet.positions[pending.unit]
    const length = fleet.table.units[pending.unit]?.length ?? 0
    this.lead = train ? train.middle + (train.direction * length) / 2 - current.perchArc : NaN
    if (!this.holding) {
      this.raceFlightBefore = eagle.race
      this.links.holdWeather(true)
      this.holding = true
    }
    eagle.setRace(true)
    eagle.trainPerches = false
    eagle.standOn(current.spot, course.perch.heading)
    eagle.pinAir(current.leg.air)
    this.links.ghost(null)
    this.race.ready(pending.departure, pending.unit)
    this.newBest = false
    this.pending = null
  }

  /** After the finish, the race train runs on at `CATCH_UP` times speed until it stands at the finish. */
  private catchUp(fleet: TrainFleet, dt: number): void {
    const race = this.race
    const course = this.current?.course
    if (!course || race.phase !== 'finished' || dt <= 0) return
    const arrive = race.departure + course.trainRun
    let extra = Math.min(dt * (CATCH_UP - 1), arrive - fleet.time)
    while (extra > 0) {
      const step = Math.min(CATCH_UP_STEP, extra)
      fleet.advance(step)
      extra -= step
    }
  }

  dispose(): void {
    this.leave()
  }
}
