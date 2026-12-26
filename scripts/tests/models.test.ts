// Run with `npm run test:models` after `npm run models`.
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import draco3d from 'draco3dgltf'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { PaletteName } from '../../app/engine/palette'
import { paletteLinear } from '../lib/color'

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'draco3d.decoder': await draco3d.createDecoderModule(),
  'draco3d.encoder': await draco3d.createEncoderModule(),
})

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

/** Draco quantises `COLOR_0` to 8 bits over the range present, so the error is under 1/255. */
const COLOR_TOLERANCE = 0.005

function close(a: number[], b: number[], tolerance = COLOR_TOLERANCE): boolean {
  return a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) < tolerance)
}

interface PrimitiveProbe {
  material: string
  semantics: string[]
  colors: { color: number[]; count: number; min: number[]; max: number[] }[]
  min: number[]
  max: number[]
  triangles: number
  inverted: number
  degenerate?: number
}

interface Probe {
  extensions: string[]
  animations: number
  skins: number
  cameras: number
  textures: number
  images: number
  materials: number
  nodeNames: string[]
  primitives: PrimitiveProbe[]
}

async function probe(path: string): Promise<Probe> {
  const document = await io.read(path)
  const root = document.getRoot()
  const primitives: PrimitiveProbe[] = []

  for (const mesh of root.listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const position = primitive.getAttribute('POSITION')!
      const normal = primitive.getAttribute('NORMAL')!
      const colour = primitive.getAttribute('COLOR_0')
      const indices = primitive.getIndices()!

      const buckets = new Map<string, { color: number[]; count: number; min: number[]; max: number[] }>()
      const positions: number[][] = []
      const normals: number[][] = []
      for (let i = 0; i < position.getCount(); i++) {
        const p = position.getElement(i, [0, 0, 0])
        positions.push(p)
        normals.push(normal.getElement(i, [0, 0, 0]))
        if (!colour) continue
        const c = colour.getElement(i, [0, 0, 0])
        const key = c.map((v) => v.toFixed(3)).join(',')
        const bucket = buckets.get(key)
        if (!bucket) {
          buckets.set(key, { color: c, count: 1, min: [...p], max: [...p] })
          continue
        }
        bucket.count++
        for (let axis = 0; axis < 3; axis++) {
          bucket.min[axis] = Math.min(bucket.min[axis]!, p[axis]!)
          bucket.max[axis] = Math.max(bucket.max[axis]!, p[axis]!)
        }
      }

      // Every triangle, not a sample: a mirror that reversed only part of the
      // index buffer would pass a check on the first one.
      let inverted = 0
      let degenerate = 0
      for (let t = 0; t + 2 < indices.getCount(); t += 3) {
        const [ia, ib, ic] = [indices.getScalar(t), indices.getScalar(t + 1), indices.getScalar(t + 2)]
        const a = positions[ia]!
        const b = positions[ib]!
        const c = positions[ic]!
        const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!]
        const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!]
        const face = [
          u[1]! * v[2]! - u[2]! * v[1]!,
          u[2]! * v[0]! - u[0]! * v[2]!,
          u[0]! * v[1]! - u[1]! * v[0]!,
        ]
        const n = normals[ia]!
        const area = Math.hypot(face[0]!, face[1]!, face[2]!)
        if (area < 1e-10) {
          degenerate++
          continue
        }
        if (face[0]! * n[0]! + face[1]! * n[1]! + face[2]! * n[2]! <= 0) inverted++
      }

      primitives.push({
        material: primitive.getMaterial()?.getName() ?? '',
        semantics: primitive.listSemantics().sort(),
        colors: [...buckets.values()],
        min: position.getMinNormalized([0, 0, 0]),
        max: position.getMaxNormalized([0, 0, 0]),
        triangles: indices.getCount() / 3,
        inverted,
        degenerate,
      })
    }
  }

  return {
    extensions: root.listExtensionsUsed().map((e) => e.extensionName),
    animations: root.listAnimations().length,
    skins: root.listSkins().length,
    cameras: root.listCameras().length,
    textures: root.listTextures().length,
    images: root.listTextures().length,
    materials: root.listMaterials().length,
    nodeNames: root.listNodes().map((n) => n.getName()),
    primitives,
  }
}

function checkCommon(p: Probe): void {
  check('Draco compressed', p.extensions.includes('KHR_draco_mesh_compression'))
  check('no animations', p.animations === 0)
  check('no skins', p.skins === 0)
  check('no cameras', p.cameras === 0)
  check('no textures', p.textures === 0)
  check('no punctual lights', !p.extensions.includes('KHR_lights_punctual'))
  check('one primitive', p.primitives.length === 1, `${p.primitives.length}`)

  const only = p.primitives[0]
  if (!only) return
  check(
    'no texture coordinates or skin weights',
    !only.semantics.some((s) => s.startsWith('TEXCOORD_') || s.startsWith('JOINTS_')),
    only.semantics.join(','),
  )
  check(
    `winding is outward on all ${only.triangles} triangles`,
    only.inverted === 0,
    only.inverted > 0 ? `${only.inverted} inverted` : '',
  )
}

function band(p: Probe, name: PaletteName) {
  const want = paletteLinear(name)
  return p.primitives[0]?.colors.find((c) => close(c.color, want))
}

function describe(p: Probe): string {
  return (p.primitives[0]?.colors ?? [])
    .map((c) => `${c.color.map((v) => v.toFixed(3)).join(',')} x${c.count}`)
    .join(' | ')
}

const FIXTURES = 'public/models/fixtures'

for (const path of [`${FIXTURES}/cube.glb`, `${FIXTURES}/cube-left.glb`]) {
  console.log(`\n${path}`)
  if (!existsSync(path)) {
    check('present', false, 'missing, run npm run models')
    continue
  }
  const p = await probe(path)
  const mirrored = path.includes('-left')

  checkCommon(p)
  check('DiscardMe is gone', !p.nodeNames.some((n) => n.includes('DiscardMe')))
  check('two distinct vertex colours', p.primitives[0]?.colors.length === 2, describe(p))

  const red = band(p, 'rhbRed')
  const grey = band(p, 'coachRoof')
  check('rhbRed is present', Boolean(red), describe(p))
  check('coachRoof is present', Boolean(grey), describe(p))
  if (!red || !grey) continue

  // The fixture's node sits at y = +1 and its cube is 2 m across, so a baked
  // transform puts the geometry between y = 0 and y = 2.
  const only = p.primitives[0]!
  check(
    'node transform is baked into the vertices',
    Math.abs(only.min[1]!) < 0.01 && Math.abs(only.max[1]! - 2) < 0.01,
    `y ${only.min[1]!.toFixed(2)} to ${only.max[1]!.toFixed(2)}`,
  )

  // coachRoof is the +X face in the source, so the mirrored copy holds it at -X.
  check(
    mirrored ? 'the marked face moved to -X' : 'the marked face is at +X',
    mirrored ? grey.max[0]! < -0.9 : grey.min[0]! > 0.9,
    `x ${grey.min[0]!.toFixed(2)} to ${grey.max[0]!.toFixed(2)}`,
  )
}

const railcarPath = `${FIXTURES}/railcar.glb`
console.log(`\n${railcarPath}`)
if (!existsSync(railcarPath)) {
  check('present', false, 'missing, run npm run models')
} else {
  const p = await probe(railcarPath)
  checkCommon(p)

  // The source names its external texture `Textures/colormap.png` and the file
  // is not there. Getting this far at all is the check.
  check('a model whose texture file is missing still converts', p.primitives.length === 1)
  check('the three source meshes merged', p.materials === 1, `${p.materials} material(s)`)

  const body = band(p, 'rhbRed')
  const bogies = band(p, 'bogie')
  const windows = band(p, 'coachWindow')
  const roof = band(p, 'coachRoof')
  check('body is rhbRed', Boolean(body), describe(p))
  check('bogies band is painted', Boolean(bogies))
  check('windows band is painted', Boolean(windows))
  check('roof band is painted', Boolean(roof))

  if (bogies && windows && roof && body) {
    const height = p.primitives[0]!.max[1]! - p.primitives[0]!.min[1]!
    const low = p.primitives[0]!.min[1]!
    const frac = (y: number) => (y - low) / height
    check('bogies sit at the bottom', frac(bogies.max[1]!) <= 0.2, `top at ${frac(bogies.max[1]!).toFixed(2)}`)
    check(
      'windows sit in the middle',
      frac(windows.min[1]!) >= 0.41 && frac(windows.max[1]!) <= 0.79,
      `${frac(windows.min[1]!).toFixed(2)} to ${frac(windows.max[1]!).toFixed(2)}`,
    )
    check('roof sits at the top', frac(roof.min[1]!) >= 0.87, `bottom at ${frac(roof.min[1]!).toFixed(2)}`)
    check(
      'the bands were cut into the geometry',
      p.primitives[0]!.triangles > 36,
      `${p.primitives[0]!.triangles} triangles, from 36 before the cuts`,
    )
  }
}

const manifest = JSON.parse(
  readFileSync(new URL('../models.manifest.json', import.meta.url), 'utf8'),
) as { models: { id: string; out: string; fixture?: boolean }[] }

console.log('\nEvery shipped model')
for (const entry of manifest.models) {
  if (entry.fixture) continue
  const path = fileURLToPath(new URL(`../../public/models/${entry.out}`, import.meta.url))
  if (!existsSync(path)) {
    check(`${entry.id} was written`, false, `public/models/${entry.out} is missing`)
    continue
  }
  const shipped = await probe(path)
  const sum = (pick: (part: PrimitiveProbe) => number): number =>
    shipped.primitives.reduce((total, part) => total + pick(part), 0)
  const inverted = sum((part) => part.inverted)
  const triangles = sum((part) => part.triangles)
  const degenerate = sum((part) => part.degenerate ?? 0)
  check(`${entry.id} winding is outward`, inverted === 0, `${triangles} triangles, ${inverted} inverted`)
  check(`${entry.id} has no zero-area triangles`, degenerate === 0, `${degenerate} degenerate`)
  check(
    `${entry.id} carries no texture and no UVs`,
    shipped.primitives.every((part) => !part.semantics.some((name) => name.startsWith('TEXCOORD'))),
    shipped.primitives[0]?.semantics.join(',') ?? '',
  )
  check(
    `${entry.id} declares no dead extension`,
    !shipped.extensions.some(
      (name) => name === 'KHR_texture_transform' || name === 'KHR_materials_unlit',
    ),
    shipped.extensions.join(','),
  )
}

console.log(failures === 0 ? '\nAll model checks pass.' : `\n${failures} check(s) failed.`)
process.exit(failures === 0 ? 0 : 1)
