import type { BufferGeometry } from 'three'
import type { CableModelFactory, CableModelSet } from './models'
import { buildCabinInterior } from './stand-in-interior'
import { buildCabin, buildStatics } from './stand-in-meshes'

/** Procedural cable car models (`stand-in-meshes.ts`, `stand-in-interior.ts`). */
export const standInCableModels: CableModelFactory = (): CableModelSet => {
  const cabins = new Map<string, BufferGeometry>()
  const interiors = new Map<string, { solid: BufferGeometry; glass: BufferGeometry }>()
  return {
    statics: (plans, stations, ground) => buildStatics(plans, stations, ground),
    cabin(spec, side) {
      const key = `${spec.cabin.length}:${spec.cabin.width}:${spec.paint}:${side}`
      let cabin = cabins.get(key)
      if (!cabin) {
        cabin = buildCabin(spec, side)
        cabins.set(key, cabin)
      }
      return cabin
    },
    interior(spec, side, detail) {
      const key = `${spec.cabin.length}:${spec.cabin.width}:${spec.cabin.height}:${side}:${detail}`
      let interior = interiors.get(key)
      if (!interior) {
        interior = buildCabinInterior(spec.cabin, side, detail === 'outside')
        interiors.set(key, interior)
      }
      return interior
    },
    dispose() {
      for (const g of cabins.values()) g.dispose()
      for (const { solid, glass } of interiors.values()) {
        solid.dispose()
        glass.dispose()
      }
      cabins.clear()
      interiors.clear()
    },
  }
}
