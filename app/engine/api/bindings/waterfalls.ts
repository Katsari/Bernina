import { WaterfallsSystem } from '../../systems/waterfalls'
import type { SystemBinding } from '../binding'

export function waterfallsBinding(): SystemBinding {
  const waterfalls = new WaterfallsSystem()
  return {
    system: waterfalls,
    stats: () => waterfalls.stats(),
  }
}
