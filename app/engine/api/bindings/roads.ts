import { RoadsSystem } from '../../systems/roads'
import type { BindingInputs, SystemBinding } from '../binding'

/** What review scripts read of the roads through `window.__roads`. */
interface RoadsDebug {
  vehicles: RoadsSystem['vehicleSpots']
  bridges: RoadsSystem['bridgeSpots']
}

declare global {
  interface Window {
    __roads?: RoadsDebug
  }
}

export function roadsBinding(inputs: BindingInputs): SystemBinding<RoadsSystem> {
  const roads = new RoadsSystem(inputs.options.roads)
  window.__roads = { vehicles: () => roads.vehicleSpots(), bridges: () => roads.bridgeSpots() }
  return {
    system: roads,
    stats: () => roads.stats(),
    dispose: () => {
      delete window.__roads
    },
  }
}
