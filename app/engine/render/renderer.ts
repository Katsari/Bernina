/**
 * The one place a `WebGPURenderer` is made. It runs on the device from
 * `requestEngineDevice`; a browser that cannot give one gets a
 * `GpuUnsupportedError`, never the WebGL2 backend, which cannot run the
 * GPU-driven foliage. WebGL2 runs only when asked for by name.
 */
import { WebGPURenderer, NoToneMapping } from 'three/webgpu'
import { requestEngineDevice, type DeviceMode, type GpuLike } from './gpu-device'
import { GpuPacer } from './gpu-pacer'
import { installCompatibilityGather } from './compat-gather'
import { installPlainSamples } from './plain-samples'
import type { Backend, BackendChoice } from './settings'

export interface GpuRenderer {
  renderer: WebGPURenderer
  backend: Backend
  /** Vendor, architecture and description as the adapter reports them; empty on WebGL2. */
  adapter: string
  /** GPU timestamp queries work: WebGPU `timestamp-query` or WebGL2 `EXT_disjoint_timer_query_webgl2`. */
  timestamps: boolean
  /** Uncaptured WebGPU errors so far, the first few kept whole; each one is a broken draw or pass. */
  readonly errors: { count: number; first: string[] }
  /** A compatibility-level WebGPU device, which refuses some texture views and shader forms. */
  compatibility: boolean
  /** The device's storage buffer limit in the vertex stage; 0 on WebGL2. */
  vertexStorageBuffers: number
  /** Skips frames while the GPU is more than a frame or two behind. */
  pacer: GpuPacer
  dispose(): void
}

/** The parts of WebGPU's adapter info read here; the project has no WebGPU type package. */
interface AdapterInfo {
  vendor: string
  architecture: string
  description: string
}

interface BackendInternals {
  isWebGPUBackend?: boolean
  device?: { features?: ReadonlySet<string>; adapterInfo?: AdapterInfo }
  disjoint?: unknown
  compatibilityMode?: boolean | null
}

const KEPT_ERRORS = 5

/** @throws GpuUnsupportedError when the browser cannot run the engine on WebGPU. */
export async function createGpuRenderer(canvas: HTMLCanvasElement, options: { backend: BackendChoice; timestamps: boolean; deviceMode?: DeviceMode }): Promise<GpuRenderer> {
  installPlainSamples()
  const errors = { count: 0, first: [] as string[] }
  const made = options.backend === 'webgl2' ? null : await requestEngineDevice((navigator as { gpu?: GpuLike }).gpu, options.deviceMode)
  const device = made?.device ?? null
  if (made?.compatibility) installCompatibilityGather()
  device?.addEventListener('uncapturederror', (event) => {
    errors.count++
    if (errors.first.length < KEPT_ERRORS) errors.first.push(event.error?.message ?? 'unknown WebGPU error')
  })
  const renderer = new WebGPURenderer({
    canvas,
    antialias: false,
    forceWebGL: device === null,
    device: device ?? undefined,
    trackTimestamp: options.timestamps,
    powerPreference: 'high-performance',
  })
  await renderer.init()
  const backend = renderer.backend as unknown as BackendInternals
  // three.js takes a device without the core feature's name for a compatibility one, as a browser that does not name it may give.
  if (made) backend.compatibilityMode = made.compatibility
  // The tone map pass (`passes/tone-map.ts`) tone maps with AgX; the output transform only encodes sRGB.
  renderer.toneMapping = NoToneMapping
  renderer.setPixelRatio(1)

  const webgpu = backend.isWebGPUBackend === true
  const info = backend.device?.adapterInfo
  const vertexStorage = device ? (device.limits as { maxStorageBuffersInVertexStage?: number; maxStorageBuffersPerShaderStage?: number }) : null
  return {
    renderer,
    backend: webgpu ? 'webgpu' : 'webgl2',
    adapter: info ? [info.vendor, info.architecture, info.description].filter(Boolean).join(' ') : '',
    timestamps: options.timestamps && (webgpu ? backend.device?.features?.has('timestamp-query') === true : backend.disjoint != null),
    errors,
    compatibility: made?.compatibility ?? false,
    pacer: new GpuPacer(device?.queue ?? null),
    vertexStorageBuffers: vertexStorage ? (vertexStorage.maxStorageBuffersInVertexStage ?? vertexStorage.maxStorageBuffersPerShaderStage ?? 0) : 0,
    dispose() {
      renderer.setAnimationLoop(null)
      renderer.dispose()
      device?.destroy()
    },
  }
}
