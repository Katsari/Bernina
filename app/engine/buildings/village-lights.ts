/**
 * Where the far village lights stand: past the building draw distance a
 * village shows as a few warm points, one for every few houses. Pure, so
 * `npm run test:engine` checks it in Node.
 */

/** Side of the cells houses are grouped in, in metres. */
const CELL = 220
/** A cell with fewer houses than this stays dark: a farm, not a village. */
const MIN_HOUSES = 5
/** One light per this many houses in a cell, and at most `MAX_LIGHTS`. */
const HOUSES_PER_LIGHT = 9
const MAX_LIGHTS = 6
/** Height of a light over the ground at its house, in metres. */
const LIFT = 3

function hash(i: number): number {
  let h = Math.imul(i ^ 0x7f4a7c15, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

export interface VillageLightSpots {
  /** x, y, z per light, world metres. */
  positions: Float32Array
  /** 0.55 to 1 per light. */
  strengths: Float32Array
  count: number
}

/**
 * @param centres x, z per house, world metres.
 * @param heightAt Ground height at world (x, z), metres.
 */
export function placeVillageLights(centres: Float32Array, heightAt: (x: number, z: number) => number): VillageLightSpots {
  const cells = new Map<number, number[]>()
  const n = centres.length / 2
  for (let i = 0; i < n; i++) {
    const key = Math.floor(centres[i * 2]! / CELL) * 65536 + Math.floor(centres[i * 2 + 1]! / CELL)
    let list = cells.get(key)
    if (!list) cells.set(key, (list = []))
    list.push(i)
  }
  const positions: number[] = []
  const strengths: number[] = []
  for (const list of cells.values()) {
    if (list.length < MIN_HOUSES) continue
    const lights = Math.min(MAX_LIGHTS, Math.ceil(list.length / HOUSES_PER_LIGHT))
    for (let k = 0; k < lights; k++) {
      // Houses picked by hash, so the pattern is the same on every visit.
      const i = list[Math.floor(hash(list[0]! * 31 + k) * list.length)]!
      const x = centres[i * 2]!
      const z = centres[i * 2 + 1]!
      positions.push(x, heightAt(x, z) + LIFT, z)
      strengths.push(0.55 + 0.45 * hash(i + 977))
    }
  }
  return { positions: new Float32Array(positions), strengths: new Float32Array(strengths), count: strengths.length }
}
