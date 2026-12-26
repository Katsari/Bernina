/**
 * The ibex and chamois herds, the dog beside the track between two stations,
 * and the wildlife (`wild.ts`). Each gait phase follows the distance moved,
 * so hooves keep to the ground; each body stands on a plane fitted under its
 * feet (`animals/stance.ts`).
 */
import { Vector3, type PerspectiveCamera, type Sphere } from 'three/webgpu'
import type { FoliageSite } from '../../foliage/placement'
import type { TrackLine } from '../../track/line'
import { GAIT, strideLength } from '../../animals/gait'
import { buildDogRoute, CHAMOIS_HERDS, CHAMOIS_PER_HERD, chamoisGround, dogGround, IBEX_HERDS, IBEX_PER_HERD, ibexGround, placeChamois, placeIbex } from '../../animals/placement'
import { Stance, type Feet, type GroundAt } from '../../animals/stance'
import type { LifeRules } from '../../life/rules'
import type { LifeReach } from '../../life/tiers'
import type { Draw } from './drawn'
import type { LifeModels } from './models'
import { feetOf } from './models/rig'
import { HERD_FLEE, HERD_WATCH, RockHerds } from './rock-herds'
import { Wildlife, type WildDraws, type WildSpecies } from './wild'

export { CHAMOIS_COUNT, IBEX_COUNT } from '../../animals/placement'

export type Species = 'ibex' | 'chamois' | 'dog' | WildSpecies

/** The ibex model is 1.06 m tall; a grown alpine ibex is about 1.3 m to the horn tips. */
const IBEX_SCALE = 1.2
const DOG_SCALE = 1

export const IBEX_WATCH = HERD_WATCH
export const IBEX_FLEE = HERD_FLEE
export const DOG_GREET = 40
const DOG_GREET_TIME = 4
const DOG_GREET_STOP = 4
const DOG_GREET_COOLDOWN = 20
export const DOG_TROT = 2.2
export const DOG_REST = 120

const DOG_ROUTE = 0
const DOG_GREETING = 1
const DOG_BACK = 2

/** Called when the dog barks at the flyer: metres away, and -1 left to 1 right of the view. */
export type Barker = (distance: number, pan: number) => void

export interface AnimalDraws extends WildDraws {
  ibex: Draw
  chamois: Draw
  dog: Draw
}

export interface AnimalSpot {
  x: number
  y: number
  z: number
  /** Largest height of a foot over (positive) or under (negative) the ground at the last draw, metres. */
  gap: number
}

function bounds(geometry: LifeModels['ibex']): { radius: number; centre: number } {
  if (!geometry.boundingSphere) geometry.computeBoundingSphere()
  const sphere = geometry.boundingSphere!
  return { radius: sphere.radius, centre: sphere.center.y }
}

export class Animals {
  readonly wild: Wildlife
  readonly ibex: RockHerds
  readonly chamois: RockHerds
  readonly dogPosition = new Vector3()
  barks = 0
  /** Largest foot gap of the dog at its last draw, metres. */
  dogGap = 0
  private site: FoliageSite | null = null
  private readonly dogDrawn: Draw
  private readonly dogFeet: Feet
  private readonly dogReach: number
  private readonly dogBounds: { radius: number; centre: number }
  private readonly dogStance = new Stance()
  private dogStride = 0
  private dogGait = 0
  private dogWag = 0

  private route: Float32Array = new Float32Array(0)
  private routeArc: Float32Array = new Float32Array(0)
  private routeLength = 0
  private dogClock = 0
  private dogMode = DOG_ROUTE
  private dogTimer = 0
  private dogCooldown = 0
  private dogYaw = 0
  private dogMoving = false
  private dogWasNear = false
  private dogLook = 0
  private dogLookTarget = 0
  private dogLookTimer = 0
  private readonly dogLeft = new Vector3()
  private readonly dogGoal = new Vector3()

  private time = 0
  private readonly flyer = new Vector3()
  private readonly right = new Vector3()

  constructor(models: LifeModels, draws: AnimalDraws, private readonly groundAt: GroundAt, private readonly bark: Barker = () => {}) {
    const rigs = models.rigs
    this.wild = new Wildlife(draws, feetOf(models.cow, rigs.cow, 1), feetOf(models.cowPied, rigs.cow, 1), rigs.cow.reach, groundAt)
    const ibex = bounds(models.ibex)
    this.ibex = new RockHerds(
      { name: 'ibex', perHerd: IBEX_PER_HERD, herds: IBEX_HERDS, scale: IBEX_SCALE, reach: rigs.ibex.reach, walk: 1.4, leash: 25, back: 0.5, ground: ibexGround, place: placeIbex },
      draws.ibex,
      feetOf(models.ibex, rigs.ibex, IBEX_SCALE),
      ibex.radius,
      ibex.centre,
      groundAt,
    )
    const chamois = bounds(models.chamois)
    this.chamois = new RockHerds(
      { name: 'chamois', perHerd: CHAMOIS_PER_HERD, herds: CHAMOIS_HERDS, scale: 1, reach: rigs.chamois.reach, walk: 1.8, leash: 30, back: 0.6, ground: chamoisGround, place: placeChamois },
      draws.chamois,
      feetOf(models.chamois, rigs.chamois, 1),
      chamois.radius,
      chamois.centre,
      groundAt,
    )
    this.dogDrawn = draws.dog
    this.dogFeet = feetOf(models.dog, rigs.dog, DOG_SCALE)
    this.dogReach = rigs.dog.reach * DOG_SCALE
    const dog = bounds(models.dog)
    this.dogBounds = { radius: dog.radius * DOG_SCALE, centre: dog.centre * DOG_SCALE }
  }

  private placeStage = 0

  get placed(): boolean {
    return this.site !== null
  }

  /**
   * One piece of the placing a call: the ibex, then the chamois, then the
   * dog's route, so no frame takes all three. Call once the full heights,
   * lakes and buildings are in, so the choice matches `npm run test:animals`.
   * @returns true once all are placed.
   */
  place(site: FoliageSite, line: TrackLine): boolean {
    const stage = this.placeStage++
    if (stage === 0) this.ibex.place(site)
    if (stage === 1) this.chamois.place(site)
    if (stage < 2) return false
    this.route = buildDogRoute(site, line)
    const n = this.route.length / 2
    this.routeArc = new Float32Array(n)
    for (let k = 1; k < n; k++) {
      this.routeArc[k] = this.routeArc[k - 1]! + Math.hypot(this.route[k * 2]! - this.route[k * 2 - 2]!, this.route[k * 2 + 1]! - this.route[k * 2 - 1]!)
    }
    this.routeLength = this.routeArc[n - 1]!
    this.site = site
    this.routePoint(this.dogClock, this.dogPosition)
    return true
  }

  get dogPeriod(): number {
    return 2 * (this.routeLength / DOG_TROT + DOG_REST)
  }

  /** Returns the facing along the route, +1 or -1, and 0 when resting. */
  private routePoint(t: number, out: Vector3): number {
    const leg = this.routeLength / DOG_TROT
    const period = this.dogPeriod
    let u = t % period
    if (u < 0) u += period
    let s: number
    let facing: number
    if (u < leg) {
      s = u * DOG_TROT
      facing = 1
    } else if (u < leg + DOG_REST) {
      s = this.routeLength
      facing = 0
    } else if (u < 2 * leg + DOG_REST) {
      s = this.routeLength - (u - leg - DOG_REST) * DOG_TROT
      facing = -1
    } else {
      s = 0
      facing = 0
    }
    // Binary search on arc length: 280 points, so eight steps.
    const arc = this.routeArc
    let lo = 0
    let hi = arc.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (arc[mid]! <= s) lo = mid
      else hi = mid
    }
    const span = arc[hi]! - arc[lo]! || 1
    const f = Math.min(Math.max((s - arc[lo]!) / span, 0), 1)
    const r = this.route
    out.x = r[lo * 2]! + (r[hi * 2]! - r[lo * 2]!) * f
    out.z = r[lo * 2 + 1]! + (r[hi * 2 + 1]! - r[lo * 2 + 1]!) * f
    out.y = this.groundAt(out.x, out.z)
    if (facing !== 0) {
      const dx = (r[hi * 2]! - r[lo * 2]!) * facing
      const dz = (r[hi * 2 + 1]! - r[lo * 2 + 1]!) * facing
      this.dogYaw = Math.atan2(dx, dz)
    }
    return facing
  }

  /** At 5 Hz. `right`: the view's right, a unit world vector, for the bark's pan. */
  think(flyer: Vector3, right: Vector3, rules: LifeRules, reach: LifeReach): void {
    this.wild.think(flyer, rules, reach.cows)
    if (!this.site) return
    this.flyer.copy(flyer)
    this.right.copy(right)
    this.ibex.think(flyer)
    this.chamois.think(flyer)

    // The dog: greet on the way in under 40 m, not while it stays close.
    const p = this.dogPosition
    const d = Math.hypot(p.x - flyer.x, p.y - flyer.y, p.z - flyer.z)
    const near = d < DOG_GREET
    if (near && !this.dogWasNear && this.dogMode === DOG_ROUTE && this.dogCooldown <= 0) {
      this.dogMode = DOG_GREETING
      this.dogTimer = DOG_GREET_TIME
      this.dogLeft.copy(p)
      this.barks++
      this.bark(d, this.panOf(p))
    }
    this.dogWasNear = near
    if (this.dogMode === DOG_GREETING) {
      this.dogGoal.set(flyer.x, 0, flyer.z)
      if (!this.stepAllowed(this.dogGoal)) this.dogGoal.copy(p)
    } else if (this.dogMode === DOG_BACK) {
      this.dogGoal.copy(this.dogLeft)
    }
  }

  private panOf(p: Vector3): number {
    const dx = p.x - this.flyer.x
    const dz = p.z - this.flyer.z
    const len = Math.hypot(dx, dz) || 1
    return (dx * this.right.x + dz * this.right.z) / len
  }

  /** Runs toward the flyer only when the whole way is allowed ground, so never across the track. */
  private stepAllowed(goal: Vector3): boolean {
    const p = this.dogPosition
    const dx = goal.x - p.x
    const dz = goal.z - p.z
    const len = Math.hypot(dx, dz)
    if (len < 0.01) return true
    for (let s = 1.5; s < len; s += 1.5) {
      if (!dogGround(this.site!, p.x + (dx / len) * s, p.z + (dz / len) * s)) return false
    }
    return dogGround(this.site!, goal.x, goal.z)
  }

  update(dt: number, camera: PerspectiveCamera, reach: LifeReach): void {
    this.wild.update(dt, camera, reach)
    const cam = camera.position
    this.ibex.update(dt, cam, reach.herds)
    this.chamois.update(dt, cam, reach.herds)
    this.dogDrawn.begin(cam)
    if (this.site) {
      this.time += dt
      this.updateDog(dt, this.dogPosition.distanceTo(cam) < reach.dog)
    }
    this.dogDrawn.end()
  }

  private updateDog(dt: number, drawn: boolean): void {
    const p = this.dogPosition
    this.dogCooldown -= dt
    if (this.dogMode === DOG_ROUTE) {
      this.dogClock += dt
      this.dogMoving = this.routePoint(this.dogClock, p) !== 0
    } else {
      this.dogTimer -= dt
      const dx = this.dogGoal.x - p.x
      const dz = this.dogGoal.z - p.z
      const len = Math.hypot(dx, dz)
      const stop = this.dogMode === DOG_GREETING ? DOG_GREET_STOP : 0.05
      this.dogMoving = len > stop
      if (this.dogMoving) {
        const step = Math.min(DOG_TROT * dt, len - stop)
        p.x += (dx / len) * step
        p.z += (dz / len) * step
        const target = Math.atan2(dx, dz)
        const diff = Math.atan2(Math.sin(target - this.dogYaw), Math.cos(target - this.dogYaw))
        this.dogYaw += diff * Math.min(1, dt * 6)
      } else if (this.dogMode === DOG_GREETING) {
        this.dogYaw = Math.atan2(this.flyer.x - p.x, this.flyer.z - p.z)
      }
      if (this.dogMode === DOG_GREETING && this.dogTimer <= 0) {
        this.dogMode = DOG_BACK
        this.dogGoal.copy(this.dogLeft)
      } else if (this.dogMode === DOG_BACK && len <= 0.1) {
        this.dogMode = DOG_ROUTE
        this.dogCooldown = DOG_GREET_COOLDOWN
      }
    }
    this.dogLookTimer -= dt
    if (this.dogLookTimer <= 0) {
      this.dogLookTarget = this.dogMoving ? 0 : Math.sin(this.time * 0.71) * 0.7
      this.dogLookTimer = 2.5 + 2 * Math.abs(Math.sin(this.time * 0.3))
    }
    this.dogLook += (this.dogLookTarget - this.dogLook) * Math.min(1, dt * 3)
    this.dogGait += ((this.dogMoving ? 1 : 0) - this.dogGait) * Math.min(1, dt * 5)
    if (this.dogGait > 0.01) this.dogStride += (2 * Math.PI * DOG_TROT * dt) / strideLength(this.dogReach, 1)
    this.dogWag += ((this.dogMode === DOG_GREETING ? 0.7 : 0.18) - this.dogWag) * Math.min(1, dt * 2)
    const stance = this.dogStance.fit(this.groundAt, this.dogFeet, p.x, p.z, this.dogYaw)
    p.y = stance.y
    this.dogGap = stance.gap
    if (!drawn) return
    const breath = this.dogMoving ? 0 : Math.sin(this.time * 1.7) * 0.006
    if (!this.dogDrawn.addTurned(p.x, p.y + breath, p.z, stance.quaternion, DOG_SCALE)) return
    this.dogDrawn.setPose(this.dogStride, this.dogGait, this.dogMoving ? 0.08 : -0.1, this.dogLook * (1 - this.dogGait), GAIT.trot, this.dogWag, 0, 0)
  }

  count(species: Species): number {
    if (species === 'ibex') return this.ibex.count
    if (species === 'chamois') return this.chamois.count
    if (species === 'dog') return 1
    return this.wild.count(species)
  }

  sphere(species: Species, index: number, out: Sphere): Sphere {
    if (species === 'ibex') return this.ibex.sphere(index, out)
    if (species === 'chamois') return this.chamois.sphere(index, out)
    if (species !== 'dog') return this.wild.sphere(species, index, out)
    out.center.copy(this.dogPosition)
    out.center.y += this.dogBounds.centre
    out.radius = this.dogBounds.radius
    return out
  }

  where(species: Species): AnimalSpot[] {
    if (species === 'ibex' || species === 'chamois') return this[species].list().map(({ x, y, z, gap }) => ({ x, y, z, gap }))
    if (species === 'dog') return [{ x: this.dogPosition.x, y: this.dogPosition.y, z: this.dogPosition.z, gap: this.dogGap }]
    return this.wild.where(species)
  }

  /** Four feet, x, y, z each, of every drawn animal of a species standing on them. */
  drawnFeet(species: Species): number[][] {
    if (species === 'eagle') return []
    if (species === 'cow') return this.wild.drawnFeet()
    if (species === 'dog') return this.dogDrawn.drawnFeet(this.dogFeet.map((v) => v / DOG_SCALE))
    const herd = this[species]
    return herd.drawn.drawnFeet(herd.feet.map((v) => v / herd.spec.scale))
  }

  setDogClock(seconds: number): void {
    this.dogClock = seconds
    this.dogMode = DOG_ROUTE
    if (this.site) this.routePoint(seconds, this.dogPosition)
  }

  restClock(station: 0 | 1): number {
    const leg = this.routeLength / DOG_TROT
    return station === 1 ? leg + DOG_REST / 2 : 2 * leg + DOG_REST * 1.5
  }

  /** Every drawn animal of each kind. */
  drawn(): Record<string, number> {
    return { ...this.wild.drawn(), ibex: this.ibex.drawn.count, chamois: this.chamois.drawn.count, dog: this.dogDrawn.count }
  }
}
