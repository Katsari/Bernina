import { Vector3 } from 'three/webgpu'
import { flightPreset, START_PRESET } from '../../flight'
import { TrainsSystem, type TrainStart } from '../../systems/trains'
import { createLetteringTexture } from '../../systems/trains/lettering-canvas'
import { TrainFleet, type TrainEvent } from '../../train/fleet'
import { MAX_CARS } from '../../train/layout'
import { standInTrainModels } from '../../train/stand-in-models'
import type { ServiceSeason } from '../../train/timetable'
import type { BindingInputs, SystemBinding } from '../binding'
import { MAP_TRAINS, mapLive } from '../state'

/** Shipped in every build, since the browser tests run on the built site. */
export interface TrainsDebug {
  time(): number
  /** Sets the clock and places every car there at once. */
  setTime(seconds: number): void
  /** Runs the clock on by `seconds` in quarter-second steps, held or not. */
  advance(seconds: number): void
  hold(on: boolean): void
  state(): {
    time: number
    trains: { middle: number; direction: number; speed: number; stoppedAt: string; active: boolean; x: number; y: number; z: number }[]
  }
  events(): TrainEvent[]
  season(season: ServiceSeason): void
  /** The middle of car `car` of train `train`, world metres; null past the train's last car. */
  car(train: number, car: number): { x: number; y: number; z: number } | null
}

declare global {
  interface Window {
    __trains?: TrainsDebug
  }
}

/** Where the train clock starts: `?trainTime=`, else the train the flight preset places, else one in view. The intro sets its own. */
function trainStart(inputs: BindingInputs): TrainStart {
  const { options } = inputs
  if (options.trainTime !== null) return { time: options.trainTime }
  const placed = flightPreset(options.preset ?? START_PRESET).train
  return placed ? { arc: placed.arc, direction: placed.direction } : { inView: true }
}

export function trainsBinding(inputs: BindingInputs): SystemBinding<TrainsSystem> {
  const trains = new TrainsSystem({
    start: trainStart(inputs),
    season: inputs.start.season ?? 'summer',
    models: standInTrainModels,
    lettering: createLetteringTexture,
  })
  window.__trains = {
    time: () => trains.fleet?.time ?? 0,
    setTime: (seconds) => {
      // The cars move at once, so a camera placed next reads where they are now.
      trains.fleet?.setTime(seconds)
      trains.fleet?.advance(0)
    },
    advance: (seconds) => {
      const fleet = trains.fleet
      if (!fleet) return
      const holding = fleet.holding
      fleet.holding = false
      for (let run = 0; run < seconds; run += 0.25) fleet.advance(Math.min(0.25, seconds - run))
      fleet.holding = holding
    },
    hold: (on) => {
      if (trains.fleet) trains.fleet.holding = on
    },
    state: () => {
      const fleet = trains.fleet
      if (!fleet) return { time: 0, trains: [] }
      const c = fleet.carCentres
      return {
        time: fleet.time,
        trains: fleet.positions.map((p, t) => ({ ...p, x: c[(t * MAX_CARS + 1) * 3]!, y: c[(t * MAX_CARS + 1) * 3 + 1]!, z: c[(t * MAX_CARS + 1) * 3 + 2]! })),
      }
    },
    events: () => [...(trains.fleet?.log ?? [])],
    season: (season) => trains.setSeason(season),
    car: (train, car) => {
      const fleet = trains.fleet
      if (!fleet || car < 0 || car >= (fleet.cars[train]?.length ?? 0)) return null
      const c = fleet.carCentres
      const k = (train * MAX_CARS + car) * 3
      return { x: c[k]!, y: c[k + 1]!, z: c[k + 2]! }
    },
  }
  return {
    system: trains,
    command(command) {
      // The season is the foliage's command too, so it is followed here and passed on.
      if (command.name === 'season') trains.setSeason(command.season)
      return false
    },
    writeState() {
      const fleet = trains.fleet
      if (!fleet) return
      const c = fleet.carCentres
      let n = 0
      for (let t = 0; t < fleet.positions.length && n < MAP_TRAINS; t++) {
        const pos = fleet.positions[t]!
        if (!pos.active) continue
        const cars = fleet.cars[t]!.length
        const o = t * MAX_CARS * 3
        // The first car leads when the consist faces the way it runs.
        const way = pos.facing * pos.direction
        const dx = (c[o]! - c[o + (cars - 1) * 3]!) * way
        const dz = (c[o + 2]! - c[o + (cars - 1) * 3 + 2]!) * way
        const length = Math.hypot(dx, dz) || 1
        mapLive.trains[n * 4] = c[o + 3]!
        mapLive.trains[n * 4 + 1] = c[o + 5]!
        mapLive.trains[n * 4 + 2] = dx / length
        mapLive.trains[n * 4 + 3] = dz / length
        n++
      }
      mapLive.trainCount = n
    },
    shot(next, view) {
      const fleet = trains.fleet
      if (!fleet) return
      const placed = next.pose ? undefined : flightPreset(next.preset ?? START_PRESET).train
      const camera = view.camera
      const look = new Vector3(0, 0, -1).applyQuaternion(camera.quaternion).multiplyScalar(1000).add(camera.position)
      fleet.setTime(next.trainTime ?? (placed ? TrainFleet.timeOnArc(fleet.line, placed.arc, placed.direction) : TrainFleet.timeInView(fleet.line, camera.position, look, view.heightAt)))
      fleet.advance(0)
      fleet.holding = true
    },
    stats: () => trains.stats(),
    dispose() {
      delete window.__trains
      mapLive.trainCount = 0
    },
  }
}
