// The legs are found from the feet: the vertices near the ground fall into four
// columns. Each weight ramps over a short band, so the skin bends instead of tearing.
import { BufferAttribute, type BufferGeometry } from 'three'
import { QUADRUPED } from '../../../animals/gait'
import type { Feet } from '../../../animals/stance'
import { LIFE_ATTRIBUTES } from '../../../materials/nodes/life'

/** Heights, lengths and bands in model metres, before the instance scale. */
export interface AnimalRigSpec {
  legTop: number
  hipAbove: number
  knee: number
  band: number
  /** Forward reach of a foot at full stride: a stride is four times this. */
  reach: number
  neck: [y: number, z: number]
  headFrom: [z0: number, z1: number, y0: number, y1: number]
  /** None when the model's tail cannot be told from its rump. */
  tail?: [y: number, z: number, z1: number, yMin: number]
}

export const ANIMAL_RIGS = {
  cow: { legTop: 0.62, hipAbove: 0.12, knee: 0.33, band: 0.07, reach: 0.3, neck: [0.98, 0.6], headFrom: [0.5, 0.74, 0.55, 0.68] },
  ibex: { legTop: 0.5, hipAbove: 0.1, knee: 0.27, band: 0.05, reach: 0.22, neck: [0.74, 0.2], headFrom: [0.14, 0.3, 0.55, 0.68] },
  dog: { legTop: 0.42, hipAbove: 0.08, knee: 0.2, band: 0.04, reach: 0.2, neck: [0.58, 0.32], headFrom: [0.28, 0.42, 0.46, 0.56], tail: [0.62, -0.46, -0.58, 0.5] },
} satisfies Record<string, AnimalRigSpec>

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

interface Column {
  x: number
  z: number
  r: number
  chain: number
}

export function footColumns(geometry: BufferGeometry, spec: AnimalRigSpec): Column[] {
  const position = geometry.getAttribute('position')
  const low = spec.knee * 0.5
  let zMin = Infinity
  let zMax = -Infinity
  for (let i = 0; i < position.count; i++) {
    if (position.getY(i) > low) continue
    zMin = Math.min(zMin, position.getZ(i))
    zMax = Math.max(zMax, position.getZ(i))
  }
  const split = (zMin + zMax) / 2
  const chains = [QUADRUPED.frontLeft, QUADRUPED.frontRight, QUADRUPED.hindLeft, QUADRUPED.hindRight]
  const sums = chains.map(() => ({ x: 0, z: 0, n: 0 }))
  const which = (x: number, z: number) => (z >= split ? 0 : 2) + (x >= 0 ? 0 : 1)
  for (let i = 0; i < position.count; i++) {
    if (position.getY(i) > low) continue
    const s = sums[which(position.getX(i), position.getZ(i))]!
    s.x += position.getX(i)
    s.z += position.getZ(i)
    s.n++
  }
  const columns = sums.map((s, k) => ({ x: s.x / Math.max(1, s.n), z: s.z / Math.max(1, s.n), r: 0, chain: chains[k]! }))
  for (let i = 0; i < position.count; i++) {
    if (position.getY(i) > low) continue
    const c = columns[which(position.getX(i), position.getZ(i))]!
    c.r = Math.max(c.r, Math.hypot(position.getX(i) - c.x, position.getZ(i) - c.z))
  }
  // A leg widens toward the body; a quarter more than the foot takes in the thigh.
  for (const c of columns) c.r *= 1.35
  return columns
}

export function rigAnimal(geometry: BufferGeometry, spec: AnimalRigSpec): BufferGeometry {
  const position = geometry.getAttribute('position')
  const n = position.count
  const rig = new Float32Array(n * 4)
  const jointA = new Float32Array(n * 3)
  const jointB = new Float32Array(n * 4)
  const columns = footColumns(geometry, spec)
  const hipY = spec.legTop + spec.hipAbove
  // Vertices from here on (horns added in code) belong wholly to the head.
  const rigidHead = (geometry.userData.rigidHeadFrom as number | undefined) ?? Infinity
  for (let i = 0; i < n; i++) {
    const x = position.getX(i)
    const y = position.getY(i)
    const z = position.getZ(i)
    jointB[i * 4 + 3] = spec.reach
    let best: Column | null = null
    let bestD = Infinity
    for (const c of columns) {
      const d = Math.hypot(x - c.x, z - c.z)
      if (d < c.r && d < bestD) {
        best = c
        bestD = d
      }
    }
    if (best && y < spec.legTop + spec.band) {
      rig.set([best.chain, smooth(spec.legTop + spec.band, spec.legTop - spec.band, y), smooth(spec.knee + spec.band, spec.knee - spec.band, y), 0], i * 4)
      jointA.set([best.x, hipY, best.z], i * 3)
      jointB.set([best.x, spec.knee, best.z], i * 4)
      continue
    }
    const [z0, z1, y0, y1] = spec.headFrom
    const head = i >= rigidHead ? 1 : smooth(z0, z1, z) * (y1 > y0 ? smooth(y0, y1, y) : 1)
    if (head > 0) {
      rig.set([QUADRUPED.head, head, 0, 0], i * 4)
      jointA.set([0, spec.neck[0], spec.neck[1]], i * 3)
      jointB.set([0, spec.neck[0], spec.neck[1]], i * 4)
      continue
    }
    if (spec.tail) {
      const [ty, tz, tz1, yMin] = spec.tail
      const tail = smooth(tz, tz1, z) * smooth(yMin - 0.05, yMin, y)
      if (tail > 0) {
        rig.set([QUADRUPED.tail, tail, 0, 0], i * 4)
        jointA.set([0, ty, tz], i * 3)
        jointB.set([0, ty, tz], i * 4)
        continue
      }
    }
    jointA.set([0, hipY, 0], i * 3)
    jointB.set([0, hipY, 0], i * 4)
  }
  geometry.setAttribute(LIFE_ATTRIBUTES.chain, new BufferAttribute(rig, 4))
  geometry.setAttribute(LIFE_ATTRIBUTES.jointA, new BufferAttribute(jointA, 3))
  geometry.setAttribute(LIFE_ATTRIBUTES.jointB, new BufferAttribute(jointB, 4))
  return geometry
}

/** Where the rig finds the feet of `geometry`, times the instance scale. */
export function feetOf(geometry: BufferGeometry, spec: AnimalRigSpec, scale: number): Feet {
  const feet = new Float32Array(8)
  footColumns(geometry, spec).forEach((c, k) => {
    feet[k * 2] = c.x * scale
    feet[k * 2 + 1] = c.z * scale
  })
  return feet
}

/** Gives a body that never moves the rig attributes of a still one, so it can share a rigged material. */
export function addStillRig(geometry: BufferGeometry): void {
  const n = geometry.getAttribute('position').count
  geometry.setAttribute(LIFE_ATTRIBUTES.chain, new BufferAttribute(new Float32Array(n * 4), 4))
  geometry.setAttribute(LIFE_ATTRIBUTES.jointA, new BufferAttribute(new Float32Array(n * 3), 3))
  geometry.setAttribute(LIFE_ATTRIBUTES.jointB, new BufferAttribute(new Float32Array(n * 4), 4))
}
