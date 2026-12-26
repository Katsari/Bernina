import { LifeSystem } from '../../systems/life'
import type { BindingInputs, SystemBinding } from '../binding'
import { state } from '../state'

export function lifeBinding(inputs: BindingInputs): SystemBinding<LifeSystem> {
  const { life: enabled, lifeAt } = inputs.options
  const life = new LifeSystem({ enabled, heldAt: lifeAt })
  return {
    system: life,
    writeState() {
      // The season, light and weather come from other bindings; life follows what they leave in `state`.
      life.setConditions({ season: state.season, dayTime: state.dayTime, weather: state.weather })
    },
    stats: () => life.stats(),
  }
}
