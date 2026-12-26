/**
 * A test railcar shaped like a Kenney kit: one `colormap` material, an external texture that is
 * deleted after writing, meaningless mesh names and colour only in UVs.
 */
import { Document, NodeIO } from '@gltf-transform/core'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Body size in metres: length, height, width. A quarter-scale coach. */
const BODY = [4.4, 2.2, 1.6]
/** Wheel block size in metres. */
const WHEEL = [0.9, 0.42, 1.5]

interface Box {
  position: Float32Array<ArrayBuffer>
  normal: Float32Array<ArrayBuffer>
  uv: Float32Array<ArrayBuffer>
  index: Uint16Array<ArrayBuffer>
}

const FACE_NORMALS: [number, number, number][] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
]

const FACE_CORNERS: [number, number, number][][] = [
  [
    [1, -1, 1],
    [1, -1, -1],
    [1, 1, -1],
    [1, 1, 1],
  ],
  [
    [-1, -1, -1],
    [-1, -1, 1],
    [-1, 1, 1],
    [-1, 1, -1],
  ],
  [
    [-1, 1, 1],
    [1, 1, 1],
    [1, 1, -1],
    [-1, 1, -1],
  ],
  [
    [-1, -1, -1],
    [1, -1, -1],
    [1, -1, 1],
    [-1, -1, 1],
  ],
  [
    [-1, -1, 1],
    [1, -1, 1],
    [1, 1, 1],
    [-1, 1, 1],
  ],
  [
    [1, -1, -1],
    [-1, -1, -1],
    [-1, 1, -1],
    [1, 1, -1],
  ],
]

function buildBox(centre: number[], half: number[], uv: [number, number]): Box {
  const position = new Float32Array(24 * 3)
  const normal = new Float32Array(24 * 3)
  const uvs = new Float32Array(24 * 2)
  const index = new Uint16Array(36)

  for (let face = 0; face < 6; face++) {
    for (let corner = 0; corner < 4; corner++) {
      const v = face * 4 + corner
      for (let axis = 0; axis < 3; axis++) {
        position[v * 3 + axis] = centre[axis]! + FACE_CORNERS[face]![corner]![axis]! * half[axis]!
        normal[v * 3 + axis] = FACE_NORMALS[face]![axis]!
      }
      uvs[v * 2] = uv[0]
      uvs[v * 2 + 1] = uv[1]
    }
    const base = face * 4
    index.set([base, base + 1, base + 2, base, base + 2, base + 3], face * 6)
  }

  return { position, normal, uv: uvs, index }
}

const PALETTE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAABCAYAAAD0In+KAAAAHElEQVR42mNkYGD4z8DAwMgABYy' +
    'MjP+ZGBgYGAAAKgwDAX2y3ScAAAAASUVORK5CYII=',
  'base64',
)

function addBox(document: Document, box: Box) {
  const buffer = document.getRoot().listBuffers()[0]!
  return document
    .createPrimitive()
    .setAttribute(
      'POSITION',
      document.createAccessor().setType('VEC3').setArray(box.position).setBuffer(buffer),
    )
    .setAttribute(
      'NORMAL',
      document.createAccessor().setType('VEC3').setArray(box.normal).setBuffer(buffer),
    )
    .setAttribute(
      'TEXCOORD_0',
      document.createAccessor().setType('VEC2').setArray(box.uv).setBuffer(buffer),
    )
    .setIndices(document.createAccessor().setType('SCALAR').setArray(box.index).setBuffer(buffer))
}

export async function writeTestRailcar(path: string): Promise<void> {
  const document = new Document()
  document.createBuffer()

  const texture = document
    .createTexture('colormap')
    .setImage(new Uint8Array(PALETTE_PNG))
    .setMimeType('image/png')
    .setURI('Textures/colormap.png')
  const material = document
    .createMaterial('colormap')
    .setBaseColorTexture(texture)
    .setRoughnessFactor(0.9)

  const bodyHalf = [BODY[0]! / 2, BODY[1]! / 2, BODY[2]! / 2]
  const wheelHalf = [WHEEL[0]! / 2, WHEEL[1]! / 2, WHEEL[2]! / 2]
  const wheelY = wheelHalf[1]!
  const bodyY = WHEEL[1]! + bodyHalf[1]!

  const parts: [string, number[], number[], [number, number]][] = [
    ['train-electric-city-a', [0, bodyY, 0], bodyHalf, [0.125, 0.5]],
    ['wheels-front', [1.4, wheelY, 0], wheelHalf, [0.375, 0.5]],
    ['wheels-back', [-1.4, wheelY, 0], wheelHalf, [0.375, 0.5]],
  ]

  const scene = document.createScene('Scene')
  for (const [name, centre, half, uv] of parts) {
    const mesh = document.createMesh(name)
    mesh.addPrimitive(addBox(document, buildBox(centre, half, uv)).setMaterial(material))
    scene.addChild(document.createNode(name).setMesh(mesh))
  }

  mkdirSync(dirname(path), { recursive: true })
  await new NodeIO().write(path, document)
  pointImageAtMissingFile(path, 'Textures/colormap.png')
  rmSync(join(dirname(path), 'Textures'), { recursive: true, force: true })
}

/** `NodeIO.write` always embeds the image, so the GLB is patched to point at an external file, as a download does. */
function pointImageAtMissingFile(path: string, uri: string): void {
  const glb = readFileSync(path)
  const jsonLength = glb.readUInt32LE(12)
  const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'))
  for (const image of json.images ?? []) {
    delete image.bufferView
    delete image.mimeType
    image.uri = uri
  }

  const body = glb.subarray(20 + jsonLength)
  let text = JSON.stringify(json)
  while (Buffer.byteLength(text) % 4 !== 0) text += ' '
  const chunk = Buffer.from(text, 'utf8')

  const header = Buffer.alloc(20)
  header.write('glTF', 0, 'ascii')
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(20 + chunk.length + body.length, 8)
  header.writeUInt32LE(chunk.length, 12)
  header.write('JSON', 16, 'ascii')
  writeFileSync(path, Buffer.concat([header, chunk, body]))
}
