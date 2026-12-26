// Stands a four-legged body on the ground under its feet. A single height at
// the centre sinks the downhill feet and lifts the uphill ones; here the ground
// is read under each foot, a plane is fitted through the four, and the body is
// raised to the plane and turned so its up axis is the plane's normal.
import { Euler, Quaternion, Vector3 } from 'three'

export type GroundAt = (x: number, z: number) => number

/** Foot centres in body metres, x then z per foot, +z forward. */
export type Feet = Float32Array

/** A rectangle of four feet, for bodies whose feet the rig cannot find. */
export function boxFeet(halfWidth: number, front: number, hind: number): Feet {
  return new Float32Array([halfWidth, front, -halfWidth, front, halfWidth, hind, -halfWidth, hind])
}

const Y = new Vector3(0, 1, 0)

export class Stance {
  /** Body origin height. */
  y = 0
  readonly quaternion = new Quaternion()
  /** Yaw, pitch (nose down positive) and roll, in the order the life system's draws take them. */
  yaw = 0
  pitch = 0
  roll = 0
  /** Largest height of a foot over (positive) or under the ground, metres. */
  gap = 0
  private readonly normal = new Vector3()
  private readonly lifted = new Vector3()
  private readonly turn = new Quaternion()
  private readonly euler = new Euler(0, 0, 0, 'YXZ')
  private readonly heights = new Float64Array(4)
  private readonly offsets = new Float64Array(8)

  fit(ground: GroundAt, feet: Feet, x: number, z: number, yaw: number): this {
    const s = Math.sin(yaw)
    const c = Math.cos(yaw)
    let mx = 0
    let mz = 0
    let mh = 0
    const n = feet.length / 2
    for (let k = 0; k < n; k++) {
      const fx = feet[k * 2]!
      const fz = feet[k * 2 + 1]!
      const dx = fx * c + fz * s
      const dz = -fx * s + fz * c
      this.offsets[k * 2] = dx
      this.offsets[k * 2 + 1] = dz
      const h = ground(x + dx, z + dz)
      this.heights[k] = h
      mx += dx
      mz += dz
      mh += h
    }
    mx /= n
    mz /= n
    mh /= n
    // Least squares plane h = mh + a (dx - mx) + b (dz - mz).
    let sxx = 0
    let sxz = 0
    let szz = 0
    let sxh = 0
    let szh = 0
    for (let k = 0; k < n; k++) {
      const dx = this.offsets[k * 2]! - mx
      const dz = this.offsets[k * 2 + 1]! - mz
      const dh = this.heights[k]! - mh
      sxx += dx * dx
      sxz += dx * dz
      szz += dz * dz
      sxh += dx * dh
      szh += dz * dh
    }
    const det = sxx * szz - sxz * sxz
    const a = det > 1e-9 ? (sxh * szz - szh * sxz) / det : 0
    const b = det > 1e-9 ? (szh * sxx - sxh * sxz) / det : 0
    this.normal.set(-a, 1, -b).normalize()
    this.quaternion.setFromAxisAngle(Y, yaw)
    this.turn.setFromUnitVectors(Y, this.normal)
    this.quaternion.premultiply(this.turn)
    // The tilt moves each foot a little sideways and up; place the body so the
    // feet land, on average, on the ground read under their final positions.
    const q = this.quaternion
    let gapSum = 0
    const lifted = this.lifted
    const tops = this.heights
    for (let k = 0; k < n; k++) {
      lifted.set(feet[k * 2]!, 0, feet[k * 2 + 1]!).applyQuaternion(q)
      this.offsets[k * 2] = lifted.x
      this.offsets[k * 2 + 1] = lifted.z
      tops[k] = ground(x + lifted.x, z + lifted.z) - lifted.y
      gapSum += tops[k]!
    }
    this.y = gapSum / n
    this.gap = 0
    for (let k = 0; k < n; k++) {
      const off = this.y - tops[k]!
      if (Math.abs(off) > Math.abs(this.gap)) this.gap = off
    }
    this.euler.setFromQuaternion(q, 'YXZ')
    this.pitch = this.euler.x
    this.yaw = this.euler.y
    this.roll = -this.euler.z
    return this
  }
}
