/**
 * Where each wing's tip is as drawn: the tip of whichever primary reaches
 * farthest from the shoulder in the current pose (the outermost finger that
 * reaches farthest), read from the skinned mesh itself, so the wingtip
 * ribbons start exactly at the feather the player sees.
 */
import type { BirdMeshData } from './mesh-writer'
import type { JointWorld } from './pose'
import { jointIndex } from './skeleton'
import { skinVertex } from './skinning'
import { SURFACE } from './surfaces'
import type { Vec3 } from './vec'

export class Wingtips {
  /** Per wing (left, right), the tip vertex of each primary card. */
  private readonly tips: number[][] = [[], []]
  private readonly shoulders = [jointIndex('shoulderL'), jointIndex('shoulderR')]

  constructor(private readonly mesh: BirdMeshData) {
    const best = new Map<string, { v: number; u: number; across: number }>()
    const n = mesh.positions.length / 3
    for (let v = 0; v < n; v++) {
      if (Math.round(mesh.surfaces[v * 4]!) !== SURFACE.primary) continue
      // One card per primary: its seed and share are the same on all its vertices.
      const key = `${mesh.positions[v * 3]! >= 0 ? 0 : 1}:${mesh.surfaces[v * 4 + 1]}:${mesh.surfaces[v * 4 + 3]}`
      const u = mesh.featherUvs[v * 3]!
      const across = Math.abs(mesh.featherUvs[v * 3 + 1]!)
      const old = best.get(key)
      if (!old || u > old.u + 1e-6 || (Math.abs(u - old.u) <= 1e-6 && across < old.across)) best.set(key, { v, u, across })
    }
    for (const [key, { v }] of best) this.tips[Number(key[0])]!.push(v)
  }

  /** Writes the left and right wingtips for the joint transforms `world` and the wings' `folds`, bird frame, metres, into `out` (six numbers). */
  find(world: JointWorld, folds: readonly [number, number], out: Float32Array | number[]): void {
    for (let k = 0; k < 2; k++) {
      const s = this.shoulders[k]!
      const shoulder: Vec3 = [world.positions[s * 3]!, world.positions[s * 3 + 1]!, world.positions[s * 3 + 2]!]
      let far = -1
      let at: Vec3 = shoulder
      for (const v of this.tips[k]!) {
        const p = skinVertex(this.mesh, world, v, folds)
        const d = Math.hypot(p[0] - shoulder[0], p[1] - shoulder[1], p[2] - shoulder[2])
        if (d > far) { far = d; at = p }
      }
      out[k * 3] = at[0]
      out[k * 3 + 1] = at[1]
      out[k * 3 + 2] = at[2]
    }
  }
}
