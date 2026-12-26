/** OSM puts boathouses and mills at the water, while the lakes and rivers come from coarser data, so a house part can stand in them. */
import type { PartTrim } from '../roads/network'
import { narrowForHouses, onRibbons, ribbonsMayReach, type RiverRibbon } from '../water/rivers'

const CELL = 32
const SAMPLE = 1.5

export interface HouseTest {
  (x: number, z: number, margin: number): boolean
  /** False when no house stands within `reach` metres of (x, z) on either axis. */
  near(x: number, z: number, reach: number): boolean
}

export function housesAt(centres: Float32Array, size: Float32Array, angle: Float32Array): HouseTest {
  const cells = new Map<number, number[]>()
  const count = centres.length / 2
  for (let i = 0; i < count; i++) {
    const r = Math.hypot(size[i * 2]!, size[i * 2 + 1]!) / 2 + 1
    const x = centres[i * 2]!
    const z = centres[i * 2 + 1]!
    for (let cz = Math.floor((z - r) / CELL); cz <= Math.floor((z + r) / CELL); cz++) {
      for (let cx = Math.floor((x - r) / CELL); cx <= Math.floor((x + r) / CELL); cx++) {
        const k = cx * 100003 + cz
        const list = cells.get(k)
        if (list) list.push(i)
        else cells.set(k, [i])
      }
    }
  }
  const test = (x: number, z: number, margin: number): boolean => {
    const list = cells.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL))
    if (!list) return false
    for (const i of list) {
      const dx = x - centres[i * 2]!
      const dz = z - centres[i * 2 + 1]!
      const c = Math.cos(angle[i]!)
      const s = Math.sin(angle[i]!)
      if (Math.abs(dx * c + dz * s) < size[i * 2]! / 2 + margin && Math.abs(-dx * s + dz * c) < size[i * 2 + 1]! / 2 + margin) return true
    }
    return false
  }
  const near = (x: number, z: number, reach: number): boolean => {
    for (let cz = Math.floor((z - reach) / CELL); cz <= Math.floor((z + reach) / CELL); cz++) {
      for (let cx = Math.floor((x - reach) / CELL); cx <= Math.floor((x + reach) / CELL); cx++) {
        if (cells.has(cx * 100003 + cz)) return true
      }
    }
    return false
  }
  return Object.assign(test, { near })
}

/** Parts or ribbons per slice of `keepHousesDrySteps`: each slice stays within a few milliseconds. */
const SLICE = 400

/**
 * Narrows the rivers between the houses, then shrinks any part still in the
 * water to a speck. Changes the arrays in place.
 *
 * @returns How many parts were cleared.
 */
export function keepHousesDry(
  centres: Float32Array,
  size: Float32Array,
  height: Float32Array,
  angle: Float32Array,
  ribbons: RiverRibbon[],
  inLake: (x: number, z: number) => boolean,
  lakeMayReach: (x: number, z: number, reach: number) => boolean = () => true,
): number {
  const steps = keepHousesDrySteps(centres, size, height, angle, ribbons, inLake, lakeMayReach)
  for (let next = steps.next(); ; next = steps.next()) if (next.done) return next.value
}

/**
 * `keepHousesDry` in slices: it yields between them and returns how many
 * parts were cleared. `lakeMayReach` is false where no lake can be within
 * the given metres, so a part far from every lake skips its footprint test.
 */
export function* keepHousesDrySteps(
  centres: Float32Array,
  size: Float32Array,
  height: Float32Array,
  angle: Float32Array,
  ribbons: RiverRibbon[],
  inLake: (x: number, z: number) => boolean,
  lakeMayReach: (x: number, z: number, reach: number) => boolean = () => true,
): Generator<void, number> {
  const houses = housesAt(centres, size, angle)
  yield
  for (const ribbon of ribbons) {
    narrowForHouses([ribbon], houses, houses.near)
    yield
  }
  let river = false
  let lake = false
  const wet = (x: number, z: number) => (lake && inLake(x, z)) || (river && onRibbons(ribbons, x, z))
  let cleared = 0
  for (let i = 0; i < centres.length / 2; i++) {
    if (i % SLICE === SLICE - 1) yield
    const hw = size[i * 2]! / 2
    const hd = size[i * 2 + 1]! / 2
    if (hw < 0.1 && hd < 0.1) continue
    const x = centres[i * 2]!
    const z = centres[i * 2 + 1]!
    const reach = Math.hypot(hw, hd)
    river = ribbonsMayReach(ribbons, x, z, reach)
    lake = lakeMayReach(x, z, reach)
    if (!river && !lake) continue
    const c = Math.cos(angle[i]!)
    const s = Math.sin(angle[i]!)
    const nu = Math.max(1, Math.ceil((hw * 2) / SAMPLE))
    const nv = Math.max(1, Math.ceil((hd * 2) / SAMPLE))
    let inWater = false
    for (let a = 0; a <= nu && !inWater; a++) {
      for (let b = 0; b <= nv && !inWater; b++) {
        const u = -hw + (2 * hw * a) / nu
        const v = -hd + (2 * hd * b) / nv
        inWater = wet(x + c * u - s * v, z + s * u + c * v)
      }
    }
    if (!inWater) continue
    size[i * 2] = 0.05
    size[i * 2 + 1] = 0.05
    height[i] = 0.05
    cleared++
  }
  return cleared
}

/**
 * Moves or shrinks the building parts the main roads replace (`RoadNetwork.trims`),
 * changing the arrays in place. Returns how many parts were trimmed.
 */
export function trimRoadParts(centres: Float32Array, size: Float32Array, height: Float32Array, trims: PartTrim[]): number {
  for (const t of trims) {
    if (t.width <= 0) {
      // A speck, as the cable car stations leave the parts they replace.
      size[t.part * 2] = 0.05
      size[t.part * 2 + 1] = 0.05
      height[t.part] = 0.05
      continue
    }
    centres[t.part * 2] = t.x
    centres[t.part * 2 + 1] = t.z
    size[t.part * 2] = t.width
    size[t.part * 2 + 1] = t.depth
  }
  return trims.length
}
