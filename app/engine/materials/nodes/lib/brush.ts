/**
 * Brush strokes fixed to the world: the kit's brush marks, stamped into a
 * seamless tile (`public/textures/painterly/brush.webp`, made by
 * `scripts/painterly/pack-kit.py`): red holds long strokes laid along its x,
 * green round dabs, both grey where no stroke lies. Fixed to the surface,
 * so they stay put as the camera moves.
 *
 * Rotating world coordinates by an angle that changes across a surface would
 * swirl the pattern far from the origin, so the stroke direction is snapped
 * to `ANGLE_STEPS` fixed angles and the two nearest are blended.
 */
import { If, abs, atan, cos, float, floor, fract, max, mix, normalize, sin, smoothstep, texture, vec2, vec3 } from 'three/tsl'
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, type Node } from 'three/webgpu'
import type { FrameUniforms } from '../../../lighting/frame-uniforms'
import { SURFACES_LOOK } from '../../../painterly/look/surfaces'
import { lookNumbers } from './look-uniforms'

type Float = Node<'float'>
type Vec2 = Node<'vec2'>
type Vec3 = Node<'vec3'>

const LOOK = lookNumbers(SURFACES_LOOK.brush)
/** Fixed stroke angles over half a turn. */
const ANGLE_STEPS = 8
export const BRUSH_FILE = '/textures/painterly/brush.webp'
const BRUSH_SIZE = 512
/** Strokes along the tile's length and across its height, and dabs across it, as the pack script stamps them. */
const STROKES_ALONG = 3.2
const STROKES_ACROSS = 12.8
const DABS_ACROSS = 9.5

/**
 * The brush tile every world-fixed brush reads, `BRUSH_FILE` decoded. The
 * terrain system fills it when it starts and frees it when it ends; until
 * then it is grey, no stroke.
 */
export const brushTile = new DataTexture(new Uint8Array(BRUSH_SIZE * BRUSH_SIZE * 4).fill(128), BRUSH_SIZE, BRUSH_SIZE)
brushTile.wrapS = RepeatWrapping
brushTile.wrapT = RepeatWrapping
brushTile.minFilter = LinearMipmapLinearFilter
brushTile.magFilter = LinearFilter
brushTile.generateMipmaps = true
brushTile.anisotropy = 4
brushTile.needsUpdate = true

/** Screen-space derivatives of a plane position, for reads inside a branch, where the GPU cannot take them. */
export interface PlaneGradient {
  dx: Vec2
  dy: Vec2
}

/** Screen-space derivatives of a world position, taken before any branch. */
export interface WorldGradient {
  dx: Vec3
  dy: Vec3
}

/** One stroke field at a fixed angle `k` steps round, -1 to 1: long strokes `length` by `width` metres, or round dabs `width` across. */
function strokesAt(p: Vec2, k: Float, width: Float, length: Float, dabs = false, gradient?: PlaneGradient): Float {
  const angle = k.mul(Math.PI / ANGLE_STEPS)
  const along = vec2(cos(angle), sin(angle))
  const tile = (q: Vec2): Vec2 => {
    const a = q.x.mul(along.x).add(q.y.mul(along.y))
    const b = q.y.mul(along.x).sub(q.x.mul(along.y))
    return dabs ? vec2(a, b).div(width.mul(DABS_ACROSS)) : vec2(a.div(length.mul(STROKES_ALONG)), b.div(width.mul(STROKES_ACROSS)))
  }
  const read = texture(brushTile, tile(p).add(k.mul(0.371)))
  const texel = gradient ? read.grad(tile(gradient.dx), tile(gradient.dy)) : read
  return (dabs ? texel.g : texel.r).sub(0.5).mul(2)
}

/**
 * Strokes on a plane, -1 to 1: `width` and `length` metres, laid along
 * `direction` (a 2D vector in the plane's coordinates, any length).
 */
export function strokes(p: Vec2, direction: Vec2, width: Float, length: Float, gradient?: PlaneGradient): Float {
  // Strokes have no head or tail, so half a turn covers every direction.
  const turn = atan(direction.y, direction.x).div(Math.PI / ANGLE_STEPS)
  const step = fract(turn.div(ANGLE_STEPS)).mul(ANGLE_STEPS)
  const k = floor(step)
  return mix(strokesAt(p, k, width, length, false, gradient), strokesAt(p, k.add(1).mod(ANGLE_STEPS), width, length, false, gradient), smoothstep(0, 1, step.sub(k)))
}

export interface BrushMark {
  /** Share to lighten (above 0) or darken (below 0) the paint, within the look's `brush.colour`. */
  value: Float
  /** A world-space tilt to add to the normal, across the strokes. */
  tilt: Vec3
}

/** Strokes along a fixed direction `angle` radians from the plane's first axis: one read, for directions that never change. */
export function fixedStrokes(p: Vec2, angle: number, width: Float, length: Float, dabs = false, gradient?: PlaneGradient): Float {
  return strokesAt(p, float(angle / (Math.PI / ANGLE_STEPS)), width, length, dabs, gradient)
}

/**
 * The brush mask on ground, rock and walls (tri-planar): on slopes the
 * strokes run down the fall line, on steep faces they lie flat along the
 * rock's layers, and on flat ground they are short dabs.
 *
 * @param position World position, metres.
 * @param normal Unit world normal of the surface.
 * @param scale Size of the strokes over the look's, so a second, larger set can carry the brushwork into the distance.
 * @param gradient The position's screen derivatives, taken before any branch; given, the mark must be built inside a TSL `Fn` and may sit inside a branch.
 */
export function brushMark(_frame: FrameUniforms, position: Vec3, normal: Vec3, scale = 1, gradient?: WorldGradient): BrushMark {
  if (gradient) return brushMarkInBranch(position, normal, scale, gradient)
  const width = LOOK.strokeWidth.mul(scale)
  const length = LOOK.strokeLength.mul(scale)
  const slope = max(abs(normal.x), abs(normal.z))
  const downhill = normalize(normal.xz.add(vec2(1e-4, 0)))
  const fall = strokes(position.xz, downhill, width, length)
  // A steep face shows the strokes on its two vertical planes, flat along the layers.
  const faceX = fixedStrokes(vec2(position.z, position.y), 0, width, length)
  const faceZ = fixedStrokes(vec2(position.x, position.y), 0, width, length)
  const face = mix(faceZ, faceX, smoothstep(0.3, 0.7, abs(normal.x).div(max(abs(normal.x).add(abs(normal.z)), 1e-4))))
  const dab = fixedStrokes(position.xz, 0.3, width.mul(1.5), width, true)
  const steep = smoothstep(LOOK.cliffFrom, LOOK.cliffFrom.add(0.15), slope)
  const value = mix(mix(dab, fall, smoothstep(0.05, 0.25, slope)), face, steep)
  const across = vec3(downhill.y.negate(), 0, downhill.x)
  const tilt = mix(across.mul(fall), vec3(0, face, 0), steep).mul(LOOK.normal)
  return { value: value.mul(LOOK.colour), tilt }
}

/** `brushMark` built inside a TSL `Fn`, reading each stroke field only where it shows: the faces on steep ground, the dabs on flatter ground. */
function brushMarkInBranch(position: Vec3, normal: Vec3, scale: number, gradient: WorldGradient): BrushMark {
  const width = LOOK.strokeWidth.mul(scale).toVar()
  const length = LOOK.strokeLength.mul(scale).toVar()
  const slope = max(abs(normal.x), abs(normal.z)).toVar()
  const downhill = normalize(normal.xz.add(vec2(1e-4, 0))).toVar()
  const plane = (pick: (v: Vec3) => Vec2): PlaneGradient => ({ dx: pick(gradient.dx), dy: pick(gradient.dy) })
  const steep = smoothstep(LOOK.cliffFrom, LOOK.cliffFrom.add(0.15), slope).toVar()
  const sloped = smoothstep(0.05, 0.25, slope).toVar()
  const fall = float(0).toVar()
  const dab = float(0).toVar()
  const face = float(0).toVar()
  If(steep.lessThan(1), () => {
    fall.assign(strokes(position.xz, downhill, width, length, plane((v) => v.xz)))
    If(sloped.lessThan(1), () => {
      dab.assign(fixedStrokes(position.xz, 0.3, width.mul(1.5), width, true, plane((v) => v.xz)))
    })
  })
  // A steep face shows the strokes on its two vertical planes, flat along the layers.
  If(steep.greaterThan(0), () => {
    const faceX = fixedStrokes(vec2(position.z, position.y), 0, width, length, false, plane((v) => vec2(v.z, v.y)))
    const faceZ = fixedStrokes(vec2(position.x, position.y), 0, width, length, false, plane((v) => vec2(v.x, v.y)))
    face.assign(mix(faceZ, faceX, smoothstep(0.3, 0.7, abs(normal.x).div(max(abs(normal.x).add(abs(normal.z)), 1e-4)))))
  })
  const value = mix(mix(dab, fall, sloped), face, steep)
  const across = vec3(downhill.y.negate(), 0, downhill.x)
  const tilt = mix(across.mul(fall), vec3(0, face, 0), steep).mul(LOOK.normal)
  return { value: value.mul(LOOK.colour), tilt }
}
