/**
 * The street and garden props, each a small model made in the house kit at
 * its real size: window boxes, fence posts and rails, garden and retaining
 * walls, and the furniture of a village (benches, wood stacks, flag poles,
 * washing lines, street lamps, Engadin larch and granite fountains, hiking
 * signposts). Each model is built once and copied, placed and scaled, into
 * the prop cells (`systems/buildings/prop-cells.ts`).
 *
 * Model frame: x along the prop, z across it (+z away from the street or
 * the bench's front, out from a wall), y up from the ground, in metres.
 * Parts drawn pure white take the instance's colour. Span models (rails,
 * lines, walls) run from x -0.5 to 0.5 and are stretched between two points.
 */
import { HouseMesh } from './house-mesh'
import { SURF, type RGB } from './house-kit'
import { LandmarkKit } from './landmark-kit'
import { linearColor } from './layout'
import { palette } from '../palette'

/** Prop models. */
export const PROP = {
  bench: 0,
  windowBox: 1,
  woodStack: 2,
  cloth: 3,
  flagPole: 4,
  fencePost: 5,
  fenceRail: 6,
  washingPost: 7,
  washingLine: 8,
  fountainWood: 9,
  fountainStone: 10,
  lamp: 11,
  signpost: 12,
  gardenWall: 13,
  retainingWall: 14,
} as const

interface ModelSpec {
  /** Width (x), height (y) and depth (z) the model is built at; an instance's size divided by it is its scale. */
  size: readonly [number, number, number]
  build: (k: LandmarkKit) => void
}

const TINT: RGB = [1, 1, 1]

function lin(hex: number, scale = 1): RGB {
  const out = new Float32Array(3)
  linearColor(hex, out, 0, scale)
  return [out[0]!, out[1]!, out[2]!]
}

const LARCH = lin(palette.larchTimber)
const LARCH_DARK = lin(palette.larchTimberDark)
const IRON: RGB = [0.03, 0.035, 0.032]
const GRANITE = lin(palette.graniteRubble)
const DRESSED = lin(palette.stoneFrame)
const WATER: RGB = [0.02, 0.05, 0.05]

function bench(k: LandmarkKit): void {
  for (const x of [-0.7, 0.7]) {
    // Cast iron sides: front leg, back leg leaning back, the seat bearer and an arm.
    k.box(x - 0.03, x + 0.03, 0, 0.42, -0.22, -0.16, IRON, SURF.iron)
    k.kit.quad([x - 0.03, 0, 0.16], [x + 0.03, 0, 0.16], [x + 0.03, 0.85, 0.27], [x - 0.03, 0.85, 0.27], IRON, SURF.iron, [[0, 0], [1, 0], [1, 1], [0, 1]], 0, [0, 0, -1])
    k.kit.quad([x - 0.03, 0, 0.22], [x + 0.03, 0, 0.22], [x + 0.03, 0.85, 0.33], [x - 0.03, 0.85, 0.33], IRON, SURF.iron, [[0, 0], [1, 0], [1, 1], [0, 1]], 0, [0, 0, 1])
    k.box(x - 0.03, x + 0.03, 0.38, 0.42, -0.24, 0.24, IRON, SURF.iron)
    k.box(x - 0.03, x + 0.03, 0.6, 0.64, -0.22, 0.2, IRON, SURF.iron)
  }
  for (const z of [-0.2, -0.07, 0.06, 0.18]) k.box(-0.85, 0.85, 0.42, 0.46, z - 0.055, z + 0.055, LARCH, SURF.wood)
  for (const [y, z] of [[0.55, 0.25], [0.72, 0.28]] as const) k.box(-0.85, 0.85, y, y + 0.1, z - 0.02, z + 0.02, LARCH, SURF.wood)
}

function windowBox(k: LandmarkKit): void {
  k.box(-0.5, 0.5, 0, 0.22, -0.13, 0.13, TINT, SURF.wood)
  // Two iron brackets under it, against the wall.
  for (const x of [-0.35, 0.35]) k.box(x - 0.015, x + 0.015, -0.12, 0, -0.18, 0.1, IRON, SURF.iron)
  const red = lin(palette.geranium)
  // Geranium cushions of different heights, trailing a little over the front.
  for (let i = 0; i < 6; i++) {
    const x = -0.42 + i * 0.168
    const h = 0.22 + 0.12 + ((i * 37) % 5) * 0.035
    k.box(x - 0.1, x + 0.1, 0.2, h, -0.15 - (i % 2) * 0.03, 0.12, red, SURF.flowers)
  }
  k.box(-0.48, 0.48, 0.08, 0.22, -0.17, -0.13, red, SURF.flowers, 't')
}

function woodStack(k: LandmarkKit): void {
  const h = 1.4
  // Logs lie across the stack, so their sawn ends face out and back.
  k.box(-0.5, 0.5, -0.3, 0.06, -0.25, 0.25, lin(palette.rubble), SURF.rubble)
  const ends = lin(palette.logEnd)
  k.kit.poly([[-0.5, 0.06, 0.25], [0.5, 0.06, 0.25], [0.5, h, 0.25], [-0.5, h, 0.25]], [0, 0, 1], ends, SURF.logEnds, [[-0.5, 0.06], [0.5, 0.06], [0.5, h], [-0.5, h]])
  k.kit.poly([[0.5, 0.06, -0.25], [-0.5, 0.06, -0.25], [-0.5, h, -0.25], [0.5, h, -0.25]], [0, 0, -1], ends, SURF.logEnds, [[0.5, 0.06], [-0.5, 0.06], [-0.5, h], [0.5, h]])
  k.box(-0.5, 0.5, 0.06, h, -0.25, 0.25, LARCH, SURF.logs, 'zZb')
  // A cover of two boards, falling outward.
  k.kit.quad([-0.56, h + 0.12, -0.3], [0.56, h + 0.12, -0.3], [0.56, h, 0.36], [-0.56, h, 0.36], lin(palette.larchTimber, 0.8), SURF.boards, [[0, 0], [1.12, 0], [1.12, 0.67], [0, 0.67]], 0, [0, 1, 0])
  k.kit.quad([-0.56, h + 0.09, -0.3], [0.56, h + 0.09, -0.3], [0.56, h - 0.03, 0.36], [-0.56, h - 0.03, 0.36], LARCH_DARK, SURF.wood, [[0, 0], [1.12, 0], [1.12, 0.67], [0, 0.67]], 0, [0, -1, 0])
}

function cloth(k: LandmarkKit): void {
  // A sheet on the line, hanging in a soft fold.
  const pts: [number, number][] = [[-0.5, 0], [-0.25, 0.012], [0, -0.01], [0.25, 0.012], [0.5, 0]]
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x0, z0] = pts[i]!
    const [x1, z1] = pts[i + 1]!
    k.kit.quad([x0, 0, z0], [x1, 0, z1], [x1, 1, z1 * 0.4], [x0, 1, z0 * 0.4], TINT, SURF.sash, [[x0, 0], [x1, 0], [x1, 1], [x0, 1]], 0, [z0 - z1, 0, x1 - x0])
    k.kit.quad([x0, 0, z0], [x1, 0, z1], [x1, 1, z1 * 0.4], [x0, 1, z0 * 0.4], TINT, SURF.sash, [[x0, 0], [x1, 0], [x1, 1], [x0, 1]], 0, [z1 - z0, 0, x0 - x1])
  }
}

function flagPole(k: LandmarkKit): void {
  const white = lin(palette.wallWhite)
  k.lathe(0, 0, [[0.06, 0], [0.05, 0.05], [0.04, 0.985], [0.05, 0.99], [0.05, 1], [0, 1]], 8, white, SURF.sash)
}

function fencePost(k: LandmarkKit): void {
  // A split larch post, its top cut to a point to shed water.
  k.lathe(0, 0, [[0.05, 0], [0.05, 1.22], [0.012, 1.3], [0, 1.3]], 6, LARCH_DARK, SURF.wood)
}

function fenceRail(k: LandmarkKit): void {
  for (const y of [0.55, 1.0]) {
    // Half-round rails, flat side down, a little proud of the post line.
    const z = -0.06
    const r = 0.055
    const steps = 4
    for (let i = 0; i < steps; i++) {
      const a0 = (i / steps) * Math.PI
      const a1 = ((i + 1) / steps) * Math.PI
      const p = (x: number, a: number): [number, number, number] => [x, y + Math.sin(a) * r * 0.8, z + Math.cos(a) * r]
      k.kit.quad(p(-0.5, a0), p(0.5, a0), p(0.5, a1), p(-0.5, a1), LARCH, SURF.wood, [[0, a0 * r], [1, a0 * r], [1, a1 * r], [0, a1 * r]], 0, [0, Math.sin((a0 + a1) / 2), Math.cos((a0 + a1) / 2)])
    }
    k.kit.quad([-0.5, y, z - r], [0.5, y, z - r], [0.5, y, z + r], [-0.5, y, z + r], LARCH_DARK, SURF.wood, [[0, 0], [1, 0], [1, 0.1], [0, 0.1]], 0, [0, -1, 0])
  }
}

function washingPost(k: LandmarkKit): void {
  k.box(-0.035, 0.035, 0, 2.1, -0.035, 0.035, LARCH_DARK, SURF.wood, 'b')
  k.box(-0.025, 0.025, 1.9, 1.96, -0.35, 0.35, LARCH_DARK, SURF.wood)
}

function washingLine(k: LandmarkKit): void {
  k.box(-0.5, 0.5, -0.006, 0.006, -0.006, 0.006, lin(palette.wallPaleGrey), SURF.sash, 'x X')
}

function fountainWood(k: LandmarkKit): void {
  // A trough hewn from one larch trunk on two sleepers, fed by a spout on a post.
  const [x0, x1, z0, z1] = [-1.5, 1.5, -0.36, 0.36]
  const top = 0.72
  const wall = 0.1
  const wood = lin(0x7a5236)
  for (const x of [-1.05, 1.05]) k.box(x - 0.16, x + 0.16, -0.3, 0.14, z0 - 0.06, z1 + 0.06, lin(palette.rubbleDark), SURF.rubble)
  k.box(x0, x1, 0.14, 0.26, z0, z1, wood, SURF.logs)
  k.box(x0, x1, 0.26, top, z1 - wall, z1, wood, SURF.logs)
  k.box(x0, x1, 0.26, top, z0, z0 + wall, wood, SURF.logs)
  k.box(x0, x0 + wall, 0.26, top, z0 + wall, z1 - wall, wood, SURF.logs)
  k.box(x1 - wall, x1, 0.26, top, z0 + wall, z1 - wall, wood, SURF.logs)
  k.kit.poly([[x0 + wall, 0.62, z0 + wall], [x1 - wall, 0.62, z0 + wall], [x1 - wall, 0.62, z1 - wall], [x0 + wall, 0.62, z1 - wall]], [0, 1, 0], WATER, SURF.glass, [[0, 0], [2.8, 0], [2.8, 0.5], [0, 0.5]])
  // The post at the uphill end, with its iron pipe and a little roof.
  k.box(x0 - 0.3, x0 - 0.06, -0.3, 1.55, -0.12, 0.12, wood, SURF.logs)
  k.kit.quad([x0 - 0.36, 1.66, -0.2], [x0, 1.55, -0.2], [x0, 1.55, 0.2], [x0 - 0.36, 1.66, 0.2], LARCH_DARK, SURF.boards, [[0, 0], [0.4, 0], [0.4, 0.4], [0, 0.4]], 0, [0.3, 1, 0])
  k.box(x0 - 0.06, x0 + 0.42, 1.08, 1.12, -0.02, 0.02, IRON, SURF.iron)
  k.box(x0 + 0.38, x0 + 0.42, 0.98, 1.08, -0.02, 0.02, IRON, SURF.iron)
  // The falling water, a thin pale string.
  k.box(x0 + 0.385, x0 + 0.415, 0.62, 0.98, -0.012, 0.012, [0.55, 0.62, 0.62], SURF.glass)
}

function fountainStone(k: LandmarkKit): void {
  // An octagonal granite basin with a column in the middle and two spouts.
  const r = 1.35
  const inner = r - 0.18
  const top = 0.78
  k.prism(k.ring(0, 0, r + 0.08, 8), -0.3, 0.12, lin(palette.graniteRubble, 0.8), SURF.dressed)
  k.prism(k.ring(0, 0, r, 8), 0.12, top, GRANITE, SURF.dressed, false)
  k.prism(k.ring(0, 0, inner, 8).reverse(), 0.3, top, lin(palette.graniteRubble, 0.75), SURF.dressed, false)
  // The rim between the outer and inner faces.
  const outer = k.ring(0, 0, r + 0.04, 8)
  const ring = k.ring(0, 0, inner, 8)
  for (let i = 0; i < 8; i++) {
    const j = (i + 1) % 8
    k.kit.quad([outer[i]![0], top, outer[i]![1]], [outer[j]![0], top, outer[j]![1]], [ring[j]![0], top, ring[j]![1]], [ring[i]![0], top, ring[i]![1]], DRESSED, SURF.dressed, [[outer[i]![0], outer[i]![1]], [outer[j]![0], outer[j]![1]], [ring[j]![0], ring[j]![1]], [ring[i]![0], ring[i]![1]]], 0, [0, 1, 0])
  }
  k.kit.poly(k.ring(0, 0, inner, 8).map(([x, z]) => [x, 0.64, z] as [number, number, number]), [0, 1, 0], WATER, SURF.glass, k.ring(0, 0, inner, 8))
  k.prism(k.ring(0, 0, 0.24, 8), 0.3, 1.7, GRANITE, SURF.dressed, false)
  k.lathe(0, 0, [[0.34, 1.7], [0.34, 1.82], [0.22, 1.9], [0.2, 2.05], [0.12, 2.18], [0, 2.22]], 8, DRESSED, SURF.dressed)
  for (const s of [-1, 1]) {
    k.box(s * 0.22, s * 0.62, 1.32, 1.36, -0.02, 0.02, IRON, SURF.iron)
    k.box(s * 0.62 - 0.02, s * 0.62 + 0.02, 0.64, 1.32, -0.012, 0.012, [0.55, 0.62, 0.62], SURF.glass)
  }
}

function lamp(k: LandmarkKit): void {
  // A dark green iron post with a four-sided lantern, as in the Engadin villages.
  const green: RGB = [0.02, 0.045, 0.03]
  k.box(-0.13, 0.13, -0.2, 0.3, -0.13, 0.13, lin(palette.graniteRubble, 0.85), SURF.dressed)
  k.lathe(0, 0, [[0.09, 0.3], [0.07, 0.6], [0.045, 0.7], [0.04, 3.3], [0.07, 3.38], [0.07, 3.44], [0, 3.44]], 8, green, SURF.iron)
  const glass = lin(palette.litWindow, 0.5)
  const sq = (r: number, y: number) => [[-r, y, -r], [r, y, -r], [r, y, r], [-r, y, r]] as [number, number, number][]
  const low = sq(0.1, 3.46)
  const high = sq(0.17, 3.86)
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4
    const n: [number, number, number] = [(low[i]![0] + low[j]![0]) / 2, 0.12, (low[i]![2] + low[j]![2]) / 2]
    k.kit.quad(low[i]!, low[j]!, high[j]!, high[i]!, glass, SURF.lamp, [[0, 0], [1, 0], [1, 1], [0, 1]], 0, n)
    k.box(high[i]![0] - 0.012, high[i]![0] + 0.012, 3.46, 3.88, high[i]![2] - 0.012, high[i]![2] + 0.012, green, SURF.iron)
  }
  k.box(-0.11, 0.11, 3.42, 3.47, -0.11, 0.11, green, SURF.iron)
  k.lathe(0, 0, [[0.24, 3.88], [0.24, 3.92], [0.04, 4.1], [0.025, 4.22], [0, 4.25]], 4, green, SURF.iron)
}

function signpost(k: LandmarkKit): void {
  // A galvanised post with yellow hiking arrows, the place name on a white plate at the top.
  const steel = lin(0x9aa0a3)
  const yellow = lin(0xf0c419)
  k.lathe(0, 0, [[0.04, -0.3], [0.04, 2.6], [0, 2.6]], 6, steel, SURF.iron)
  k.box(-0.3, 0.3, 2.42, 2.58, -0.06, -0.04, lin(palette.wallWhite), SURF.sash)
  const arrow = (y: number, turn: number) => {
    const c = Math.cos(turn)
    const s = Math.sin(turn)
    const p = (x: number, yy: number, z: number): [number, number, number] => [c * x - s * z, yy, s * x + c * z]
    for (const z of [0.045, 0.065]) {
      const pts = [p(0.04, y, z), p(0.62, y, z), p(0.72, y + 0.075, z), p(0.62, y + 0.15, z), p(0.04, y + 0.15, z)]
      k.kit.poly(pts, p(0, 0, z > 0.05 ? 1 : -1), yellow, SURF.sash, pts.map((q) => [q[0], q[1]] as [number, number]))
    }
    for (const yy of [y + 0.05, y + 0.1]) k.kit.poly([p(0.1, yy - 0.012, 0.067), p(0.5, yy - 0.012, 0.067), p(0.5, yy + 0.012, 0.067), p(0.1, yy + 0.012, 0.067)], p(0, 0, 1), [0.02, 0.02, 0.02], SURF.sash, [[0, 0], [0.4, 0], [0.4, 0.02], [0, 0.02]])
  }
  arrow(2.18, 0)
  arrow(2.0, Math.PI)
  arrow(1.82, 0.5)
}

/** The street walls' height over their base and thickness, metres; their stones sink `WALL_SINK` into the ground and gneiss coping slabs top them. */
export const STREET_WALLS: Readonly<Record<number, { height: number; thickness: number }>> = {
  [PROP.gardenWall]: { height: 0.85, thickness: 0.45 },
  [PROP.retainingWall]: { height: 1.5, thickness: 0.6 },
}
export const WALL_SINK = 0.6
export const WALL_COPING = 0.08

function wall(k: LandmarkKit, height: number, thickness: number): void {
  // Dry stone between the two points, sunk into the ground, under gneiss coping slabs.
  const t = thickness / 2
  const stone = lin(palette.rubble, 0.95)
  k.kit.box(-0.5, 0.5, -WALL_SINK, height, -t, t, stone, SURF.rubble, 'bxX', 0)
  k.kit.box(-0.5, 0.5, height, height + WALL_COPING, -t - 0.04, t + 0.04, lin(palette.rubbleDark, 1.1), SURF.slab, 'xX', 0)
}

const MODELS: Record<number, ModelSpec> = {
  [PROP.bench]: { size: [1.7, 0.9, 0.6], build: bench },
  [PROP.windowBox]: { size: [1, 0.58, 0.36], build: windowBox },
  [PROP.woodStack]: { size: [1, 1.4, 0.5], build: woodStack },
  [PROP.cloth]: { size: [1, 1, 0.02], build: cloth },
  [PROP.flagPole]: { size: [0.1, 1, 0.1], build: flagPole },
  [PROP.fencePost]: { size: [0.1, 1.3, 0.1], build: fencePost },
  [PROP.fenceRail]: { size: [1, 1, 1], build: fenceRail },
  [PROP.washingPost]: { size: [0.07, 2.1, 0.07], build: washingPost },
  [PROP.washingLine]: { size: [1, 1, 1], build: washingLine },
  [PROP.fountainWood]: { size: [3.3, 1.7, 0.85], build: fountainWood },
  [PROP.fountainStone]: { size: [2.9, 2.2, 2.9], build: fountainStone },
  [PROP.lamp]: { size: [0.5, 4.25, 0.5], build: lamp },
  [PROP.signpost]: { size: [1.5, 2.6, 1.5], build: signpost },
  [PROP.gardenWall]: { size: [1, 1, 1], build: (k) => wall(k, STREET_WALLS[PROP.gardenWall]!.height, STREET_WALLS[PROP.gardenWall]!.thickness) },
  [PROP.retainingWall]: { size: [1, 1, 1], build: (k) => wall(k, STREET_WALLS[PROP.retainingWall]!.height, STREET_WALLS[PROP.retainingWall]!.thickness) },
}

/** Width, height and depth a model is built at, metres. */
export function propSize(model: number): readonly [number, number, number] {
  return MODELS[model]!.size
}

/** One model built at its own size, origin on the ground. */
export function buildPropModel(model: number): HouseMesh {
  const mesh = new HouseMesh(0, 0, 0, 512)
  mesh.setHouse({ x: 0, z: 0, eaves: 50, plinth: 0, seed: 0 })
  MODELS[model]!.build(new LandmarkKit(mesh, 0, 0, 0, 0))
  return mesh
}
