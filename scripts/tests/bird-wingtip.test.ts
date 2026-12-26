/**
 * The wingtip ribbons start at the wingtip as drawn: the tip of the primary
 * that reaches farthest from the shoulder, within 2 cm, in the glide, soar
 * and a bank, read against every point of every primary card.
 */
import { buildEagleMesh } from '../../app/engine/bird/model'
import { POSES, clonePose, forwardKinematics, solvePose } from '../../app/engine/bird/pose'
import { jointIndex } from '../../app/engine/bird/skeleton'
import { skinVertex } from '../../app/engine/bird/skinning'
import { SURFACE } from '../../app/engine/bird/surfaces'
import { Wingtips } from '../../app/engine/bird/wingtip'

let failed = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `  ${detail}` : ''}`)
}

const mesh = buildEagleMesh(2)
const finder = new Wingtips(mesh)
const bank = clonePose(POSES.soar)
bank.roll = 35
bank.wingL.lift += 6
bank.wingR.lift -= 6
for (const [name, pose] of [['glide', POSES.glide], ['soar', POSES.soar], ['bank', bank]] as const) {
  const world = forwardKinematics(solvePose(pose))
  const folds: [number, number] = [pose.wingL.fold, pose.wingR.fold]
  const tips = new Float32Array(6)
  finder.find(world, folds, tips)
  for (let k = 0; k < 2; k++) {
    const s = jointIndex(k === 0 ? 'shoulderL' : 'shoulderR')
    const shoulder = [world.positions[s * 3]!, world.positions[s * 3 + 1]!, world.positions[s * 3 + 2]!]
    // The farthest point of any primary card on this wing.
    let far = -1
    let farthest = [0, 0, 0]
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      if (Math.round(mesh.surfaces[v * 4]!) !== SURFACE.primary || (mesh.positions[v * 3]! >= 0) !== (k === 0)) continue
      const p = skinVertex(mesh, world, v, folds)
      const d = Math.hypot(p[0] - shoulder[0]!, p[1] - shoulder[1]!, p[2] - shoulder[2]!)
      if (d > far) { far = d; farthest = p }
    }
    const gap = Math.hypot(tips[k * 3]! - farthest[0]!, tips[k * 3 + 1]! - farthest[1]!, tips[k * 3 + 2]! - farthest[2]!)
    check(`${name} ${k === 0 ? 'left' : 'right'}: ribbon starts at the farthest primary tip`, gap < 0.02, `${(gap * 100).toFixed(1)} cm`)
  }
}
console.log(failed ? `${failed} wingtip check(s) failed` : '\nall wingtip checks passed')
if (failed) process.exit(1)
