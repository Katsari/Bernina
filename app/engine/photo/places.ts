export const PLACE_RANGE = 3000
const SIGHT_RANGE = 20000

const ITALIAN = new Set(['Tirano', 'Villa di Tirano', 'Bianzone'])

interface Place {
  name: string
  x: number
  z: number
  /** A lake's shore as x, z pairs; the place is then the whole water. */
  ring?: Float32Array
}

export interface StationLike {
  name: string
  world: ArrayLike<number>
}

export interface LakeRings {
  names: readonly string[]
  coords: ArrayLike<number>
  /** Ring `p` is points `offsets[p]` to `offsets[p + 1]`. */
  offsets: ArrayLike<number>
}

/** OSM names carry a second language, a note or a technical suffix; the photo keeps the first plain name. */
export function cleanName(raw: string): string {
  return raw
    .split('/')[0]!
    .replace(/\s*\(.*\)\s*/g, ' ')
    .replace(/\b(Naturspeichersee|Staz|RhB)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function isItalian(name: string): boolean {
  return ITALIAN.has(name)
}

function insideRing(ring: Float32Array, x: number, z: number): boolean {
  let inside = false
  const n = ring.length / 2
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2]!
    const zi = ring[i * 2 + 1]!
    const xj = ring[j * 2]!
    const zj = ring[j * 2 + 1]!
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

export interface NamedPoint {
  name: string
  x: number
  z: number
}

export interface PlacesFile {
  peaks: (NamedPoint & { ele: number; y: number })[]
  places: (NamedPoint & { kind: 'town' | 'village' | 'hamlet'; y: number })[]
}

export const PLACES_PATH = '/data/places.json'

export class PlaceNames {
  private readonly places: Place[] = []

  constructor(stations: readonly StationLike[], lakes: LakeRings | null) {
    for (const s of stations) this.places.push({ name: cleanName(s.name), x: s.world[0]!, z: s.world[2]! })
    if (lakes) {
      for (let p = 0; p < lakes.names.length; p++) {
        const name = cleanName(lakes.names[p] ?? '')
        const start = lakes.offsets[p]!
        const end = lakes.offsets[p + 1]!
        if (!name || end - start < 3) continue
        const ring = new Float32Array((end - start) * 2)
        let x = 0
        let z = 0
        for (let v = start; v < end; v++) {
          ring[(v - start) * 2] = lakes.coords[v * 2]!
          ring[(v - start) * 2 + 1] = lakes.coords[v * 2 + 1]!
          x += lakes.coords[v * 2]!
          z += lakes.coords[v * 2 + 1]!
        }
        this.places.push({ name, x: x / (end - start), z: z / (end - start), ring })
      }
    }
  }

  addPoints(file: PlacesFile): void {
    for (const p of [...file.peaks, ...file.places]) {
      const name = cleanName(p.name)
      if (name) this.places.push({ name, x: p.x, z: p.z })
    }
  }

  /** '' when none is within `PLACE_RANGE`. On a lake, the lake. */
  nameAt(x: number, z: number): string {
    let best = ''
    let bestD = PLACE_RANGE
    for (const place of this.places) {
      let d = Math.hypot(place.x - x, place.z - z)
      if (place.ring) {
        if (insideRing(place.ring, x, z)) return place.name
        for (let v = 0; v < place.ring.length; v += 2) d = Math.min(d, Math.hypot(place.ring[v]! - x, place.ring[v + 1]! - z))
      }
      if (d <= bestD) {
        bestD = d
        best = place.name
      }
    }
    return best
  }
}

/** The point under the camera when the view clears the ground within `SIGHT_RANGE`. */
export function lookPoint(
  from: { x: number; y: number; z: number },
  dir: { x: number; y: number; z: number },
  groundAt: (x: number, z: number) => number,
): { x: number; z: number } {
  let step = 5
  let t = 0
  while (t < SIGHT_RANGE) {
    const next = t + step
    const x = from.x + dir.x * next
    const z = from.z + dir.z * next
    if (from.y + dir.y * next <= groundAt(x, z)) {
      // Halve the last step to land within a metre or two of the ground.
      let lo = t
      let hi = next
      for (let k = 0; k < 8; k++) {
        const mid = (lo + hi) / 2
        if (from.y + dir.y * mid <= groundAt(from.x + dir.x * mid, from.z + dir.z * mid)) hi = mid
        else lo = mid
      }
      return { x: from.x + dir.x * hi, z: from.z + dir.z * hi }
    }
    t = next
    // Longer steps farther out, where a metre of error means nothing.
    step = Math.min(200, step * 1.25)
  }
  return { x: from.x, z: from.z }
}
