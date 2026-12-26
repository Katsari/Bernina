// On the Bernina line the pair reads as two parallel wires a hand's width apart, so
// that is drawn rather than a messenger above the contact wire.
import { BufferAttribute, BufferGeometry, Color, Vector3 } from 'three'
import { WIRE_SIDE, WIRE_TANGENT } from '../../materials/nodes/track-surfaces'
import { palette } from '../../palette'
import { MeshBuilder } from '../mesh-builder'
import { CONTACT_ABOVE_RAIL, CONTACT_HEIGHT } from '../../track/heights'
import { ARM_ABOVE_CONTACT, MAST_OFFSET, MAST_SPACING, POLE } from '../../track/masts'

export { ARM_ABOVE_CONTACT, CONTACT_ABOVE_RAIL, CONTACT_HEIGHT, MAST_OFFSET, MAST_SPACING }
export const WIRE_GAP = 0.32
/** Real lines stagger the wire so it does not wear one groove into the pantograph head. */
export const ZIGZAG = 0.2
/** Wire segment length, in metres. Short enough to follow the 70 m radius of the Brusio spiral. */
const STEP = 5

/** Right of increasing `s`: a straight line from mast to mast. */
export function zigzagAt(s: number, firstMast = MAST_OFFSET): number {
  const span = (s - firstMast) / MAST_SPACING
  const k = Math.floor(span)
  const f = span - k
  const here = k % 2 === 0 ? ZIGZAG : -ZIGZAG
  return here + (-here - here) * f
}

// Pole 2.45 m out along +x, as on the RhB masts in the reference photos. The clamps
// are drawn with the wires, since their side alternates from mast to mast.
export function mastBuilder(): MeshBuilder {
  const color = new Color(palette.catenaryMast)
  const mast = new MeshBuilder()
  const arm = CONTACT_HEIGHT + ARM_ABOVE_CONTACT
  const reach = -(ZIGZAG + WIRE_GAP / 2 + 0.2)
  const top = POLE.top
  mast.box(POLE.out - POLE.half, POLE.out + POLE.half, -0.5, top, -POLE.half, POLE.half, color, color)
  mast.box(reach, POLE.out - POLE.half, arm, arm + 0.1, -0.05, 0.05, color, color)
  // The stay: a bar in the x-y plane from the pole top to the arm near its
  // tip, built from its four long faces since it is not axis-aligned.
  const x0 = POLE.out - POLE.half
  const y0 = top - 0.1
  const x1 = reach + 0.6
  const y1 = arm + 0.1
  const h = 0.04
  const z = 0.035
  const nx = y0 - y1
  const ny = x1 - x0
  const nl = Math.hypot(nx, ny)
  mast.quad([x0, y0 + h, -z], [x1, y1 + h, -z], [x1, y1 + h, z], [x0, y0 + h, z], [-nx / nl, -ny / nl, 0], color)
  mast.quad([x0, y0 - h, -z], [x1, y1 - h, -z], [x1, y1 - h, z], [x0, y0 - h, z], [nx / nl, ny / nl, 0], color)
  mast.quad([x0, y0 - h, z], [x1, y1 - h, z], [x1, y1 + h, z], [x0, y0 + h, z], [0, 0, 1], color)
  mast.quad([x0, y0 - h, -z], [x1, y1 - h, -z], [x1, y1 + h, -z], [x0, y0 + h, -z], [0, 0, -1], color)
  return mast
}

export class WireBuilder {
  private readonly positions: number[] = []
  private readonly tangents: number[] = []
  private readonly sides: number[] = []
  private readonly indices: number[] = []

  segment(a: Vector3, b: Vector3): void {
    let tx = b.x - a.x
    let ty = b.y - a.y
    let tz = b.z - a.z
    const length = Math.hypot(tx, ty, tz) || 1
    tx /= length
    ty /= length
    tz /= length
    const base = this.positions.length / 3
    for (const p of [a, a, b, b]) {
      this.positions.push(p.x, p.y, p.z)
      this.tangents.push(tx, ty, tz)
    }
    this.sides.push(-1, 1, -1, 1)
    this.indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3)
  }

  get empty(): boolean {
    return this.positions.length === 0
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3))
    geometry.setAttribute(WIRE_TANGENT, new BufferAttribute(new Float32Array(this.tangents), 3))
    geometry.setAttribute(WIRE_SIDE, new BufferAttribute(new Float32Array(this.sides), 1))
    geometry.setIndex(this.indices)
    geometry.computeBoundingSphere()
    return geometry
  }
}

/** A segment is drawn only when `open` holds at both its ends. */
export function addCatenary(
  builder: WireBuilder,
  from: number,
  to: number,
  frame: (s: number, point: Vector3, right: Vector3) => void,
  open: (s: number) => boolean,
  firstMast = MAST_OFFSET,
): void {
  const point = new Vector3()
  const right = new Vector3()
  const inner = [new Vector3(), new Vector3()]
  const outer = [new Vector3(), new Vector3()]
  const place = (s: number, a: Vector3, b: Vector3) => {
    frame(s, point, right)
    const middle = zigzagAt(s, firstMast)
    const y = point.y + CONTACT_HEIGHT
    a.set(point.x + right.x * (middle - WIRE_GAP / 2), y, point.z + right.z * (middle - WIRE_GAP / 2))
    b.set(point.x + right.x * (middle + WIRE_GAP / 2), y, point.z + right.z * (middle + WIRE_GAP / 2))
  }
  // Samples on the same grid as the masts, so a wire corner lands on each mast.
  const first = firstMast + Math.ceil((from - firstMast) / STEP) * STEP
  let wasOpen = false
  let n = 0
  for (let s = first; s <= to; s += STEP, n++) {
    const now = n % 2
    place(s, inner[now]!, outer[now]!)
    const isOpen = open(s)
    if (isOpen && wasOpen) {
      builder.segment(inner[1 - now]!, inner[now]!)
      builder.segment(outer[1 - now]!, outer[now]!)
    }
    wasOpen = isOpen
  }
  const a = new Vector3()
  const b = new Vector3()
  const up = new Vector3()
  for (let mast = firstMast + Math.ceil((from - firstMast) / MAST_SPACING) * MAST_SPACING; mast <= to; mast += MAST_SPACING) {
    if (!open(mast)) continue
    place(mast, a, b)
    builder.segment(a, b)
    builder.segment(a, up.copy(a).setY(a.y + ARM_ABOVE_CONTACT))
    builder.segment(b, up.copy(b).setY(b.y + ARM_ABOVE_CONTACT))
  }
}
