/**
 * The painted meadow colour shared by the ground and the grass on it, so
 * near blades and far turf read as one colour field: the palette's meadow,
 * drier and warmer where `dry` rises and toward ochre in the south.
 */
import { clamp, mix } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { SURFACES_LOOK } from '../../../painterly/look/surfaces'
import { southShare } from './south'
import { lookColours, lookNumbers } from './look-uniforms'

const COLOURS = lookColours(SURFACES_LOOK.colours)
const SOUTH = lookNumbers(SURFACES_LOOK.south)

/**
 * Linear meadow colour at `position` (world metres).
 *
 * @param dry 0 lush to 1 dry turf, before the south's own dryness is added.
 */
export function paintedMeadow(position: Node<'vec3'>, dry: Node<'float'>): Node<'vec3'> {
  const south = southShare(position)
  const dryness = clamp(dry.add(south.mul(SOUTH.meadowDry)), 0, 1)
  return mix(mix(COLOURS.meadow, COLOURS.meadowDry, dryness), COLOURS.southOchre, south.mul(SOUTH.ochre))
}
