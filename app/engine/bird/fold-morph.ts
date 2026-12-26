/**
 * The folded wing's corrective shape. Folded, a wing's arm bones lie in a
 * Z against the flank, and a surface skinned across that fold (the covert
 * shell, which spans shoulder, elbow and wrist) collapses and flares out
 * sideways. Real eagles cover the folded arm with one smooth oval panel of
 * coverts: its front edge from the shoulder to the wrist, its top edge the
 * back line, its rear edge over the folded secondaries. This module writes,
 * per wing, the bind-space offset that moves every shell vertex (and the
 * roots of the flight feathers riding on it) onto that panel when the wing
 * is fully folded. The GPU applies it as a morph target scaled by
 * `foldInfluence`, before skinning; `skinVertex` does the same on the CPU.
 */
import { EAGLE } from './anatomy'
import { bodySideAt } from './body'
import type { BirdMeshData } from './mesh-writer'
import { featherRoots, shellChord, wingSurfaceSkin } from './plumage'
import { FOLD_SHAPE, FOLDED_WING, POSES, clonePose, forwardKinematics, solvePose, type BirdPose, type JointWorld } from './pose'
import { SIDES, SKELETON, WING, jointIndex, sideName, type Side } from './skeleton'
import { SURFACE } from './surfaces'
import { normalize, quatRotate, type Quat, type Vec3 } from './vec'

/** The folded panel's shape: metres its mid-surface stands off the body's side (the depth of the contour feathers under it), how far back along the folded feathers its rear edge reaches, as a share of the open shell's chord, how much that reach falls toward the panel's ends (0 none, 1 all), how much the two panels close in toward the tail, how far the front edge bows forward between shoulder and wrist, the radius of the round front end at the wrist, how far the forearm's edge bows out between elbow and wrist, and how far the wrist's and shoulder's bones stand out under the coverts, metres. */
export const PANEL = { standOff: 0.025, reach: 1.45, round: 0.5, taper: -0.89, frontBow: 0, capRadius: 0.06, edgeBow: 0.05, wristBump: 0.006, shoulderBump: 0.004 }
/** Least distance of the panel from the midline, so it never sinks into a narrow part of the body. */
const LEAST_SIDE = 0.025

/** The morph's weight for a wing folded by `fold` (0 open, 1 folded). Late in the fold, so a wing opening for a beat sheds the correction at once. */
export function foldInfluence(fold: number): number {
  const f = Math.min(1, Math.max(0, fold))
  return f * f * (3 - 2 * f) * f
}

type Mat3 = [number, number, number, number, number, number, number, number, number]

function quatToMat(q: Quat): Mat3 {
  const [x, y, z, w] = q
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y),
  ]
}

/** `m` applied to `v`; `m` is column-major, as `quatToMat` writes it. */
function apply(m: Mat3, v: Vec3): Vec3 {
  return [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]]
}

function invert(m: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = m
  const A = e * i - f * h
  const B = -(d * i - f * g)
  const C = d * h - e * g
  const det = a * A + b * B + c * C
  if (Math.abs(det) < 1e-4) return null
  const k = 1 / det
  return [
    A * k, -(b * i - c * h) * k, (b * f - c * e) * k,
    B * k, (a * i - c * g) * k, -(a * f - c * d) * k,
    C * k, -(a * h - b * g) * k, (a * e - b * d) * k,
  ]
}

function lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

const clamp01 = (t: number) => Math.min(1, Math.max(0, t))

/** The pose the correction is made for: the folded wings of the standing eagle, body level. */
function referenceWorld(): JointWorld {
  const pose = clonePose(POSES.standing)
  pose.pitch = 0
  pose.roll = 0
  pose.wingL = { ...FOLDED_WING }
  pose.wingR = { ...FOLDED_WING }
  return forwardKinematics(solvePose(pose))
}

function jointAt(world: JointWorld, name: string): Vec3 {
  const j = jointIndex(name)
  return [world.positions[j * 3]!, world.positions[j * 3 + 1]!, world.positions[j * 3 + 2]!]
}

/** The direction a folded flight feather lies, for a continuous secondary number `i` (1 at the wrist, 14 the innermost, past 14 the tertials), as `buildFoldFrames` lays it. */
function foldedFeatherAxis(side: Side, i: number): Vec3 {
  return normalize([side * (FOLD_SHAPE.secondaryOut + 0.002 * i), FOLD_SHAPE.secondaryDrop + FOLD_SHAPE.secondaryDropStep * i, -1])
}

/** Where a point of the wing's shell at bind position `b` lies on the folded panel, for the reference pose `world`. */
function panelPoint(side: Side, b: Vec3, world: JointWorld): Vec3 {
  const s = sideName(side)
  const x = Math.abs(b[0])
  const shoulder = jointAt(world, `shoulder${s}`)
  const humerus = jointAt(world, `humerus${s}`)
  const elbow = jointAt(world, `ulna${s}`)
  const wrist = jointAt(world, `hand${s}`)
  const digit = jointAt(world, `digit${s}`)
  // The arm bones' line at this span.
  let bone: Vec3
  if (x <= WING.humerusX) bone = lerp(shoulder, humerus, clamp01((x - WING.shoulderX) / (WING.humerusX - WING.shoulderX)))
  else if (x <= WING.elbowX) bone = lerp(humerus, elbow, (x - WING.humerusX) / EAGLE.humerus)
  else if (x <= WING.wristX) bone = bowOut(lerp(elbow, wrist, (x - WING.elbowX) / EAGLE.ulna), elbow, wrist, foldedFeatherAxis(side, 7), Math.sin(Math.PI * (x - WING.elbowX) / EAGLE.ulna))
  else bone = lerp(wrist, digit, (x - WING.wristX) / EAGLE.hand)
  // The front edge: the skin fold from the shoulder to the wrist, bowed forward and out from the elbow, so the folded wing's front is the round end of an oval, never a straight line.
  let front = bone
  if (x <= WING.wristX) {
    const t = clamp01((x - WING.shoulderX) / (WING.wristX - WING.shoulderX))
    const chordLine = lerp(shoulder, wrist, t)
    const along = normalize([0, wrist[1] - shoulder[1], wrist[2] - shoulder[2]])
    const toElbow = [elbow[1] - chordLine[1], elbow[2] - chordLine[2]]
    let out: [number, number] = [-along[2], along[1]]
    if (out[0] * toElbow[0]! + out[1] * toElbow[1]! > 0) out = [-out[0], -out[1]]
    const bow = PANEL.frontBow * Math.sin(Math.PI * t ** 0.8)
    front = [chordLine[0], chordLine[1] + out[0] * bow, chordLine[2] + out[1] * bow]
  }
  const chord = shellChord(x)
  const c = clamp01((WING.z + chord.front - b[2]) / (chord.front + chord.back))
  const c0 = Math.max(0.05, chord.front / (chord.front + chord.back))
  // The rear edge: back along the folded feathers that the coverts lie on.
  const feather = ((WING.wristX - 0.01 - x) / (EAGLE.ulna - 0.03)) * EAGLE.secondaryCount + 0.5
  const axis = foldedFeatherAxis(side, Math.min(19, Math.max(1, feather)))
  // The rear edge reaches furthest behind the elbow and less toward the shoulder and the wrist, so the folded panel is an oval, not a parallelogram.
  const span = clamp01((x - WING.shoulderX) / (WING.tipX - WING.shoulderX))
  const back = chord.back * PANEL.reach * (1 - PANEL.round + PANEL.round * Math.sin(Math.PI * Math.min(1, span * 1.25)))
  const rear: Vec3 = [bone[0] + axis[0] * back, bone[1] + axis[1] * back, bone[2] + axis[2] * back]
  const p = roundFront(c < c0 ? lerp(front, bone, c / c0) : lerp(bone, rear, (c - c0) / (1 - c0)), elbow, wrist)
  // Height over the shell's mid-surface, so the upper side lies outward and the lower side toward the body.
  const arm = Math.min(1, (x - 0.03) / (WING.wristX - 0.03))
  const hand = Math.max(0, (x - WING.wristX) / (WING.tipX - WING.wristX))
  const thick = 0.034 - 0.016 * arm - 0.012 * hand
  const mid = WING.y + 0.004 + 0.3 * thick * Math.sin(Math.PI * c)
  const height = b[1] - mid
  // Against the flank; below the body's widest line it curves in gently instead of wrapping under the belly, so the folded wing's outline is round, never a straight drop.
  const widest = bodySideAt(0.02, p[2], true)
  const below = Math.min(1, Math.max(0, (0.02 - p[1]) / 0.2))
  const flank = Math.max(bodySideAt(p[1], p[2], true), widest * (p[1] < 0.02 ? 0.97 * Math.sqrt(1 - below * below * 0.6) : 0), LEAST_SIDE)
  // Toward the tail the folded wings converge, so from behind the bird tapers to the tail like a teardrop.
  const tailward = Math.min(1, Math.max(0, -p[2] / 0.2))
  // The bones show through the coverts: the carpal knob at the wrist and the head of the humerus at the shoulder stand a few millimetres proud.
  const near = (q: Vec3, radius: number) => Math.exp(-((Math.hypot(p[1] - q[1], p[2] - q[2]) / radius) ** 2))
  const bones = PANEL.wristBump * near(wrist, 0.025) + PANEL.shoulderBump * near(humerus, 0.03)
  return [side * ((flank + PANEL.standOff) * (1 - PANEL.taper * tailward * tailward) + height + bones), p[1], p[2]]
}

/**
 * A point on the folded forearm's line pushed out, seen from the side
 * (y, z), away from the folded feathers that lie behind it by
 * `PANEL.edgeBow` times `share` metres: the folded wing's long front edge
 * curves like the side of an oval instead of running straight.
 */
function bowOut(p: Vec3, elbow: Vec3, wrist: Vec3, feather: Vec3, share: number): Vec3 {
  const along = normalize([0, wrist[1] - elbow[1], wrist[2] - elbow[2]])
  let out: [number, number] = [-along[2], along[1]]
  if (out[0] * feather[1] + out[1] * feather[2] > 0) out = [-out[0], -out[1]]
  const bow = PANEL.edgeBow * share
  return [p[0], p[1] + out[0] * bow, p[2] + out[1] * bow]
}

/**
 * The folded panel's front as the round end of an oval: seen from the side
 * (y, z), a point ahead of a circle of `PANEL.capRadius` centred that far
 * behind the wrist, along the forearm, is drawn softly onto the circle, so
 * the wrist end has no corner and no straight edge.
 */
function roundFront(p: Vec3, elbow: Vec3, wrist: Vec3): Vec3 {
  const r = PANEL.capRadius
  const axis = normalize([0, wrist[1] - elbow[1], wrist[2] - elbow[2]])
  const cy = wrist[1] - axis[1] * r, cz = wrist[2] - axis[2] * r
  const dy = p[1] - cy, dz = p[2] - cz
  if (dy * axis[1] + dz * axis[2] <= 0) return p
  const d = Math.hypot(dy, dz)
  const knee = 0.75 * r
  if (d <= knee) return p
  const to = knee + (r - knee) * Math.tanh((d - knee) / (r - knee))
  return [p[0], cy + (dy * to) / d, cz + (dz * to) / d]
}

interface Blend {
  /** Rotation part of the vertex's blended bone transform. */
  m: Mat3
  /** Where the vertex lands. */
  at: Vec3
}

function blendAt(world: JointWorld, b: Vec3, joints: readonly number[], weights: readonly number[]): Blend {
  const m: Mat3 = [0, 0, 0, 0, 0, 0, 0, 0, 0]
  const at: Vec3 = [0, 0, 0]
  for (let k = 0; k < joints.length; k++) {
    const w = weights[k]!
    if (w === 0) continue
    const j = joints[k]!
    const q: Quat = [world.rotations[j * 4]!, world.rotations[j * 4 + 1]!, world.rotations[j * 4 + 2]!, world.rotations[j * 4 + 3]!]
    const r = quatToMat(q)
    for (let e = 0; e < 9; e++) m[e]! += w * r[e]!
    const head = SKELETON[j]!.head
    const off = quatRotate(q, [b[0] - head[0], b[1] - head[1], b[2] - head[2]])
    at[0] += w * (off[0] + world.positions[j * 3]!)
    at[1] += w * (off[1] + world.positions[j * 3 + 1]!)
    at[2] += w * (off[2] + world.positions[j * 3 + 2]!)
  }
  return { m, at }
}

/**
 * The perched bulk: `fluffed` holds the body, gape and hackles written fluffed,
 * `fullNeck` the same with the neck drawn in, and each range is [first vertex in the mesh, end in the mesh, first
 * vertex in `fluffed`].
 */
export interface FluffMorph {
  fluffed: BirdMeshData
  /** The same, fluffed with the neck drawn in (`NECK_FULL`). */
  fullNeck: BirdMeshData
  ranges: readonly (readonly [number, number, number])[]
}

/** Metres either side of the midline over which the fluff passes from one wing's morph to the other's; both wings fold together at rest, so the halves add up. */
const FLUFF_BLEND = 0.02

/** Fills `mesh.foldMorphs` and `mesh.foldNormalMorphs`: one pair of arrays per wing (left, then right) with the folded panel and, given `fluff`, the perched bulk, then a third with the full neck (`neckFullness`). */
export function addFoldMorph(mesh: BirdMeshData, fluff?: FluffMorph): void {
  const world = referenceWorld()
  const n = mesh.positions.length / 3
  const morphs = SIDES.map(() => new Float32Array(n * 3))
  const normalMorphs = SIDES.map(() => new Float32Array(n * 3))
  const roots = new Map(SIDES.map((side) => [side, featherRoots(side)]))
  const target = new Float32Array(n * 3)
  const inverse: (Mat3 | null)[] = new Array(n).fill(null)
  for (let v = 0; v < n; v++) {
    const share = mesh.foldShare[v]!
    if (share <= 0) continue
    const b: Vec3 = [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!]
    const side: Side = b[0] >= 0 ? 1 : -1
    const own = blendAt(world, b, Array.from(mesh.skinIndices.subarray(v * 4, v * 4 + 4)), Array.from(mesh.skinWeights.subarray(v * 4, v * 4 + 4)))
    // The shell's own placement of this point, as `wingSurfaceSkin` skins it, so a feather root moves exactly as the shell over it.
    const x = Math.abs(b[0])
    const chord = shellChord(x)
    const c = clamp01((WING.z + chord.front - b[2]) / (chord.front + chord.back))
    const skin = wingSurfaceSkin(side, roots.get(side)!, x, c).filter(([, w]) => w > 0).sort((p, q) => q[1] - p[1]).slice(0, 4)
    const total = skin.reduce((sum, [, w]) => sum + w, 0) || 1
    const shell = blendAt(world, b, skin.map(([j]) => j), skin.map(([, w]) => w / total))
    const goal = panelPoint(side, b, world)
    const want: Vec3 = [own.at[0] + share * (goal[0] - shell.at[0]), own.at[1] + share * (goal[1] - shell.at[1]), own.at[2] + share * (goal[2] - shell.at[2])]
    target.set(want, v * 3)
    const inv = invert(own.m)
    inverse[v] = inv
    if (!inv) continue
    const d = apply(inv, [want[0] - own.at[0], want[1] - own.at[1], want[2] - own.at[2]])
    morphs[side === 1 ? 0 : 1]!.set(d, v * 3)
  }
  // Normals of the folded panel, from its own triangles, for the shell only: feather cards keep their own shading.
  const normals = new Float32Array(n * 3)
  const idx = mesh.indices
  const isShell = (v: number) => mesh.foldShare[v] === 1 && Math.round(mesh.surfaces[v * 4]!) === SURFACE.wingBase
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t]!
    const b = idx[t + 1]!
    const c = idx[t + 2]!
    if (!isShell(a) || !isShell(b) || !isShell(c)) continue
    const e1 = [target[b * 3]! - target[a * 3]!, target[b * 3 + 1]! - target[a * 3 + 1]!, target[b * 3 + 2]! - target[a * 3 + 2]!]
    const e2 = [target[c * 3]! - target[a * 3]!, target[c * 3 + 1]! - target[a * 3 + 1]!, target[c * 3 + 2]! - target[a * 3 + 2]!]
    const f = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!]
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) normals[v * 3 + k]! += f[k]!
  }
  for (let v = 0; v < n; v++) {
    const inv = inverse[v]
    if (!inv || !isShell(v)) continue
    const want = normalize([normals[v * 3]!, normals[v * 3 + 1]!, normals[v * 3 + 2]!])
    if (!Number.isFinite(want[0])) continue
    const bindNormal = normalize(apply(inv, want))
    const side = mesh.positions[v * 3]! >= 0 ? 0 : 1
    normalMorphs[side]!.set([bindNormal[0] - mesh.normals[v * 3]!, bindNormal[1] - mesh.normals[v * 3 + 1]!, bindNormal[2] - mesh.normals[v * 3 + 2]!], v * 3)
  }
  // Cards drawn only on a folded wing sit at their root in the bind pose, a point with no area, and the morph carries them out to their full shape.
  for (let v = 0; v < n; v++) {
    if (Number.isNaN(mesh.openAt[v * 3]!)) continue
    const morph = morphs[mesh.positions[v * 3]! >= 0 ? 0 : 1]!
    for (let k = 0; k < 3; k++) {
      morph[v * 3 + k] = morph[v * 3 + k]! + mesh.positions[v * 3 + k]! - mesh.openAt[v * 3 + k]!
      mesh.positions[v * 3 + k] = mesh.openAt[v * 3 + k]!
    }
  }
  for (const [start, end, from] of fluff?.ranges ?? []) {
    for (let v = start; v < end; v++) {
      const f = from + v - start
      const left = Math.min(1, Math.max(0, 0.5 + mesh.positions[v * 3]! / (2 * FLUFF_BLEND)))
      for (let k = 0; k < 3; k++) {
        const d = fluff!.fluffed.positions[f * 3 + k]! - mesh.positions[v * 3 + k]!
        const n = fluff!.fluffed.normals[f * 3 + k]! - mesh.normals[v * 3 + k]!
        morphs[0]![v * 3 + k] = morphs[0]![v * 3 + k]! + d * left
        morphs[1]![v * 3 + k] = morphs[1]![v * 3 + k]! + d * (1 - left)
        normalMorphs[0]![v * 3 + k] = normalMorphs[0]![v * 3 + k]! + n * left
        normalMorphs[1]![v * 3 + k] = normalMorphs[1]![v * 3 + k]! + n * (1 - left)
      }
    }
  }
  const neck = new Float32Array(n * 3)
  const neckNormals = new Float32Array(n * 3)
  for (const [start, end, from] of fluff?.ranges ?? []) {
    for (let v = start; v < end; v++) {
      const f = from + v - start
      for (let k = 0; k < 3; k++) {
        neck[v * 3 + k] = fluff!.fullNeck.positions[f * 3 + k]! - fluff!.fluffed.positions[f * 3 + k]!
        neckNormals[v * 3 + k] = fluff!.fullNeck.normals[f * 3 + k]! - fluff!.fluffed.normals[f * 3 + k]!
      }
    }
  }
  mesh.foldMorphs = [...morphs, neck]
  mesh.foldNormalMorphs = [...normalMorphs, neckNormals]
}

/** Neck pitch, degrees, at or under which the neck counts as drawn in, and over which it counts as stretched. */
const NECK_DRAWN_IN = 10
const NECK_STRETCHED = 60

/** The full-neck morph's weight for `pose`: 1 at rest with the neck drawn in, falling to 0 as the neck stretches up or the wings open. */
export function neckFullness(pose: BirdPose): number {
  const t = Math.min(1, Math.max(0, (pose.neckPitch - NECK_DRAWN_IN) / (NECK_STRETCHED - NECK_DRAWN_IN)))
  return foldInfluence(Math.min(pose.wingL.fold, pose.wingR.fold)) * (1 - t * t * (3 - 2 * t))
}
