// Once a whole train is inside a tunnel, `TunnelWatch` works out where it will come out
// and the camera cuts to a spot that sees that portal, framed on the train as it will be
// when its head reaches daylight, so the frustum guarantee holds from its first frame.
import { Frustum, Matrix4, type PerspectiveCamera, Sphere, Vector3 } from 'three'
import type { TrackLine } from '../../track/line'
import { arcOfChainage } from '../../train/layout'
import type { TrainPose } from '../../train/pose'

export type GroundAt = (x: number, z: number) => number
export type CoverAt = (x: number, z: number) => number

const DEG = Math.PI / 180
const SPOT_SPACING = 200
const SPOT_OFFSETS = [70, 150] as const
/** Camera height over the ground at a ground spot: a person on a small rise. */
const SPOT_HEIGHT = 5
/** A spot closer than this to any track is dropped, so no train runs through a camera. */
const TRACK_CLEARANCE = 30
const ROOF_OFFSET = 30
const ROOF_HEIGHT = 11
/** A spot farther than this from the train is not used: the train would be a few pixels. */
const MAX_RANGE = 1100
const MAX_HALF_FOV = 32 * DEG
const MIN_HALF_FOV = 2.5 * DEG
/**
 * The train's bounding sphere fills this fraction of the frame's shorter half
 * angle when the zoom has settled, and never more than `FIT`. The gap between
 * them is room for the zoom to lag behind an approaching train.
 */
const FILL = 0.72
const FIT = 0.94
const ZOOM_TAU = 1.2
const HOLD = 4
const SIGHT_EVERY = 0.25
const SIGHT_STEPS = 24
const SIGHT_CLEARANCE = 1.5
/** A trunk a few metres from the lens fills the frame, so spots near trees lift over the canopy. */
const TREE_COVER = 0.12
const TREE_REACH = 50
const TREE_LIFT = 26
const CANOPY = 27
const TREE_CHECKS = [10, 20, 35, 50] as const
/** A far spot over a forested slope would otherwise pass the near checks and show only crowns. */
const CANOPY_EVERY = 20
const CANOPY_STOP = 15
/** Past this distance a spot scores worse, so a far spot is only a last resort, in metres. */
const COMFORT_RANGE = 500
/** A shorter blackout would be two cuts in a second or two, which reads worse than a short hold. */
const MIN_HIDDEN_RUN = 60
const COVER_MARGIN = 4
const PORTAL_NEAR = 15
const PORTAL_FAR = 70
const CAR_MID_HEIGHT = 1.8
const PORTAL_SPOT_TUNNEL = 100
const PORTAL_SPOT_ALONG = [80, 150, 250] as const
const PORTAL_SPOT_ACROSS = [-90, -60, -35, 35, 60, 90] as const

export interface TunnelView {
  hidden: boolean
  /** Changes every time a train goes fully under, so each tunnel is chosen for once. */
  serial: number
  covered: number
  exit: Sphere
  portal: readonly Vector3[]
}

export class TunnelWatch implements TunnelView {
  hidden = false
  serial = 0
  covered = 0
  readonly exit = new Sphere()
  private readonly near = new Vector3()
  private readonly far = new Vector3()
  readonly portal: readonly Vector3[] = [this.near, this.far]
  private readonly spans: Float64Array
  private inside = -1
  private readonly pose: TrainPose
  private readonly offsets = new Float64Array(3)

  constructor(pose: TrainPose, line: TrackLine) {
    this.pose = pose
    const spans: number[] = []
    for (const tunnel of line.tunnels) spans.push(arcOfChainage(line, tunnel.start), arcOfChainage(line, tunnel.end))
    this.spans = new Float64Array(spans)
  }

  private tunnelAt(arc: number, margin: number): number {
    const s = this.spans
    for (let k = 0; k < s.length; k += 2) if (arc > s[k]! + margin && arc < s[k + 1]! - margin) return k >> 1
    return -1
  }

  contains(arc: number): boolean {
    return this.tunnelAt(arc, 0) >= 0
  }

  /** The arc `beyond` metres out of the nearer mouth of the tunnel round `arc`, the other mouth when that lands in the next tunnel, or NaN out in the open. */
  outside(arc: number, beyond: number): number {
    const k = this.tunnelAt(arc, 0)
    if (k < 0) return NaN
    const start = this.spans[2 * k]! - beyond
    const end = this.spans[2 * k + 1]! + beyond
    const [first, second] = arc - start < end - arc ? [start, end] : [end, start]
    return this.contains(first) ? second : first
  }

  update(train: number): this {
    const trains = this.pose.trains
    const pos = trains.positions[train]!
    const half = trains.table.units[train]!.length / 2
    const cars = trains.cars[train]!
    const picks = [0, cars.length >> 1, cars.length - 1]
    for (let i = 0; i < 3; i++) {
      const car = cars[picks[i]!]!
      this.offsets[i] = (pos.facing * (car.front + car.rear)) / 2
    }
    this.covered = 0
    for (let i = 0; i < 3; i++) if (this.tunnelAt(pos.middle + this.offsets[i]!, COVER_MARGIN) >= 0) this.covered |= 1 << i
    const k = this.tunnelAt(pos.middle, 0)
    const s = this.spans
    const under =
      k >= 0 && pos.middle - half > s[2 * k]! && pos.middle + half < s[2 * k + 1]! && s[2 * k + 1]! - s[2 * k]! - 2 * half >= MIN_HIDDEN_RUN
    if (under && k !== this.inside) {
      this.serial++
      const d = pos.direction
      const exitArc = d > 0 ? s[2 * k + 1]! : s[2 * k]!
      this.pose.sphereAt(train, exitArc - d * half, this.exit)
      trains.frame.point(exitArc + d * PORTAL_NEAR, d, this.near).y += CAR_MID_HEIGHT
      trains.frame.point(exitArc + d * PORTAL_FAR, d, this.far).y += CAR_MID_HEIGHT
    }
    this.inside = under ? k : -1
    this.hidden = under
    return this
  }
}

export class Cinematic {
  readonly spots: Float32Array
  readonly count: number
  current = -1
  halfFov = 25 * DEG
  cuts = 0
  private held = 0
  private watched = 0
  private canopyCheck = true
  private canopyFull = false
  private sightTimer = 0
  private sightClear = 0
  private readonly groundAt: GroundAt
  private readonly coverAt: CoverAt | null
  private readonly frustum = new Frustum()
  private readonly matrix = new Matrix4()

  /** `coverAt` is read at every choice, so a mask that loads later still counts. */
  constructor(line: TrackLine, groundAt: GroundAt, coverAt: CoverAt | null = null) {
    this.groundAt = groundAt
    this.coverAt = coverAt
    const out: number[] = []
    const p = new Vector3()
    const t = new Vector3()
    const points = line.points
    const n = line.chainages.length
    const farFromTrack = (x: number, z: number): boolean => {
      // Every fourth point is 20 m apart, finer than the clearance.
      for (let i = 0; i < n; i += 4) {
        const dx = points[i * 3]! - x
        const dz = points[i * 3 + 2]! - z
        if (dx * dx + dz * dz < TRACK_CLEARANCE * TRACK_CLEARANCE) return false
      }
      return true
    }
    const push = (x: number, z: number, height: number) => {
      if (farFromTrack(x, z)) out.push(x, groundAt(x, z) + height, z)
    }
    for (let arc = SPOT_SPACING / 2; arc < line.length; arc += SPOT_SPACING) {
      line.pointAt(arc, p)
      line.tangentAt(arc, t)
      const len = Math.hypot(t.x, t.z) || 1
      for (const side of [-1, 1]) {
        for (const offset of SPOT_OFFSETS) {
          push(p.x - (t.z / len) * offset * side, p.z + (t.x / len) * offset * side, SPOT_HEIGHT)
        }
      }
    }
    for (const station of line.stations) {
      line.pointAtChainage(station.chainage, p)
      line.tangentAtChainage(station.chainage, t)
      const len = Math.hypot(t.x, t.z) || 1
      for (const side of [-1, 1]) {
        push(p.x - (t.z / len) * ROOF_OFFSET * side, p.z + (t.x / len) * ROOF_OFFSET * side, ROOF_HEIGHT)
      }
    }
    // The line spots sit on a fixed 200 m rhythm, and on a steep slope none of them may
    // see a given mouth.
    for (const tunnel of line.tunnels) {
      if (tunnel.end - tunnel.start < PORTAL_SPOT_TUNNEL) continue
      for (const [chainage, outward] of [
        [tunnel.start, -1],
        [tunnel.end, 1],
      ] as const) {
        line.pointAtChainage(chainage, p)
        line.tangentAtChainage(chainage, t)
        const len = Math.hypot(t.x, t.z) || 1
        const ox = (t.x / len) * outward
        const oz = (t.z / len) * outward
        for (const along of PORTAL_SPOT_ALONG) {
          for (const across of PORTAL_SPOT_ACROSS) push(p.x + ox * along - oz * across, p.z + oz * along + ox * across, SPOT_HEIGHT)
        }
      }
    }
    this.spots = new Float32Array(out)
    this.count = out.length / 3
  }

  reset(): void {
    this.current = -1
    this.held = 0
    this.cuts = 0
  }

  private maxEffective(aspect: number): number {
    return aspect >= 1 ? MAX_HALF_FOV : Math.atan(Math.tan(MAX_HALF_FOV) * aspect)
  }

  private verticalFor(effective: number, aspect: number): number {
    return aspect >= 1 ? effective : Math.atan(Math.tan(effective) / aspect)
  }

  private angularRadius(k: number, sphere: Sphere, aspect: number): number {
    const s = this.spots
    const d = Math.hypot(s[k * 3]! - sphere.center.x, this.spotY(k) - sphere.center.y, s[k * 3 + 2]! - sphere.center.z)
    if (d > MAX_RANGE || d <= sphere.radius * 1.05) return -1
    const alpha = Math.asin(sphere.radius / d)
    return alpha / FIT <= this.maxEffective(aspect) ? alpha : -1
  }

  private spotY(k: number): number {
    const s = this.spots
    const y = s[k * 3 + 1]!
    const cover = this.coverAt
    if (!cover) return y
    const x = s[k * 3]!
    const z = s[k * 3 + 2]!
    const r = TREE_REACH
    const trees =
      cover(x, z) >= TREE_COVER ||
      cover(x + r, z) >= TREE_COVER ||
      cover(x - r, z) >= TREE_COVER ||
      cover(x, z + r) >= TREE_COVER ||
      cover(x, z - r) >= TREE_COVER
    return trees ? y + TREE_LIFT : y
  }

  private clearTo(k: number, target: Vector3): boolean {
    const s = this.spots
    const x0 = s[k * 3]!
    const y0 = this.spotY(k)
    const z0 = s[k * 3 + 2]!
    const cover = this.coverAt
    if (cover && this.canopyCheck) {
      const d = Math.hypot(target.x - x0, target.z - z0) || 1
      const n = this.canopyFull ? Math.floor((d - CANOPY_STOP) / CANOPY_EVERY) : TREE_CHECKS.length
      for (let i = 0; i < n; i++) {
        const f = (this.canopyFull ? 10 + i * CANOPY_EVERY : TREE_CHECKS[i]!) / d
        if (f >= 1) break
        const x = x0 + (target.x - x0) * f
        const z = z0 + (target.z - z0) * f
        if (cover(x, z) >= TREE_COVER && y0 + (target.y - y0) * f < this.groundAt(x, z) + CANOPY) return false
      }
    }
    // The last few samples are left out: the sight line meets the rails there.
    for (let i = 1; i < SIGHT_STEPS - 1; i++) {
      const f = i / SIGHT_STEPS
      const x = x0 + (target.x - x0) * f
      const z = z0 + (target.z - z0) * f
      if (y0 + (target.y - y0) * f < this.groundAt(x, z) + SIGHT_CLEARANCE) return false
    }
    return true
  }

  /** A point inside a tunnel counts as seen: no spot could see it. */
  private sight(k: number, points: readonly Vector3[], covered: number): number {
    let clear = 0
    for (let i = 0; i < points.length; i++) if ((covered >> i) & 1 || this.clearTo(k, points[i]!)) clear++
    return clear
  }

  /** How long a spot holds the train is estimated on straight track, in metres of travel, so it does not depend on speed. */
  private choose(sphere: Sphere, points: readonly Vector3[], covered: number, heading: Vector3, aspect: number, needSight: boolean): number {
    const s = this.spots
    let best = -1
    let bestScore = Infinity
    let framing = -1
    let framingScore = Infinity
    let nearest = 0
    let nearestD = Infinity
    // The nearest a spot can be and still frame the whole train.
    const closest = (sphere.radius * 1.02) / Math.sin(FIT * this.maxEffective(aspect))
    for (let k = 0; k < this.count; k++) {
      const dx = s[k * 3]! - sphere.center.x
      const dy = this.spotY(k) - sphere.center.y
      const dz = s[k * 3 + 2]! - sphere.center.z
      const d = Math.hypot(dx, dy, dz)
      if (d < nearestD && d > sphere.radius * 1.05) {
        nearestD = d
        nearest = k
      }
      if (k === this.current || this.angularRadius(k, sphere, aspect) < 0) continue
      const ahead = dx * heading.x + dz * heading.z
      const side = Math.sqrt(Math.max(d * d - ahead * ahead, 0))
      let reach: number
      if (ahead > 0 && side < closest) reach = ahead - Math.sqrt(closest * closest - side * side)
      else reach = ahead + Math.sqrt(Math.max(MAX_RANGE * MAX_RANGE - side * side, 0))
      const score = -reach + Math.max(0, d - COMFORT_RANGE) * 0.5
      if (score < framingScore) {
        framingScore = score
        framing = k
      }
      if (score < bestScore && this.sight(k, points, covered) === points.length) {
        bestScore = score
        best = k
      }
    }
    if (best >= 0 || needSight) return best
    return framing >= 0 ? framing : nearest
  }

  update(dt: number, camera: PerspectiveCamera, sphere: Sphere, points: readonly Vector3[], heading: Vector3, snap: boolean, tunnel: TunnelView | null = null): void {
    const aspect = camera.aspect
    this.held += dt
    this.sightTimer -= dt
    if (tunnel?.hidden) {
      if (tunnel.serial !== this.watched) {
        this.watched = tunnel.serial
        // A spot that sees the track past the exit over every tree on the
        // way; failing that, over the trees near the spot; failing that,
        // one the ground does not block, where trees may hide some of
        // the portal; failing that, one that at least frames the train
        // there, so the first frame the train shows never needs a cut.
        this.canopyFull = true
        let next = this.choose(tunnel.exit, tunnel.portal, 0, heading, aspect, true)
        this.canopyFull = false
        if (next < 0) next = this.choose(tunnel.exit, tunnel.portal, 0, heading, aspect, true)
        if (next < 0) {
          this.canopyCheck = false
          next = this.choose(tunnel.exit, tunnel.portal, 0, heading, aspect, true)
          this.canopyCheck = true
        }
        if (next < 0) next = this.choose(tunnel.exit, tunnel.portal, 0, heading, aspect, false)
        if (next !== this.current) {
          if (this.current >= 0) this.cuts++
          this.current = next
          snap = true
        }
        this.held = 0
        this.sightTimer = SIGHT_EVERY
      }
      this.aim(dt, camera, tunnel.exit, snap)
      return
    }
    const covered = tunnel ? tunnel.covered : 0
    // Out of frame, or no spot yet: a cut is needed, to the best there is.
    // Hidden only by ground: a cut only to a spot that does see the train,
    // or a tunnel would make the camera hop from one blind spot to the next.
    let cut = this.current < 0 || this.angularRadius(this.current, sphere, aspect) < 0
    let needSight = false
    if (!cut && this.sightTimer <= 0) {
      this.sightTimer = SIGHT_EVERY
      this.sightClear = this.sight(this.current, points, covered)
      // Held while two of the three points are in sight, so a bump of ground
      // hiding one end for a moment does not cause a cut. Once the spot has
      // been held a while, one hidden point is enough to look for a better one.
      if (this.sightClear < 2 || (this.held > HOLD && this.sightClear < points.length)) cut = needSight = true
    }
    if (cut) {
      const next = this.choose(sphere, points, covered, heading, aspect, needSight)
      if (next >= 0 && next !== this.current) {
        if (this.current >= 0) this.cuts++
        this.current = next
        this.held = 0
        this.sightTimer = SIGHT_EVERY
        snap = true
      }
    }
    this.aim(dt, camera, sphere, snap)
  }

  private aim(dt: number, camera: PerspectiveCamera, sphere: Sphere, snap: boolean): void {
    const aspect = camera.aspect
    const s = this.spots
    const k = this.current
    camera.position.set(s[k * 3]!, this.spotY(k), s[k * 3 + 2]!)
    camera.lookAt(sphere.center)

    const d = camera.position.distanceTo(sphere.center)
    const a = Math.asin(Math.min(sphere.radius / Math.max(d, 1e-3), 1))
    const want = this.verticalFor(Math.max(a / FILL, MIN_HALF_FOV), aspect)
    const least = this.verticalFor(a / FIT, aspect)
    this.halfFov = snap ? want : this.halfFov + (want - this.halfFov) * (1 - Math.exp(-dt / ZOOM_TAU))
    // Never narrower than the fit, whatever the easing says, so an
    // approaching train cannot outrun the zoom.
    if (this.halfFov < least) this.halfFov = least
    const top = this.verticalFor(this.maxEffective(aspect), aspect)
    if (this.halfFov > top) this.halfFov = top
    const fov = (2 * this.halfFov) / DEG
    if (Math.abs(camera.fov - fov) > 1e-4) {
      camera.fov = fov
      camera.updateProjectionMatrix()
    }
  }

  /** Negative when part of the sphere is outside the frame. Updates the camera's matrices. */
  margin(camera: PerspectiveCamera, sphere: Sphere): number {
    camera.updateMatrixWorld()
    this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.matrix)
    let least = Infinity
    // The near and far planes are left out: a train 2 m away or 60 km away
    // is not what "in frame" means here.
    for (let i = 0; i < 4; i++) {
      const m = this.frustum.planes[i]!.distanceToPoint(sphere.center) - sphere.radius
      if (m < least) least = m
    }
    return least
  }

  spotAt(k: number, out: Vector3): Vector3 {
    return out.set(this.spots[k * 3]!, this.spotY(k), this.spots[k * 3 + 2]!)
  }
}
