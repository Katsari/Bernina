import { TrackSystem } from '../../systems/track'
import type { SystemBinding } from '../binding'

export function trackBinding(): SystemBinding {
  const track = new TrackSystem()
  return {
    system: track,
    stats: () => track.stats(),
  }
}
