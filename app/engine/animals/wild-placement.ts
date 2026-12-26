import { Vector3 } from 'three'
import type { TrackLine } from '../track/line'
import { GLACIER_LIMIT, hash01, type FoliageSite } from '../foliage/placement'
import { GROUND_MEADOW, slopeClass } from '../terrain/chunk-build'
import { WORLD } from '../geo'
import { FEEL } from '../flight/flyer'
import { habitatAreas, habitatOf, type HabitatSpecies } from './habitats'
import { ANIMAL_TRACK_CLEARANCE } from './placement'

/** Metres above sea level. */
export const COW_HIGH = 2200
export const COW_LOW = 1000
export const COW_TRACK_CLEARANCE = ANIMAL_TRACK_CLEARANCE
export const HERD_RADIUS = 45
const HERD_GRID = 250
const HERD_SPACING = 600
export const MAX_HERDS = 22
const COW_SPACING = 3.2
const PIED_SHARE = 0.2
/** Tangent of 24 degrees. */
const COW_STEEPEST = 0.45

const EAGLE_GRID = 300
const EAGLE_SPACING = 2000
export const MAX_EAGLES = 7
/** Metres above sea level. */
export const EAGLE_LOW = 2300
/** How much a ridge point stands above the mean of the ground 250 m round it, in metres. */
const RIDGE_RISE = 35
export const EAGLE_CLEARANCE = 120
const EAGLE_REACH = 7000
export const PERCHED_EAGLES = 3

const CHOUGH_GRID = 200
const CHOUGH_SPACING = 2000
export const MAX_FLOCKS = 6
export const CHOUGHS_PER_FLOCK = 10
const CHOUGH_LOW = 2600
const CHOUGH_REACH = 5000
export const CHOUGH_CLEARANCE = 25

export interface CowHerd {
  x: number
  z: number
  /** Per cow: x, z, yaw. */
  cows: Float32Array
  /** Per cow: 0 brown, 1 black and white. */
  breed: Uint8Array
}

export interface EagleCircle {
  x: number
  z: number
  y: number
  radius: number
  /** Radians per second, the sign is the turning direction. */
  turn: number
  phase: number
}

export interface Perch {
  x: number
  z: number
  yaw: number
}

export interface ChoughFlock {
  x: number
  z: number
  ground: number
}

function elevation(site: FoliageSite, x: number, z: number): number {
  return site.field.sampleHeight(x, z) + WORLD.elevationOffset
}

function slope(site: FoliageSite, x: number, z: number, reach: number): number {
  const f = site.field
  const sx = (f.sampleHeight(x + reach, z) - f.sampleHeight(x - reach, z)) / (2 * reach)
  const sz = (f.sampleHeight(x, z + reach) - f.sampleHeight(x, z - reach)) / (2 * reach)
  return Math.sqrt(sx * sx + sz * sz)
}

export function reachable(site: FoliageSite, x: number, z: number, margin: number): boolean {
  const half = site.field.half - FEEL.edgeLimit - margin
  return Math.abs(x) < half && Math.abs(z) < half
}

export function cowGround(site: FoliageSite, x: number, z: number): boolean {
  if (!reachable(site, x, z, 50)) return false
  const e = elevation(site, x, z)
  if (e < COW_LOW || e > COW_HIGH) return false
  if (site.forest.coverage(x, z) > 0.1 || site.glacier.coverage(x, z) > 0.02) return false
  if (slopeClass(site.field, x, z, 0) !== GROUND_MEADOW) return false
  if (slope(site, x, z, 4) > COW_STEEPEST) return false
  if (site.lakes.contains(x, z, 8)) return false
  if (site.rivers?.near(x, z, 6)) return false
  if (site.building(x, z)) return false
  if (site.village && site.village.coverage(x, z) > 0.05) return false
  if (site.track.near(x, z, COW_TRACK_CLEARANCE)) return false
  return true
}

function trackDistance(samples: Float32Array, x: number, z: number): number {
  let best = Infinity
  for (let i = 0; i < samples.length; i += 2) {
    const d = (samples[i]! - x) ** 2 + (samples[i + 1]! - z) ** 2
    if (d < best) best = d
  }
  return Math.sqrt(best)
}

function trackSamples(line: TrackLine): Float32Array {
  const n = Math.ceil(line.length / 50) + 1
  const out = new Float32Array(n * 2)
  const p = new Vector3()
  for (let k = 0; k < n; k++) {
    line.pointAt(Math.min(k * 50, line.length), p)
    out[k * 2] = p.x
    out[k * 2 + 1] = p.z
  }
  return out
}

interface Candidate {
  x: number
  z: number
  rank: number
  i: number
  j: number
  /** Index into the species' habitats. */
  area: number
}

/**
 * Takes the best candidate of each habitat in turn, so every habitat gets its
 * share before any gets a second. `make` may refuse a candidate with null.
 */
function spread<C extends Candidate, T extends { x: number; z: number }>(species: HabitatSpecies, candidates: C[], max: number, spacing: number, make: (c: C) => T | null): T[] {
  const byArea: C[][] = habitatAreas(species).map(() => [])
  for (const c of candidates) byArea[c.area]!.push(c)
  for (const list of byArea) list.sort((a, b) => a.rank - b.rank)
  const next = byArea.map(() => 0)
  const out: T[] = []
  let open = true
  while (out.length < max && open) {
    open = false
    for (let a = 0; a < byArea.length && out.length < max; a++) {
      const list = byArea[a]!
      while (next[a]! < list.length) {
        const c = list[next[a]!++]!
        if (!spaced(out, c.x, c.z, spacing)) continue
        const made = make(c)
        if (!made) continue
        out.push(made)
        open = true
        break
      }
    }
  }
  return out
}

function spaced(list: { x: number; z: number }[], x: number, z: number, spacing: number): boolean {
  for (const o of list) if (Math.hypot(o.x - x, o.z - z) < spacing) return false
  return true
}

export function placeCowHerds(site: FoliageSite, max = MAX_HERDS): CowHerd[] {
  const half = site.field.half
  const candidates: Candidate[] = []
  for (let j = Math.ceil(-half / HERD_GRID); j * HERD_GRID < half; j++) {
    for (let i = Math.ceil(-half / HERD_GRID); i * HERD_GRID < half; i++) {
      const x = (i + hash01(i, j, 701) - 0.5) * HERD_GRID
      const z = (j + hash01(i, j, 702) - 0.5) * HERD_GRID
      const area = habitatOf('cow', x, z)
      if (area < 0 || !cowGround(site, x, z)) continue
      let open = true
      for (let k = 0; k < 4 && open; k++) {
        const a = (k * Math.PI) / 2
        open = cowGround(site, x + Math.cos(a) * 30, z + Math.sin(a) * 30)
      }
      if (!open) continue
      candidates.push({ x, z, rank: hash01(i, j, 703), i, j, area })
    }
  }
  return spread('cow', candidates, max, HERD_SPACING, (c) => {
    const wanted = 5 + Math.floor(hash01(c.i, c.j, 704) * 5)
    const spots: number[] = []
    const breeds: number[] = []
    for (let t = 0; t < 60 && spots.length / 3 < wanted; t++) {
      const a = hash01(c.i * 97 + t, c.j, 705) * Math.PI * 2
      const r = Math.sqrt(hash01(c.i, c.j * 89 + t, 706)) * HERD_RADIUS * 0.8
      const x = c.x + Math.cos(a) * r
      const z = c.z + Math.sin(a) * r
      if (!cowGround(site, x, z)) continue
      let crowded = false
      for (let k = 0; k < spots.length && !crowded; k += 3) crowded = Math.hypot(spots[k]! - x, spots[k + 1]! - z) < COW_SPACING
      if (crowded) continue
      spots.push(x, z, hash01(c.i + t, c.j + t, 707) * Math.PI * 2)
      breeds.push(hash01(c.i - t, c.j, 708) < PIED_SHARE ? 1 : 0)
    }
    // Four cows at least, so every bell of the herd has a cow to hang on.
    if (spots.length / 3 < 4) return null
    return { x: c.x, z: c.z, cows: new Float32Array(spots), breed: new Uint8Array(breeds) }
  })
}

function rise(site: FoliageSite, x: number, z: number, reach: number): number {
  const f = site.field
  let sum = 0
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4
    sum += f.sampleHeight(x + Math.cos(a) * reach, z + Math.sin(a) * reach)
  }
  return f.sampleHeight(x, z) - sum / 8
}

export function highestUnder(site: FoliageSite, x: number, z: number, radius: number): number {
  let top = site.field.sampleHeight(x, z)
  for (let k = 0; k < 36; k++) {
    const a = (k * Math.PI) / 18
    top = Math.max(top, site.field.sampleHeight(x + Math.cos(a) * radius, z + Math.sin(a) * radius))
  }
  return top
}

export function placeEagles(site: FoliageSite, line: TrackLine, max = MAX_EAGLES): { circles: EagleCircle[]; perches: Perch[] } {
  const half = site.field.half
  const samples = trackSamples(line)
  const candidates: (Candidate & { rise: number })[] = []
  for (let j = Math.ceil(-half / EAGLE_GRID); j * EAGLE_GRID < half; j++) {
    for (let i = Math.ceil(-half / EAGLE_GRID); i * EAGLE_GRID < half; i++) {
      const x = (i + hash01(i, j, 741) - 0.5) * EAGLE_GRID
      const z = (j + hash01(i, j, 742) - 0.5) * EAGLE_GRID
      const area = habitatOf('eagle', x, z)
      if (area < 0 || !reachable(site, x, z, 800)) continue
      if (elevation(site, x, z) < EAGLE_LOW) continue
      if (site.glacier.coverage(x, z) > 0.5) continue
      const r = rise(site, x, z, 250)
      if (r < RIDGE_RISE) continue
      const d = trackDistance(samples, x, z)
      if (d > EAGLE_REACH) continue
      // A sharp crest near the line first: 40 m of rise weighs as much as 1 km closer.
      candidates.push({ x, z, rank: -Math.min(r, 150) * (0.8 + 0.4 * hash01(i, j, 743)) + d / 25, rise: r, i, j, area })
    }
  }
  const circles = spread('eagle', candidates, max, EAGLE_SPACING, (c) => {
    const radius = 90 + hash01(c.i, c.j, 744) * 110
    // The circle bobs 25 m up and down, and its low point keeps the clearance.
    const above = EAGLE_CLEARANCE + 25 + hash01(c.i, c.j, 745) * 150
    const y = highestUnder(site, c.x, c.z, radius) + above
    // About 12 m/s round the circle.
    const turn = (12 / radius) * (hash01(c.i, c.j, 746) < 0.5 ? 1 : -1)
    return { x: c.x, z: c.z, y, radius, turn, phase: hash01(c.i, c.j, 747) * Math.PI * 2 }
  })
  // Perches: the highest rock that is not too steep within 300 m of the first circles.
  const perches: Perch[] = []
  for (const circle of circles) {
    if (perches.length >= PERCHED_EAGLES) break
    let best: Perch | null = null
    let bestY = -Infinity
    for (let k = 0; k < 64; k++) {
      const a = (k / 64) * Math.PI * 2 * 5
      const r = 40 + (k / 64) * 260
      const x = circle.x + Math.cos(a) * r
      const z = circle.z + Math.sin(a) * r
      if (!reachable(site, x, z, 100)) continue
      if (slopeClass(site.field, x, z, 0) === GROUND_MEADOW || slope(site, x, z, 1.5) > 0.8) continue
      if (site.glacier.coverage(x, z) > GLACIER_LIMIT || site.building(x, z)) continue
      if (site.track.near(x, z, ANIMAL_TRACK_CLEARANCE)) continue
      const y = site.field.sampleHeight(x, z)
      if (y > bestY) {
        bestY = y
        best = { x, z, yaw: a }
      }
    }
    if (best) perches.push(best)
  }
  return { circles, perches }
}

export function placeChoughs(site: FoliageSite, line: TrackLine, max = MAX_FLOCKS): ChoughFlock[] {
  const half = site.field.half
  const f = site.field
  const samples = trackSamples(line)
  const candidates: (Candidate & { y: number })[] = []
  for (let j = Math.ceil(-half / CHOUGH_GRID); j * CHOUGH_GRID < half; j++) {
    for (let i = Math.ceil(-half / CHOUGH_GRID); i * CHOUGH_GRID < half; i++) {
      const x = i * CHOUGH_GRID
      const z = j * CHOUGH_GRID
      if (!reachable(site, x, z, 500)) continue
      const y = f.sampleHeight(x, z)
      if (y + WORLD.elevationOffset < CHOUGH_LOW) continue
      let summit = true
      for (let b = -1; b <= 1 && summit; b++) {
        for (let a = -1; a <= 1 && summit; a++) {
          if ((a || b) && f.sampleHeight(x + a * CHOUGH_GRID, z + b * CHOUGH_GRID) >= y) summit = false
        }
      }
      if (!summit) continue
      const d = trackDistance(samples, x, z)
      if (d > CHOUGH_REACH) continue
      candidates.push({ x, z, y, rank: d, i, j, area: 0 })
    }
  }
  candidates.sort((a, b) => a.rank - b.rank)
  const flocks: ChoughFlock[] = []
  for (const c of candidates) {
    if (flocks.length >= max) break
    if (!spaced(flocks, c.x, c.z, CHOUGH_SPACING)) continue
    flocks.push({ x: c.x, z: c.z, ground: highestUnder(site, c.x, c.z, 90) })
  }
  return flocks
}
