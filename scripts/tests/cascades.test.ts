// Run with `npm run test:render`.
// The sun's cascades in Node: the fit is a fixed-size sphere per cascade,
// snapped to whole texels, so over a slow pan and a slow flight a fixed point
// on the ground keeps the same place inside its shadow texel from frame to
// frame, and a shadow edge does not crawl. The stock `CSMShadowNode` is
// measured the same way for comparison.
import { DirectionalLight, Matrix4, PerspectiveCamera, Scene, Vector3, Vector4, WebGPUCoordinateSystem, type NodeFrame } from 'three/webgpu'
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js'
import { casterReach, cascadeSpheres, HIGHEST_CASTER_Y, MAX_CASTER_REACH, sliceSphere, StableCascades } from '../../app/engine/lighting/cascades'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { TIERS } from '../../app/engine/render/settings'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

// A slice's sphere holds all eight corners, whatever the slice.
{
  let worst = 0
  for (const [near, far] of [[2, 300], [300, 1200], [1200, 3000], [10, 5000]] as const) {
    const tanHalfY = Math.tan((60 * Math.PI) / 360)
    const aspect = 16 / 9
    const { depth, radius } = sliceSphere(near, far, tanHalfY, aspect)
    for (const d of [near, far]) {
      const x = d * tanHalfY * aspect
      const y = d * tanHalfY
      worst = Math.max(worst, Math.hypot(x, y, d - depth) - radius)
    }
  }
  check('a cascade sphere holds every corner of its slice', worst < 1e-6, `worst overshoot ${worst.toExponential(1)} m`)
}

const high = TIERS.high
const breaks = [0.2, 0.5, 1]
const spheres = cascadeSpheres(breaks, 2, high.shadowDistance, Math.tan((60 * Math.PI) / 360), 16 / 9)
check('cascade spheres grow outward', spheres.every((s, i) => i === 0 || s.radius > spheres[i - 1]!.radius), spheres.map((s) => s.radius.toFixed(0)).join(', '))
check(
  'casters reach from the highest ground, capped',
  casterReach(800, 0.2) === Math.min(MAX_CASTER_REACH, (HIGHEST_CASTER_Y - 800) / 0.2) && casterReach(800, 0.9) < casterReach(800, 0.3) && casterReach(800, -0.1) === MAX_CASTER_REACH,
  `${casterReach(800, 0.2).toFixed(0)} m at 12 degrees, ${casterReach(800, 0.9).toFixed(0)} m at noon`,
)

interface CascadeInternals {
  _init(builder: { camera: PerspectiveCamera; renderer: { coordinateSystem: number; reversedDepthBuffer: boolean } }): void
  updateBefore(frame: NodeFrame): unknown
  lights: { matrixWorld: Matrix4; shadow: { matrix: Matrix4; mapSize: { width: number }; camera: { right: number; left: number }; needsUpdate: boolean; autoUpdate: boolean; updateMatrices(light: unknown): void } }[]
}

/** A sun 20 degrees up in the south-west, and a camera 300 m above the valley. */
function makeScene() {
  const sun = new DirectionalLight()
  // The cascades add their own lights next to the sun.
  new Scene().add(sun, sun.target)
  const toSun = new Vector3(-0.6, Math.tan((20 * Math.PI) / 180), 0.5).normalize()
  sun.shadow.mapSize.set(high.shadowMapSize, high.shadowMapSize)
  const camera = new PerspectiveCamera(60, 16 / 9, 2, 60_000)
  camera.position.set(1200, 1300, -800)
  camera.updateMatrixWorld()
  const place = () => {
    sun.target.position.copy(camera.position)
    sun.position.copy(toSun).multiplyScalar(6000).add(camera.position)
    sun.updateMatrixWorld()
    sun.target.updateMatrixWorld()
  }
  place()
  return { sun, camera, place, toSun }
}

/**
 * Moves the camera for 0.5 s at 60 fps and returns, for each cascade, the
 * largest change in where a fixed ground point falls inside its texel, and
 * whether the map's width changed. `move` advances the camera one frame.
 */
function drift(make: (sun: DirectionalLight) => CascadeInternals, move: (camera: PerspectiveCamera, frame: number) => void): { shift: number[]; resized: boolean; peakMissed: number } {
  const { sun, camera, place, toSun } = makeScene()
  const node = make(sun)
  node._init({ camera, renderer: { coordinateSystem: WebGPUCoordinateSystem, reversedDepthBuffer: false } })
  const points: Vector3[] = []
  const texelOf = (i: number, p: Vector3) => {
    const light = node.lights[i]!
    light.shadow.updateMatrices(light)
    const v = new Vector4(p.x, p.y, p.z, 1).applyMatrix4(light.shadow.matrix)
    const size = light.shadow.mapSize.width
    return { u: v.x * size, v: v.y * size }
  }
  const widths = () => node.lights.map((l) => l.shadow.camera.right - l.shadow.camera.left)
  node.updateBefore({ frameId: 0 } as NodeFrame)
  const startWidths = widths()
  // A ground point inside each cascade, straight ahead at the sphere's depth.
  const ahead = new Vector3(0, 0, -1).transformDirection(camera.matrixWorld)
  for (const s of cascadeSpheres(breaks, camera.near, high.shadowDistance, Math.tan((camera.fov * Math.PI) / 360), camera.aspect)) {
    points.push(camera.position.clone().addScaledVector(ahead, s.depth * 0.5).setY(900))
  }
  const before = points.map((p, i) => texelOf(i, p))
  // A summit at 3,000 m toward the sun from each point, whose shadow falls on it.
  const peaks = points.map((p) => p.clone().addScaledVector(toSun, (3000 - p.y) / toSun.y))
  const view = new Vector3()
  let peakMissed = 0
  for (let f = 1; f <= 30; f++) {
    move(camera, f)
    camera.updateMatrixWorld()
    place()
    node.updateBefore({ frameId: f } as NodeFrame)
    peaks.forEach((peak, i) => {
      const light = node.lights[i]!
      light.shadow.updateMatrices(light)
      const c = light.shadow.camera as unknown as { matrixWorldInverse: Matrix4; near: number; far: number }
      view.copy(peak).applyMatrix4(c.matrixWorldInverse)
      if (-view.z < c.near || -view.z > c.far) peakMissed++
    })
  }
  const after = points.map((p, i) => texelOf(i, p))
  const fraction = (a: number) => a - Math.round(a)
  const shift = before.map((b, i) => {
    const a = after[i]!
    // The map may move by whole texels; only a part of a texel is a crawl.
    const du = Math.abs(fraction(a.u - b.u))
    const dv = Math.abs(fraction(a.v - b.v))
    return Math.max(du, dv)
  })
  const resized = widths().some((w, i) => Math.abs(w - startWidths[i]!) > 1e-6)
  return { shift, resized, peakMissed }
}

const uniforms = createFrameUniforms()
const stable = (sun: DirectionalLight) =>
  new StableCascades(sun, { cascades: 3, distance: high.shadowDistance, staggered: false }, uniforms) as unknown as CascadeInternals
const stock = (sun: DirectionalLight) => {
  const node = new CSMShadowNode(sun, { cascades: 3, maxFar: high.shadowDistance, mode: 'practical', lightMargin: 1500 })
  node.fade = true
  return node as unknown as CascadeInternals
}
/** A slow pan: 10 degrees a second round the vertical. */
const pan = (camera: PerspectiveCamera) => camera.rotateOnWorldAxis(new Vector3(0, 1, 0), (10 * Math.PI) / 180 / 60)
/** A slow flight: 40 m/s ahead, climbing and banking a little. */
const fly = (camera: PerspectiveCamera, f: number) => {
  camera.translateZ(-40 / 60)
  camera.translateY(3 / 60)
  camera.rotateZ(Math.sin(f / 10) * 0.002)
}

for (const [name, move] of [['slow pan', pan], ['slow flight', fly]] as const) {
  const ours = drift(stable, move)
  const theirs = drift(stock, move)
  check(
    `${name}: over 0.5 s a fixed ground point keeps its place inside the shadow texel in every cascade, and no map changes size`,
    ours.shift.every((s) => s < 1e-3) && !ours.resized,
    `drift ${ours.shift.map((s) => s.toFixed(4)).join(', ')} texels; stock CSMShadowNode ${theirs.shift.map((s) => s.toFixed(4)).join(', ')}${theirs.resized ? ', resized' : ''}`,
  )
  check(
    `${name}: a summit toward the sun that shades each cascade is drawn into its map on every frame`,
    ours.peakMissed === 0,
    `missed ${ours.peakMissed} of 90 cascade frames; stock CSMShadowNode missed ${theirs.peakMissed}`,
  )
}

// Past the first, cascades take turns redrawing when asked.
{
  const { sun, camera } = makeScene()
  const node = new StableCascades(sun, { cascades: 3, distance: high.shadowDistance, staggered: true }, uniforms) as unknown as CascadeInternals
  node._init({ camera, renderer: { coordinateSystem: WebGPUCoordinateSystem, reversedDepthBuffer: false } })
  const drawn: string[] = []
  for (let f = 0; f < 4; f++) {
    node.updateBefore({ frameId: f } as NodeFrame)
    drawn.push(node.lights.map((l) => (l.shadow.autoUpdate || l.shadow.needsUpdate ? 1 : 0)).join(''))
  }
  check('the first cascade redraws every frame, the others take turns', drawn.join() === '101,110,101,110', drawn.join())
}

// A resize refits the cascades.
{
  const { sun, camera } = makeScene()
  const node = stable(sun)
  node._init({ camera, renderer: { coordinateSystem: WebGPUCoordinateSystem, reversedDepthBuffer: false } })
  node.updateBefore({ frameId: 0 } as NodeFrame)
  const wide = node.lights[2]!.shadow.camera.right
  camera.aspect = 1
  camera.updateProjectionMatrix()
  node.updateBefore({ frameId: 1 } as NodeFrame)
  check('a new aspect refits the cascades', node.lights[2]!.shadow.camera.right < wide, `${wide.toFixed(0)} m to ${node.lights[2]!.shadow.camera.right.toFixed(0)} m`)
}

uniforms.dispose()
console.log(failures ? `\n${failures} failed` : '\nall passed')
process.exit(failures ? 1 : 0)
