/**
 * The shrubs above the forest and in its gaps (sources in
 * `assets/reference/vegetation/SPECIES.md`):
 *
 * - Green alder: thickets of many stems pressed downhill by snow, arching
 *   out and up to 1.5 to 3 m, under a dense mass of broad bright leaves.
 * - Mountain pine: see `conifers.ts`.
 * - Juniper: low prickly mats, 0.3 to 0.6 m high, blue-grey green.
 * - Alpine rose: dense dark evergreen domes, 0.5 to 1 m, pink-red
 *   flower clusters on top in early summer.
 * - Dwarf willow: small upright shrubs of thin stems and small silvery
 *   grey-green leaves, by streams and in damp hollows.
 */
import { palette } from '../../palette'
import { cluster, mountainPine, flatSpray, lightIn, type Envelope, type SprayStyle } from './conifers'
import { PATTERN, PlantMesh, SURFACE, add, clamp01, cross, direction, finishShape, lerp, linear, random, scale, sub, tint, unit, type PlantShape, type Vec } from './kit'

/** `variant % 5` picks the kind. */
export const SHRUB_KINDS = ['alder', 'mountainpine', 'juniper', 'alpinerose', 'willow'] as const
export type ShrubKind = (typeof SHRUB_KINDS)[number]
export const SHRUB_VARIANTS = 20

export function shrubKind(variant: number): ShrubKind {
  return SHRUB_KINDS[variant % SHRUB_KINDS.length]!
}

/**
 * Stems from the foot, fanned about `yaw`, each arching out `out` metres and
 * up to `rise`, with sprays along their upper part.
 */
function stems(mesh: PlantMesh, env: Envelope, r: () => number, count: number, out: number, rise: number, fan: number, radius: number, bark: Vec, near: boolean): Vec[][] {
  const paths: Vec[][] = []
  const turn = r() * Math.PI * 2
  for (let s = 0; s < count; s++) {
    const yaw = turn + (fan >= Math.PI * 2 - 1e-3 ? (s / count) * fan : (s / Math.max(count - 1, 1) - 0.5) * fan) + (r() - 0.5) * 0.4
    const o = out * (0.6 + r() * 0.5)
    const h = rise * (0.7 + r() * 0.35)
    const foot: Vec = [0, -0.05, 0]
    const knee: Vec = add(foot, add(scale(direction(yaw, 0), o * 0.45), [0, h * 0.35, 0]))
    const tip: Vec = add(knee, add(scale(direction(yaw, 0), o * 0.55), [0, h * 0.65, 0]))
    const path: Vec[] = [foot, knee, lerp(knee, tip, 0.55), tip]
    // The wood stops inside the leaves; a bare rod past them reads as a stick, not a twig.
    if (near) mesh.tube(path.slice(0, 3), [radius, radius * 0.7, 0.004], 3, bark, path.slice(0, 3).map((p, k) => ({ sway: k / 3, light: lightIn(env, p) })))
    paths.push(path)
  }
  return paths
}

/** Sprays over a dome: `count` of them spread by the golden angle over the upper part of an ellipsoid. */
function dome(mesh: PlantMesh, env: Envelope, r: () => number, centre: Vec, rx: number, ry: number, count: number, size: number, style: SprayStyle): void {
  for (let k = 0; k < count; k++) {
    const y = 1 - ((k + 0.5) / count) * 1.25
    const around = Math.sqrt(Math.max(0, 1 - Math.min(1, y * y)))
    const yaw = k * 2.39996 + r() * 0.4
    const p: Vec = add(centre, [Math.cos(yaw) * around * rx, y * ry, Math.sin(yaw) * around * rx])
    const out = unit([Math.cos(yaw) * around, Math.max(y, -0.2) + 0.3, Math.sin(yaw) * around])
    const tangent = unit(add(direction(yaw + Math.PI / 2 + (r() - 0.5), 0), scale(out, 0.2)))
    const s = size * (0.8 + r() * 0.4)
    const path: Vec[] = [sub(p, scale(tangent, s * 0.5)), p, add(p, scale(tangent, s * 0.5))]
    flatSpray(mesh, env, path, s * 0.5, style, rx, (r() - 0.5) * 1.2, 'lance', { centre, radius: Math.max(rx, ry) })
  }
}

function alder(mesh: PlantMesh, r: () => number, rd: () => number, near: boolean): void {
  const H = 1.55 + r() * 1.25
  const spread = H * (0.6 + r() * 0.3)
  const env: Envelope = { base: H * 0.3, top: H, radius: (y) => spread * Math.sqrt(Math.max(0.05, 1 - Math.pow((y - H * 0.6) / (H * 0.5), 2))) }
  const leaf: SprayStyle = { colour: linear(palette.alderLeaf), tip: tint(linear(palette.alderLeaf), 1.15), pattern: PATTERN.clump, surface: SURFACE.leaves, snow: 0 }
  // Snow presses the stems one way, downhill; the placement turns the bush.
  const paths = stems(mesh, env, r, 7 + Math.floor(r() * 4), spread, H, 1.8, 0.035, tint(linear(palette.larchBark), 0.8), near)
  // Broad leaves hang in clumps along the upper part of each stem, thickest toward its end.
  for (const path of paths) {
    const clumps = near ? 4 : 1
    for (let k = 0; k < clumps; k++) {
      const at = lerp(path[1]!, path[3]!, clumps === 1 ? 0.7 : 0.2 + (0.85 * k) / (clumps - 1))
      const size = (near ? 0.75 : 1.2) * (0.8 + rd() * 0.4)
      cluster(mesh, env, at, size, leaf, 1.5, 2, rd, [0, 0.1, 0])
    }
  }
  // Clumps over the top close the thicket into one mass of leaves.
  const top = near ? 8 : 4
  for (let k = 0; k < top; k++) {
    const yaw = k * 2.39996 + rd() * 0.5
    const out = spread * (0.2 + 0.45 * rd())
    cluster(mesh, env, [Math.cos(yaw) * out, H * (0.72 + 0.2 * rd()), Math.sin(yaw) * out], near ? 0.85 : 1.3, leaf, 1.5, 2, rd, [0, 0.2, 0])
  }
}

function juniper(mesh: PlantMesh, r: () => number, rd: () => number, near: boolean): void {
  const H = 0.25 + r() * 0.25
  const spread = 0.8 + r() * 0.9
  const env: Envelope = { base: 0, top: H, radius: () => spread }
  const needles: SprayStyle = { colour: linear(palette.juniperNeedle), tip: tint(linear(palette.juniperNeedle), 1.12), pattern: PATTERN.juniper, surface: SURFACE.needles, snow: 1 }
  const count = 7 + Math.floor(r() * 4)
  const turn = r() * Math.PI * 2
  for (let s = 0; s < count; s++) {
    const yaw = turn + (s / count) * Math.PI * 2 + (r() - 0.5) * 0.5
    const L = spread * (0.7 + r() * 0.4)
    const rise = H * (0.5 + r() * 0.6)
    const path: Vec[] = [[0, 0.05, 0], add(scale(direction(yaw, 0), L * 0.5), [0, rise, 0]), add(scale(direction(yaw, 0), L), [0, rise * 0.5, 0])]
    const mat = { centre: [0, 0, 0] as Vec, radius: spread }
    flatSpray(mesh, env, path, L * (near ? 0.42 : 0.6), needles, L, (r() - 0.5) * 0.5, 'lance', mat)
    if (near) flatSpray(mesh, env, path, L * 0.3, needles, L, (rd() < 0.5 ? -1 : 1) * 0.3, 'lance', mat)
  }
  dome(mesh, env, rd, [0, H * 0.6, 0], spread * 0.45, H * 0.5, near ? 6 : 2, spread * 0.6, needles)
}

function alpineRose(mesh: PlantMesh, r: () => number, rd: () => number, near: boolean): void {
  const H = 0.45 + r() * 0.5
  const spread = H * (1.1 + r() * 0.6)
  const env: Envelope = { base: 0, top: H, radius: (y) => spread * Math.sqrt(Math.max(0.1, 1 - Math.pow(y / H, 2))) }
  const leaf: SprayStyle = { colour: linear(palette.alpineRoseLeaf), tip: tint(linear(palette.alpineRoseLeaf), 1.2), pattern: PATTERN.rose, surface: SURFACE.leaves, snow: 1 }
  // Short stems inside a dense dome of leaf rosettes: the shrub reads as one dark, rounded cushion.
  stems(mesh, env, r, 6, spread * 0.5, H * 0.55, Math.PI * 2, 0.02, linear(palette.bark), near)
  dome(mesh, env, rd, [0, H * 0.35, 0], spread * 0.85, H * 0.65, near ? 30 : 10, near ? 0.55 : 0.7, leaf)
  // Flower clusters crown the dome in June and July; the shader hides them out of season.
  const flower = linear(palette.alpineRoseFlower)
  const clusters = near ? 9 + Math.floor(rd() * 6) : 5
  for (let k = 0; k < clusters; k++) {
    const yaw = k * 2.39996 + rd() * 0.5
    const up = 0.45 + rd() * 0.5
    const around = Math.sqrt(1 - up * up)
    const p: Vec = [Math.cos(yaw) * around * spread * 0.8, H * (0.35 + up * 0.7), Math.sin(yaw) * around * spread * 0.8]
    const n = unit([Math.cos(yaw) * around, up + 0.4, Math.sin(yaw) * around])
    const size = (near ? 0.07 : 0.11) * (0.8 + rd() * 0.4)
    const right = unit([-Math.sin(yaw), 0, Math.cos(yaw)])
    mesh.card(p, scale(right, size), scale(unit(cross(n, right)), size), n, tint(flower, 0.9 + rd() * 0.2), SURFACE.petals, PATTERN.umbel, { sway: 0.6, light: clamp01(0.6 + up * 0.4) })
  }
}

function willow(mesh: PlantMesh, r: () => number, rd: () => number, near: boolean): void {
  const H = 0.6 + r() * 0.7
  const spread = H * (0.55 + r() * 0.3)
  const env: Envelope = { base: H * 0.2, top: H, radius: (y) => spread * Math.sqrt(Math.max(0.1, 1 - Math.pow((y - H * 0.55) / (H * 0.55), 2))) }
  const leaf: SprayStyle = { colour: linear(palette.willowLeaf), tip: tint(linear(palette.willowLeaf), 1.12), pattern: PATTERN.willow, surface: SURFACE.leaves, snow: 0 }
  const paths = stems(mesh, env, r, 8 + Math.floor(r() * 4), spread, H, Math.PI * 2, 0.012, linear(palette.larchBark), near)
  for (const path of paths) {
    const dir = unit(sub(path[3]!, path[1]!))
    const size = (near ? 0.45 : 0.58) * (0.8 + rd() * 0.4)
    const spray: Vec[] = [lerp(path[1]!, path[3]!, 0.3), lerp(path[1]!, path[3]!, 0.65), add(path[3]!, scale(dir, 0.05))]
    const ball = { centre: [0, H * 0.6, 0] as Vec, radius: spread }
    flatSpray(mesh, env, spray, size * 0.45, leaf, 1, (rd() - 0.5) * 1.4, 'lance', ball)
    if (near) flatSpray(mesh, env, spray, size * 0.35, leaf, 1, 1.3 + rd() * 0.4, 'lance', ball)
  }
  dome(mesh, env, rd, [0, H * 0.7, 0], spread * 0.6, H * 0.3, near ? 5 : 2, near ? 0.5 : 0.62, leaf)
}

const BUILDERS: Record<ShrubKind, (mesh: PlantMesh, r: () => number, rd: () => number, near: boolean) => void> = {
  alder,
  mountainpine: mountainPine,
  juniper,
  alpinerose: alpineRose,
  willow,
}

export function shrub(variant: number, near: boolean): PlantShape {
  const kind = shrubKind(variant)
  const mesh = new PlantMesh(0x6e1f + variant)
  BUILDERS[kind](mesh, random(0x13c7 + variant * 3571), random(0x2d71 + variant * 811), near)
  return finishShape(mesh, `${kind}-${variant}`, near ? 'shrubnear' : 'shrub', variant)
}
