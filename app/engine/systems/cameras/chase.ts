// A glide's height is raised until every sample clears the terrain and tree tops. The
// cubic climbs while the smoothstep has barely moved across, so a path that would cut
// a ridge rises first. Resting places read the floor 3 s ahead, so they climb before a hill.
import { Vector3 } from 'three'
import type { CoverAt, GroundAt } from './cinematic'
import type { TrainPose } from '../../train/pose'

/** The tallest spruce is about 26 m. */
const CANOPY = 27
/** Trees are placed from 0.12 up (`foliage/placement.ts`); the ramp round it keeps the floor from stepping. */
const CANOPY_FROM = 0.06
const CANOPY_FULL = 0.18
const TREE_CLEAR = 6

const PATH_CLEAR = 8
/** Over the world camera's 2 m near plane, so the ground is never sliced open. */
export const HARD_CLEAR = 4
const SAMPLES = 48
/** A start among trees or just outside a coach window would otherwise ask for a huge arc. */
const TREE_SKIP = 0.12
const END_SKIP = 0.03
const MAX_ARC = 500
/** Glide duration: base seconds plus seconds per metre of distance, and the longest. */
const GLIDE_BASE = 2
const GLIDE_PER_METRE = 1 / 300
const GLIDE_MAX = 5

const LOOK_AHEAD = [0.5, 1, 1.5, 2, 2.5, 3] as const

/**
 * Follow (F): a front three-quarter view of the train, as a railway
 * photographer stands. Metres from the middle car, the angle from the nose
 * round to the camera's side, metres over the middle car, and the chase time
 * constant in seconds.
 */
const FOLLOW_DISTANCE = 40
const FOLLOW_ANGLE = (45 * Math.PI) / 180
const FOLLOW_ABOVE = 7
const FOLLOW_TAU = 1.4
export const FOLLOW_FLOOR = 8

/** Train camera: distance behind the last car along the track, and height, in metres. */
const TRAIN_BEHIND = 60
const TRAIN_ABOVE = 25
const TRAIN_TAU = 1.1
const TRAIN_FLOOR = 8


function ease(dt: number, tau: number): number {
  return 1 - Math.exp(-dt / tau)
}

function smooth(t: number): number {
  const u = t < 0 ? 0 : t > 1 ? 1 : t
  return u * u * (3 - 2 * u)
}

function glideSeconds(distance: number): number {
  return Math.min(GLIDE_MAX, GLIDE_BASE + distance * GLIDE_PER_METRE)
}

export class Ground {
  /** A null `cover` means no trees. */
  constructor(
    readonly terrain: GroundAt,
    private readonly cover: CoverAt | null,
  ) {}

  top(x: number, z: number): number {
    const ground = this.terrain(x, z)
    if (!this.cover) return ground
    const c = this.cover(x, z)
    if (c <= CANOPY_FROM) return ground
    return ground + (c >= CANOPY_FULL ? CANOPY : (CANOPY * (c - CANOPY_FROM)) / (CANOPY_FULL - CANOPY_FROM))
  }

  floor(x: number, z: number, clear: number): number {
    const a = this.terrain(x, z) + clear
    const b = this.top(x, z) + TREE_CLEAR
    return a > b ? a : b
  }
}

export class Glide {
  constructor(private readonly ground: Ground) {}

  point(start: Vector3, end: Vector3, t: number, out: Vector3): Vector3 {
    const height = this.arcHeight(start, end)
    const across = t * t * (3 - 2 * t)
    const a = (1 - t) * (1 - t) * (1 - t)
    const b = 3 * t * (1 - t)
    const c = t * t * t
    return out.set(start.x + (end.x - start.x) * across, a * start.y + b * height + c * end.y, start.z + (end.z - start.z) * across)
  }

  /** True when it had to. */
  lift(p: Vector3, clear: number): boolean {
    const floor = this.ground.terrain(p.x, p.z) + clear
    if (p.y >= floor) return false
    p.y = floor
    return true
  }

  /** Starts from the higher end, so a descent comes last, over the place the camera is going to. */
  private arcHeight(start: Vector3, end: Vector3): number {
    let height = start.y > end.y ? start.y : end.y
    for (let i = 1; i < SAMPLES; i++) {
      const t = i / SAMPLES
      if (t < END_SKIP || t > 1 - END_SKIP) continue
      const across = t * t * (3 - 2 * t)
      const x = start.x + (end.x - start.x) * across
      const z = start.z + (end.z - start.z) * across
      const trees = t >= TREE_SKIP && t <= 1 - TREE_SKIP
      const floor = trees ? this.ground.top(x, z) + PATH_CLEAR : this.ground.terrain(x, z) + HARD_CLEAR
      const pull = 3 * t * (1 - t)
      const y = (1 - t) * (1 - t) * (1 - t) * start.y + pull * height + t * t * t * end.y
      if (y < floor) height += (floor - y) / pull
    }
    const cap = (start.y > end.y ? start.y : end.y) + MAX_ARC
    return height < cap ? height : cap
  }
}

abstract class Chaser {
  train = 0
  readonly target = new Vector3()
  /** Frames on which the camera had to be pushed up off its glide, and off its chase. The tests read them. */
  glidePushes = 0
  chasePushes = 0
  largestPush = 0
  private gliding = false
  private time = 0
  private duration = 0
  private readonly start = new Vector3()

  constructor(
    protected readonly pose: TrainPose,
    protected readonly ground: Ground,
    private readonly glide: Glide,
    private readonly tau: number,
    private readonly clear: number,
  ) {}

  begin(train: number, from: Vector3, snap: boolean, out: Vector3): void {
    this.train = train
    this.chosen(from)
    this.place(this.target)
    this.start.copy(from)
    this.time = 0
    this.duration = glideSeconds(from.distanceTo(this.target))
    this.gliding = !snap
    out.copy(snap ? this.target : from)
  }

  get entering(): boolean {
    return this.gliding
  }

  update(dt: number, out: Vector3): void {
    this.place(this.target)
    if (this.gliding) {
      this.time += dt
      const u = this.time / this.duration
      if (u >= 1) {
        this.gliding = false
        out.copy(this.target)
      } else {
        this.glide.point(this.start, this.target, smooth(u), out)
      }
      if (this.glide.lift(out, HARD_CLEAR)) this.glidePushes++
      return
    }
    out.lerp(this.target, ease(dt, this.tau))
    const floor = this.ground.floor(out.x, out.z, this.clear)
    if (out.y < floor) {
      if (floor - out.y > this.largestPush) this.largestPush = floor - out.y
      out.y = floor
      this.chasePushes++
    }
  }

  protected chosen(_from: Vector3): void {}

  protected abstract place(out: Vector3): void
}

export class Follow extends Chaser {
  private side = 1
  private readonly centre = new Vector3()
  private readonly along = new Vector3()
  private readonly probe = new Vector3()

  constructor(pose: TrainPose, ground: Ground, glide: Glide) {
    super(pose, ground, glide, FOLLOW_TAU, FOLLOW_FLOOR)
  }

  /** The point the camera frames: the middle car's centre. */
  aim(out: Vector3): Vector3 {
    return this.pose.carCentre(this.train, this.pose.middleCar(this.train), out)
  }

  /** A snapped start is put where the chase settles at the train's speed, so the framing holds once it runs. */
  override begin(train: number, from: Vector3, snap: boolean, out: Vector3): void {
    super.begin(train, from, snap, out)
    if (!snap) return
    const lag = this.pose.trains.positions[train]!.speed * FOLLOW_TAU
    this.pose.heading(train, this.along)
    out.x -= this.along.x * lag
    out.z -= this.along.z * lag
    const floor = this.ground.floor(out.x, out.z, FOLLOW_FLOOR)
    if (out.y < floor) out.y = floor
  }

  protected override chosen(from: Vector3): void {
    this.aim(this.centre)
    this.pose.heading(this.train, this.along)
    this.side = (from.x - this.centre.x) * -this.along.z + (from.z - this.centre.z) * this.along.x >= 0 ? 1 : -1
  }

  protected place(out: Vector3): void {
    const pos = this.pose.trains.positions[this.train]!
    // The chase settles a time constant behind a moving target.
    const ahead = Math.cos(FOLLOW_ANGLE) * FOLLOW_DISTANCE + pos.speed * FOLLOW_TAU
    const across = Math.sin(FOLLOW_ANGLE) * FOLLOW_DISTANCE * this.side
    this.aim(this.centre)
    this.pose.heading(this.train, this.along)
    out.set(this.centre.x + this.along.x * ahead - this.along.z * across, 0, this.centre.z + this.along.z * ahead + this.along.x * across)
    let y = this.centre.y + FOLLOW_ABOVE
    const here = this.ground.floor(out.x, out.z, FOLLOW_FLOOR)
    if (here > y) y = here
    const frame = this.pose.trains.frame
    for (let k = 0; k < LOOK_AHEAD.length; k++) {
      const arc = pos.middle + pos.direction * pos.speed * LOOK_AHEAD[k]!
      frame.point(arc, pos.direction, this.probe)
      frame.tangent(arc, pos.direction, this.along)
      const floor = this.ground.floor(this.probe.x + this.along.x * ahead - this.along.z * across, this.probe.z + this.along.z * ahead + this.along.x * across, FOLLOW_FLOOR)
      if (floor > y) y = floor
    }
    out.y = y
  }
}

export class Chase extends Chaser {
  private readonly probe = new Vector3()

  constructor(pose: TrainPose, ground: Ground, glide: Glide) {
    super(pose, ground, glide, TRAIN_TAU, TRAIN_FLOOR)
  }

  protected place(out: Vector3): void {
    this.pose.behind(this.train, TRAIN_BEHIND, out)
    let y = out.y + TRAIN_ABOVE
    const here = this.ground.floor(out.x, out.z, TRAIN_FLOOR)
    if (here > y) y = here
    const trains = this.pose.trains
    const pos = trains.positions[this.train]!
    const tail = pos.middle - pos.direction * (trains.table.units[this.train]!.length / 2 + TRAIN_BEHIND)
    for (let k = 0; k < LOOK_AHEAD.length; k++) {
      trains.frame.point(tail + pos.direction * pos.speed * LOOK_AHEAD[k]!, pos.direction, this.probe)
      const floor = this.ground.floor(this.probe.x, this.probe.z, TRAIN_FLOOR)
      if (floor > y) y = floor
    }
    out.y = y
  }
}
