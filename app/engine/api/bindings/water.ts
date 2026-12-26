import { WaterSystem } from '../../systems/water'
import type { SystemBinding } from '../binding'

export function waterBinding(): SystemBinding {
  const water = new WaterSystem()
  return {
    system: water,
    stats: () => water.stats(),
  }
}
