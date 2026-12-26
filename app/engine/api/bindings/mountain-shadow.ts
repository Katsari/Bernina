import { MountainShadowSystem } from '../../systems/mountain-shadow'
import { WorkerShadowSource } from '../../terrain/shadow-worker-source'
import type { SystemBinding } from '../binding'

export function mountainShadowBinding(): SystemBinding {
  const shadows = new MountainShadowSystem(() => new WorkerShadowSource())
  return {
    system: shadows,
    stats() {
      const out = shadows.readout()
      return { mountainShadowBakes: out.bakes, mountainShadowBakeMs: Math.round(out.lastBakeMs) }
    },
  }
}
