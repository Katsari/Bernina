import { Euler, Vector3, type PerspectiveCamera } from 'three'

/** Vertical field of view limits, in degrees. */
export const PHOTO_FOV_MIN = 15
export const PHOTO_FOV_MAX = 80
/** Short of straight up or down, where yaw turns into roll. */
const PITCH_MAX = (85 * Math.PI) / 180

/** Far enough to frame a shot, not so far that photo mode becomes a frozen way to fly. */
export const PHOTO_REACH_FREE = 150
export const PHOTO_REACH_SEAT = 0.5
const GROUND_CLEARANCE = 1.5

export class PhotoCamera {
  readonly origin = new Vector3()
  readonly position = new Vector3()
  /** Radians, the camera's own Euler angles in YXZ order: yaw about Y, pitch about X. The horizon stays level. */
  yaw = 0
  pitch = 0
  /** Vertical, degrees. */
  fov = 60
  reach = PHOTO_REACH_FREE
  private readonly euler = new Euler(0, 0, 0, 'YXZ')
  private readonly step = new Vector3()
  private readonly axis = new Vector3()

  enter(camera: PerspectiveCamera, reach: number): void {
    this.origin.copy(camera.position)
    this.position.copy(camera.position)
    this.euler.setFromQuaternion(camera.quaternion, 'YXZ')
    this.yaw = this.euler.y
    this.pitch = this.euler.x
    this.setFov(camera.fov)
    this.reach = reach
  }

  /** Radians, positive to the left and up. */
  turn(yaw: number, pitch: number): void {
    this.yaw = (this.yaw + yaw) % (Math.PI * 2)
    this.pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, this.pitch + pitch))
  }

  setFov(degrees: number): void {
    this.fov = Math.max(PHOTO_FOV_MIN, Math.min(PHOTO_FOV_MAX, degrees))
  }

  /** Metres along the view (pitch included), to the right on the level, and straight up. */
  move(forward: number, right: number, up: number, groundAt: ((x: number, z: number) => number) | null): void {
    const cy = Math.cos(this.yaw)
    const sy = Math.sin(this.yaw)
    const cp = Math.cos(this.pitch)
    // A camera at yaw 0 looks down -Z; positive yaw turns it toward -X.
    this.step.set(-sy * cp * forward + cy * right, Math.sin(this.pitch) * forward + up, -cy * cp * forward - sy * right)
    this.position.add(this.step)
    this.axis.subVectors(this.position, this.origin)
    const d = this.axis.length()
    if (d > this.reach) this.position.copy(this.origin).addScaledVector(this.axis, this.reach / d)
    if (groundAt) {
      const floor = groundAt(this.position.x, this.position.z) + GROUND_CLEARANCE
      if (this.position.y < floor) {
        this.position.y = floor
        // Lifted over the ground, the point can end up past the reach
        // again; pull it in on the level, keeping its height.
        const dy = floor - this.origin.y
        const dx = this.position.x - this.origin.x
        const dz = this.position.z - this.origin.z
        const level = Math.hypot(dx, dz)
        const allowed = Math.sqrt(Math.max(this.reach * this.reach - dy * dy, 0))
        if (level > allowed && level > 0) {
          this.position.x = this.origin.x + (dx * allowed) / level
          this.position.z = this.origin.z + (dz * allowed) / level
        }
      }
    }
  }

  apply(camera: PerspectiveCamera): void {
    camera.position.copy(this.position)
    camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ')
    if (camera.fov !== this.fov) {
      camera.fov = this.fov
      camera.updateProjectionMatrix()
    }
    camera.updateMatrixWorld()
  }
}
