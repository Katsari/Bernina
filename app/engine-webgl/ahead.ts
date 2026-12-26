/** A debug probe: what the world pass draws first straight ahead of the camera. */
import { Raycaster, Vector2, type Intersection, type Object3D, type PerspectiveCamera, type Scene } from 'three'

export interface AheadHit {
  /** Name of the nearest named object up the hit object's parents. */
  name: string
  distance: number
  x: number
  y: number
  z: number
}

/** Rays across the middle half of the view, in normalized device coordinates. */
const GRID_X = [-0.4, -0.2, 0, 0.2, 0.4]
const GRID_Y = [-0.3, -0.1, 0.1, 0.3]

function shown(object: Object3D): boolean {
  for (let o: Object3D | null = object; o; o = o.parent) if (!o.visible) return false
  return true
}

function drawn(hit: Intersection): boolean {
  return shown(hit.object)
}

function nameOf(object: Object3D): string {
  for (let o: Object3D | null = object; o; o = o.parent) if (o.name) return o.name
  return object.type
}

/** The first drawn surface along each ray between the near plane and `range` metres; rays that hit nothing are left out. */
export function aheadOf(scene: Scene, camera: PerspectiveCamera, range: number): AheadHit[] {
  const ray = new Raycaster()
  const ndc = new Vector2()
  const out: AheadHit[] = []
  camera.updateMatrixWorld()
  for (const y of GRID_Y) {
    for (const x of GRID_X) {
      ray.setFromCamera(ndc.set(x, y), camera)
      ray.near = camera.near
      ray.far = range
      const hit = ray.intersectObject(scene, true).find(drawn)
      if (hit) out.push({ name: nameOf(hit.object), distance: hit.distance, x: hit.point.x, y: hit.point.y, z: hit.point.z })
    }
  }
  return out
}
