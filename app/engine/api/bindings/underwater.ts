import { UnderwaterSystem, type UnderwaterReadout } from '../../systems/underwater'
import type { FishFrame } from '../../systems/underwater/lake-life'
import type { SystemBinding } from '../binding'
import { state } from '../state'

declare global {
  interface Window {
    /** The water over the eye and the fish drawn round it, for scripted dives. */
    __water?: { state(): UnderwaterReadout | null; fish(): FishFrame | null }
  }
}

export function underwaterBinding(): SystemBinding {
  const underwater = new UnderwaterSystem()
  window.__water = { state: () => underwater.readout(), fish: () => underwater.fish() }
  return {
    system: underwater,
    writeState() {
      if (state.underwater !== underwater.diving) state.underwater = underwater.diving
    },
    stats: () => underwater.stats(),
    dispose() {
      delete window.__water
    },
  }
}
