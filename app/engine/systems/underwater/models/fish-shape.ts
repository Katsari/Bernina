/**
 * Salmonid bodies built in code, one metre long, head toward +z, back toward
 * +y: a brown trout and an Arctic char. Proportions from photographs of
 * adults: body depth about a fifth of the length, the deepest point a third
 * of the way back, a slim tail stalk, and the adipose fin all salmonids carry.
 *
 * `uv` x runs from the snout (0) to the tip of the tail (1) on the body and
 * along each fin; on the body `uv` y goes round from the back (0) past the
 * belly (0.5), on a fin it is 1 at the leading edge.
 * `LAKE_LIFE_ATTRIBUTES.fishPart` tells the shader what it is colouring.
 */
import { BufferAttribute, BufferGeometry } from 'three'
import type { FishKind } from '../../../underwater/fish-schools'
import { FISH_PART, LAKE_LIFE_ATTRIBUTES } from '../../../materials/nodes/lake-life'

interface Build {
  position: number[]
  uv: number[]
  part: number[]
  index: number[]
}

/** Where the tail stalk ends and the tail fin begins, as a share of the length from the snout. */
const STALK = 0.8
const RING = 16

/** Half the depth of the body and half its width, at `t` from the snout. */
function section(kind: FishKind, t: number): { top: number; bottom: number; width: number; centre: number } {
  const u = Math.min(t / STALK, 1)
  // A blunt rounded snout, deepest at a third, narrowing to the stalk.
  const nose = Math.sqrt(Math.min(u / 0.1, 1))
  const deep = kind === 'trout' ? 0.112 : 0.1
  const swell = Math.sin(Math.PI * Math.min(u * 0.72 + 0.08, 1)) ** 0.9
  const stalk = kind === 'trout' ? 0.044 : 0.038
  const depth = Math.max(stalk, deep * swell) * nose
  const width = Math.max(stalk * 0.45, (kind === 'trout' ? 0.064 : 0.058) * swell) * nose
  return {
    top: depth * (u < 0.5 ? 0.92 : 0.98),
    bottom: depth * (u < 0.55 ? 1.05 : 0.95),
    width,
    // The snout sits a little under the midline, as the jaw does.
    centre: -0.012 * (1 - Math.min(u / 0.15, 1)),
  }
}

function zAt(t: number): number {
  return 0.5 - t
}

function addBody(b: Build, kind: FishKind): void {
  const rings: number[] = []
  const steps = [0, 0.012, 0.03, 0.055, 0.085, 0.12, 0.16, 0.2, 0.25, 0.3, 0.36, 0.42, 0.48, 0.54, 0.6, 0.66, 0.72, 0.77, STALK]
  // The snout tip: one vertex.
  const tip = section(kind, 0.004)
  b.position.push(0, tip.centre, zAt(0))
  b.uv.push(0, 0.35)
  b.part.push(FISH_PART.body)
  for (let s = 1; s < steps.length; s++) {
    const t = steps[s]!
    const { top, bottom, width, centre } = section(kind, t)
    rings.push(b.position.length / 3)
    for (let k = 0; k < RING; k++) {
      const a = (k / RING) * Math.PI * 2
      const c = Math.cos(a)
      const sn = Math.sin(a)
      // Slightly squared sides, as a salmonid's flank is flatter than an ellipse.
      const flat = Math.sign(sn) * Math.abs(sn) ** 0.8
      b.position.push(width * flat, centre + (c > 0 ? top : bottom) * c, zAt(t))
      b.uv.push(t, k / RING)
      b.part.push(FISH_PART.body)
    }
  }
  for (let k = 0; k < RING; k++) b.index.push(0, rings[0]! + ((k + 1) % RING), rings[0]! + k)
  for (let r = 0; r + 1 < rings.length; r++) {
    const a = rings[r]!
    const c = rings[r + 1]!
    for (let k = 0; k < RING; k++) {
      const k1 = (k + 1) % RING
      b.index.push(a + k, a + k1, c + k, c + k, a + k1, c + k1)
    }
  }
  // The stalk closes into the tail fin's root.
  const last = rings[rings.length - 1]!
  const end = b.position.length / 3
  const s = section(kind, STALK)
  b.position.push(0, s.centre, zAt(STALK + 0.01))
  b.uv.push(STALK, 0.25)
  b.part.push(FISH_PART.body)
  for (let k = 0; k < RING; k++) b.index.push(last + k, last + ((k + 1) % RING), end)
}

/**
 * A fin as a grid between a root line on the body and an outer edge, both as
 * (t, y, x) points; double-sided in the material. The first column is the
 * leading edge.
 */
function addFin(b: Build, root: [number, number, number][], edge: [number, number, number][], part: number, rows = 3): void {
  const cols = root.length
  const first = b.position.length / 3
  for (let r = 0; r <= rows; r++) {
    const f = r / rows
    for (let c = 0; c < cols; c++) {
      const [t0, y0, x0] = root[c]!
      const [t1, y1, x1] = edge[c]!
      const t = t0 + (t1 - t0) * f
      b.position.push(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, zAt(t))
      // The leading edge is the first column; the fin's outer rim reads as edge too.
      b.uv.push(t, Math.max(1 - c / Math.max(cols - 1, 1), f * f))
      b.part.push(part)
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c + 1 < cols; c++) {
      const a = first + r * cols + c
      const d = a + cols
      b.index.push(a, d, a + 1, a + 1, d, d + 1)
    }
  }
}

function addEye(b: Build, kind: FishKind, side: number): void {
  const t = kind === 'trout' ? 0.075 : 0.07
  const s = section(kind, t)
  const cx = s.width * 0.82 * side
  const cy = s.centre + s.top * 0.3
  const cz = zAt(t)
  const r = kind === 'trout' ? 0.017 : 0.018
  const first = b.position.length / 3
  // A shallow dome: centre, then a ring, bulging out of the head.
  b.position.push(cx + side * r * 0.45, cy, cz)
  b.uv.push(0, 0)
  b.part.push(FISH_PART.eye)
  const n = 10
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2
    b.position.push(cx - side * 0.002, cy + Math.cos(a) * r, cz + Math.sin(a) * r)
    b.uv.push(1, k / n)
    b.part.push(FISH_PART.eye)
  }
  for (let k = 0; k < n; k++) {
    const a = first + 1 + k
    const c = first + 1 + ((k + 1) % n)
    if (side > 0) b.index.push(first, a, c)
    else b.index.push(first, c, a)
  }
}

function addFins(b: Build, kind: FishKind): void {
  const s = (t: number) => section(kind, t)
  const top = (t: number) => s(t).centre + s(t).top * 0.96
  const bottom = (t: number) => s(t).centre - s(t).bottom * 0.96
  // Tail: the char's is deeply forked, the trout's only notched.
  const fork = kind === 'char' ? 0.9 : 0.965
  const lobe = kind === 'char' ? 0.125 : 0.115
  const root = top(STALK)
  addFin(
    b,
    [[STALK - 0.01, root * 0.9, 0], [STALK - 0.01, root * 0.3, 0], [STALK - 0.01, -root * 0.3, 0], [STALK - 0.01, -root * 0.9, 0]],
    [[1, lobe, 0], [fork + (1 - fork) * 0.4, lobe * 0.35, 0], [fork + (1 - fork) * 0.4, -lobe * 0.35, 0], [1, -lobe, 0]],
    FISH_PART.tail,
    4,
  )
  // The tail's middle column is pulled in to the fork.
  const tailFirst = b.position.length / 3 - 5 * 4
  for (let r = 0; r <= 4; r++) {
    for (const c of [1, 2]) {
      const v = tailFirst + r * 4 + c
      const f = r / 4
      const t = STALK - 0.01 + (fork - STALK + 0.01) * f
      b.position[v * 3 + 2] = zAt(t)
    }
  }
  // Dorsal fin: a rounded trapezium, tallest at the front.
  addFin(
    b,
    [[0.36, top(0.36), 0], [0.41, top(0.41), 0], [0.46, top(0.46), 0], [0.5, top(0.5), 0]],
    [[0.39, top(0.36) + 0.088, 0], [0.44, top(0.41) + 0.075, 0], [0.49, top(0.46) + 0.055, 0], [0.52, top(0.5) + 0.02, 0]],
    FISH_PART.fin,
  )
  // Adipose fin: a small fleshy flap on the back before the tail.
  addFin(b, [[0.69, top(0.69), 0], [0.71, top(0.71), 0], [0.73, top(0.73), 0]], [[0.7, top(0.69) + 0.02, 0], [0.72, top(0.71) + 0.026, 0], [0.745, top(0.73) + 0.008, 0]], FISH_PART.fin, 2)
  // Anal fin under the stalk.
  addFin(
    b,
    [[0.62, bottom(0.62), 0], [0.66, bottom(0.66), 0], [0.7, bottom(0.7), 0]],
    [[0.65, bottom(0.62) - 0.06, 0], [0.69, bottom(0.66) - 0.048, 0], [0.72, bottom(0.7) - 0.015, 0]],
    FISH_PART.lowerFin,
  )
  for (const side of [-1, 1]) {
    // Pelvic fins, angled down and out.
    const pw = s(0.5).width * 0.5 * side
    addFin(
      b,
      [[0.48, bottom(0.48) + 0.01, pw], [0.51, bottom(0.51) + 0.01, pw]],
      [[0.53, bottom(0.48) - 0.035, pw + 0.035 * side], [0.555, bottom(0.51) - 0.02, pw + 0.03 * side]],
      FISH_PART.lowerFin,
    )
    // Pectoral fins, low behind the gill cover, swept back and out.
    const cw = s(0.2).width * 0.85 * side
    const cy = s(0.2).centre - s(0.2).bottom * 0.55
    addFin(
      b,
      [[0.19, cy, cw], [0.215, cy - 0.01, cw * 0.95]],
      [[0.27, cy - 0.03, cw + 0.05 * side], [0.29, cy - 0.035, cw + 0.035 * side]],
      FISH_PART.lowerFin,
    )
    addEye(b, kind, side)
  }
}

export function fishGeometry(kind: FishKind): BufferGeometry {
  const b: Build = { position: [], uv: [], part: [], index: [] }
  addBody(b, kind)
  addFins(b, kind)
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(b.position), 3))
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(b.uv), 2))
  geometry.setAttribute(LAKE_LIFE_ATTRIBUTES.fishPart, new BufferAttribute(new Float32Array(b.part), 1))
  geometry.setIndex(b.index)
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}
