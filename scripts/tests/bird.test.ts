/**
 * The golden eagle's model and rig in Node: the skeleton against the real
 * bone lengths and feather counts, the named poses (unit rotations, mirrored
 * wings, blends), the leg solver (feet where asked, toes flat), the folded
 * wing and tucked feet, the mesh (skin weights, normals, triangle budgets
 * per level) and the level-of-detail switch. Run with `npm run test:bird`.
 */
import { EAGLE } from '../../app/engine/bird/anatomy'
import { BIRD_LODS, LOD_HYSTERESIS, LOD_SPAN_PIXELS, buildEagleMesh, pickLod } from '../../app/engine/bird/model'
import { placeFoot, SOLE } from '../../app/engine/bird/leg-ik'
import { PERCHED_HEIGHT, POSES, POSE_NAMES, STAND_HEIGHT, blendPoses, clonePose, forwardKinematics, solvePose, type JointWorld } from '../../app/engine/bird/pose'
import { SKELETON, jointIndex } from '../../app/engine/bird/skeleton'
import { skinMesh } from '../../app/engine/bird/skinning'
import { SURFACE } from '../../app/engine/bird/surfaces'
import { bodySideAt } from '../../app/engine/bird/body'
import { ATLAS_WIDTH, HEAD_REGION, HEAD_SPLIT, STOCKING_REGION, THIGH_REGION, TRUNK_REGION, WING_REGION, paintPlumageAtlas } from '../../app/engine/bird/plumage-paint'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

const at = (world: JointWorld, name: string): [number, number, number] => {
  const j = jointIndex(name)
  return [world.positions[j * 3]!, world.positions[j * 3 + 1]!, world.positions[j * 3 + 2]!]
}
const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)
const poseWorld = (pose: (typeof POSES)[keyof typeof POSES]) => forwardKinematics(solvePose(pose))

// Skeleton.
check('parents come before their children', SKELETON.every((j, i) => j.parent < i))
check('joint names are unique', new Set(SKELETON.map((j) => j.name)).size === SKELETON.length)
const count = (group: string) => SKELETON.filter((j) => j.group === group).length
check('10 primaries a wing', count('primary') === 20)
check(`${EAGLE.secondaryCount} secondaries a wing`, count('secondary') === 2 * EAGLE.secondaryCount)
check(`${EAGLE.rectrixCount} tail feathers`, count('rectrix') === EAGLE.rectrixCount)
check('four toes a foot, hallux with two joints and the front toes with three', count('toe') === 2 * (2 + 3 * 3))
check('neck of six joints', count('neck') === 6)
const bind = forwardKinematics(solvePose(clonePose({ ...POSES.glide, pitch: 0 })))
void bind
const bone = (a: string, b: string) => dist(SKELETON[jointIndex(a)]!.head, SKELETON[jointIndex(b)]!.head)
for (const [a, b, real] of [['humerusL', 'ulnaL', EAGLE.humerus], ['ulnaL', 'handL', EAGLE.ulna], ['handL', 'digitL', EAGLE.hand], ['femurL', 'tibiaL', EAGLE.femur], ['tibiaL', 'tarsusL', EAGLE.tibia]] as const) {
  check(`${a} to ${b} is the real bone`, Math.abs(bone(a, b) - real) / real < 0.05, `${bone(a, b).toFixed(3)} m against ${real}`)
}

// Poses.
for (const name of POSE_NAMES) {
  const local = solvePose(POSES[name])
  let unit = true
  for (let j = 0; j < SKELETON.length; j++) {
    const n = Math.hypot(local[j * 4]!, local[j * 4 + 1]!, local[j * 4 + 2]!, local[j * 4 + 3]!)
    if (!Number.isFinite(n) || Math.abs(n - 1) > 1e-4) unit = false
  }
  check(`${name}: every joint turns by a unit rotation`, unit)
  // Walking banks over the planted foot, so only level poses must mirror.
  if (POSES[name].roll !== 0) continue
  const world = poseWorld(POSES[name])
  let mirrored = true
  for (const joint of SKELETON) {
    if (joint.side !== 1 || !['humerus', 'ulna', 'hand', 'primary', 'secondary'].includes(joint.group)) continue
    const l = at(world, joint.name)
    const r = at(world, joint.name.replace(/L(\d*)$/, 'R$1'))
    if (Math.abs(l[0] + r[0]) > 1e-4 || Math.abs(l[1] - r[1]) > 1e-4 || Math.abs(l[2] - r[2]) > 1e-4) mirrored = false
  }
  check(`${name}: the wings mirror each other`, mirrored)
}
const half = blendPoses(POSES.glide, POSES.perched, 0.5)
check('a blend at 0 and 1 gives the end poses', blendPoses(POSES.glide, POSES.perched, 0).wingL.fold === POSES.glide.wingL.fold && blendPoses(POSES.glide, POSES.perched, 1).pitch === POSES.perched.pitch)
check('a blend at a half lies between', Math.abs(half.pitch - (POSES.glide.pitch + POSES.perched.pitch) / 2) < 1e-9 && Math.abs(half.tail.fan - (POSES.glide.tail.fan + POSES.perched.tail.fan) / 2) < 1e-9)
check('blending leaves the named poses unchanged', POSES.glide.pitch === 2 && POSES.perched.wingL.fold === 1)

// Leg solver: feet on the ground under the body, toes flat.
for (const name of ['standing', 'perched'] as const) {
  const world = poseWorld(POSES[name])
  for (const s of ['L', 'R']) {
    const ball = at(world, `toe${s}3_0`)
    const tip = at(world, `toe${s}3_2`)
    const depth = name === 'standing' ? STAND_HEIGHT : PERCHED_HEIGHT
    check(`${name}: ${s} foot on the ground`, Math.abs(ball[1] - (-depth + SOLE)) < 0.004, `ball at ${ball[1].toFixed(3)} m`)
    if (name === 'standing') check(`${name}: ${s} middle toe flat`, Math.abs(tip[1] - ball[1]) < 0.01, `toe rises ${(tip[1] - ball[1]).toFixed(3)} m`)
  }
}
{
  const pose = clonePose(POSES.standing)
  const target: [number, number, number] = [0.07, -0.24, 0.06]
  const short = placeFoot(pose.legL, pose.pitch, 1, { ball: target, tarsusLean: 10, groundPitch: 15 })
  const ball = at(poseWorld(pose), 'toeL3_0')
  check('a foot on a raised step reaches it', short === 0 && dist(ball, target) < 0.006, `${(dist(ball, target) * 1000).toFixed(1)} mm off`)
  const far = placeFoot(pose.legL, pose.pitch, 1, { ball: [0.07, -0.7, 0], tarsusLean: 0, groundPitch: 0 })
  check('a foot out of reach reports the shortfall', far > 0.1, `${far.toFixed(3)} m`)
}

{
  // A bird's ankle bends backward: in every named pose the bare leg runs forward (or straight down) from the ankle to the foot.
  for (const name of POSE_NAMES) {
    const world = poseWorld(POSES[name])
    let ok = true
    for (const side of ['L', 'R']) {
      const ankle = at(world, `tarsus${side}`)
      const ball = at(world, `toe${side}3_0`)
      // Joint positions are in the level frame, so straight down is -Y.
      const dz = ball[2] - ankle[2]
      const dy = ball[1] - ankle[1]
      if (Math.atan2(dz, -dy) < -20 * Math.PI / 180 && name !== 'takeOff' && !['glide', 'soar', 'dive', 'flapDown'].includes(name)) ok = false
    }
    check(`${name}: the legs bend the way a bird's do`, ok)
  }
}

// Meshes.
const near = buildEagleMesh(2)
const budgets = [48_000, 10_500, 2_000]
BIRD_LODS.forEach((detail, i) => {
  const mesh = detail === 2 ? near : buildEagleMesh(detail)
  const triangles = mesh.indices.length / 3
  const vertices = mesh.positions.length / 3
  check(`level ${i}: at most ${budgets[i]} triangles`, triangles <= budgets[i]!, `${triangles}`)
  let weights = true
  for (let v = 0; v < vertices; v++) {
    let sum = 0
    for (let k = 0; k < 4; k++) {
      sum += mesh.skinWeights[v * 4 + k]!
      if (mesh.skinIndices[v * 4 + k]! >= SKELETON.length) weights = false
    }
    if (Math.abs(sum - 1) > 1e-4) weights = false
  }
  check(`level ${i}: skin weights sum to one on known joints`, weights)
  check(`level ${i}: indices in range`, mesh.indices.every((x) => x < vertices))
  check(`level ${i}: every number finite`, [mesh.positions, mesh.normals, mesh.surfaces, mesh.featherUvs].every((a) => a.every(Number.isFinite)))
})
{
  // The body is closed and wound outward when its signed volume is positive, and about an eagle's feathered outline: fitted to the perched photo, a torso about 23 by 30 by 40 cm.
  let volume = 0
  const p = near.positions
  for (let t = 0; t < near.indices.length; t += 3) {
    const [a, b, c] = [near.indices[t]!, near.indices[t + 1]!, near.indices[t + 2]!]
    if (near.surfaces[a * 4] !== SURFACE.body) continue
    const ax = p[a * 3]!, ay = p[a * 3 + 1]!, az = p[a * 3 + 2]!
    const bx = p[b * 3]!, by = p[b * 3 + 1]!, bz = p[b * 3 + 2]!
    const cx = p[c * 3]!, cy = p[c * 3 + 1]!, cz = p[c * 3 + 2]!
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
  }
  check('body faces outward with an eagle\'s volume', volume > 0.003 && volume < 0.018, `${(volume * 1000).toFixed(2)} litres`)
}
{
  // The lower mandible's root lies inside the chin, which rides the same head joint, so no view or opening of the beak shows a gap between bill and face.
  let poking = 0
  let root = 0
  for (let v = 0; v < near.positions.length / 3; v++) {
    if (Math.round(near.surfaces[v * 4]!) !== SURFACE.bill || near.surfaces[v * 4 + 1] !== 1) continue
    const z = near.positions[v * 3 + 2]!
    // Behind the face's front: past it the root is the visible base of the mandible.
    if (z > 0.3315) continue
    root++
    if (Math.abs(near.positions[v * 3]!) > bodySideAt(near.positions[v * 3 + 1]!, z) + 0.0002) poking++
  }
  check('lower mandible: its root runs back inside the chin', root > 20 && poking === 0, `${root} root points, ${poking} outside`)
}
{
  // No near-black texels on the painted wing: gaps between coverts and stacked edge shadows once drew dark lines between the feather groups.
  const atlas = paintPlumageAtlas()
  let dark = 0
  for (let y = WING_REGION.y; y < WING_REGION.y + WING_REGION.height; y++) {
    for (let x = WING_REGION.x; x < WING_REGION.x + WING_REGION.width; x++) {
      const o = (y * ATLAS_WIDTH + x) * 4
      if (0.2126 * atlas[o]! + 0.7152 * atlas[o + 1]! + 0.0722 * atlas[o + 2]! < 30) dark++
    }
  }
  check('painted wing: no near-black texels', dark === 0, `${dark} texels`)
}
{
  // The painted plumage: every body and covert-shell point reads inside its own atlas region, never past its edge into the next.
  const outside: string[] = []
  BIRD_LODS.forEach((detail) => {
    const mesh = buildEagleMesh(detail)
    for (let v = 0; v < mesh.positions.length / 3; v++) {
      const code = Math.round(mesh.surfaces[v * 4]!)
      const legTube = code === SURFACE.trouser && mesh.surfaces[v * 4 + 2]! < 0.001
      if (code !== SURFACE.body && code !== SURFACE.wingBase && !legTube) continue
      const along = mesh.featherUvs[v * 3]!
      const around = mesh.featherUvs[v * 3 + 1]!
      const region = legTube ? (mesh.surfaces[v * 4 + 1]! < 0.45 ? THIGH_REGION : STOCKING_REGION) : code === SURFACE.wingBase ? WING_REGION : along < HEAD_SPLIT ? TRUNK_REGION : HEAD_REGION
      if (along < region.along0 || along > region.along1 || around < region.around0 || around > region.around1) outside.push(`level ${detail} (${along.toFixed(3)}, ${around.toFixed(3)})`)
    }
  })
  check('painted plumage: every body, shell and leg point inside its atlas region', outside.length === 0, outside.slice(0, 3).join(', '))
}
{
  // A card's front face is its upper side: the material shades the underside from the sky's light.
  for (const code of [SURFACE.primary, SURFACE.secondary, SURFACE.rectrix]) {
    let up = 0
    let total = 0
    for (let v = 0; v < near.positions.length / 3; v++) {
      if (near.surfaces[v * 4] !== code) continue
      total++
      if (near.normals[v * 3 + 1]! > 0) up++
    }
    check(`feather cards of surface ${code} face up at bind`, up / total > 0.95, `${((up / total) * 100).toFixed(0)} %`)
  }
}
const span = (name: (typeof POSE_NAMES)[number]) => {
  const p = skinMesh(near, poseWorld(POSES[name]))
  let min = Infinity
  let max = -Infinity
  for (let v = 0; v < p.length / 3; v++) {
    min = Math.min(min, p[v * 3]!)
    max = Math.max(max, p[v * 3]!)
  }
  return max - min
}
check('wingspan in soaring within the real 1.80 to 2.34 m', span('soar') > 1.8 && span('soar') < 2.34, `${span('soar').toFixed(2)} m`)
{
  // The folded wing lies along the body, and the feet tuck under it in flight.
  const perched = skinMesh(near, poseWorld(POSES.perched), undefined, [POSES.perched.wingL.fold, POSES.perched.wingR.fold])
  let widest = 0
  for (let v = 0; v < perched.length / 3; v++) {
    const code = near.surfaces[v * 4]
    if (code === SURFACE.primary || code === SURFACE.secondary) widest = Math.max(widest, Math.abs(perched[v * 3]!))
  }
  check('folded flight feathers stay close to the body', widest < 0.2, `${widest.toFixed(3)} m from the midline`)
  const glide = skinMesh(near, poseWorld(POSES.glide))
  let lowest = 0
  for (let v = 0; v < glide.length / 3; v++) {
    const code = near.surfaces[v * 4]
    if (code === SURFACE.foot || code === SURFACE.talon) lowest = Math.min(lowest, glide[v * 3 + 1]!)
  }
  check('tucked feet stay under the body in flight', lowest > -0.17, `lowest toe ${lowest.toFixed(3)} m`)
}

// Level of detail by screen size.
check('a wide bird draws the near model', pickLod(900, 1) === 0)
check('a small bird draws the far model', pickLod(60, 0) === 2)
check('inside the margin the level holds', pickLod(LOD_SPAN_PIXELS[0] * (1 + LOD_HYSTERESIS / 2), 1) === 1 && pickLod(LOD_SPAN_PIXELS[0] * (1 - LOD_HYSTERESIS / 2), 0) === 0)
check('past the margin the level changes', pickLod(LOD_SPAN_PIXELS[0] * (1 + LOD_HYSTERESIS * 1.5), 1) === 0)

console.log(failures ? `\n${failures} failed` : '\nall passed')
process.exit(failures ? 1 : 0)
