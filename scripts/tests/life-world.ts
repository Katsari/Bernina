/**
 * The life system on the real world data, in Node, for `npm run test:life`
 * and `npm run test:animals`: the whole heightmap, forests, houses and
 * streets loaded, the stand-in models read from `public/models/` with
 * gltf-transform instead of the browser's loader, and a context without a
 * renderer, since nothing is drawn.
 */
import { readFileSync } from 'node:fs'
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import draco3d from 'draco3dgltf'
import { BufferAttribute, BufferGeometry, PerspectiveCamera, Scene, type WebGPURenderer } from 'three/webgpu'
import { createFrameUniforms } from '../../app/engine/lighting/frame-uniforms'
import { lifeSite } from '../../app/engine/life/site'
import type { LifeConditions } from '../../app/engine/life/rules'
import { TIERS } from '../../app/engine/render/settings'
import { EngineEvents } from '../../app/engine/systems/events'
import { LifeSystem } from '../../app/engine/systems/life'
import { fitStandIns, type LifeModels } from '../../app/engine/systems/life/models'
import { Streamer } from '../../app/engine/systems/streaming'
import { GroundLayers } from '../../app/engine/systems/ground'
import type { FrameContext, SystemContext } from '../../app/engine/systems/system'
import { loadWorldData } from '../../app/engine/world-data'

declare global {
  // The scripts build has no DOM types; `SystemContext.canvas` only needs the name here.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface HTMLCanvasElement {}
}

async function fetchBytes(path: string): Promise<ArrayBuffer> {
  const buffer = readFileSync(`public${path}`)
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer
}

export const data = await loadWorldData(fetchBytes)
export const field = data.field
export const ground = (x: number, z: number): number => field.sampleHeight(x, z)
export const site = lifeSite({ ...data, buildings: data.buildings, streets: data.streets })

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() })

/** A downloaded model's one mesh as position, normal and colour, as `models/index.ts` reads it in the browser. */
async function readModel(file: string): Promise<BufferGeometry> {
  const doc = await io.read(`public/models/animals/${file}.glb`)
  const primitive = doc.getRoot().listMeshes()[0]!.listPrimitives()[0]!
  const indices = primitive.getIndices()
  const geometry = new BufferGeometry()
  for (const [semantic, name] of [['POSITION', 'position'], ['NORMAL', 'normal'], ['COLOR_0', 'color']] as const) {
    const accessor = primitive.getAttribute(semantic)!
    const count = indices ? indices.getCount() : accessor.getCount()
    const array = new Float32Array(count * 3)
    const element: number[] = []
    for (let i = 0; i < count; i++) {
      accessor.getElement(indices ? indices.getScalar(i) : i, element)
      array.set(element.slice(0, 3), i * 3)
    }
    geometry.setAttribute(name, new BufferAttribute(array, 3))
  }
  return geometry
}

/** The stand-ins the game draws, built the same way. */
export async function standInModels(): Promise<LifeModels> {
  const [ibex, dog, cow, cowPied, eagle] = await Promise.all(['ibex', 'bernese', 'cow', 'cow-b', 'eagle'].map(readModel)) as [BufferGeometry, BufferGeometry, BufferGeometry, BufferGeometry, BufferGeometry]
  return fitStandIns({ ibex, dog, cow, cowPied, eagle })
}

export interface LifeRun {
  life: LifeSystem
  camera: PerspectiveCamera
  frame: FrameContext
  events: EngineEvents
  /** Puts the camera at (x, y, z) looking at the target. */
  look(x: number, y: number, z: number, tx: number, ty: number, tz: number): void
  /** Ticks the system at 5 Hz with twelve frames between, for `seconds`. */
  run(seconds: number): void
}

/** A placed life system, the models given or the stand-ins, on the High tier unless asked. */
export async function startLife(options: { models?: LifeModels; tier?: 'high' | 'ultra'; conditions?: LifeConditions } = {}): Promise<LifeRun> {
  const models = options.models ?? (await standInModels())
  const camera = new PerspectiveCamera(60, 16 / 9, 2, 60_000)
  const events = new EngineEvents()
  const context: SystemContext = {
    renderer: null as unknown as WebGPURenderer,
    precompile: async () => undefined,
    scene: new Scene(),
    camera,
    canvas: null as unknown as HTMLCanvasElement,
    uniforms: createFrameUniforms(),
    events,
    data,
    streaming: new Streamer(),
    heightAt: ground,
    floorAt: ground,
    surfaceAt: ground,
    covered: () => false,
    ground: new GroundLayers(ground),
  }
  const frame: FrameContext = { dt: 1 / 60, time: 0, now: 0, camera, settings: TIERS[options.tier ?? 'high'] }
  const life = new LifeSystem({ enabled: true, heldAt: null, models: async () => models })
  if (options.conditions) life.setConditions(options.conditions)
  // Far above the box, so nothing is near while it places.
  camera.position.set(0, 1e5, 0)
  camera.updateMatrixWorld()
  await life.init(context)
  await life.ready()
  for (let k = 0; k < 400 && !life.placed; k++) life.tick(frame)
  if (!life.placed) throw new Error(`life did not place: ${JSON.stringify(life.stats())}`)
  return {
    life,
    camera,
    frame,
    events,
    look(x, y, z, tx, ty, tz) {
      camera.position.set(x, y, z)
      camera.lookAt(tx, ty, tz)
      camera.updateMatrixWorld()
    },
    run(seconds) {
      for (let t = 0; t < seconds; t += 0.2) {
        life.tick(frame)
        for (let f = 0; f < 12; f++) life.update(frame)
      }
    },
  }
}
