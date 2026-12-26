import type { FoliageLevel } from '../../foliage/grass-map'
import { FoliageSystem } from '../../systems/foliage'
import type { BindingInputs, SystemBinding } from '../binding'
import { state } from '../state'

export function foliageBinding(inputs: BindingInputs): SystemBinding {
  const season = inputs.start.season ?? 'summer'
  const foliage = new FoliageSystem(season, inputs.fetchBytes, inputs.options.stones)
  state.season = season
  const levelNow = (): FoliageLevel => (state.ultra ? 'ultra' : state.quality)
  let level = levelNow()
  foliage.setQuality(level)
  state.foliageBands = foliage.bands()
  return {
    system: foliage,
    command(command) {
      if (command.name !== 'season') return false
      foliage.setSeason(command.season)
      state.season = command.season
      return true
    },
    writeState() {
      // The loop takes the quality command; the foliage follows the tier and level it leaves in `state`.
      if (levelNow() === level) return
      level = levelNow()
      foliage.setQuality(level)
      state.foliageBands = foliage.bands()
    },
    stats: () => ({ ...foliage.stats(), season: state.season }),
  }
}
