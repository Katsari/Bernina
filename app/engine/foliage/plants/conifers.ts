/**
 * The conifers of the line, built from their real form (sources in
 * `assets/reference/vegetation/SPECIES.md`): each species' branch layout,
 * its foliage drawn as painted masses (`PlantMesh.mass`) over a real trunk:
 *
 * - Norway spruce: whorls of drooping fronds, a narrow dark cone.
 * - European larch: a straight trunk to a narrow point, drooping branches
 *   with soft needle tufts hanging below them, sky between.
 * - Swiss stone pine: a dense egg when young, a broad candelabra of rising
 *   limbs when old, every branch ending in a flat-bottomed needle pad;
 *   some are blown over at the treeline.
 * - Mountain pine: low stems sprawling out and rising at their tips, in the
 *   shrub group (`plants/shrubs.ts` builds it through `mountainPine`).
 *
 * Each builder draws the same layout at two details: `near` with more,
 * smaller masses, a rounder trunk and dead twigs, and the lighter `mid`
 * version with fewer, bigger masses.
 */
import { palette } from '../../palette'
import {
  PATTERN, PlantMesh, SURFACE, add, clamp01, cross, direction, finishShape, length, lerp, linear, random, scale, smooth, sub, tint, unit,
  type MassShape, type Pattern, type PlantShape, type Tone, type Vec,
} from './kit'

export interface Detail {
  near: boolean
}

const UP: Vec = [0, 1, 0]

/** The crown's outline: foliage from `base` to `top` metres, `radius(y)` metres from the axis. */
export interface Envelope {
  base: number
  top: number
  radius(y: number): number
}

/** 0 at the crown's heart to 1 on its sunlit outside; the top is more open than the skirt. */
export function lightIn(env: Envelope, p: Vec): number {
  const r = Math.hypot(p[0], p[2]) / Math.max(env.radius(p[1]), 0.3)
  const t = clamp01((p[1] - env.base) / Math.max(env.top - env.base, 1))
  return clamp01(0.18 + 0.62 * smooth(0.1, 1.05, r) + 0.28 * t)
}

/** The light normal of the crown at `p`: out from the axis, tipped up more toward the top. */
export function crownNormal(env: Envelope, p: Vec, fallback: Vec): Vec {
  const r = Math.hypot(p[0], p[2])
  const out: Vec = r > 0.05 ? [p[0] / r, 0, p[2] / r] : unit([fallback[0], 0, fallback[2]])
  const t = clamp01((p[1] - env.base) / Math.max(env.top - env.base, 1))
  return unit(add(out, [0, 0.25 + 0.95 * t, 0]))
}

/** A point `sway` of the way out along a branch; longer branches swing further. */
function tone(env: Envelope, p: Vec, along: number, branchLength: number): Tone {
  return { sway: clamp01(along * Math.sqrt(branchLength / 4)), light: lightIn(env, p) }
}

function tangents(path: Vec[]): Vec[] {
  return path.map((_, k) => unit(sub(path[Math.min(k + 1, path.length - 1)]!, path[Math.max(k - 1, 0)]!)))
}

export interface SprayStyle {
  colour: Vec
  tip: Vec
  pattern: Pattern
  surface: typeof SURFACE.needles | typeof SURFACE.leaves
  snow: number
}

/**
 * The flat spray along a branch, lying across it in the horizontal and lit
 * as part of the crown: a `lance` is widest a little past its middle and
 * closes to a point; a `fan` widens toward its tip, as a conifer branch
 * does with its branchlets spread, and ends square for the pattern to cut.
 */
/**
 * A rounded cluster of leaves a spray belongs to: its sprays are lit as one
 * ball, bright on its sunny top and outside, deeper underneath, as the leaf
 * masses of a broad crown read from afar.
 */
export interface Clump {
  centre: Vec
  radius: number
}

export function flatSpray(mesh: PlantMesh, env: Envelope, path: Vec[], width: number, style: SprayStyle, branchLength: number, tilt = 0, shape: 'lance' | 'fan' = 'lance', clump?: Clump): void {
  const d = tangents(path)
  const n = path.length - 1
  const widths = path.map((_, k) => {
    const t = k / n
    if (shape === 'fan') return width * (0.3 + 0.7 * smooth(0, 0.85, t))
    return k === n ? 0 : width * (0.45 + 0.55 * Math.sin(Math.PI * Math.min(1, 0.25 + t * 0.9)))
  })
  const sides = d.map((dir) => {
    const flat = unit(cross(dir, UP))
    // A tilt turns the spray about its own axis, so crossed sprays read from any side.
    return tilt === 0 ? flat : unit(add(scale(flat, Math.cos(tilt)), scale(unit(cross(flat, dir)), Math.sin(tilt))))
  })
  const normals = path.map((p, k) => {
    let plane = unit(cross(sides[k]!, d[k]!))
    if (plane[1] < 0) plane = scale(plane, -1)
    const crown = crownNormal(env, p, d[k]!)
    if (!clump) return unit(add(scale(crown, 0.62), scale(plane, 0.38)))
    const ball = unit(add(sub(p, clump.centre), scale(crown, clump.radius * 0.35)))
    return unit(add(add(scale(crown, 0.35), scale(ball, 0.5)), scale(plane, 0.15)))
  })
  const tones = path.map((p, k) => {
    const t = tone(env, p, k / n, branchLength)
    if (!clump) return t
    // Deeper under the clump, and in its middle, than on its outside.
    const under = clamp01(0.5 + (p[1] - clump.centre[1]) / (clump.radius * 2))
    const out = clamp01(length(sub(p, clump.centre)) / clump.radius)
    return { sway: t.sway, light: clamp01(t.light * (0.62 + 0.26 * under + 0.2 * out)) }
  })
  mesh.ribbon(path, widths, sides, normals, style.colour, style.surface, style.pattern, tones, style.snow, style.tip)
}

/**
 * A soft ball of foliage: `sprays` short sprays crossed through `centre`
 * at spread angles and lit as one clump, as needle tufts or leaves gather
 * on a twig. `lean` tips every spray, down for hanging twigs, up for
 * rising shoots.
 */
export function cluster(mesh: PlantMesh, env: Envelope, centre: Vec, size: number, style: SprayStyle, branchLength: number, sprays: number, rand: () => number, lean: Vec = [0, 0, 0]): void {
  const turn = rand() * Math.PI
  const clump: Clump = { centre, radius: size * 0.5 }
  for (let s = 0; s < sprays; s++) {
    const dir = unit(add(direction(turn + (s * Math.PI) / sprays + (rand() - 0.5) * 0.4, (rand() - 0.5) * 0.8), lean))
    const half = scale(dir, size * 0.5)
    flatSpray(mesh, env, [sub(centre, half), centre, add(centre, half)], size * 0.42, style, branchLength, (rand() - 0.5) * 2.4, 'lance', clump)
  }
}

export function buttressRoots(mesh: PlantMesh, radius: number, count: number, colour: Vec, rand: () => number): void {
  const turn = rand() * Math.PI * 2
  for (let k = 0; k < count; k++) {
    const yaw = turn + (k / count) * Math.PI * 2 + (rand() - 0.5) * 0.45
    const reach = radius * (1.85 + rand() * 0.65)
    const topY = 0.55 + rand() * 0.45
    const dirX = Math.cos(yaw)
    const dirZ = Math.sin(yaw)
    const path: Vec[] = [
      [dirX * radius * 0.45, topY, dirZ * radius * 0.45],
      [dirX * radius * 1.15, 0.14, dirZ * radius * 1.15],
      [dirX * reach, -0.65, dirZ * reach],
    ]
    mesh.tube(path, [radius * 0.52, radius * 0.36, radius * 0.18], 4, tint(colour, 0.92), [
      { sway: 0, light: 0.55 },
      { sway: 0, light: 0.48 },
      { sway: 0, light: 0.35 },
    ])
  }
}

function trunk(mesh: PlantMesh, env: Envelope, heightM: number, radius: number, sides: number, rings: number, colour: Vec, wobble: number, rand: () => number, top = heightM, inside: [number, number] = [0.35, 0.75]): void {
  const path: Vec[] = []
  const radii: number[] = []
  const tones: Tone[] = []
  const heights = [-0.5, 0.35, ...Array.from({ length: rings - 1 }, (_, k) => top * ((k + 1) / (rings - 1)))]
  for (const y of heights) {
    const t = clamp01(y / heightM)
    const kink = y > 1 ? (rand() - 0.5) * wobble : 0
    path.push([kink, y, (rand() - 0.5) * (y > 1 ? wobble : 0)])
    const flare = y < 1 ? 1.35 : 1
    radii.push(y >= top - 1e-3 && top >= heightM - 1e-3 ? 0 : radius * flare * Math.pow(1 - t * 0.92, 0.9))
    tones.push({ sway: 0, light: y < env.base ? 0.75 : inside[0] + (inside[1] - inside[0]) * t })
  }
  mesh.tube(path, radii, sides, colour, tones)
}

/** Bare dead twigs on the lower trunk, below the living crown: a forest spruce or larch keeps them for decades. */
function deadTwigs(mesh: PlantMesh, env: Envelope, count: number, radius: number, colour: Vec, rand: () => number): void {
  for (let i = 0; i < count; i++) {
    const y = env.base * (0.35 + rand() * 0.6)
    const yaw = rand() * Math.PI * 2
    const l = 0.4 + rand() * 0.9
    const o: Vec = [Math.cos(yaw) * radius, y, Math.sin(yaw) * radius]
    const tip = add(o, scale(direction(yaw, -0.25 + rand() * 0.3), l))
    mesh.tube([o, tip], [0.025, 0], 3, colour, [{ sway: 0, light: 0.6 }, { sway: 0.2, light: 0.7 }])
  }
}

const GOLDEN = 2.39996

/**
 * A branch from `origin`, `yaw` about the trunk, leaving at `pitch` radians
 * and bending down by `droop` toward its middle, then up by `lift` at the
 * tip, in `segments` straight pieces.
 */
export function branchPath(origin: Vec, yaw: number, lengthM: number, pitch: number, droop: number, lift: number, segments: number): Vec[] {
  const path: Vec[] = [origin]
  let p = origin
  for (let i = 0; i < segments; i++) {
    const t = (i + 0.5) / segments
    const angle = pitch - droop * t + lift * t * t * t
    p = add(p, scale(direction(yaw, angle), lengthM / segments))
    path.push(p)
  }
  return path
}

/** The point `t` (0 to 1) of the way along `path` by length. */
export function along(path: Vec[], t: number): Vec {
  const lengths = [0]
  for (let k = 1; k < path.length; k++) lengths.push(lengths[k - 1]! + length(sub(path[k]!, path[k - 1]!)))
  const d = lengths[lengths.length - 1]! * clamp01(t)
  let k = 1
  while (k < path.length - 1 && lengths[k]! < d) k++
  const span = lengths[k]! - lengths[k - 1]!
  return lerp(path[k - 1]!, path[k]!, span > 0 ? (d - lengths[k - 1]!) / span : 0)
}

/** How a crown's masses are built at one detail, and how far each mass's light turns toward the crown's ball. */
export interface MassStyle extends MassShape {
  bend: number
}

/** A spruce branch as one frond: flat on top, a keel below, closing to a point at its tip. */
export const MASS_FROND: MassStyle = { sides: 3, rings: 2, taper: 0.8, flat: 0, lumps: 0.12, bend: 0.4 }
/** A whole whorl as one sculpted drooping tier round the trunk, for the mid detail. */
export const MASS_SHELF: MassStyle = { sides: 5, rings: 1, taper: 0.45, flat: 0.15, lumps: 0.34, bend: 0.45 }
/** A larch's soft hanging needle tuft, and its coarser mid version. */
export const MASS_TUFT: MassStyle = { sides: 4, rings: 1, taper: 0.3, flat: 0, lumps: 0.25, bend: 0.45 }
export const MASS_TUFT_MID: MassStyle = { sides: 3, rings: 1, taper: 0.4, flat: 0, lumps: 0.2, bend: 0.45 }
/** A pine's needle brush: a rounded pad with a flat underside, and its coarser mid version. */
export const MASS_PAD: MassStyle = { sides: 5, rings: 1, taper: 0, flat: 0.3, lumps: 0.2, bend: 0.4 }
export const MASS_PAD_MID: MassStyle = { sides: 3, rings: 1, taper: 0, flat: 0.3, lumps: 0.15, bend: 0.4 }
/** A leader or a small top: a narrow spike. */
export const MASS_SPIKE: MassStyle = { sides: 4, rings: 1, taper: 0.9, flat: 0, lumps: 0.05, bend: 0.5 }

/**
 * Openness to the sky at a mass vertex: the crown's own depth (`lightIn`),
 * deeper on the mass's underside, so where masses overlap the inner and
 * lower ones read darker.
 */
export function massLight(env: Envelope, p: Vec, out: Vec): number {
  return clamp01(lightIn(env, p) * (0.68 + 0.32 * (0.5 + 0.5 * out[1])))
}

/** One foliage mass in a crown, lit by the crown's ball at its centre. */
export function crownMass(mesh: PlantMesh, env: Envelope, centre: Vec, axis: Vec, half: { along: number; across: number; up: number }, style: MassStyle, colour: Vec, surface: typeof SURFACE.needles | typeof SURFACE.leaves, snow: number, sway: number): void {
  mesh.mass(centre, axis, half, style, crownNormal(env, centre, axis), style.bend, colour, surface, snow, sway, (p, out) => massLight(env, p, out))
}

/**
 * Norway spruce: whorls of branches a year's growth apart that sweep down
 * and turn up at their tips, as in the real tree, each drawn branch
 * carrying a drooping frond, flat on top and pointed at the tip, so the
 * crown reads as stacked dark shelves with sky between them. Near, every
 * whorl is drawn; mid, every third whorl is one lumpy shelf round the
 * trunk.
 */
export function spruce(variant: number, detail: Detail): PlantShape {
  const r = random(0x51a7 + variant * 7919)
  const mesh = new PlantMesh(0x9e37 + variant)
  const H = 17 + r() * 7
  const base = H * (0.03 + r() * 0.1)
  const widest = H * (0.17 + r() * 0.04)
  const env: Envelope = {
    base,
    top: H,
    radius: (y) => {
      const t = (y - base) / (H - base)
      if (t < 0 || t > 1) return 0.3
      return widest * Math.pow(1 - t, 0.92) * (t < 0.08 ? 0.85 + 1.9 * t : 1)
    },
  }
  const needle = linear(palette.spruceNeedle)
  const shoot = lerp(needle, linear(palette.spruceShoot), 0.25)
  // Darker than the bark's own colour: under a dense crown a spruce trunk reads as shade, not as a red stem.
  const bark = tint(linear(palette.spruceBark), 0.62 + r() * 0.14)
  // Detail-only shapes draw from their own random, so both details keep one layout.
  const rd = random(0x77a1 + variant)
  const trunkR = 0.011 * H + 0.03
  trunk(mesh, env, H, trunkR, detail.near ? 7 : 4, detail.near ? 5 : 2, bark, 0.12, random(0x2b + variant), H, [0.08, 0.2])
  if (detail.near) {
    buttressRoots(mesh, trunkR, 4, bark, rd)
    deadTwigs(mesh, env, 5, 0.12, tint(bark, 0.8), rd)
  }
  const sprayStyle: SprayStyle = { colour: needle, tip: shoot, pattern: PATTERN.spruce, surface: SURFACE.needles, snow: 1 }
  const hangStyle: SprayStyle = { colour: tint(needle, 0.92), tip: needle, pattern: PATTERN.hang, surface: SURFACE.needles, snow: 1 }
  const step = 0.72 + r() * 0.16
  const every = detail.near ? 1 : 3
  let yaw0 = r() * Math.PI * 2
  let tier = 0
  for (let y = base; y < H - 0.9; y += step * (0.85 + r() * 0.3), tier++) {
    const t = (y - base) / (H - base)
    const count = t > 0.8 ? 3 : 3 + Math.floor(r() * 2.6)
    yaw0 += GOLDEN
    const drawn = tier % every === 0
    const reach: number[] = []
    for (let b = 0; b < count; b++) {
      const yaw = yaw0 + (b / count) * Math.PI * 2 + (r() - 0.5) * 0.5
      const L = env.radius(y) * (0.8 + r() * 0.35)
      const pitch = -0.5 + t * 1.05 + (r() - 0.5) * 0.2
      const droop = 0.55 * (1 - t)
      const lift = 0.9 * (1 - t)
      const hang = r()
      const value = 0.88 + r() * 0.24
      if (!drawn || L < 0.25) continue
      reach.push(L)
      // Near the top the branches are short enough for the leader's spike and the core to read as them.
      if (!detail.near || L < 0.7) continue
      const origin: Vec = [Math.cos(yaw) * 0.1, y, Math.sin(yaw) * 0.1]
      const path = branchPath(origin, yaw, L * 1.02, pitch, droop, lift, 3)
      const root = along(path, 0.08)
      const tip = path[path.length - 1]!
      const span = length(sub(tip, root))
      // The frond follows the branch from near the trunk to its tip, its middle sagging below the line between them.
      const centre = sub(lerp(root, tip, 0.5), [0, 0.12 * span * (1 - t) + 0.05, 0])
      const thick = (0.26 + L * (0.1 + 0.1 * hang)) * (1 - t * 0.35)
      const sway = clamp01(0.25 + 0.5 * Math.sqrt(L / 4))
      crownMass(mesh, env, centre, sub(tip, root), { along: span * 0.44, across: L * (0.22 + 0.08 * rd()), up: thick * 0.66 }, MASS_FROND, tint(lerp(needle, shoot, 0.25 * t), value * 0.92), SURFACE.needles, 1, sway)
      if (L > 0.95) {
        const sprayTip = lerp(root, tip, 0.97)
        flatSpray(mesh, env, [lerp(root, tip, 0.2), centre, sprayTip], L * 0.5, sprayStyle, L, (rd() - 0.5) * 0.45, 'lance')
        if (L > 1.7 && t < 0.65 && (tier + b) % 2 === 0) {
          flatSpray(mesh, env, [lerp(root, tip, 0.34), sub(centre, [0, 0.24, 0]), sub(sprayTip, [0, 0.16, 0])], L * 0.38, hangStyle, L, 1.35 + (rd() - 0.5) * 0.3, 'lance')
        }
      }
    }
    if (reach.length === 0) continue
    const L = reach.reduce((a, b) => a + b) / reach.length
    if (detail.near) {
      // A dark core of needles round the trunk, so the crown reads as one dense body with the fronds' edges layered over it.
      if (tier % 3 === 0 && L > 0.4) crownMass(mesh, env, [0, y + 0.2, 0], [0, 1, 0], { along: step * 1.7, across: L * 0.55, up: L * 0.55 }, MASS_SHELF, tint(needle, 0.8), SURFACE.needles, 1, 0.15)
      continue
    }
    const thick = Math.min(every * step * 0.82, 0.55 + L * 0.32) * (1 - t * 0.22)
    // Stagger each tier slightly off the trunk with a gentle tilt so mid-LOD spruces read as sculpted boughs, not stacked discs.
    const offset = L * 0.14 * (1 - t * 0.5)
    const centre: Vec = [Math.cos(yaw0) * offset, y - thick * 0.1 - L * 0.08 * (1 - t), Math.sin(yaw0) * offset]
    const axis: Vec = [Math.cos(yaw0) * 0.14, 1, Math.sin(yaw0) * 0.14]
    crownMass(mesh, env, centre, axis, { along: thick, across: L * (0.9 + rd() * 0.14), up: L * (0.9 + rd() * 0.14) }, MASS_SHELF, tint(needle, 0.92 + rd() * 0.14), SURFACE.needles, 1, clamp01(0.25 + 0.5 * Math.sqrt(L / 4)))
  }
  // The leader: a slim spike above the last whorl.
  crownMass(mesh, env, [0, H - 0.8, 0], [0, 1, 0], { along: 0.85, across: 0.3, up: 0.3 }, MASS_SPIKE, needle, SURFACE.needles, 1, 0.5)
  return finishShape(mesh, `spruce-${variant}`, detail.near ? 'sprucenear' : 'spruce', variant)
}

/**
 * European larch: a straight trunk to a narrow point, with long side
 * branches a year or two apart that rise off it and droop toward their
 * tips, their needle tufts hanging below them in soft curtains, so sky
 * shows between the branches. Near, every branch carries two or three
 * hanging tufts on a bare twig; mid, every other whorl one tuft a branch.
 */
export function larch(variant: number, detail: Detail): PlantShape {
  const r = random(0x1a4c + variant * 6151)
  const mesh = new PlantMesh(0x4b1d + variant)
  const H = 17 + r() * 8
  const base = H * (0.14 + r() * 0.1)
  const widest = H * (0.18 + r() * 0.04)
  const bumps = [r(), r(), r()]
  const env: Envelope = {
    base,
    top: H,
    radius: (y) => {
      const t = (y - base) / (H - base)
      if (t < 0 || t > 1) return 0.3
      const uneven = 1 + 0.15 * Math.sin(t * 9 + bumps[0]! * 6) + 0.08 * Math.sin(t * 17 + bumps[1]! * 6)
      return widest * Math.pow(1 - t, 0.85) * (t < 0.12 ? 0.75 + 2 * t : 1) * uneven
    },
  }
  const needle = linear(palette.larchNeedle)
  const shoot = linear(palette.larchShoot)
  const bark = tint(linear(palette.larchBark), 0.88 + r() * 0.2)
  const rd = random(0x61c3 + variant)
  const trunkR = 0.011 * H + 0.03
  trunk(mesh, env, H, trunkR, detail.near ? 7 : 4, detail.near ? 6 : 3, bark, 0.08, random(0x3b + variant), H, [0.12, 0.35])
  if (detail.near) {
    buttressRoots(mesh, trunkR, 4, bark, rd)
    deadTwigs(mesh, env, 6, 0.14, tint(bark, 0.75), rd)
  }
  const larchSpray: SprayStyle = { colour: needle, tip: shoot, pattern: PATTERN.larch, surface: SURFACE.needles, snow: 0 }
  const larchCurtain: SprayStyle = { colour: lerp(needle, shoot, 0.35), tip: shoot, pattern: PATTERN.hang, surface: SURFACE.needles, snow: 0 }
  let yaw0 = r() * Math.PI * 2
  let tier = 0
  for (let y = base; y < H - 1.3; y += 1.0 + r() * 0.6, tier++) {
    const t = (y - base) / (H - base)
    const count = t > 0.7 ? 2 : 2 + (r() < 0.45 ? 1 : 0)
    yaw0 += GOLDEN
    for (let b = 0; b < count; b++) {
      const yaw = yaw0 + (b / count) * Math.PI * 2 + (r() - 0.5) * 0.9
      const L = env.radius(y) * (0.65 + r() * 0.35)
      const pitch = 0.25 + t * 0.5 + (r() - 0.5) * 0.2
      const droop = 0.75 * (1 - t * 0.6)
      if (L < 0.4) continue
      const origin: Vec = [Math.cos(yaw) * 0.12, y, Math.sin(yaw) * 0.12]
      const path = branchPath(origin, yaw, L * 1.1, pitch, droop, 0.15, 3)
      const sway = clamp01(0.3 + 0.5 * Math.sqrt(L / 4))
      const colour = (k: number) => tint(lerp(needle, shoot, 0.2 + 0.3 * rd()), 0.9 + 0.2 * k)
      if (!detail.near) {
        if (tier % 2 !== 0) continue
        const at = sub(along(path, 0.62), [0, 0.35 + L * 0.12, 0])
        crownMass(mesh, env, at, sub(path[path.length - 1]!, path[0]!), { along: L * 0.62, across: L * 0.5, up: 0.6 + L * 0.28 }, MASS_TUFT_MID, colour(0.5), SURFACE.needles, 0, sway)
        continue
      }
      if (L > 1.4) mesh.tube([path[0]!, path[1]!, path[2]!], [0.05 * Math.sqrt(L), 0.028 * Math.sqrt(L), 0.01], 3, bark, [
        { sway: 0, light: lightIn(env, path[0]!) },
        { sway: sway * 0.35, light: lightIn(env, path[1]!) },
        { sway: sway * 0.7, light: lightIn(env, path[2]!) },
      ])
      const tufts = Math.max(2, Math.min(3, Math.round(L / 0.9)))
      for (let k = 0; k < tufts; k++) {
        const f = 0.25 + (0.75 * (k + 0.5)) / tufts
        const size = (2.15 + rd() * 0.55) * (1 - 0.3 * f)
        const at = sub(along(path, f), [(rd() - 0.5) * 0.2, 0.2 + size * 0.26, (rd() - 0.5) * 0.2])
        crownMass(mesh, env, at, sub(along(path, Math.min(1, f + 0.2)), along(path, Math.max(0, f - 0.2))), { along: size * 0.23, across: size * 0.2, up: size * 0.23 }, MASS_TUFT, colour(f), SURFACE.needles, 0, Math.min(1, sway + 0.1 * k))
        cluster(mesh, env, at, size * 0.92, k % 2 === 0 ? larchSpray : larchCurtain, L, 2, rd, [0, -0.35, 0])
      }
    }
  }
  // A soft inner cone of needles, so the crown reads as one airy mass and the trunk only glimpses through it.
  const coreTop = H - 1.2
  const coreParts = detail.near ? 3 : 2
  for (let k = 0; k < coreParts; k++) {
    const y0 = base + ((coreTop - base) * k) / coreParts
    const y1 = base + ((coreTop - base) * (k + 1)) / coreParts
    const w = env.radius((y0 + y1) / 2) * 0.42
    crownMass(mesh, env, [0, (y0 + y1) / 2, 0], [0, 1, 0], { along: (y1 - y0) * 0.6, across: w, up: w }, MASS_TUFT_MID, tint(needle, 0.85), SURFACE.needles, 0, 0.15)
  }
  crownMass(mesh, env, [0, H - 0.8, 0], [0, 1, 0], { along: 0.9, across: 0.35, up: 0.35 }, MASS_SPIKE, needle, SURFACE.needles, 0, 0.5)
  return finishShape(mesh, `larch-${variant}`, detail.near ? 'larchnear' : 'larch', variant)
}

/** Variants whose number is 3 more than a multiple of 4 are wind-bent treeline pines, leaning to +x. */
export function isBentPine(variant: number): boolean {
  return variant % 4 === 3
}

/**
 * Swiss stone pine: a dense, rounded egg when young, a broad candelabra of
 * rising limbs when old, each branch ending in an upturned brush of long
 * needles. Each brush is a flat-bottomed pad, lit on top and dark below,
 * over a dark core round the trunk; mid, every other tier one bigger pad
 * a branch.
 */
export function stonePine(variant: number, detail: Detail): PlantShape {
  const r = random(0x3c9e + variant * 4099)
  const mesh = new PlantMesh(0x7f4a + variant)
  const bent = isBentPine(variant)
  const old = variant % 4 === 2 || (bent && r() < 0.5)
  const H = (old ? 13 : 10) + r() * 6
  const base = old ? H * (0.25 + r() * 0.15) : H * (0.03 + r() * 0.08)
  const widest = H * (old ? 0.3 + r() * 0.06 : 0.22 + r() * 0.05)
  const env: Envelope = {
    base,
    top: H,
    radius: (y) => {
      const t = (y - base) / (H - base)
      if (t < 0 || t > 1) return 0.3
      // Young: a dense egg; old: broad and flat-topped.
      return old ? widest * Math.pow(Math.sin(Math.PI * Math.min(1, 0.2 + t * 0.85)), 0.6) : widest * Math.pow(Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.9)), 0.8)
    },
  }
  if (bent) {
    // Blown downwind: the top leans to +x, and the crown on the windward side is shorn.
    const lean = H * (0.18 + r() * 0.1)
    mesh.bend = (p) => {
      const t = Math.max(0, p[1]) / H
      return [p[0] + lean * t * t + Math.max(0, -p[0]) * 0.35 * t, p[1] * (1 - 0.08 * t), p[2]]
    }
  }
  const needle = linear(palette.stonePineNeedle)
  const shoot = lerp(needle, linear(palette.stonePineShoot), 0.3)
  const bark = tint(linear(palette.stonePineBark), 0.9 + r() * 0.2)
  const radius = 0.018 * H + 0.08
  const rd = random(0x5d27 + variant)
  trunk(mesh, env, H, radius, detail.near ? 7 : 4, detail.near ? 4 : 2, bark, 0.3, random(0x4b + variant), old ? H * 0.72 : H, [0.1, 0.3])
  if (detail.near) buttressRoots(mesh, radius, 5, bark, rd)
  const pineStyle: SprayStyle = { colour: needle, tip: shoot, pattern: PATTERN.pine, surface: SURFACE.needles, snow: 1 }
  // An old pine's trunk splits into rising leaders, each carrying its own brushes.
  const leaders: { from: Vec; to: Vec }[] = []
  if (old) {
    const count = 2 + Math.floor(r() * 2)
    for (let k = 0; k < count; k++) {
      const yaw = (k / count) * Math.PI * 2 + r()
      const from: Vec = [0, H * 0.62, 0]
      const to: Vec = add(from, scale(direction(yaw, 1.05 + r() * 0.25), H * 0.4))
      leaders.push({ from, to })
      mesh.tube(detail.near ? [from, lerp(from, to, 0.5), to] : [from, to], detail.near ? [radius * 0.55, radius * 0.4, 0.04] : [radius * 0.55, 0.05], detail.near ? 5 : 3, bark, [{ sway: 0, light: 0.3 }, { sway: 0.05, light: 0.45 }, { sway: 0.1, light: 0.6 }])
    }
  }
  let tier = 0
  let yaw0 = r() * Math.PI * 2
  for (let y = base; y < H - 0.8; y += 0.8 + r() * 0.45, tier++) {
    const t = (y - base) / (H - base)
    const count = 3 + Math.floor(r() * 2.5)
    yaw0 += GOLDEN
    const drawn = detail.near || tier % 2 === 0
    let reach = 0
    for (let b = 0; b < count; b++) {
      const yaw = yaw0 + (b / count) * Math.PI * 2 + (r() - 0.5) * 0.6
      const L = env.radius(y) * (0.75 + r() * 0.35)
      const pitch = 0.15 + t * 0.45 + (r() - 0.5) * 0.3
      const pick = r()
      if (!drawn || L < 0.3) continue
      reach = Math.max(reach, L)
      // On an old pine the upper limbs leave the leaders, not the trunk.
      const leader = old && y > H * 0.62 ? leaders[b % leaders.length]! : null
      const origin: Vec = leader ? lerp(leader.from, leader.to, clamp01((y - H * 0.62) / (H * 0.38))) : [Math.cos(yaw) * 0.12, y, Math.sin(yaw) * 0.12]
      const path = branchPath(origin, yaw, L, pitch, -0.1, 0.5, 2)
      const sway = clamp01(0.2 + 0.4 * Math.sqrt(L / 4))
      const dir = sub(path[2]!, path[0]!)
      const size = (0.95 + pick * 0.4) * Math.min(1.3, 0.55 + L * 0.3)
      const value = 0.9 + rd() * 0.2
      if (!detail.near) {
        const s = size * 2.3
        crownMass(mesh, env, lerp(path[1]!, path[2]!, 0.5), dir, { along: s * 0.6, across: s * 0.58, up: s * 0.42 }, MASS_PAD_MID, tint(needle, value), SURFACE.needles, 1, sway)
        continue
      }
      if (L > 1.3) mesh.tube([path[0]!, path[1]!, path[2]!], [0.065 * Math.sqrt(L), 0.04 * Math.sqrt(L), 0.015], 3, bark, [
        { sway: 0, light: lightIn(env, path[0]!) },
        { sway: sway * 0.45, light: lightIn(env, path[1]!) },
        { sway: sway * 0.8, light: lightIn(env, path[2]!) },
      ])
      const padA = lerp(path[0]!, path[1]!, 0.8)
      const padB = lerp(path[1]!, path[2]!, 0.75)
      crownMass(mesh, env, padA, dir, { along: size * 0.5, across: size * 0.48, up: size * 0.34 }, MASS_PAD, tint(needle, value * 0.92), SURFACE.needles, 1, sway * 0.7)
      crownMass(mesh, env, padB, dir, { along: size * 0.52, across: size * 0.5, up: size * 0.36 }, MASS_PAD, tint(shoot, value * 0.96), SURFACE.needles, 1, sway)
      cluster(mesh, env, add(padB, [0, size * 0.16, 0]), size * 1.42, pineStyle, L, 2, rd, [0, 0.45, 0])
    }
    // A dark core of needles fills the crown, so it reads dense and the wood stays hidden.
    if (detail.near && tier % 2 === 0 && reach > 0.6 && !(old && y > H * 0.62)) {
      crownMass(mesh, env, [0, y + 0.3, 0], [0, 1, 0], { along: 1.0, across: reach * 0.75, up: reach * 0.75 }, MASS_SHELF, tint(needle, 0.8), SURFACE.needles, 1, 0.15)
    }
  }
  if (!old) crownMass(mesh, env, [0, H - 0.6, 0], [0, 1, 0], { along: 0.7, across: 0.45, up: 0.45 }, MASS_SPIKE, needle, SURFACE.needles, 1, 0.4)
  return finishShape(mesh, `stonepine-${variant}`, detail.near ? 'stonepinenear' : 'stonepine', variant)
}

/**
 * Krummholz mountain pine: stems lying out from the foot and rising at
 * their ends, 1 to 2.5 m high, each carrying dark needle brushes as
 * rounded pads on its upper half; one bush covers a few metres of ground.
 */
export function mountainPine(mesh: PlantMesh, r: () => number, rd: () => number, near: boolean): void {
  const H = 1.3 + r() * 1.1
  const spread = 1.2 + r() * 1.3
  const env: Envelope = { base: 0.1, top: H, radius: (y) => spread * (1 - 0.6 * clamp01(y / H)) }
  const needle = linear(palette.mountainPineNeedle)
  const shoot = lerp(needle, linear(palette.stonePineShoot), 0.3)
  const bark = linear(palette.mountainPineBark)
  const stems = 5 + Math.floor(r() * 3)
  const turn = r() * Math.PI * 2
  for (let s = 0; s < stems; s++) {
    const yaw = turn + (s / stems) * Math.PI * 2 + (r() - 0.5) * 0.5
    const out = spread * (0.5 + r() * 0.5)
    const rise = H * (0.6 + r() * 0.4)
    const foot: Vec = [0, -0.1, 0]
    const knee: Vec = add(foot, add(scale(direction(yaw, 0), out * 0.6), [0, 0.2, 0]))
    const tip: Vec = add(knee, add(scale(direction(yaw, 0), out * 0.4), [0, rise, 0]))
    const path: Vec[] = [foot, knee, lerp(knee, tip, 0.5), tip]
    if (near) mesh.tube(path, [0.07, 0.055, 0.035, 0.01], 4, bark, path.map((_, k) => ({ sway: k / 3, light: 0.3 + 0.2 * k })))
    const size = 0.8 + r() * 0.4
    const brushes = near ? 3 : 2
    for (let k = 0; k < brushes; k++) {
      const f = 0.35 + (0.65 * k) / (brushes - 1)
      const at = lerp(path[1]!, tip, f)
      const s2 = size * (near ? 0.75 : 1.05) * (0.9 + rd() * 0.2)
      mesh.mass(at, sub(tip, knee), { along: s2 * 0.5, across: s2 * 0.5, up: s2 * 0.4 }, near ? MASS_PAD : MASS_PAD_MID, crownNormal(env, at, direction(yaw, 0)), 0.4,
        tint(lerp(needle, shoot, f * 0.6), 0.9 + rd() * 0.2), SURFACE.needles, 1, clamp01(0.4 + 0.5 * f), (p, o) => massLight(env, p, o))
    }
  }
}

