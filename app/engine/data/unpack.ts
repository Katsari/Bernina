// SERP layout: magic, uint32 LE header length, UTF-8 JSON header padded to 4
// bytes, then each array in header order. Coordinates are int32 decimetres.

const MAGIC = 0x53455250 // "SERP" read big-endian, which is the byte order on disk

export interface PackedArray {
  name: string
  dtype: 'int32' | 'float32' | 'float64' | 'uint16' | 'uint8'
  shape: number[]
  offset: number
  length: number
  scale: number
}

export interface PackedHeader {
  kind: string
  arrays: PackedArray[]
  [key: string]: unknown
}

export interface Packed<H extends PackedHeader = PackedHeader> {
  header: H
  raw: Record<string, ArrayBufferView>
  metres(name: string): Float32Array
}

const CTORS = {
  int32: Int32Array,
  float32: Float32Array,
  float64: Float64Array,
  uint16: Uint16Array,
  uint8: Uint8Array,
} as const

export function unpack<H extends PackedHeader = PackedHeader>(buffer: ArrayBuffer): Packed<H> {
  const view = new DataView(buffer)
  if (view.getUint32(0, false) !== MAGIC) {
    throw new Error('not a SERP container')
  }
  const headerLength = view.getUint32(4, true)
  const headerBytes = new Uint8Array(buffer, 8, headerLength)
  const text = new TextDecoder().decode(headerBytes).replace(/\0+$/, '')
  const header = JSON.parse(text) as H
  const base = 8 + headerLength

  const raw: Record<string, ArrayBufferView> = {}
  for (const entry of header.arrays) {
    const Ctor = CTORS[entry.dtype]
    if (!Ctor) throw new Error(`unknown dtype ${entry.dtype} for ${entry.name}`)
    const count = entry.length / Ctor.BYTES_PER_ELEMENT
    // The header is padded to 4 bytes, so every array start is aligned and a
    // typed-array view over the same buffer needs no copy.
    raw[entry.name] = new Ctor(buffer, base + entry.offset, count)
  }

  const cache = new Map<string, Float32Array>()
  return {
    header,
    raw,
    metres(name: string): Float32Array {
      const hit = cache.get(name)
      if (hit) return hit
      const entry = header.arrays.find((a) => a.name === name)
      if (!entry) throw new Error(`no array ${name} in ${header.kind}`)
      const src = raw[name] as unknown as ArrayLike<number>
      const out = new Float32Array(src.length)
      const scale = entry.scale
      // `src` is an ArrayLike, so its index signature is optional under
      // `noUncheckedIndexedAccess`. The loop bound already guarantees the read.
      for (let i = 0; i < src.length; i++) out[i] = (src[i] as number) * scale
      cache.set(name, out)
      return out
    },
  }
}

export async function loadPacked<H extends PackedHeader = PackedHeader>(
  url: string,
): Promise<Packed<H>> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  return unpack<H>(await response.arrayBuffer())
}

export interface Station {
  name: string
  id: number
  lat: number
  lon: number
  distance: number
  offsetFromLine: number
  world: [number, number, number]
  elevation: number
}

export interface Span {
  start: number
  end: number
  name: string
  length: number
  /** Chainage where the river crosses, in metres. */
  river?: number
}

export interface TrackHeader extends PackedHeader {
  kind: 'track'
  lengthMetres: number
  resampleMetres: number
  relation: number
  stations: Station[]
  tunnels: Span[]
  bridges: Span[]
  /** Open track through a building: the line runs through a shed under its roof (OSM `tunnel=building_passage`). */
  passages?: Span[]
  /** Chainage ranges, in metres, where the heights are the swissALTI3D rail bench. */
  benchSpans?: [number, number][]
}

export interface PolygonHeader extends PackedHeader {
  count: number
  names: string[]
  surfaceElevation?: number[]
  /** Rivers only, per line: 0 for a river, 1 for a stream (`WATERWAY`). */
  waterways?: number[]
  /** Rivers only, per line: the OSM width tag in metres, 0 when none. */
  widths?: number[]
  /** Rivers only: metres between the samples of the `profile` array, the measured widths per line. */
  profileStep?: number
  culverts?: number[]
  intermittent?: number[]
}

export interface StreetsHeader extends PackedHeader {
  kind: 'streets'
  count: number
  classes: string[]
  surfaces: string[]
  clearance: number
}

export interface RoadsHeader extends PackedHeader {
  kind: 'roads'
  count: number
  routes: number
  classes: string[]
  shoulder: number
  villageShoulder: number
  clearance: number
  flags: { bridge: number; tunnel: number; gallery: number; village: number; oneway: number; narrow: number; passage: number; street: number }
  /** Each roundabout's centre x and z and its centre line's radius, in metres. */
  rings: [number, number, number][]
  /** Each single-lane run on a two-way road: its middle, length and least asphalt half-width in metres, and why it is single-lane. */
  narrows: RoadNarrow[]
}

export interface RoadNarrow {
  x: number
  z: number
  length: number
  half: number
  /** `hairpin`: a bend too tight for two vehicles; `width`: asphalt too narrow for two lanes. */
  cause: 'hairpin' | 'width'
}

/** swissBUILDINGS3D heights per building part (`scripts/swissbuildings.py`): `eaves` and `ridge`, decimetres above sea level, 0 where unmeasured. */
export interface BuildingHeightsHeader extends PackedHeader {
  kind: 'building-heights'
  count: number
  source: string
}

export interface BuildingsHeader extends PackedHeader {
  kind: 'buildings'
  count: number
  withHeightTag: number
  defaultHeightMetres: number
  namedIndices: number[]
  names: string[]
}
