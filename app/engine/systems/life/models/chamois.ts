// A chamois (Rupicapra rupicapra) in its summer coat, built in code. Metres,
// +z forward, +y up, hooves at y = 0. A grown buck stands about 0.8 m at the
// withers and 1.2 m from chest to rump; the horns rise straight from above
// the eyes and hook back at the tips. The face is cream with a black band from
// each horn through the eye to the corner of the mouth; a dark stripe runs
// along the back and the lower legs are dark.
import { BufferAttribute, BufferGeometry, Color, Vector3 } from 'three'
import { palette } from '../../../palette'
import type { AnimalRigSpec } from './rig'

export const CHAMOIS_RIG: AnimalRigSpec = {
  legTop: 0.5,
  hipAbove: 0.1,
  knee: 0.26,
  band: 0.05,
  reach: 0.21,
  neck: [0.72, 0.3],
  headFrom: [0.4, 0.5, 0.78, 0.9],
}

interface Ring {
  c: Vector3
  rx: number
  ry: number
}

type Paint = (p: Vector3, n: Vector3) => number

class Builder {
  readonly position: number[] = []
  readonly normal: number[] = []
  readonly color: number[] = []
  private readonly colour = new Color()
  private readonly e1 = new Vector3()
  private readonly e2 = new Vector3()
  private readonly centroid = new Vector3()
  private readonly faceNormal = new Vector3()

  private emit(a: Vector3, b: Vector3, c: Vector3, na: Vector3, nb: Vector3, nc: Vector3, paint: Paint, outward: Vector3): void {
    this.e1.subVectors(b, a)
    this.e2.subVectors(c, a)
    this.faceNormal.crossVectors(this.e1, this.e2)
    if (this.faceNormal.lengthSq() < 1e-14) return
    this.faceNormal.normalize()
    this.centroid.copy(a).add(b).add(c).multiplyScalar(1 / 3)
    const flip = this.faceNormal.dot(outward) < 0
    if (flip) this.faceNormal.negate()
    this.colour.setHex(paint(this.centroid, this.faceNormal))
    const order = flip ? [a, c, b] : [a, b, c]
    const normals = flip ? [na, nc, nb] : [na, nb, nc]
    for (let k = 0; k < 3; k++) {
      const v = order[k]!
      const n = normals[k]!
      this.position.push(v.x, v.y, v.z)
      this.normal.push(n.x, n.y, n.z)
      this.color.push(this.colour.r, this.colour.g, this.colour.b)
    }
  }

  /**
   * A skin through rings along a path, with smooth normals round each ring.
   * Each end is closed with a fan to a point just past it.
   */
  loft(rings: Ring[], sides: number, paint: Paint, capStart = true, capEnd = true): void {
    const points: Vector3[][] = []
    const normals: Vector3[][] = []
    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r]!
      const prev = rings[Math.max(0, r - 1)]!.c
      const next = rings[Math.min(rings.length - 1, r + 1)]!.c
      const t = next.clone().sub(prev).normalize()
      const ref = Math.abs(t.y) > 0.9 ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0)
      const side = new Vector3().crossVectors(ref, t).normalize()
      const up = new Vector3().crossVectors(t, side).normalize()
      const row: Vector3[] = []
      const rowN: Vector3[] = []
      for (let k = 0; k < sides; k++) {
        const a = (k / sides) * Math.PI * 2
        const cx = Math.cos(a)
        const cy = Math.sin(a)
        row.push(ring.c.clone().addScaledVector(side, cx * ring.rx).addScaledVector(up, cy * ring.ry))
        // The normal of an ellipse is its point scaled by the inverse radii.
        rowN.push(side.clone().multiplyScalar(cx / ring.rx).addScaledVector(up, cy / ring.ry).normalize())
      }
      points.push(row)
      normals.push(rowN)
    }
    for (let r = 0; r + 1 < rings.length; r++) {
      const mid = rings[r]!.c.clone().add(rings[r + 1]!.c).multiplyScalar(0.5)
      for (let k = 0; k < sides; k++) {
        const k1 = (k + 1) % sides
        const a = points[r]![k]!
        const b = points[r]![k1]!
        const c = points[r + 1]![k1]!
        const d = points[r + 1]![k]!
        const out = a.clone().add(c).multiplyScalar(0.5).sub(mid)
        this.emit(a, b, c, normals[r]![k]!, normals[r]![k1]!, normals[r + 1]![k1]!, paint, out)
        this.emit(a, c, d, normals[r]![k]!, normals[r + 1]![k1]!, normals[r + 1]![k]!, paint, out)
      }
    }
    const cap = (r: number, towards: number) => {
      const ring = rings[r]!
      const along = ring.c.clone().sub(rings[towards]!.c).normalize()
      const tip = ring.c.clone().addScaledVector(along, Math.min(ring.rx, ring.ry) * 0.6)
      for (let k = 0; k < sides; k++) {
        const k1 = (k + 1) % sides
        const a = points[r]![k]!
        const b = points[r]![k1]!
        const out = a.clone().add(b).multiplyScalar(0.5).sub(ring.c).addScaledVector(along, ring.rx)
        this.emit(a, b, tip, normals[r]![k]!, normals[r]![k1]!, along, paint, out)
      }
    }
    if (capStart) cap(0, 1)
    if (capEnd) cap(rings.length - 1, rings.length - 2)
  }

  build(): BufferGeometry {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3))
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.normal), 3))
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.color), 3))
    return g
  }
}

const ring = (x: number, y: number, z: number, rx: number, ry = rx): Ring => ({ c: new Vector3(x, y, z), rx, ry })

/** Points along a quadratic curve through `a`, bent toward `b`, ending at `c`. */
function curve(a: Vector3, b: Vector3, c: Vector3, steps: number): Vector3[] {
  const out: Vector3[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const u = 1 - t
    out.push(new Vector3().addScaledVector(a, u * u).addScaledVector(b, 2 * u * t).addScaledVector(c, t * t))
  }
  return out
}

// Back, rump, chest and belly as a lofted barrel: z, centre height, half width, half height.
const TORSO: [number, number, number, number][] = [
  [-0.5, 0.645, 0.05, 0.06],
  [-0.47, 0.645, 0.1, 0.115],
  [-0.4, 0.635, 0.125, 0.145],
  [-0.28, 0.62, 0.13, 0.155],
  [-0.14, 0.61, 0.125, 0.16],
  [0.0, 0.615, 0.12, 0.16],
  [0.13, 0.63, 0.118, 0.165],
  [0.24, 0.65, 0.112, 0.165],
  [0.32, 0.665, 0.098, 0.15],
  [0.38, 0.68, 0.07, 0.11],
  [0.41, 0.69, 0.04, 0.06],
]
const TORSO_TOP = (z: number): number => {
  for (let i = 0; i + 1 < TORSO.length; i++) {
    const [z0, y0, , h0] = TORSO[i]!
    const [z1, y1, , h1] = TORSO[i + 1]!
    if (z >= z0 && z <= z1) {
      const t = (z - z0) / (z1 - z0)
      return y0 + h0 + (y1 + h1 - y0 - h0) * t
    }
  }
  return 0.78
}

export function chamoisGeometry(): BufferGeometry {
  const b = new Builder()
  const coat = palette.chamoisCoat
  const belly = palette.chamoisBelly
  const dark = palette.chamoisDark
  const face = palette.chamoisFace
  const horn = palette.chamoisHorn
  const hoof = palette.chamoisHoof

  b.loft(
    TORSO.map(([z, y, rx, ry]) => ring(0, y, z, rx, ry)),
    14,
    (p, n) => {
      // The dark eel stripe along the spine, from the withers to the tail.
      if (Math.abs(p.x) < 0.03 && n.y > 0.55 && p.y > TORSO_TOP(p.z) - 0.03) return dark
      if (n.y < -0.45) return belly
      // The buff patch on the rump either side of the tail.
      if (p.z < -0.44 && Math.abs(p.x) < 0.07 && n.z < -0.4) return belly
      return coat
    },
  )

  const neckPath = curve(new Vector3(0, 0.7, 0.27), new Vector3(0, 0.84, 0.38), new Vector3(0, 0.94, 0.47), 5)
  const neckR = [0.085, 0.078, 0.07, 0.062, 0.056, 0.05]
  b.loft(
    neckPath.map((c, i) => ({ c, rx: neckR[i]! * 0.9, ry: neckR[i]! * 1.1 })),
    12,
    (p, n) => {
      // Pale throat under the jaw, grading into the coat of the neck.
      if (n.z > 0.35 && n.y < 0.3 && p.y > 0.8) return face
      if (Math.abs(p.x) < 0.02 && n.y > 0.4) return dark
      return coat
    },
    false,
    false,
  )

  // Head: back of the skull to the muzzle, a little down-tilted.
  const headRings = [
    ring(0, 0.965, 0.43, 0.042, 0.05),
    ring(0, 0.975, 0.465, 0.058, 0.066),
    ring(0, 0.965, 0.51, 0.058, 0.062),
    ring(0, 0.945, 0.555, 0.05, 0.054),
    ring(0, 0.92, 0.6, 0.041, 0.046),
    ring(0, 0.895, 0.64, 0.034, 0.04),
    ring(0, 0.878, 0.668, 0.028, 0.033),
    ring(0, 0.868, 0.684, 0.018, 0.022),
  ]
  // The black band from the horn base through the eye to the corner of the mouth.
  const bandFrom = new Vector3(0, 1.005, 0.49)
  const bandTo = new Vector3(0, 0.882, 0.645)
  const bandDir = bandTo.clone().sub(bandFrom)
  const bandLength = bandDir.length()
  bandDir.normalize()
  const onBand = (p: Vector3): boolean => {
    const q = new Vector3(0, p.y, p.z).sub(bandFrom)
    const t = q.dot(bandDir)
    if (t < -0.01 || t > bandLength + 0.005) return false
    return q.addScaledVector(bandDir, -t).length() < 0.017
  }
  b.loft(headRings, 12, (p, n) => {
    if (p.z > 0.672) return dark
    if (Math.abs(n.x) > 0.45 && onBand(p)) return dark
    if (n.y < -0.5 && p.z > 0.6) return dark
    return face
  })

  // Eyes: small dark domes set in the band.
  for (const side of [-1, 1]) {
    const eye = new Vector3(side * 0.05, 0.955, 0.535)
    b.loft([ring(eye.x - side * 0.004, eye.y, eye.z, 0.011), ring(eye.x + side * 0.004, eye.y, eye.z, 0.009)], 8, () => palette.chamoisEye)
  }

  // Ears: pointed, standing out and up behind the horns, pale inside.
  for (const side of [-1, 1]) {
    const base = new Vector3(side * 0.04, 1.005, 0.445)
    const tip = new Vector3(side * 0.115, 1.075, 0.41)
    const mid = base.clone().lerp(tip, 0.5)
    b.loft(
      [
        { c: base, rx: 0.018, ry: 0.024 },
        { c: mid, rx: 0.012, ry: 0.026 },
        { c: tip.clone().lerp(base, 0.12), rx: 0.004, ry: 0.008 },
      ],
      8,
      (_p, n) => (n.z > 0.35 ? face : coat),
    )
  }

  // Horns: straight up from above the eyes, then hooked back, ringed near the base.
  for (const side of [-1, 1]) {
    const path = curve(new Vector3(side * 0.024, 1.0, 0.485), new Vector3(side * 0.032, 1.2, 0.5), new Vector3(side * 0.036, 1.14, 0.42), 9)
    b.loft(
      path.map((c, i) => {
        const t = i / (path.length - 1)
        const r = 0.013 * (1 - 0.8 * t) + 0.0015
        return { c, rx: r * (i % 2 === 1 && t < 0.45 ? 1.12 : 1), ry: r }
      }),
      7,
      () => horn,
      false,
      true,
    )
  }

  // Tail: short and dark.
  b.loft([ring(0, 0.67, -0.475, 0.026, 0.03), ring(0, 0.63, -0.53, 0.022, 0.024), ring(0, 0.585, -0.565, 0.012, 0.014)], 8, () => dark)

  // Legs: shoulder or thigh, elbow or stifle, knee or hock, fetlock, hoof.
  const leg = (x: number, points: [number, number, number][], radii: number[]) => {
    b.loft(
      points.map(([px, py, pz], i) => ring(x + px, py, pz, radii[i]! * 0.85, radii[i]!)),
      9,
      (p) => (p.y < 0.035 ? hoof : p.y < 0.36 ? dark : coat),
    )
  }
  for (const side of [-1, 1]) {
    const x = side * 0.078
    leg(x, [[0, 0.6, 0.26], [side * 0.004, 0.44, 0.25], [0, 0.27, 0.278], [0, 0.085, 0.285], [0, 0.03, 0.29], [0, 0.006, 0.298]], [0.058, 0.04, 0.023, 0.018, 0.021, 0.017])
    leg(x + side * 0.004, [[0, 0.62, -0.36], [side * 0.006, 0.46, -0.33], [0, 0.3, -0.395], [0, 0.085, -0.372], [0, 0.03, -0.366], [0, 0.006, -0.36]], [0.07, 0.048, 0.025, 0.018, 0.021, 0.017])
  }

  const geometry = b.build()
  geometry.computeBoundingSphere()
  return geometry
}
