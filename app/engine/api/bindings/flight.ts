import { flightPreset, START_PRESET, type FlightPreset } from '../../flight'
import { INTRO_PRESET } from '../../systems/cameras'
import { FlightSystem, startFocus } from '../../systems/flight'
import type { BindingInputs, SystemBinding } from '../binding'
import { state } from '../state'
import { WORLD } from '../../geo'

/** The pose or preset the flight starts at: the URL's, else the Brusio spiral when the intro flies there first. */
function startPreset(inputs: BindingInputs): string | FlightPreset {
  const wantsIntro = inputs.start.intro === true || inputs.options.introAt !== null
  return inputs.options.pose ?? inputs.options.preset ?? (wantsIntro ? INTRO_PRESET : START_PRESET)
}

/** Where the world loads first: round the flight's start. */
export function flightFocus(inputs: BindingInputs): { x: number; z: number } {
  return startFocus(startPreset(inputs))
}

export function flightBinding(inputs: BindingInputs): SystemBinding<FlightSystem> {
  const flight = new FlightSystem(startPreset(inputs), inputs.start.mouseCapture === true, inputs.options.shot)
  return {
    system: flight,
    command(command) {
      switch (command.name) {
        case 'flyTo':
          flight.jumpTo(command.x, command.z)
          return true
        case 'throttle':
          state.throttle = Math.round(flight.setThrottle(command.value) * 100) / 100
          return true
        case 'preset':
          flight.goToPreset(command.index)
          return true
        case 'mouseCapture':
          flight.setMouseCapture(command.on)
          return true
        default:
          return false
      }
    },
    shot(next) {
      flight.place(next.pose ?? flightPreset(next.preset ?? START_PRESET))
    },
    writeState() {
      const view = flight.readout()
      state.altitude = view.altitude
      state.altitudeAboveGround = view.altitudeAboveGround
      state.speed = view.speed
      state.throttle = view.throttle
      state.heading = view.heading
      state.pitch = view.pitch
      state.bank = view.bank
      state.turningBack = view.turningBack
      state.nearestStation = view.station.name
      state.nearestStationDistance = Number.isFinite(view.station.distance) ? Math.round(view.station.distance) : Infinity
      state.stationBearing = Math.round(view.station.bearing)
      state.nearestStationElevation = Number.isFinite(view.station.y) ? Math.round(view.station.y + WORLD.elevationOffset) : NaN
    },
  }
}
