/**
 * Measures how far flight feather cards come out through the wing's covert
 * shell for a pose, on the CPU: every card point near the shell's upper
 * surface is tested against the nearest shell point's outward normal.
 * Shared by `test:bird` and the motion review.
 */
import { buildEagleMesh } from '../../app/engine/bird/model'
import { forwardKinematics, solvePose, type BirdPose } from '../../app/engine/bird/pose'
import { SKELETON, WING } from '../../app/engine/bird/skeleton'
import { skinMesh } from '../../app/engine/bird/skinning'
import { SURFACE } from '../../app/engine/bird/surfaces'
import type { BirdMeshData } from '../../app/engine/bird/mesh-writer'
import { quatRotate, type Quat } from '../../app/engine/bird/vec'

/** A card point counts as near the shell within this many metres of a shell point, along the surface. */
const NEAR = 0.012

export interface Poke {
  /** Metres the worst card point stands out of the shell's upper surface; 0 when none does. */
  depth: number
  /** Its surface code (`SURFACE`) and the share along its feather (0 root, 1 tip). */
  surface: number
  along: number
  /** Card points out by more than 1 mm. */
  count: number
  /** The worst card point and the shell point it was measured from, as their bind positions. */
  card: number[]
  shellPoint: number[]
}

export class PlumageCheck {
  readonly mesh: BirdMeshData
  private readonly shell: number[] = []
  private readonly cards: number[] = []
  private readonly skinned: Float32Array<ArrayBuffer>
  private readonly mainJoint: Uint16Array

  constructor(detail: 0 | 1 | 2) {
    this.mesh = buildEagleMesh(detail)
    const m = this.mesh
    const n = m.positions.length / 3
    this.skinned = new Float32Array(m.positions.length)
    this.mainJoint = new Uint16Array(n)
    // The alula and the primary coverts lie on top of the shell by design; the flight feathers belong under it.
    const cards = new Set<number>([SURFACE.primary, SURFACE.secondary, SURFACE.scapular])
    for (let v = 0; v < n; v++) {
      const code = Math.round(m.surfaces[v * 4]!)
      // The shell's upper side over the arm: its bind normal points up. Past the wrist the shell's last ring folds back with the hand over the outer secondaries in the upstroke, as the hand's coverts do, so it is left out.
      if (code === SURFACE.wingBase && m.normals[v * 3 + 1]! > 0.35 && Math.abs(m.positions[v * 3]!) <= WING.wristX) this.shell.push(v)
      else if (cards.has(code)) this.cards.push(v)
      let best = 0
      for (let k = 1; k < 4; k++) if (m.skinWeights[v * 4 + k]! > m.skinWeights[v * 4 + best]!) best = k
      this.mainJoint[v] = m.skinIndices[v * 4 + best]!
    }
  }

  /** The worst card point out of the shell for `pose`. */
  measure(pose: BirdPose): Poke {
    const m = this.mesh
    const world = forwardKinematics(solvePose(pose))
    skinMesh(m, world, this.skinned)
    const p = this.skinned
    // Outward normals of the shell's upper side, turned by each point's main joint.
    const normals = new Float32Array(this.shell.length * 3)
    this.shell.forEach((v, i) => {
      const j = this.mainJoint[v]!
      const q: Quat = [world.rotations[j * 4]!, world.rotations[j * 4 + 1]!, world.rotations[j * 4 + 2]!, world.rotations[j * 4 + 3]!]
      const r = quatRotate(q, [m.normals[v * 3]!, m.normals[v * 3 + 1]!, m.normals[v * 3 + 2]!])
      normals.set(r, i * 3)
    })
    const out: Poke = { depth: 0, surface: -1, along: 0, count: 0, card: [], shellPoint: [] }
    for (const v of this.cards) {
      const x = p[v * 3]!
      const y = p[v * 3 + 1]!
      const z = p[v * 3 + 2]!
      let best = Infinity
      let bi = -1
      for (let i = 0; i < this.shell.length; i++) {
        const s = this.shell[i]!
        const dx = x - p[s * 3]!
        const dy = y - p[s * 3 + 1]!
        const dz = z - p[s * 3 + 2]!
        const d = dx * dx + dy * dy + dz * dz
        if (d < best) {
          best = d
          bi = i
        }
      }
      if (bi < 0) continue
      const s = this.shell[bi]!
      const dx = x - p[s * 3]!
      const dy = y - p[s * 3 + 1]!
      const dz = z - p[s * 3 + 2]!
      const out1 = dx * normals[bi * 3]! + dy * normals[bi * 3 + 1]! + dz * normals[bi * 3 + 2]!
      const along2 = dx * dx + dy * dy + dz * dz - out1 * out1
      if (out1 <= 0 || along2 > NEAR * NEAR || out1 > 0.04) continue
      if (out1 > 0.001) out.count++
      if (out1 > out.depth) {
        out.depth = out1
        out.surface = Math.round(m.surfaces[v * 4]!)
        out.along = m.featherUvs[v * 3]!
        out.card = [m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!]
        out.shellPoint = [m.positions[s * 3]!, m.positions[s * 3 + 1]!, m.positions[s * 3 + 2]!]
      }
    }
    return out
  }
}

void SKELETON
