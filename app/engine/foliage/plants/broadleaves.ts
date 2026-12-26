/**
 * The broadleaves of lower Val Poschiavo toward Tirano: sweet chestnut,
 * birch, ash, hazel and walnut. A trunk forks into rising limbs, and
 * clumps of leaf masses fill the crown, each a soft pad with a flat
 * underside tied to its limb by a twig, as a painter builds a crown from
 * smaller masses: lit on top, dark below and inside.
 */
import { palette } from '../../palette'
import { buttressRoots, cluster, crownMass, lightIn, type Envelope, type MassStyle, type SprayStyle } from './conifers'
import { PATTERN, PlantMesh, SURFACE, add, clamp01, direction, finishShape, length, lerp, linear, random, scale, sub, tint, unit, type PlantShape, type Vec } from './kit'
import type { Detail } from './conifers'

/** `variant % 5` picks the kind. */
export const BROADLEAF_KINDS = ['chestnut', 'birch', 'ash', 'hazel', 'walnut'] as const
export type BroadleafKind = (typeof BROADLEAF_KINDS)[number]
export const BROADLEAF_VARIANTS = 15

export function broadleafKind(variant: number): BroadleafKind {
  return BROADLEAF_KINDS[variant % BROADLEAF_KINDS.length]!
}

interface Form {
  height: [number, number]
  /** Crown half-width over height. */
  width: number
  /** Fork height over height; 1 for a birch's leader that runs to the top. */
  fork: number
  limbs: [number, number]
  /** Trunk radius over height. */
  girth: number
  stems: number
  leaf: number
  bark: number
  /** Leaf mass size, metres across, near and mid. */
  mass: [number, number]
}

const FORMS: Record<BroadleafKind, Form> = {
  chestnut: { height: [12, 17], width: 0.46, fork: 0.28, limbs: [4, 5], girth: 0.03, stems: 1, leaf: palette.chestnut, bark: palette.bark, mass: [2.4, 3.6] },
  birch: { height: [12, 17], width: 0.2, fork: 1, limbs: [6, 7], girth: 0.014, stems: 1, leaf: palette.birch, bark: palette.birchBark, mass: [1.8, 2.8] },
  ash: { height: [14, 19], width: 0.3, fork: 0.4, limbs: [4, 5], girth: 0.018, stems: 1, leaf: palette.ash, bark: palette.paleBark, mass: [2.2, 3.4] },
  hazel: { height: [4, 6], width: 0.48, fork: 0.05, limbs: [2, 2], girth: 0.012, stems: 5, leaf: palette.hazel, bark: palette.bark, mass: [1.6, 2.5] },
  walnut: { height: [10, 15], width: 0.5, fork: 0.22, limbs: [4, 5], girth: 0.032, stems: 1, leaf: palette.walnut, bark: palette.paleBark, mass: [2.5, 3.8] },
}

/** The crown's body under its clumps, at each detail. */
function bodyStyle(near: boolean): MassStyle {
  return near ? { sides: 6, rings: 2, taper: 0, flat: 0.2, lumps: 0.25, bend: 0.3 } : { sides: 5, rings: 1, taper: 0, flat: 0.2, lumps: 0.2, bend: 0.3 }
}

/** A leaf mass: a soft pad with a flat underside, and its coarser mid version. */
const LEAF_PAD: MassStyle = { sides: 6, rings: 2, taper: 0, flat: 0.3, lumps: 0.22, bend: 0.4 }
const LEAF_PAD_MID: MassStyle = { sides: 5, rings: 1, taper: 0, flat: 0.3, lumps: 0.18, bend: 0.45 }

export function broadleaf(variant: number, detail: Detail): PlantShape {
  const kind = broadleafKind(variant)
  const form = FORMS[kind]
  const r = random(0x71b3 + variant * 2657)
  const rd = random(0x1f35 + variant)
  const mesh = new PlantMesh(0x3a91 + variant)
  const H = form.height[0] + r() * (form.height[1] - form.height[0])
  const fork = Math.min(H * form.fork, H - 1)
  const crownBottom = Math.max(H * 0.22, fork * 0.8)
  const rx = H * form.width * (0.9 + r() * 0.2)
  const ry = (H - crownBottom) / 2
  const cy = crownBottom + ry
  const env: Envelope = {
    base: crownBottom,
    top: H,
    radius: (y) => rx * Math.sqrt(Math.max(0.05, 1 - Math.pow((y - cy) / ry, 2))),
  }
  const bark = tint(linear(form.bark), 0.9 + r() * 0.2)
  const lean = (r() - 0.5) * 0.08
  mesh.bend = (p) => [p[0] + lean * p[1], p[1], p[2]]

  // Limbs: from the fork (or up the leader of a birch), rising out to the crown's edge.
  const limbEnds: { from: Vec; to: Vec }[] = []
  for (let s = 0; s < form.stems; s++) {
    const yaw = (s / form.stems) * Math.PI * 2 + r()
    const out = form.stems > 1 ? rx * 0.25 : 0
    const top: Vec = form.fork >= 1 ? [0, H, 0] : add([Math.cos(yaw) * out, fork, Math.sin(yaw) * out], [0, 0, 0])
    const radius = H * form.girth * (form.stems > 1 ? 0.6 : 1) + 0.03
    mesh.tube([[0, -0.4, 0], [out * 0.3 * Math.cos(yaw), Math.min(1, top[1] * 0.3), out * 0.3 * Math.sin(yaw)], lerp([0, 0, 0], top, 0.7), top],
      [radius * 1.3, radius, radius * 0.8, form.fork >= 1 ? 0 : radius * 0.65], form.stems > 1 ? (detail.near ? 4 : 3) : detail.near ? 7 : 4, bark, [0, 0.3, 0.6, 1].map((t) => ({ sway: 0, light: 0.4 + 0.3 * t })))
    if (detail.near && form.stems === 1) buttressRoots(mesh, radius, 4, bark, rd)
    const limbs = form.limbs[0] + Math.floor(r() * (form.limbs[1] - form.limbs[0] + 1))
    for (let k = 0; k < limbs; k++) {
      const yawL = (k / limbs) * Math.PI * 2 + r() * 0.8
      const from: Vec = form.fork >= 1 ? [0, crownBottom + (H - crownBottom) * (0.1 + (0.75 * k) / limbs), 0] : top
      const pitch = form.fork >= 1 ? 0.35 + r() * 0.3 : 0.55 + r() * 0.5
      const reach = form.fork >= 1 ? env.radius(from[1]) * 1.05 : Math.hypot(rx, ry) * (0.75 + r() * 0.25)
      const to = add(from, scale(direction(yawL, pitch), reach))
      limbEnds.push({ from, to })
      const girth = Math.max(0.03, radius * (form.fork >= 1 ? 0.25 : 0.5))
      mesh.tube([from, lerp(from, to, 0.5), to], [girth, girth * 0.6, 0.01], 3, bark,
        [0, 0.5, 1].map((t) => ({ sway: t * 0.6, light: lightIn(env, lerp(from, to, t)) })))
    }
  }

  // Leaf masses fill the crown, not only its skin, so it reads as a mass
  // with light on top and deep shade inside and below, as the crowns in
  // the reference paintings do.
  // The crown's dark body: one big mass the clumps sit on, so no sky shows through its heart.
  crownMass(mesh, env, [0, cy - ry * 0.05, 0], [1, 0, 0], { along: rx * 0.72, across: rx * 0.72, up: ry * 0.66 }, bodyStyle(detail.near), tint(linear(form.leaf), 0.82), SURFACE.leaves, 0, 0.2)
  const clumps = detail.near ? 22 : 9
  const size = detail.near ? form.mass[0] : form.mass[1]
  const style = detail.near ? LEAF_PAD : LEAF_PAD_MID
  const leaf = linear(form.leaf)
  const leafSpray: SprayStyle = { colour: leaf, tip: tint(leaf, 1.16), pattern: PATTERN.clump, surface: SURFACE.leaves, snow: 0 }
  for (let k = 0; k < clumps; k++) {
    const y = 1 - ((k + 0.5) / clumps) * 1.7
    const around = Math.sqrt(Math.max(0, 1 - Math.min(1, y * y)))
    const yaw = k * 2.39996 + rd() * 0.5
    const depth = 0.55 + Math.sqrt(rd()) * 0.42
    const centre: Vec = [Math.cos(yaw) * around * rx * depth, cy + Math.max(-0.85, y) * ry * depth, Math.sin(yaw) * around * rx * depth]
    const s = size * (1.3 + rd() * 0.5)
    const shade = 0.94 + 0.1 * clamp01((centre[1] - crownBottom) / (H - crownBottom)) + (rd() - 0.5) * 0.08
    const out = unit([Math.cos(yaw), 0, Math.sin(yaw)])
    if (detail.near) {
      // Keep the solid inner core compact so outer leaf cluster sprays define a crisp botanical silhouette.
      crownMass(mesh, env, centre, out, { along: s * 0.31, across: s * 0.28, up: s * 0.23 }, style, tint(leaf, shade * 0.92), SURFACE.leaves, 0, clamp01(0.35 + 0.4 * depth))
      cluster(mesh, env, centre, s * 1.08, leafSpray, rx, 3, rd, [0, 0.14, 0])
      let best = limbEnds[0]!
      let bestD = Infinity
      for (const limb of limbEnds) {
        const d = length(sub(limb.to, centre))
        if (d < bestD) {
          bestD = d
          best = limb
        }
      }
      const root = lerp(best.from, best.to, 0.7)
      if (bestD > 0.4) mesh.tube([root, centre], [0.03, 0.008], 3, bark, [{ sway: 0.5, light: lightIn(env, root) }, { sway: 0.9, light: lightIn(env, centre) }])
    } else {
      crownMass(mesh, env, centre, out, { along: s * 0.48, across: s * 0.44, up: s * 0.36 }, style, tint(leaf, shade), SURFACE.leaves, 0, clamp01(0.35 + 0.4 * depth))
    }
  }
  return finishShape(mesh, `broadleaf-${kind}-${variant}`, detail.near ? 'broadleafnear' : 'broadleaf', variant)
}
