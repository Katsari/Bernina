// Zero-allocation chassis collision solver against Bernina's SolidLayer boxes
// (bridge parapets, avalanche gallery pillars, building walls, and AI traffic).
// Resolves penetration with realistic low-bounce deflection and tangential wall-slide.
import { SOLID_VEHICLE, type BoxSink, type SolidKind, type SolidLayer } from '../solid-boxes'
import { GR86_CONFIG } from './config'

export interface DriveImpact {
  /** Normalized 0..1 severity for camera shake, sparks, and audio. */
  intensity: number
  /** Closing speed along the contact normal, m/s. */
  speed: number
  worldX: number
  worldY: number
  worldZ: number
  nx: number
  nz: number
  kind: 'wall' | 'vehicle'
  solidId: number
}

export interface CollisionBody {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  yaw: number
  yawRate: number
}

// 8 perimeter sample spheres in car local space (4 corners, front/rear bumper centers, 2 side midpoints).
// Radius 0.42 m covers the 1.82 m width x 4.26 m length footprint without dead gaps on narrow pillars.
const PROBE_RADIUS = 0.42
const HALF_L = GR86_CONFIG.halfLength - PROBE_RADIUS
const HALF_W = GR86_CONFIG.halfWidth - PROBE_RADIUS
const PROBES: readonly (readonly [number, number])[] = [
  [HALF_W, HALF_L],
  [-HALF_W, HALF_L],
  [0, HALF_L],
  [HALF_W, -HALF_L],
  [-HALF_W, -HALF_L],
  [0, -HALF_L],
  [HALF_W, 0],
  [-HALF_W, 0],
]

const CAR_HEIGHT = GR86_CONFIG.height
const RESTITUTION_WALL = 0.22
const RESTITUTION_VEHICLE = 0.30
const WALL_SLIDE_FRICTION = 0.18
const QUERY_REACH = GR86_CONFIG.halfLength + 1.5
// Cap per-substep separation so an oncoming traffic box stepping inside the chassis
// between frames never teleports the car sideways across lanes or into hillsides.
const MAX_PUSH_PER_STEP = 0.38

export class DriveCollider {
  private body: CollisionBody | null = null
  private outImpact: DriveImpact | null = null
  private hitCount = 0
  private bestIntensity = 0
  private sinYaw = 0
  private cosYaw = 1

  private readonly sink: BoxSink = {
    box: (
      kind: SolidKind,
      id: number,
      bx: number,
      by: number,
      bz: number,
      ux: number,
      uz: number,
      halfLength: number,
      halfWidth: number,
      height: number,
    ) => {
      const body = this.body!
      // Skip boxes completely above or below the car chassis.
      if (by > body.y + CAR_HEIGHT - 0.15 || by + height < body.y + 0.22) return

      // Right axis of box: (-uz, ux).
      const rx = -uz
      const rz = ux
      const sy = this.sinYaw
      const cy = this.cosYaw

      // Resolve only the deepest penetrating probe per solid box so multi-corner
      // contacts never stack separation pushes or velocity impulses.
      let bestPen = 0
      let bestNx = 0
      let bestNz = 0
      let bestPx = 0
      let bestPz = 0

      for (let i = 0; i < PROBES.length; i++) {
        const lx = PROBES[i]![0]!
        const lz = PROBES[i]![1]!
        // Car local (+X left, +Z forward) to world: forward = (sinYaw, cosYaw), left = (cosYaw, -sinYaw).
        const px = body.x + lx * cy + lz * sy
        const pz = body.z - lx * sy + lz * cy

        const dx = px - bx
        const dz = pz - bz
        const localAlong = dx * ux + dz * uz
        const localAcross = dx * rx + dz * rz

        const clampedAlong = Math.max(-halfLength, Math.min(halfLength, localAlong))
        const clampedAcross = Math.max(-halfWidth, Math.min(halfWidth, localAcross))

        const diffAlong = localAlong - clampedAlong
        const diffAcross = localAcross - clampedAcross
        const distSq = diffAlong * diffAlong + diffAcross * diffAcross
        if (distSq >= PROBE_RADIUS * PROBE_RADIUS) continue

        let nx = 0
        let nz = 0
        let pen = 0

        if (distSq > 1e-8) {
          const dist = Math.sqrt(distSq)
          pen = PROBE_RADIUS - dist
          const nAlong = diffAlong / dist
          const nAcross = diffAcross / dist
          nx = nAlong * ux + nAcross * rx
          nz = nAlong * uz + nAcross * rz
        } else {
          // Probe center is inside the box: push out along nearest face.
          const penAlong = halfLength - Math.abs(localAlong)
          const penAcross = halfWidth - Math.abs(localAcross)
          if (penAlong < penAcross) {
            const sign = localAlong >= 0 ? 1 : -1
            pen = penAlong + PROBE_RADIUS
            nx = sign * ux
            nz = sign * uz
          } else {
            const sign = localAcross >= 0 ? 1 : -1
            pen = penAcross + PROBE_RADIUS
            nx = sign * rx
            nz = sign * rz
          }
        }

        if (pen > bestPen) {
          bestPen = pen
          bestNx = nx
          bestNz = nz
          bestPx = px
          bestPz = pz
        }
      }

      if (bestPen <= 0) return

      const preSpeed = Math.hypot(body.vx, body.vz)
      const push = Math.min(bestPen, MAX_PUSH_PER_STEP)
      body.x += bestNx * push
      body.z += bestNz * push

      // Closing velocity along outward normal.
      const vn = body.vx * bestNx + body.vz * bestNz
      if (vn < 0) {
        const closing = -vn
        const restitution = kind === SOLID_VEHICLE ? RESTITUTION_VEHICLE : RESTITUTION_WALL
        const impulse = (1 + restitution) * closing
        body.vx += bestNx * impulse
        body.vz += bestNz * impulse

        // Tangential scrape friction so grazing guardrails, walls, or trains slides cleanly instead of snagging.
        const tx = -bestNz
        const tz = bestNx
        const vt = body.vx * tx + body.vz * tz
        const drag = Math.min(Math.abs(vt), closing * WALL_SLIDE_FRICTION)
        body.vx -= Math.sign(vt) * drag * tx
        body.vz -= Math.sign(vt) * drag * tz

        // A passive collision must never add net kinetic energy to the chassis.
        const postSpeed = Math.hypot(body.vx, body.vz)
        const maxPostSpeed = Math.max(preSpeed, 2.0)
        if (postSpeed > maxPostSpeed && postSpeed > 1e-4) {
          const scale = maxPostSpeed / postSpeed
          body.vx *= scale
          body.vz *= scale
        }

        // Off-center yaw torque kick turns the nose realistically away from clipped walls, rocks, and trains.
        const leverX = bestPx - body.x
        const leverZ = bestPz - body.z
        const torque = (leverZ * bestNx - leverX * bestNz) * impulse * 0.12
        body.yawRate = Math.max(-2.6, Math.min(2.6, body.yawRate + Math.max(-1.8, Math.min(1.8, torque))))

        this.hitCount++
        const intensity = Math.min(1, closing / 22)
        if (intensity > this.bestIntensity && this.outImpact) {
          this.bestIntensity = intensity
          this.outImpact.intensity = intensity
          this.outImpact.speed = closing
          this.outImpact.worldX = bestPx - bestNx * PROBE_RADIUS
          this.outImpact.worldY = body.y + 0.55
          this.outImpact.worldZ = bestPz - bestNz * PROBE_RADIUS
          this.outImpact.nx = bestNx
          this.outImpact.nz = bestNz
          this.outImpact.kind = kind === SOLID_VEHICLE ? 'vehicle' : 'wall'
          this.outImpact.solidId = id
        }
      }
    },
  }

  /**
   * Resolves chassis collisions against `solidsNear`. Returns true if a
   * velocity-bearing impact occurred and writes the strongest hit into `impactOut`.
   */
  resolve(body: CollisionBody, solidsNear: SolidLayer | null, impactOut: DriveImpact): boolean {
    if (!solidsNear) return false
    this.body = body
    this.outImpact = impactOut
    this.hitCount = 0
    this.bestIntensity = 0
    this.sinYaw = Math.sin(body.yaw)
    this.cosYaw = Math.cos(body.yaw)

    solidsNear(body.x, body.z, QUERY_REACH, this.sink)

    this.body = null
    this.outImpact = null
    return this.hitCount > 0 && this.bestIntensity > 0.04
  }
}

export function createDriveImpact(): DriveImpact {
  return {
    intensity: 0,
    speed: 0,
    worldX: 0,
    worldY: 0,
    worldZ: 0,
    nx: 0,
    nz: 1,
    kind: 'wall',
    solidId: -1,
  }
}
