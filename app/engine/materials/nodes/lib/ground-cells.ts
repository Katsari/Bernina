/**
 * Painted ground without a visible repeat, and the TSL side of the rock and
 * meadow variant choice (`terrain/ground-variants.ts`).
 */
import { If, cos, dot, float, floor, fract, fwidth, int, length, max, min, mix, positionView, select, sin, smoothstep, step, vec2, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { VariantField } from '../../../terrain/ground-variants'
import type { PlaneGradient } from './brush'

/** Reads a painted texture at `uv` with screen derivatives `dx`, `dy`, as a ratio to its mean. */
export type PaintRead = (uv: Node<'vec2'>, dx: Node<'vec2'>, dy: Node<'vec2'>) => Node<'vec3'>

/** Share of a cell, from its border inward, over which the neighbour's lighter strokes can reach. */
const BORDER_BAND = 0.06
/** Metres from the eye where the band starts to narrow, and where it is gone and cells meet in a plain wavy line. */
const BORDER_NEAR = [150, 300] as const
/** How far a lightness difference between the two cells moves the border, in band shares. */
const BORDER_LIFT = 0.7

/** Two values 0 to 1 from an integer cell (Dave Hoskins' hash without sine, so it holds on every GPU). */
function hash2(cell: Node<'vec2'>): Node<'vec2'> {
  const p3 = fract(vec3(cell.x, cell.y, cell.x).mul(vec3(0.1031, 0.103, 0.0973))).toVar()
  p3.addAssign(dot(p3, p3.yzx.add(33.33)))
  return fract(p3.xx.add(p3.yz).mul(p3.zy))
}

function turn(v: Node<'vec2'>, c: Node<'float'>, s: Node<'float'>): Node<'vec2'> {
  return vec2(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)))
}

/**
 * A painted texture laid in cells one repeat across, each turned and
 * shifted at random, so no repeat lines up with the next. The cell borders
 * wave. Near a border the neighbouring cell's paint takes
 * over wherever it is the lighter of the two, so the cells meet in a sharp
 * broken edge, as one stroke laid over another, never a crossfade; both
 * cells make the same choice on the border, so it has no seam. Far off,
 * where a stroke is under a pixel, the cells meet without the second read.
 *
 * @param p Position on the plane, metres.
 * @param d Screen derivatives of `p`.
 * @param metres One repeat, metres.
 */
export function paintedCells(read: PaintRead, p: Node<'vec2'>, d: PlaneGradient, metres: Node<'float'>): Node<'vec3'> {
  const q = p.div(metres).toVar()
  const qx = d.dx.div(metres).toVar()
  const qy = d.dy.div(metres).toVar()
  // Two crossed waves bend the borders: arithmetic only, cheaper than a noise read in the busiest shader.
  const bend = vec2(sin(q.y.mul(1.7).add(sin(q.x.mul(0.9)).mul(1.3))), sin(q.x.mul(1.9).add(sin(q.y.mul(0.8)).mul(1.3)))).mul(0.16)
  const w = q.add(bend).toVar()
  const cell = floor(w).toVar()
  const f = fract(w).toVar()
  const edge = min(f, vec2(1).sub(f)).toVar()
  const alongX = step(edge.x, edge.y).toVar()
  const side = vec2(select(f.x.lessThan(0.5), float(-1), float(1)).mul(alongX), select(f.y.lessThan(0.5), float(-1), float(1)).mul(float(1).sub(alongX)))
  const neighbour = cell.add(side).toVar()
  const border = mix(edge.y, edge.x, alongX).toVar()

  const placed = (c: Node<'vec2'>) => {
    const h = hash2(c)
    const angle = h.x.mul(6.2832)
    const co = cos(angle)
    const si = sin(angle)
    return read(turn(q, co, si).add(h), turn(qx, co, si), turn(qy, co, si))
  }
  const own = placed(cell).toVar()
  const out = own.toVar()
  const band = float(1).sub(smoothstep(BORDER_NEAR[0], BORDER_NEAR[1], length(positionView))).mul(BORDER_BAND).toVar()
  If(border.lessThan(band), () => {
    const other = placed(neighbour).toVar()
    const lift = dot(other.sub(own), vec3(0.2126, 0.7152, 0.0722)).mul(BORDER_LIFT)
    const reach = float(1).sub(border.div(band)).mul(0.5).add(lift)
    out.assign(mix(own, other, smoothstep(0.47, 0.53, reach)))
  })
  return out
}

/** The landform inputs of `VariantField` as TSL nodes; see `GroundShape`. */
export interface GroundShapeNodes {
  south: Node<'float'>
  steep: Node<'float'>
  ridge: Node<'float'>
  dry: Node<'float'>
  broad: Node<'float'>
  fine: Node<'float'>
}

/** The chosen variant: its index (0, 1, 2) for the kit read and the three shares for colour, edged a pixel wide. */
export interface VariantChoice {
  index: Node<'int'>
  shares: Node<'vec3'>
}

/** `variantField` and `variantAt` in TSL, with shares softened only over the pixel the edge crosses, so far shapes keep crisp edges. */
export function chooseVariant(field: VariantField, s: GroundShapeNodes): VariantChoice {
  const value = s.south.mul(field.south)
    .add(s.steep.mul(field.steep))
    .add(s.ridge.mul(field.ridge))
    .add(s.dry.sub(0.3).mul(field.dry))
    .add(s.broad.sub(0.5).mul(field.broad))
    .add(s.fine.sub(0.5).mul(field.fine))
    .toVar()
  const soft = max(fwidth(value).mul(0.75), 0.004).min(0.08).toVar()
  const first = float(1).sub(smoothstep(soft.negate().add(field.low), soft.add(field.low), value))
  const third = smoothstep(soft.negate().add(field.high), soft.add(field.high), value)
  const index = select(value.lessThan(field.low), int(0), select(value.greaterThan(field.high), int(2), int(1)))
  return { index, shares: vec3(first, float(1).sub(first).sub(third).max(0), third).toVar() }
}
