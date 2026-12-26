/**
 * The 20 m terrain grid cannot draw a bank a metre high, so each side of a
 * ribbon gets its own strip, built a cell at a time near the camera. It never
 * stands in water, on a road or on the track. Stones lie on the banks and in
 * the channel, many in white water and bends, few in calm reaches.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Euler,
  InstancedMesh,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
} from 'three/webgpu'
import { createBankMaterial, createRiverStoneMaterial, BANK_ATTRIBUTE } from '../../materials/nodes/banks'
import type { MaterialHandle } from '../../materials/nodes/handle'
import type { MeshStandardNodeMaterial } from 'three/webgpu'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { palette } from '../../palette'
import type { TrackLine } from '../../track/line'
import { SLIM, WATERWAY, isSlim, slimBankReach, slimBankRise, slimShape, slimUnder, waterwayDepth } from '../../water/river-width'
import { bankRun, channelFreeboard, channelProfile, type ChannelPlan } from '../../water/channel'
import { TrackNear, waterAt, type DrawnGround, type RiverRibbon } from '../../water/rivers'
import { BANK_FADE_TO, CHANNEL_BOULDER, channelBoulder } from '../../water/surface'
import { MOSSY_SHAPES, riverStoneGeometry, STONE_SHAPES } from './stones'
import { whiteWaterAt } from '../../water/white-water'
import { staticGroup } from '../static-group'
import { fitBounds } from '../../bounds'

const CELL = 1000
const SHOW = BANK_FADE_TO + 40
const BUILD = SHOW + 350
/** Cross-sections one streaming step adds to a bank. */
const SECTIONS_PER_STEP = 16
const FREE = SHOW + 1100
const STONE_DISTANCE = 300
/** Per stone shape. Fast reaches hold most of them; calm ones a stone every 60 m or so. */
const MAX_STONES = 900
/** x, y, z, radius, yaw, tone, shape and a seed per stone. */
const STONE_FIELDS = 8
const PROFILE = [0, 0, 0.45, 1, 0, 0.5, 1, 1]
const ACROSS = PROFILE.length
/** A slim stream's bank, as shares of `slimBankReach` out from the water's edge; the last vertex lies on the ground past it. */
const SLIM_PROFILE = [0, 0, 0.1, 0.2, 0.47, 0.73, 1, 1.2]
/** Largest bank pebble of a slim stream, in calm and in white water, in metres. */
const SLIM_STONE = [0.1, 0.22] as const
/** Height of the strip over the ground where the ground is higher than the bank's shape, in metres. */
const OVER_GROUND = 0.07
/** Height over the water of the bank where the land beside it lies lower, in metres. */
const LOW_BANK = 0.1
/** Height of a cut bank over the ground drawn under it, where the patch's cut is coarser than the bank's, in metres. */
const CUT_OVER_GROUND = 0.03
/** How far a bank stays under any water it would reach into, in metres. */
const UNDER_WATER = 0.1
/** Metres either side along the flow the ground is also sampled, so a bump between two sections stays under the strip. */
const ALONG_SAMPLE = 2.2

export type LakeSurface = (x: number, z: number) => number
export type KeepOff = (x: number, z: number) => boolean

interface Cell {
  x0: number
  z0: number
  entries: { ribbon: RiverRibbon; sections: number[] }[]
  mesh: Mesh | null
  /** `STONE_FIELDS` numbers per stone. */
  stones: Float32Array | null
  distance: number
  dirty: boolean
}

interface Job {
  cell: Cell
  entry: number
  next: number
  pos: number[]
  bank: number[]
  index: number[]
  stones: number[]
  rings: Map<number, number>
}

/**
 * Per kind, in metres: the bank's height over the water, the run of its
 * steep face, how far its top may run on before the ground reaches it, how
 * far under the top the ground may lie for the top to run on over it (lower
 * ground, as on the downhill side of a slope, ends the top at once, so the
 * bank never stands as a dyke), the drop from the top to the ground, and
 * the largest bank stone's radius in calm and in white water.
 */
const SHAPE = [
  { lip: (bank: number, half: number) => Math.min(bank, 0.35 + 0.05 * half), run: (half: number) => 1.1 + 0.12 * half, plateau: 3, dip: 0.4, drop: 1.6, stone: [0.5, 1.2] },
  { lip: (bank: number) => bank, run: () => 0.45, plateau: 0.8, dip: 0.2, drop: 0.7, stone: [0.2, 0.45] },
]

/** Bank stones per metre of each bank: a few in calm water, many in white water and on the outside of bends. */
const STONES_CALM = 0.015
const STONES_WHITE = 0.22
const STONES_BEND = 0.07


function hash(a: number, b: number, c = 0): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x1b873593)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h ^= h >>> 13
  return ((h >>> 0) % 100000) / 100000
}

export class RiverBanks {
  readonly group = staticGroup()
  private readonly material: MaterialHandle<MeshStandardNodeMaterial>
  private readonly stoneMaterial: MaterialHandle<MeshStandardNodeMaterial>
  private readonly cells = new Map<number, Cell>()
  private readonly stoneMeshes: InstancedMesh[] = []
  private readonly track: TrackNear | null
  private job: Job | null = null
  private stoneKey = ''
  private readonly at = { x: 0, z: 0 }
  private readonly scratch = { m: new Matrix4(), q: new Quaternion(), p: new Vector3(), s: new Vector3(), c: new Color(), e: new Euler() }

  constructor(
    frame: FrameUniforms,
    private readonly ribbons: RiverRibbon[],
    private readonly ground: DrawnGround,
    private readonly lakeSurface: LakeSurface,
    line: TrackLine | null,
    private readonly keepOff: KeepOff | null = null,
    /** Where the ground is cut for the water, the banks draw the cut instead of a lip over the ground. */
    private readonly channels: Pick<ChannelPlan, 'weight' | 'surface' | 'natural'> | null = null,
  ) {
    this.group.name = 'river-banks'
    this.material = createBankMaterial(frame)
    this.track = line ? new TrackNear(line) : null
    for (const ribbon of ribbons) {
      const n = ribbon.widths.length
      for (let s = 0; s < n; s++) {
        const cx = Math.floor(ribbon.centres[s * 2]! / CELL)
        const cz = Math.floor(ribbon.centres[s * 2 + 1]! / CELL)
        const key = cx * 10007 + cz
        let cell = this.cells.get(key)
        if (!cell) this.cells.set(key, (cell = { x0: cx * CELL, z0: cz * CELL, entries: [], mesh: null, stones: null, distance: Infinity, dirty: false }))
        let entry = cell.entries[cell.entries.length - 1]
        if (!entry || entry.ribbon !== ribbon) cell.entries.push((entry = { ribbon, sections: [] }))
        entry.sections.push(s)
      }
    }
    this.stoneMaterial = createRiverStoneMaterial(frame)
    for (let k = 0; k < STONE_SHAPES; k++) {
      const mesh = new InstancedMesh(riverStoneGeometry(k), this.stoneMaterial.material, MAX_STONES)
      mesh.name = 'river-stones'
      mesh.count = 0
      mesh.frustumCulled = false
      mesh.setColorAt(0, new Color())
      mesh.receiveShadow = true
      this.stoneMeshes.push(mesh)
      this.group.add(mesh)
    }
  }

  heightsChanged(x0: number, z0: number, x1: number, z1: number): void {
    for (const cell of this.cells.values()) {
      if (!cell.mesh) continue
      if (cell.x0 + CELL < x0 - 50 || cell.x0 > x1 + 50 || cell.z0 + CELL < z0 - 50 || cell.z0 > z1 + 50) continue
      cell.dirty = true
    }
  }

  /** The 5 Hz timer. */
  update(x: number, z: number): void {
    const near: Cell[] = []
    for (const cell of this.cells.values()) {
      cell.distance = Math.hypot(Math.max(cell.x0 - x, 0, x - cell.x0 - CELL), Math.max(cell.z0 - z, 0, z - cell.z0 - CELL))
      if (cell.mesh) {
        cell.mesh.visible = cell.distance < SHOW
        if (cell.distance > FREE) this.free(cell)
      }
      if (cell.distance < STONE_DISTANCE) near.push(cell)
    }
    if (!this.job) this.startNearest()
    const key = near
      .filter((c) => c.stones)
      .map((c) => `${c.x0},${c.z0}`)
      .join(';')
    if (key !== this.stoneKey) {
      this.stoneKey = key
      this.placeStones(near)
    }
  }

  /** One small piece of the bank being built; true while more is waiting. For `Streamer.schedule`. */
  step(): boolean {
    const job = this.job
    if (!job) return false
    const entry = job.cell.entries[job.entry]
    if (!entry) {
      this.finish(job)
      this.job = null
      this.startNearest()
      return this.job !== null
    }
    const end = Math.min(job.next + SECTIONS_PER_STEP, entry.sections.length)
    while (job.next < end) this.addSection(job, entry.ribbon, entry.sections[job.next++]!)
    if (job.next >= entry.sections.length) {
      job.entry++
      job.next = 0
      job.rings.clear()
    }
    return true
  }

  /** True while a cell is being built or waits to be. */
  get busy(): boolean {
    return this.job !== null
  }

  /** The nearest cell in reach that has no bank or an outdated one; distances are from the last `update`. */
  private startNearest(): void {
    let best: Cell | null = null
    for (const cell of this.cells.values()) {
      if (cell.distance > BUILD || (cell.mesh && !cell.dirty)) continue
      if (!best || cell.distance < best.distance) best = cell
    }
    if (best) this.start(best)
  }

  private start(cell: Cell): void {
    cell.dirty = false
    this.job = { cell, entry: 0, next: 0, pos: [], bank: [], index: [], stones: [], rings: new Map() }
  }

  private free(cell: Cell): void {
    if (!cell.mesh) return
    cell.mesh.removeFromParent()
    cell.mesh.geometry.dispose()
    cell.mesh = null
    cell.stones = null
    cell.dirty = false
    if (this.job?.cell === cell) this.job = null
  }

  private finish(job: Job): void {
    const cell = job.cell
    if (cell.mesh) {
      cell.mesh.removeFromParent()
      cell.mesh.geometry.dispose()
    }
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(job.pos), 3))
    geometry.setAttribute(BANK_ATTRIBUTE, new BufferAttribute(new Float32Array(job.bank), 4))
    geometry.setIndex(job.index)
    geometry.computeVertexNormals()
    fitBounds(geometry)
    const mesh = new Mesh(geometry, this.material.material)
    mesh.name = 'river-banks'
    mesh.receiveShadow = true
    mesh.matrixAutoUpdate = false
    mesh.visible = cell.distance < SHOW
    cell.mesh = mesh
    cell.stones = new Float32Array(job.stones)
    this.group.add(mesh)
    this.stoneKey = ''
  }

  private addSection(job: Job, ribbon: RiverRibbon, s: number): void {
    // The section may already be built as the one after the last.
    const base = job.rings.get(s) ?? this.ring(job, ribbon, s)
    if (base < 0) return
    job.rings.set(s, base)
    if (!ribbon.next[s]) return
    let next = job.rings.get(s + 1)
    if (next === undefined) {
      next = this.ring(job, ribbon, s + 1)
      job.rings.set(s + 1, next)
    }
    if (next < 0) return
    for (let side = 0; side < 2; side++) {
      for (let k = 0; k + 1 < ACROSS; k++) {
        const a = base + side * ACROSS + k
        const b = next + side * ACROSS + k
        // Faces up on both sides: the left side runs outward the other way round.
        if (side === 0) job.index.push(a, b, a + 1, a + 1, b, b + 1)
        else job.index.push(a, a + 1, b, b, a + 1, b + 1)
      }
    }
  }

  /** Returns the first vertex, or -1 where the section has no banks. */
  private ring(job: Job, ribbon: RiverRibbon, s: number): number {
    if (ribbon.mouth[s]! > 0.3 || !Number.isNaN(ribbon.ceiling[s]!) || ribbon.joinRibbon[s]) return -1
    const channels = this.channels
    if (channels && channels.weight(ribbon, s) >= 0.5 && !Number.isNaN(channels.surface(ribbon, s))) return this.cutRing(job, ribbon, s, channels)
    const shape = SHAPE[ribbon.kind === WATERWAY.river ? 0 : 1]!
    const position = ribbon.geometry.getAttribute('position')
    const w = position.getY(s * 2)
    const half = ribbon.widths[s]! / 2
    const slim = isSlim(half)
    const cx = ribbon.centres[s * 2]!
    const cz = ribbon.centres[s * 2 + 1]!
    const ux = (ribbon.ground[s * 4]! - cx) / half
    const uz = (ribbon.ground[s * 4 + 1]! - cz) / half
    const tx = -uz
    const tz = ux
    const lip = slim ? ribbon.bank[s]! : shape.lip(ribbon.bank[s]!, half)
    const run = slim ? slimShape(SLIM.run, half) : shape.run(half)
    const inside = Math.min(0.4 * half, 1.2)
    const base = job.pos.length / 3
    const height = (x: number, z: number) => this.ground.height(x, z)
    const top = w + lip
    for (const side of [1, -1]) {
      const at = (e: number) => {
        this.at.x = cx + ux * (half + e) * side
        this.at.z = cz + uz * (half + e) * side
        return this.at
      }
      let reach = run + 0.8
      while (!slim && reach < run + shape.plateau) {
        const p = at(reach)
        const ground = height(p.x, p.z)
        if (ground >= top - 0.05) break
        if (ground < top - shape.dip || this.blocked(p.x, p.z)) {
          reach = Math.max(run + 0.8, reach - 0.8)
          break
        }
        reach += 1
      }
      let under = 0
      if (slim) {
        const probe = at(slimBankReach(half))
        under = slimUnder(half, w, height(probe.x, probe.z))
      }
      const slimReach = slimBankReach(half, under)
      const riseAt = (past: number) => (slim ? slimBankRise(past, half, under) : lip * Math.min(1, past / run))
      const rim = slim ? SLIM_PROFILE[ACROSS - 1]! * slimReach : reach + shape.drop
      const out = slim
        ? SLIM_PROFILE.map((f, k) => (k === 0 ? -inside : f * slimReach))
        : PROFILE.map((f, k) => (k === 0 ? -inside : k < 4 ? f * run : k < ACROSS - 1 ? run + 0.8 + (reach - run - 0.8) * f : rim))
      for (let k = 0; k < ACROSS; k++) {
        const p = at(out[k]!)
        const x = p.x
        const z = p.z
        let y: number
        if (k === 0) {
          y = w - (0.25 + 0.3 * lip)
        } else if (k === ACROSS - 1) {
          y = height(x, z) - 0.02
        } else {
          const rise = slim ? riseAt(out[k]!) + (k === 1 ? 0.01 : 0) : k === 1 ? 0.03 : k === 2 ? 0.55 * lip : lip
          const env = slim ? this.overChord(x, z, tx, tz) : Math.max(height(x, z), height(x + tx * ALONG_SAMPLE, z + tz * ALONG_SAMPLE), height(x - tx * ALONG_SAMPLE, z - tz * ALONG_SAMPLE))
          y = Math.max(w + rise, env + OVER_GROUND)
          if (k >= 2) {
            const wet = waterAt(this.ribbons, x, z, 0)
            if (wet) y = Math.min(y, wet.ribbon.geometry.getAttribute('position').getY(wet.section * 2) - UNDER_WATER)
          }
          const lake = this.lakeSurface(x, z)
          if (!Number.isNaN(lake)) y = Math.min(y, lake - UNDER_WATER)
          if (this.blocked(x, z)) y = height(x, z) - 0.1
        }
        job.pos.push(x, y, z)
        // A negative lip tells the bank shader this is a slim stream.
        job.bank.push(y - w, rim - Math.max(out[k]!, 0), slim ? -lip : lip, Math.max(out[k]!, 0))
      }
      this.bankStones(job, ribbon, s, side, inside, run, (e) => {
        if (e < 0) return w
        const p = at(e)
        return Math.max(w + riseAt(e), height(p.x, p.z))
      })
    }
    this.channelBoulders(job, ribbon, s, w)
    return base
  }

  /**
   * A bank cut into the ground: the bed under the water, the waterline, the
   * cut face up to the meadow and a rim tucked under the ground past it.
   * The face never stands over the ground as it was before the cut, and
   * never sinks under the ground drawn now.
   */
  private cutRing(job: Job, ribbon: RiverRibbon, s: number, channels: Pick<ChannelPlan, 'natural'>): number {
    const w = ribbon.geometry.getAttribute('position').getY(s * 2)
    const half = ribbon.widths[s]! / 2
    const cx = ribbon.centres[s * 2]!
    const cz = ribbon.centres[s * 2 + 1]!
    const ux = (ribbon.ground[s * 4]! - cx) / half
    const uz = (ribbon.ground[s * 4 + 1]! - cz) / half
    const river = ribbon.kind === WATERWAY.river
    const depth = waterwayDepth(ribbon.kind, half)
    const freeboard = channelFreeboard(ribbon.kind, half)
    const run = bankRun(ribbon.kind, half)
    const inside = Math.min(0.4 * half, 1.2)
    const rim = run + (river ? 1.6 : 0.7)
    const out = [-inside, 0, 0.2 * run, 0.45 * run, 0.7 * run, run, run + 0.4 * (rim - run), rim]
    const face = (e: number) => w + channelProfile(half + e, half, depth, freeboard, run)
    const base = job.pos.length / 3
    for (const side of [1, -1]) {
      for (let k = 0; k < ACROSS; k++) {
        const e = out[k]!
        const x = cx + ux * (half + e) * side
        const z = cz + uz * (half + e) * side
        const drawn = this.ground.height(x, z)
        let y: number
        if (k === 0) {
          y = face(e)
        } else if (k === ACROSS - 1) {
          y = drawn - 0.02
        } else {
          // Where the land lies lower than the water, a low bank holds it in.
          y = Math.max(drawn + CUT_OVER_GROUND, Math.min(face(e), Math.max(channels.natural(x, z), w + LOW_BANK)))
          if (k >= 2) {
            const wet = waterAt(this.ribbons, x, z, 0)
            if (wet && wet.ribbon !== ribbon) y = Math.min(y, wet.ribbon.geometry.getAttribute('position').getY(wet.section * 2) - UNDER_WATER)
          }
          const lake = this.lakeSurface(x, z)
          if (!Number.isNaN(lake)) y = Math.min(y, lake - UNDER_WATER)
          if (this.blocked(x, z)) y = drawn - 0.1
        }
        job.pos.push(x, y, z)
        job.bank.push(y - w, rim - Math.max(e, 0), freeboard, Math.max(e, 0))
      }
      this.bankStones(job, ribbon, s, side, inside, run, (e) => (e < 0 ? w : Math.max(face(e), this.ground.height(cx + ux * (half + e) * side, cz + uz * (half + e) * side))))
    }
    this.channelBoulders(job, ribbon, s, w)
    return base
  }

  /**
   * Stones on one bank of section `s`: pebbles and cobbles, a few boulders,
   * many in white water and on the outside of bends. `surface(e)` is the
   * bank's height `e` metres out from the water's edge (negative in the water).
   */
  private bankStones(job: Job, ribbon: RiverRibbon, s: number, side: number, inside: number, run: number, surface: (e: number) => number): void {
    const half = ribbon.widths[s]! / 2
    const cx = ribbon.centres[s * 2]!
    const cz = ribbon.centres[s * 2 + 1]!
    const ux = (ribbon.ground[s * 4]! - cx) / half
    const uz = (ribbon.ground[s * 4 + 1]! - cz) / half
    const tx = -uz
    const tz = ux
    const step = ribbon.kind === WATERWAY.river ? 8 : 5
    const white = whiteWaterAt(ribbon, s)
    // Side 1 is the bank at across -1; a positive bend throws the current at across +1.
    const outer = Math.max(-side * ribbon.geometry.getAttribute('aBend').getX(s * 2), 0)
    const perMetre = STONES_CALM + STONES_WHITE * white + STONES_BEND * outer
    const count = Math.floor(perMetre * step + hash(Math.round(cx * 7), Math.round(cz * 13), side))
    const stone = isSlim(half) ? SLIM_STONE : SHAPE[ribbon.kind === WATERWAY.river ? 0 : 1]!.stone
    const largest = stone[0]! + (stone[1]! - stone[0]!) * white
    for (let n = 0; n < count; n++) {
      const h1 = hash(Math.round(cx * 3) + n * 31, Math.round(cz * 5), side * 17)
      const h2 = hash(Math.round(cz * 3) + n * 7, Math.round(cx * 11), -side)
      const h3 = hash(n + 3, Math.round(cx + cz), side + 5)
      // Most are pebbles and cobbles; a few are boulders.
      const r = 0.07 + (largest - 0.07) * Math.pow(h1, 2.4)
      const e = -inside * 0.7 + (inside * 0.7 + run * 0.5) * h2
      const along = (h3 - 0.5) * step
      const x = cx + ux * (half + e) * side + tx * along
      const z = cz + uz * (half + e) * side + tz * along
      if (this.blocked(x, z)) continue
      const wet = e < 0
      const pick = hash(n + 11, Math.round(cx * 5), Math.round(cz * 3) + side)
      const kind = wet ? MOSSY_SHAPES + Math.floor(pick * (STONE_SHAPES - MOSSY_SHAPES)) : Math.floor(pick * STONE_SHAPES)
      job.stones.push(x, surface(e) - r * (wet ? 0.35 : 0.45), z, r, h1 * 6.283 + h3 * 3.1, h2, kind, pick)
    }
  }

  /** The boulders in the channel between section `s` and the next, where the river shader draws their foam. */
  private channelBoulders(job: Job, ribbon: RiverRibbon, s: number, w: number): void {
    if (!ribbon.next[s] || s + 1 >= ribbon.widths.length) return
    const water = ribbon.geometry.getAttribute('aWater')
    const a0 = water.getX(s * 2)
    const a1 = water.getX(s * 2 + 2)
    if (!(a1 > a0)) return
    const white0 = whiteWaterAt(ribbon, s)
    const white1 = whiteWaterAt(ribbon, s + 1)
    if (white0 + white1 < 0.02) return
    const w1 = ribbon.geometry.getAttribute('position').getY(s * 2 + 2)
    const g = ribbon.ground
    const cell = CHANNEL_BOULDER.along
    for (let i = Math.ceil(a0 / cell - 0.5); (i + 0.5) * cell < a1; i++) {
      const t = ((i + 0.5) * cell - a0) / (a1 - a0)
      const half = (ribbon.widths[s]! + (ribbon.widths[s + 1]! - ribbon.widths[s]!) * t) / 2
      const white = white0 + (white1 - white0) * t
      const reach = Math.floor((half * CHANNEL_BOULDER.reach) / CHANNEL_BOULDER.across)
      for (let j = -reach - 1; j <= reach; j++) {
        const across = ((j + 0.5) * CHANNEL_BOULDER.across) / half
        if (Math.abs(across) > CHANNEL_BOULDER.reach) continue
        const r = channelBoulder(i, j, white)
        if (r === 0) continue
        const u = (across + 1) / 2
        const lx = g[s * 4]! + (g[s * 4 + 4]! - g[s * 4]!) * t
        const lz = g[s * 4 + 1]! + (g[s * 4 + 5]! - g[s * 4 + 1]!) * t
        const rx = g[s * 4 + 2]! + (g[s * 4 + 6]! - g[s * 4 + 2]!) * t
        const rz = g[s * 4 + 3]! + (g[s * 4 + 7]! - g[s * 4 + 3]!) * t
        const x = lx + (rx - lx) * u
        const z = lz + (rz - lz) * u
        if (this.blocked(x, z)) continue
        const seed = hash(i, j, (Math.round(x * 3) * 7919) ^ Math.round(z * 3))
        job.stones.push(x, w + (w1 - w) * t - r * 0.4, z, r, seed * 6.283, 0.2 * seed, MOSSY_SHAPES + (seed < 0.5 ? 0 : 1), seed)
      }
    }
  }

  /**
   * The ground at (x, z), raised by as much as it bulges over the straight
   * strip to the sections either side along (tx, tz), so the strip stays over
   * it without standing as a step on a slope.
   */
  private overChord(x: number, z: number, tx: number, tz: number): number {
    const h = (e: number) => this.ground.height(x + tx * e, z + tz * e)
    const centre = h(0)
    const ahead = h(ALONG_SAMPLE) - (centre + h(2 * ALONG_SAMPLE)) / 2
    const behind = h(-ALONG_SAMPLE) - (centre + h(-2 * ALONG_SAMPLE)) / 2
    return centre + Math.max(0, ahead, behind)
  }

  private blocked(x: number, z: number): boolean {
    if (this.keepOff?.(x, z)) return true
    if (!this.track) return false
    this.track.find(x, z)
    return this.track.distance < 3.4
  }

  private placeStones(near: Cell[]): void {
    const { m, q, p, s, c, e } = this.scratch
    const counts = [0, 0, 0, 0]
    const wet = new Color(palette.waterWetStone)
    const dry = new Color(palette.granite)
    for (const cell of near) {
      const stones = cell.stones
      if (!stones) continue
      for (let k = 0; k + STONE_FIELDS - 1 < stones.length; k += STONE_FIELDS) {
        const shape = stones[k + 6]!
        const mesh = this.stoneMeshes[shape]!
        if (counts[shape]! >= MAX_STONES) continue
        const r = stones[k + 3]!
        const tone = stones[k + 5]!
        const seed = stones[k + 7]!
        // Each stone its own proportions and lean, so no two neighbours match.
        const a = fract(seed * 7.13 + stones[k]! * 0.618)
        const b = fract(seed * 13.7 + stones[k + 2]! * 0.618)
        e.set((a - 0.5) * 0.35, stones[k + 4]!, (b - 0.5) * 0.35)
        q.setFromEuler(e)
        p.set(stones[k]!, stones[k + 1]!, stones[k + 2]!)
        s.set(r * 2 * (0.8 + 0.4 * a), r * 2 * (0.75 + 0.5 * fract(seed * 23.3 + (stones[k]! + stones[k + 2]!) * 0.382)), r * 2 * (0.8 + 0.4 * b))
        m.compose(p, q, s)
        mesh.setMatrixAt(counts[shape]!, m)
        c.copy(wet).lerp(dry, shape < MOSSY_SHAPES ? 0.7 + 0.3 * tone : 0.45 + 0.35 * tone)
        mesh.setColorAt(counts[shape]!, c)
        counts[shape]!++
      }
    }
    this.stoneMeshes.forEach((mesh, k) => {
      mesh.count = counts[k]!
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    })
  }

  stats(): Record<string, number> {
    let meshes = 0
    let triangles = 0
    for (const cell of this.cells.values()) {
      if (!cell.mesh?.visible) continue
      meshes++
      triangles += (cell.mesh.geometry.getIndex()?.count ?? 0) / 3
    }
    const drawn = this.stoneMeshes.filter((mesh) => mesh.count > 0)
    return { bankDrawCalls: meshes + drawn.length, bankTriangles: triangles, bankStones: drawn.reduce((sum, mesh) => sum + mesh.count, 0) }
  }

  dispose(): void {
    for (const cell of this.cells.values()) this.free(cell)
    this.material.dispose()
    for (const mesh of this.stoneMeshes) mesh.geometry.dispose()
    this.stoneMaterial.dispose()
    this.group.removeFromParent()
  }
}

function fract(v: number): number {
  return v - Math.floor(v)
}
