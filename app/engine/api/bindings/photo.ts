import type { FlightSystem } from '../../systems/flight'
import type { MissionsSystem } from '../../systems/missions'
import { PhotoSystem, type PhotoDebug } from '../../systems/photo'
import type { BindingInputs, SystemBinding } from '../binding'
import { state } from '../state'

declare global {
  interface Window {
    __photo?: PhotoDebug
  }
}

/** Photo mode frames the shot; the missions take it and keep it in the Journal. */
export function photoBinding(inputs: BindingInputs, flight: FlightSystem, missions: MissionsSystem): SystemBinding<PhotoSystem> {
  const photo = new PhotoSystem(
    {
      hooks: {
        shoot: (finishing) => missions.request(finishing),
        closePhoto: () => missions.closePhoto(),
        photoShown: () => missions.readout.photoUrl !== '',
      },
      pad: () => flight.shared?.controls ?? null,
      fetchBytes: inputs.fetchBytes,
      sceneDepth: inputs.sceneDepth,
    },
    { frame: state.photoFrame, filter: state.photoFilter },
  )
  missions.placeInView = () => photo.placeInView()
  window.__photo = photo.debugHooks()
  function show(): void {
    const view = photo.readout
    state.photoMode = view.active
    state.photoFrame = view.frame
    state.photoFilter = view.filter
    state.photoIntensity = view.intensity
    state.photoFov = view.fov
    state.photoPlace = view.place
    state.photoView = view.view
    state.photoAperture = view.aperture
    state.photoFocus = view.focus
  }
  show()
  return {
    system: photo,
    command(command) {
      switch (command.name) {
        case 'photoMode':
          if (command.on) {
            // A plain photo still open is closed, so its result does not cover the view.
            missions.closePhoto()
            photo.enter(state.camera)
          } else photo.exit()
          show()
          return true
        case 'photoLook':
          photo.set(command)
          show()
          return true
        case 'photo':
          if (!photo.active) return false
          photo.shoot()
          return true
        default:
          return false
      }
    },
    shot() {
      photo.exit()
      show()
    },
    writeState: show,
    holdsWorld: () => photo.active,
    dispose() {
      delete window.__photo
      state.photoMode = false
    },
  }
}
