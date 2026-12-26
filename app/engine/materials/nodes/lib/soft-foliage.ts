/**
 * Tree crowns mark themselves in the scene's normal target (alpha 1), so the
 * render graph can cap their AO and soften them with distance. Bark marks
 * itself apart, so the paint keeps thin trunks whole.
 */
import { abs, dot, float, mrt, normalView, packNormalToRGB, positionView, select, smoothstep, vec4 } from 'three/tsl'
import type { MeshStandardNodeMaterial, Node } from 'three/webgpu'

/** What the alpha of the scene's normal target says about a pixel's surface. */
export const NORMAL_FLAG = {
  solid: 0,
  /** Drawn round the eye in front of the world (`near-layer.ts`), whose depth GTAO cannot read. */
  nearLayer: 0.5,
  /** A tree's bark: near the foliage value, so AO and the haze treat it almost as the crown, and apart from it for the paint. */
  bark: 0.85,
  foliage: 1,
} as const

/** 1 where the normal target's `flag` is bark, fading to 0 within a few hundredths, as a filtered read blends it with its neighbours. */
export function isBark(flag: Node<'float'>): Node<'float'> {
  return float(1).sub(smoothstep(0.03, 0.08, abs(flag.sub(NORMAL_FLAG.bark))))
}

/**
 * The scene's normal output with a `NORMAL_FLAG` in alpha. The normal is
 * turned to face the eye: GTAO reads one facing away as fully occluded, and
 * a material that sets its own normal skips three's back face flip, as a
 * lake seen from under the water does.
 */
export function sceneNormalOutput(flag: number | Node<'float'>): Node<'vec4'> {
  const facing = select(dot(normalView, positionView).greaterThan(0), normalView.negate(), normalView)
  return vec4(packNormalToRGB(facing), flag)
}

/** Marks `material` as foliage in the scene's normal target, or with `flag` (a `NORMAL_FLAG` value per fragment). */
export function markFoliage(material: MeshStandardNodeMaterial, flag: number | Node<'float'> = NORMAL_FLAG.foliage): void {
  material.mrtNode = mrt({ normal: sceneNormalOutput(flag) })
}
