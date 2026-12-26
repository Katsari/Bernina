// Usage: `npm run models [-- --only=cube]`
// Blender and gltfpack are not installed here, so every stage runs through `@gltf-transform`.
import {
  Document,
  NodeIO,
  type Accessor,
  type Material,
  type Mesh,
  type Node,
  type Primitive,
} from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import {
  clearNodeTransform,
  dedup,
  draco,
  flatten,
  join as joinMeshes,
  joinPrimitives,
  prune,
  weld,
} from '@gltf-transform/functions'
import draco3d from 'draco3dgltf'
import { PNG } from 'pngjs'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, constants } from 'node:zlib'
import { palette, type PaletteName } from '../app/engine/palette'
import { paletteLinear } from './lib/color'
import { writeTestCube } from './fixtures/test-cube'
import { writeTestRailcar } from './fixtures/test-railcar'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const RAW_DIR = join(ROOT, 'assets/raw')
const OUT_DIR = join(ROOT, 'public/models')
const MANIFEST = join(ROOT, 'scripts/models.manifest.json')

const KB = 1024
const MB = 1024 * 1024
/** Every glTF model together, brotli compressed. */
const MODEL_BUDGET = 3 * MB

const SUPPORTED_INPUT = ['.glb', '.gltf']

const GENERATORS: Record<string, (path: string) => Promise<void>> = {
  cube: writeTestCube,
  railcar: writeTestRailcar,
}

const IMAGE_SUFFIX = ['.png', '.jpg', '.jpeg', '.webp', '.ktx2', '.basis']

/** Kenney GLBs point at an external texture that is stripped anyway, so a missing image is skipped instead of throwing ENOENT. */
class LenientIO extends NodeIO {
  readonly missingImages: string[] = []

  protected override async readURI(uri: string, type: 'view'): Promise<Uint8Array<ArrayBuffer>>
  protected override async readURI(uri: string, type: 'text'): Promise<string>
  protected override async readURI(
    uri: string,
    type: 'view' | 'text',
  ): Promise<Uint8Array<ArrayBuffer> | string> {
    try {
      return type === 'text'
        ? await super.readURI(uri, 'text')
        : await super.readURI(uri, 'view')
    } catch (error) {
      const lower = uri.toLowerCase()
      if (!IMAGE_SUFFIX.some((suffix) => lower.endsWith(suffix))) throw error
      if (!this.missingImages.includes(uri)) this.missingImages.push(uri)
      return type === 'text' ? '' : new Uint8Array(0)
    }
  }
}

/** `from` and `to` are fractions of the bounding box along `axis`; a later rule wins. */
interface RegionRule {
  axis: 'x' | 'y' | 'z'
  from: number
  to: number
  color: PaletteName
  label?: string
}

/** Kenney palette swatches, found by grid cell rather than pixel colour because each cell is a gradient. */
interface TextureColorMap {
  /** Swatches across and down the texture, as `[columns, rows]`; Kenney's train colormap is 16 by 4. */
  grid?: [number, number]
  /**
   * Cell to colour. A key is a column, `"11"`, or a column and row, `"11,14"`; the
   * more specific key wins. The value is a palette name, `#rrggbb`, or `"keep"` for
   * the kit's own pixel.
   */
  cells: Record<string, PaletteName | 'keep' | string>
  default?: PaletteName | 'keep' | string
}

interface BakeMaterial {
  saturation?: number
  /** Adds to hue, in degrees. */
  hue?: number
  lightness?: number
  remap?: Record<string, string>
}

interface BakeTexture {
  /** One colour per triangle rather than per vertex, so painted patch edges stay sharp. */
  perTriangle?: boolean
  saturation?: number
  /** Adds to hue, in degrees around the colour wheel. */
  hue?: number
  lightness?: number
  /** Source `#rrggbb` to a palette name or `#rrggbb`, matched within `remapTolerance`. */
  remap?: Record<string, string>
  /** How near a sampled colour has to be to a `remap` key, 0 to 1 per channel. */
  remapTolerance?: number
  shift?: {
    /** Only colours at or below this lightness, 0 to 1. */
    maxLightness?: number
    /** Only colours at or above this lightness, 0 to 1. */
    minLightness?: number
    minSaturation?: number
    lightness?: number
    /** Adds to hue, in degrees. */
    hue?: number
    saturation?: number
  }
}

/** Kenney gives the roof the same swatch as the body sides, so only the face direction separates them. */
interface FacingRule {
  normal: '+x' | '-x' | '+y' | '-y' | '+z' | '-z'
  /** Minimum dot product with that direction, 0 to 1. */
  minDot: number
  /** Only triangles whose centroid is above this, as a fraction of the box. */
  above?: number
  color: PaletteName | string
  label?: string
}

interface ColorMap {
  byMaterial?: Record<string, PaletteName | string>
  byMesh?: Record<string, PaletteName | string>
  bakeTexture?: BakeTexture
  bakeMaterial?: BakeMaterial
  byFacing?: FacingRule[]
  byTexture?: TextureColorMap
  byRegion?: RegionRule[]
  default?: PaletteName | string
}

type SignedAxis = '+x' | '-x' | '+y' | '-y' | '+z' | '-z'

interface Orientation {
  forward: SignedAxis
  /** The axis pointing out of the model's back or top. Defaults to `+y`. */
  up?: SignedAxis
}

interface ModelEntry {
  id: string
  source: string
  out: string
  orient?: Orientation
  /** Metres per source unit; three factors distort, so the manifest entry must say why. */
  scale?: number | [number, number, number]
  fixture?: boolean
  drop?: string[]
  /** Needed because `drop` also removes the children of a dropped node. */
  keep?: string[]
  colors?: ColorMap
  mirror?: boolean
  /** Lengthens a coach by repeating window bays instead of stretching its windows. */
  repeat?: {
    axis: 'x' | 'y' | 'z'
    /** In output metres, so it is read off the run log's size line. */
    from: number
    to: number
    count: number
    /** Output metres above which bay triangles are emitted once, so roof vents do not repeat. */
    flatAbove?: number
  }
  origin?: {
    base?: boolean
    center?: boolean
    /** Metres to push the model below y = 0 after centring, for a tree's roots. */
    sink?: number
  }
}

interface Manifest {
  models: ModelEntry[]
}

function matches(name: string, needles: string[]): boolean {
  const lower = name.toLowerCase()
  return needles.some((needle) => lower.includes(needle.toLowerCase()))
}

function disposeSubtree(node: Node): void {
  for (const child of node.listChildren()) disposeSubtree(child)
  node.getMesh()?.dispose()
  node.dispose()
}

interface StripReport {
  animations: number
  skins: number
  cameras: number
  lights: number
  textures: number
  dropped: string[]
}

async function strip(document: Document, drop: string[], keep: string[]): Promise<StripReport> {
  const root = document.getRoot()
  const report: StripReport = {
    animations: root.listAnimations().length,
    skins: root.listSkins().length,
    cameras: root.listCameras().length,
    lights: 0,
    textures: root.listTextures().length,
    dropped: [],
  }

  for (const animation of root.listAnimations()) {
    // A disposed animation leaves its samplers alive, and they keep their
    // keyframe accessors out of reach of `prune()`: 520 KB for the cow.
    for (const sampler of animation.listSamplers()) {
      sampler.getInput()?.dispose()
      sampler.getOutput()?.dispose()
      sampler.dispose()
    }
    for (const channel of animation.listChannels()) channel.dispose()
    animation.dispose()
  }
  for (const skin of root.listSkins()) skin.dispose()
  for (const camera of root.listCameras()) camera.dispose()
  for (const texture of root.listTextures()) texture.dispose()

  for (const mesh of root.listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      primitive.setAttribute('JOINTS_0', null)
      primitive.setAttribute('WEIGHTS_0', null)
      for (const semantic of primitive.listSemantics()) {
        if (semantic.startsWith('TEXCOORD_')) primitive.setAttribute(semantic, null)
      }
    }
  }

  for (const node of root.listNodes()) {
    if (node.getCamera()) {
      node.dispose()
      continue
    }
    if (node.getExtension('KHR_lights_punctual')) {
      report.lights++
      node.dispose()
    }
  }
  for (const extension of root.listExtensionsUsed()) {
    if (extension.extensionName === 'KHR_lights_punctual') extension.dispose()
  }

  if (keep.length > 0) {
    // Only the mesh is disposed, never the node, so a kept child survives its
    // parent losing its geometry. `prune()` clears the emptied nodes below.
    for (const mesh of root.listMeshes()) {
      const name = mesh.getName()
      if (matches(name, keep)) continue
      report.dropped.push(`mesh ${name || '(unnamed)'}`)
      mesh.dispose()
    }
  }

  if (drop.length > 0) {
    for (const node of root.listNodes()) {
      const name = node.getName()
      if (name && matches(name, drop)) {
        report.dropped.push(`node ${name}`)
        disposeSubtree(node)
      }
    }
    for (const mesh of root.listMeshes()) {
      const name = mesh.getName()
      if (name && matches(name, drop)) {
        report.dropped.push(`mesh ${name}`)
        mesh.dispose()
      }
    }
  }

  await document.transform(prune({ keepExtras: false }), dedup())
  return report
}

/** The mirror and the engine's framing work on raw positions, so node transforms are baked first. */
async function bakeTransforms(document: Document): Promise<void> {
  await document.transform(flatten())
  for (const node of document.getRoot().listNodes()) clearNodeTransform(node)
}

function loadTextureImages(document: Document, sourcePath: string): Map<string, PNG> {
  const images = new Map<string, PNG>()
  for (const material of document.getRoot().listMaterials()) {
    const texture = material.getBaseColorTexture()
    if (!texture) continue
    const uri = texture.getURI() ?? ''
    if (images.has(uri)) continue

    let bytes = texture.getImage()
    if (!bytes || bytes.length === 0) {
      const path = resolve(dirname(sourcePath), uri)
      if (!uri || !existsSync(path)) {
        throw new Error(
          `"colors.byTexture" needs the palette texture, and "${uri || '(embedded)'}" is not readable.` +
            (uri ? ` Copy it to ${path}.` : ''),
        )
      }
      bytes = readFileSync(path)
    }
    try {
      images.set(uri, PNG.sync.read(Buffer.from(bytes)))
    } catch (error) {
      throw new Error(
        `"${uri || '(embedded)'}" is not a PNG this pipeline can read: ` +
          (error instanceof Error ? error.message : String(error)),
      )
    }
  }
  return images
}

const DEFAULT_SWATCH_GRID: [number, number] = [16, 4]

interface SwatchCell {
  column: number
  row: number
  triangles: number
  pixels: Set<string>
  min: [number, number, number]
  max: [number, number, number]
}

function samplePixel(image: PNG, u: number, v: number): [number, number, number] {
  // glTF's UV origin is the top left. Flipping v reads the wrong swatch silently, since a
  // Kenney colormap's top third is black.
  const x = Math.min(image.width - 1, Math.max(0, Math.floor(u * image.width)))
  const y = Math.min(image.height - 1, Math.max(0, Math.floor(v * image.height)))
  const i = (y * image.width + x) * 4
  return [image.data[i]!, image.data[i + 1]!, image.data[i + 2]!]
}

function toHex(rgb: [number, number, number]): string {
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

function walkSwatches(
  document: Document,
  images: Map<string, PNG>,
  grid: [number, number],
  skipMeshes: Set<string>,
  visit: (column: number, row: number, indices: number[], primitive: Primitive) => void,
): { cells: SwatchCell[]; split: number; untextured: string[] } {
  const cells = new Map<string, SwatchCell>()
  const untextured: string[] = []
  let split = 0

  for (const mesh of document.getRoot().listMeshes()) {
    // A mesh named in `byMesh` is painted whole by name instead. The kit puts
    // the bogie frames on the same swatch as the body, so the swatch alone
    // cannot tell a red body side from a dark bogie.
    if (skipMeshes.has(mesh.getName())) continue
    for (const primitive of mesh.listPrimitives()) {
      const uv = primitive.getAttribute('TEXCOORD_0')
      const texture = primitive.getMaterial()?.getBaseColorTexture()
      const uri = texture?.getURI() ?? ''
      const image = images.get(uri)
      if (!uv || !image) {
        untextured.push(`${mesh.getName() || '(unnamed mesh)'}: ${!uv ? 'no TEXCOORD_0' : `no image for "${uri}"`}`)
        continue
      }

      const position = primitive.getAttribute('POSITION')!
      const indices = primitive.getIndices()
      const count = indices ? indices.getCount() : position.getCount()
      const corner = [0, 0]
      const point = [0, 0, 0]

      for (let t = 0; t + 2 < count; t += 3) {
        const ids = [0, 1, 2].map((k) => (indices ? indices.getScalar(t + k) : t + k))
        let u = 0
        let v = 0
        const seen = new Set<string>()
        for (const id of ids) {
          uv.getElement(id, corner)
          u += corner[0]! / 3
          v += corner[1]! / 3
          seen.add(`${Math.floor(corner[0]! * grid[0])},${Math.floor(corner[1]! * grid[1])}`)
        }
        if (seen.size > 1) split++

        const column = Math.min(grid[0] - 1, Math.max(0, Math.floor(u * grid[0])))
        const row = Math.min(grid[1] - 1, Math.max(0, Math.floor(v * grid[1])))
        visit(column, row, ids, primitive)

        const key = `${column},${row}`
        let cell = cells.get(key)
        if (!cell) {
          cell = {
            column,
            row,
            triangles: 0,
            pixels: new Set(),
            min: [Infinity, Infinity, Infinity],
            max: [-Infinity, -Infinity, -Infinity],
          }
          cells.set(key, cell)
        }
        cell.triangles++
        cell.pixels.add(toHex(samplePixel(image, u, v)))
        for (const id of ids) {
          position.getElement(id, point)
          for (let axis = 0; axis < 3; axis++) {
            cell.min[axis] = Math.min(cell.min[axis]!, point[axis]!)
            cell.max[axis] = Math.max(cell.max[axis]!, point[axis]!)
          }
        }
      }
    }
  }

  return {
    cells: [...cells.values()].sort((a, b) => b.triangles - a.triangles),
    split,
    untextured,
  }
}

function uvOf(primitive: Primitive) {
  return primitive.getAttribute('TEXCOORD_0')!
}

function imageOf(primitive: Primitive, images: Map<string, PNG>): PNG {
  return images.get(primitive.getMaterial()?.getBaseColorTexture()?.getURI() ?? '')!
}

function bakeMaterialColors(document: Document, rules: BakeMaterial): string[] {
  const buffer = document.getRoot().listBuffers()[0]!
  const kept = new Map<string, number>()

  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const material = primitive.getMaterial()
      const name = material?.getName() ?? '(unnamed)'
      const override = rules.remap?.[name]
      // The factor is already linear in glTF, so it goes back through sRGB to
      // be corrected in the space the hue and saturation numbers mean, then
      // forward again.
      const factor = material?.getBaseColorFactor() ?? [1, 1, 1, 1]
      const asSrgb = factor.slice(0, 3).map((v) => linearToSrgb(v)) as [number, number, number]
      const colour = override
        ? namedColor(override)
        : adjust(asSrgb, rules as BakeTexture)

      const count = primitive.getAttribute('POSITION')!.getCount()
      const array = new Float32Array(count * 3)
      for (let i = 0; i < count; i++) {
        array[i * 3] = colour[0]
        array[i * 3 + 1] = colour[1]
        array[i * 3 + 2] = colour[2]
      }
      primitive.setAttribute(
        'COLOR_0',
        document.createAccessor().setType('VEC3').setArray(array).setBuffer(buffer),
      )
      kept.set(
        `${name}${override ? ` to ${override}` : ''}`,
        (kept.get(`${name}${override ? ` to ${override}` : ''}`) ?? 0) + count / 3,
      )
    }
  }

  const shifts: string[] = []
  if (rules.hue !== undefined) shifts.push(`hue ${rules.hue > 0 ? '+' : ''}${rules.hue} deg`)
  if (rules.saturation !== undefined) shifts.push(`saturation x${rules.saturation}`)
  if (rules.lightness !== undefined) shifts.push(`lightness x${rules.lightness}`)
  return [
    `kept the kit's own material colours: ${[...kept.keys()].join(', ')}` +
      (shifts.length > 0 ? `, corrected by ${shifts.join(', ')}` : ''),
  ]
}

function linearToSrgb(value: number): number {
  const c = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055
  return Math.min(255, Math.max(0, c * 255))
}

function cellColor(value: string): [number, number, number] {
  if (value.startsWith('#')) {
    const n = Number.parseInt(value.slice(1), 16)
    return srgbToLinear([(n >> 16) & 255, (n >> 8) & 255, n & 255])
  }
  if (!(value in palette)) {
    throw new Error(`"${value}" is not a colour in app/engine/palette.ts, and not a #rrggbb value`)
  }
  return paletteLinear(value as PaletteName)
}

function srgbToLinear(rgb: [number, number, number]): [number, number, number] {
  return rgb.map((v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
}

/** Runs before `strip()`, which removes `TEXCOORD_0` and the image. */
function recolourFromTexture(
  document: Document,
  images: Map<string, PNG>,
  rules: TextureColorMap,
  skipMeshes: Set<string>,
): string[] {
  const grid = rules.grid ?? DEFAULT_SWATCH_GRID
  const buffer = document.getRoot().listBuffers()[0]!
  const arrays = new Map<Primitive, Float32Array<ArrayBuffer>>()
  const unmapped = new Map<string, number>()
  const used = new Map<string, number>()

  const { cells, split, untextured } = walkSwatches(document, images, grid, skipMeshes, (column, row, ids, primitive) => {
    const value = rules.cells[`${column},${row}`] ?? rules.cells[`${column}`] ?? rules.default ?? 'keep'
    if (value === undefined) {
      const key = `${column},${row}`
      unmapped.set(key, (unmapped.get(key) ?? 0) + 1)
      return
    }
    used.set(value, (used.get(value) ?? 0) + 1)

    let array = arrays.get(primitive)
    if (!array) {
      array = new Float32Array(primitive.getAttribute('POSITION')!.getCount() * 3)
      arrays.set(primitive, array)
    }
    // `keep` takes the kit's own pixel, per vertex, so a swatch's shading
    // gradient survives instead of flattening to one tone.
    if (value === 'keep') {
      const corner = [0, 0]
      for (const id of ids) {
        uvOf(primitive).getElement(id, corner)
        const [r, g, b] = srgbToLinear(samplePixel(imageOf(primitive, images), corner[0]!, corner[1]!))
        array[id * 3] = r
        array[id * 3 + 1] = g
        array[id * 3 + 2] = b
      }
      return
    }
    const [r, g, b] = cellColor(value)
    for (const id of ids) {
      array[id * 3] = r
      array[id * 3 + 1] = g
      array[id * 3 + 2] = b
    }
  })

  if (untextured.length > 0) {
    throw new Error(
      `"byTexture" needs every mesh to have a texture and UVs:\n    ${untextured.join('\n    ')}`,
    )
  }

  if (unmapped.size > 0) {
    throw new Error(
      'no "colors.byTexture.cells" rule for these swatches:\n' +
        [...unmapped]
          .sort((a, b) => b[1] - a[1])
          .map(([key, count]) => {
            const cell = cells.find((c) => `${c.column},${c.row}` === key)!
            return `    "${key}": ${count} triangles, pixels ${[...cell.pixels].slice(0, 4).join(' ')}`
          })
          .join('\n') +
        '\n  Run `npm run models -- --swatches=<id>` to list every swatch with where it sits.',
    )
  }

  for (const [primitive, array] of arrays) {
    primitive.setAttribute(
      'COLOR_0',
      document.createAccessor().setType('VEC3').setArray(array).setBuffer(buffer),
    )
  }

  const log = [...used]
    .sort((a, b) => b[1] - a[1])
    .map(([value, count]) => `${value} (${count} triangles)`)
  if (split > 0) log.push(`${split} triangle(s) spanned two swatches and took their centroid's`)
  return [`from the kit texture: ${log.join(', ')}`]
}


function hexToLinear(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.replace('#', ''), 16)
  return srgbToLinear([(n >> 16) & 255, (n >> 8) & 255, n & 255])
}

function namedColor(value: string): [number, number, number] {
  if (value.startsWith('#')) return hexToLinear(value)
  if (!(value in palette)) {
    throw new Error(`"${value}" is not a colour in app/engine/palette.ts, and not a #rrggbb value`)
  }
  return paletteLinear(value as PaletteName)
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
  else if (max === g) h = ((b - r) / d + 2) / 6
  else h = ((r - g) / d + 4) / 6
  return [h, s, l]
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l, l, l]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const channel = (t: number): number => {
    let v = t
    if (v < 0) v += 1
    if (v > 1) v -= 1
    if (v < 1 / 6) return p + (q - p) * 6 * v
    if (v < 1 / 2) return q
    if (v < 2 / 3) return p + (q - p) * (2 / 3 - v) * 6
    return p
  }
  return [channel(h + 1 / 3), channel(h), channel(h - 1 / 3)]
}

/** In sRGB, where the manifest's numbers mean what a reader expects. */
function adjust(rgb: [number, number, number], rules: BakeTexture): [number, number, number] {
  let [r, g, b] = rgb.map((v) => v / 255) as [number, number, number]
  const shift = rules.shift
  if (shift) {
    const [h, s, l] = rgbToHsl(r, g, b)
    // A plain multiplier that turns a chocolate flank ibex grey also whitens the belly and greys the hooves.
    const inside =
      l <= (shift.maxLightness ?? 1) &&
      l >= (shift.minLightness ?? 0) &&
      s >= (shift.minSaturation ?? 0)
    if (inside) {
      const moved = hslToRgb(
        (h + (shift.hue ?? 0) / 360 + 1) % 1,
        Math.min(1, Math.max(0, s * (shift.saturation ?? 1))),
        Math.min(1, Math.max(0, l * (shift.lightness ?? 1))),
      )
      ;[r, g, b] = moved
    }
  }
  if (rules.hue !== undefined || rules.saturation !== undefined || rules.lightness !== undefined) {
    const [h, s, l] = rgbToHsl(r, g, b)
    const shifted = hslToRgb(
      (h + (rules.hue ?? 0) / 360 + 1) % 1,
      Math.min(1, Math.max(0, s * (rules.saturation ?? 1))),
      Math.min(1, Math.max(0, l * (rules.lightness ?? 1))),
    )
    ;[r, g, b] = shifted
  }
  return srgbToLinear([r * 255, g * 255, b * 255])
}

function splitVertices(document: Document, primitive: Primitive): void {
  const indices = primitive.getIndices()
  if (!indices) return
  const buffer = document.getRoot().listBuffers()[0]!
  const count = indices.getCount()
  for (const semantic of primitive.listSemantics()) {
    const attribute = primitive.getAttribute(semantic)!
    const size = attribute.getElementSize()
    const out = new Float32Array(count * size)
    const element = new Array(size).fill(0) as number[]
    for (let i = 0; i < count; i++) {
      attribute.getElement(indices.getScalar(i), element)
      for (let k = 0; k < size; k++) out[i * size + k] = element[k]!
    }
    primitive.setAttribute(
      semantic,
      document.createAccessor().setType(attribute.getType()).setArray(out).setBuffer(buffer),
    )
  }
  primitive.setIndices(null)
}

/** Runs before `strip()`, which removes `TEXCOORD_0` and the image. */
function bakeTextureColors(
  document: Document,
  images: Map<string, PNG>,
  rules: BakeTexture,
): string[] {
  const perTriangle = rules.perTriangle !== false
  const buffer = document.getRoot().listBuffers()[0]!
  const remap = Object.entries(rules.remap ?? {}).map(([from, to]) => ({
    from: hexToLinear(from).map((v) => v) as [number, number, number],
    fromHex: from,
    to: namedColor(to),
    toName: to,
  }))
  const tolerance = rules.remapTolerance ?? 0.02
  const remapped = new Map<string, number>()
  const untextured: string[] = []
  let verticesBefore = 0
  let verticesAfter = 0
  let triangles = 0

  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const image = images.get(primitive.getMaterial()?.getBaseColorTexture()?.getURI() ?? '')
      if (!primitive.getAttribute('TEXCOORD_0') || !image) {
        untextured.push(mesh.getName() || '(unnamed mesh)')
        continue
      }

      verticesBefore += primitive.getAttribute('POSITION')!.getCount()
      if (perTriangle) splitVertices(document, primitive)

      const uv = primitive.getAttribute('TEXCOORD_0')!
      const count = primitive.getAttribute('POSITION')!.getCount()
      verticesAfter += count
      const colors = new Float32Array(count * 3)
      const corner = [0, 0]

      const write = (target: number[], u: number, v: number): void => {
        let colour = adjust(samplePixel(image, u, v), rules)
        for (const rule of remap) {
          if (rule.from.every((channel, k) => Math.abs(channel - colour[k]!) <= tolerance)) {
            colour = rule.to
            remapped.set(rule.fromHex + ' to ' + rule.toName, (remapped.get(rule.fromHex + ' to ' + rule.toName) ?? 0) + target.length)
            break
          }
        }
        for (const i of target) {
          colors[i * 3] = colour[0]
          colors[i * 3 + 1] = colour[1]
          colors[i * 3 + 2] = colour[2]
        }
      }

      if (perTriangle) {
        for (let t = 0; t + 2 < count; t += 3) {
          let u = 0
          let v = 0
          for (let k = 0; k < 3; k++) {
            uv.getElement(t + k, corner)
            u += corner[0]! / 3
            v += corner[1]! / 3
          }
          write([t, t + 1, t + 2], u, v)
          triangles++
        }
      } else {
        for (let i = 0; i < count; i++) {
          uv.getElement(i, corner)
          write([i], corner[0]!, corner[1]!)
        }
      }

      primitive.setAttribute(
        'COLOR_0',
        document.createAccessor().setType('VEC3').setArray(colors).setBuffer(buffer),
      )
    }
  }

  if (untextured.length > 0) {
    throw new Error(
      `"bakeTexture" needs a base colour texture and UVs on every mesh. Missing on: ${untextured.join(', ')}`,
    )
  }

  const log = [
    `baked the author's texture into vertex colours, ` +
      (perTriangle
        ? `one colour per triangle at its UV centroid, ${triangles} triangles, ` +
          `${verticesBefore} vertices split into ${verticesAfter}`
        : `one per vertex, ${verticesAfter} vertices`),
  ]
  const shifts: string[] = []
  if (rules.hue !== undefined) shifts.push(`hue ${rules.hue > 0 ? '+' : ''}${rules.hue} deg`)
  if (rules.saturation !== undefined) shifts.push(`saturation x${rules.saturation}`)
  if (rules.lightness !== undefined) shifts.push(`lightness x${rules.lightness}`)
  if (shifts.length > 0) log.push(`corrected: ${shifts.join(', ')}`)
  for (const [what, count] of remapped) log.push(`remapped ${what} on ${count} vertices`)
  return log
}

function repeatSlice(
  document: Document,
  rule: NonNullable<ModelEntry['repeat']>,
): string {
  const axis = AXIS_INDEX[rule.axis]
  const width = rule.to - rule.from
  if (!(width > 0)) throw new Error(`repeat.to must be greater than repeat.from`)
  if (!(rule.count >= 1)) throw new Error(`repeat.count must be at least 1`)
  const shift = width * (rule.count - 1)

  const primitives = document
    .getRoot()
    .listMeshes()
    .flatMap((mesh) => mesh.listPrimitives())

  // The cuts put vertices exactly on both planes, so the copies meet edge to
  // edge and `weld()` closes the joins instead of leaving a crack.
  for (const primitive of primitives) {
    sliceAtPlane(document, primitive, axis, rule.from)
    sliceAtPlane(document, primitive, axis, rule.to)
  }

  const buffer = document.getRoot().listBuffers()[0]!
  let bayTriangles = 0
  let kept = 0
  let total = 0

  for (const primitive of primitives) {
    const position = primitive.getAttribute('POSITION')!
    const semantics = primitive.listSemantics()
    const source = new Map<string, { array: Float32Array; size: number }>()
    for (const semantic of semantics) {
      const attribute = primitive.getAttribute(semantic)!
      source.set(semantic, {
        array: attribute.getArray() as Float32Array,
        size: attribute.getElementSize(),
      })
    }

    const out = new Map<string, number[]>()
    for (const semantic of semantics) out.set(semantic, [])

    const emit = (triangle: number, offset: number): void => {
      for (const semantic of semantics) {
        const { array, size } = source.get(semantic)!
        const target = out.get(semantic)!
        for (let k = 0; k < 3; k++) {
          const base = (triangle * 3 + k) * size
          for (let c = 0; c < size; c++) {
            const value = array[base + c]!
            target.push(semantic === 'POSITION' && c === axis ? value + offset : value)
          }
        }
      }
    }

    const triangleCount = position.getCount() / 3
    const centre = [0, 0, 0]
    const height = (triangle: number): number => {
      let y = 0
      for (let k = 0; k < 3; k++) {
        position.getElement(triangle * 3 + k, centre)
        y += centre[1]! / 3
      }
      return y
    }
    for (let t = 0; t < triangleCount; t++) {
      let along = 0
      for (let k = 0; k < 3; k++) {
        position.getElement(t * 3 + k, centre)
        along += centre[axis]! / 3
      }
      if (along < rule.from) {
        emit(t, 0)
        total++
      } else if (along > rule.to) {
        emit(t, shift)
        total++
      } else if (rule.flatAbove !== undefined && height(t) > rule.flatAbove) {
        emit(t, 0)
        kept++
        total++
      } else {
        for (let copy = 0; copy < rule.count; copy++) emit(t, copy * width)
        bayTriangles++
        total += rule.count
      }
    }

    for (const semantic of semantics) {
      const { size } = source.get(semantic)!
      primitive.setAttribute(
        semantic,
        document
          .createAccessor()
          .setType(size === 3 ? 'VEC3' : size === 2 ? 'VEC2' : 'SCALAR')
          .setArray(new Float32Array(out.get(semantic)!))
          .setBuffer(buffer),
      )
    }
    primitive.setIndices(null)
  }

  if (bayTriangles === 0) {
    throw new Error(
      `repeat found no triangles between ${rule.from} and ${rule.to} on ${rule.axis}.` +
        ' Read the size line in the run log and pick a slice inside the model.',
    )
  }
  return (
    `repeated a ${width.toFixed(2)} m bay ${rule.count} times ` +
    `(${bayTriangles} triangles in the bay, ${total} after` +
    (kept > 0 ? `, ${kept} roof-equipment triangles left unrepeated` : '') +
    `), adding ${shift.toFixed(2)} m`
  )
}

function paintFacing(
  painted: { primitive: Primitive; array: Float32Array<ArrayBuffer> }[],
  rules: FacingRule[],
): string[] {
  if (rules.length === 0) return []
  const { min, max } = modelBounds(painted.map((entry) => entry.primitive))
  const log: string[] = []
  const a = [0, 0, 0]
  const b = [0, 0, 0]
  const c = [0, 0, 0]

  for (const rule of rules) {
    const direction = AXIS_VECTOR[rule.normal]
    const axis = direction.findIndex((v) => v !== 0)
    const span = max[axis]! - min[axis]!
    const [r, g, bb] = namedColor(rule.color)
    let hits = 0

    for (const { primitive, array } of painted) {
      const position = primitive.getAttribute('POSITION')!
      if (primitive.getIndices()) throw new Error('facing rules need a non-indexed primitive')
      for (let t = 0; t + 2 < position.getCount(); t += 3) {
        position.getElement(t, a)
        position.getElement(t + 1, b)
        position.getElement(t + 2, c)
        // Geometric normal, so a smoothed vertex normal cannot lie about which
        // way the surface really faces.
        const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!]
        const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!]
        const n = cross(u, v)
        const length = Math.hypot(n[0], n[1], n[2]) || 1
        if (dot(n, direction) / length < rule.minDot) continue
        if (rule.above !== undefined && span > 1e-6) {
          const centre = (a[axis]! + b[axis]! + c[axis]!) / 3
          if ((centre - min[axis]!) / span < rule.above) continue
        }
        for (let k = 0; k < 3; k++) {
          array[(t + k) * 3] = r
          array[(t + k) * 3 + 1] = g
          array[(t + k) * 3 + 2] = bb
        }
        hits++
      }
    }

    log.push(`${rule.label ?? `faces toward ${rule.normal}`} to ${rule.color} (${hits} triangles)`)
    if (hits === 0) {
      throw new Error(`the facing rule "${rule.label ?? rule.color}" caught no triangles.`)
    }
  }
  return log
}

function placeOrigin(document: Document, rule: NonNullable<ModelEntry['origin']>): string {
  const primitives = document
    .getRoot()
    .listMeshes()
    .flatMap((mesh) => mesh.listPrimitives())
  if (primitives.length === 0) return 'no geometry to place'
  const { min, max } = modelBounds(primitives)

  const offset = [0, 0, 0]
  if (rule.center !== false) {
    offset[0] = -(min[0]! + max[0]!) / 2
    offset[2] = -(min[2]! + max[2]!) / 2
  }
  if (rule.base !== false) offset[1] = -min[1]! - (rule.sink ?? 0)

  if (offset.every((v) => Math.abs(v) < 1e-6)) return 'origin already at the base centre'

  const { position } = uniqueGeometryAccessors(document)
  for (const attribute of position) {
    const array = attribute.getArray() as Float32Array
    const out = new Float32Array(array.length)
    for (let i = 0; i + 2 < array.length; i += 3) {
      for (let k = 0; k < 3; k++) out[i + k] = array[i + k]! + offset[k]!
    }
    attribute.setArray(out)
  }
  return (
    `origin at the base centre` +
    (rule.sink ? `, sunk ${rule.sink} m` : '') +
    ` (moved ${offset.map((v) => v.toFixed(2)).join(', ')})`
  )
}

/** A zero-area triangle has no usable normal but still costs an outline hull vertex. */
function dropDegenerate(document: Document): { dropped: number; flipped: number } {
  let dropped = 0
  let flipped = 0
  const primitives = document
    .getRoot()
    .listMeshes()
    .flatMap((mesh) => mesh.listPrimitives())
  const { min, max } = modelBounds(primitives)
  const diagonal = Math.hypot(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!) || 1
  // Twice the area of a triangle one quantisation step wide and one long.
  const step = diagonal / 2 ** 14
  const sliverArea = step * step * 2
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      splitVertices(document, primitive)
      const position = primitive.getAttribute('POSITION')!
      const semantics = primitive.listSemantics()
      const source = new Map<string, { array: Float32Array; size: number }>()
      for (const semantic of semantics) {
        const attribute = primitive.getAttribute(semantic)!
        source.set(semantic, {
          array: attribute.getArray() as Float32Array,
          size: attribute.getElementSize(),
        })
      }
      const normal = primitive.getAttribute('NORMAL')
      const out = new Map<string, number[]>(semantics.map((s) => [s, []]))
      const a = [0, 0, 0]
      const b = [0, 0, 0]
      const c = [0, 0, 0]
      const count = position.getCount()
      for (let t = 0; t + 2 < count; t += 3) {
        position.getElement(t, a)
        position.getElement(t + 1, b)
        position.getElement(t + 2, c)
        const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!]
        const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!]
        const n = cross(u, v)
        // Relative to the model, not absolute. Draco quantises positions to 14
        // bits over the bounding box, and a sliver thinner than one quantisation
        // step can come out of the decoder wound the other way. Dropping it here
        // is the only place the sliver can be seen before that happens.
        if (Math.hypot(n[0], n[1], n[2]) < sliverArea) {
          dropped++
          continue
        }
        // A triangle wound against its own vertex normals renders inside out
        // and punches a hole in the inverted-hull outline. Swapping two corners
        // turns it the right way without moving a vertex.
        const stored = normal ? normal.getElement(t, [0, 0, 0]) : null
        const order = stored && dot(n, stored) < 0 ? [0, 2, 1] : [0, 1, 2]
        if (order[1] === 2) flipped++
        for (const semantic of semantics) {
          const { array, size } = source.get(semantic)!
          const target = out.get(semantic)!
          for (const k of order) {
            const base = (t + k!) * size
            for (let ch = 0; ch < size; ch++) target.push(array[base + ch]!)
          }
        }
      }
      if (dropped === 0 && flipped === 0) continue
      const buffer = document.getRoot().listBuffers()[0]!
      for (const semantic of semantics) {
        const { size } = source.get(semantic)!
        primitive.setAttribute(
          semantic,
          document
            .createAccessor()
            .setType(size === 3 ? 'VEC3' : size === 2 ? 'VEC2' : 'SCALAR')
            .setArray(new Float32Array(out.get(semantic)!))
            .setBuffer(buffer),
        )
      }
    }
  }
  return { dropped, flipped }
}

/** Runs after `weld()`, which can give a triangle a different first-vertex normal. */
function flipInvertedIndices(document: Document): number {
  let flipped = 0
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const indices = primitive.getIndices()
      const position = primitive.getAttribute('POSITION')
      const normal = primitive.getAttribute('NORMAL')
      if (!indices || !position || !normal) continue
      const array = indices.getArray()!
      const a = [0, 0, 0]
      const b = [0, 0, 0]
      const c = [0, 0, 0]
      const n = [0, 0, 0]
      for (let t = 0; t + 2 < array.length; t += 3) {
        position.getElement(array[t]!, a)
        position.getElement(array[t + 1]!, b)
        position.getElement(array[t + 2]!, c)
        normal.getElement(array[t]!, n)
        const face = cross(
          [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!],
          [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!],
        )
        if (dot(face, n) >= 0) continue
        const swap = array[t + 1]!
        array[t + 1] = array[t + 2]!
        array[t + 2] = swap
        flipped++
      }
      if (flipped > 0) indices.setArray(array)
    }
  }
  return flipped
}

/**
 * Removes extensions the output no longer uses: `KHR_texture_transform` describes
 * no texture, and `KHR_materials_unlit` contradicts the toon material the loader
 * puts on every mesh.
 */
function stripDeadExtensions(document: Document): string[] {
  const dead = ['KHR_texture_transform', 'KHR_materials_unlit', 'KHR_materials_emissive_strength']
  const removed: string[] = []
  for (const extension of document.getRoot().listExtensionsUsed()) {
    if (!dead.includes(extension.extensionName)) continue
    removed.push(extension.extensionName)
    extension.dispose()
  }
  return removed
}

const OUT_FORWARD: SignedAxis = '+z'
const OUT_UP: SignedAxis = '+y'

const AXIS_VECTOR: Record<SignedAxis, [number, number, number]> = {
  '+x': [1, 0, 0],
  '-x': [-1, 0, 0],
  '+y': [0, 1, 0],
  '-y': [0, -1, 0],
  '+z': [0, 0, 1],
  '-z': [0, 0, -1],
}

/**
 * Every POSITION and NORMAL accessor in the document, each one exactly once.
 * `dedup()` shares identical accessors between primitives, so a walk over
 * primitives would transform a shared array more than once.
 */
function uniqueGeometryAccessors(document: Document): { position: Accessor[]; normal: Accessor[] } {
  const position = new Set<Accessor>()
  const normal = new Set<Accessor>()
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const p = primitive.getAttribute('POSITION')
      if (p) position.add(p)
      const n = primitive.getAttribute('NORMAL')
      if (n) normal.add(n)
    }
  }
  return { position: [...position], normal: [...normal] }
}

function cross(a: number[], b: number[]): [number, number, number] {
  return [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ]
}

function dot(a: number[], b: number[]): number {
  return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!
}

/**
 * Rows of the source's right, up and forward vectors: a pure rotation, so the
 * winding and the inverted-hull outline survive.
 *
 * @throws When `forward` and `up` name the same axis or its opposite.
 */
function orientDocument(document: Document, orient: Orientation): string {
  const forward = AXIS_VECTOR[orient.forward]
  const up = AXIS_VECTOR[orient.up ?? OUT_UP]
  if (Math.abs(dot(forward, up)) > 1e-6) {
    throw new Error(
      `orient.forward "${orient.forward}" and orient.up "${orient.up}" are the same axis.` +
        ' They have to be perpendicular.',
    )
  }
  const right = cross(up, forward)
  const rows = [right, up, forward]

  if (orient.forward === OUT_FORWARD && (orient.up ?? OUT_UP) === OUT_UP) {
    return 'already facing +z, +y up'
  }

  const { position, normal } = uniqueGeometryAccessors(document)
  for (const attribute of [...position, ...normal]) {
    const array = attribute.getArray() as Float32Array
    const out = new Float32Array(array.length)
    for (let i = 0; i + 2 < array.length; i += 3) {
      const v = [array[i]!, array[i + 1]!, array[i + 2]!]
      out[i] = dot(rows[0]!, v)
      out[i + 1] = dot(rows[1]!, v)
      out[i + 2] = dot(rows[2]!, v)
    }
    attribute.setArray(out)
  }
  return `turned ${orient.forward} forward, ${orient.up ?? OUT_UP} up, to ${OUT_FORWARD} forward, ${OUT_UP} up`
}

/**
 * Normals are divided by the same factors, since a non-uniform scale bends them.
 *
 * @throws When a factor is zero or negative: a reflection flips the winding.
 */
function scaleDocument(document: Document, scale: number | [number, number, number]): string {
  const factors: [number, number, number] =
    typeof scale === 'number' ? [scale, scale, scale] : scale
  for (const factor of factors) {
    if (!(factor > 0)) {
      throw new Error(
        `scale ${JSON.stringify(scale)} has a factor that is not positive.` +
          ' Use "mirror" for a mirrored copy, not a negative scale.',
      )
    }
  }

  const accessors = uniqueGeometryAccessors(document)

  for (const attribute of accessors.position) {
    const array = attribute.getArray() as Float32Array
    const out = new Float32Array(array.length)
    for (let i = 0; i + 2 < array.length; i += 3) {
      for (let k = 0; k < 3; k++) out[i + k] = array[i + k]! * factors[k]!
    }
    attribute.setArray(out)
  }

  const uniformFactors = factors[0] === factors[1] && factors[1] === factors[2]
  if (!uniformFactors) {
    for (const attribute of accessors.normal) {
      const array = attribute.getArray() as Float32Array
      const out = new Float32Array(array.length)
      for (let i = 0; i + 2 < array.length; i += 3) {
        const x = array[i]! / factors[0]!
        const y = array[i + 1]! / factors[1]!
        const z = array[i + 2]! / factors[2]!
        const length = Math.hypot(x, y, z) || 1
        out[i] = x / length
        out[i + 1] = y / length
        out[i + 2] = z / length
      }
      attribute.setArray(out)
    }
  }

  const uniform = uniformFactors
  return uniform
    ? `scaled by ${factors[0]}`
    : `scaled NON-UNIFORMLY by x ${factors[0]}, y ${factors[1]}, z ${factors[2]}`
}

function documentSize(document: Document): [number, number, number] {
  const primitives = document
    .getRoot()
    .listMeshes()
    .flatMap((mesh) => mesh.listPrimitives())
  if (primitives.length === 0) return [0, 0, 0]
  const { min, max } = modelBounds(primitives)
  return [max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!]
}

/** @throws When a primitive matches no rule, listing the names the file has. */
function recolour(document: Document, colors: ColorMap): string[] {
  const log: string[] = []
  const unmapped: string[] = []
  const painted: { primitive: Primitive; array: Float32Array<ArrayBuffer> }[] = []

  const rules = colors.byRegion ?? []
  const cut = rules.length > 0 ? cutForRegions(document, rules) : 0
  // Both the region and the facing pass work per triangle, which needs every
  // triangle to own its vertices.
  if (colors.byFacing?.length) {
    for (const mesh of document.getRoot().listMeshes()) {
      for (const primitive of mesh.listPrimitives()) splitVertices(document, primitive)
    }
  }

  for (const mesh of document.getRoot().listMeshes()) {
    const meshName = mesh.getName()
    for (const primitive of mesh.listPrimitives()) {
      // A primitive the texture pass already painted keeps that colour. Its
      // swatches carry the kit's own design, which no name rule can restate.
      const fromTexture = primitive.getAttribute('COLOR_0')
      if (fromTexture) {
        painted.push({ primitive, array: fromTexture.getArray() as Float32Array<ArrayBuffer> })
        continue
      }

      const materialName = primitive.getMaterial()?.getName() ?? ''
      const name =
        (materialName && colors.byMaterial?.[materialName]) ||
        (meshName && colors.byMesh?.[meshName]) ||
        colors.default
      if (!name) {
        unmapped.push(`material "${materialName}" in mesh "${meshName}"`)
        continue
      }

      const count = primitive.getAttribute('POSITION')!.getCount()
      const [r, g, b] = namedColor(name)
      const array = new Float32Array(count * 3)
      for (let i = 0; i < count; i++) {
        array[i * 3] = r
        array[i * 3 + 1] = g
        array[i * 3 + 2] = b
      }
      painted.push({ primitive, array })
      log.push(`${materialName || meshName || '(unnamed)'} to ${name}`)
    }
  }

  if (unmapped.length > 0) {
    throw new Error(
      `no colour rule for:\n    ${unmapped.join('\n    ')}\n` +
        '  Add them to "colors.byMaterial", "colors.byMesh", "colors.byRegion"' +
        ' or "colors.default" in the manifest.',
    )
  }

  for (const line of paintRegions(painted, rules)) log.push(line)
  if (cut > 0) log.push(`${cut} extra triangle(s) cut at the region edges`)
  for (const line of paintFacing(painted, colors.byFacing ?? [])) log.push(line)

  const buffer = document.getRoot().listBuffers()[0]!
  for (const { primitive, array } of painted) {
    const existing = primitive.getAttribute('COLOR_0')
    if (existing) existing.setArray(array)
    else {
      primitive.setAttribute(
        'COLOR_0',
        document.createAccessor().setType('VEC3').setArray(array).setBuffer(buffer),
      )
    }
  }

  // The vertex colour is the whole colour now, so the factor must not tint it.
  for (const material of document.getRoot().listMaterials()) neutralise(material)
  return log
}

const AXIS_INDEX = { x: 0, y: 1, z: 2 } as const

const PLANE_EPSILON = 1e-5

function modelBounds(primitives: Primitive[]): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const primitive of primitives) {
    const position = primitive.getAttribute('POSITION')!
    const low = position.getMinNormalized([0, 0, 0])
    const high = position.getMaxNormalized([0, 0, 0])
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis]!, low[axis]!)
      max[axis] = Math.max(max[axis]!, high[axis]!)
    }
  }
  return { min, max }
}

/**
 * Cuts every triangle crossing `axis = value`, so region bands get vertices on
 * their edges. Vertex order is kept, so the winding survives.
 */
function sliceAtPlane(document: Document, primitive: Primitive, axis: number, value: number): number {
  const position = primitive.getAttribute('POSITION')!
  const normal = primitive.getAttribute('NORMAL')
  // Carried through the clip, because a model coloured from its kit texture
  // already has COLOR_0 before the region rules cut it, and a cut that dropped
  // it would throw the kit's own design away.
  const color = primitive.getAttribute('COLOR_0')
  const indices = primitive.getIndices()
  const triangleCount = (indices ? indices.getCount() : position.getCount()) / 3

  type Vertex = { p: number[]; n: number[]; c: number[] }
  const read = (i: number): Vertex => ({
    p: position.getElement(i, [0, 0, 0]),
    n: normal ? normal.getElement(i, [0, 0, 0]) : [0, 1, 0],
    c: color ? color.getElement(i, [0, 0, 0]) : [1, 1, 1],
  })
  const mix = (a: Vertex, b: Vertex, t: number): Vertex => ({
    p: a.p.map((v, k) => v + (b.p[k]! - v) * t),
    n: a.n.map((v, k) => v + (b.n[k]! - v) * t),
    c: a.c.map((v, k) => v + (b.c[k]! - v) * t),
  })

  function clip(polygon: Vertex[], keepBelow: boolean): Vertex[] {
    const out: Vertex[] = []
    const side = (v: Vertex) => (keepBelow ? value - v.p[axis]! : v.p[axis]! - value)
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i]!
      const b = polygon[(i + 1) % polygon.length]!
      const da = side(a)
      const db = side(b)
      if (da >= -PLANE_EPSILON) out.push(a)
      if ((da > PLANE_EPSILON && db < -PLANE_EPSILON) || (da < -PLANE_EPSILON && db > PLANE_EPSILON)) {
        out.push(mix(a, b, da / (da - db)))
      }
    }
    return out
  }

  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  let added = 0

  function emit(fan: Vertex[]): void {
    for (let i = 1; i + 1 < fan.length; i++) {
      for (const v of [fan[0]!, fan[i]!, fan[i + 1]!]) {
        positions.push(v.p[0]!, v.p[1]!, v.p[2]!)
        normals.push(v.n[0]!, v.n[1]!, v.n[2]!)
        colors.push(v.c[0]!, v.c[1]!, v.c[2]!)
      }
    }
  }

  for (let t = 0; t < triangleCount; t++) {
    const triangle: Vertex[] = [0, 1, 2].map((k) =>
      read(indices ? indices.getScalar(t * 3 + k) : t * 3 + k),
    )
    const below = clip(triangle, true)
    const above = clip(triangle, false)
    if (below.length < 3 || above.length < 3) {
      emit(triangle)
      continue
    }
    emit(below)
    emit(above)
    added += below.length - 2 + (above.length - 2) - 1
  }

  const buffer = document.getRoot().listBuffers()[0]!
  primitive.setIndices(null)
  primitive.setAttribute(
    'POSITION',
    document
      .createAccessor()
      .setType('VEC3')
      .setArray(new Float32Array(positions))
      .setBuffer(buffer),
  )
  if (normal) {
    primitive.setAttribute(
      'NORMAL',
      document
        .createAccessor()
        .setType('VEC3')
        .setArray(new Float32Array(normals))
        .setBuffer(buffer),
    )
  }
  if (color) {
    primitive.setAttribute(
      'COLOR_0',
      document
        .createAccessor()
        .setType('VEC3')
        .setArray(new Float32Array(colors))
        .setBuffer(buffer),
    )
  }
  return added
}

function paintRegions(
  painted: { primitive: Primitive; array: Float32Array<ArrayBuffer> }[],
  rules: RegionRule[],
): string[] {
  if (rules.length === 0) return []

  const { min, max } = modelBounds(painted.map((p) => p.primitive))
  const log: string[] = []
  const vertex = [0, 0, 0]
  for (const rule of rules) {
    const axis = AXIS_INDEX[rule.axis]
    const span = max[axis]! - min[axis]!
    const [r, g, b] = namedColor(rule.color)
    let hits = 0

    for (const { primitive, array } of painted) {
      const position = primitive.getAttribute('POSITION')!
      if (primitive.getIndices()) {
        throw new Error('region rules need a cut, non-indexed primitive')
      }
      // One colour per triangle, from its centroid, rather than per vertex.
      // The cut puts a vertex on each band edge, and that vertex is shared with
      // the band next door, so a per-vertex colour would fade across every
      // triangle between two bands instead of stepping.
      for (let t = 0; t + 2 < position.getCount(); t += 3) {
        let centre = 0
        for (let k = 0; k < 3; k++) {
          position.getElement(t + k, vertex)
          centre += vertex[axis]!
        }
        const fraction = span > 1e-6 ? (centre / 3 - min[axis]!) / span : 0
        if (fraction < rule.from || fraction > rule.to) continue
        for (let k = 0; k < 3; k++) {
          array[(t + k) * 3] = r
          array[(t + k) * 3 + 1] = g
          array[(t + k) * 3 + 2] = b
        }
        hits++
      }
    }

    log.push(
      `${rule.label ?? `${rule.axis} ${rule.from} to ${rule.to}`} to ${rule.color}` +
        ` (${hits} triangles)`,
    )
    if (hits === 0) {
      throw new Error(
        `the region rule "${rule.label ?? rule.color}" caught no triangles.` +
          ' Check its axis and its from and to against the model.',
      )
    }
  }
  return log
}

function cutForRegions(document: Document, rules: RegionRule[]): number {
  const primitives = document
    .getRoot()
    .listMeshes()
    .flatMap((mesh) => mesh.listPrimitives())
  if (primitives.length === 0) return 0

  const { min, max } = modelBounds(primitives)
  let added = 0

  for (const rule of rules) {
    const axis = AXIS_INDEX[rule.axis]
    const span = max[axis]! - min[axis]!
    if (span <= 1e-6) continue
    for (const fraction of [rule.from, rule.to]) {
      if (fraction <= 1e-6 || fraction >= 1 - 1e-6) continue
      const value = min[axis]! + span * fraction
      for (const primitive of primitives) added += sliceAtPlane(document, primitive, axis, value)
    }
  }
  return added
}

function neutralise(material: Material): void {
  material
    .setBaseColorFactor([1, 1, 1, 1])
    .setEmissiveFactor([0, 0, 0])
    .setMetallicFactor(0)
    .setRoughnessFactor(1)
}

/** A negative node scale would flip the winding and turn the outline inside out. */
function mirrorOnX(document: Document): void {
  for (const mesh of document.getRoot().listMeshes()) {
    mirrorMesh(mesh)
  }
}

function mirrorMesh(mesh: Mesh): void {
  for (const primitive of mesh.listPrimitives()) {
    for (const semantic of ['POSITION', 'NORMAL'] as const) {
      const attribute = primitive.getAttribute(semantic)
      if (!attribute) continue
      const array = attribute.getArray() as Float32Array
      const flipped = new Float32Array(array.length)
      flipped.set(array)
      for (let i = 0; i < flipped.length; i += 3) flipped[i] = -flipped[i]
      attribute.setArray(flipped)
    }
    const indices = primitive.getIndices()
    if (!indices) continue
    const array = indices.getArray()!
    for (let i = 0; i + 2 < array.length; i += 3) {
      const a = array[i]
      array[i] = array[i + 2]
      array[i + 2] = a
    }
    indices.setArray(array)
  }
}

/** `join()` only merges sibling meshes; a mesh split by material would tear the outline hull. */
function mergeParts(document: Document): void {
  for (const mesh of document.getRoot().listMeshes()) {
    const parts = mesh.listPrimitives()
    if (parts.length < 2) continue
    const merged = joinPrimitives(parts)
    for (const part of parts) {
      mesh.removePrimitive(part)
      part.dispose()
    }
    mesh.addPrimitive(merged)
  }
}

function human(bytes: number): string {
  if (bytes >= MB) return `${(bytes / MB).toFixed(2)} MB`
  if (bytes >= KB) return `${(bytes / KB).toFixed(1)} KB`
  return `${bytes} B`
}

function brotli(bytes: Buffer): number {
  return brotliCompressSync(bytes, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 5,
      [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
    },
  }).length
}

function parseArgs(argv: string[]): { only: string | null; swatches: string | null } {
  const flags = new Map<string, string>()
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue
    const [key, value = 'true'] = arg.slice(2).split('=')
    flags.set(key, value)
  }
  return { only: flags.get('only') ?? null, swatches: flags.get('swatches') ?? null }
}

async function listSwatches(io: LenientIO, entry: ModelEntry, sourcePath: string): Promise<void> {
  const document = await io.read(sourcePath)
  const images = loadTextureImages(document, sourcePath)
  const grid = entry.colors?.byTexture?.grid ?? DEFAULT_SWATCH_GRID
  const skip = new Set(Object.keys(entry.colors?.byMesh ?? {}))
  const { cells, split } = walkSwatches(document, images, grid, skip, () => {})

  console.log(
    `${entry.id} (assets/raw/${entry.source}), ${grid[0]} by ${grid[1]} swatch grid` +
      (skip.size > 0 ? `, skipping ${[...skip].join(', ')} (painted by mesh name)` : '') +
      '\n',
  )
  console.log('  cell    triangles  pixels                         extent in source units')
  for (const cell of cells) {
    const box = (['x', 'y', 'z'] as const)
      .map((axis, i) => `${axis} ${cell.min[i]!.toFixed(2)}..${cell.max[i]!.toFixed(2)}`)
      .join('  ')
    console.log(
      `  ${`"${cell.column},${cell.row}"`.padEnd(8)}${String(cell.triangles).padStart(8)}   ` +
        `${[...cell.pixels].slice(0, 3).join(' ').padEnd(30)} ${box}`,
    )
  }
  if (split > 0) console.log(`\n  ${split} triangle(s) span two swatches.`)
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const manifest: Manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
  const entries = args.only
    ? manifest.models.filter((m) => m.id === args.only)
    : manifest.models

  if (!args.swatches && entries.length === 0) {
    console.error(args.only ? `No manifest entry with id "${args.only}".` : 'Manifest is empty.')
    process.exit(1)
  }

  const io = new LenientIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
    'draco3d.decoder': await draco3d.createDecoderModule(),
    'draco3d.encoder': await draco3d.createEncoderModule(),
  })

  if (args.swatches) {
    const entry = manifest.models.find((m) => m.id === args.swatches)
    if (!entry) {
      console.error(`No manifest entry with id "${args.swatches}".`)
      process.exit(1)
    }
    await listSwatches(io, entry, join(RAW_DIR, entry.source))
    return
  }

  mkdirSync(OUT_DIR, { recursive: true })

  let shippedBrotli = 0
  let fixtureBrotli = 0
  const missing: string[] = []

  for (const entry of entries) {
    const sourcePath = join(RAW_DIR, entry.source)
    const extension = entry.source.slice(entry.source.lastIndexOf('.')).toLowerCase()

    if (!SUPPORTED_INPUT.includes(extension)) {
      console.error(
        `${entry.id}: ${extension} is not readable without Blender. ` +
          `Supported: ${SUPPORTED_INPUT.join(', ')}.`,
      )
      process.exit(1)
    }

    if (!existsSync(sourcePath) && GENERATORS[entry.id]) {
      console.log(`${entry.id}: writing the generated source at assets/raw/${entry.source}`)
      await GENERATORS[entry.id]!(sourcePath)
    }

    if (!existsSync(sourcePath)) {
      missing.push(`${entry.id}: assets/raw/${entry.source}`)
      continue
    }

    console.log(`\n${entry.id} (assets/raw/${entry.source})`)

    const variants: { suffix: string; mirror: boolean }[] = [{ suffix: '', mirror: false }]
    if (entry.mirror) variants.push({ suffix: '-left', mirror: true })

    for (const variant of variants) {
      // Each variant reads the source again, so the mirror never works on
      // accessors the first pass already rewrote.
      const missingBefore = io.missingImages.length
      const document = await io.read(sourcePath)
      const missingNow = io.missingImages.slice(missingBefore)

      // Both texture passes need TEXCOORD_0 and the image, and `strip()`
      // removes both, so they run first and leave their answer in COLOR_0.
      const textureLog: string[] = []
      if (entry.colors?.byTexture) {
        textureLog.push(
          ...recolourFromTexture(
            document,
            loadTextureImages(document, sourcePath),
            entry.colors.byTexture,
            new Set(Object.keys(entry.colors.byMesh ?? {})),
          ),
        )
      }
      if (entry.colors?.bakeMaterial) {
        textureLog.push(...bakeMaterialColors(document, entry.colors.bakeMaterial))
      }
      if (entry.colors?.bakeTexture) {
        textureLog.push(
          ...bakeTextureColors(
            document,
            loadTextureImages(document, sourcePath),
            entry.colors.bakeTexture,
          ),
        )
      }

      const stripped = await strip(document, entry.drop ?? [], entry.keep ?? [])
      await bakeTransforms(document)

      // Turn and scale before the colour rules run, so a region rule reads the
      // output axes and metres rather than whatever the source file used.
      const placement: string[] = []
      if (entry.orient) placement.push(orientDocument(document, entry.orient))
      if (entry.scale !== undefined) placement.push(scaleDocument(document, entry.scale))
      if (entry.repeat) placement.push(repeatSlice(document, entry.repeat))
      const size = documentSize(document)
      if (size[0] === 0 && size[1] === 0 && size[2] === 0) {
        throw new Error(
          `${entry.id} has no geometry left after "drop" and "keep".` +
            ' Kenney parents the bogies and the pantograph under the car body,' +
            ' so dropping the body by name takes them with it. Use "keep".',
        )
      }

      const colourLog = recolour(document, entry.colors ?? {})
      if (variant.mirror) mirrorOnX(document)

      const repairs = dropDegenerate(document)
      if (repairs.dropped > 0) placement.push(`dropped ${repairs.dropped} zero-area triangle(s)`)
      if (repairs.flipped > 0) placement.push(`turned ${repairs.flipped} inside-out triangle(s)`)
      placement.push(placeOrigin(document, entry.origin ?? {}))
      const deadExtensions = stripDeadExtensions(document)
      if (deadExtensions.length > 0) {
        placement.push(`removed unused ${deadExtensions.join(', ')}`)
      }
      const placed = documentSize(document)

      // Colour lives in COLOR_0 now, so the parts can become one primitive: one draw
      // call per model, and an outline hull with no seams between parts.
      await document.transform(dedup(), joinMeshes())
      mergeParts(document)
      await document.transform(weld())
      const welded = flipInvertedIndices(document)
      if (welded > 0 && !variant.mirror) {
        console.log(`  turned ${welded} more triangle(s) after welding`)
      }
      await document.transform(draco({ method: 'edgebreaker' }))

      const outName = variant.suffix
        ? entry.out.replace(/\.glb$/i, `${variant.suffix}.glb`)
        : entry.out
      const outPath = join(OUT_DIR, outName)
      mkdirSync(dirname(outPath), { recursive: true })
      const glb = Buffer.from(await io.writeBinary(document))
      writeFileSync(outPath, glb)

      const compressed = brotli(glb)
      if (entry.fixture) fixtureBrotli += compressed
      else shippedBrotli += compressed

      if (!variant.mirror) {
        console.log(
          (missingNow.length > 0
            ? `  texture files not on disk, and not needed: ${missingNow.join(', ')}\n`
            : '') +
          `  stripped ${stripped.animations} animation(s), ${stripped.skins} skin(s), ` +
            `${stripped.cameras} camera(s), ${stripped.lights} light(s), ` +
            `${stripped.textures} texture(s)` +
            (stripped.dropped.length ? `, dropped ${stripped.dropped.join(', ')}` : ''),
        )
        for (const line of textureLog) console.log(`  ${line}`)
        if (placement.length > 0) console.log(`  ${placement.join(', ')}`)
        console.log(
          `  size ${placed.map((v) => v.toFixed(2)).join(' by ')} m` +
            ` (width by height by length, length along ${OUT_FORWARD})`,
        )
        console.log(`  recoloured ${colourLog.join(', ')}`)
      }
      console.log(
        `  public/models/${outName}  raw ${human(glb.length)}  brotli ${human(compressed)}` +
          (variant.mirror ? '  (pre-mirrored, winding reversed)' : '') +
          (entry.fixture ? '  [fixture, not shipped]' : ''),
      )
      console.log(
        `  running shipped total ${human(shippedBrotli)} of ${human(MODEL_BUDGET)} ` +
          `(${Math.round((shippedBrotli / MODEL_BUDGET) * 100)}%)`,
      )
    }

  }

  console.log('\nTotals, brotli quality 5')
  console.log(`  shipped models  ${human(shippedBrotli)} of ${human(MODEL_BUDGET)}`)
  console.log(`  test fixtures   ${human(fixtureBrotli)} (not shipped)`)

  const decoder = join(ROOT, 'public/draco')
  if (existsSync(decoder)) {
    let decoderBytes = 0
    for (const file of ['draco_wasm_wrapper.js', 'draco_decoder.wasm']) {
      const path = join(decoder, file)
      if (!existsSync(path)) continue
      decoderBytes += brotli(readFileSync(path))
    }
    console.log(`  draco decoder   ${human(decoderBytes)} (counted in the JS bundle limit)`)
  }

  if (missing.length > 0) {
    console.log('\nMissing raw source models:')
    for (const item of missing) console.log(`  ${item}`)
  }

  if (shippedBrotli > MODEL_BUDGET) {
    console.error(`\nOver the ${human(MODEL_BUDGET)} model budget.`)
    process.exit(1)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
