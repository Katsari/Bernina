/**
 * What stands on the ground, gathered from the systems that build on it:
 * floors over the terrain (roofs) that the flyer and anything set down keep
 * above, exact surfaces (the roofs and decks as drawn) that something can
 * stand on, and footprints (houses, streets, roads) that banks, fences and
 * scattered things keep off. A floor may be higher and wider than what is
 * drawn, so a camera never cuts into a building; a surface is what is drawn.
 * A system adds its layers through `SystemContext.ground` and removes them
 * in its own `dispose`; any system reads the sum through `floorAt`,
 * `surfaceAt` and `covered`. Solid boxes (walls, parapets, vehicles) are
 * read near a point through `solidsNear`. No three.js, so it is tested in
 * Node.
 */
import type { BoxSink, SolidLayer } from '../solid-boxes'

/** World Y of a floor at (x, z), or -Infinity where it adds nothing. With `y`, the asker's eye height, a floor the eye is under (a bridge deck) is left out. */
export type FloorLayer = (x: number, z: number, y?: number) => number
export type CoverLayer = (x: number, z: number) => boolean
/** World Y of a drawn surface at (x, z), or -Infinity off it. */
export type SurfaceLayer = (x: number, z: number) => number
/** Appends climbable rock domes within `reach` metres of (x, z) as 7 floats each: [x, baseY, z, radiusX, radiusY, radiusZ, yaw]. */
export type RockLayer = (x: number, z: number, reach: number, out: number[]) => void

export interface GroundCover {
  /** Adds a floor over the terrain; `top` gives world Y, or -Infinity where it adds nothing. Returns the removal. */
  addFloor(top: FloorLayer): () => void
  /** Adds a drawn surface over the terrain; `top` gives world Y, or -Infinity off it. Returns the removal. */
  addSurface(top: SurfaceLayer): () => void
  /** Adds footprints; `covers` is true where one stands. Returns the removal. */
  addCover(covers: CoverLayer): () => void
  /** Adds solid boxes a flyer grazes. Returns the removal. */
  addSolids(solids: SolidLayer): () => void
  /** Writes into `out` the solid boxes of every layer within `reach` metres of world (x, z). */
  solidsNear(x: number, z: number, reach: number, out: BoxSink): void
  /** Adds climbable rock domes wheels can drive over. Returns the removal. */
  addRocks(rocks: RockLayer): () => void
  /** Appends climbable rock domes of every layer within `reach` metres of world (x, z) into `out`. */
  rocksNear(x: number, z: number, reach: number, out: number[]): void
}

export class GroundLayers implements GroundCover {
  private readonly floors: FloorLayer[] = []
  private readonly surfaces: SurfaceLayer[] = []
  private readonly covers: CoverLayer[] = []
  private readonly solids: SolidLayer[] = []
  private readonly rocks: RockLayer[] = []

  /** @param heightAt Height of the drawn terrain at world (x, z), metres. */
  constructor(private readonly heightAt: (x: number, z: number) => number) {}

  addFloor(top: FloorLayer): () => void {
    this.floors.push(top)
    return () => {
      const at = this.floors.indexOf(top)
      if (at >= 0) this.floors.splice(at, 1)
    }
  }

  addSurface(top: SurfaceLayer): () => void {
    this.surfaces.push(top)
    return () => {
      const at = this.surfaces.indexOf(top)
      if (at >= 0) this.surfaces.splice(at, 1)
    }
  }

  addCover(covers: CoverLayer): () => void {
    this.covers.push(covers)
    return () => {
      const at = this.covers.indexOf(covers)
      if (at >= 0) this.covers.splice(at, 1)
    }
  }

  addSolids(solids: SolidLayer): () => void {
    this.solids.push(solids)
    return () => {
      const at = this.solids.indexOf(solids)
      if (at >= 0) this.solids.splice(at, 1)
    }
  }

  solidsNear(x: number, z: number, reach: number, out: BoxSink): void {
    for (const solids of this.solids) solids(x, z, reach, out)
  }

  addRocks(rocks: RockLayer): () => void {
    this.rocks.push(rocks)
    return () => {
      const at = this.rocks.indexOf(rocks)
      if (at >= 0) this.rocks.splice(at, 1)
    }
  }

  rocksNear(x: number, z: number, reach: number, out: number[]): void {
    for (const rocks of this.rocks) rocks(x, z, reach, out)
  }

  /** The terrain or the highest floor over it at world (x, z), metres; with `eye`, only floors that eye is not under. */
  floorAt(x: number, z: number, eye?: number): number {
    let top = this.heightAt(x, z)
    for (const floor of this.floors) {
      const y = floor(x, z, eye)
      if (y > top) top = y
    }
    return top
  }

  /** The terrain or the highest drawn surface over it at world (x, z), metres. */
  surfaceAt(x: number, z: number): number {
    let top = this.heightAt(x, z)
    for (const surface of this.surfaces) {
      const y = surface(x, z)
      if (y > top) top = y
    }
    return top
  }

  /** True where any footprint stands at world (x, z). */
  covered(x: number, z: number): boolean {
    for (const covers of this.covers) if (covers(x, z)) return true
    return false
  }
}
