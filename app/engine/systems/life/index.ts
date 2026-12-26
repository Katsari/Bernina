/**
 * Animals and people along the line, staged once terrain, forests, houses,
 * and streets are loaded. Drawn near the camera (one draw per body kind)
 * from the model factory in `models/`.
 */
import { Vector3, type Mesh, type MeshStandardNodeMaterial } from 'three/webgpu'
import { uniform } from 'three/tsl'
import type { FoliageSite } from '../../foliage/placement'
import { lifeRules, type LifeConditions, type LifeRules } from '../../life/rules'
import { LifeSiteBuilder } from '../../life/site'
import { LIFE_CAPACITY, LIFE_CAPS, LIFE_REACH, type LifeTier } from '../../life/tiers'
import { createLifeMaterial } from '../../materials/nodes/life'
import type { MaterialHandle } from '../../materials/nodes/handle'
import type { WorldData } from '../../world-data'
import type { FrameContext, System, SystemContext } from '../system'
import { Animals, type AnimalDraws, type Species } from './animals'
import { Drawn, SplitDrawn } from './drawn'
import { disposeLifeModels, loadStandInModels, type LifeModels, type LoadLifeModels } from './models'
import { People, type PeopleDraws } from './people'
import { staticGroup } from '../static-group'
import { perFrame } from '../../materials/nodes/lib/per-frame'

/** Instances each draw of the herds, the dog and the birds holds. */
const CAPACITY = { ibex: 32, chamois: 12, dog: 1, perched: 4, soaring: 12, gliders: 8 }
/** ms of placing a frame under the loading screen. */
const HURRIED_PLACE_MS = 25
/** The animals whose drawn feet the stats measure against the ground. */
const SPECIES_ON_FEET: readonly Species[] = ['ibex', 'chamois', 'dog', 'cow']

export interface LifeOptions {
  /** False draws no life at all (`?life=0`), for timings. */
  enabled: boolean
  /** Seconds to hold the people's clock at (`?lifeAt=`), for fixed shots; null lets it run. */
  heldAt: number | null
  /** The bodies; the stand-ins by default. */
  models?: LoadLifeModels
}

type Stage = 'waiting' | 'site' | 'animals' | 'wild' | 'people' | 'placed' | 'failed' | 'off'

interface Live {
  models: LifeModels
  materials: MaterialHandle<MeshStandardNodeMaterial>[]
  /** Every single draw, the halves of the split ones included. */
  draws: Drawn[]
  splits: SplitDrawn[]
  animalDraws: AnimalDraws
  peopleDraws: PeopleDraws
  animals: Animals
  people: People
}

export class LifeSystem implements System {
  readonly name = 'life'
  private readonly group = staticGroup()
  /** Seconds the animals' tails and idle motions run on. */
  private readonly animalClock = perFrame(uniform(0))
  /** Seconds of the people's clock, held with `heldAt`. */
  private readonly peopleClock = perFrame(uniform(0))
  private context: SystemContext | null = null
  private live: Live | null = null
  private site: FoliageSite | null = null
  private siteBuilder: LifeSiteBuilder | null = null
  private stage: Stage
  private error = ''
  /** The longest placement stage so far, ms, and its name. */
  private slowest = { ms: 0, stage: '' }
  private disposed = false
  private loading: Promise<void> | null = null
  private rules: LifeRules = lifeRules({ season: 'summer', dayTime: 0.4, weather: 'clear' })
  private tier: LifeTier = 'high'
  private readonly right = new Vector3()
  private readonly options: LifeOptions

  constructor(options: LifeOptions = { enabled: true, heldAt: null }) {
    this.options = options
    this.group.name = 'life'
    this.stage = options.enabled ? 'waiting' : 'off'
  }

  /** The season, light dial and weather decide which kinds are out. */
  setConditions(conditions: LifeConditions): void {
    this.rules = lifeRules(conditions)
  }

  async init(context: SystemContext): Promise<void> {
    this.context = context
    context.scene.add(this.group)
    if (this.stage === 'off') return
    // Small files; they load while the terrain streams, and nothing waits on them.
    this.loading = (this.options.models ?? loadStandInModels)().then(
      (models) => {
        if (this.disposed) disposeLifeModels(models)
        else this.build(models)
      },
      (error: unknown) => this.fail(error),
    )
  }

  private fail(error: unknown): void {
    this.error = error instanceof Error ? error.message : String(error)
    this.stage = 'failed'
    console.error(`life failed: ${this.error}`)
  }

  private build(models: LifeModels): void {
    const context = this.context!
    const clock = this.animalClock
    const animal = createLifeMaterial(context.uniforms, { rig: 'quadruped', tint: 'none', clock, name: 'life-animals' })
    const person = createLifeMaterial(context.uniforms, { rig: 'human', tint: 'people', clock: this.peopleClock, name: 'life-people' })
    const bird = createLifeMaterial(context.uniforms, { rig: 'none', tint: 'instance', clock, name: 'life-birds' })
    const draws: Drawn[] = []
    const splits: SplitDrawn[] = []
    const draw = (body: LifeModels['ibex'], handle: MaterialHandle<MeshStandardNodeMaterial>, capacity: number, name: string, casts: boolean) => {
      const drawn = new Drawn(body, handle.material, capacity, name, casts)
      draws.push(drawn)
      this.group.add(drawn.mesh)
      return drawn
    }
    const split = (body: LifeModels['ibex'], handle: MaterialHandle<MeshStandardNodeMaterial>, capacity: number, name: string) => {
      const drawn = new SplitDrawn(body, handle.material, capacity, name)
      splits.push(drawn)
      draws.push(drawn.near, drawn.far)
      this.group.add(...drawn.meshes)
      return drawn
    }
    const cap = LIFE_CAPACITY
    const animalDraws: AnimalDraws = {
      ibex: split(models.ibex, animal, CAPACITY.ibex, 'life-ibex'),
      chamois: split(models.chamois, animal, CAPACITY.chamois, 'life-chamois'),
      dog: split(models.dog, animal, CAPACITY.dog, 'life-dog'),
      cows: split(models.cow, animal, cap.cows, 'life-cows'),
      pied: split(models.cowPied, animal, cap.piedCows, 'life-cows-pied'),
      perched: split(models.eagle, animal, CAPACITY.perched, 'life-eagles-perched'),
      soaring: draw(models.soaringEagle, bird, CAPACITY.soaring, 'life-eagles', false),
      choughs: draw(models.chough, bird, cap.choughs, 'life-choughs', false),
    }
    const peopleDraws: PeopleDraws = {
      hikers: models.hikers.map((body, k) => split(body.far, person, cap.people, `life-hikers-${k}`)),
      hikersNear: models.hikers.map((body, k) => draw(body.near, person, cap.peopleNear, `life-hikers-${k}-near`, true)),
      staff: models.staff.map((body, k) => split(body.far, person, cap.people, `life-staff-${k}`)),
      staffNear: models.staff.map((body, k) => draw(body.near, person, cap.peopleNear, `life-staff-${k}-near`, true)),
      gliders: draw(models.glider.far, bird, CAPACITY.gliders, 'life-paragliders', false),
      glidersNear: draw(models.glider.near, bird, CAPACITY.gliders, 'life-paragliders-near', true),
    }
    const ground = context.heightAt
    const animals = new Animals(models, animalDraws, ground, (distance, pan) => context.events.emit('dogBarked', { distance, pan }))
    const people = new People(peopleDraws, ground, this.options.heldAt)
    this.live = { models, materials: [animal, person, bird], draws, splits, animalDraws, peopleDraws, animals, people }
    this.applyTier(this.tier)
  }

  private applyTier(tier: LifeTier): void {
    this.tier = tier
    const live = this.live
    if (!live) return
    const caps = LIFE_CAPS[tier]
    for (const split of live.splits) split.shadowReach = LIFE_REACH[tier].shadows
    const { animalDraws: a, peopleDraws: p } = live
    a.cows.limit = caps.cows
    a.pied.limit = caps.piedCows
    a.choughs.limit = caps.choughs
    for (const drawn of [...p.hikers, ...p.staff]) drawn.limit = caps.people
    for (const drawn of [...p.hikersNear, ...p.staffNear]) drawn.limit = caps.peopleNear
  }

  /** Every heightmap tile, the forests, the houses and the streets: what placement reads. */
  private groundReady(data: WorldData): boolean {
    return data.forestReady && data.buildings !== null && data.streets !== null && data.tilesLoaded.every((loaded) => loaded === 1)
  }

  setCarHazard(x: number, z: number, active: boolean): void {
    this.live?.people.setCarHazard(x, z, active)
  }

  update(frame: FrameContext): void {
    const live = this.live
    if (!live) return
    if (this.context?.streaming.hurry) this.placeHurried(live)
    const reach = LIFE_REACH[this.tier]
    this.animalClock.value += frame.dt
    live.animals.update(frame.dt, frame.camera, reach)
    live.people.update(frame.dt, frame.camera, reach)
    this.peopleClock.value = live.people.time
  }

  tick(frame: FrameContext): void {
    const tier: LifeTier = frame.settings.tier === 'ultra' ? 'ultra' : 'high'
    if (tier !== this.tier) this.applyTier(tier)
    const live = this.live
    const data = this.context?.data
    if (!live || !data) return
    try {
      const stage = this.stage
      const started = performance.now()
      this.place(live, data)
      const ms = performance.now() - started
      if (ms > this.slowest.ms) this.slowest = { ms, stage }
    } catch (error) {
      this.fail(error)
      return
    }
    if (this.stage !== 'placed') return
    const camera = frame.camera
    this.right.setFromMatrixColumn(camera.matrixWorld, 0)
    live.animals.think(camera.position, this.right, this.rules, LIFE_REACH[this.tier])
    live.people.think(this.rules)
  }

  /** Under the loading screen placing runs every frame, as many pieces as fit in `HURRIED_PLACE_MS`. */
  private placeHurried(live: Live): void {
    const data = this.context?.data
    if (!data) return
    const until = performance.now() + HURRIED_PLACE_MS
    try {
      while (this.stage !== 'placed' && this.stage !== 'off' && this.stage !== 'failed' && performance.now() < until) {
        const before = this.stage
        this.place(live, data)
        if (before === 'waiting' && this.stage === 'waiting') return
      }
    } catch (error) {
      this.fail(error)
    }
  }

  /** One stage, or one piece of the site, a tick, so no frame takes all of the placing. */
  private place(live: Live, data: WorldData): void {
    switch (this.stage) {
      case 'waiting':
        if (this.groundReady(data)) this.stage = 'site'
        return
      case 'site':
        this.siteBuilder ??= new LifeSiteBuilder({ ...data, field: data.incoming ?? data.field, buildings: data.buildings!, streets: data.streets! })
        if (this.siteBuilder.step()) return
        this.site = this.siteBuilder.site
        this.siteBuilder = null
        this.stage = 'animals'
        return
      case 'animals':
        if (live.animals.place(this.site!, data.line)) this.stage = 'wild'
        return
      case 'wild':
        if (!live.animals.wild.place(this.site!, data.line)) return
        this.context!.events.emit('cowHerdsPlaced', { herds: live.animals.wild.bellHerds })
        this.stage = 'people'
        return
      case 'people':
        live.people.place(this.site!, data.line, data.streets, data.buildings?.metres('centres') ?? null)
        if (live.people.placed) this.stage = 'placed'
        return
      default:
        return
    }
  }

  get animals(): Animals | null {
    return this.live?.animals ?? null
  }

  get people(): People | null {
    return this.live?.people ?? null
  }

  get placed(): boolean {
    return this.stage === 'placed'
  }

  unsettled(): string[] {
    if (this.stage === 'off' || this.stage === 'failed' || this.stage === 'placed') return []
    return [this.live ? `life ${this.stage}` : 'life models']
  }

  settled(): boolean {
    return this.unsettled().length === 0
  }

  /**
   * Triangles the visible draws send, and with `shadows` what the casters
   * send over the three cascades.
   */
  private triangles(shadows: boolean): number {
    let total = 0
    for (const drawn of this.live?.draws ?? []) {
      if (!drawn.mesh.visible || (shadows && !drawn.mesh.castShadow)) continue
      total += drawn.triangles * drawn.count * (shadows ? 3 : 1)
    }
    return total
  }

  /** Worst height of a drawn foot over (positive) or under the ground, centimetres. */
  private footGap(): number {
    const animals = this.live?.animals
    const context = this.context
    if (!animals || !context) return 0
    let worst = 0
    for (const species of SPECIES_ON_FEET) {
      for (const feet of animals.drawnFeet(species)) {
        for (let k = 0; k < feet.length; k += 3) {
          const gap = feet[k + 1]! - context.heightAt(feet[k]!, feet[k + 2]!)
          if (Math.abs(gap) > Math.abs(worst)) worst = gap
        }
      }
    }
    return Math.round(worst * 1000) / 10
  }

  stats(): Record<string, number | string> {
    const live = this.live
    if (!live) return { lifeStage: this.stage, lifeError: this.error }
    const drawn = { ...live.animals.drawn(), ...live.people.drawn() }
    return {
      lifeStage: this.stage,
      lifeError: this.error,
      lifeTier: this.tier,
      cowsDrawn: drawn.cows ?? 0,
      ibexDrawn: drawn.ibex ?? 0,
      chamoisDrawn: drawn.chamois ?? 0,
      dogDrawn: drawn.dog ?? 0,
      eaglesDrawn: (drawn.eagles ?? 0) + (drawn.perched ?? 0),
      choughsDrawn: drawn.choughs ?? 0,
      hikersDrawn: drawn.hikers ?? 0,
      staffDrawn: drawn.staff ?? 0,
      peopleNearDrawn: drawn.peopleNear ?? 0,
      glidersDrawn: drawn.paragliders ?? 0,
      lifeDraws: live.draws.filter((d) => d.mesh.visible).length,
      lifeTriangles: this.triangles(false),
      lifeShadowTriangles: this.triangles(true),
      lifeFootGapCm: this.footGap(),
      dogBarks: live.animals.barks,
      lifeSlowestStageMs: Math.round(this.slowest.ms),
      lifeSlowestStage: this.slowest.stage,
    }
  }

  dispose(): void {
    this.disposed = true
    this.group.removeFromParent()
    const live = this.live
    this.live = null
    if (!live) return
    for (const drawn of live.draws) drawn.dispose()
    for (const material of live.materials) material.dispose()
    disposeLifeModels(live.models)
  }

  /** The meshes, for tests. */
  meshes(): Mesh[] {
    return this.live?.draws.map((d) => d.mesh) ?? []
  }

  /** Resolves once the bodies are loaded and the draws built, or loading failed. */
  ready(): Promise<void> {
    return this.loading ?? Promise.resolve()
  }
}
