/**
 * Camera paths for the showcase video: smooth curves through keyframes,
 * walked at an eased, nearly constant speed, as flyer poses.
 */
import { CatmullRomCurve3, Vector3 } from 'three'

export interface Pose {
  x: number
  y: number
  z: number
  /** Radians; 0 looks north (-Z), positive turns west. */
  heading: number
  /** Radians, positive looks up. */
  pitch: number
  /** Radians, positive rolls right. */
  bank: number
  /** Vertical field of view, degrees. */
  fov: number
  vx: number
  vy: number
  vz: number
}

export interface PathSpec {
  /** Camera positions, walked in order. Two points make a straight glide. */
  eye: Vector3[]
  /** Points looked at, walked in step with the eye. One point holds the gaze. */
  look: Vector3[]
  /** Field of view at the start and the end, degrees. */
  fov?: [number, number]
  /** Bank in degrees as a function of the eased position along the path, 0 to 1. */
  bank?: (s: number) => number
  /**
   * How much the walk slows at the ends: 0 is constant speed, 1 a full
   * ease in and out. Cuts want motion already under way, so the default is low.
   */
  ease?: number
}

export type PathFn = (u: number, seconds: number) => Pose

function curve(points: Vector3[]): (s: number) => Vector3 {
  if (points.length === 1) return () => points[0]!.clone()
  if (points.length === 2) return (s) => points[0]!.clone().lerp(points[1]!, s)
  const c = new CatmullRomCurve3(points, false, 'centripetal')
  c.arcLengthDivisions = 400
  return (s) => c.getPointAt(Math.min(Math.max(s, 0), 1))
}

const smooth = (u: number) => u * u * (3 - 2 * u)

/** A path as a function of the shot's progress `u`, 0 to 1, and its length in seconds. */
export function path(spec: PathSpec): PathFn {
  const eye = curve(spec.eye)
  const look = curve(spec.look)
  const ease = spec.ease ?? 0.3
  const fov = spec.fov ?? [50, 50]
  const walk = (u: number) => u + (smooth(u) - u) * ease
  const at = (u: number) => {
    const s = walk(u)
    return { e: eye(s), l: look(s), s }
  }
  return (u, seconds) => {
    const { e, l, s } = at(u)
    const d = new Vector3().subVectors(l, e)
    const h = 0.5 / (seconds * 60)
    const a = at(Math.max(u - h, 0)).e
    const b = at(Math.min(u + h, 1)).e
    const dt = ((Math.min(u + h, 1) - Math.max(u - h, 0)) * seconds) || 1
    return {
      x: e.x,
      y: e.y,
      z: e.z,
      heading: Math.atan2(-d.x, -d.z),
      pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)),
      bank: ((spec.bank ? spec.bank(s) : 0) * Math.PI) / 180,
      fov: fov[0] + (fov[1] - fov[0]) * s,
      vx: (b.x - a.x) / dt,
      vy: (b.y - a.y) / dt,
      vz: (b.z - a.z) / dt,
    }
  }
}

/** A point `distance` metres from `from` toward a compass bearing, degrees clockwise from north. */
export function toward(from: Vector3, bearing: number, distance: number, dy = 0): Vector3 {
  const r = (bearing * Math.PI) / 180
  return new Vector3(from.x + Math.sin(r) * distance, from.y + dy, from.z - Math.cos(r) * distance)
}
