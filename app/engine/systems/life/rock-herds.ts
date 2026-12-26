// Wild goats on rock and scree: the ibex and the chamois. Each herd keeps to
// its home, watches a flyer that comes near and walks off from one that
// comes too close.
import { Vector3, type Sphere } from 'three/webgpu'
import type { FoliageSite } from '../../foliage/placement'
import { GAIT, strideLength } from '../../animals/gait'
import type { HerdGround } from '../../animals/placement'
import { Stance, type Feet, type GroundAt } from '../../animals/stance'
import type { Draw } from './drawn'

export const HERD_WATCH = 60
export const HERD_FLEE = 15

const MODE_IDLE = 0
const MODE_WATCH = 1
const MODE_FLEE = 2
const MODE_RETURN = 3

export interface RockHerdSpec {
  name: string
  perHerd: number
  herds: number
  scale: number
  /** Forward reach of a foot at full stride, model metres. */
  reach: number
  /** Metres a second when walking off, and when walking back home. */
  walk: number
  back: number
  /** Metres from home past which an animal walks back. */
  leash: number
  ground: HerdGround
  place: (site: FoliageSite) => Float32Array
}

/** 0 below 0, rising smoothly to 1: a head held down for part of each cycle. */
function smoothPulse(v: number): number {
  const t = Math.min(1, Math.max(0, v * 1.6 - 0.3))
  return t * t * (3 - 2 * t)
}

export class RockHerds {
  readonly count: number
  readonly position: Float32Array
  readonly radius: number
  readonly centreHeight: number
  readonly stance = new Stance()
  private site: FoliageSite | null = null
  private readonly home: Float32Array
  private readonly yaw: Float32Array
  private readonly look: Float32Array
  private readonly lookTarget: Float32Array
  private readonly lookTimer: Float32Array
  private readonly mode: Uint8Array
  private readonly walkX: Float32Array
  private readonly walkZ: Float32Array
  private readonly phase: Float32Array
  private readonly stride: Float32Array
  private readonly gait: Float32Array
  /** Largest foot gap of each animal at its last draw, metres. */
  readonly gaps: Float32Array
  private readonly flyer = new Vector3()
  private time = 0

  /** `feet` in model metres; `radius` and `centre` the body's bounding sphere, model metres. */
  constructor(
    readonly spec: RockHerdSpec,
    readonly drawn: Draw,
    readonly feet: Feet,
    radius: number,
    centre: number,
    private readonly groundAt: GroundAt,
  ) {
    const n = (this.count = spec.perHerd * spec.herds)
    this.position = new Float32Array(n * 3)
    this.home = new Float32Array(n * 2)
    this.yaw = new Float32Array(n)
    this.look = new Float32Array(n)
    this.lookTarget = new Float32Array(n)
    this.lookTimer = new Float32Array(n)
    this.mode = new Uint8Array(n)
    this.walkX = new Float32Array(n)
    this.walkZ = new Float32Array(n)
    this.phase = new Float32Array(n)
    this.stride = new Float32Array(n)
    this.gait = new Float32Array(n)
    this.gaps = new Float32Array(n)
    this.radius = radius * spec.scale
    this.centreHeight = centre * spec.scale
  }

  get placed(): boolean {
    return this.site !== null
  }

  place(site: FoliageSite): void {
    const spots = this.spec.place(site)
    for (let k = 0; k < this.count; k++) {
      const x = spots[k * 3]!
      const z = spots[k * 3 + 1]!
      this.home[k * 2] = x
      this.home[k * 2 + 1] = z
      this.position[k * 3] = x
      this.position[k * 3 + 1] = this.groundAt(x, z)
      this.position[k * 3 + 2] = z
      this.yaw[k] = spots[k * 3 + 2]!
      // Spread the bobs and first head turns, so a herd never moves in step.
      this.phase[k] = (k * 2.399) % (Math.PI * 2)
      this.lookTimer[k] = 1 + (k % 5)
    }
    this.site = site
  }

  /** The first animal of each herd stands for the herd in distance tests. */
  herdCentre(h: number): { x: number; z: number } {
    const k = h * this.spec.perHerd
    return { x: this.home[k * 2]!, z: this.home[k * 2 + 1]! }
  }

  modeOf(k: number): number {
    return this.mode[k]!
  }

  think(flyer: Vector3): void {
    if (!this.site) return
    this.flyer.copy(flyer)
    const spec = this.spec
    for (let k = 0; k < this.count; k++) {
      const x = this.position[k * 3]!
      const z = this.position[k * 3 + 2]!
      const dx = x - flyer.x
      const dz = z - flyer.z
      // Height counts too: a flyer 200 m overhead is no threat.
      const d = Math.hypot(dx, flyer.y - this.position[k * 3 + 1]!, dz)
      let mode = this.mode[k]!
      if (d < HERD_FLEE || (mode === MODE_FLEE && d < HERD_FLEE * 1.8)) {
        mode = MODE_FLEE
        const len = Math.hypot(dx, dz) || 1
        this.steer(k, dx / len, dz / len, spec.walk)
      } else if (d < HERD_WATCH) {
        mode = MODE_WATCH
        this.walkX[k] = this.walkZ[k] = 0
      } else {
        const hx = this.home[k * 2]! - x
        const hz = this.home[k * 2 + 1]! - z
        const hd = Math.hypot(hx, hz)
        if (hd > spec.leash || (mode === MODE_RETURN && hd > 2)) {
          mode = MODE_RETURN
          this.steer(k, hx / hd, hz / hd, spec.back)
        } else {
          mode = MODE_IDLE
          this.walkX[k] = this.walkZ[k] = 0
        }
      }
      this.mode[k] = mode
    }
  }

  /** Tries six turns off the heading for allowed ground 2 m ahead; stops when none is. */
  private steer(k: number, dx: number, dz: number, speed: number): void {
    const x = this.position[k * 3]!
    const z = this.position[k * 3 + 2]!
    const base = Math.atan2(dx, dz)
    for (let t = 0; t < 7; t++) {
      // 0, +40, -40, +80, -80, +120, -120 degrees.
      const turn = t === 0 ? 0 : ((t + 1) >> 1) * (t % 2 === 1 ? 1 : -1) * 0.7
      const a = base + turn
      const sx = Math.sin(a)
      const sz = Math.cos(a)
      if (this.spec.ground(this.site!, x + sx * 2, z + sz * 2)) {
        this.walkX[k] = sx * speed
        this.walkZ[k] = sz * speed
        return
      }
    }
    this.walkX[k] = this.walkZ[k] = 0
  }

  /** `draw`: metres from a herd's home within which it is drawn. */
  update(dt: number, cam: Vector3, draw: number): void {
    this.drawn.begin(cam)
    if (this.site) {
      this.time += dt
      const spec = this.spec
      for (let h = 0; h < spec.herds; h++) {
        const first = h * spec.perHerd
        if (Math.hypot(this.home[first * 2]! - cam.x, this.home[first * 2 + 1]! - cam.z) > draw) continue
        for (let k = h * spec.perHerd; k < (h + 1) * spec.perHerd; k++) this.updateOne(k, dt)
      }
    }
    this.drawn.end()
  }

  private updateOne(k: number, dt: number): void {
    const spec = this.spec
    const o = k * 3
    const mode = this.mode[k]!
    let x = this.position[o]!
    let z = this.position[o + 2]!
    const moving = this.walkX[k] !== 0 || this.walkZ[k] !== 0
    const speed = Math.hypot(this.walkX[k]!, this.walkZ[k]!)
    // Ease into and out of the walk; the pace follows, so the hooves never skate.
    this.gait[k] = this.gait[k]! + ((moving ? 1 : 0) - this.gait[k]!) * Math.min(1, dt * 3)
    const pace = this.gait[k]!
    const trot = speed > 1 ? 1 : 0
    const share = trot ? 1 : 0.65
    if (pace > 0.01) {
      x += (this.walkX[k]! || 0) * pace * dt
      z += (this.walkZ[k]! || 0) * pace * dt
      this.stride[k] = this.stride[k]! + (2 * Math.PI * Math.max(speed, spec.back) * dt) / strideLength(spec.reach * spec.scale, share)
    }
    if (moving) {
      this.turnToward(k, Math.atan2(this.walkX[k]!, this.walkZ[k]!), dt, 4)
    } else if (mode === MODE_WATCH) {
      this.turnToward(k, Math.atan2(this.flyer.x - x, this.flyer.z - z), dt, 2.5)
    }
    this.lookTimer[k] = this.lookTimer[k]! - dt
    if (this.lookTimer[k]! <= 0) {
      const h = Math.sin(this.phase[k]! * 7.13 + this.time * 0.37)
      this.lookTarget[k] = mode === MODE_IDLE ? h * 0.9 : 0
      this.lookTimer[k] = 3 + 4 * Math.abs(Math.sin(this.phase[k]! + this.time))
    }
    this.look[k] = this.look[k]! + (this.lookTarget[k]! - this.look[k]!) * Math.min(1, dt * 2)
    const stance = this.stance.fit(this.groundAt, this.feet, x, z, this.yaw[k]!)
    this.gaps[k] = stance.gap
    const y = stance.y
    this.position[o] = x
    this.position[o + 1] = y
    this.position[o + 2] = z
    const t = this.time + this.phase[k]!
    const breath = mode === MODE_IDLE && pace < 0.1 ? Math.sin(t * 1.3) * 0.006 : 0
    const graze = mode === MODE_IDLE ? smoothPulse(Math.sin(t * 0.21)) * 0.95 * (1 - pace) : mode === MODE_WATCH ? -0.2 : 0
    if (!this.drawn.addTurned(x, y + breath, z, stance.quaternion, spec.scale)) return
    this.drawn.setPose(this.stride[k]!, share * pace, graze, this.look[k]! * (1 - pace), trot ? GAIT.trot : GAIT.walk, 0, 0, this.phase[k]!)
  }

  private turnToward(k: number, target: number, dt: number, rate: number): void {
    let diff = target - this.yaw[k]!
    diff = Math.atan2(Math.sin(diff), Math.cos(diff))
    this.yaw[k] = this.yaw[k]! + diff * Math.min(1, dt * rate)
  }

  sphere(k: number, out: Sphere): Sphere {
    const o = k * 3
    out.center.set(this.position[o]!, this.position[o + 1]! + this.centreHeight, this.position[o + 2]!)
    out.radius = this.radius
    return out
  }

  list(): { x: number; y: number; z: number; mode: number; gap: number }[] {
    return Array.from({ length: this.count }, (_, k) => ({
      x: this.position[k * 3]!,
      y: this.position[k * 3 + 1]!,
      z: this.position[k * 3 + 2]!,
      mode: this.mode[k]!,
      gap: this.gaps[k]!,
    }))
  }
}
