// Optimizes the raw 2022 Toyota GR86 glTF into public/models/cars/gr86.glb:
// normalizes scale to metres (+Z forward, tire bottoms at y = 0), strips
// embedded PNGs and hidden engine bay geometry, merges body and wheel parts
// by canonical material name, and applies Draco compression.
import { Document, NodeIO, PropertyType, type Material, type Mesh, type Node, type Primitive } from '@gltf-transform/core'
import { ALL_EXTENSIONS, KHRDracoMeshCompression } from '@gltf-transform/extensions'
import { dedup, draco, prune, weld } from '@gltf-transform/functions'
import draco3d from 'draco3dgltf'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, constants } from 'node:zlib'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const INPUT = resolve(ROOT, 'assets/raw/cars/2022_toyota_gr86_-_eu.glb')
const OUTPUT = resolve(ROOT, 'public/models/cars/gr86.glb')

// Raw FBX export has a 0.01 root scale that leaves the car 4.26 cm long.
const SCALE_TO_METRES = 100

const WHEEL_MAP: Record<string, 'wheel_fl' | 'wheel_fr' | 'wheel_rl' | 'wheel_rr'> = {
  tire_1: 'wheel_fl',
  tyre_2: 'wheel_fr',
  tire_3: 'wheel_rl',
  tire_4: 'wheel_rr',
}

const MATERIAL_MAP: Record<string, string> = {
  CAR_Paint: 'paint',
  glass: 'glass',
  red_glass: 'red_glass',
  glass_Ligt: 'brake_light',
  Pastic_Ext: 'trim',
  Black_Color_CP: 'black_trim',
  mirror: 'mirror',
  Cabin_1_Met: 'cabin',
  lether: 'leather',
  grile: 'grille',
  logos: 'logo',
  Dashboard: 'dashboard',
  tyre: 'tire',
  material: 'rim',
  disk: 'brake_disc',
}

interface Bucket {
  positions: number[]
  normals: number[]
  uvs: number[]
  indices: number[]
  hasUv: boolean
}

function addPrimitiveToBucket(
  bucket: Bucket,
  prim: Primitive,
  worldMat: number[],
  scale: number,
  offsetX: number,
  offsetY: number,
  offsetZ: number,
  keepUv = false,
): void {
  const posAcc = prim.getAttribute('POSITION')
  if (!posAcc) return
  const normAcc = prim.getAttribute('NORMAL')
  const uvAcc = keepUv ? prim.getAttribute('TEXCOORD_0') : null
  const idxAcc = prim.getIndices()

  const baseVertex = bucket.positions.length / 3
  const v = [0, 0, 0]
  const n = [0, 1, 0]
  const t = [0, 0]

  // Normal matrix for rigid + uniform scale is just the upper-left 3x3 normalized.
  const m = worldMat
  for (let i = 0; i < posAcc.getCount(); i++) {
    posAcc.getElement(i, v)
    const wx = (m[0]! * v[0]! + m[4]! * v[1]! + m[8]! * v[2]! + m[12]!) * scale - offsetX
    const wy = (m[1]! * v[0]! + m[5]! * v[1]! + m[9]! * v[2]! + m[13]!) * scale - offsetY
    const wz = (m[2]! * v[0]! + m[6]! * v[1]! + m[10]! * v[2]! + m[14]!) * scale - offsetZ
    bucket.positions.push(wx, wy, wz)

    if (normAcc) {
      normAcc.getElement(i, n)
      const nx = m[0]! * n[0]! + m[4]! * n[1]! + m[8]! * n[2]!
      const ny = m[1]! * n[0]! + m[5]! * n[1]! + m[9]! * n[2]!
      const nz = m[2]! * n[0]! + m[6]! * n[1]! + m[10]! * n[2]!
      const len = Math.hypot(nx, ny, nz) || 1
      bucket.normals.push(nx / len, ny / len, nz / len)
    } else {
      bucket.normals.push(0, 1, 0)
    }

    if (keepUv) {
      bucket.hasUv = true
      if (uvAcc) {
        uvAcc.getElement(i, t)
        bucket.uvs.push(t[0]!, t[1]!)
      } else {
        bucket.uvs.push(0, 0)
      }
    }
  }

  if (idxAcc) {
    for (let i = 0; i < idxAcc.getCount(); i++) {
      bucket.indices.push(baseVertex + idxAcc.getScalar(i))
    }
  } else {
    for (let i = 0; i < posAcc.getCount(); i++) {
      bucket.indices.push(baseVertex + i)
    }
  }
}

function getBucket(map: Map<string, Bucket>, key: string): Bucket {
  let b = map.get(key)
  if (!b) {
    b = { positions: [], normals: [], uvs: [], indices: [], hasUv: false }
    map.set(key, b)
  }
  return b
}

function computePrimCenterZ(prim: Primitive, worldMat: number[], scale: number): number {
  const posAcc = prim.getAttribute('POSITION')
  if (!posAcc) return 0
  const m = worldMat
  const v = [0, 0, 0]
  let minZ = Infinity
  let maxZ = -Infinity
  for (let i = 0; i < posAcc.getCount(); i++) {
    posAcc.getElement(i, v)
    const wz = (m[2]! * v[0]! + m[6]! * v[1]! + m[10]! * v[2]! + m[14]!) * scale
    if (wz < minZ) minZ = wz
    if (wz > maxZ) maxZ = wz
  }
  return (minZ + maxZ) * 0.5
}

function findWheelAncestor(node: Node): 'wheel_fl' | 'wheel_fr' | 'wheel_rl' | 'wheel_rr' | null {
  let cur: Node | null = node
  while (cur) {
    const mapped = WHEEL_MAP[cur.getName()]
    if (mapped) return mapped
    const parent = cur.getParentNode()
    cur = parent ?? null
  }
  return null
}

async function main(): Promise<void> {
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'draco3d.decoder': await draco3d.createDecoderModule(),
      'draco3d.encoder': await draco3d.createEncoderModule(),
    })

  const src = await io.read(INPUT)
  const srcRoot = src.getRoot()

  // First pass: find minimum Y (tire bottom) and wheel hub centers in metres.
  let minY = Infinity
  const wheelBounds = new Map<string, { min: [number, number, number]; max: [number, number, number] }>()

  for (const node of srcRoot.listNodes()) {
    const mesh = node.getMesh()
    if (!mesh) continue
    const wheelKey = findWheelAncestor(node)
    const m = node.getWorldMatrix()
    const v = [0, 0, 0]
    for (const prim of mesh.listPrimitives()) {
      const matName = prim.getMaterial()?.getName() ?? ''
      if (matName === 'engine') continue
      const pos = prim.getAttribute('POSITION')
      if (!pos) continue
      for (let i = 0; i < pos.getCount(); i++) {
        pos.getElement(i, v)
        const wx = (m[0]! * v[0]! + m[4]! * v[1]! + m[8]! * v[2]! + m[12]!) * SCALE_TO_METRES
        const wy = (m[1]! * v[0]! + m[5]! * v[1]! + m[9]! * v[2]! + m[13]!) * SCALE_TO_METRES
        const wz = (m[2]! * v[0]! + m[6]! * v[1]! + m[10]! * v[2]! + m[14]!) * SCALE_TO_METRES
        if (wy < minY) minY = wy
        if (wheelKey) {
          let b = wheelBounds.get(wheelKey)
          if (!b) {
            b = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
            wheelBounds.set(wheelKey, b)
          }
          if (wx < b.min[0]) b.min[0] = wx
          if (wx > b.max[0]) b.max[0] = wx
          if (wy < b.min[1]) b.min[1] = wy
          if (wy > b.max[1]) b.max[1] = wy
          if (wz < b.min[2]) b.min[2] = wz
          if (wz > b.max[2]) b.max[2] = wz
        }
      }
    }
  }

  const wheelCenters = new Map<string, [number, number, number]>()
  for (const [key, b] of wheelBounds) {
    wheelCenters.set(key, [
      (b.min[0] + b.max[0]) * 0.5,
      (b.min[1] + b.max[1]) * 0.5 - minY,
      (b.min[2] + b.max[2]) * 0.5,
    ])
  }

  // Second pass: bucket geometry into body, light_front, light_rear, and 4 wheel groups.
  const bodyBuckets = new Map<string, Bucket>()
  const frontLightBucket: Bucket = { positions: [], normals: [], uvs: [], indices: [], hasUv: false }
  const rearLightBucket: Bucket = { positions: [], normals: [], uvs: [], indices: [], hasUv: false }
  const wheelBuckets = new Map<string, Map<string, Bucket>>()
  for (const key of Object.values(WHEEL_MAP)) wheelBuckets.set(key, new Map())

  // Preserve the crisp original Toyota & GR86 badge texture (63 KB PNG).
  let logoTexBytes: Uint8Array | null = null
  let logoTexMime = 'image/png'
  for (const m of srcRoot.listMaterials()) {
    if (m.getName() === 'logos') {
      const tex = m.getBaseColorTexture()
      if (tex) {
        logoTexBytes = tex.getImage()
        logoTexMime = tex.getMimeType() || 'image/png'
      }
      break
    }
  }

  for (const node of srcRoot.listNodes()) {
    const mesh = node.getMesh()
    if (!mesh) continue
    const wheelKey = findWheelAncestor(node)
    const m = node.getWorldMatrix()

    for (const prim of mesh.listPrimitives()) {
      const rawMat = prim.getMaterial()?.getName() ?? ''
      if (rawMat === 'engine') continue

      if (wheelKey) {
        const center = wheelCenters.get(wheelKey)!
        const canonical = MATERIAL_MAP[rawMat] ?? 'trim'
        const bucket = getBucket(wheelBuckets.get(wheelKey)!, canonical)
        addPrimitiveToBucket(bucket, prim, m, SCALE_TO_METRES, center[0], center[1] + minY, center[2])
      } else if (rawMat === 'Light_Map') {
        const cz = computePrimCenterZ(prim, m, SCALE_TO_METRES)
        const target = cz > 0 ? frontLightBucket : rearLightBucket
        addPrimitiveToBucket(target, prim, m, SCALE_TO_METRES, 0, minY, 0)
      } else if (rawMat === 'glass') {
        const cz = computePrimCenterZ(prim, m, SCALE_TO_METRES)
        // Front headlight / marker covers are crystal clear; rear lamp lens is red; cabin windows stay tinted.
        const canonical = cz > 1.35 ? 'headlight_lens' : cz < -1.7 ? 'red_glass' : 'glass'
        const bucket = getBucket(bodyBuckets, canonical)
        addPrimitiveToBucket(bucket, prim, m, SCALE_TO_METRES, 0, minY, 0)
      } else {
        const canonical = MATERIAL_MAP[rawMat] ?? 'trim'
        const bucket = getBucket(bodyBuckets, canonical)
        addPrimitiveToBucket(bucket, prim, m, SCALE_TO_METRES, 0, minY, 0, canonical === 'logo')
      }
    }
  }

  // Build clean output document.
  const dst = new Document()
  const buffer = dst.createBuffer('gr86')
  const scene = dst.createScene('gr86')
  const materials = new Map<string, Material>()

  const MATERIAL_COLOR: Record<string, [number, number, number, number]> = {
    paint: [0.72, 0.13, 0.16, 1],
    glass: [0.1, 0.14, 0.18, 0.72],
    headlight_lens: [0.92, 0.96, 1.0, 0.22],
    red_glass: [0.55, 0.06, 0.08, 0.85],
    brake_light: [0.82, 0.06, 0.06, 1],
    light_front: [0.95, 0.95, 0.9, 1],
    light_rear: [0.75, 0.08, 0.08, 1],
    tire: [0.12, 0.13, 0.14, 1],
    rim: [0.38, 0.41, 0.45, 1],
    brake_disc: [0.58, 0.6, 0.63, 1],
    trim: [0.14, 0.15, 0.17, 1],
    black_trim: [0.09, 0.1, 0.11, 1],
    grille: [0.11, 0.12, 0.13, 1],
    mirror: [0.72, 0.77, 0.82, 1],
    logo: [0.78, 0.81, 0.85, 1],
    cabin: [0.16, 0.17, 0.19, 1],
    leather: [0.13, 0.13, 0.15, 1],
    dashboard: [0.14, 0.16, 0.19, 1],
  }

  const logoTexture = logoTexBytes ? dst.createTexture('logo_badge').setImage(logoTexBytes).setMimeType(logoTexMime) : null

  function getMat(name: string): Material {
    let mat = materials.get(name)
    if (!mat) {
      const c = MATERIAL_COLOR[name] ?? [0.2, 0.2, 0.2, 1]
      mat = dst.createMaterial(name).setBaseColorFactor(c).setRoughnessFactor(0.5).setMetallicFactor(0.0)
      if (name === 'logo' && logoTexture) {
        mat.setBaseColorTexture(logoTexture)
      }
      materials.set(name, mat)
    }
    return mat
  }

  function createMeshFromBuckets(meshName: string, buckets: Map<string, Bucket>): Mesh {
    const mesh = dst.createMesh(meshName)
    for (const [matName, b] of buckets) {
      if (b.indices.length === 0) continue
      const posAcc = dst.createAccessor().setType('VEC3').setArray(new Float32Array(b.positions)).setBuffer(buffer)
      const normAcc = dst.createAccessor().setType('VEC3').setArray(new Float32Array(b.normals)).setBuffer(buffer)
      const maxIdx = b.positions.length / 3
      const idxArray = maxIdx > 65535 ? new Uint32Array(b.indices) : new Uint16Array(b.indices)
      const idxAcc = dst.createAccessor().setType('SCALAR').setArray(idxArray).setBuffer(buffer)
      const prim = dst
        .createPrimitive()
        .setAttribute('POSITION', posAcc)
        .setAttribute('NORMAL', normAcc)
        .setIndices(idxAcc)
        .setMaterial(getMat(matName))
      if (b.hasUv && b.uvs.length === (b.positions.length / 3) * 2) {
        const uvAcc = dst.createAccessor().setType('VEC2').setArray(new Float32Array(b.uvs)).setBuffer(buffer)
        prim.setAttribute('TEXCOORD_0', uvAcc)
      }
      mesh.addPrimitive(prim)
    }
    return mesh
  }

  const rootNode = dst.createNode('gr86')
  scene.addChild(rootNode)

  const bodyNode = dst.createNode('body').setMesh(createMeshFromBuckets('body', bodyBuckets))
  rootNode.addChild(bodyNode)

  const frontLightMap = new Map<string, Bucket>([['light_front', frontLightBucket]])
  rootNode.addChild(dst.createNode('light_front').setMesh(createMeshFromBuckets('light_front', frontLightMap)))

  const rearLightMap = new Map<string, Bucket>([['light_rear', rearLightBucket]])
  rootNode.addChild(dst.createNode('light_rear').setMesh(createMeshFromBuckets('light_rear', rearLightMap)))

  for (const [key, buckets] of wheelBuckets) {
    const center = wheelCenters.get(key)!
    const wheelNode = dst
      .createNode(key)
      .setTranslation(center)
      .setMesh(createMeshFromBuckets(key, buckets))
    rootNode.addChild(wheelNode)
  }

  await dst.transform(
    weld(),
    prune(),
    dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.MESH, PropertyType.TEXTURE] }),
    draco({
      method: 'edgebreaker',
      quantizePosition: 12,
      quantizeNormal: 8,
      encodeSpeed: 5,
      decodeSpeed: 5,
    }),
  )
  dst.createExtension(KHRDracoMeshCompression).setRequired(true)

  mkdirSync(dirname(OUTPUT), { recursive: true })
  await io.write(OUTPUT, dst)

  // Report stats.
  let totalTris = 0
  let totalPrims = 0
  for (const mesh of dst.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      totalPrims++
      const idx = prim.getIndices()
      totalTris += (idx ? idx.getCount() : prim.getAttribute('POSITION')!.getCount()) / 3
    }
  }
  const rawBytes = readFileSync(OUTPUT)
  const brotliBytes = brotliCompressSync(rawBytes, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_SIZE_HINT]: rawBytes.length },
  }).length

  console.log(`Wrote ${OUTPUT}`)
  console.log(`  Primitives (draw calls): ${totalPrims}`)
  console.log(`  Triangles: ${Math.round(totalTris)}`)
  console.log(`  Raw size: ${(rawBytes.length / 1024).toFixed(1)} KB`)
  console.log(`  Brotli size: ${(brotliBytes / 1024).toFixed(1)} KB`)
  console.log('  Wheel centers (m):')
  for (const [key, c] of wheelCenters) {
    console.log(`    ${key}: [${c.map((v) => v.toFixed(3)).join(', ')}]`)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
