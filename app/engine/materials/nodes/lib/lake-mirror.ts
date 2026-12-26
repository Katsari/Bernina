/**
 * A lake tells the lake reflection pass (`render/passes/lake-reflection.ts`)
 * through the scene's `mirror` target where it mirrors the sky, so the pass
 * can put the mirrored scene in its place. Every other surface writes zero.
 *
 * The water is alpha blended and three.js blends every target alike, so the
 * target's alpha is the blend weight: alpha holds the share of the sky the
 * water mirrors (times its own opacity), and the colour channels arrive
 * multiplied by it. The pass divides them back out:
 * - r: how far a stroke inside a gust patch shifts the mirror, -1 to 1.
 * - g: the gust patch share, 0 calm to 1; rough water keeps more of its sky.
 * - b: the luminance of the sky the material mirrored, linear, before the
 *   share, so the pass can take that sky out before it puts the scene in.
 */
import type { Material, MRTNode, Node } from 'three/webgpu'
import { mrt, vec4 } from 'three/tsl'

export const MIRROR_TARGET = 'mirror'

/** What the scene pass writes into the mirror target for every surface but a lake. */
export const noMirror = (): Node<'vec4'> => vec4(0)

/** Marks `material` as a lake mirror; it keeps whatever else its own MRT writes. */
export function markLakeMirror(material: Material & { mrtNode: MRTNode | null }, dab: Node<'float'>, gust: Node<'float'>, skyLuminance: Node<'float'>, share: Node<'float'>): void {
  const mark = mrt({ [MIRROR_TARGET]: vec4(dab, gust, skyLuminance, share) })
  material.mrtNode = material.mrtNode ? material.mrtNode.merge(mark) : mark
}
