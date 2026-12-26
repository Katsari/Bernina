import { BuildingsSystem } from '../../systems/buildings'
import type { BindingInputs, SystemBinding } from '../binding'
import { state } from '../state'
import { domLabelView } from '../label-view'

export function buildingsBinding(inputs: BindingInputs): SystemBinding {
  const buildings = new BuildingsSystem({ town: inputs.options.town, landmarks: inputs.options.landmarks, labelView: domLabelView })
  return {
    system: buildings,
    writeState() {
      buildings.labelsHidden = state.paused || state.photoMode || state.intro !== 'off' || state.underwater
    },
    stats: () => buildings.stats(),
  }
}
