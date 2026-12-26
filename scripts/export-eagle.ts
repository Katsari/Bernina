/**
 * Writes the golden eagle as glTF binaries for Blender and other 3D tools:
 * `golden-eagle-rigged.glb` (the near model, its skeleton, the two wing-fold
 * shape keys and one animation clip per named pose) and
 * `golden-eagle-perched.glb` (the perched pose baked in, no rig), both with a
 * texture baked from the game's plumage atlas and feather colours. Every
 * feather card is two thin layers back to back, single-sided, so the upper
 * and under sides carry their own colours as in the game (the silvery,
 * barred undersides of the flight feathers and tail).
 *
 *     npx tsx scripts/export-eagle.ts [out-dir]
 *
 * The game's shader (sheen, light through feathers, fine detail fading) has
 * no glTF equivalent; the texture carries its colours only.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import {join, resolve } from 'node:path'
import { deflateSync } from 'node:zlib'
import { foldInfluence, neckFullness } from '../app/engine/bird/fold-morph'
import type { BirdMeshData } from '../app/engine/bird/mesh-writer'
import { buildEagleMesh } from '../app/engine/bird/model'
import { ATLAS_HEIGHT, ATLAS_WIDTH, HEAD_REGION, HEAD_SPLIT, paintPlumageAtlas, STOCKING_REGION, THIGH_REGION, TRUNK_REGION, WING_REGION } from '../app/engine/bird/plumage-paint'
import { forwardKinematics, POSE_NAMES, POSES, solvePose } from '../app/engine/bird/pose'
import { restOffset, SKELETON } from '../app/engine/bird/skeleton'
import { skinMesh } from '../app/engine/bird/skinning'
import { SURFACE, isFeatherCard } from '../app/engine/bird/surfaces'
import { quatRotate, type Vec3 } from '../app/engine/bird/vec'
import { palette } from '../app/engine/palette'

const outDir = process.argv[2] ?? resolve('renders/eagle-export')
const TEX = 2048
const TILE = 256
/** The plumage atlas fills the top half; feather tiles and bare parts the rows below. */
const ATLAS_ROWS = ATLAS_HEIGHT

type Rgb = [number, number, number]
const rgb = (hex: number): Rgb => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255]
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const scale = (a: Rgb, k: number): Rgb => [a[0] * k, a[1] * k, a[2] * k]
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}
const pal = palette as unknown as Record<string, number>
const triple = (name: string): [Rgb, Rgb, Rgb] => [rgb(pal[`${name}Dark`]!), rgb(pal[`${name}Mid`]!), rgb(pal[`${name}Light`]!)]

// --- Texture -----------------------------------------------------------------

const image = new Uint8Array(TEX * TEX * 4)
const put = (x: number, y: number, c: Rgb) => {
  const i = (y * TEX + x) * 4
  image[i] = Math.max(0, Math.min(255, Math.round(c[0])))
  image[i + 1] = Math.max(0, Math.min(255, Math.round(c[1])))
  image[i + 2] = Math.max(0, Math.min(255, Math.round(c[2])))
  image[i + 3] = 255
}

const atlas = paintPlumageAtlas()
if (atlas.length !== ATLAS_WIDTH * ATLAS_HEIGHT * 4 || ATLAS_WIDTH !== TEX) throw new Error(`unexpected atlas size ${atlas.length}`)
image.set(atlas, 0)

/** A feather's colours and pattern; mirrors the card branch of `materials/nodes/bird.ts`. */
interface CardStyle {
  colours: [Rgb, Rgb, Rgb]
  centre: number
  margin: number
  edge: number
  /** Share of the dark bars, 0 none. */
  bars: number
  /** Where along the shaft the dark tip starts, and its colour; null for no tip. */
  tipFrom: number | null
  tip: Rgb
  tipShare: number
  paleTip: boolean
  fringe: number
}
const covertEdge = rgb(pal.eagleMedianLight!)
const black = rgb(pal.eagleFeatherTip!)
const under = triple('eagleUnderwing')
const base = { centre: 0.35, margin: 0.35, edge: 0, bars: 0, tipFrom: null, tip: black, tipShare: 0, paleTip: false, fringe: 0 }
const covertBase = { ...base, centre: 0.55, margin: 1, edge: 0.7 }
const cardStyles: Record<string, CardStyle> = {
  gold: { ...base, colours: triple('eagleGold'), centre: 0.18, margin: 0.9, fringe: 1 },
  contour: { ...base, colours: triple('eagleContour'), centre: 0.18, margin: 0.45, fringe: 1 },
  lesser: { ...covertBase, colours: triple('eagleLesser') },
  median: { ...covertBase, colours: triple('eagleMedian') },
  greater: { ...covertBase, colours: triple('eagleGreater') },
  scapular: { ...covertBase, colours: triple('eagleContour'), paleTip: true },
  secondary: { ...base, colours: triple('eagleSecondary'), bars: 0.4, tipFrom: 0.82, tip: scale(rgb(pal.eagleSecondaryDark!), 0.75), tipShare: 0.75 },
  primary: { ...base, colours: triple('eaglePrimary'), bars: 0.4, tipFrom: 0.64, tip: mix(scale(rgb(pal.eaglePrimaryDark!), 0.75), black, 0.7), tipShare: 0.95 },
  rectrix: { ...base, colours: triple('eagleTail'), bars: 0.3, tipFrom: 0.76, tip: mix(scale(rgb(pal.eagleTailDark!), 0.75), black, 0.7), tipShare: 0.95 },
  secondaryUnder: { ...base, colours: under, bars: 0.78, tipFrom: 0.82, tipShare: 1 },
  primaryUnder: { ...base, colours: under, bars: 0.78, tipFrom: 0.64, tipShare: 1 },
  rectrixUnder: { ...base, colours: [under[0], under[2], under[2]], bars: 0.78, tipFrom: 0.76, tipShare: 1 },
  covertUnder: { ...base, colours: triple('eagleContour'), centre: 0.55, margin: 1 },
  undertail: { ...covertBase, colours: triple('eagleUndertail'), edge: 0 },
  trouser: { ...base, colours: triple('eagleThigh'), centre: 0.15, margin: 0.6, fringe: 1 },
}
const tileNames = [...Object.keys(cardStyles), 'eye', 'bill', 'cere', 'foot', 'talon']
const tileOrigin = (name: string): [number, number] => {
  const i = tileNames.indexOf(name)
  return [(i % (TEX / TILE)) * TILE, ATLAS_ROWS + Math.floor(i / (TEX / TILE)) * TILE]
}
if (ATLAS_ROWS + Math.ceil(tileNames.length / (TEX / TILE)) * TILE > TEX) throw new Error('feather tiles do not fit under the atlas')

/** A card's colour at (u along the shaft 0 to 1, v across -1 to 1), after the game shader's feather rules. */
function cardColour(s: CardStyle, u: number, v: number): Rgb {
  const [dark, mid, light] = s.colours
  const outline = Math.max(Math.abs(v), smooth(0.55, 1, u))
  const centre = (1 - smooth(0.08, 0.55, outline)) * smooth(0.12, 0.4, u)
  const margin = smooth(0.6, 0.95, outline) * smooth(0.3, 0.7, u)
  let c = mix(mid, dark, centre * s.centre)
  c = mix(c, mix(light, covertEdge, s.edge), margin * s.margin)
  const barbs = Math.sin((u * 0.3 - Math.abs(v) * 0.05) / 0.003 * 6.283) * 0.5 + 0.5
  c = scale(c, 1 - smooth(0.7, 1, outline) * s.fringe * (1 - barbs) * 0.45)
  const bars = smooth(0.45, 0.85, Math.sin((u * 0.3) / 0.045 * 6.283 + Math.sin(v * 2) * 0.8)) * smooth(0.15, 0.3, u)
  c = mix(c, light, (1 - bars) * s.bars * 0.7 * smooth(0.15, 0.3, u))
  c = mix(c, dark, bars * s.bars)
  if (s.tipFrom !== null) c = mix(c, s.tip, smooth(s.tipFrom - 0.04, s.tipFrom + 0.1, u) * s.tipShare)
  if (s.paleTip) c = mix(c, light, smooth(0.93, 0.99, u) * 0.6)
  c = scale(c, 0.55 + 0.45 * smooth(0.05, 0.5, u))
  return [c[0] * 1.06, c[1], c[2] * 0.9]
}

for (const [name, style] of Object.entries(cardStyles)) {
  const [ox, oy] = tileOrigin(name)
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) put(ox + x, oy + y, cardColour(style, (x + 0.5) / TILE, ((y + 0.5) / TILE) * 2 - 1))
}
{
  const [ox, oy] = tileOrigin('eye')
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
    const dx = ((x + 0.5) / TILE) * 2 - 1
    const dy = ((y + 0.5) / TILE) * 2 - 1
    const r = Math.hypot(dx, dy)
    const inner = mix(rgb(pal.eagleIrisInner!), rgb(pal.eagleIris!), smooth(0.38, 0.62, r))
    const fibres = Math.sin(Math.atan2(dy, dx) * 48) * 0.5 + 0.5
    const iris = scale(mix(inner, rgb(pal.eagleIrisRing!), smooth(0.72, 0.86, r)), 0.82 + fibres * 0.3)
    const withPupil = mix(iris, rgb(pal.eaglePupil!), 1 - smooth(0.38, 0.42, r))
    put(ox + x, oy + y, mix(scale(withPupil, 1 - smooth(-0.1, 0.85, -dy) * 0.5), rgb(pal.eagleLid!), smooth(0.9, 0.95, r)))
  }
}
{
  // Bill: x the share from the base to the hook, top half the upper mandible, bottom half the lower.
  const [ox, oy] = tileOrigin('bill')
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
    const share = (x + 0.5) / TILE
    const upper = mix(rgb(pal.eagleBillBase!), rgb(pal.eagleBillTip!), smooth(0.42, 0.8, share))
    const lower = mix(scale(rgb(pal.eagleBillBase!), 1.1), scale(rgb(pal.eagleBillTip!), 1.6), smooth(0.45, 0.95, share))
    put(ox + x, oy + y, y < TILE / 2 ? upper : lower)
  }
}
const solid = (name: string, c: Rgb) => {
  const [ox, oy] = tileOrigin(name)
  for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) put(ox + x, oy + y, c)
}
solid('cere', rgb(pal.eagleCere!))
solid('foot', rgb(pal.eagleFoot!))
solid('talon', rgb(pal.eagleTalon!))
function png(width: number, height: number, rgba: Uint8Array): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf: Buffer) => {
    let c = 0xffffffff
    for (const b of buf) c = crcTable[(c ^ b) & 255]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

// --- Mesh --------------------------------------------------------------------

/**
 * The body's painted atlas has a trunk region and a head region; the game
 * picks one per pixel, but a texture coordinate is per vertex, so a triangle
 * across the split would smear the gap between them. Each such triangle
 * keeps the trunk region (whose range overlaps the head's) and gets its own
 * copies of the vertices on the head side.
 */
function splitBodyRegions(src: BirdMeshData): { mesh: BirdMeshData; trunkOnly: Uint8Array } {
  const count = src.positions.length / 3
  const isHead = (v: number) => {
    const code = Math.round(src.surfaces[v * 4]!)
    return code === SURFACE.body && src.featherUvs[v * 3]! >= HEAD_SPLIT
  }
  const sources: number[] = Array.from({ length: count }, (_, v) => v)
  const trunkCopy = new Map<number, number>()
  const indices = new Uint32Array(src.indices)
  for (let t = 0; t < indices.length; t += 3) {
    const tri = [indices[t]!, indices[t + 1]!, indices[t + 2]!]
    const heads = tri.filter(isHead).length
    if (heads === 0 || heads === 3 || tri.some((v) => Math.round(src.surfaces[v * 4]!) !== SURFACE.body)) continue
    tri.forEach((v, k) => {
      if (!isHead(v)) return
      let copy = trunkCopy.get(v)
      if (copy === undefined) {
        copy = sources.length
        sources.push(v)
        trunkCopy.set(v, copy)
      }
      indices[t + k] = copy
    })
  }
  const take = <T extends Float32Array | Uint16Array>(from: T, size: number): T => {
    const out = new (from.constructor as { new (n: number): T })(sources.length * size)
    sources.forEach((v, i) => out.set(from.subarray(v * size, v * size + size), i * size))
    return out
  }
  const trunkOnly = new Uint8Array(sources.length)
  for (const copy of trunkCopy.values()) trunkOnly[copy] = 1
  return {
    trunkOnly,
    mesh: {
      positions: take(src.positions, 3),
      normals: take(src.normals, 3),
      skinIndices: take(src.skinIndices, 4),
      skinWeights: take(src.skinWeights, 4),
      surfaces: take(src.surfaces, 4),
      featherUvs: take(src.featherUvs, 3),
      indices,
      foldShare: take(src.foldShare, 1),
      foldMorphs: src.foldMorphs.map((m) => take(m, 3)),
      foldNormalMorphs: src.foldNormalMorphs.map((m) => take(m, 3)),
      openAt: take(src.openAt, 3),
    },
  }
}
/**
 * Every feather card twice, back to back: the card as it is (its front face
 * is its upper side) and a copy 0.4 mm under it with its winding and normals
 * turned over, which takes the underside's colours. Cards draw single-sided,
 * so each side shows only its own layer.
 */
function addUndersides(src: BirdMeshData, flags: Uint8Array): { mesh: BirdMeshData; underside: Uint8Array; trunkOnly: Uint8Array } {
  const count = src.positions.length / 3
  const isCard = (v: number) => {
    const code = Math.round(src.surfaces[v * 4]!)
    return isFeatherCard(code) || (code === SURFACE.trouser && src.surfaces[v * 4 + 2]! > 0.001)
  }
  const sources: number[] = Array.from({ length: count }, (_, v) => v)
  const copyOf = new Map<number, number>()
  for (let v = 0; v < count; v++) if (isCard(v)) { copyOf.set(v, sources.length); sources.push(v) }
  const take = <T extends Float32Array | Uint16Array>(from: T, size: number): T => {
    const out = new (from.constructor as { new (n: number): T })(sources.length * size)
    sources.forEach((v, i) => out.set(from.subarray(v * size, v * size + size), i * size))
    return out
  }
  const positions = take(src.positions, 3)
  const normals = take(src.normals, 3)
  const normalMorphs = src.foldNormalMorphs.map((m) => take(m, 3))
  for (const [v, c] of copyOf) {
    for (let k = 0; k < 3; k++) {
      positions[c * 3 + k] = positions[c * 3 + k]! - normals[c * 3 + k]! * 0.0004
      normals[c * 3 + k] = -normals[c * 3 + k]!
      for (const m of normalMorphs) m[c * 3 + k] = -m[c * 3 + k]!
    }
    void v
  }
  const extra: number[] = []
  for (let t = 0; t < src.indices.length; t += 3) {
    const a = src.indices[t]!, b = src.indices[t + 1]!, c = src.indices[t + 2]!
    if (copyOf.has(a) && copyOf.has(b) && copyOf.has(c)) extra.push(copyOf.get(a)!, copyOf.get(c)!, copyOf.get(b)!)
  }
  const indices = new Uint32Array(src.indices.length + extra.length)
  indices.set(src.indices)
  indices.set(extra, src.indices.length)
  const underside = new Uint8Array(sources.length)
  for (const c of copyOf.values()) underside[c] = 1
  const trunkOnly = new Uint8Array(sources.length)
  sources.forEach((v, i) => { trunkOnly[i] = flags[v]! })
  return {
    underside,
    trunkOnly,
    mesh: {
      positions, normals, indices,
      skinIndices: take(src.skinIndices, 4),
      skinWeights: take(src.skinWeights, 4),
      surfaces: take(src.surfaces, 4),
      featherUvs: take(src.featherUvs, 3),
      foldShare: take(src.foldShare, 1),
      foldMorphs: src.foldMorphs.map((m) => take(m, 3)),
      foldNormalMorphs: normalMorphs,
      openAt: take(src.openAt, 3),
    },
  }
}
const split = splitBodyRegions(buildEagleMesh(2))
const { mesh, underside, trunkOnly } = addUndersides(split.mesh, split.trunkOnly)
const vertexCount = mesh.positions.length / 3
/** Triangles of the closed parts (double-sided material) and of the feather cards (single-sided). */
const closedIndices: number[] = []
const cardIndices: number[] = []
for (let t = 0; t < mesh.indices.length; t += 3) {
  const v = mesh.indices[t]!
  const code = Math.round(mesh.surfaces[v * 4]!)
  const card = isFeatherCard(code) || (code === SURFACE.trouser && mesh.surfaces[v * 4 + 2]! > 0.001)
  ;(card ? cardIndices : closedIndices).push(mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!)
}
const uvs = new Float32Array(vertexCount * 2)
const colours = new Float32Array(vertexCount * 4)
const regionPlace = (x: number, y: number, w: number, h: number, a0: number, a1: number, r0: number, r1: number, along: number, around: number): [number, number] =>
  [(x + ((along - a0) / (a1 - a0)) * w) / TEX, (y + ((around - r0) / (r1 - r0)) * h) / TEX]
const tileUv = (name: string, tx: number, ty: number): [number, number] => {
  const [ox, oy] = tileOrigin(name)
  const inset = 2 / TILE
  const cx = Math.min(1 - inset, Math.max(inset, tx))
  const cy = Math.min(1 - inset, Math.max(inset, ty))
  return [(ox + cx * TILE) / TEX, (oy + cy * TILE) / TEX]
}

for (let v = 0; v < vertexCount; v++) {
  const code = Math.round(mesh.surfaces[v * 4]!)
  const seed = mesh.surfaces[v * 4 + 1]!
  const length = mesh.surfaces[v * 4 + 2]!
  const share = mesh.surfaces[v * 4 + 3]!
  const fu = mesh.featherUvs[v * 3]!
  const fv = mesh.featherUvs[v * 3 + 1]!
  let uv: [number, number]
  let brightness = 1
  const below = underside[v] === 1
  const card = (name: string) => {
    // Each feather a little lighter or darker, as in the game; vertex colours stay within 0 to 1.
    brightness = 0.74 + seed * 0.26
    const flight = name === 'primary' || name === 'secondary' || name === 'rectrix'
    const covertLike = name === 'lesser' || name === 'median' || name === 'greater'
    return tileUv(below ? (flight ? `${name}Under` : covertLike ? 'covertUnder' : name) : name, fu, (fv + 1) / 2)
  }
  switch (code) {
    case SURFACE.body:
    case SURFACE.wingBase: {
      const r = code === SURFACE.wingBase ? WING_REGION : fu >= HEAD_SPLIT && !trunkOnly[v] ? HEAD_REGION : TRUNK_REGION
      uv = regionPlace(r.x, r.y, r.width, r.height, r.along0, r.along1, r.around0, r.around1, fu, fv)
      break
    }
    case SURFACE.primary: uv = card('primary'); break
    case SURFACE.secondary: uv = card('secondary'); break
    case SURFACE.rectrix: uv = card('rectrix'); break
    case SURFACE.scapular: uv = card('scapular'); break
    case SURFACE.hackle: uv = card('gold'); break
    case SURFACE.alula: uv = card('greater'); break
    case SURFACE.covert: uv = card(share < 0.35 ? 'lesser' : share < 0.7 ? 'median' : 'greater'); break
    case SURFACE.tailCovert: uv = card(share < 0.5 ? 'contour' : 'undertail'); break
    case SURFACE.contour: uv = card(share > 0.5 ? 'gold' : 'contour'); break
    case SURFACE.trouser: {
      const r = seed < 0.45 ? THIGH_REGION : STOCKING_REGION
      uv = length > 0.001 ? card('trouser') : regionPlace(r.x, r.y, r.width, r.height, r.along0, r.along1, r.around0, r.around1, fu, fv)
      break
    }
    case SURFACE.bill: uv = tileUv('bill', share, seed > 0.5 ? 0.75 : 0.25); break
    case SURFACE.cere: uv = tileUv('cere', 0.5, 0.5); break
    case SURFACE.eye: uv = tileUv('eye', fu * 0.5 + 0.5, fv * 0.5 + 0.5); break
    case SURFACE.foot: uv = tileUv('foot', 0.5, 0.5); break
    case SURFACE.talon: uv = tileUv('talon', 0.5, 0.5); break
    default: uv = tileUv('contour', 0.5, 0.5)
  }
  uvs[v * 2] = uv[0]
  uvs[v * 2 + 1] = uv[1]
  colours.set([brightness, brightness, brightness, 1], v * 4)
}

// glTF wants each joint once per vertex, a zero index on unused slots and weights that sum to one.
const skinJoints = new Uint16Array(vertexCount * 4)
const weights = new Float32Array(vertexCount * 4)
for (let v = 0; v < vertexCount; v++) {
  const merged = new Map<number, number>()
  for (let k = 0; k < 4; k++) {
    const w = mesh.skinWeights[v * 4 + k]!
    if (w > 0) merged.set(mesh.skinIndices[v * 4 + k]!, (merged.get(mesh.skinIndices[v * 4 + k]!) ?? 0) + w)
  }
  const slots = [...merged].sort((a, b) => b[1] - a[1]).slice(0, 4)
  if (slots.length === 0) slots.push([0, 1])
  const sum = slots.reduce((s, [, w]) => s + w, 0)
  const quantised = slots.map(([, w]) => Math.fround(w / sum))
  // Put float rounding into the largest weight so the stored four sum to one.
  quantised[0] = Math.fround(1 - quantised.slice(1).reduce((s, w) => s + w, 0))
  slots.forEach(([j], k) => {
    skinJoints[v * 4 + k] = j
    weights[v * 4 + k] = quantised[k]!
  })
}

// --- glTF ----------------------------------------------------------------------

const FLOAT = 5126, USHORT = 5123, UINT = 5125, ARRAY = 34962, ELEMENTS = 34963

/** One glTF binary: every array goes into the single buffer through `accessor` or `view`. */
class Glb {
  private chunks: Buffer[] = []
  private byteLength = 0
  readonly bufferViews: object[] = []
  readonly accessors: object[] = []

  view(data: ArrayBufferView, target?: number): number {
    this.align()
    const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    this.bufferViews.push({ buffer: 0, byteOffset: this.byteLength, byteLength: buf.length, ...(target ? { target } : {}) })
    this.chunks.push(buf)
    this.byteLength += buf.length
    return this.bufferViews.length - 1
  }

  accessor(data: Float32Array | Uint16Array | Uint32Array, type: string, componentType: number, count: number, opts: { target?: number; minMax?: boolean } = {}): number {
    const acc: Record<string, unknown> = { bufferView: this.view(data, opts.target), componentType, count, type }
    if (opts.minMax) {
      const n = data.length / count
      const min = Array<number>(n).fill(Infinity)
      const max = Array<number>(n).fill(-Infinity)
      for (let i = 0; i < count; i++) for (let k = 0; k < n; k++) {
        const x = data[i * n + k]!
        if (x < min[k]!) min[k] = x
        if (x > max[k]!) max[k] = x
      }
      acc.min = min
      acc.max = max
    }
    this.accessors.push(acc)
    return this.accessors.length - 1
  }

  write(file: string, gltf: Record<string, unknown>): number {
    this.align()
    const bin = Buffer.concat(this.chunks)
    let json = Buffer.from(JSON.stringify({ ...gltf, buffers: [{ byteLength: bin.length }], accessors: this.accessors, bufferViews: this.bufferViews }), 'utf8')
    json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)])
    const header = Buffer.alloc(12)
    header.writeUInt32LE(0x46546c67, 0)
    header.writeUInt32LE(2, 4)
    header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8)
    const chunkHead = (length: number, type: number) => {
      const b = Buffer.alloc(8)
      b.writeUInt32LE(length, 0)
      b.writeUInt32LE(type, 4)
      return b
    }
    writeFileSync(file, Buffer.concat([header, chunkHead(json.length, 0x4e4f534a), json, chunkHead(bin.length, 0x004e4942), bin]))
    return bin.length
  }

  private align() {
    const pad = (4 - (this.byteLength % 4)) % 4
    if (pad) {
      this.chunks.push(Buffer.alloc(pad))
      this.byteLength += pad
    }
  }
}

mkdirSync(outDir, { recursive: true })
const texture = png(TEX, TEX, image)
writeFileSync(join(outDir, 'golden-eagle-texture.png'), texture)

const material = { name: 'golden-eagle', doubleSided: true, pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.85 } }
const featherMaterial = { name: 'golden-eagle-feathers', doubleSided: false, pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.85 } }
const textureParts = (glb: Glb) => ({
  materials: [material, featherMaterial],
  textures: [{ source: 0, sampler: 0 }],
  samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }],
  images: [{ bufferView: glb.view(new Uint8Array(texture)), mimeType: 'image/png', name: 'golden-eagle-texture' }],
})
const asset = { version: '2.0', generator: 'Bernina scripts/export-eagle.ts' }

// Rigged: bind-pose mesh, skeleton, fold shape keys, a clip per pose.
{
  const glb = new Glb()
  const attributes = {
    POSITION: glb.accessor(mesh.positions, 'VEC3', FLOAT, vertexCount, { target: ARRAY, minMax: true }),
    NORMAL: glb.accessor(mesh.normals, 'VEC3', FLOAT, vertexCount, { target: ARRAY }),
    TEXCOORD_0: glb.accessor(uvs, 'VEC2', FLOAT, vertexCount, { target: ARRAY }),
    COLOR_0: glb.accessor(colours, 'VEC4', FLOAT, vertexCount, { target: ARRAY }),
    JOINTS_0: glb.accessor(skinJoints, 'VEC4', USHORT, vertexCount, { target: ARRAY }),
    WEIGHTS_0: glb.accessor(weights, 'VEC4', FLOAT, vertexCount, { target: ARRAY }),
  }
  const closed = glb.accessor(new Uint32Array(closedIndices), 'SCALAR', UINT, closedIndices.length, { target: ELEMENTS })
  const cards = glb.accessor(new Uint32Array(cardIndices), 'SCALAR', UINT, cardIndices.length, { target: ELEMENTS })
  const targets = mesh.foldMorphs.map((m, i) => ({
    POSITION: glb.accessor(m, 'VEC3', FLOAT, vertexCount, { target: ARRAY, minMax: true }),
    NORMAL: glb.accessor(mesh.foldNormalMorphs[i]!, 'VEC3', FLOAT, vertexCount, { target: ARRAY }),
  }))

  const jointNodeBase = 1
  const nodes: Record<string, unknown>[] = [{ name: 'GoldenEagle', mesh: 0, skin: 0 }]
  SKELETON.forEach((joint, j) => {
    const t = j === 0 ? joint.head : restOffset(j)
    nodes.push({ name: joint.name, translation: [t[0], t[1], t[2]], children: [] as number[] })
  })
  SKELETON.forEach((joint, j) => {
    if (joint.parent >= 0) (nodes[jointNodeBase + joint.parent]!.children as number[]).push(jointNodeBase + j)
  })
  for (const n of nodes) if (Array.isArray(n.children) && n.children.length === 0) delete n.children

  const inverseBind = new Float32Array(SKELETON.length * 16)
  SKELETON.forEach((joint, j) => inverseBind.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -joint.head[0], -joint.head[1], -joint.head[2], 1], j * 16))

  const time = glb.accessor(new Float32Array([0]), 'SCALAR', FLOAT, 1, { minMax: true })
  const animations = POSE_NAMES.map((name) => {
    const pose = POSES[name]
    const local = solvePose(pose)
    const channels: object[] = []
    const samplers: object[] = []
    SKELETON.forEach((_, j) => {
      samplers.push({ input: time, output: glb.accessor(local.slice(j * 4, j * 4 + 4), 'VEC4', FLOAT, 1), interpolation: 'STEP' })
      channels.push({ sampler: samplers.length - 1, target: { node: jointNodeBase + j, path: 'rotation' } })
    })
    const folds = new Float32Array([foldInfluence(pose.wingL.fold), foldInfluence(pose.wingR.fold), neckFullness(pose)])
    samplers.push({ input: time, output: glb.accessor(folds, 'SCALAR', FLOAT, 3), interpolation: 'STEP' })
    channels.push({ sampler: samplers.length - 1, target: { node: 0, path: 'weights' } })
    return { name, channels, samplers }
  })

  const file = join(outDir, 'golden-eagle-rigged.glb')
  const bytes = glb.write(file, {
    asset,
    scene: 0,
    scenes: [{ name: 'Golden eagle', nodes: [0, jointNodeBase] }],
    nodes,
    meshes: [{ name: 'GoldenEagle', primitives: [{ attributes, indices: closed, material: 0, targets }, { attributes, indices: cards, material: 1, targets }], weights: [0, 0, 0], extras: { targetNames: ['wing fold left', 'wing fold right', 'full neck'] } }],
    skins: [{ name: 'EagleRig', joints: SKELETON.map((_, j) => jointNodeBase + j), skeleton: jointNodeBase, inverseBindMatrices: glb.accessor(inverseBind, 'MAT4', FLOAT, SKELETON.length) }],
    ...textureParts(glb),
    animations,
  })
  console.log(`${file}: ${vertexCount} vertices, ${mesh.indices.length / 3} triangles, ${SKELETON.length} joints, ${animations.length} pose clips, ${(bytes / 1e6).toFixed(1)} MB`)
}

// Static: the perched pose baked into the mesh, no rig.
{
  const pose = POSES.perched
  const world = forwardKinematics(solvePose(pose))
  const folds = [pose.wingL.fold, pose.wingR.fold, neckFullness(pose)]
  const positions = skinMesh(mesh, world, undefined, folds)
  const normals = new Float32Array(vertexCount * 3)
  const influence = [foldInfluence(folds[0]!), foldInfluence(folds[1]!), folds[2]!]
  for (let v = 0; v < vertexCount; v++) {
    let n: Vec3 = [mesh.normals[v * 3]!, mesh.normals[v * 3 + 1]!, mesh.normals[v * 3 + 2]!]
    mesh.foldNormalMorphs.forEach((m, w) => {
      n = [n[0] + m[v * 3]! * influence[w]!, n[1] + m[v * 3 + 1]! * influence[w]!, n[2] + m[v * 3 + 2]! * influence[w]!]
    })
    const out: Vec3 = [0, 0, 0]
    for (let k = 0; k < 4; k++) {
      const w = weights[v * 4 + k]!
      if (w === 0) continue
      const j = skinJoints[v * 4 + k]!
      const r = quatRotate([world.rotations[j * 4]!, world.rotations[j * 4 + 1]!, world.rotations[j * 4 + 2]!, world.rotations[j * 4 + 3]!], n)
      out[0] += r[0] * w
      out[1] += r[1] * w
      out[2] += r[2] * w
    }
    const len = Math.hypot(out[0], out[1], out[2])
    // A few collapsed vertices of hidden folded feathers have no direction; glTF needs unit normals.
    normals.set(len > 1e-6 ? [out[0] / len, out[1] / len, out[2] / len] : [0, 1, 0], v * 3)
  }
  const glb = new Glb()
  const attributes = {
    POSITION: glb.accessor(positions, 'VEC3', FLOAT, vertexCount, { target: ARRAY, minMax: true }),
    NORMAL: glb.accessor(normals, 'VEC3', FLOAT, vertexCount, { target: ARRAY }),
    TEXCOORD_0: glb.accessor(uvs, 'VEC2', FLOAT, vertexCount, { target: ARRAY }),
    COLOR_0: glb.accessor(colours, 'VEC4', FLOAT, vertexCount, { target: ARRAY }),
  }
  const closed = glb.accessor(new Uint32Array(closedIndices), 'SCALAR', UINT, closedIndices.length, { target: ELEMENTS })
  const cards = glb.accessor(new Uint32Array(cardIndices), 'SCALAR', UINT, cardIndices.length, { target: ELEMENTS })
  const file = join(outDir, 'golden-eagle-perched.glb')
  const bytes = glb.write(file, {
    asset,
    scene: 0,
    scenes: [{ name: 'Golden eagle, perched', nodes: [0] }],
    nodes: [{ name: 'GoldenEaglePerched', mesh: 0 }],
    meshes: [{ name: 'GoldenEaglePerched', primitives: [{ attributes, indices: closed, material: 0 }, { attributes, indices: cards, material: 1 }] }],
    ...textureParts(glb),
  })
  console.log(`${file}: perched pose, no rig, ${(bytes / 1e6).toFixed(1)} MB`)
}
