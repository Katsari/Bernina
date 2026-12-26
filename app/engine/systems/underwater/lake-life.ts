/**
 * Life on and over the lake bed round a swimmer: fish, stonewort meadows,
 * pondweed, sunken logs and stones. Drawn only while the eye is under a
 * lake's surface, which from above hides them anyway; six draws then, none
 * in the air.
 */
import { Color } from 'three/webgpu'
import { createFishMaterial, createPlantMaterial, createStillBedMaterial, LAKE_LIFE_ATTRIBUTES } from '../../materials/nodes/lake-life'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { palette } from '../../palette'
import type { WaterKind } from '../../water/bathymetry'
import type { DepthAtlas } from '../../water/depth-atlas'
import { FishSchools, schoolPlans, TOP_SPEED, type FishKind, type LakeWater } from '../../underwater/fish-schools'
import { riverStoneGeometry } from '../water/stones'
import { staticGroup } from '../static-group'
import { InstancedDraw } from './instanced'
import { fishGeometry } from './models/fish-shape'
import { pondweedGeometry, stonewortGeometry, sunkenLogGeometry } from './models/lake-plants'

/** Metres round the swimmer the bed is dressed, and the cell each hash decides. */
const REACH = 30
const CELL = 1.5
const LOG_CELL = 7
/** Metres the swimmer moves before the bed is laid out again. */
const RELAYOUT = 6
const MOST = { stonewort: 320, pondweed: 110, stone: 90, log: 12, trout: 16, char: 40 }

/**
 * Per kind of water, the share of cells each plant takes and the depths it
 * grows at. Stoneworts carpet clear, nutrient-poor lakes from a metre or two
 * down to 10 m and more; pondweed stands in shallower, softer water; glacial
 * milk lets little light down, so its bed is mostly bare silt and stone.
 */
const GROWTH: Record<WaterKind, { stonewort: number; pondweed: number; stone: number; log: number; chara: [number, number]; weed: [number, number] }> = {
  clear: { stonewort: 0.7, pondweed: 0.12, stone: 0.05, log: 0.25, chara: [1.2, 14], weed: [0.8, 5] },
  milky: { stonewort: 0.12, pondweed: 0.02, stone: 0.22, log: 0.05, chara: [1, 5], weed: [0.8, 2.5] },
  moor: { stonewort: 0.12, pondweed: 0.35, stone: 0.02, log: 0.35, chara: [0.8, 4], weed: [0.5, 4] },
}

const BED_LAYOUT = [[LAKE_LIFE_ATTRIBUTES.bedPlace, 4], [LAKE_LIFE_ATTRIBUTES.bedSize, 3], [LAKE_LIFE_ATTRIBUTES.bedTint, 3]] as const
const FISH_LAYOUT = [[LAKE_LIFE_ATTRIBUTES.fishPlace, 4], [LAKE_LIFE_ATTRIBUTES.fishPose, 4], [LAKE_LIFE_ATTRIBUTES.fishVariant, 1]] as const
const BED_STRIDE = 10
const FISH_STRIDE = 9

function hash(a: number, b: number, c: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x1b873593)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h ^= h >>> 13
  return ((h >>> 0) % 100000) / 100000
}

/** Smooth patches about 12 m across, so plants grow in meadows with bare ground between. */
function meadow(x: number, z: number): number {
  const s = 12
  const i = Math.floor(x / s)
  const j = Math.floor(z / s)
  const fx = x / s - i
  const fz = z / s - j
  const u = fx * fx * (3 - 2 * fx)
  const v = fz * fz * (3 - 2 * fz)
  const a = hash(i, j, 5)
  const b = hash(i + 1, j, 5)
  const c = hash(i, j + 1, 5)
  const d = hash(i + 1, j + 1, 5)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

/** One frame of fish as drawn, for scripted checks. */
export interface FishFrame {
  /** Fish steps since the start, and the seconds the last one covered. */
  step: number
  dt: number
  /** Per drawn fish: x, y, z and the fish's index, as the GPU gets them. */
  fish: number[]
  /** Top speed of the fastest school here, m/s. */
  topSpeed: number
  /** Times the schools were built for a lake, schools moved home, and the closest such move to the swimmer, metres. */
  builds: number
  rehomes: number
  closestRehome: number
}

export class LakeLife {
  readonly group = staticGroup()
  private readonly fish: Record<FishKind, InstancedDraw>
  private readonly stonewort: InstancedDraw
  private readonly pondweed: InstancedDraw
  private readonly logs: InstancedDraw
  private readonly stones: InstancedDraw
  private readonly materials: { dispose(): void }[]
  private schools: FishSchools | null = null
  private lake = -1
  private laidX = Infinity
  private laidZ = Infinity
  private steps = 0
  private lastDt = 0
  private builds = 0
  private readonly drawnIds: Record<FishKind, Int16Array> = { trout: new Int16Array(MOST.trout), char: new Int16Array(MOST.char) }
  private readonly lakeRef = { k: -1 }
  private readonly water: LakeWater
  private readonly granite = new Color(palette.granite)
  private readonly algae = new Color(palette.lakeAlgae)
  private readonly colour = new Color()
  private readonly white = new Color(1, 1, 1)

  constructor(
    private readonly atlas: DepthAtlas,
    private readonly ground: (x: number, z: number) => number,
    private readonly names: readonly string[],
    frame: FrameUniforms,
  ) {
    this.group.name = 'lake-life'
    this.water = {
      bed: (x, z) => this.ground(x, z),
      surface: 0,
      shore: (x, z) => (this.lakeRef.k >= 0 ? this.atlas.shoreIn(this.lakeRef.k, x, z) : -Infinity),
    }
    const trout = createFishMaterial(frame, 'trout')
    const char = createFishMaterial(frame, 'char')
    const plants = createPlantMaterial(frame, 'lake-plants')
    const bed = createStillBedMaterial(frame, 'lake-bed')
    this.materials = [trout, char, plants, bed]
    this.fish = {
      trout: new InstancedDraw(fishGeometry('trout'), trout.material, FISH_LAYOUT, MOST.trout, 'fish-trout'),
      char: new InstancedDraw(fishGeometry('char'), char.material, FISH_LAYOUT, MOST.char, 'fish-char'),
    }
    this.stonewort = new InstancedDraw(stonewortGeometry(), plants.material, BED_LAYOUT, MOST.stonewort, 'stonewort')
    this.pondweed = new InstancedDraw(pondweedGeometry(), plants.material, BED_LAYOUT, MOST.pondweed, 'pondweed')
    this.logs = new InstancedDraw(sunkenLogGeometry(), bed.material, BED_LAYOUT, MOST.log, 'sunken-logs')
    this.stones = new InstancedDraw(riverStoneGeometry(0), bed.material, BED_LAYOUT, MOST.stone, 'lake-stones')
    for (const draw of this.draws) this.group.add(draw.mesh)
    this.group.visible = false
  }

  private get draws(): InstancedDraw[] {
    return [this.fish.trout, this.fish.char, this.stonewort, this.pondweed, this.logs, this.stones]
  }

  /**
   * Every frame. Allocates nothing but when the eye enters a new lake.
   * @param lake Index into `atlas.rects` of the lake the eye is in, or -1.
   */
  update(dt: number, x: number, z: number, lake: number, diving: boolean): void {
    const show = lake >= 0 && diving
    this.group.visible = show
    if (!show) return
    if (lake !== this.lake) {
      this.lake = lake
      this.lakeRef.k = lake
      const rect = this.atlas.rects[lake]!
      this.water.surface = rect.surface
      this.schools = new FishSchools(schoolPlans(this.names[rect.lake] ?? '', false), rect.lake + 1)
      this.schools.place(this.water, x, z)
      this.builds++
      this.laidX = Infinity
    }
    if (Math.hypot(x - this.laidX, z - this.laidZ) > RELAYOUT) {
      this.layoutBed(x, z)
      this.laidX = x
      this.laidZ = z
    }
    this.schools!.step(dt, this.water, x, z)
    if (dt > 0) {
      this.steps++
      this.lastDt = dt
    }
    this.writeFish()
  }

  private writeFish(): void {
    const s = this.schools!
    let trout = 0
    let char = 0
    for (let k = 0; k < s.count; k++) {
      if (!s.active(s.school[k]!)) continue
      const kind = s.kind[k]!
      const draw = this.fish[kind]
      const n = kind === 'trout' ? trout : char
      if (n >= draw.capacity) continue
      const a = draw.buffer.array as Float32Array
      const o = n * FISH_STRIDE
      a[o] = s.position[k * 3]!
      a[o + 1] = s.position[k * 3 + 1]!
      a[o + 2] = s.position[k * 3 + 2]!
      a[o + 3] = s.length[k]!
      a[o + 4] = s.yaw[k]!
      a[o + 5] = s.pitch[k]!
      a[o + 6] = s.phase[k]!
      a[o + 7] = s.beat[k]!
      a[o + 8] = s.variant[k]!
      this.drawnIds[kind][n] = k
      if (kind === 'trout') trout++
      else char++
    }
    this.fish.trout.finish(trout)
    this.fish.char.finish(char)
  }

  private layoutBed(x: number, z: number): void {
    const rect = this.atlas.rects[this.lake]!
    const growth = GROWTH[rect.water]
    const surface = rect.surface
    let chara = 0
    let weed = 0
    let stones = 0
    let logs = 0
    const i0 = Math.floor((x - REACH) / CELL)
    const i1 = Math.floor((x + REACH) / CELL)
    const j0 = Math.floor((z - REACH) / CELL)
    const j1 = Math.floor((z + REACH) / CELL)
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const px = (i + hash(i, j, 1)) * CELL
        const pz = (j + hash(i, j, 2)) * CELL
        const dx = px - x
        const dz = pz - z
        if (dx * dx + dz * dz > REACH * REACH) continue
        if (this.atlas.shoreIn(this.lake, px, pz) < 1.5) continue
        const bed = this.ground(px, pz)
        const depth = surface - bed
        if (depth < 0.5) continue
        const pick = hash(i, j, 3)
        const patch = meadow(px, pz)
        const turn = hash(i, j, 4) * Math.PI * 2
        const size = 0.7 + 0.6 * hash(i, j, 6)
        if (depth >= growth.chara[0] && depth <= growth.chara[1] && patch > 0.35 && pick < growth.stonewort && chara < MOST.stonewort) {
          // Meadows grow thicker and taller in their middles.
          const grown = size * (1.2 + 0.8 * patch)
          put(this.stonewort, chara++, px, bed - 0.03, pz, turn, grown, grown * (0.8 + 0.5 * patch), grown, this.white)
        } else if (depth >= growth.weed[0] && depth <= growth.weed[1] && pick > 1 - growth.pondweed && weed < MOST.pondweed) {
          // Pondweed reaches up toward the light, never out of the water.
          const tall = Math.min(size * (0.8 + depth * 0.25), (depth - 0.3) / 1.2)
          if (tall > 0.25) put(this.pondweed, weed++, px, bed - 0.03, pz, turn, size, tall, size, this.white)
        } else if (hash(i, j, 7) < growth.stone * (depth < 6 ? 2 : 1) && stones < MOST.stone) {
          const r = 0.12 + 0.4 * hash(i, j, 8) ** 2
          // The stone's own colours are granite; the tint shades it and, but in glacial milk, greens it with algae.
          const film = rect.water === 'milky' ? 0 : 0.2 * hash(i, j, 11)
          const shade = 0.75 + 0.35 * hash(i, j, 10)
          const { algae, granite } = this
          this.colour.setRGB(
            shade * (1 + (algae.r / granite.r - 1) * film),
            shade * (1 + (algae.g / granite.g - 1) * film),
            shade * (1 + (algae.b / granite.b - 1) * film),
          )
          put(this.stones, stones++, px, bed - r * 0.25, pz, turn, r * (1 + hash(i, j, 9) * 0.6), r, r, this.colour)
        }
      }
    }
    const l0 = Math.floor((x - REACH) / LOG_CELL)
    const l1 = Math.floor((x + REACH) / LOG_CELL)
    const m0 = Math.floor((z - REACH) / LOG_CELL)
    const m1 = Math.floor((z + REACH) / LOG_CELL)
    for (let m = m0; m <= m1 && logs < MOST.log; m++) {
      for (let l = l0; l <= l1 && logs < MOST.log; l++) {
        if (hash(l, m, 21) > growth.log * 0.2) continue
        const px = (l + hash(l, m, 22)) * LOG_CELL
        const pz = (m + hash(l, m, 23)) * LOG_CELL
        if ((px - x) ** 2 + (pz - z) ** 2 > REACH * REACH) continue
        if (this.atlas.shoreIn(this.lake, px, pz) < 3) continue
        const bed = this.ground(px, pz)
        if (surface - bed < 1.2) continue
        const s = 0.7 + 0.6 * hash(l, m, 24)
        // Half sunk into the soft bed.
        put(this.logs, logs++, px, bed - 0.08 * s, pz, hash(l, m, 25) * Math.PI * 2, s, s, s, this.white)
      }
    }
    this.stonewort.finish(chara)
    this.pondweed.finish(weed)
    this.logs.finish(logs)
    this.stones.finish(stones)
  }

  /** Where each drawn fish is, as the GPU gets it. Allocates; for scripted checks only. */
  drawnFish(): FishFrame {
    const fish: number[] = []
    const s = this.schools
    if (this.group.visible) {
      for (const kind of ['trout', 'char'] as const) {
        const draw = this.fish[kind]
        const a = draw.buffer.array as Float32Array
        for (let n = 0; n < draw.count; n++) fish.push(a[n * FISH_STRIDE]!, a[n * FISH_STRIDE + 1]!, a[n * FISH_STRIDE + 2]!, this.drawnIds[kind][n]!)
      }
    }
    return {
      step: this.steps,
      dt: this.lastDt,
      fish,
      topSpeed: s ? Math.max(...s.plans.map((p) => p.cruise)) * TOP_SPEED : 0,
      builds: this.builds,
      rehomes: s ? s.respawns : 0,
      closestRehome: s ? s.closestRehome : Infinity,
    }
  }

  stats(): Record<string, number> {
    const shown = this.group.visible
    const draws = this.draws.filter((d) => shown && d.mesh.visible)
    return {
      fishDrawn: shown ? this.fish.trout.count + this.fish.char.count : 0,
      lakePlants: shown ? this.stonewort.count + this.pondweed.count : 0,
      lakeLogs: shown ? this.logs.count : 0,
      lakeStones: shown ? this.stones.count : 0,
      lakeLifeDraws: draws.length,
      lakeLifeTriangles: draws.reduce((n, d) => n + d.triangles, 0),
    }
  }

  dispose(): void {
    for (const draw of this.draws) draw.dispose()
    for (const handle of this.materials) handle.dispose()
    this.group.removeFromParent()
  }
}

function put(draw: InstancedDraw, n: number, x: number, y: number, z: number, turn: number, sx: number, sy: number, sz: number, tint: Color): void {
  const a = draw.buffer.array as Float32Array
  const o = n * BED_STRIDE
  a[o] = x
  a[o + 1] = y
  a[o + 2] = z
  a[o + 3] = turn
  a[o + 4] = sx
  a[o + 5] = sy
  a[o + 6] = sz
  a[o + 7] = tint.r
  a[o + 8] = tint.g
  a[o + 9] = tint.b
}
