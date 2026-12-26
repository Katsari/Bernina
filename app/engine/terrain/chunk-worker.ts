/**
 * Messages are handled in the order sent, so a build sees every height and
 * mask update sent before it. Finished arrays are transferred, not copied.
 * Messages in:
 *   init    { size, metresPerPixel, heights, forest, glacier, sun }
 *   heights { i0, j0, width, data }   a rectangle of rows, `width` pixels wide
 *   mask    { name, data }
 *   build   { id, cx, cy, lod, centreX, centreZ }
 *   forest  { buffer }   the packed forests file; the worker rasterises it,
 *                        keeps the mask and sends a copy back
 *   sun     { sun }      a new sun direction for every later build
 *   far     { id, png?, half, elevationOffset, fog }   builds the far ring
 *                        with the current sun; `png` once, kept after that
 *   ribbons { data, coarsest }   more x, z, height points the levels up to
 *                        `coarsest` pixels per quad stay under
 *   detail-shape { data }   pixels the corridor and shores shaped, 1 each
 *   detail-data { t, buffer, encoding, samples }   one detail tile file, once
 *   detail  { id, tr, tc, level, perPixel, tilePixels, centreX, centreZ, channel }
 *   shell   { id, level, i, j }   one square of the canopy shell
 * Messages out: { id, position, normal, color, terrain }, and
 * { type: 'detail', id, ...arrays } after a detail message, and
 * { type: 'forest', data } after a forest message, and
 * { type: 'far', id, ...arrays } after a far message, and
 * { type: 'shell', id, arrays } after a shell message, `arrays` null when
 * no crown stands in the square.
 */
import { CHUNK_PIXELS, GroundPainter, type TerrainLayers } from './chunk-build'
import { buildChunk } from './builder'
import { RibbonIndex } from './ribbons'
import { Heightfield } from './heightfield'
import { unpack, type PolygonHeader } from '../data/unpack'
import { Mask, polygonMask } from './masks'
import { buildFarArrays } from './far'
import type { Png16 } from '../data/png16'
import { buildDetailArrays, decodeDetailTile, DETAIL_STEPS, lowerUnder, tileRelief } from './detail-build'
import { buildShellSquare } from '../foliage/canopy-shell'

interface WorkerScope {
  onmessage: ((event: MessageEvent) => void) | null
  postMessage(message: unknown, transfer: Transferable[]): void
}

const scope = self as unknown as WorkerScope
let field: Heightfield | null = null
let layers: TerrainLayers | null = null
let painter: GroundPainter | null = null
let farPng: Png16 | null = null
let shaped: Uint8Array | null = null
let ribbons: RibbonIndex | null = null
const detailTiles = new Map<number, Promise<Float32Array>>()

scope.onmessage = (event: MessageEvent) => {
  const message = event.data
  switch (message.type) {
    case 'init': {
      field = new Heightfield(message.size, message.metresPerPixel, message.heights)
      layers = {
        forest: new Mask(message.size, message.metresPerPixel, message.forest),
        glacier: new Mask(message.size, message.metresPerPixel, message.glacier),
      }
      painter = new GroundPainter(field, layers, message.sun, message.smoothShading === true)
      ribbons = new RibbonIndex(field, CHUNK_PIXELS)
      break
    }
    case 'ribbons': {
      ribbons?.add(message.data, message.coarsest)
      break
    }
    case 'heights': {
      if (!field) return
      const rows = message.data.length / message.width
      for (let r = 0; r < rows; r++) {
        field.heights.set(
          message.data.subarray(r * message.width, (r + 1) * message.width),
          (message.j0 + r) * field.size + message.i0,
        )
      }
      field.refreshDiagonals(message.i0, message.j0, message.i0 + message.width - 1, message.j0 + rows - 1)
      break
    }
    case 'mask': {
      if (!field || !layers) return
      layers[message.name as keyof TerrainLayers] = new Mask(field.size, field.metresPerPixel, message.data)
      painter = new GroundPainter(field, layers, painter!.sun, painter!.smoothShading)
      break
    }
    case 'rasterise': {
      if (!field || !layers) return
      const mask = polygonMask(unpack<PolygonHeader>(message.buffer), field)
      layers[message.layer as keyof TerrainLayers] = mask
      painter = new GroundPainter(field, layers, painter!.sun, painter!.smoothShading)
      const copy = mask.data.slice()
      scope.postMessage({ type: 'rasterised', layer: message.layer, data: copy }, [copy.buffer])
      break
    }
    case 'sun': {
      if (!field || !layers) return
      painter = new GroundPainter(field, layers, message.sun, painter?.smoothShading)
      break
    }
    case 'far': {
      if (message.png) farPng = message.png as Png16
      if (!farPng || !painter) return
      const arrays = buildFarArrays(farPng, message.half, painter.sun, message.elevationOffset, message.fog)
      scope.postMessage({ type: 'far', id: message.id, ...arrays }, [
        arrays.position.buffer,
        arrays.normal.buffer,
        arrays.color.buffer,
        arrays.terrain.buffer,
      ])
      break
    }
    case 'detail-shape': {
      shaped = message.data
      break
    }
    case 'detail-data': {
      if (!detailTiles.has(message.t)) detailTiles.set(message.t, decodeDetailTile(message.buffer, message.encoding, message.samples))
      break
    }
    case 'detail': {
      if (!field) return
      const grid = field.size / message.tilePixels
      const stored = detailTiles.get(message.tr * grid + message.tc)
      if (!stored) return
      void stored.then((data) => {
        if (!field || !painter) return
        const relief = tileRelief(data, shaped, field.size, message)
        if (message.channel) lowerUnder(field, relief, message, DETAIL_STEPS[message.level]!, message.channel)
        const arrays = buildDetailArrays(field, painter, relief, message, DETAIL_STEPS[message.level]!, {
          x: message.centreX,
          z: message.centreZ,
        })
        scope.postMessage({ type: 'detail', id: message.id, ...arrays }, [
          arrays.position.buffer,
          arrays.normal.buffer,
          arrays.color.buffer,
          arrays.terrain.buffer,
          arrays.relief.buffer,
          arrays.grid.buffer,
        ])
      })
      break
    }
    case 'shell': {
      if (!field || !layers) return
      const arrays = buildShellSquare(field, layers.forest, message, (x0, z0, x1, z1, visit) => ribbons?.inRect(x0, z0, x1, z1, visit))
      const transfer = arrays ? [arrays.position, arrays.lift, arrays.normal, arrays.kind, arrays.crown, arrays.index].map((a) => a.buffer) : []
      scope.postMessage({ type: 'shell', id: message.id, arrays }, transfer)
      break
    }
    case 'build': {
      if (!field || !painter || !ribbons) return
      const arrays = buildChunk(field, painter, ribbons, message)
      scope.postMessage({ id: message.id, ...arrays }, [
        arrays.position.buffer,
        arrays.normal.buffer,
        arrays.color.buffer,
        arrays.terrain.buffer,
      ])
      break
    }
  }
}
