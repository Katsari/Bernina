import type { FoliageLevel } from '../../foliage/grass-map'
import { TerrainSystem } from '../../systems/terrain'
import type { BindingInputs, SystemBinding } from '../binding'
import { state } from '../state'

export function terrainBinding(inputs: BindingInputs): SystemBinding {
  const terrain = new TerrainSystem(inputs.fetchBytes, { detail: inputs.options.detail })
  // The canopy shell starts where the foliage level's far trees end.
  const levelNow = (): FoliageLevel => (state.ultra ? 'ultra' : state.quality)
  let level = levelNow()
  terrain.setShellLevel(level)
  return {
    system: terrain,
    writeState() {
      state.chunksInView = terrain.chunksInView
      if (levelNow() === level) return
      level = levelNow()
      terrain.setShellLevel(level)
    },
    stats: () => terrain.stats(),
  }
}
