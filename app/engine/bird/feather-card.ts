/**
 * One feather as a shaped, curved and twisted card: a raised shaft, two
 * vanes of their own widths, a rounded, pointed or notched tip, and a bare
 * quill at the root. Outlines are in the geometry, not cut by alpha, so the
 * edges stay steady under the temporal upscaler.
 */
import { hash01, type MeshWriter, type Skin } from './mesh-writer'
import { cross, normalize, type Vec3 } from './vec'

export type FeatherTip = 'round' | 'pointed'

export interface FeatherShape {
  /** Root to tip, metres. */
  length: number
  /** Widest width of both vanes together, metres. */
  width: number
  /** Share of the width in the leading vane; flight feathers keep a narrow leading vane. */
  leadShare: number
  tip: FeatherTip
  /** Share of the length from which the tip starts to narrow. */
  tipStart: number
  /** Share of the length that is bare quill. */
  quill: number
  /** Notch that turns an outer primary into a "finger": 0 none, 1 full; at `notchAt` of the length. */
  notch: number
  notchAt: number
  /** Width left past the notch, as a share of the full width. */
  finger: number
  /** Wear at the tip: each column of the vane ends up to this share of the length short, so the tip reads frayed and uneven instead of cut. 0 or absent for a clean tip. */
  ragged?: number
}

export interface FeatherBend {
  /** Metres the tip sits below the root plane along the feather's up. */
  droop: number
  /** Metres the vane edges sit below the shaft: the feather's cup. */
  cup: number
  /** Turn of the tip about the shaft, radians, + the leading edge up. */
  twist: number
  /** Metres the tip sweeps toward the trailing edge. */
  sweep: number
  /** Leading edge raised over the trailing edge, radians, so overlapping vanes lie apart. */
  lean: number
}

export interface FeatherPlace {
  root: Vec3
  /** Unit direction from root to tip. */
  axis: Vec3
  /** Unit direction the upper face looks toward. */
  up: Vec3
  /** +1 when the leading vane lies toward `cross(axis, up)`, -1 the other way. */
  hand: 1 | -1
  /**
   * Shades the card mostly with this normal instead of its own: small
   * feathers lying on a surface take the surface's normal, so neighbours
   * tilted a little differently do not catch the light as separate shards.
   */
  shadeAs?: Vec3
}

export interface FeatherTag {
  surface: number
  seed: number
  share: number
  skin: Skin
  /** The skin of the point `u` along the card (0 root, 1 tip) at bind `position`, in place of `skin`: a root that rides with the surface over it. */
  skinAt?: (u: number, position: Vec3) => Skin
  /** Share of the point `u` along the card that rides on the wing's covert shell; 0 when absent. */
  foldAt?: (u: number) => number
  /** Drawn only on a folded wing: the card collapses to its root while the wing is open (`BirdMeshData.openAt`). */
  foldedOnly?: boolean
}

/** Across the vanes, trailing edge to leading edge; the shaft is the middle column. */
const COLUMNS_FULL = [-1, -0.62, -0.25, 0, 0.25, 0.62, 1]
const COLUMNS_LOW = [-1, -0.4, 0, 0.4, 1]
const COLUMNS_FAR = [-1, 0, 1]

/** Half-width of a vane at `u` along the feather, as a share of its widest. */
export function vaneProfile(shape: FeatherShape, u: number, leading: boolean): number {
  const base = 0.08 + 0.92 * smooth(shape.quill * 0.6, shape.quill + 0.12, u)
  let tip = 1
  if (u > shape.tipStart) {
    const t = (u - shape.tipStart) / (1 - shape.tipStart)
    tip = shape.tip === 'round' ? Math.sqrt(Math.max(0, 1 - t * t)) : Math.max(0, 1 - t) ** 0.85
  }
  let notch = 1
  if (shape.notch > 0) {
    // The inner vane steps in sharply; the outer one narrows more gently and a little further out.
    const at = leading ? shape.notchAt + 0.05 : shape.notchAt
    const step = smooth(at - (leading ? 0.1 : 0.05), at + 0.03, u)
    notch = 1 - shape.notch * (1 - shape.finger) * step
  }
  return base * tip * notch
}

/** Writes one feather card. `detail` 2 is the near model, 1 the follow distance, 0 far away. */
export function writeFeather(writer: MeshWriter, shape: FeatherShape, bend: FeatherBend, place: FeatherPlace, tag: FeatherTag, detail: 0 | 1 | 2): void {
  // Rows follow the length, so a small covert costs a few triangles and a primary keeps a smooth curve and notch.
  const rows = detail === 2 ? Math.round(Math.min(14, Math.max(4, shape.length / 0.024))) : detail === 1 ? Math.round(Math.min(7, Math.max(3, shape.length / 0.05))) : 3
  const columns = detail === 2 ? (shape.length > 0.2 ? COLUMNS_FULL : COLUMNS_LOW) : detail === 1 ? (shape.length > 0.2 ? COLUMNS_LOW : COLUMNS_FAR) : COLUMNS_FAR
  const side = normalize(cross(place.axis, place.up)).map((c) => c * place.hand) as Vec3
  const up = normalize(cross(side, place.axis)).map((c) => c * place.hand) as Vec3
  const leadWidth = shape.width * shape.leadShare
  const trailWidth = shape.width * (1 - shape.leadShare)
  const shaftRadius = Math.min(0.0028, shape.width * 0.05)
  const first = writer.vertexCount
  writer.grid(rows + 1, columns.length, (r, c) => {
    // Rows bunch toward the tip, where the outline turns.
    const u = 1 - (1 - r / rows) ** 1.35
    const v = columns[c]!
    const lead = v > 0
    const half = vaneProfile(shape, u, lead) * (lead ? leadWidth : trailWidth)
    const shaftHalf = shaftRadius * (1 - 0.7 * u)
    // Every column stays outside the one before it, so no quad collapses at the quill or the tip.
    const across = Math.abs(v) <= 0.06 ? (v / 0.06) * shaftHalf : Math.sign(v) * (shaftHalf + ((Math.abs(v) - 0.06) / 0.94) * Math.max(half - shaftHalf, 0.0008))
    const edge = Math.abs(across) / Math.max(1e-4, lead ? leadWidth : trailWidth)
    let lift = -bend.droop * u * u - bend.cup * edge * edge + bend.lean * across
    if (v === 0) lift += shaftRadius * (1 - 0.8 * u)
    const wear = shape.ragged ? shape.ragged * (v === 0 ? 0.3 : 1) * hash01(c + Math.floor(tag.seed * 997) * 13, 211) * smooth(0.55, 1, u) : 0
    const along = u * shape.length * (1 - wear)
    const sweep = -bend.sweep * u * u
    const turn = bend.twist * u
    const s = across + sweep
    const cos = Math.cos(turn)
    const sin = Math.sin(turn)
    const x = s * cos - lift * sin
    const y = s * sin + lift * cos
    const position: Vec3 = [
      place.root[0] + place.axis[0] * along + side[0] * x + up[0] * y,
      place.root[1] + place.axis[1] * along + side[1] * x + up[1] * y,
      place.root[2] + place.axis[2] * along + side[2] * x + up[2] * y,
    ]
    return {
      position,
      skin: tag.skinAt ? tag.skinAt(u, position) : tag.skin,
      surface: [tag.surface, tag.seed, shape.length, tag.share],
      uv: [u, v, across],
      fold: tag.foldAt ? tag.foldAt(u) : 0,
      openAt: tag.foldedOnly ? place.root : undefined,
    }
  }, { flip: place.hand > 0 })
  // Mostly the surface's normal, with a little of the card's own, so each feather still catches its own light.
  if (place.shadeAs) writer.blendNormals(first, writer.vertexCount, place.shadeAs, 0.75)
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
