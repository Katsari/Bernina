/**
 * The 20 m DEM cannot hold a 4 m track bed on a hillside, so the terrain under
 * open track is set to the bed height and blended back to the DEM further
 * out. Under a bridge the ground is only ever lowered; over a tunnel only
 * ever raised. An avalanche gallery stands on a bed like open track, with
 * the ground on its valley side only lowered, so its open bays show, and
 * the slope on its uphill side left as the DEM has it.
 */
import { Vector3 } from 'three'
import type { TrackLine } from '../track/line'
import { atGalleryEnd, GALLERY_SPANS, sideAt, TUBE, valleySide } from '../track/tunnel-plan'
import { splitsOnMainAt, TILES, type Heightfield } from './heightfield'

/** Depth of the terrain bed below the spline point, in metres. The ballast bottom is 0.1 m lower. */
export const BED_DEPTH = 0.35
/** Metres from the line over which the terrain eases back from the bed to the DEM. */
const EASE_START = 10
const BLEND_RADIUS = 45
/**
 * Least ground over a tunnel, in metres above the curve. The portal box is
 * 6.6 m tall, and this buries its back so only the front face shows.
 */
export const TUNNEL_COVER = 9
const SAME_PASS = 80
const CROSSING_STEP = 1
/** Ground behind a portal, up to this far into the hill, is raised to full cover, in metres. */
const PORTAL_REACH = 60
const PORTAL_FULL = 12
const PORTAL_EASE = 40

/** Tunnels shorter than this, in metres, get no raised cover: a hump over a 19 m gallery would bury the bridge decks either side. */
export const SHORT_TUNNEL = 40

const MODE_BED = 1
const MODE_EASE = 2
const MODE_COVER = 3
const MODE_UNDER = 4
export const CORRIDOR_MODE = { bed: MODE_BED, ease: MODE_EASE, cover: MODE_COVER, under: MODE_UNDER } as const

/**
 * Half the width a car needs clear of the ground, in metres: half the 2.42 m
 * body plus 0.4 m for the body ends swinging out on the tightest curve (a
 * 17 m car on bogies 10.2 m apart overhangs 0.33 m at 70 m radius).
 */
export const TRAIN_CLEARANCE_HALF_WIDTH = 1.21 + 0.4
/** Metres of chainage from a tunnel mouth where open track gets its car envelope cleared: the hill behind a mouth reaches one quad out. */
const PORTAL_CLEAR = 40
const PAST_SWITCH = CROSSING_STEP
/** Highest ground allowed under a car, in metres above the curve: 5 cm under its 0.519 m floor. */
const FLOOR_CLEAR = 0.47
/**
 * Least clearance under a bridge deck, in metres below the curve. The deck
 * underside is 1.4 m down; the 30 m DEM often fills the gully a short bridge
 * crosses, and without this the deck would sit in the ground.
 */
const BRIDGE_CLEARANCE = 3
/** Metres under the curve the ground on a gallery's valley side is lowered to: the sill wall and the pillar feet stand clear of it. */
export const GALLERY_VALLEY_DROP = 1
/** Depth of the bed under a gallery, in metres below the curve: under the tube's own floor, so no ground shows inside. */
const GALLERY_BED_DEPTH = -TUBE.floor + 0.15

export interface CorridorTile {
  indices: Int32Array
  targets: Float32Array
  weights: Float32Array
  modes: Uint8Array
  checkX: Float32Array
  checkZ: Float32Array
  checkLimit: Float32Array
}

export interface CorridorReport {
  deepestCut: number
  highestFill: number
}

export interface Corridor {
  tiles: CorridorTile[]
  tileCut: Float32Array
  tileFill: Float32Array
  cut: Map<number, [number, number]>
}

export function corridorReport(corridor: Corridor): CorridorReport {
  let deepestCut = 0
  let highestFill = 0
  for (let t = 0; t < corridor.tileCut.length; t++) {
    deepestCut = Math.max(deepestCut, corridor.tileCut[t]!)
    highestFill = Math.min(highestFill, corridor.tileFill[t]!)
  }
  return { deepestCut, highestFill }
}

export interface PortalMark {
  chainage: number
  x: number
  y: number
  z: number
  dx: number
  dz: number
  length: number
}

export function portalMarks(line: TrackLine): PortalMark[] {
  const marks: PortalMark[] = []
  const point = new Vector3()
  const tangent = new Vector3()
  for (const tunnel of line.tunnels) {
    for (const [s, sign] of [
      [tunnel.start, 1],
      [tunnel.end, -1],
    ] as const) {
      line.pointAtChainage(s, point)
      line.tangentAtChainage(s, tangent)
      const len = Math.hypot(tangent.x, tangent.z) || 1
      marks.push({
        chainage: s,
        x: point.x,
        y: point.y,
        z: point.z,
        dx: (tangent.x / len) * sign,
        dz: (tangent.z / len) * sign,
        length: tunnel.end - tunnel.start,
      })
    }
  }
  return marks
}

export function planCorridor(field: Heightfield, line: TrackLine, tileSize: number): Corridor {
  const size = field.size
  const m = field.metresPerPixel
  const nearest = new Float32Array(size * size).fill(Infinity)
  const owner = new Int32Array(size * size).fill(-1)
  const reach = Math.ceil(BLEND_RADIUS / m) + 1
  const points = line.points
  const chainages = line.chainages
  const count = chainages.length

  for (let k = 0; k < count; k++) {
    const x = points[k * 3]!
    const z = points[k * 3 + 2]!
    const pi = Math.round(field.pixelX(x))
    const pj = Math.round(field.pixelZ(z))
    for (let j = pj - reach; j <= pj + reach; j++) {
      if (j < 0 || j >= size) continue
      const dz = field.worldZ(j) - z
      for (let i = pi - reach; i <= pi + reach; i++) {
        if (i < 0 || i >= size) continue
        const dx = field.worldX(i) - x
        const d = Math.sqrt(dx * dx + dz * dz)
        const index = j * size + i
        if (d < nearest[index]!) {
          nearest[index] = d
          owner[index] = k
        }
      }
    }
  }

  // +1 or -1, the side `sideAt` the valley lies on, at each point inside a gallery; 0 elsewhere.
  const galleryValley = new Int8Array(count)
  const spans = GALLERY_SPANS.map((g) => ({ ...g, valley: valleySide(line, g.start, g.end, (x, z) => field.sampleHeight(x, z)) }))
  for (let k = 0; k < count; k++) {
    if (line.kinds[k] !== 1) continue
    const g = spans.find((span) => chainages[k]! >= span.start && chainages[k]! <= span.end)
    if (g) galleryValley[k] = g.valley
  }
  const onBed = (k: number) => line.kinds[k] === 0 || galleryValley[k] !== 0
  const marks = portalMarks(line).filter((mark) => mark.length >= SHORT_TUNNEL && !atGalleryEnd(mark.chainage))
  const tunnelLength = new Float32Array(count)
  for (const tunnel of line.tunnels) {
    for (let k = 0; k < count; k++) {
      if (chainages[k]! >= tunnel.start && chainages[k]! <= tunnel.end) tunnelLength[k] = tunnel.end - tunnel.start
    }
  }
  const behindPortal = (x: number, z: number, s: number): PortalMark | null => {
    for (const mark of marks) {
      if (Math.abs(s - mark.chainage) > SAME_PASS) continue
      const rx = x - mark.x
      const rz = z - mark.z
      const along = rx * mark.dx + rz * mark.dz
      // Never past the far mouth, or a short tunnel would bury the open
      // track beyond it.
      if (along <= 0 || along > Math.min(PORTAL_REACH, mark.length)) continue
      const across = Math.abs(rx * -mark.dz + rz * mark.dx)
      if (across < PORTAL_EASE) return mark
    }
    return null
  }

  // Only the corners of quads the open line crosses are set to the bed, so the
  // track lies flat and a steep hillside loses no more than it must.
  const bed = new Float32Array(size * size).fill(NaN)
  const bedDistance = new Float32Array(size * size)
  const bedChainage = new Float32Array(size * size)
  const CORNERS = [[0, 0], [1, 0], [0, 1], [1, 1]] as const
  for (let k = 0; k + 1 < count; k++) {
    if (!onBed(k) && !onBed(k + 1)) continue
    const x0 = points[k * 3]!
    const y0 = points[k * 3 + 1]!
    const z0 = points[k * 3 + 2]!
    const x1 = points[k * 3 + 3]!
    const y1 = points[k * 3 + 4]!
    const z1 = points[k * 3 + 5]!
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / CROSSING_STEP))
    for (let t = 0; t <= steps; t++) {
      const f = t / steps
      const near = f < 0.5 ? k : k + 1
      if (!onBed(near)) continue
      const x = x0 + (x1 - x0) * f
      const z = z0 + (z1 - z0) * f
      const y = y0 + (y1 - y0) * f - (galleryValley[near] !== 0 ? GALLERY_BED_DEPTH : BED_DEPTH)
      const s = chainages[k]! + (chainages[k + 1]! - chainages[k]!) * f
      const i = Math.floor(field.pixelX(x))
      const j = Math.floor(field.pixelZ(z))
      for (const [di, dj] of CORNERS) {
        const ci = i + di
        const cj = j + dj
        if (ci < 0 || cj < 0 || ci >= size || cj >= size) continue
        const cxw = field.worldX(ci)
        const czw = field.worldZ(cj)
        if (behindPortal(cxw, czw, s)) continue
        const index = cj * size + ci
        const d = Math.hypot(cxw - x, czw - z)
        let take = Number.isNaN(bed[index]!)
        if (!take) {
          // Where two passes share a corner (the Brusio spiral, tight hairpins) the
          // lower pass gets it; the upper stands on the wall `track/meshes.ts` draws.
          take = Math.abs(s - bedChainage[index]!) < SAME_PASS ? d < bedDistance[index]! : y < bed[index]!
        }
        if (take) {
          bed[index] = y
          bedDistance[index] = d
          bedChainage[index] = s
        }
      }
    }
  }

  const grid = size / tileSize
  const lists: { indices: number[]; targets: number[]; weights: number[]; modes: number[] }[] = Array.from(
    { length: grid * grid },
    () => ({ indices: [], targets: [], weights: [], modes: [] }),
  )
  const push = (index: number, target: number, weight: number, mode: number) => {
    const i = index % size
    const j = (index - i) / size
    const list = lists[Math.floor(j / tileSize) * grid + Math.floor(i / tileSize)]!
    list.indices.push(index)
    list.targets.push(target)
    list.weights.push(weight)
    list.modes.push(mode)
  }
  const smooth = (t: number) => t * t * (3 - 2 * t)
  const tangent = new Vector3()
  const across = new Vector3()

  for (let index = 0; index < size * size; index++) {
    const corner = bed[index]!
    if (!Number.isNaN(corner)) {
      push(index, corner, 0, MODE_BED)
      continue
    }
    const k = owner[index]!
    if (k < 0) continue
    const x = field.worldX(index % size)
    const z = field.worldZ(Math.floor(index / size))
    const mark = behindPortal(x, z, chainages[k]!)
    if (mark) {
      const across = Math.abs((x - mark.x) * -mark.dz + (z - mark.z) * mark.dx)
      const t = across <= PORTAL_FULL ? 0 : (across - PORTAL_FULL) / (PORTAL_EASE - PORTAL_FULL)
      push(index, mark.y + TUNNEL_COVER, smooth(Math.min(t, 1)), MODE_COVER)
      continue
    }
    const d = nearest[index]!
    if (d >= BLEND_RADIUS) continue
    const w = smooth(d <= EASE_START ? 0 : (d - EASE_START) / (BLEND_RADIUS - EASE_START))
    const valley = galleryValley[k]!
    if (valley !== 0) {
      sideAt(line, chainages[k]!, tangent, across)
      const toward = (x - points[k * 3]!) * across.x + (z - points[k * 3 + 2]!) * across.z
      if (toward * valley > 0) push(index, points[k * 3 + 1]! - GALLERY_VALLEY_DROP, w, MODE_UNDER)
    } else if (line.kinds[k] === 2) push(index, points[k * 3 + 1]! - BRIDGE_CLEARANCE, w, MODE_UNDER)
    else if (line.kinds[k] === 0) push(index, points[k * 3 + 1]! - BED_DEPTH, w, MODE_EASE)
    // The last point at each end of a tunnel owns pixels on both sides of
    // the mouth; raising them would bury whatever lies in front of it.
    else if (line.kinds[k - 1] === 1 && line.kinds[k + 1] === 1 && tunnelLength[k]! >= SHORT_TUNNEL) push(index, points[k * 3 + 1]! + TUNNEL_COVER, w, MODE_COVER)
  }

  // Points across a car's width where the floor must stay clear: every bridge,
  // and open track near a mouth. Which corners are too high depends on the
  // heights a tile holds, so `applyCorridorTile` checks them after the stamps.
  const mouths = portalMarks(line).map((mark) => mark.chainage)
  const checkLists: { x: number[]; z: number[]; limit: number[] }[] = Array.from({ length: grid * grid }, () => ({ x: [], z: [], limit: [] }))
  const touched = new Set<number>()
  for (let k = 0; k + 1 < count; k++) {
    const inGallery = galleryValley[k] !== 0 && galleryValley[k + 1] !== 0
    if (line.kinds[k] === 1 && line.kinds[k + 1] === 1 && !inGallery) continue
    const nearMouth = mouths.some((mouth) => Math.abs(chainages[k]! - mouth) <= PORTAL_CLEAR)
    if (!nearMouth && !inGallery && line.kinds[k] !== 2 && line.kinds[k + 1] !== 2) continue
    const x0 = points[k * 3]!
    const y0 = points[k * 3 + 1]!
    const z0 = points[k * 3 + 2]!
    const x1 = points[k * 3 + 3]!
    const y1 = points[k * 3 + 4]!
    const z1 = points[k * 3 + 5]!
    const length = Math.hypot(x1 - x0, z1 - z0) || 1
    const rx = -(z1 - z0) / length
    const rz = (x1 - x0) / length
    const steps = Math.max(1, Math.ceil(length / CROSSING_STEP))
    for (let t = 0; t <= steps; t++) {
      const f = t / steps
      let kind = line.kinds[f < 0.5 ? k : k + 1]
      // The drawn portal face can stand past the switch to tunnel, so checks reach a little way in.
      if (kind === 1 && line.kinds[k] !== 1 && (f - 0.5) * length <= PAST_SWITCH) kind = line.kinds[k]
      if (kind === 1 && line.kinds[k + 1] !== 1 && (0.5 - f) * length <= PAST_SWITCH) kind = line.kinds[k + 1]
      if ((kind === 1 && !inGallery) || (kind === 0 && !nearMouth)) continue
      const limit = y0 + (y1 - y0) * f + FLOOR_CLEAR
      for (let side = -1; side <= 1; side += 0.5) {
        const x = x0 + (x1 - x0) * f + rx * side * TRAIN_CLEARANCE_HALF_WIDTH
        const z = z0 + (z1 - z0) * f + rz * side * TRAIN_CLEARANCE_HALF_WIDTH
        const i = Math.floor(field.pixelX(x))
        const j = Math.floor(field.pixelZ(z))
        touched.clear()
        for (const [di, dj] of CORNERS) {
          const ci = Math.min(Math.max(i + di, 0), size - 1)
          const cj = Math.min(Math.max(j + dj, 0), size - 1)
          touched.add(Math.floor(cj / tileSize) * grid + Math.floor(ci / tileSize))
        }
        for (const tile of touched) {
          const list = checkLists[tile]!
          list.x.push(x)
          list.z.push(z)
          list.limit.push(limit)
        }
      }
    }
  }

  return {
    tiles: lists.map((list, tile) => ({
      indices: Int32Array.from(list.indices),
      targets: Float32Array.from(list.targets),
      weights: Float32Array.from(list.weights),
      modes: Uint8Array.from(list.modes),
      checkX: Float32Array.from(checkLists[tile]!.x),
      checkZ: Float32Array.from(checkLists[tile]!.z),
      checkLimit: Float32Array.from(checkLists[tile]!.limit),
    })),
    tileCut: new Float32Array(grid * grid),
    tileFill: new Float32Array(grid * grid),
    cut: new Map(),
  }
}

const MAIN_UPPER = [0, 1, 3] as const
const MAIN_LOWER = [0, 2, 3] as const
const CROSS_NEAR = [0, 1, 2] as const
const CROSS_FAR = [3, 1, 2] as const

/** Call on the estimate and again whenever real data replaces a tile. */
export function applyCorridorTile(field: Heightfield, corridor: Corridor, tile: number): void {
  const stamps = corridor.tiles[tile]
  if (!stamps) return
  const heights = field.heights
  let cut = 0
  let fill = 0
  for (let n = 0; n < stamps.indices.length; n++) {
    const index = stamps.indices[n]!
    const before = heights[index]!
    const target = stamps.targets[n]!
    const w = stamps.weights[n]!
    let after: number
    switch (stamps.modes[n]) {
      case MODE_BED:
        after = target
        corridor.cut.set(index, [before, target])
        break
      case MODE_EASE:
        after = target * (1 - w) + before * w
        break
      case MODE_UNDER:
        after = Math.min(before, target * (1 - w) + before * w)
        break
      default:
        after = Math.max(before, target * (1 - w) + before * w)
    }
    heights[index] = after
    const delta = before - after
    if (delta > cut) cut = delta
    if (delta < fill) fill = delta
  }
  const tr = Math.floor(tile / TILES.grid)
  const tc = tile % TILES.grid
  field.refreshDiagonals(tc * TILES.size, tr * TILES.size, (tc + 1) * TILES.size - 1, (tr + 1) * TILES.size - 1)
  // Lowering a corner can flip the quad's diagonal (`splitsOnMain`); then the
  // new triangle under the point is lowered too.
  const size = field.size
  const last = size - 1
  for (let n = 0; n < stamps.checkX.length; n++) {
    const x = stamps.checkX[n]!
    const z = stamps.checkZ[n]!
    const limit = stamps.checkLimit[n]!
    const px = Math.min(Math.max(field.pixelX(x), 0), last)
    const pz = Math.min(Math.max(field.pixelZ(z), 0), last)
    const i = Math.min(Math.floor(px), last - 1)
    const j = Math.min(Math.floor(pz), last - 1)
    const fx = px - i
    const fz = pz - j
    const a = j * size + i
    for (let pass = 0; pass < 2 && field.sampleHeight(x, z) > limit; pass++) {
      const main = splitsOnMainAt(heights, size, i, j)
      const corners = main ? (fx >= fz ? MAIN_UPPER : MAIN_LOWER) : fx + fz > 1 ? CROSS_FAR : CROSS_NEAR
      for (const c of corners) {
        const index = a + (c >> 1) * size + (c & 1)
        const before = heights[index]!
        if (before <= limit) continue
        heights[index] = limit
        if (before - limit > cut) cut = before - limit
      }
      field.refreshDiagonals(i, j, i + 1, j + 1)
    }
  }
  corridor.tileCut[tile] = cut
  corridor.tileFill[tile] = fill
}
