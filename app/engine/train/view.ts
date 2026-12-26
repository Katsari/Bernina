import { Vector3 } from 'three'
import type { TrainsView } from './pose'

/**
 * A view of the first train's middle car from `distance` metres, lifted and
 * turned to where the sight line keeps the most clearance over the ground.
 */
export function trainViewFrom(trains: TrainsView, distance: number, groundAt: (x: number, z: number) => number): { position: Vector3; target: Vector3 } {
  const c = trains.carCentres
  const target = new Vector3(c[3]!, c[4]! + 2, c[5]!)
  const candidate = new Vector3()
  const best = new Vector3()
  let bestClearance = -Infinity
  for (let h = 0; h < 16; h++) {
    const angle = (h / 16) * Math.PI * 2
    candidate.set(target.x + Math.cos(angle) * distance * 0.8, target.y + distance * 0.6, target.z + Math.sin(angle) * distance * 0.8)
    let clearance = Infinity
    // The last tenth is left out: the sight line meets the train there.
    for (let k = 1; k < 36; k++) {
      const f = k / 40
      const x = candidate.x + (target.x - candidate.x) * f
      const z = candidate.z + (target.z - candidate.z) * f
      clearance = Math.min(clearance, candidate.y + (target.y - candidate.y) * f - groundAt(x, z))
    }
    if (clearance > bestClearance) {
      bestClearance = clearance
      best.copy(candidate)
    }
  }
  return { position: best, target }
}
