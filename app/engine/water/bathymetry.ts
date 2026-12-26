/**
 * What is known about each lake's depth and water, and the real beds that
 * swissBATHY3D measured (`public/data/bathymetry.bin`, `scripts/bathymetry.py`).
 * A lake with no measured bed gets one shaped from its maximum and mean depth.
 */
import type { Packed, PackedHeader } from '../data/unpack'

/**
 * `clear`: a nutrient-poor alpine lake. `milky`: glacial flour, pale and short
 * sighted. `moor`: a bog lake, brown and dim.
 */
export type WaterKind = 'clear' | 'milky' | 'moor'

export interface LakeFacts {
  /** Metres, as published; null where no source was found. */
  max: number | null
  /** Metres; null where no source was found. */
  mean: number | null
  water: WaterKind
  /**
   * Metres of sight under water, to 5 % contrast. No lake here has a published
   * horizontal visibility, so these are chosen from the water kind.
   */
  visibility: number
  source: string
}

export const VISIBILITY: Record<WaterKind, number> = { clear: 30, milky: 8, moor: 9 }

/** Keyed by the OSM name in `lakes.bin`. */
export const LAKE_FACTS: Record<string, LakeFacts> = {
  'St. Moritzersee/Lej da San Murezzan': {
    max: 44, mean: 26, water: 'clear', visibility: VISIBILITY.clear,
    source: 'de.wikipedia.org/wiki/St._Moritzersee',
  },
  'Lej da Silvaplauna': {
    max: 77, mean: 48, water: 'clear', visibility: VISIBILITY.clear,
    source: 'swissBATHY3D (swisstopo); de.wikipedia.org/wiki/Silvaplanersee',
  },
  'Lej da Segl': {
    // Mean from 137 million m³ over 4.1 km². Only the east part of the lake lies in the box.
    max: 71, mean: 33, water: 'clear', visibility: VISIBILITY.clear,
    source: 'swissBATHY3D (swisstopo); de.wikipedia.org/wiki/Silsersee',
  },
  'Lej da Champfèr': {
    max: 34, mean: 16.9, water: 'clear', visibility: VISIBILITY.clear,
    source: 'swissBATHY3D (swisstopo); de.wikipedia.org/wiki/Lej_da_Champfèr',
  },
  'Lago Bianco': {
    // Mean from 18.6 million m³ over 1.44 km² at full level.
    max: 53, mean: 13, water: 'milky', visibility: VISIBILITY.milky,
    source: 'schweizersee.ch/lago_bianco_pontresina; de.wikipedia.org/wiki/Lago_Bianco',
  },
  'Lago di Poschiavo': {
    // 84 m in Treccani, 98 m in the HLS. Mean from 111.1 million m³ over 1.98 km².
    max: 85, mean: 56, water: 'clear', visibility: VISIBILITY.clear,
    source: 'en.wikipedia.org/wiki/Lago_di_Poschiavo',
  },
  'Lej da Staz': {
    max: 4.7, mean: null, water: 'moor', visibility: VISIBILITY.moor,
    source: 'de.wikipedia.org/wiki/Stazersee',
  },
  'Lej Nair': {
    max: 12, mean: null, water: 'moor', visibility: VISIBILITY.moor,
    source: 'bergfischer.ch/seen/lej-nair-berninapass',
  },
  'Lej Pitschen': { max: null, mean: null, water: 'moor', visibility: VISIBILITY.moor, source: 'none found' },
  'Lago Palù': { max: 15, mean: null, water: 'clear', visibility: VISIBILITY.clear, source: 'it.wikipedia.org/wiki/Lago_Palù' },
  // Reservoirs: the dam height bounds the depth; the maximum is estimated from it.
  'Lago di Alpe Gera': {
    max: null, mean: 65, water: 'milky', visibility: 10,
    source: 'progettodighe.it/dighe/alpe-gera (68 million m³, 174 m dam)',
  },
  'Lago Campo Moro': {
    max: null, mean: 31, water: 'clear', visibility: 20,
    source: 'en.wikipedia.org/wiki/Campo_Moro_dams (11 million m³, 96 m dam)',
  },
  'Lago di San Giacomo': { max: null, mean: null, water: 'clear', visibility: 20, source: 'progettodighe.it (91.5 m dam)' },
  'Lej da Vadret': { max: null, mean: null, water: 'milky', visibility: VISIBILITY.milky, source: 'none found' },
  'Lago glaciale di Fellaria': { max: null, mean: null, water: 'milky', visibility: VISIBILITY.milky, source: 'none found' },
  'Lago Scerscen': { max: null, mean: null, water: 'milky', visibility: VISIBILITY.milky, source: 'none found' },
}

/** Estimated where only the dam is known: the water stands a little under its crest. */
const DAM_DEPTH: Record<string, number> = {
  'Lago di Alpe Gera': 150,
  'Lago Campo Moro': 85,
  'Lago di San Giacomo': 85,
}

export function lakeFacts(name: string): LakeFacts {
  return LAKE_FACTS[name] ?? { max: null, mean: null, water: 'clear', visibility: VISIBILITY.clear, source: 'none found' }
}

/**
 * Metres. Published where known; else from the dam; else about 3 % of the
 * lake's width, which gives a 150 m tarn 4.5 m.
 * @param size Square root of the lake's area, in metres.
 */
export function lakeMaxDepth(name: string, size: number): number {
  return LAKE_FACTS[name]?.max ?? DAM_DEPTH[name] ?? Math.min(60, Math.max(3, size * 0.03))
}

/** Share of the maximum a lake of unknown mean depth averages, near the Engadin lakes' 0.47 to 0.62. */
export const DEFAULT_MEAN_SHARE = 0.5

export interface BedGrid {
  name: string
  x0: number
  z0: number
  cell: number
  w: number
  h: number
  /** Metres under the surface, row by row; NaN where not measured. */
  depth: Float32Array
}

interface BathymetryHeader extends PackedHeader {
  cell: number
  lakes: { name: string; x0: number; z0: number; w: number; h: number; offset: number }[]
}

export function readBedGrids(packed: Packed): BedGrid[] {
  const header = packed.header as BathymetryHeader
  const all = packed.metres('depth')
  return header.lakes.map((lake) => {
    const depth = new Float32Array(lake.w * lake.h)
    for (let k = 0; k < depth.length; k++) {
      const v = all[lake.offset + k]!
      depth[k] = v > 0 ? v : NaN
    }
    return { name: lake.name, x0: lake.x0, z0: lake.z0, cell: header.cell, w: lake.w, h: lake.h, depth }
  })
}

/** Bilinear between measured cells. @returns Metres, or NaN off the grid or next to a cell with no data. */
export function sampleBed(grid: BedGrid, x: number, z: number): number {
  const fi = (x - grid.x0) / grid.cell
  const fj = (z - grid.z0) / grid.cell
  const i = Math.floor(fi)
  const j = Math.floor(fj)
  if (i < 0 || j < 0 || i + 1 >= grid.w || j + 1 >= grid.h) return NaN
  const tx = fi - i
  const tz = fj - j
  const d = grid.depth
  const k = j * grid.w + i
  const top = d[k]! + (d[k + 1]! - d[k]!) * tx
  const bottom = d[k + grid.w]! + (d[k + grid.w + 1]! - d[k + grid.w]!) * tx
  return top + (bottom - top) * tz
}

/**
 * The shaped bed: depth rises as a power of the distance from the shore over
 * the farthest distance, so the deepest water lies where the lake is widest.
 * A power under 1 gives steep sides and a flat floor, over 1 a funnel.
 */
export function profileDepth(d: number, reach: number, max: number, power: number): number {
  if (d <= 0) return 0
  return max * Math.pow(Math.min(d / reach, 1), power)
}

/**
 * The power that gives `mean` over the lake's water.
 * @param histogram Water area per distance band of `band` metres from the shore.
 * @param depthAt Final depth at a distance for a power: the profile blended with the shore ramp.
 */
export function fitPower(histogram: Float64Array, band: number, mean: number, depthAt: (d: number, power: number) => number): number {
  let total = 0
  for (let b = 0; b < histogram.length; b++) total += histogram[b]!
  const average = (power: number) => {
    let sum = 0
    for (let b = 0; b < histogram.length; b++) if (histogram[b]! > 0) sum += histogram[b]! * depthAt((b + 0.5) * band, power)
    return sum / total
  }
  let lo = 0.05
  let hi = 6
  if (average(lo) <= mean) return lo
  if (average(hi) >= mean) return hi
  for (let k = 0; k < 40; k++) {
    const mid = Math.sqrt(lo * hi)
    if (average(mid) > mean) lo = mid
    else hi = mid
  }
  return Math.sqrt(lo * hi)
}
