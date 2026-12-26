import { standInCableModels } from '../../cablecars/stand-in-models'
import { padToken } from '../../flight/pad-map'
import type { CableCarsSystem } from '../../systems/cablecars'
import { CamerasSystem, RIDE_RANGE, type CamerasDebug } from '../../systems/cameras'
import type { FlightSystem } from '../../systems/flight'
import type { TrainsSystem } from '../../systems/trains'
import { standInInteriorModels } from '../../train/stand-in-models'
import { trainViewFrom } from '../../train/view'
import type { BindingInputs, SystemBinding } from '../binding'
import { state } from '../state'

/** The intro flight, for the HUD checks that wait on its phases. */
export interface IntroDebug {
  phase(): string
  /** Seconds into the flight. */
  time(): number
  start(): void
  play(): void
  skip(): void
}

declare global {
  interface Window {
    __cameras?: CamerasDebug
    __intro?: IntroDebug
  }
}

/** The cameras carry the flight and ride the trains and cable cars, so they are made from all three. */
export function camerasBinding(
  inputs: BindingInputs,
  flight: FlightSystem,
  trains: TrainsSystem,
  cables: CableCarsSystem,
  onLeaveDrive?: () => void,
  onLeaveEagle?: () => void,
): SystemBinding<CamerasSystem> {
  const { options, start } = inputs
  const cameras = new CamerasSystem({
    start: options.camera === 'drive' ? 'fly' : options.camera,
    look: options.look,
    startCar: options.camera === 'ride' && options.rideUnit !== null && options.rideCar !== null ? { unit: options.rideUnit, car: options.rideCar } : null,
    startCabin: options.camera === 'ride' ? options.cabin : null,
    flight: {
      get flight() {
        return flight.shared
      },
      park: (on) => flight.park(on),
    },
    trains,
    cables,
    interiors: standInInteriorModels,
    cabinModels: standInCableModels,
    intro: options.camera !== 'drive' && (start.intro === true || options.introAt !== null),
    follow: options.follow,
    introAt: options.introAt,
    driving: () => state.camera === 'drive',
  })
  const leaveOtherModes = (): void => {
    onLeaveDrive?.()
    onLeaveEagle?.()
  }
  const rawDebug = cameras.debug()
  const debug: CamerasDebug = {
    ...rawDebug,
    set: (name) => {
      leaveOtherModes()
      rawDebug.set(name)
    },
    cycle: () => {
      leaveOtherModes()
      rawDebug.cycle()
    },
    follow: () => {
      leaveOtherModes()
      rawDebug.follow()
    },
    ride: () => {
      leaveOtherModes()
      rawDebug.ride()
    },
    seat: (car) => {
      leaveOtherModes()
      rawDebug.seat(car)
    },
    cabin: (index) => {
      leaveOtherModes()
      rawDebug.cabin(index)
    },
  }
  window.__cameras = debug
  window.__intro = {
    phase: () => cameras.read().intro,
    time: () => cameras.introTime(),
    start: () => cameras.startIntro(null, () => true),
    play: () => cameras.playIntro(),
    skip: () => cameras.endIntro(),
  }
  return {
    system: cameras,
    command(command) {
      switch (command.name) {
        case 'cycle':
          leaveOtherModes()
          cameras.cycle()
          return true
        case 'follow':
          leaveOtherModes()
          cameras.follow()
          return true
        case 'ride':
          leaveOtherModes()
          cameras.ride()
          return true
        case 'sit':
          cameras.sit()
          return true
        case 'stand':
          cameras.stand()
          return true
        case 'camera':
          if (command.camera === 'drive') return false
          leaveOtherModes()
          if (command.camera === 'fly') flight.park(false)
          cameras.select(command.camera)
          return true
        case 'intro':
          if (command.on) cameras.startIntro(null, () => true)
          else cameras.endIntro()
          return true
        case 'introPlay':
          cameras.playIntro()
          return true
        default:
          return false
      }
    },
    writeState() {
      if (cameras.rideTooFar) {
        cameras.rideTooFar = false
        const follow = state.input === 'touch' ? 'Menu, Camera, Follow' : state.input === 'gamepad' ? padToken(state.padFamily, 'r1') : 'F'
        state.notice = `Fly within ${RIDE_RANGE} m of a train or cable car to ride it. ${follow} flies you beside a train.`
        state.noticeSerial++
      }
      const view = cameras.read()
      state.camera = view.mode
      state.following = view.following
      state.trainDistance = view.trainDistance
      state.cabinDistance = view.cabinDistance
      state.rideInRange = view.rideInRange
      state.rideWalking = view.walking
      state.rideSeated = view.seated
      state.rideChainage = view.rideChainage
      state.rideCable = view.rideCable
      state.intro = view.intro
      state.introTime = view.introTime
      state.brusioDistance = view.brusioDistance
      // The camera's speed, not the flyer's: on a train the flyer is carried along.
      if (view.mode !== 'fly' || view.following) state.speed = Math.round(view.speed * 3.6)
    },
    shot(next, view) {
      const shared = flight.shared
      const fleet = trains.fleet
      if (next.trainView !== null && shared && fleet) {
        const { position, target } = trainViewFrom(fleet, next.trainView, view.heightAt)
        const dx = target.x - position.x
        const dz = target.z - position.z
        shared.flyer.teleport(position.x, position.y, position.z, Math.atan2(-dx, -dz), Math.atan2(target.y - position.y, Math.hypot(dx, dz)))
        shared.holding = true
        shared.update(0, view.camera, performance.now())
      }
      // A fresh page already starts in its camera; entering it again would board another car. A shot boards whatever the distance, as the review views need.
      if (next.camera === 'drive') return
      if (next.camera === 'ride' && next.cabin !== null) debug.cabin(next.cabin)
      else if (cameras.read().mode !== next.camera) debug.set(next.camera)
      if (next.camera === 'fly') cameras.followAtOnce(next.follow)
      if (next.look) debug.look(next.look)
    },
    stats: () => cameras.stats(),
    dispose() {
      delete window.__cameras
      delete window.__intro
      state.camera = 'fly'
      state.intro = 'off'
    },
  }
}
