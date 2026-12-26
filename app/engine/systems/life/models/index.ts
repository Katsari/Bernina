/**
 * Model factory for the life system so geometry sets can swap without
 * system changes. Downloaded GLBs are stripped to positions, normals, and
 * vertex colours by `scripts/models.ts`.
 */
import { BufferAttribute, BufferGeometry, Color, Vector3, type Mesh, type Object3D } from 'three'
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { palette } from '../../../palette'
import { choughGeometry, paragliderGeometry, soaringEagleGeometry } from './birds'
import { chamoisGeometry, CHAMOIS_RIG } from './chamois'
import { HIKER_LOOKS, personGeometry, STAFF_LOOKS } from './people'
import { addStillRig, ANIMAL_RIGS, rigAnimal, type AnimalRigSpec } from './rig'

// Served from this site, not a CDN, so the page works offline.
const DECODER_PATH = '/draco/'
const IBEX_URL = '/models/animals/ibex.glb'
const DOG_URL = '/models/animals/bernese.glb'
const COW_URL = '/models/animals/cow.glb'
const COW_PIED_URL = '/models/animals/cow-b.glb'
const EAGLE_URL = '/models/animals/eagle.glb'

/** A body drawn near and far. */
export interface Levels {
  near: BufferGeometry
  far: BufferGeometry
}

/**
 * Every body the life system draws, in model metres, +z forward, feet at
 * y = 0 (birds and wings centred). A four-legged body carries its rig
 * attributes and the spec its feet are found by.
 */
export interface LifeModels {
  ibex: BufferGeometry
  dog: BufferGeometry
  cow: BufferGeometry
  cowPied: BufferGeometry
  chamois: BufferGeometry
  /** Perched, wings folded, with a still rig. */
  eagle: BufferGeometry
  soaringEagle: BufferGeometry
  chough: BufferGeometry
  glider: Levels
  /** One per look of `HIKER_LOOKS` and `STAFF_LOOKS`. */
  hikers: Levels[]
  staff: Levels[]
  rigs: { ibex: AnimalRigSpec; dog: AnimalRigSpec; cow: AnimalRigSpec; chamois: AnimalRigSpec }
}

export type LoadLifeModels = () => Promise<LifeModels>

function dispose(levels: Levels): void {
  levels.near.dispose()
  levels.far.dispose()
}

export function disposeLifeModels(models: LifeModels): void {
  for (const geometry of [models.ibex, models.dog, models.cow, models.cowPied, models.chamois, models.eagle, models.soaringEagle, models.chough]) geometry.dispose()
  dispose(models.glider)
  for (const levels of [...models.hikers, ...models.staff]) dispose(levels)
}

/** The bodies built in code; the four-legged ones and the perched eagle come from `load`. */
export function generatedModels(): Pick<LifeModels, 'chamois' | 'soaringEagle' | 'chough' | 'glider' | 'hikers' | 'staff'> {
  const chamois = chamoisGeometry()
  rigAnimal(chamois, CHAMOIS_RIG)
  return {
    chamois,
    soaringEagle: soaringEagleGeometry(),
    chough: choughGeometry(),
    glider: { near: paragliderGeometry(true), far: paragliderGeometry(false) },
    hikers: HIKER_LOOKS.map((look) => ({ near: personGeometry(look, true), far: personGeometry(look, false) })),
    staff: STAFF_LOOKS.map((look) => ({ near: personGeometry(look, true), far: personGeometry(look, false) })),
  }
}

/** The first mesh of the model with its node transforms baked in, reduced to position, normal and colour. */
function firstMesh(root: Object3D, url: string): BufferGeometry {
  let found: Mesh | null = null
  root.updateMatrixWorld(true)
  root.traverse((object) => {
    if (!found && (object as Mesh).isMesh) found = object as Mesh
  })
  if (!found) throw new Error(`${url}: no mesh`)
  const mesh = found as Mesh
  const source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone()
  source.applyMatrix4(mesh.matrixWorld)
  const geometry = new BufferGeometry()
  for (const name of ['position', 'normal', 'color']) {
    const attribute = source.getAttribute(name)
    if (!attribute) throw new Error(`${url}: no ${name}`)
    const size = name === 'color' ? 3 : attribute.itemSize
    const array = new Float32Array(attribute.count * size)
    for (let i = 0; i < attribute.count; i++) for (let k = 0; k < size; k++) array[i * size + k] = attribute.getComponent(i, k)
    geometry.setAttribute(name, new BufferAttribute(array, size))
  }
  source.dispose()
  return geometry
}

/** The stand-ins as `LifeSystem` loads them by default. Rejects when a model fails to load. */
export async function loadStandInModels(): Promise<LifeModels> {
  const draco = new DRACOLoader().setDecoderPath(DECODER_PATH)
  const loader = new GLTFLoader().setDRACOLoader(draco)
  try {
    const [ibex, dog, cow, cowPied, eagle] = await Promise.all([IBEX_URL, DOG_URL, COW_URL, COW_PIED_URL, EAGLE_URL].map(async (url) => {
      const gltf = await loader.loadAsync(url)
      const geometry = firstMesh(gltf.scene, url)
      gltf.scene.traverse((object: Object3D) => (object as Mesh).geometry?.dispose())
      return geometry
    })) as [BufferGeometry, BufferGeometry, BufferGeometry, BufferGeometry, BufferGeometry]
    return fitStandIns({ ibex, dog, cow, cowPied, eagle })
  } finally {
    draco.dispose()
  }
}

/** Rigs the loaded four-legged bodies, adds the horns and the bells, and joins the generated ones. */
export function fitStandIns(loaded: { ibex: BufferGeometry; dog: BufferGeometry; cow: BufferGeometry; cowPied: BufferGeometry; eagle: BufferGeometry }): LifeModels {
  const ibex = rigAnimal(withHorns(loaded.ibex), ANIMAL_RIGS.ibex)
  const dog = rigAnimal(loaded.dog, ANIMAL_RIGS.dog)
  const cow = rigAnimal(withCowBell(loaded.cow), ANIMAL_RIGS.cow)
  const cowPied = rigAnimal(withCowBell(loaded.cowPied), ANIMAL_RIGS.cow)
  addStillRig(loaded.eagle)
  for (const geometry of [ibex, dog, cow, cowPied, loaded.eagle]) geometry.computeBoundingSphere()
  return {
    ibex, dog, cow, cowPied, eagle: loaded.eagle,
    ...generatedModels(),
    rigs: { ibex: ANIMAL_RIGS.ibex, dog: ANIMAL_RIGS.dog, cow: ANIMAL_RIGS.cow, chamois: CHAMOIS_RIG },
  }
}

/** Horn length along its curve, radius at the root, and sweep, in model metres and radians. */
const HORN_LENGTH = 0.62
const HORN_ROOT = 0.034
const HORN_SWEEP = 2.0
/** Every other ring is wider, which draws the ridges. */
const HORN_RINGS = 14
const HORN_SIDES = 5

// The model's own horns are short stubs; a grown male's curve back over the
// shoulders. Merged in, so the herd stays one draw call.
function withHorns(source: BufferGeometry): BufferGeometry {
  const geometry = source.index ? source.toNonIndexed() : source
  if (geometry !== source) source.dispose()
  const position = geometry.getAttribute('position')
  let zMax = -Infinity
  let zMin = Infinity
  for (let i = 0; i < position.count; i++) {
    zMax = Math.max(zMax, position.getZ(i))
    zMin = Math.min(zMin, position.getZ(i))
  }
  let top = -Infinity
  let rootZ = 0
  for (let i = 0; i < position.count; i++) {
    const z = position.getZ(i)
    if (z < zMax - (zMax - zMin) * 0.2 || Math.abs(position.getX(i)) > 0.08) continue
    if (position.getY(i) > top) {
      top = position.getY(i)
      rootZ = z
    }
  }
  // Sunk into the skull so the stubs end up inside the new horns.
  const rootY = top - 0.07

  const horn: number[] = []
  const hornNormal: number[] = []
  const ring = (k: number, side: number, out: Vector3[], normals: Vector3[]) => {
    const t = k / HORN_RINGS
    // The arc starts nearly upright and turns back and down over the neck.
    const a0 = 0.25
    const a = a0 + t * HORN_SWEEP
    const r = HORN_LENGTH / HORN_SWEEP
    const cx = side * (0.03 + 0.09 * t * t)
    const cy = rootY + r * (Math.sin(a) - Math.sin(a0))
    const cz = rootZ + r * (Math.cos(a) - Math.cos(a0))
    const tx = side * 0.18 * t
    const ty = Math.cos(a)
    const tz = -Math.sin(a)
    const tangent = new Vector3(tx, ty, tz).normalize()
    const u = new Vector3(1, 0, 0).cross(tangent).normalize()
    const v = tangent.clone().cross(u).normalize()
    const radius = HORN_ROOT * (1 - 0.8 * t) * (k % 2 === 1 ? 1.18 : 1) + 0.004
    for (let j = 0; j < HORN_SIDES; j++) {
      const angle = (j / HORN_SIDES) * Math.PI * 2
      const n = u.clone().multiplyScalar(Math.cos(angle)).addScaledVector(v, Math.sin(angle))
      normals.push(n)
      out.push(new Vector3(cx, cy, cz).addScaledVector(n, radius))
    }
  }
  const push = (p: Vector3, n: Vector3) => {
    horn.push(p.x, p.y, p.z)
    hornNormal.push(n.x, n.y, n.z)
  }
  for (const side of [-1, 1]) {
    const rings: Vector3[][] = []
    const normals: Vector3[][] = []
    for (let k = 0; k <= HORN_RINGS; k++) {
      rings.push([])
      normals.push([])
      ring(k, side, rings[k]!, normals[k]!)
    }
    for (let k = 0; k < HORN_RINGS; k++) {
      for (let j = 0; j < HORN_SIDES; j++) {
        const jn = (j + 1) % HORN_SIDES
        const a = rings[k]![j]!
        const b = rings[k]![jn]!
        const c = rings[k + 1]![jn]!
        const d = rings[k + 1]![j]!
        const na = normals[k]![j]!
        const nb = normals[k]![jn]!
        const nc = normals[k + 1]![jn]!
        const nd = normals[k + 1]![j]!
        // Wound counter-clockwise seen from outside, so the faces point out.
        push(a, na), push(b, nb), push(c, nc)
        push(a, na), push(c, nc), push(d, nd)
      }
    }
    const last = rings[HORN_RINGS]!
    const tip = last.reduce((sum, p) => sum.add(p), new Vector3()).multiplyScalar(1 / HORN_SIDES)
    const tipDir = tip.clone().sub(rings[HORN_RINGS - 1]!.reduce((sum, p) => sum.add(p), new Vector3()).multiplyScalar(1 / HORN_SIDES)).normalize()
    tip.addScaledVector(tipDir, 0.03)
    for (let j = 0; j < HORN_SIDES; j++) {
      const jn = (j + 1) % HORN_SIDES
      push(last[j]!, normals[HORN_RINGS]![j]!)
      push(last[jn]!, normals[HORN_RINGS]![jn]!)
      push(tip, tipDir)
    }
  }

  const colour = new Color(palette.ibexHorn)
  const colours: number[] = []
  for (let i = 0; i < horn.length / 3; i++) colours.push(colour.r, colour.g, colour.b)
  return withHeadParts(geometry, horn, hornNormal, colours)
}

/** Appends vertices that turn with the head as one piece, for horns and the cow bell. */
function withHeadParts(source: BufferGeometry, positions: number[], normals: number[], colours: number[]): BufferGeometry {
  const geometry = source.index ? source.toNonIndexed() : source
  if (geometry !== source) source.dispose()
  const extra = positions.length / 3
  const merged = new BufferGeometry()
  for (const name of Object.keys(geometry.attributes)) {
    const attribute = geometry.getAttribute(name) as BufferAttribute
    const size = attribute.itemSize
    const Kind = attribute.array.constructor as new (n: number) => Float32Array
    const array = new Kind((attribute.count + extra) * size)
    array.set(attribute.array as Float32Array)
    const scale = attribute.normalized ? (attribute.array instanceof Uint8Array ? 255 : attribute.array instanceof Uint16Array ? 65535 : 1) : 1
    for (let i = 0; i < extra; i++) {
      const o = (attribute.count + i) * size
      if (name === 'position') array.set(positions.slice(i * 3, i * 3 + 3), o)
      else if (name === 'normal') array.set(normals.slice(i * 3, i * 3 + 3), o)
      else if (name === 'color') {
        array[o] = colours[i * 3]! * scale
        array[o + 1] = colours[i * 3 + 1]! * scale
        array[o + 2] = colours[i * 3 + 2]! * scale
        if (size === 4) array[o + 3] = scale
      }
    }
    merged.setAttribute(name, new BufferAttribute(array, size, attribute.normalized))
  }
  geometry.dispose()
  merged.userData.rigidHeadFrom = extra > 0 ? merged.getAttribute('position').count - extra : Infinity
  return merged
}

/** Neck of `cow.glb` and `cow-b.glb`, in model metres: centre, half width, half height, and the lean of the ring. */
const COLLAR = { y: 1.1, z: 0.7, halfWidth: 0.16, halfHeight: 0.235, lean: 0.3, width: 0.055, thickness: 0.014 }
const COLLAR_SIDES = 20
/** A Swiss Treichel-style bell: height, mouth and crown radius, in metres. */
const BELL = { height: 0.16, mouth: 0.078, crown: 0.045, sides: 12 }

function withCowBell(source: BufferGeometry): BufferGeometry {
  const positions: number[] = []
  const normals: number[] = []
  const colours: number[] = []
  const tint = (hex: number, shade = 1) => {
    const c = new Color(hex)
    return [c.r * shade, c.g * shade, c.b * shade]
  }
  const quad = (a: Vector3, b: Vector3, c: Vector3, d: Vector3, n: Vector3[], rgb: number[]) => {
    for (const k of [0, 1, 2, 0, 2, 3]) {
      const p = [a, b, c, d][k]!
      positions.push(p.x, p.y, p.z)
      normals.push(n[k]!.x, n[k]!.y, n[k]!.z)
      colours.push(rgb[0]!, rgb[1]!, rgb[2]!)
    }
  }

  // The strap is a loop round the neck, leaning forward with it, and sagging at the throat under the bell.
  const along = new Vector3(0, COLLAR.lean, 1).normalize()
  const up = new Vector3(0, 1, -COLLAR.lean).normalize()
  const centre = new Vector3(0, COLLAR.y, COLLAR.z)
  const ringAt = (t: number, grow: number, shift: number) => {
    const a = t * Math.PI * 2
    const sag = Math.max(0, -Math.cos(a)) ** 3 * 0.04
    const p = centre.clone()
      .addScaledVector(up, Math.cos(a) * (COLLAR.halfHeight + grow) - sag)
      .add(new Vector3(Math.sin(a) * (COLLAR.halfWidth + grow), 0, 0))
      .addScaledVector(along, shift)
    const n = new Vector3(Math.sin(a) * COLLAR.halfHeight, 0, 0).addScaledVector(up, Math.cos(a) * COLLAR.halfWidth).normalize()
    return { p, n }
  }
  const leather = tint(palette.cowCollar)
  const stitch = tint(palette.cowCollarStitch)
  const half = COLLAR.width / 2
  for (let i = 0; i < COLLAR_SIDES; i++) {
    const t0 = i / COLLAR_SIDES
    const t1 = (i + 1) / COLLAR_SIDES
    const o0 = ringAt(t0, COLLAR.thickness, 0)
    const o1 = ringAt(t1, COLLAR.thickness, 0)
    const rows = [-half, -half * 0.55, -half * 0.35, half * 0.35, half * 0.55, half]
    for (let r = 0; r < rows.length - 1; r++) {
      const rgb = r === 1 || r === 3 ? stitch : leather
      const a = ringAt(t0, COLLAR.thickness, rows[r]!).p
      const b = ringAt(t1, COLLAR.thickness, rows[r]!).p
      const c = ringAt(t1, COLLAR.thickness, rows[r + 1]!).p
      const d = ringAt(t0, COLLAR.thickness, rows[r + 1]!).p
      quad(a, b, c, d, [o0.n, o1.n, o1.n, o0.n], rgb)
    }
    for (const edge of [-half, half]) {
      const side = along.clone().multiplyScalar(Math.sign(edge))
      const a = ringAt(t0, 0, edge).p
      const b = ringAt(t1, 0, edge).p
      const c = ringAt(t1, COLLAR.thickness, edge).p
      const d = ringAt(t0, COLLAR.thickness, edge).p
      if (edge < 0) quad(a, d, c, b, [side, side, side, side], tint(palette.cowCollar, 0.8))
      else quad(a, b, c, d, [side, side, side, side], tint(palette.cowCollar, 0.8))
    }
  }

  // The bell hangs from the lowest point of the strap, mouth down, a flared cup with a rolled lip.
  const hang = ringAt(0.5, COLLAR.thickness, 0).p
  const top = hang.clone().add(new Vector3(0, -0.015, 0))
  const profile: [radius: number, depth: number][] = [
    [0.012, 0],
    [BELL.crown, 0.012],
    [BELL.crown * 1.08, BELL.height * 0.35],
    [BELL.mouth * 0.9, BELL.height * 0.8],
    [BELL.mouth, BELL.height * 0.95],
    [BELL.mouth * 0.93, BELL.height],
  ]
  const gold = palette.cowBell
  for (let j = 0; j < BELL.sides; j++) {
    const a0 = (j / BELL.sides) * Math.PI * 2
    const a1 = ((j + 1) / BELL.sides) * Math.PI * 2
    // The bell is slightly flattened front to back, like a real Swiss cowbell.
    const at = (a: number, r: number, d: number) => new Vector3(top.x + Math.sin(a) * r, top.y - d, top.z + Math.cos(a) * r * 0.72)
    for (let k = 0; k < profile.length - 1; k++) {
      const [r0, d0] = profile[k]!
      const [r1, d1] = profile[k + 1]!
      const slope = (r1 - r0) / Math.max(d1 - d0, 1e-3)
      const n0 = new Vector3(Math.sin(a0), slope, Math.cos(a0)).normalize()
      const n1 = new Vector3(Math.sin(a1), slope, Math.cos(a1)).normalize()
      const shade = 0.75 + 0.35 * Math.max(0, Math.cos(a0 - 0.6)) - k * 0.03
      const rgb = k === profile.length - 2 ? tint(palette.cowBellShade) : tint(gold, shade)
      quad(at(a0, r0, d0), at(a0, r1, d1), at(a1, r1, d1), at(a1, r0, d0), [n0, n0, n1, n1], rgb)
    }
  }
  // A short loop joins the bell's crown to the strap.
  for (let j = 0; j < 6; j++) {
    const a0 = (j / 6) * Math.PI * 2
    const a1 = ((j + 1) / 6) * Math.PI * 2
    const at = (a: number, d: number) => new Vector3(top.x, top.y + 0.015 - d, top.z).add(new Vector3(Math.sin(a) * 0.008, 0, Math.cos(a) * 0.008))
    const n0 = new Vector3(Math.sin(a0), 0, Math.cos(a0))
    const n1 = new Vector3(Math.sin(a1), 0, Math.cos(a1))
    quad(at(a0, -0.005), at(a0, 0.02), at(a1, 0.02), at(a1, -0.005), [n0, n0, n1, n1], tint(palette.cowBellShade))
  }
  return withHeadParts(source, positions, normals, colours)
}
