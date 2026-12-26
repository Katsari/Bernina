import { MissionsSystem, type MissionsDebug } from '../../systems/missions'
import type { LifeSystem } from '../../systems/life'
import type { TrainsSystem } from '../../systems/trains'
import { TrainFleet } from '../../train/fleet'
import type { BindingInputs, SystemBinding } from '../binding'
import { state } from '../state'

/** The animals as the missions script reads them. */
export interface AnimalsDebug {
  placed(): boolean
  ibex(): { x: number; y: number; z: number; mode: number }[]
  dog(): { x: number; y: number; z: number; barks: number }
  setDogClock(seconds: number): void
  restClock(station: 0 | 1): number
  /** The cow herds that carry bells. */
  wild(): { herds: { x: number; y: number; z: number }[] }
}

declare global {
  interface Window {
    __missions?: MissionsDebug
    __animals?: AnimalsDebug
  }
}

/**
 * The postcards, sightings and Journal. Staging a spot for the missions
 * script moves the world through the other systems' window hooks, as a
 * player's commands would.
 */
export function missionsBinding(inputs: BindingInputs, trains: TrainsSystem, life: LifeSystem): SystemBinding<MissionsSystem> {
  const missions = new MissionsSystem({
    trains,
    animals: () => life.animals,
    readFrame: inputs.readFrame,
    stage: {
      teleport: (x, y, z, heading, pitch) => {
        window.__flyer?.teleport(x, y, z, heading, pitch)
        window.__flyer?.hold()
      },
      trainTimeNear: (x, z) => {
        const fleet = trains.fleet
        if (!fleet) return
        window.__trains?.setTime(TrainFleet.timeNear(fleet.line, x, z))
        window.__trains?.hold(true)
      },
      camera: (name) => {
        if (name === 'drive') window.__drive?.enter()
        else window.__cameras?.set(name)
      },
      time: (dayTime) => window.__weather?.time(dayTime),
      weather: (weather) => window.__weather?.set(weather),
    },
  })
  window.__missions = missions.debugHooks()
  window.__animals = {
    placed: () => life.animals?.placed ?? false,
    ibex: () => life.animals?.ibex.list().map(({ x, y, z, mode }) => ({ x, y, z, mode })) ?? [],
    dog: () => {
      const animals = life.animals
      const p = animals?.dogPosition
      return { x: p?.x ?? 0, y: p?.y ?? 0, z: p?.z ?? 0, barks: animals?.barks ?? 0 }
    },
    setDogClock: (seconds) => life.animals?.setDogClock(seconds),
    restClock: (station) => life.animals?.restClock(station) ?? 0,
    wild: () => ({ herds: (life.animals?.wild.bellHerds ?? []).map(({ x, y, z }) => ({ x, y, z })) }),
  }
  const shown = missions.readout
  return {
    system: missions,
    command(command) {
      switch (command.name) {
        case 'photo':
          missions.request(null)
          return true
        case 'closePhoto':
          missions.closePhoto()
          return true
        case 'photoStar':
          missions.album.star(command.id, command.on).catch(() => {})
          return true
        case 'photoDelete':
          missions.album.remove(command.id).catch(() => {})
          return true
        default:
          return false
      }
    },
    shot() {
      missions.closePhoto()
    },
    writeState() {
      const now = missions.conditions
      now.camera = state.camera
      now.time = state.time
      now.weather = state.weather
      state.spotNear = shown.spotNear
      state.spotAligned = shown.spotAligned
      state.spotNeed = shown.spotNeed
      state.photoUrl = shown.photoUrl
      state.photoTitle = shown.photoTitle
      state.photoResult = shown.photoResult
      if (state.journal !== shown.journal) state.journal = shown.journal
      if (state.album !== shown.album) state.album = shown.album
      const notice = missions.takeNotice()
      if (notice) {
        state.notice = notice
        state.noticeSerial++
      }
    },
    dispose() {
      delete window.__missions
      delete window.__animals
      state.spotNear = ''
      state.spotAligned = false
      state.spotNeed = ''
      state.photoUrl = ''
    },
  }
}
