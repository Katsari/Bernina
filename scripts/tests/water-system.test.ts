// Run with `npm run test:water`.
// The WebGPU engine's water system on the real world data, in Node: what it
// builds, how it follows `groundChanged`, which streams it draws, and the
// banks it builds near the camera.
import { readFileSync } from 'node:fs'
import { Mesh, PerspectiveCamera, Scene, type WebGPURenderer } from 'three/webgpu'
import { toWorld } from '../../app/engine/geo'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { TIERS } from '../../app/engine/render/settings'
import { EngineEvents } from '../../app/engine/systems/events'
import { Streamer } from '../../app/engine/systems/streaming'
import { GroundLayers } from '../../app/engine/systems/ground'
import type { FrameContext, SystemContext } from '../../app/engine/systems/system'
import { WaterSystem } from '../../app/engine/systems/water'
import { openWorld } from '../../app/engine/world-data'
import { ATLAS_METRES } from '../../app/engine/water/depth-atlas'

declare global {
  // The scripts build has no DOM types; `SystemContext.canvas` only needs the name here.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface HTMLCanvasElement {}
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? '  ' + detail : ''}`)
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

const data = await openWorld(fetchBytes, { x: 0, z: 0 }, true)
const scene = new Scene()
const camera = new PerspectiveCamera(60, 16 / 9, 2, 60_000)
const uniforms = createFrameUniforms()
const events = new EngineEvents()
const streaming = new Streamer()
const context: SystemContext = {
  // The water system never draws itself; the renderer is only passed along.
  renderer: null as unknown as WebGPURenderer,
  precompile: async () => undefined,
  scene,
  camera,
  canvas: null as unknown as HTMLCanvasElement,
  uniforms,
  events,
  data,
  streaming,
  heightAt: (x, z) => data.field.sampleHeight(x, z),
  floorAt: (x, z) => data.field.sampleHeight(x, z),
  surfaceAt: (x, z) => data.field.sampleHeight(x, z),
  covered: () => false,
  ground: new GroundLayers((x, z) => data.field.sampleHeight(x, z)),
}
const frame: FrameContext = { dt: 1 / 60, time: 0, now: 0, camera, settings: TIERS.high }
const water = new WaterSystem()
await water.init(context)

const group = scene.getObjectByName('water')
const meshes = (group?.children ?? []).filter((c): c is Mesh => (c as Mesh).isMesh)
const lakes = meshes.find((m) => m.name === 'lakes')
const rivers = meshes.filter((m) => m.name.startsWith('river-') && m.name !== 'river-banks')
check('the water is one group in the scene', group !== undefined)
check('every lake is in one mesh', lakes !== undefined && Number(water.stats().waterLakeTriangles) > 1000, `${water.stats().waterLakes} lakes, ${water.stats().waterLakeTriangles} triangles`)
check('every river and stream ribbon has a mesh', rivers.length === data.ribbons.length, `${rivers.length} of ${data.ribbons.length}`)
check('lakes and rivers take the sun\'s shadows and cast none', [lakes!, ...rivers].every((m) => m.receiveShadow && !m.castShadow))
check('lakes draw before rivers among the blended meshes', rivers.every((r) => r.renderOrder > lakes!.renderOrder))
check('lakes and rivers share one material each', new Set(rivers.map((r) => r.material)).size === 1 && rivers[0]!.material !== lakes!.material)
check('the atlas is uploaded once at the start', water.stats().waterAtlasUploads === 1 && water.stats().waterAtlas === `${data.atlas.width}x${data.atlas.height}`, String(water.stats().waterAtlas))

// Far from every stream, none is drawn; the valley rivers always are.
function place(lat: number, lon: number, above: number): void {
  const at = toWorld(lat, lon, 0)
  camera.position.set(at.x, data.field.sampleHeight(at.x, at.z) + above, at.z)
  camera.updateMatrixWorld()
}
const streams = data.ribbons.filter((r) => r.chunk >= 0).length
place(46.4320, 9.9955, 60)
water.tick(frame)
const nearStreams = Number(water.stats().waterRivers)
check('near Bernina Suot the valley rivers and the streams round it are drawn', nearStreams > data.ribbons.length - streams && nearStreams < data.ribbons.length, `${nearStreams} of ${data.ribbons.length}`)
camera.position.set(data.field.half * 3, 5000, data.field.half * 3)
water.tick(frame)
check('far outside the box only the valley rivers are drawn', Number(water.stats().waterRivers) === data.ribbons.length - streams, `${water.stats().waterRivers}`)

// The ground under a river drops: the atlas is uploaded again and the river follows it down.
{
  const ribbon = data.ribbons.find((r) => r.chunk < 0 && r.widths.length > 200)!
  const s = Math.floor(ribbon.widths.length / 2)
  const cx = ribbon.centres[s * 2]!
  const cz = ribbon.centres[s * 2 + 1]!
  const position = ribbon.geometry.getAttribute('position')
  const before = position.getY(s * 2)
  const field = data.field
  const px = Math.round((cx + field.half) / field.metresPerPixel)
  const pz = Math.round((cz + field.half) / field.metresPerPixel)
  const reach = 6
  for (let z = pz - reach; z <= pz + reach; z++) for (let x = px - reach; x <= px + reach; x++) field.heights[z * field.size + x]! -= 5
  field.refreshDiagonals(px - reach, pz - reach, px + reach, pz + reach)
  const box = reach * field.metresPerPixel
  events.emit('groundChanged', { x0: cx - box, z0: cz - box, x1: cx + box, z1: cz + box })
  check('a ground change waits for the streamer', position.getY(s * 2) === before && !water.settled())
  streaming.run()
  const after = position.getY(s * 2)
  check('after a streaming step the river lies on the lower ground', after < before - 2, `${before.toFixed(1)} to ${after.toFixed(1)} m in ${ribbon.name}`)
}
{
  const lake = data.atlas.rects[0]!
  const uploads = Number(water.stats().waterAtlasUploads)
  const x = lake.x0 + (lake.w * ATLAS_METRES) / 2
  const z = lake.z0 + (lake.h * ATLAS_METRES) / 2
  events.emit('groundChanged', { x0: x - 50, z0: z - 50, x1: x + 50, z1: z + 50 })
  events.emit('groundChanged', { x0: x - 20, z0: z - 20, x1: x + 80, z1: z + 80 })
  streaming.run()
  check('two overlapping changes over a lake are joined and uploaded once', Number(water.stats().waterAtlasUploads) === uploads + 1, `${uploads} to ${water.stats().waterAtlasUploads}`)
}

// Banks and stones near the camera are built through the streamer, then the system settles.
{
  place(46.4320, 9.9955, 60)
  let frames = 0
  for (; frames < 2000; frames++) {
    if (frames % 12 === 0) water.tick(frame)
    streaming.run()
    if (frames > 12 && water.settled()) break
  }
  const stats = water.stats()
  check('banks and stones are built near Bernina Suot', Number(stats.bankTriangles) > 1000 && Number(stats.bankStones) > 50, `${stats.bankTriangles} triangles, ${stats.bankStones} stones`)
  check('then the water settles', water.settled(), `${frames} frames`)
}

// The lake ripples drift with the wind, by summed steps.
{
  uniforms.windDirection.value.set(1, 0)
  uniforms.windStrength.value = 0.5
  for (let k = 0; k < 60; k++) water.update(frame)
  uniforms.windDirection.value.set(0, 1)
  for (let k = 0; k < 60; k++) water.update(frame)
  const [x, z] = water.lakeDrift
  check('the lake ripples drift downwind', x! > 0.3 && z! > 0.3, `${x!.toFixed(2)}, ${z!.toFixed(2)} m`)
}

water.dispose()
check('dispose takes the water out of the scene', scene.getObjectByName('water') === undefined)
events.emit('groundChanged', { x0: 0, z0: 0, x1: 1, z1: 1 })
check('and stops listening to the ground', water.stats().waterAtlas === undefined)
uniforms.dispose()

if (failures > 0) {
  console.log(`${failures} failure(s)`)
  process.exit(1)
}
console.log('water system: all checks passed')
