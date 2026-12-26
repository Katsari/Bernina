/** A test cube carrying everything the pipeline must remove or rewrite. */
import { Document, NodeIO } from '@gltf-transform/core'
import { KHRLightsPunctual, KHRMaterialsEmissiveStrength } from '@gltf-transform/extensions'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const HALF = 1

/** One quad per face: four corner positions in counter-clockwise order seen from outside. */
const FACES: { normal: [number, number, number]; corners: [number, number, number][] }[] = [
  {
    normal: [1, 0, 0],
    corners: [
      [1, -1, 1],
      [1, -1, -1],
      [1, 1, -1],
      [1, 1, 1],
    ],
  },
  {
    normal: [-1, 0, 0],
    corners: [
      [-1, -1, -1],
      [-1, -1, 1],
      [-1, 1, 1],
      [-1, 1, -1],
    ],
  },
  {
    normal: [0, 1, 0],
    corners: [
      [-1, 1, 1],
      [1, 1, 1],
      [1, 1, -1],
      [-1, 1, -1],
    ],
  },
  {
    normal: [0, -1, 0],
    corners: [
      [-1, -1, -1],
      [1, -1, -1],
      [1, -1, 1],
      [-1, -1, 1],
    ],
  },
  {
    normal: [0, 0, 1],
    corners: [
      [-1, -1, 1],
      [1, -1, 1],
      [1, 1, 1],
      [-1, 1, 1],
    ],
  },
  {
    normal: [0, 0, -1],
    corners: [
      [1, -1, -1],
      [-1, -1, -1],
      [-1, 1, -1],
      [1, 1, -1],
    ],
  },
]

/** Index of the face that carries the second material, so a mirror is visible. */
const MARK_FACE = 0

const UVS: [number, number][] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
]

interface FaceMesh {
  position: Float32Array<ArrayBuffer>
  normal: Float32Array<ArrayBuffer>
  uv: Float32Array<ArrayBuffer>
  index: Uint16Array<ArrayBuffer>
}

function buildFaces(faceIndices: number[], scale: number): FaceMesh {
  const count = faceIndices.length * 4
  const position = new Float32Array(count * 3)
  const normal = new Float32Array(count * 3)
  const uv = new Float32Array(count * 2)
  const index = new Uint16Array(faceIndices.length * 6)

  faceIndices.forEach((faceIndex, slot) => {
    const face = FACES[faceIndex]
    for (let corner = 0; corner < 4; corner++) {
      const v = slot * 4 + corner
      position[v * 3] = face.corners[corner][0] * HALF * scale
      position[v * 3 + 1] = face.corners[corner][1] * HALF * scale
      position[v * 3 + 2] = face.corners[corner][2] * HALF * scale
      normal[v * 3] = face.normal[0]
      normal[v * 3 + 1] = face.normal[1]
      normal[v * 3 + 2] = face.normal[2]
      uv[v * 2] = UVS[corner][0]
      uv[v * 2 + 1] = UVS[corner][1]
    }
    const base = slot * 4
    const out = slot * 6
    index.set([base, base + 1, base + 2, base, base + 2, base + 3], out)
  })

  return { position, normal, uv, index }
}

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function addPrimitive(document: Document, data: FaceMesh) {
  const buffer = document.getRoot().listBuffers()[0]
  return document
    .createPrimitive()
    .setAttribute(
      'POSITION',
      document.createAccessor().setType('VEC3').setArray(data.position).setBuffer(buffer),
    )
    .setAttribute(
      'NORMAL',
      document.createAccessor().setType('VEC3').setArray(data.normal).setBuffer(buffer),
    )
    .setAttribute(
      'TEXCOORD_0',
      document.createAccessor().setType('VEC2').setArray(data.uv).setBuffer(buffer),
    )
    .setIndices(document.createAccessor().setType('SCALAR').setArray(data.index).setBuffer(buffer))
}

export async function writeTestCube(path: string): Promise<void> {
  const document = new Document()
  document.createBuffer()
  const buffer = document.getRoot().listBuffers()[0]

  const lightsExtension = document.createExtension(KHRLightsPunctual)
  document.createExtension(KHRMaterialsEmissiveStrength)

  const texture = document
    .createTexture('CubeMarkTexture')
    .setImage(new Uint8Array(PNG_1PX))
    .setMimeType('image/png')

  const bodyMaterial = document
    .createMaterial('CubeBody')
    .setBaseColorFactor([0.2, 0.6, 0.9, 1])
    .setRoughnessFactor(0.8)
  const markMaterial = document
    .createMaterial('CubeMark')
    .setBaseColorFactor([0.9, 0.4, 0.1, 1])
    .setBaseColorTexture(texture)

  const bodyFaces = FACES.map((_, i) => i).filter((i) => i !== MARK_FACE)
  const mesh = document.createMesh('CubeMesh')
  mesh.addPrimitive(addPrimitive(document, buildFaces(bodyFaces, 1)).setMaterial(bodyMaterial))
  mesh.addPrimitive(
    addPrimitive(document, buildFaces([MARK_FACE], 1)).setMaterial(markMaterial),
  )

  // A non-identity transform, so the pipeline has to bake it before mirroring.
  const cubeNode = document.createNode('CubeRoot').setMesh(mesh).setTranslation([0, 1, 0])

  const discardMesh = document.createMesh('DiscardMeMesh')
  discardMesh.addPrimitive(
    addPrimitive(document, buildFaces([0, 1, 2, 3, 4, 5], 0.4)).setMaterial(
      bodyMaterial,
    ),
  )
  const discardNode = document
    .createNode('DiscardMe')
    .setMesh(discardMesh)
    .setTranslation([3, 1, 0])

  const jointA = document.createNode('JointA')
  const jointB = document.createNode('JointB').setTranslation([0, 2, 0])
  jointA.addChild(jointB)
  const inverseBind = document
    .createAccessor('IBM')
    .setType('MAT4')
    .setArray(
      new Float32Array([
        1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -2,
        0, 1,
      ]),
    )
    .setBuffer(buffer)
  const skin = document
    .createSkin('CubeSkin')
    .addJoint(jointA)
    .addJoint(jointB)
    .setInverseBindMatrices(inverseBind)
  cubeNode.setSkin(skin)

  for (const primitive of mesh.listPrimitives()) {
    const count = primitive.getAttribute('POSITION')!.getCount()
    const joints = new Uint8Array(count * 4)
    const weights = new Float32Array(count * 4)
    for (let i = 0; i < count; i++) weights[i * 4] = 1
    primitive.setAttribute(
      'JOINTS_0',
      document.createAccessor().setType('VEC4').setArray(joints).setBuffer(buffer),
    )
    primitive.setAttribute(
      'WEIGHTS_0',
      document.createAccessor().setType('VEC4').setArray(weights).setBuffer(buffer),
    )
  }

  const camera = document.createCamera('SourceCamera').setType('perspective').setYFov(0.8)
  const cameraNode = document.createNode('SourceCameraNode').setCamera(camera)

  const light = lightsExtension.createLight('SourceLight').setType('point').setIntensity(10)
  const lightNode = document.createNode('SourceLightNode').setExtension('KHR_lights_punctual', light)

  const input = document
    .createAccessor('AnimInput')
    .setType('SCALAR')
    .setArray(new Float32Array([0, 1]))
    .setBuffer(buffer)
  const output = document
    .createAccessor('AnimOutput')
    .setType('VEC4')
    .setArray(new Float32Array([0, 0, 0, 1, 0, 1, 0, 0]))
    .setBuffer(buffer)
  const sampler = document.createAnimationSampler().setInput(input).setOutput(output)
  const channel = document
    .createAnimationChannel()
    .setTargetNode(cubeNode)
    .setTargetPath('rotation')
    .setSampler(sampler)
  document.createAnimation('Spin').addSampler(sampler).addChannel(channel)

  document
    .createScene('Scene')
    .addChild(cubeNode)
    .addChild(discardNode)
    .addChild(jointA)
    .addChild(cameraNode)
    .addChild(lightNode)

  mkdirSync(dirname(path), { recursive: true })
  const io = new NodeIO().registerExtensions([KHRLightsPunctual, KHRMaterialsEmissiveStrength])
  await io.write(path, document)
}
