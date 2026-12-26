// Station coordinates are the OSM station nodes in `track.bin`. The Brusio spiral's
// point is the centre of its loop in the OSM line.
import { Vector3 } from 'three'
import { toWorld } from '../engine/geo'
import type { Heightfield } from '../engine/terrain/heightfield'
import type { TrackLine } from '../engine/track/line'

export interface WorldPreset {
  label: string
  lat: number
  lon: number
  target?: 'track' | 'ground'
  aerialHeight?: number
}

export const WORLD_PRESETS: Record<string, WorldPreset> = {
  alpgrum: { label: 'Alp Grüm', lat: 46.3745132, lon: 10.0312223 },
  poschiavo: { label: 'Poschiavo', lat: 46.3246452, lon: 10.0545003 },
  brusio: { label: 'Brusio spiral viaduct', lat: 46.2542175, lon: 10.1278742 },
  // Diavolezza, 2,978 m: the highest DEM point within 600 m of 46.4106, 9.9606, where
  // the 2,800 m snowline crosses its flanks. Ospizio Bernina is the summit station at 2,253 m.
  ospizio: { label: 'Ospizio Bernina', lat: 46.4125, lon: 10.0228 },
  diavolezza: { label: 'Diavolezza', lat: 46.416, lon: 9.96043, target: 'ground', aerialHeight: 200 },
  // The two places near the line with the most swissALTI3D relief the 20 m grid misses.
  cavaglia: { label: 'Cavaglia gorge', lat: 46.36645, lon: 10.0269, target: 'ground' },
  poschiavoslope: { label: 'Poschiavo slopes', lat: 46.33547, lon: 10.06111, target: 'ground' },
}

export type WorldView = 'aerial' | 'track' | 'station' | 'ground' | 'high' | 'village'
export const WORLD_VIEWS: WorldView[] = ['aerial', 'track', 'station', 'ground', 'high', 'village']

export function isWorldPreset(name: string): boolean {
  return name in WORLD_PRESETS
}

const AERIAL_HEIGHT = 300
/** Horizontal distance of the aerial camera from the place, in metres, so it looks down at 45 degrees. */
const AERIAL_OFFSET = 300
const TRACK_HEIGHT = 60
const TRACK_BACK = 250
const REACH = 80
const EYE_HEIGHT = 2.5
const GROUND_OFFSETS = [150, 250, 400]
/** Height and distance of the `high` view, in metres. */
const HIGH_HEIGHT = 200
const HIGH_OFFSET = 400
/** Height and distance of the `village` view, in metres. */
const VILLAGE_HEIGHT = 30
const VILLAGE_OFFSET = 160
const HEADINGS = 16

export interface PresetCamera {
  position: Vector3
  target: Vector3
  chainage: number
}

function sightClearance(field: Heightfield, a: Vector3, b: Vector3): number {
  let lowest = Infinity
  // The last tenth is left out: every line of sight meets the ground at the target.
  for (let k = 1; k < 36; k++) {
    const f = k / 40
    const x = a.x + (b.x - a.x) * f
    const y = a.y + (b.y - a.y) * f
    const z = a.z + (b.z - a.z) * f
    lowest = Math.min(lowest, y - field.sampleHeight(x, z))
  }
  return lowest
}

export function presetCamera(name: string, view: WorldView, field: Heightfield, line: TrackLine): PresetCamera {
  const preset = WORLD_PRESETS[name] ?? WORLD_PRESETS.alpgrum!
  const place = toWorld(preset.lat, preset.lon)
  const points = line.points
  const count = line.chainages.length
  let nearest = 0
  let nearestD = Infinity
  let first = -1
  for (let i = 0; i < count; i++) {
    const d = Math.hypot(points[i * 3]! - place.x, points[i * 3 + 2]! - place.z)
    if (d < nearestD) {
      nearestD = d
      nearest = i
    }
    if (first < 0 && d < REACH) first = i
  }
  if (first < 0) first = nearest
  const target = new Vector3(
    place.x,
    preset.target === 'ground' ? field.sampleHeight(place.x, place.z) : points[nearest * 3 + 1]!,
    place.z,
  )
  const chainage = line.chainages[nearest]!

  if (view === 'track') {
    const position = line.pointAtChainage(Math.max(line.chainages[first]! - TRACK_BACK, 0), new Vector3())
    position.y += TRACK_HEIGHT
    field.clampAboveTerrain(position, 20)
    return { position, target, chainage }
  }

  if (view === 'ground') {
    // Eye height on the ground, not at a fixed height over the place, so the
    // grass and the tree trunks are at their real size in the picture. Of the
    // spots tried, the one with the clearest line to the place wins, less a
    // penalty for standing far above or below it, so the view stays at the
    // place and not down the valley from it.
    let best = new Vector3()
    let bestScore = -Infinity
    const candidate = new Vector3()
    for (const offset of GROUND_OFFSETS) {
      for (let h = 0; h < HEADINGS; h++) {
        const angle = (h / HEADINGS) * Math.PI * 2
        const x = place.x + Math.cos(angle) * offset
        const z = place.z + Math.sin(angle) * offset
        candidate.set(x, field.sampleHeight(x, z) + EYE_HEIGHT, z)
        const score = sightClearance(field, candidate, target) - Math.abs(candidate.y - target.y) * 0.5
        if (score > bestScore) {
          bestScore = score
          best = candidate.clone()
        }
      }
    }
    return { position: best, target, chainage }
  }

  const close = view === 'station'
  const village = view === 'village'
  const offset = close ? 180 : village ? VILLAGE_OFFSET : view === 'high' ? HIGH_OFFSET : AERIAL_OFFSET
  const above = close ? 60 : village ? VILLAGE_HEIGHT : view === 'high' ? HIGH_HEIGHT : (preset.aerialHeight ?? AERIAL_HEIGHT)
  const height = field.sampleHeight(place.x, place.z) + above
  let best = new Vector3()
  let bestScore = -Infinity
  const candidate = new Vector3()
  for (let h = 0; h < HEADINGS; h++) {
    const angle = (h / HEADINGS) * Math.PI * 2
    candidate.set(place.x + Math.cos(angle) * offset, height, place.z + Math.sin(angle) * offset)
    const score = sightClearance(field, candidate, target)
    if (score > bestScore) {
      bestScore = score
      best = candidate.clone()
    }
  }
  field.clampAboveTerrain(best, village ? VILLAGE_HEIGHT : 30)
  return { position: best, target, chainage }
}
