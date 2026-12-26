/**
 * The real world for the eagle in Node, as the game's flight reads it:
 * the heightmap, the railway's bridge decks and gallery roofs (left out
 * under them, with the eagle's height), the lakes' surfaces, the forest's
 * crowns, and the gallery pillars and catenary masts as the game's
 * colliders. Not here: roofs of houses, road walls and bridges, vehicles
 * and trains. Shared by the leg measurements and the par times.
 */
import { readFileSync } from 'node:fs'
import { ObstacleField, addLineObstacles, canopyLayer } from '../../app/engine/bird/colliders'
import type { FlightWorld } from '../../app/engine/bird/flight'
import { WORLD } from '../../app/engine/geo'
import { BRIDGE_HALF_WIDTH, DECK_DEPTH, PARAPET_TOP } from '../../app/engine/systems/track/bridges'
import { bridgeDeckFloor, galleryRoofFloor } from '../../app/engine/track/decks'
import { planTunnels } from '../../app/engine/track/tunnel-plan'
import { portalFaces } from '../../app/engine/track/portal-faces'
import { lakeSurfaceAt } from '../../app/engine/underwater/view'
import { openWorld, streamRest, type WorldData } from '../../app/engine/world-data'

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

/** Loads the whole world in full detail, focused on world (x, z). */
export async function loadWorld(focus: { x: number; z: number }): Promise<WorldData> {
  const data = await openWorld(fetchBytes, focus)
  await streamRest(fetchBytes, data, focus, {})
  return data
}

/** A flight world over `data`, in still air with a high sun until a leg pins its air. */
export function flightWorld(data: WorldData): FlightWorld {
  const field = data.field
  const decks = bridgeDeckFloor(data.line, BRIDGE_HALF_WIDTH, PARAPET_TOP, DECK_DEPTH)
  const roofs = galleryRoofFloor(data.line)
  const heightAt = (x: number, z: number): number => field.sampleHeight(x, z)
  const obstacles = new ObstacleField()
  addLineObstacles(obstacles, data.line, planTunnels(data.line, portalFaces(data.line, field), heightAt))
  return {
    heightAt,
    canopyAt: canopyLayer((x, z) => data.forest.coverage(x, z), heightAt),
    obstacles,
    floorAt: (x, z, y) => Math.max(field.sampleHeight(x, z), decks(x, z, y), roofs(x, z, y)),
    waterAt: lakeSurfaceAt(data.atlas),
    sun: { x: 0, y: 0.9, z: 0.4 },
    windDirection: { x: 1, z: 0 },
    windSpeed: 0,
    time: 0,
    elevationOffset: WORLD.elevationOffset,
    half: field.half,
  }
}
