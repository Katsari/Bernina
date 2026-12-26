// Run with `npm run test:track`.
// The WebGPU engine's track system on the real world data, in Node: what it
// draws near a viaduct and at a tunnel mouth, the distance cuts and triangle
// counts, the tube cut it lays for the terrain, the fences once the forests
// arrive, and how it follows `groundChanged`.
import { readFileSync } from 'node:fs'
import { Mesh, PerspectiveCamera, Scene, Vector3, type InstancedMesh, type WebGPURenderer } from 'three/webgpu'
import { toWorld } from '../../app/engine/geo'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { TIERS } from '../../app/engine/render/settings'
import { EngineEvents } from '../../app/engine/systems/events'
import { Streamer } from '../../app/engine/systems/streaming'
import { GroundLayers } from '../../app/engine/systems/ground'
import type { FrameContext, SystemContext } from '../../app/engine/systems/system'
import { TrackSystem } from '../../app/engine/systems/track'
import { RAIL_TOP, TRACK_CHUNK_METRES, TRACK_DISTANCE } from '../../app/engine/systems/track/meshes'
import { passingLoops } from '../../app/engine/track/loops'
import { chainageOfArc } from '../../app/engine/train/layout'
import { LOOP_SPACING } from '../../app/engine/train/timetable'
import { portalFaces } from '../../app/engine/track/portal-faces'
import { polygonMask } from '../../app/engine/terrain/masks'
import { unpack, type PolygonHeader } from '../../app/engine/data/unpack'
import { FORESTS_PATH, openWorld } from '../../app/engine/world-data'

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
const line = data.line
const scene = new Scene()
const camera = new PerspectiveCamera(60, 16 / 9, 2, 60_000)
const uniforms = createFrameUniforms()
const events = new EngineEvents()
const streaming = new Streamer()
const context: SystemContext = {
  // The track system never draws itself; without a renderer it skips the wires' pixel size.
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

function lookAt(x: number, y: number, z: number, tx: number, ty: number, tz: number): void {
  camera.position.set(x, y, z)
  camera.lookAt(tx, ty, tz)
  camera.updateMatrixWorld()
}

/** Ticks until the system settles, at most `limit` ticks; returns the ticks taken. */
function settle(track: TrackSystem, limit = 40): number {
  for (let k = 1; k <= limit; k++) {
    // Ticks are 200 ms apart, so the once-a-second ground follow runs as in the game.
    frame.now += 200
    track.tick(frame)
    if (track.settled()) return k
  }
  return limit
}

const p = new Vector3()
const t = new Vector3()
// Start far outside the box, so init builds nothing.
camera.position.set(data.field.half * 3, 5000, data.field.half * 3)
const track = new TrackSystem()
await track.init(context)
const railway = scene.getObjectByName('railway')
check('the railway is one group in the scene', railway !== undefined)
let stats = track.stats()
check('far outside the box no chunk, portal or mast is drawn', stats.trackChunksNear === 0 && stats.trackChunksFar === 0 && stats.portalsDrawn === 0 && stats.mastsDrawn === 0, JSON.stringify({ near: stats.trackChunksNear, far: stats.trackChunksFar }))
check('a portal on each face of each tunnel, masts along the open line', stats.portals === line.tunnels.length * 2 && Number(stats.masts) > 800, `${stats.portals} portals, ${stats.masts} masts`)
check('every bridge of the line is designed', stats.bridges === line.bridges.length, `${stats.bridges} of ${line.bridges.length}`)

// The Brusio spiral viaduct, the nine-arch stone bridge.
{
  const at = toWorld(46.2538732, 10.1279388, 0)
  let best = 0
  let bestD = Infinity
  line.bridges.forEach((span, i) => {
    line.pointAtChainage((span.start + span.end) / 2, p)
    const d = Math.hypot(p.x - at.x, p.z - at.z)
    if (d < bestD) {
      bestD = d
      best = i
    }
  })
  const span = line.bridges[best]!
  line.pointAtChainage((span.start + span.end) / 2, p)
  line.tangentAtChainage((span.start + span.end) / 2, t)
  lookAt(p.x - t.z * 80, p.y + 5, p.z + t.x * 80, p.x, p.y - 10, p.z)
  const ticks = settle(track)
  stats = track.stats()
  const bridges: Mesh[] = []
  railway?.traverse((c) => {
    if ((c as Mesh).isMesh && c.name.startsWith('bridges-') && c.visible) bridges.push(c as Mesh)
  })
  check('at the Brusio viaduct the system settles', track.settled(), `${ticks} ticks, waiting on ${stats.trackUnsettled}`)
  check('the viaduct is drawn and casts shadows', bridges.length > 0 && bridges.every((m) => m.castShadow), `${bridges.length} bridge meshes`)
  check('its nine arches are designed', Number(stats.viaductArches) >= 9, `${stats.viaductArches} arches on the line`)
  check('near chunks draw sleepers, far ones reach the horizon', Number(stats.trackChunksNear) >= 1 && Number(stats.trackChunksFar) >= 1, `${stats.trackChunksNear} near, ${stats.trackChunksFar} far`)
  const railwayTriangles = Number(stats.trackTriangles) + Number(stats.tunnelTriangles) + Number(stats.wireTriangles)
  check('the railway stays under 400,000 triangles here', railwayTriangles < 400_000, `track ${stats.trackTriangles}, tunnels ${stats.tunnelTriangles}, wires ${stats.wireTriangles}`)
}

// The mouth of the tunnel nearest Alp Grüm.
{
  const faces = portalFaces(line, data.field)
  const grum = toWorld(46.3748, 10.0346, 0)
  let face = faces[0]!
  let bestD = Infinity
  for (const f of faces) {
    line.pointAtChainage(f.chainage, p)
    const d = Math.hypot(p.x - grum.x, p.z - grum.z)
    if (d < bestD) {
      bestD = d
      face = f
    }
  }
  line.pointAtChainage(face.chainage - face.inward * 30, p)
  const mouth = line.pointAtChainage(face.chainage, new Vector3())
  lookAt(p.x, p.y + 4, p.z, mouth.x, mouth.y + 3, mouth.z)
  const ticks = settle(track)
  stats = track.stats()
  check('at a tunnel mouth the system settles', track.settled(), `${ticks} ticks, waiting on ${stats.trackUnsettled}`)
  check('the tube is built', Number(stats.tunnelsBuilt) >= 1 && Number(stats.tunnelTriangles) > 1000, `${stats.tunnelsBuilt} tubes, ${stats.tunnelTriangles} triangles`)
  check('the terrain is cut out of the nearest tube', Number(stats.tubeCut) >= 0 && uniforms.tubeCutSpheres.array.some((s) => (s as { w: number }).w > 0), `tube ${stats.tubeCut}`)
  const mouths = railway?.getObjectByName('tunnel-mouths') as InstancedMesh | undefined
  check('the built tube has no dark mouth, the others do', mouths !== undefined && mouths.count === line.tunnels.length * 2 - 2 * Number(stats.tunnelsBuilt), `${mouths?.count} mouths`)
  check('the portals are drawn', Number(stats.portalsDrawn) >= 2, `${stats.portalsDrawn}`)
}

// The ground under the line changes: the chunk there is rebuilt on the next tick.
{
  const s = line.chainageLength / 2
  line.pointAtChainage(s, p)
  lookAt(p.x, p.y + 20, p.z, p.x + 10, p.y, p.z)
  settle(track)
  events.emit('groundChanged', { x0: p.x - 10, z0: p.z - 10, x1: p.x + 10, z1: p.z + 10 })
  check('a ground change waits for the tick', !track.settled())
  const ticks = settle(track)
  check('after it the system settles again', track.settled(), `${ticks} ticks`)
}

// A heightmap tile arrives round the camera: every chunk it covers is rebuilt, a few a tick, and none leaves the view meanwhile.
{
  const s = line.chainageLength / 3
  line.pointAtChainage(s, p)
  lookAt(p.x, p.y + 30, p.z, p.x + 10, p.y, p.z)
  settle(track)
  const drawn = () => scene.getObjectByName('track')!.children.filter((c) => c.name.startsWith('track-') && c.visible && ((c as Mesh).geometry.getIndex()?.count ?? 0) > 0).map((c) => c.name)
  const before = drawn()
  frame.now += 2000
  events.emit('groundChanged', { x0: p.x - 3000, z0: p.z - 3000, x1: p.x + 3000, z1: p.z + 3000 })
  const hidden: string[] = []
  let ticks = 0
  for (; ticks < 40 && (ticks === 0 || !track.settled()); ticks++) {
    track.tick(frame)
    frame.now += 200
    for (const name of before) if (!drawn().includes(name) && !hidden.includes(name)) hidden.push(name)
  }
  check('a tile of new ground rebuilds its chunks over several ticks', ticks > 1 && track.settled(), `${before.length} chunks drawn, ${ticks} ticks`)
  check('and no drawn chunk disappears while it waits', hidden.length === 0, hidden.join(', '))
}

// Every passing loop: its rails on a widened bed, masts outside both tracks, its own wires.
{
  const loops = passingLoops(line)
  const loop = loops.loops[Math.floor(loops.loops.length / 2)]!
  const chainage = chainageOfArc(line, loop.crossing)
  line.pointAtChainage(chainage, p)
  line.tangentAtChainage(chainage, t)
  lookAt(p.x - t.x * 60, p.y + 25, p.z - t.z * 60, p.x, p.y, p.z)
  settle(track)
  const len = Math.hypot(t.x, t.z)
  const right = new Vector3(-t.z / len, 0, t.x / len)
  const chunk = scene.getObjectByName(`track-${Math.floor(chainage / TRACK_CHUNK_METRES)}`) as Mesh
  const pos = chunk.geometry.getAttribute('position')
  const q = new Vector3()
  let onLoop = 0
  let bedEdge = 0
  for (let i = 0; i < pos.count; i++) {
    q.fromBufferAttribute(pos, i).add(chunk.position)
    const along = (q.x - p.x) * t.x / len + (q.z - p.z) * t.z / len
    if (Math.abs(along) > 20) continue
    const across = ((q.x - p.x) * right.x + (q.z - p.z) * right.z) * loop.side
    const up = q.y - p.y
    if (Math.abs(across - LOOP_SPACING) < 0.8 && Math.abs(up - RAIL_TOP) < 0.02) onLoop++
    if (across > LOOP_SPACING + 1) bedEdge++
  }
  const wires = scene.getObjectsByProperty('name', 'loop-wires').length
  check('a passing loop has its rails on a bed widened to hold them', onLoop > 0 && bedEdge > 0 && Math.abs(loops.sideAt(chainage)) === LOOP_SPACING, `${onLoop} rail head vertices at ${LOOP_SPACING} m, ${bedEdge} bed vertices past them`)
  check('every passing loop has its own wires', wires === loops.loops.length, `${wires} of ${loops.loops.length}`)
}

// Leaving the line: nothing is drawn past the track distance.
{
  lookAt(data.field.half * 3, 5000, data.field.half * 3, 0, 0, 0)
  settle(track)
  stats = track.stats()
  check(`past ${TRACK_DISTANCE} m nothing is drawn`, stats.trackChunksNear === 0 && stats.trackChunksFar === 0 && stats.mastsDrawn === 0 && stats.tunnelsBuilt === 0, JSON.stringify({ near: stats.trackChunksNear, far: stats.trackChunksFar, masts: stats.mastsDrawn, tubes: stats.tunnelsBuilt }))
}

// Fences wait for the forests, then follow the pastures near Bernina Suot.
{
  check('no fences before the forests arrive', stats.fenceMetres === 0)
  data.forest = polygonMask(unpack<PolygonHeader>(await fetchBytes(FORESTS_PATH)), data.field)
  const suot = toWorld(46.4320, 9.9955, 0)
  lookAt(suot.x, data.field.sampleHeight(suot.x, suot.z) + 30, suot.z, suot.x + 100, 1900, suot.z)
  check('a new forest mask unsettles the system until the fences are planned', !track.settled())
  settle(track)
  stats = track.stats()
  check('fences are planned along the pastures', Number(stats.fenceMetres) > 2000, `${stats.fenceMetres} m`)
  check('and drawn near the camera only', Number(stats.fencesDrawn) > 0, `${stats.fencesDrawn} segments`)
}

track.dispose()
check('dispose takes the railway out of the scene', scene.getObjectByName('railway') === undefined)
check('and clears the tube cut', uniforms.tubeCutSpheres.array.every((s) => (s as { w: number }).w === 0))
events.emit('groundChanged', { x0: 0, z0: 0, x1: 1, z1: 1 })
check('and stops listening to the ground', track.stats().trackTriangles === undefined)
uniforms.dispose()

if (failures > 0) {
  console.log(`${failures} failure(s)`)
  process.exit(1)
}
console.log('track system: all checks passed')
