/** The ground the main roads cover, verges included, as the street cover raster, for foliage, banks and props to keep off. */
import { StreetCover } from '../buildings/streets'
import type { RoadNetwork } from './network'

/** Metres past each shoulder that still counts as road. */
const VERGE = 0.5

export function roadCover(network: RoadNetwork): StreetCover {
  const stretches = network.pieces.map((p) => {
    const centre = new Float32Array(p.n * 2)
    const half = new Float32Array(p.n)
    for (let i = 0; i < p.n; i++) {
      centre[i * 2] = p.x[i]!
      centre[i * 2 + 1] = p.z[i]!
      half[i] = p.half[i]! + p.shoulder[i]! + VERGE
    }
    return { centre, half }
  })
  return new StreetCover(stretches)
}
