/**
 * `Tunnels` in the reference engine: the light where the camera is and the
 * rider's eye adapting to it, and the daylight share along the line the
 * trains dim by. The tubes, portals and mouths draw only in the WebGPU
 * engine now (`app/engine/systems/track/`).
 */
import { Group, type Color, type Vector3 } from 'three'
import type { TrackLine } from '../../engine/track/line'
import type { PortalFace } from '../../engine/track/portal-faces'
import { RiderLight } from '../../engine/track/rider-light'
import { daylightOnLine, planTunnels, type TunnelPlan } from '../../engine/track/tunnel-plan'
import { chainageOfArc } from '../../engine/train/layout'
import type { Trains } from '../train'
import { tunnelLight } from './light'

/** Near plane in metres while the eye is inside a tube. */
export const TUNNEL_NEAR = 0.3

export class Tunnels {
  readonly group = new Group()
  readonly plans: TunnelPlan[]
  readonly rider = new RiderLight()
  private snapNext = true

  constructor(
    private readonly line: TrackLine,
    faces: readonly PortalFace[],
    groundAt: (x: number, z: number) => number,
  ) {
    this.group.name = 'tunnels'
    this.plans = planTunnels(line, faces, groundAt)
  }

  /** Daylight share at an arc length along the line, for the trains' own shade. */
  daylightAtArc(arc: number): number {
    return daylightOnLine(this.plans, chainageOfArc(this.line, arc))
  }

  update(_camera: Vector3): void {}

  /**
   * Per frame, after the trains and cameras have moved.
   * @param snap Jump the eye's adaptation, for a pinned shot or a cut.
   */
  frame(dt: number, camera: Vector3, _trains: Trains | null, _daylight: Color, snap = false): void {
    const target = this.rider.sample(this.plans, camera.x, camera.y, camera.z)
    this.rider.update(dt, target, snap || this.snapNext)
    tunnelLight.value = this.rider.level
    this.snapNext = false
  }

  /** The next frame jumps the eye straight to the light where it is. */
  snap(): void {
    this.snapNext = true
  }

  dispose(): void {
    this.group.removeFromParent()
  }
}
