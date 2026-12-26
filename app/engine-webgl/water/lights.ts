/** Warm streaks from a few lit shore houses, drawn by the water shader; there is no reflection pass for them. */
import type { Vector4 } from 'three'
import type { DepthAtlas } from '../../engine/water/depth-atlas'
import type { RiverRibbon } from '../../engine/water/rivers'
import type { Heightfield } from '../../engine/terrain/heightfield'

/** Houses within this distance of a lake shore can light the water, in metres. */
const LAKE_REACH = 110
/** And within this distance of a river's edge. */
const RIVER_REACH = 45
const LIT_SHARE = 0.35
/** Height of a lit window over the ground, in metres. */
const WINDOW_HEIGHT = 4
const CELL = 100

function hash(i: number): number {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

export class VillageLights {
  /** Candidate houses: x, y, z, strength. */
  private candidates = new Float32Array(0)
  private count = 0
  private best: Int32Array
  private bestD: Float64Array

  constructor(private readonly slots: Vector4[]) {
    this.best = new Int32Array(slots.length)
    this.bestD = new Float64Array(slots.length)
  }

  /** Runs when the buildings arrive and again when rivers do; allocates. */
  setHouses(centres: Float32Array, field: Heightfield, atlas: DepthAtlas, rivers: RiverRibbon[]): void {
    const grid = new Map<number, number[]>()
    const key = (x: number, z: number) => Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)
    for (const river of rivers) {
      for (let s = 0; s < river.widths.length; s++) {
        const k = key(river.centres[s * 2]!, river.centres[s * 2 + 1]!)
        let list = grid.get(k)
        if (!list) grid.set(k, (list = []))
        list.push(river.centres[s * 2]!, river.centres[s * 2 + 1]!, river.widths[s]! / 2)
      }
    }
    const out: number[] = []
    for (let i = 0; i < centres.length / 2; i++) {
      const h = hash(i)
      if (h > LIT_SHARE) continue
      const x = centres[i * 2]!
      const z = centres[i * 2 + 1]!
      let near = atlas.shoreAt(x, z) > -LAKE_REACH
      if (!near) {
        for (let dx = -1; dx <= 1 && !near; dx++) {
          for (let dz = -1; dz <= 1 && !near; dz++) {
            const list = grid.get(key(x + dx * CELL, z + dz * CELL))
            if (!list) continue
            for (let k = 0; k < list.length; k += 3) {
              if (Math.hypot(list[k]! - x, list[k + 1]! - z) - list[k + 2]! < RIVER_REACH) {
                near = true
                break
              }
            }
          }
        }
      }
      if (!near) continue
      out.push(x, field.sampleHeight(x, z) + WINDOW_HEIGHT, z, 0.5 + 0.5 * hash(i + 7919))
    }
    this.candidates = new Float32Array(out)
    this.count = out.length / 4
  }

  get houses(): number {
    return this.count
  }

  /** A light behind the viewer has its mirror image behind the viewer too, so only lights ahead take a slot. Allocates nothing. */
  update(x: number, z: number, dx: number, dz: number): void {
    const slots = this.slots.length
    const best = this.best
    const bestD = this.bestD
    let filled = 0
    const c = this.candidates
    for (let i = 0; i < this.count; i++) {
      const ox = c[i * 4]! - x
      const oz = c[i * 4 + 2]! - z
      if (ox * dx + oz * dz < 0) continue
      const d = ox * ox + oz * oz
      if (filled < slots) {
        best[filled] = i
        bestD[filled] = d
        filled++
        continue
      }
      let worst = 0
      for (let k = 1; k < slots; k++) if (bestD[k]! > bestD[worst]!) worst = k
      if (d < bestD[worst]!) {
        best[worst] = i
        bestD[worst] = d
      }
    }
    for (let k = 0; k < slots; k++) {
      const slot = this.slots[k]!
      if (k < filled) {
        const i = best[k]!
        slot.set(c[i * 4]!, c[i * 4 + 1]!, c[i * 4 + 2]!, c[i * 4 + 3]!)
      } else {
        slot.set(0, 0, 0, 0)
      }
    }
  }
}
