import {
  Box3,
  BufferAttribute,
  Color,
  Group,
  Mesh,
  PlaneGeometry,
  Sphere,
  Vector3,
  type BufferGeometry,
  type Object3D,
  type PerspectiveCamera,
} from 'three'
import { makeFlatShaded } from '../geometry'
import { createToonMaterial } from '../materials'
import { palette } from '../../engine/palette'
import { CONSIST_NAME } from './consist'
import { createConsist } from './train-review'
import { disposeModel, loadModel, modelClassFor } from './index'

export type ReviewView = 'front' | 'side' | 'threequarter' | 'aerial'

// `npm run models` turns every model to face +Z. Front and side are yawed about
// 17 degrees toward +Z so a second face lands across the toon ramp break.
const DIRECTIONS: Record<ReviewView, Vector3> = {
  front: new Vector3(0.3, 0.14, 1),
  side: new Vector3(1, 0.14, 0.3),
  threequarter: new Vector3(0.85, 0.45, 0.85),
  // 45 degrees down, broadside: seen along a long train the far cars are too small to compare.
  aerial: new Vector3(1, 1, 0),
}

// A long lens reads close to orthographic, so proportions can be judged.
// Threequarter stays wider so its two visible sides do not flatten into one plane.
const FIELD_OF_VIEW: Record<ReviewView, number> = {
  front: 20,
  side: 20,
  threequarter: 28,
  // The world's lens: this view shows what the player sees from the air.
  aerial: 60,
}

/** About the height the player sees the train from. */
const AERIAL_HEIGHT = 60

/** The camera is then pulled in until the model's own vertices fit. */
const FRAMING_MARGIN = 1.06

const TARGET_FILL = 0.7

const GROUND_SPAN = 30

/** About one square per model; smaller squares alias into noise. */
const CHECKER_SQUARE = 2.5

/** Level with the lowest vertex, the ground would bury the outline hull. */
const GROUND_CLEARANCE = 2.5

export interface ModelReview {
  group: Group
  dispose(): void
}

/** The camera's aspect must already be set. */
export async function createModelReview(
  name: string,
  view: ReviewView,
  camera: PerspectiveCamera,
): Promise<ModelReview> {
  const group = new Group()
  group.name = `model-review-${name}-${view}`

  // `train/consist` is the assembly in `consist.ts`, not a file.
  const assembled = name === CONSIST_NAME ? await createConsist() : null
  let model: Object3D
  let outline: number
  if (assembled) {
    model = assembled.group
    outline = modelClassFor('/models/train/x.glb').outline
  } else {
    const url = `/models/${name}.glb`
    const modelClass = modelClassFor(url)
    outline = modelClass.outline
    model = await loadModel(url, modelClass)
  }
  group.add(model)
  model.updateMatrixWorld(true)

  const box = new Box3().setFromObject(model)
  const sphere = box.getBoundingSphere(new Sphere())
  const radius = Math.max(sphere.radius, 0.001)

  const groundGeometry = buildCheckerGround(radius)
  const ground = new Mesh(
    groundGeometry,
    createToonMaterial({ vertexColors: true, noise: 0.02, name: 'review-ground' }),
  )
  ground.name = 'review-ground'
  ground.position.y = box.min.y - Math.max(outline, 0.01) * GROUND_CLEARANCE
  group.add(ground)

  frameCamera(camera, silhouettePoints(model), sphere, view)

  return {
    group,
    dispose(): void {
      if (assembled) assembled.dispose()
      else disposeModel(model as Group)
      groundGeometry.dispose()
      ;(ground.material as { dispose(): void }).dispose()
      group.removeFromParent()
    },
  }
}

// Two tones, because no single grey separates from every palette colour:
// `roofDarkGrey` and `wallPaleGrey` keep a worst-case contrast of 2.49.
function buildCheckerGround(radius: number): BufferGeometry {
  const span = radius * GROUND_SPAN
  const squares = Math.max(2, Math.round(GROUND_SPAN / CHECKER_SQUARE))
  const geometry = makeFlatShaded(new PlaneGeometry(span, span, squares, squares))
  geometry.rotateX(-Math.PI / 2)

  const position = geometry.getAttribute('position')
  const colors = new Float32Array(position.count * 3)
  const light = new Color(palette.wallPaleGrey)
  const dark = new Color(palette.roofDarkGrey)
  const step = span / squares

  // One tone per triangle, picked from its centroid. `makeFlatShaded` has
  // already split every vertex, and a per-vertex lookup would put a gradient
  // across any triangle whose corners fall in different squares.
  for (let t = 0; t < position.count; t += 3) {
    let x = 0
    let z = 0
    for (let k = 0; k < 3; k++) {
      x += position.getX(t + k)
      z += position.getZ(t + k)
    }
    const column = Math.floor((x / 3 + span / 2) / step)
    const row = Math.floor((z / 3 + span / 2) / step)
    const tone = (column + row) % 2 === 0 ? light : dark
    for (let k = 0; k < 3; k++) {
      colors[(t + k) * 3] = tone.r
      colors[(t + k) * 3 + 1] = tone.g
      colors[(t + k) * 3 + 2] = tone.b
    }
  }

  geometry.setAttribute('color', new BufferAttribute(colors, 3))
  return geometry
}

// Vertices, not bounding box corners: a box corner is usually empty air, as
// beside a spruce tip. Outline hulls only repeat every point, so they are skipped.
function silhouettePoints(model: Object3D): Float32Array {
  const meshes: Mesh[] = []
  let total = 0
  const walk = (object: Object3D): void => {
    // A part marked `framing: false`, the consist's track, is not what the
    // camera is being aimed at, and nothing under it counts either.
    if (object.userData.framing === false) return
    const mesh = object as Mesh
    const position = mesh.isMesh && !mesh.userData.sharesGeometry
      ? mesh.geometry.getAttribute('position')
      : null
    if (position) {
      meshes.push(mesh)
      total += position.count
    }
    for (const child of object.children) walk(child)
  }
  walk(model)

  const points = new Float32Array(total * 3)
  const point = new Vector3()
  let at = 0
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position')!
    for (let i = 0; i < position.count; i++) {
      point.fromBufferAttribute(position as BufferAttribute, i).applyMatrix4(mesh.matrixWorld)
      points[at++] = point.x
      points[at++] = point.y
      points[at++] = point.z
    }
  }
  return points
}

/** Iterates, because screen size is not linear in distance. The aerial view is capped at `AERIAL_HEIGHT`. */
function frameCamera(
  camera: PerspectiveCamera,
  points: Float32Array,
  sphere: Sphere,
  view: ReviewView,
): void {
  const direction = DIRECTIONS[view]!.clone().normalize()
  camera.fov = FIELD_OF_VIEW[view]!
  const halfFov = (camera.fov * Math.PI) / 360
  let distance = (sphere.radius * FRAMING_MARGIN) / Math.sin(halfFov)

  const place = (at: number): void => {
    camera.position.copy(direction).multiplyScalar(at).add(sphere.center)
    camera.lookAt(sphere.center)
    camera.near = 0.01
    camera.far = at + sphere.radius * GROUND_SPAN
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld(true)
  }

  place(distance)
  for (let step = 0; step < 12; step++) {
    const fill = projectedFill(camera, points)
    if (fill <= 0 || Math.abs(fill - TARGET_FILL) < 0.005) break
    distance *= fill / TARGET_FILL
    place(distance)
  }

  if (view === 'aerial') {
    const capped = AERIAL_HEIGHT / direction.y
    if (capped < distance) place(capped)
  }
}

const projected = new Vector3()

function projectedFill(camera: PerspectiveCamera, points: Float32Array): number {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < points.length; i += 3) {
    projected.set(points[i]!, points[i + 1]!, points[i + 2]!).project(camera)
    if (projected.x < minX) minX = projected.x
    if (projected.x > maxX) maxX = projected.x
    if (projected.y < minY) minY = projected.y
    if (projected.y > maxY) maxY = projected.y
  }
  // Clip space runs -1 to 1, so a span of 2 is the whole frame.
  return Math.max((maxX - minX) / 2, (maxY - minY) / 2)
}
