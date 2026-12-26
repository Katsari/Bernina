import { ghostStore } from '../../bird/ghost-idb'
import { headStartOf, medalFor, nextMedalFor, parOf } from '../../bird/medals'
import { RaceSaves } from '../../bird/race-saves'
import type { KeyValueStore } from '../../../data/tips'
import type { BirdSystem } from '../../systems/bird'
import { poleTopSpot } from '../../systems/bird/perch-world'
import { RaceSystem } from '../../systems/race'
import type { TrainsSystem } from '../../systems/trains'
import type { WeatherSystem } from '../../systems/weather'
import type { SystemBinding } from '../binding'
import { emptyRace, raceLive, state, type RacePhaseName, type RaceReadout, type RaceStart } from '../state'

/** Shipped in every build, since the race review runs on the built site. */
export interface RaceDebug {
  state(): RaceReadout
  /** The raced legs: id, the start station, the start perch (feet, world metres) and its drop heading (radians), the gate's middle on the ground, the head start and the train's run, seconds. */
  courses(): { id: string; from: string; perch: { x: number; y: number; z: number; heading: number }; gate: { x: number; z: number; ground: number }; headStart: number; trainRun: number }[]
  ready(): boolean
  leave(): void
  /** The train clock the race train left at, its unit, and the train clock now. */
  train(): { departure: number; unit: number; clock: number }
  /** The par bot flies the current leg's line from its point `from` on, in the player's place, or stops. */
  autopilot(on: boolean, from?: number): void
  /** The current leg's safe line: world x, z and metres over the floor. */
  line(): { x: number; z: number; above: number }[]
  /** The fade over a jump, 0 clear to 1 dark. */
  fade(): number
  /** From the results: the next leg with the same train, as Continue; and the map's jump to open leg `id`. */
  continue(): boolean
  jump(id: string): boolean
}

declare global {
  interface Window {
    __race?: RaceDebug
  }
}

const RETRY_PHASES: readonly RacePhaseName[] = ['ready', 'racing', 'finished', 'failed']

function localStore(): KeyValueStore | null {
  try {
    return localStorage
  } catch {
    // Reading `localStorage` itself throws when site data is blocked.
    return null
  }
}

/** The race leg; it reads the flown eagle, moves the train clock and holds the weather still, so it is made with all three. */
export function raceBinding(bird: BirdSystem, trains: TrainsSystem, weather: WeatherSystem): SystemBinding<RaceSystem> {
  let held: { flowing: boolean; changing: boolean; live: boolean } | null = null
  const saves = new RaceSaves(localStore(), headStartOf)
  const race = new RaceSystem({
    fleet: () => trains.fleet,
    eagle: () => (bird.flyingEagle ? bird.play : null),
    poleTop: poleTopSpot,
    holdWeather: (on) => {
      if (on && !held) {
        const day = weather.readout()
        held = { flowing: day.flowing, changing: day.changing, live: day.liveOn }
        weather.setFlowing(false)
        weather.setChanging(false)
      } else if (!on && held) {
        weather.setChanging(held.changing)
        weather.setFlowing(held.flowing)
        if (held.live) weather.setLive(true)
        held = null
      }
    },
    live: raceLive,
    glints: (perches) => bird.setStartGlints(perches),
    finishGate: (gate) => bird.setFinishGate(gate),
    ghost: (pose) => bird.setGhost(pose),
    saves,
    ghosts: ghostStore,
  })

  const readout = (): RaceReadout => {
    const r = race.race
    const course = race.current?.course
    if (!course || r.phase === 'off') return { ...emptyRace(), startNear: race.startNear, startDistance: Math.round(race.startDistance / 10) * 10 }
    const par = parOf(course.id)
    const finished = r.phase === 'finished'
    const next = finished && par ? nextMedalFor(r.finishTime, par) : { medal: '' as const, margin: NaN }
    return {
      ...emptyRace(),
      phase: r.phase,
      from: course.from,
      to: course.to,
      lead: race.lead,
      time: r.phase === 'finished' ? r.finishTime : Math.max(0, r.time),
      split: r.split,
      trainArrived: r.trainArrived,
      end: r.end,
      gold: par?.gold ?? NaN,
      silver: par?.silver ?? NaN,
      bronze: r.trainFinish,
      best: race.best,
      bestMedal: par ? medalFor(race.best, par) : '',
      newBest: finished && race.newBest,
      medal: finished && par ? medalFor(r.finishTime, par) : '',
      nextMedal: next.medal,
      nextMargin: next.margin,
      next: finished ? (race.next?.course.to ?? '') : '',
    }
  }

  let startsKey = ''
  const raceStarts = (): RaceStart[] =>
    race.courses.map(({ course, open }) => {
      const par = parOf(course.id)
      const best = saves.best(course.id)
      return {
        id: course.id,
        x: course.perch.x,
        z: course.perch.z,
        from: course.from,
        to: course.to,
        open,
        medal: par ? medalFor(best, par) : '',
        best,
        bestAt: saves.bestAt(course.id),
        gold: par?.gold ?? NaN,
        silver: par?.silver ?? NaN,
        bronze: par?.bronze ?? NaN,
      }
    })

  window.__race = {
    state: readout,
    courses: () =>
      race.courses.map(({ course }) => ({ id: course.id, from: course.from, perch: { ...course.perch }, gate: { x: course.gate.x, z: course.gate.z, ground: course.gate.ground }, headStart: course.headStart, trainRun: course.trainRun })),
    ready: () => race.ready(),
    leave: () => race.leave(),
    train: () => ({ departure: race.race.departure, unit: race.race.unit, clock: trains.fleet?.time ?? NaN }),
    autopilot: (on, from = 0) => bird.play?.autopilot(on && race.current ? race.current.leg.line.slice(from) : null),
    line: () => race.current?.leg.line.map((p) => ({ ...p })) ?? [],
    fade: () => raceLive.fade,
    continue: () => race.continueRace(),
    jump: (id) => race.jumpTo(id),
  }

  return {
    system: race,
    command(command) {
      switch (command.name) {
        case 'raceReady':
          if (race.race.phase === 'perch') race.ready()
          return true
        case 'raceRetry':
          if (RETRY_PHASES.includes(race.race.phase)) race.ready()
          return true
        case 'raceLeave':
          race.leave()
          return true
        case 'raceContinue':
          race.continueRace()
          return true
        case 'raceJump':
          race.jumpTo(command.leg)
          return true
        default:
          return false
      }
    },
    writeState() {
      state.race = readout()
      // Rebuilt only when a leg opens or a best time changes, since the map and the journal watch the whole list.
      const starts = raceStarts()
      const key = starts.map((s) => `${s.id}:${s.open ? 1 : 0}:${s.best}`).join(',')
      if (key !== startsKey) {
        startsKey = key
        state.raceStarts = starts
      }
    },
    stats: () => ({ racePhase: race.race.phase, raceTime: Math.round(race.race.time * 10) / 10 }),
    dispose() {
      delete window.__race
      state.race = emptyRace()
      state.raceStarts = []
    },
  }
}
