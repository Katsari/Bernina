/**
 * The few vector and quaternion operations the bird's rig needs, on plain
 * tuples, so the rig runs and is tested in Node without three.js.
 * Quaternions are [x, y, z, w]; angles in radians.
 */

export type Vec3 = [number, number, number]
export type Quat = [number, number, number, number]

export function quatIdentity(): Quat {
  return [0, 0, 0, 1]
}

export function quatAxisAngle(axis: Vec3, angle: number): Quat {
  const s = Math.sin(angle / 2)
  const n = Math.hypot(axis[0], axis[1], axis[2]) || 1
  return [(axis[0] / n) * s, (axis[1] / n) * s, (axis[2] / n) * s, Math.cos(angle / 2)]
}

/** a then b in the parent frame: the rotation that applies `b` first, then `a`. */
export function quatMul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ]
}

/** Rotation by `x`, then `y`, then `z` about the frame's own fixed axes (extrinsic X, Y, Z). */
export function quatEuler(x: number, y: number, z: number): Quat {
  return quatMul(quatAxisAngle([0, 0, 1], z), quatMul(quatAxisAngle([0, 1, 0], y), quatAxisAngle([1, 0, 0], x)))
}

export function quatRotate(q: Quat, v: Vec3): Vec3 {
  const [qx, qy, qz, qw] = q
  const tx = 2 * (qy * v[2] - qz * v[1])
  const ty = 2 * (qz * v[0] - qx * v[2])
  const tz = 2 * (qx * v[1] - qy * v[0])
  return [
    v[0] + qw * tx + (qy * tz - qz * ty),
    v[1] + qw * ty + (qz * tx - qx * tz),
    v[2] + qw * tz + (qx * ty - qy * tx),
  ]
}

export function quatConjugate(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]]
}

/** The shortest rotation taking unit `from` onto unit `to`. */
export function quatBetween(from: Vec3, to: Vec3): Quat {
  const d = dot(from, to)
  if (d < -0.999999) {
    const axis = Math.abs(from[0]) < 0.9 ? cross([1, 0, 0], from) : cross([0, 1, 0], from)
    return quatAxisAngle(axis, Math.PI)
  }
  const c = cross(from, to)
  return normalizeQuat([c[0], c[1], c[2], 1 + d])
}

export function normalizeQuat(q: Quat): Quat {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n]
}

/** Spherical blend from `a` to `b` by `t`, taking the short way round. */
export function quatSlerp(a: Quat, b: Quat, t: number): Quat {
  let cos = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]
  const sign = cos < 0 ? -1 : 1
  cos *= sign
  if (cos > 0.9995) {
    return normalizeQuat([
      a[0] + (b[0] * sign - a[0]) * t,
      a[1] + (b[1] * sign - a[1]) * t,
      a[2] + (b[2] * sign - a[2]) * t,
      a[3] + (b[3] * sign - a[3]) * t,
    ])
  }
  const angle = Math.acos(cos)
  const sin = Math.sin(angle)
  const wa = Math.sin((1 - t) * angle) / sin
  const wb = (Math.sin(t * angle) / sin) * sign
  return [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb, a[3] * wa + b[3] * wb]
}

export function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

export function scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s]
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

export function length(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2])
}

export function normalize(a: Vec3): Vec3 {
  const n = length(a) || 1
  return [a[0] / n, a[1] / n, a[2] / n]
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export const DEG = Math.PI / 180

/** The rotation taking the unit, perpendicular pair (`fromAxis`, `fromUp`) onto (`toAxis`, `toUp`). */
export function quatFromFrames(fromAxis: Vec3, fromUp: Vec3, toAxis: Vec3, toUp: Vec3): Quat {
  const first = quatBetween(fromAxis, toAxis)
  const turnedUp = quatRotate(first, fromUp)
  const upOnPlane = normalize(sub(toUp, scale(toAxis, dot(toUp, toAxis))))
  const angle = Math.atan2(dot(cross(turnedUp, upOnPlane), toAxis), dot(turnedUp, upOnPlane))
  return quatMul(quatAxisAngle(toAxis, angle), first)
}
