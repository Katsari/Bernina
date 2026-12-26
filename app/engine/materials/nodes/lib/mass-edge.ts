/**
 * The paint of a foliage mass (`PlantMesh.mass`): small oriented dabs fixed
 * to the mass's own surface normals. Where the mass turns away from the
 * viewer its surface is kept only under dabs, so its outline breaks into
 * stroke-shaped bites that let the sky through; inside, the dabs vary its
 * value, so a mass reads as a cluster of smaller leaf strokes. Being fixed
 * to the mass, both hold still from frame to frame and change only with
 * the view.
 */
import { Fn, If, abs, cos, dot, float, floor, fract, length, max, mix, normalize, pow, sin, smoothstep, vec2, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'

type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

/** Dabs across one face of the unit cube round a mass: fine natural leaf/needle sprigs on the outline and inside. */
const EDGE_CELLS = 7.5
const TONE_CELLS = 11.0

function hash(n: Float): Float {
  return fract(sin(n.mul(12.9898).add(4.1414)).mul(43758.5453))
}

/**
 * One grid of dabs over `p`, 0 to 1: each cell holds a stroke longer than
 * wide. Its angle is random, or with `streak` toward `down` (radians in the
 * face's coordinates), with a longer, thinner stroke, as hanging needles are painted.
 */
function dabGrid(p: Vec2, cells: number, shift: number, seed: Float, down: number | null, streak: number): Float {
  const g = p.mul(cells).add(shift)
  const cell = floor(g)
  const n = cell.x.mul(7).add(cell.y.mul(131)).add(seed.mul(977)).add(shift * 57 + cells * 3)
  const centre = vec2(hash(n), hash(n.add(1))).mul(0.5).add(0.25)
  const q = fract(g).sub(centre)
  const free = hash(n.add(2)).mul(Math.PI)
  const angle = down === null || streak === 0 ? free : mix(free, hash(n.add(2)).sub(0.5).mul(0.5).add(down), streak)
  const c = cos(angle)
  const s = sin(angle)
  const turned = vec2(q.x.mul(c).add(q.y.mul(s)), q.y.mul(c).sub(q.x.mul(s)))
  const size = vec2(0.54 + 0.28 * streak, 0.22 - 0.07 * streak)
  return float(1).sub(smoothstep(0.68, 1, length(turned.div(size))))
}

/** Multi-scale leaf and needle cover on the sphere of directions round a mass, seen through the cube's three faces. */
function dabs(d: Vec3, cells: number, seed: Float, streak: number): Float {
  const w = pow(abs(d), vec3(3))
  const weights = w.div(max(w.x.add(w.y).add(w.z), 1e-4))
  const face = (p: Vec2, down: number | null) =>
    max(
      max(dabGrid(p, cells, 0, seed, down, streak), dabGrid(p, cells, 0.5, seed, down, streak)),
      dabGrid(p, cells * 1.75, 0.27, seed.add(0.41), down, streak).mul(0.85),
    )
  // Up is the first coordinate of the y-z face and the second of the x-y face; the x-z face looks straight up.
  return face(d.yz, 0).mul(weights.x).add(face(d.xz, null).mul(weights.y)).add(face(d.xy, Math.PI / 2).mul(weights.z))
}

/**
 * Share of a mass kept at a fragment, 0 to 1, cut at one half.
 *
 * @param normal The mass's own surface normal at the fragment, world space, any length.
 * @param toEye Unit vector from the fragment to the viewer.
 * @param seed The mass's own pick, 0 to 1, so masses do not share a pattern.
 * @param bite How far in from the outline the strokes cut, as the cosine between the view and the
 *   mass's surface: 0 keeps the plain outline, 0.6 bites about a fifth of the radius deep.
 * @param streak 0 for strokes at any angle, 1 for long strokes hanging down, deeper on the
 *   underside, as a spruce's branchlets hang.
 */
export function massEdge(normal: Vec3, toEye: Vec3, seed: Float, bite: Float, streak: number): Float {
  return Fn(() => {
    // Read inside the branch below, so they must be variables, not shared expressions.
    const d = normalize(normal).toVar()
    const facing = abs(dot(d, toEye)).toVar()
    const reach = bite.mul(max(d.y.negate(), 0).mul(0.6 * streak).add(1)).toVar()
    const pick = float(seed).toVar()
    const kept = float(1).toVar()
    // Carve airy leaf/needle gaps deep into the outer canopy so trees never read as solid oval clumps.
    If(facing.lessThan(reach.mul(1.22).add(0.04)), () => {
      const band = reach.mul(float(1.18).sub(dabs(d, EDGE_CELLS, pick, streak)))
      kept.assign(smoothstep(-0.03, 0.03, facing.sub(band)))
    })
    return kept
  })()
}

/**
 * The value change of a mass's inner leaf dabs at a fragment, as a share
 * either side of 1: one grid of dabs lighter, a second grid offset half a
 * cell darker, so the change averages out to nothing over the mass and a
 * mass keeps the mean colour its far, baked view shows.
 *
 * @param strength Value range either side of 1; 0 skips the dabs.
 */
export function massTone(normal: Vec3, seed: Float, streak: number, strength: Float): Float {
  return Fn(() => {
    const d = normalize(normal).toVar()
    const pick = float(seed).add(0.37).toVar()
    const range = float(strength).toVar()
    const change = float(0).toVar()
    If(range.greaterThan(1e-3), () => {
      const w = pow(abs(d), vec3(3))
      const weights = w.div(max(w.x.add(w.y).add(w.z), 1e-4))
      const face = (p: Vec2, down: number | null) => dabGrid(p, TONE_CELLS, 0, pick, down, streak).sub(dabGrid(p, TONE_CELLS, 0.5, pick, down, streak))
      const dabbed = face(d.yz, 0).mul(weights.x).add(face(d.xz, null).mul(weights.y)).add(face(d.xy, Math.PI / 2).mul(weights.z))
      change.assign(dabbed.mul(range))
    })
    return change
  })()
}
