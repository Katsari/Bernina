/**
 * Lake bed life built in code: a clump of stonewort (Chara), a stand of
 * pondweed (Potamogeton) and a sunken log. Each is built once, its foot at
 * the origin, and drawn instanced. Vertex colours carry the shading from dark
 * at the foot to light at the tips; `PLANT_SWAY` how far the surge moves a vertex.
 */
import { BufferAttribute, BufferGeometry, Color } from 'three'
import { palette } from '../../../palette'
import { PLANT_SWAY } from '../../../materials/nodes/lake-life'

interface Mesh {
  position: number[]
  color: number[]
  sway: number[]
  index: number[]
}

function random(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

function newMesh(): Mesh {
  return { position: [], color: [], sway: [], index: [] }
}

function toGeometry(m: Mesh, sway = true): BufferGeometry {
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(new Float32Array(m.position), 3))
  g.setAttribute('color', new BufferAttribute(new Float32Array(m.color), 3))
  if (sway) g.setAttribute(PLANT_SWAY, new BufferAttribute(new Float32Array(m.sway), 1))
  g.setIndex(m.index)
  g.computeVertexNormals()
  g.computeBoundingSphere()
  return g
}

function vertex(m: Mesh, x: number, y: number, z: number, c: Color, sway: number): number {
  m.position.push(x, y, z)
  m.color.push(c.r, c.g, c.b)
  m.sway.push(sway)
  return m.position.length / 3 - 1
}

/**
 * A tapered ribbon along a polyline, turned to face `normal` (x, z) sideways.
 * Wide enough to stay over a pixel wide within the few metres a swimmer sees
 * it from, so it never shimmers.
 */
function ribbon(m: Mesh, points: [number, number, number][], width: (f: number) => number, side: [number, number, number], colour: (f: number) => Color, sway: (p: [number, number, number]) => number): void {
  const first = m.position.length / 3
  for (let k = 0; k < points.length; k++) {
    const f = k / (points.length - 1)
    const [x, y, z] = points[k]!
    const w = width(f) / 2
    const c = colour(f)
    vertex(m, x - side[0] * w, y - side[1] * w, z - side[2] * w, c, sway(points[k]!))
    vertex(m, x + side[0] * w, y + side[1] * w, z + side[2] * w, c, sway(points[k]!))
  }
  for (let k = 0; k + 1 < points.length; k++) {
    const a = first + k * 2
    m.index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3)
  }
}

/**
 * Stonewort: jointed green stems with a whorl of short curved branchlets at
 * every node, the brittle, grey-green meadow plant of clear, nutrient-poor
 * lakes. About 45 cm tall, 30 cm across.
 */
export function stonewortGeometry(): BufferGeometry {
  const m = newMesh()
  const rand = random(101)
  const base = new Color(palette.stonewort).multiplyScalar(0.55)
  const tip = new Color(palette.stonewort).lerp(new Color(palette.pondweedTip), 0.35)
  const stems = 6
  const height = 0.45
  for (let s = 0; s < stems; s++) {
    const a = (s / stems) * Math.PI * 2 + rand() * 0.6
    const lean = 0.12 + rand() * 0.18
    const h = height * (0.55 + rand() * 0.5)
    const nodes = 5 + Math.floor(rand() * 3)
    const foot: [number, number, number] = [Math.cos(a) * 0.03, 0, Math.sin(a) * 0.03]
    const stem: [number, number, number][] = []
    for (let n = 0; n <= nodes; n++) {
      const f = n / nodes
      stem.push([foot[0] + Math.cos(a) * lean * f * h * (0.6 + f), f * h, foot[2] + Math.sin(a) * lean * f * h * (0.6 + f)])
    }
    const heightOf = (p: [number, number, number]) => p[1] / height
    ribbon(m, stem, (f) => 0.012 * (1 - 0.4 * f), [-Math.sin(a), 0, Math.cos(a)], (f) => base.clone().lerp(tip, f), heightOf)
    // Whorls of branchlets, curling up and in, shorter toward the tip.
    for (let n = 1; n <= nodes; n++) {
      const [nx, ny, nz] = stem[n]!
      const f = n / nodes
      const count = 5 + Math.floor(rand() * 2)
      const length = 0.07 * (1.2 - 0.6 * f) * (0.8 + rand() * 0.4)
      for (let b = 0; b < count; b++) {
        const ba = (b / count) * Math.PI * 2 + rand() * 0.5
        const dx = Math.cos(ba)
        const dz = Math.sin(ba)
        const points: [number, number, number][] = []
        for (let k = 0; k <= 1; k++) points.push([nx + dx * length * k, ny + length * 0.6 * k, nz + dz * length * k])
        const c = base.clone().lerp(tip, Math.min(1, f + 0.25))
        ribbon(m, points, (g) => 0.014 * (1 - 0.6 * g), [-dz, 0, dx], () => c, heightOf)
      }
    }
  }
  return toGeometry(m)
}

/**
 * Pondweed: a few long stems rising to near the surface, with broad
 * lanceolate leaves set alternately, each folded along its midrib. About 1.2 m.
 */
export function pondweedGeometry(): BufferGeometry {
  const m = newMesh()
  const rand = random(211)
  const stemColour = new Color(palette.pondweed).multiplyScalar(0.7)
  const leafBase = new Color(palette.pondweed)
  const leafTip = new Color(palette.pondweedTip)
  const stems = 4
  const height = 1.2
  for (let s = 0; s < stems; s++) {
    const a = (s / stems) * Math.PI * 2 + rand()
    const h = height * (0.6 + rand() * 0.45)
    const bend = 0.15 + rand() * 0.2
    const segs = 10
    const stem: [number, number, number][] = []
    for (let k = 0; k <= segs; k++) {
      const f = k / segs
      stem.push([Math.cos(a) * (0.04 + bend * f * f), f * h, Math.sin(a) * (0.04 + bend * f * f)])
    }
    const heightOf = (p: [number, number, number]) => p[1] / height
    ribbon(m, stem, () => 0.008, [-Math.sin(a), 0, Math.cos(a)], () => stemColour, heightOf)
    for (let k = 2; k <= segs; k++) {
      const [sx, sy, sz] = stem[k]!
      const f = k / segs
      const la = a + (k % 2 === 0 ? 1 : -1) * (1.2 + rand() * 0.5)
      const length = 0.11 * (1.1 - 0.5 * f) + rand() * 0.03
      const width = length * 0.32
      const dx = Math.cos(la)
      const dz = Math.sin(la)
      const first = m.position.length / 3
      // Leaf: base, two sides at a third, a folded midrib, and a point.
      const up = 0.35
      const rise = (g: number) => sy + length * g * up
      const colourAt = (g: number) => leafBase.clone().lerp(leafTip, g * 0.8 + f * 0.2)
      const sway = sy / height
      vertex(m, sx, sy, sz, colourAt(0), sway)
      for (const g of [0.3, 0.65]) {
        const cx = sx + dx * length * g
        const cz = sz + dz * length * g
        const half = width * (g < 0.5 ? 0.5 : 0.42)
        vertex(m, cx - dz * half, rise(g) + 0.012, cz + dx * half, colourAt(g), sway)
        vertex(m, cx, rise(g) - 0.006, cz, colourAt(g).multiplyScalar(0.85), sway)
        vertex(m, cx + dz * half, rise(g) + 0.012, cz - dx * half, colourAt(g), sway)
      }
      vertex(m, sx + dx * length, rise(1), sz + dz * length, colourAt(1), sway)
      const i = first
      m.index.push(i, i + 1, i + 2, i, i + 2, i + 3)
      m.index.push(i + 1, i + 4, i + 5, i + 1, i + 5, i + 2, i + 2, i + 5, i + 6, i + 2, i + 6, i + 3)
      m.index.push(i + 4, i + 7, i + 5, i + 5, i + 7, i + 6)
    }
  }
  return toGeometry(m)
}

/**
 * A sunken log about 2.4 m long lying along x, bark ridged and dark with
 * water, its broken ends pale, a green film of algae on top, and two
 * branch stubs.
 */
export function sunkenLogGeometry(): BufferGeometry {
  const m = newMesh()
  const rand = random(307)
  const bark = new Color(palette.sunkenWood)
  const pale = new Color(palette.sunkenWoodPale)
  const algae = new Color(palette.lakeAlgae)
  const sides = 12
  const rings = 12
  const length = 2.4
  const radiusAt = (f: number) => 0.16 * (1 - 0.35 * f)
  const ridges = Array.from({ length: sides }, () => 0.9 + rand() * 0.2)
  const colourAt = (ny: number, end: number, ridge: number) =>
    bark.clone().multiplyScalar(0.85 + 0.25 * ridge).lerp(algae, Math.max(0, ny - 0.35) * 0.9).lerp(pale, end)
  const first = m.position.length / 3
  for (let r = 0; r <= rings; r++) {
    const f = r / rings
    const x = (f - 0.5) * length
    const sag = Math.sin(f * Math.PI) * 0.04
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2
      const ridge = ridges[k]! * (1 + 0.04 * Math.sin(f * 23 + k))
      const rr = radiusAt(f) * ridge
      const y = Math.cos(a) * rr + radiusAt(f) * 0.8 - sag
      const z = Math.sin(a) * rr
      vertex(m, x, y, z, colourAt(Math.cos(a), 0, ridges[k]! - 0.9), 0)
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let k = 0; k < sides; k++) {
      const a = first + r * sides + k
      const b = first + r * sides + ((k + 1) % sides)
      m.index.push(a, b, a + sides, b, b + sides, a + sides)
    }
  }
  // Broken ends: a jagged pale cap on each.
  for (const end of [0, rings]) {
    const f = end / rings
    const x = (f - 0.5) * length
    const centre = vertex(m, x + (end === 0 ? -0.05 : 0.07), radiusAt(f) * 0.8, 0, pale, 0)
    const capFirst = m.position.length / 3
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2
      const rr = radiusAt(f) * ridges[k]! * 0.97
      const jag = (rand() - 0.3) * 0.07 * (end === 0 ? -1 : 1)
      vertex(m, x + jag, Math.cos(a) * rr + radiusAt(f) * 0.8, Math.sin(a) * rr, pale.clone().multiplyScalar(0.9 + rand() * 0.15), 0)
    }
    for (let k = 0; k < sides; k++) {
      const a = capFirst + k
      const b = capFirst + ((k + 1) % sides)
      if (end === 0) m.index.push(centre, b, a)
      else m.index.push(centre, a, b)
    }
  }
  // Two branch stubs, snapped short.
  for (const [f, a, len] of [[0.3, 0.9, 0.35], [0.62, -1.3, 0.25]] as const) {
    const x = (f - 0.5) * length
    const r0 = radiusAt(f) * 0.35
    const dy = Math.cos(a)
    const dz = Math.sin(a)
    const cy = radiusAt(f) * 0.8
    const stubFirst = m.position.length / 3
    const n = 6
    for (let s = 0; s <= 1; s++) {
      const reach = s === 0 ? radiusAt(f) * 0.7 : radiusAt(f) + len
      const r = r0 * (s === 0 ? 1 : 0.7)
      for (let k = 0; k < n; k++) {
        const b = (k / n) * Math.PI * 2
        // A circle across the stub's direction (dy, dz) in the y-z plane, and along x.
        const ux = Math.cos(b) * r
        const uv = Math.sin(b) * r
        vertex(m, x + ux + reach * 0.25, cy + dy * reach - dz * uv, dz * reach + dy * uv, s === 0 ? bark : bark.clone().lerp(pale, 0.5), 0)
      }
    }
    for (let k = 0; k < n; k++) {
      const a0 = stubFirst + k
      const b0 = stubFirst + ((k + 1) % n)
      m.index.push(a0, b0, a0 + n, b0, b0 + n, a0 + n)
    }
    const tipCentre = vertex(m, x + (radiusAt(f) + len) * 0.25, cy + dy * (radiusAt(f) + len + 0.02), dz * (radiusAt(f) + len + 0.02), pale, 0)
    for (let k = 0; k < n; k++) m.index.push(stubFirst + n + k, stubFirst + n + ((k + 1) % n), tipCentre)
  }
  return toGeometry(m, false)
}
