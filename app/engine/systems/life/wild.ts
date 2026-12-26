// Cows that graze head down, stroll on a four-beat walk, lie down and turn
// their heads to a low flyer; soaring and perched golden eagles; alpine
// choughs tumbling round the summits.
import { Frustum, Matrix4, Vector3, type PerspectiveCamera, type Sphere } from 'three/webgpu'
import type { FoliageSite } from '../../foliage/placement'
import { GAIT, strideLength } from '../../animals/gait'
import { boxFeet, Stance, type Feet, type GroundAt } from '../../animals/stance'
import type { TrackLine } from '../../track/line'
import type { LifeRules } from '../../life/rules'
import type { LifeReach } from '../../life/tiers'
import {
  CHOUGH_CLEARANCE,
  CHOUGHS_PER_FLOCK,
  cowGround,
  HERD_RADIUS,
  placeChoughs,
  placeCowHerds,
  placeEagles,
  type ChoughFlock,
  type CowHerd,
  type EagleCircle,
  type Perch,
} from '../../animals/wild-placement'
import type { Draw } from './drawn'

export type WildSpecies = 'cow' | 'eagle'

/** The draws the wildlife fills, one per body. */
export interface WildDraws {
  cows: Draw
  pied: Draw
  perched: Draw
  soaring: Draw
  choughs: Draw
}

/** A herd's bells as the sound of cowbells needs them: four cows carry one each. */
export interface BellHerd {
  x: number
  z: number
  y: number
  cows: { dx: number; dz: number; pitch: number; ring: number; phase: number }[]
  /** x, y, z of each bell cow, rewritten every frame the herd is near; the array stays the same. */
  live: Float32Array
}

const COW_WALK = 0.7
const COW_STRIDE_SHARE = 0.8
/** Head pitch while grazing, radians down. */
const COW_GRAZE_PITCH = 0.85
export const COW_CURIOUS = 25
const COW_GRAZE = 0
const COW_STROLL = 1
const COW_REST = 2
const COW_LOOK = 3


const EAGLE_SPEED = 12
const EAGLE_RADIUS = 1.1
const COW_SPHERE = { radius: 1.4, centre: 0.8 }

class Dice {
  private s: number
  constructor(seed: number) {
    this.s = seed >>> 0
  }
  next(): number {
    this.s = (Math.imul(this.s, 1664525) + 1013904223) >>> 0
    return this.s / 4294967296
  }
}

export class Wildlife {
  herds: CowHerd[] = []
  circles: EagleCircle[] = []
  perches: Perch[] = []
  flocks: ChoughFlock[] = []
  /** Four bells per herd, on its first four cows. */
  readonly bellHerds: BellHerd[] = []

  private site: FoliageSite | null = null
  private rules: LifeRules | null = null
  private time = 0
  private readonly dice = new Dice(20260924)
  private readonly flyer = new Vector3(0, 1e6, 0)

  private cowX = new Float32Array(0)
  private cowZ = new Float32Array(0)
  private cowY = new Float32Array(0)
  private cowYaw = new Float32Array(0)
  private cowMode = new Uint8Array(0)
  private cowTimer = new Float32Array(0)
  private cowTX = new Float32Array(0)
  private cowTZ = new Float32Array(0)
  private cowBreed = new Uint8Array(0)
  private cowStride = new Float32Array(0)
  private cowGait = new Float32Array(0)
  private cowPitch = new Float32Array(0)
  private cowHeadYaw = new Float32Array(0)
  /** First cow of each herd, then one past the last. */
  private herdStart = new Int32Array(1)

  private readonly stance = new Stance()
  /** A perched eagle's talons, a hand apart. */
  private readonly perchFeet = boxFeet(0.05, 0.03, -0.03)
  private cowGap = new Float32Array(0)
  private readonly perchGap = new Float32Array(8)

  private readonly projection = new Matrix4()
  private readonly frustum = new Frustum()
  private readonly eagle = new Vector3()

  /** Feet in model metres; `cowReach` the forward reach of a cow's foot, metres. */
  constructor(
    readonly draws: WildDraws,
    private readonly cowFeet: Feet,
    private readonly piedFeet: Feet,
    private readonly cowReach: number,
    private readonly groundAt: GroundAt,
  ) {}

  get placed(): boolean {
    return this.site !== null
  }

  private placeStage = 0

  /**
   * One piece of the placing a call: the cow herds, then the eagles, then
   * the choughs and the herds' state, so no frame takes all three.
   * @returns true once all are placed.
   */
  place(site: FoliageSite, line: TrackLine): boolean {
    const stage = this.placeStage++
    if (stage === 0) {
      this.herds = placeCowHerds(site)
      return false
    }
    if (stage === 1) {
      const eagles = placeEagles(site, line)
      this.circles = eagles.circles
      this.perches = eagles.perches
      return false
    }
    this.flocks = placeChoughs(site, line)

    let cows = 0
    this.herdStart = new Int32Array(this.herds.length + 1)
    this.herds.forEach((h, k) => {
      this.herdStart[k] = cows
      cows += h.cows.length / 3
    })
    this.herdStart[this.herds.length] = cows
    this.cowX = new Float32Array(cows)
    this.cowZ = new Float32Array(cows)
    this.cowY = new Float32Array(cows)
    this.cowYaw = new Float32Array(cows)
    this.cowMode = new Uint8Array(cows)
    this.cowTimer = new Float32Array(cows)
    this.cowTX = new Float32Array(cows)
    this.cowTZ = new Float32Array(cows)
    this.cowBreed = new Uint8Array(cows)
    this.cowStride = new Float32Array(cows)
    this.cowGait = new Float32Array(cows)
    this.cowPitch = new Float32Array(cows)
    this.cowHeadYaw = new Float32Array(cows)
    this.cowGap = new Float32Array(cows)
    this.bellHerds.length = 0
    this.herds.forEach((h, k) => {
      const live = new Float32Array(4 * 3)
      const base = 430 + this.dice.next() * 270
      const bells: BellHerd['cows'] = []
      for (let c = 0; c < h.cows.length / 3; c++) {
        const i = this.herdStart[k]! + c
        this.cowX[i] = h.cows[c * 3]!
        this.cowZ[i] = h.cows[c * 3 + 1]!
        this.cowYaw[i] = h.cows[c * 3 + 2]!
        this.cowY[i] = this.groundAt(this.cowX[i]!, this.cowZ[i]!)
        this.cowBreed[i] = h.breed[c]!
        this.cowTimer[i] = 1 + this.dice.next() * 10
        if (c < 4) bells.push({ dx: this.cowX[i]! - h.x, dz: this.cowZ[i]! - h.z, pitch: base * (0.9 + this.dice.next() * 0.22), ring: 0.8 + this.dice.next() * 0.4, phase: this.dice.next() * 100 })
      }
      this.bellHerds.push({ x: h.x, z: h.z, y: this.groundAt(h.x, h.z), cows: bells, live })
    })
    this.writeBells()
    this.site = site
    return true
  }

  private writeBells(): void {
    this.herds.forEach((_, k) => {
      const live = this.bellHerds[k]!.live
      for (let c = 0; c < 4; c++) {
        const i = this.herdStart[k]! + c
        live[c * 3] = this.cowX[i]!
        live[c * 3 + 1] = this.cowY[i]!
        live[c * 3 + 2] = this.cowZ[i]!
      }
    })
  }

  /** At 5 Hz: `reach` metres round the flyer, the cows choose what to do next. */
  think(flyer: Vector3, rules: LifeRules, reach: number, dt = 0.2): void {
    this.rules = rules
    const site = this.site
    if (!site) return
    this.flyer.copy(flyer)
    for (let h = 0; h < this.herds.length; h++) {
      const herd = this.herds[h]!
      if (!rules.cows || Math.hypot(herd.x - flyer.x, herd.z - flyer.z) > reach + 200) continue
      for (let i = this.herdStart[h]!; i < this.herdStart[h + 1]!; i++) this.thinkCow(site, herd, i, dt)
    }
  }

  private thinkCow(site: FoliageSite, herd: CowHerd, i: number, dt: number): void {
    const f = this.flyer
    const d = Math.hypot(this.cowX[i]! - f.x, this.cowZ[i]! - f.z)
    const low = f.y - this.cowY[i]! < 30
    if (d < COW_CURIOUS && low && this.cowMode[i] !== COW_REST) {
      this.cowMode[i] = COW_LOOK
      this.cowTimer[i] = 3
      return
    }
    this.cowTimer[i] = this.cowTimer[i]! - dt
    if (this.cowTimer[i]! > 0) return
    const roll = this.dice.next()
    if (roll < 0.35) {
      const a = this.dice.next() * Math.PI * 2
      const r = 3 + this.dice.next() * 9
      let tx = this.cowX[i]! + Math.cos(a) * r
      let tz = this.cowZ[i]! + Math.sin(a) * r
      if (Math.hypot(tx - herd.x, tz - herd.z) > HERD_RADIUS) {
        tx = this.cowX[i]! + (herd.x - this.cowX[i]!) * 0.3
        tz = this.cowZ[i]! + (herd.z - this.cowZ[i]!) * 0.3
      }
      if (cowGround(site, tx, tz)) {
        this.cowTX[i] = tx
        this.cowTZ[i] = tz
        this.cowMode[i] = COW_STROLL
        this.cowTimer[i] = 30
        return
      }
    }
    this.cowMode[i] = roll > 0.9 ? COW_REST : COW_GRAZE
    this.cowTimer[i] = this.cowMode[i] === COW_REST ? 40 + this.dice.next() * 60 : 6 + this.dice.next() * 14
  }

  update(dt: number, camera: PerspectiveCamera, reach: LifeReach): void {
    const rules = this.rules
    const d = this.draws
    for (const drawn of [d.cows, d.pied, d.perched, d.soaring, d.choughs]) drawn.begin(camera.position)
    if (this.site && rules) {
      this.time += dt
      camera.updateMatrixWorld()
      this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      this.frustum.setFromProjectionMatrix(this.projection)
      const cam = camera.position
      if (rules.cows) this.updateCows(dt, cam, reach.cows)
      this.updateEagles(cam, rules.eagles, reach)
      if (rules.choughs) this.updateChoughs(cam, reach.choughs)
    }
    for (const drawn of [d.cows, d.pied, d.perched, d.soaring, d.choughs]) drawn.end()
  }

  private updateCows(dt: number, cam: Vector3, draw: number): void {
    for (let h = 0; h < this.herds.length; h++) {
      const herd = this.herds[h]!
      if (Math.hypot(herd.x - cam.x, herd.z - cam.z) > draw + HERD_RADIUS) continue
      for (let i = this.herdStart[h]!; i < this.herdStart[h + 1]!; i++) this.updateCow(i, dt, cam, draw)
    }
    this.writeBells()
  }

  private updateCow(i: number, dt: number, cam: Vector3, draw: number): void {
    const mode = this.cowMode[i]!
    let x = this.cowX[i]!
    let z = this.cowZ[i]!
    let moving = false
    // The walk eases in and out; the pace and the stride follow it, so the hooves never skate.
    const gait = this.cowGait[i]!
    if (mode === COW_STROLL) {
      const dx = this.cowTX[i]! - x
      const dz = this.cowTZ[i]! - z
      const len = Math.hypot(dx, dz)
      if (len < 0.2) {
        this.cowMode[i] = COW_GRAZE
        this.cowTimer[i] = 5 + (i % 7)
      } else {
        const step = Math.min(len, COW_WALK * gait * dt)
        x += (dx / len) * step
        z += (dz / len) * step
        this.turn(this.cowYaw, i, Math.atan2(dx, dz), dt, 1.5)
        moving = true
      }
    }
    this.cowGait[i] = gait + ((moving ? 1 : 0) - gait) * Math.min(1, dt * 1.5)
    if (gait > 0.01) this.cowStride[i] = this.cowStride[i]! + (2 * Math.PI * COW_WALK * dt) / strideLength(this.cowReach, COW_STRIDE_SHARE)
    let yawTo = 0
    if (mode === COW_LOOK) {
      const toward = Math.atan2(this.flyer.x - x, this.flyer.z - z)
      const off = Math.atan2(Math.sin(toward - this.cowYaw[i]!), Math.cos(toward - this.cowYaw[i]!))
      yawTo = Math.max(-0.7, Math.min(0.7, off))
      // The body follows the head only when the flyer is well to the side.
      if (Math.abs(off) > 0.7) this.turn(this.cowYaw, i, toward, dt, 0.6)
    }
    const t = this.time + i * 1.7
    const pitchTo = mode === COW_GRAZE ? COW_GRAZE_PITCH + 0.08 * Math.sin(t * 0.8) : mode === COW_LOOK ? -0.12 : mode === COW_REST ? 0.1 : 0.15
    this.cowPitch[i] = this.cowPitch[i]! + (pitchTo * (1 - this.cowGait[i]!) - this.cowPitch[i]!) * Math.min(1, dt * 1.2)
    this.cowHeadYaw[i] = this.cowHeadYaw[i]! + (yawTo - this.cowHeadYaw[i]!) * Math.min(1, dt * 2)
    this.cowX[i] = x
    this.cowZ[i] = z
    // Read every frame: finer terrain arrives near the camera after placement.
    const stance = this.stance.fit(this.groundAt, this.cowBreed[i] ? this.piedFeet : this.cowFeet, x, z, this.cowYaw[i]!)
    this.cowGap[i] = stance.gap
    const y = (this.cowY[i] = stance.y)
    const d = Math.hypot(x - cam.x, y - cam.y, z - cam.z)
    const target = this.cowBreed[i] ? this.draws.pied : this.draws.cows
    if (d > draw || !target.inView(this.frustum, x, y + COW_SPHERE.centre, z, COW_SPHERE.radius)) return
    if (!target.addTurned(x, y, z, stance.quaternion, 1)) return
    target.setPose(this.cowStride[i]!, COW_STRIDE_SHARE * this.cowGait[i]!, this.cowPitch[i]!, this.cowHeadYaw[i]!, GAIT.walk, 0.3, 0, t)
  }

  eaglePosition(k: number, out: Vector3): number {
    const c = this.circles[k]!
    const a = c.phase + c.turn * this.time
    out.set(c.x + Math.cos(a) * c.radius, c.y + 25 * Math.sin(this.time * 0.05 + c.phase), c.z + Math.sin(a) * c.radius)
    // Velocity is d/da of the circle times the turn rate.
    return Math.atan2(-Math.sin(a) * c.turn, Math.cos(a) * c.turn)
  }

  private updateEagles(cam: Vector3, share: number, reach: LifeReach): void {
    const { soaring, perched } = this.draws
    const flying = Math.round(this.circles.length * share)
    const bank = Math.atan(EAGLE_SPEED * EAGLE_SPEED / (9.8 * 150))
    for (let k = 0; k < flying; k++) {
      const yaw = this.eaglePosition(k, this.eagle)
      const e = this.eagle
      if (e.distanceTo(cam) > reach.soaringEagles || !soaring.inView(this.frustum, e.x, e.y, e.z, 1.2)) continue
      // Inner wing down: the circle's centre lies on the eagle's +x side when it turns that way.
      const c = this.circles[k]!
      const side = (c.x - e.x) * Math.cos(yaw) - (c.z - e.z) * Math.sin(yaw)
      soaring.add(e.x, e.y, e.z, yaw, 0, side > 0 ? bank : -bank, 1)
    }
    for (let k = 0; k < this.perches.length; k++) {
      const p = this.perches[k]!
      const yaw = p.yaw + 0.6 * Math.sin(this.time * 0.21 + k)
      const stance = this.stance.fit(this.groundAt, this.perchFeet, p.x, p.z, yaw)
      this.perchGap[k] = stance.gap
      const y = stance.y
      if (Math.hypot(p.x - cam.x, y - cam.y, p.z - cam.z) > reach.perchedEagles) continue
      if (!perched.inView(this.frustum, p.x, y + 0.4, p.z, 0.8)) continue
      perched.addTurned(p.x, y, p.z, stance.quaternion, 1)
    }
  }

  private updateChoughs(cam: Vector3, draw: number): void {
    const choughs = this.draws.choughs
    for (let f = 0; f < this.flocks.length; f++) {
      const flock = this.flocks[f]!
      if (Math.hypot(flock.x - cam.x, flock.z - cam.z) > draw + 100) continue
      const fx = flock.x + 40 * Math.sin(this.time * 0.05 + f)
      const fz = flock.z + 40 * Math.cos(this.time * 0.043 + f * 2)
      for (let b = 0; b < CHOUGHS_PER_FLOCK; b++) {
        const r = 12 + ((b * 7.3) % 45)
        const w = (0.35 + ((b * 0.137) % 0.4)) * (b % 2 === 0 ? 1 : -1)
        const a = w * this.time + b * 2.1
        const x = fx + Math.cos(a) * r
        const z = fz + Math.sin(a) * r
        const y = flock.ground + CHOUGH_CLEARANCE + 10 + ((b * 13.7) % 45) + 8 * Math.sin(this.time * 0.7 + b)
        if (Math.hypot(x - cam.x, y - cam.y, z - cam.z) > draw || !choughs.inView(this.frustum, x, y, z, 0.5)) continue
        const yaw = Math.atan2(-Math.sin(a) * w, Math.cos(a) * w)
        const tumble = Math.max(0, Math.sin(this.time * 0.9 + b * 1.3) - 0.93) * 40
        choughs.add(x, y, z, yaw, 0.1 * Math.sin(this.time + b), (w > 0 ? 0.5 : -0.5) + tumble, 1)
      }
    }
  }

  private turn(yaw: Float32Array, i: number, target: number, dt: number, rate: number): void {
    const diff = Math.atan2(Math.sin(target - yaw[i]!), Math.cos(target - yaw[i]!))
    yaw[i] = yaw[i]! + diff * Math.min(1, dt * rate)
  }

  count(species: WildSpecies): number {
    const rules = this.rules
    if (!this.site || !rules) return 0
    if (species === 'cow') return rules.cows ? this.cowX.length : 0
    return Math.round(this.circles.length * rules.eagles) + this.perches.length
  }

  sphere(species: WildSpecies, k: number, out: Sphere): Sphere {
    if (species === 'cow') {
      out.center.set(this.cowX[k]!, this.cowY[k]! + COW_SPHERE.centre, this.cowZ[k]!)
      out.radius = COW_SPHERE.radius
    } else {
      const flying = Math.round(this.circles.length * (this.rules?.eagles ?? 0))
      if (k < flying) this.eaglePosition(k, out.center)
      else {
        const p = this.perches[k - flying]!
        out.center.set(p.x, this.groundAt(p.x, p.z) + 0.4, p.z)
      }
      out.radius = k < flying ? EAGLE_RADIUS : 0.6
    }
    return out
  }

  /** Cows and perched eagles, with the foot gap of each at its last draw. */
  where(species: WildSpecies): { x: number; y: number; z: number; gap: number }[] {
    const out: { x: number; y: number; z: number; gap: number }[] = []
    if (species === 'cow') for (let k = 0; k < this.cowX.length; k++) out.push({ x: this.cowX[k]!, y: this.cowY[k]!, z: this.cowZ[k]!, gap: this.cowGap[k]! })
    else this.perches.forEach((p, k) => out.push({ x: p.x, y: this.groundAt(p.x, p.z), z: p.z, gap: this.perchGap[k]! }))
    return out
  }

  cowState(k: number): { x: number; z: number; mode: number } {
    return { x: this.cowX[k]!, z: this.cowZ[k]!, mode: this.cowMode[k]! }
  }

  /** Feet of every drawn cow, world metres, x, y, z per foot. */
  drawnFeet(): number[][] {
    return [...this.draws.cows.drawnFeet(this.cowFeet), ...this.draws.pied.drawnFeet(this.piedFeet)]
  }

  drawn(): Record<string, number> {
    const d = this.draws
    return { cows: d.cows.count + d.pied.count, eagles: d.soaring.count, perched: d.perched.count, choughs: d.choughs.count }
  }
}
