import {
  Box3,
  DoubleSide,
  FrontSide,
  Group,
  Matrix4,
  Mesh,
  Sphere,
  type BufferGeometry,
  type Material,
  type Object3D,
} from 'three'
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { addOutline, createToonMaterial } from '../materials'

// Served from this site, not a CDN, so the page works offline.
// `scripts/copy-draco.mjs` keeps it matched to the installed `three`.
const DECODER_PATH = '/draco/'

let gltfLoader: GLTFLoader | null = null
let dracoLoader: DRACOLoader | null = null
// Single sheets (petals, blades, leaf cards) need both faces: a front-facing
// material draws nothing when the camera is behind them.
const modelMaterials = new Map<'front' | 'double', ReturnType<typeof createToonMaterial>>()

function getLoader(): GLTFLoader {
  if (!gltfLoader) {
    dracoLoader = new DRACOLoader().setDecoderPath(DECODER_PATH)
    gltfLoader = new GLTFLoader().setDRACOLoader(dracoLoader)
  }
  return gltfLoader
}

function getModelMaterial(doubleSided: boolean) {
  const key = doubleSided ? 'double' : 'front'
  let material = modelMaterials.get(key)
  if (!material) {
    material = createToonMaterial({
      vertexColors: true,
      noise: 0.03,
      name: `model-${key}`,
      side: doubleSided ? DoubleSide : FrontSide,
    })
    modelMaterials.set(key, material)
  }
  return material
}

// Outlines only on the train, the animals and the buildings. Thickness is in
// metres, not a share of the model, so the line weighs the same on a 2 m animal
// and an 18 m coach.
const MODEL_CLASSES: { prefix: string; outline: number; doubleSided: boolean }[] = [
  { prefix: '/models/train/', outline: 0.03, doubleSided: false },
  { prefix: '/models/animals/', outline: 0.008, doubleSided: false },
  { prefix: '/models/scatter/', outline: 0, doubleSided: true },
  { prefix: '/models/track/', outline: 0, doubleSided: false },
]

export function modelClassFor(url: string): { outline: number; doubleSided: boolean } {
  const match = MODEL_CLASSES.find((entry) => url.includes(entry.prefix))
  return match
    ? { outline: match.outline, doubleSided: match.doubleSided }
    : { outline: 0, doubleSided: false }
}

export interface LoadModelOptions {
  /** Metres; 0 is no outline. `auto` scales it to the bounding sphere. */
  outline?: number | 'auto'
  doubleSided?: boolean
}

/** A fixed offset would vanish on a large model and swallow a small one. */
const AUTO_OUTLINE_FRACTION = 0.012

/** Exported so anything placed against a model can clear its outline hull. */
export function autoOutlineThickness(radius: number): number {
  return radius * AUTO_OUTLINE_FRACTION
}

/** `scripts/models.ts` strips every file to positions, normals and vertex colours. */
export async function loadModel(url: string, options: LoadModelOptions = {}): Promise<Group> {
  const gltf = await getLoader().loadAsync(url)

  const group = new Group()
  group.name = url

  const meshes: Mesh[] = []
  gltf.scene.traverse((object: Object3D) => {
    if ((object as Mesh).isMesh) meshes.push(object as Mesh)
  })

  const requested = options.outline ?? 0
  const thickness =
    requested === 'auto'
      ? autoOutlineThickness(
          new Box3().setFromObject(gltf.scene).getBoundingSphere(new Sphere()).radius,
        )
      : requested

  for (const mesh of meshes) {
    const loaded = mesh.material
    if (Array.isArray(loaded)) loaded.forEach((m: Material) => m.dispose())
    else loaded?.dispose?.()
    mesh.material = getModelMaterial(options.doubleSided === true)
    if (thickness > 0) addOutline(mesh, thickness)
  }

  group.add(gltf.scene)
  return group
}

const IDENTITY = new Matrix4()

/** Cloned, with node transforms baked in. Throws when the group holds no mesh. */
export function modelGeometry(root: Object3D): BufferGeometry {
  let found: Mesh | null = null
  root.updateMatrixWorld(true)
  root.traverse((object) => {
    if (!found && (object as Mesh).isMesh) found = object as Mesh
  })
  if (!found) throw new Error(`no mesh in ${root.name}`)
  const mesh = found as Mesh
  const geometry = mesh.geometry.clone()
  if (!mesh.matrixWorld.equals(IDENTITY)) geometry.applyMatrix4(mesh.matrixWorld)
  return geometry
}

/** Outline hulls share their mesh's geometry, so each geometry is disposed once. */
export function disposeModel(group: Group): void {
  const seen = new Set<BufferGeometry>()
  group.traverse((object: Object3D) => {
    const mesh = object as Mesh
    if (!mesh.isMesh) return
    if (!seen.has(mesh.geometry)) {
      seen.add(mesh.geometry)
      mesh.geometry.dispose()
    }
    // The shared model material is disposed once in disposeModelLoader.
    if (mesh.userData.sharesGeometry) (mesh.material as Material).dispose()
  })
  group.removeFromParent()
}

export function disposeModelLoader(): void {
  dracoLoader?.dispose()
  dracoLoader = null
  gltfLoader = null
  for (const material of modelMaterials.values()) material.dispose()
  modelMaterials.clear()
}
