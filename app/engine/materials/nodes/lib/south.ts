/**
 * How far south along the line a point lies, for the palette's warming: 0
 * in the Engadin, 1 from Poschiavo down to Tirano, where the greys and greens
 * turn to warm ochres and terracotta.
 */
import { smoothstep } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { toWorld } from '../../../geo'
import { SURFACES_LOOK } from '../../../painterly/look/surfaces'

const LOOK = SURFACES_LOOK.south
/** The line runs near this meridian, degrees east; only the world z of a latitude matters here. */
const LINE_LONGITUDE = 10.05

/** 0 north of `warmFromLat` to 1 south of `warmFullLat`, by world z (north is -z). */
export function southShare(position: Node<'vec3'>): Node<'float'> {
  const from = toWorld(LOOK.warmFromLat, LINE_LONGITUDE).z
  const full = toWorld(LOOK.warmFullLat, LINE_LONGITUDE).z
  return smoothstep(from, full, position.z)
}
