/**
 * The golden eagle's three levels of detail as plain arrays, and the rule
 * that picks one by the bird's size on screen.
 */
import { writeBill, writeBody, writeEyes, writeGape, writeHackles, type BodyShape } from './body'
import { addFoldMorph } from './fold-morph'
import { writeLegs } from './limbs'
import { MeshWriter, type BirdMeshData } from './mesh-writer'
import { writePlumage, type Detail } from './plumage'

/** Near model, follow distance, far away. */
export const BIRD_LODS: readonly Detail[] = [2, 1, 0]

export function buildEagleMesh(detail: Detail): BirdMeshData {
  const writer = new MeshWriter()
  const rings = detail === 2 ? 62 : detail === 1 ? 30 : 14
  const segments = detail === 2 ? 40 : detail === 1 ? 22 : 10
  writeBody(writer, rings, segments)
  const bodyEnd = writer.vertexCount
  const billRows = detail === 2 ? 18 : detail === 1 ? 8 : 3
  writeBill(writer, billRows, detail === 2 ? 16 : detail === 1 ? 10 : 6)
  const gapeStart = writer.vertexCount
  writeGape(writer, Math.max(3, billRows))
  const gapeEnd = writer.vertexCount
  if (detail > 0) writeEyes(writer, detail === 2 ? 8 : 3, detail === 2 ? 20 : 10, detail === 2)
  writeLegs(writer, detail === 2 ? 10 : detail === 1 ? 7 : 5, detail === 2 ? 3 : detail === 1 ? 2 : 1, detail > 0, detail)
  writePlumage(writer, detail)
  const hacklesStart = writer.vertexCount
  if (detail === 2) writeHackles(writer)
  const data = writer.finish()
  // The same body, gape and hackles fluffed, and fluffed with the neck drawn in, in the same vertex order: their differences are the perched bulk and the full neck the fold morph adds.
  const fluffAs = (shape: BodyShape) => {
    const w = new MeshWriter()
    writeBody(w, rings, segments, shape)
    writeGape(w, Math.max(3, billRows), shape)
    if (detail === 2) writeHackles(w, shape)
    return w.finish()
  }
  const gapeCount = gapeEnd - gapeStart
  addFoldMorph(data, { fluffed: fluffAs('fluffed'), fullNeck: fluffAs('fullNeck'), ranges: [[0, bodyEnd, 0], [gapeStart, gapeEnd, bodyEnd], [hacklesStart, data.positions.length / 3, bodyEnd + gapeCount]] })
  return data
}

/**
 * Wingspan on screen in pixels below which each level gives way to the next:
 * the near model needs room for its fine feathers, and the far model closes
 * the finger slots before they would shimmer.
 */
export const LOD_SPAN_PIXELS = [520, 150] as const
/** Share of a switch point the span must move past before the level changes back, so a bird at the edge does not flip each frame. */
export const LOD_HYSTERESIS = 0.12

/**
 * The level for a wingspan `spanPixels` wide on screen, given the level
 * drawn last frame (`current`, an index into `BIRD_LODS`).
 */
export function pickLod(spanPixels: number, current: number): number {
  let next = 0
  while (next < LOD_SPAN_PIXELS.length && spanPixels < LOD_SPAN_PIXELS[next]!) next++
  if (next === current) return current
  // Moving to a finer level needs the span past the switch point by the margin; a coarser one, under it by the margin.
  const edge = LOD_SPAN_PIXELS[Math.min(next, current)]!
  const margin = edge * LOD_HYSTERESIS
  if (next < current && spanPixels < edge + margin) return current
  if (next > current && spanPixels > edge - margin) return current
  return next
}
