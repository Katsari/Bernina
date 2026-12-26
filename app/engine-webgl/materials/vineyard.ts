/** The ground's twin of `vineyardAt` in `engine/foliage/south.ts`. */
import { VINEYARD_CENTRE, VINEYARD_FLAT, VINEYARD_REACH, VINEYARD_STEEP, VINEYARD_SUN, VINEYARD_TOP } from '../../engine/foliage/south'

const glslFloat = (v: number) => v.toFixed(4)

/** The ground shader leaves out forest floor, houses and water itself. */
export const VINEYARD_GLSL = /* glsl */ `
  float vineyardAt(vec3 w, float elevation, vec3 n) {
    float reach = 1.0 - smoothstep(${glslFloat(VINEYARD_REACH[0])}, ${glslFloat(VINEYARD_REACH[1])}, distance(w.xz, vec2(${glslFloat(VINEYARD_CENTRE.x)}, ${glslFloat(VINEYARD_CENTRE.z)})));
    if (reach <= 0.0) return 0.0;
    float level = length(n.xz);
    float sun = level > 1e-4 ? n.z / level : 0.0;
    return reach * (1.0 - smoothstep(${glslFloat(VINEYARD_TOP[0])}, ${glslFloat(VINEYARD_TOP[1])}, elevation))
      * (1.0 - smoothstep(${glslFloat(VINEYARD_FLAT - 0.015)}, ${glslFloat(VINEYARD_FLAT)}, n.y))
      * smoothstep(${glslFloat(VINEYARD_STEEP)}, ${glslFloat(VINEYARD_STEEP + 0.03)}, n.y)
      * smoothstep(${glslFloat(VINEYARD_SUN[0])}, ${glslFloat(VINEYARD_SUN[1])}, sun);
  }
`
