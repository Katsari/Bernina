/**
 * Picks the WebGPU adapter and makes the device the engine runs on. Browsers
 * give a device only the limits it asks for; a compatibility-level device
 * gets none in the vertex stage, which breaks every GPU-driven draw. So the
 * device asks for a core adapter, else a compatibility-level one, and for
 * `ENGINE_LIMITS` by name.
 */

/** The parts of WebGPU's types read here; the project has no WebGPU type package. */
export interface GpuAdapterLike {
  readonly features: ReadonlySet<string>
  readonly limits: object
  requestDevice(descriptor: { requiredFeatures: string[]; requiredLimits: Record<string, number> }): Promise<GpuDeviceLike>
}

export interface GpuDeviceLike {
  readonly features: ReadonlySet<string>
  readonly limits: object
  readonly queue: { onSubmittedWorkDone(): Promise<void> }
  addEventListener(type: 'uncapturederror', listener: (event: { error?: { message?: string } }) => void): void
  createTexture(descriptor: TextureDescriptor): { textureBindingViewDimension?: string }
  destroy(): void
}

export interface TextureDescriptor {
  dimension?: string
  size: { depthOrArrayLayers?: number } | number[]
  textureBindingViewDimension?: string
}

export interface GpuLike {
  requestAdapter(options: { powerPreference: 'high-performance'; featureLevel?: 'compatibility' }): Promise<GpuAdapterLike | null>
}

/**
 * The limits the engine is built and tested against: WebGPU's core defaults
 * for every limit a compatibility-level device lowers. Foliage, rocks,
 * impostors and grass read up to 3 storage buffers in the vertex stage.
 */
export const ENGINE_LIMITS: Readonly<Record<string, number>> = {
  maxStorageBuffersInVertexStage: 8,
  maxStorageBuffersInFragmentStage: 8,
  maxStorageBuffersPerShaderStage: 8,
  maxStorageTexturesInVertexStage: 4,
  maxStorageTexturesInFragmentStage: 4,
  maxStorageTexturesPerShaderStage: 4,
  maxUniformBufferBindingSize: 65536,
  maxColorAttachments: 8,
  maxInterStageShaderVariables: 16,
  maxTextureDimension1D: 8192,
  maxTextureDimension2D: 8192,
  maxComputeInvocationsPerWorkgroup: 256,
  maxComputeWorkgroupSizeX: 256,
  maxComputeWorkgroupSizeY: 256,
  maxComputeWorkgroupStorageSize: 16384,
}

/** A core device has every core feature and limit; a compatibility-level one lacks this feature. */
export const CORE_FEATURE = 'core-features-and-limits'

export class GpuUnsupportedError extends Error {
  override readonly name = 'GpuUnsupportedError'
}

export type LimitRequest = { ok: true; limits: Record<string, number> } | { ok: false; reason: string }

function limitOf(limits: object, name: string): number | undefined {
  const value = (limits as Record<string, unknown>)[name]
  return typeof value === 'number' ? value : undefined
}

/**
 * The `requiredLimits` to ask of an adapter. A limit the browser does not
 * name is left out, because asking for an unknown limit fails the request;
 * such a browser only has the older, wider limit, which is checked instead.
 */
export function requestLimits(adapterLimits: object, needed: Readonly<Record<string, number>> = ENGINE_LIMITS): LimitRequest {
  const limits: Record<string, number> = {}
  for (const [name, need] of Object.entries(needed)) {
    const has = limitOf(adapterLimits, name)
    if (has === undefined) continue
    if (has < need) return { ok: false, reason: `the GPU allows ${has} for ${name}, the game needs ${need}` }
    limits[name] = need
  }
  return { ok: true, limits }
}

/**
 * `auto` takes a core adapter, else a compatibility-level one. The test
 * seams: `compatibility` takes a compatibility-level device without the core
 * feature, as some GPU drivers give; `none` acts as a browser without WebGPU.
 */
export type DeviceMode = 'auto' | 'compatibility' | 'none'

export interface EngineDevice {
  device: GpuDeviceLike
  /** A compatibility-level device: some texture views and shader forms are refused, see `exposeBindingViewDimension` and `render/compat-gather.ts`. */
  compatibility: boolean
}

/** What a texture may be bound as, when a browser does not report it: WebGPU's default for the descriptor. */
export function bindingViewDimension(descriptor: TextureDescriptor): string {
  if (descriptor.textureBindingViewDimension) return descriptor.textureBindingViewDimension
  if (descriptor.dimension === '1d' || descriptor.dimension === '3d') return descriptor.dimension
  const layers = Array.isArray(descriptor.size) ? (descriptor.size[2] ?? 1) : (descriptor.size.depthOrArrayLayers ?? 1)
  return layers > 1 ? '2d-array' : '2d'
}

/**
 * Gives each new texture its `textureBindingViewDimension` where the browser
 * leaves it out. three.js makes mipmaps through a 2D array view when it is
 * missing, which a compatibility-level device refuses for a 2D texture.
 */
export function exposeBindingViewDimension(device: Pick<GpuDeviceLike, 'createTexture'>): void {
  const create = device.createTexture.bind(device)
  device.createTexture = (descriptor) => {
    const texture = create(descriptor)
    if (texture.textureBindingViewDimension === undefined) Object.defineProperty(texture, 'textureBindingViewDimension', { value: bindingViewDimension(descriptor) })
    return texture
  }
}

/**
 * The device for the engine, from a high-performance adapter, with
 * `ENGINE_LIMITS` asked for by name.
 * @throws GpuUnsupportedError when the browser has no WebGPU, no adapter,
 * or too low a limit.
 */
export async function requestEngineDevice(gpu: GpuLike | undefined, mode: DeviceMode = 'auto'): Promise<EngineDevice> {
  if (!gpu || mode === 'none') throw new GpuUnsupportedError('this browser has no WebGPU')
  const core = mode === 'auto' ? await gpu.requestAdapter({ powerPreference: 'high-performance' }) : null
  const adapter = core ?? (await gpu.requestAdapter({ powerPreference: 'high-performance', featureLevel: 'compatibility' }))
  if (!adapter) throw new GpuUnsupportedError('no WebGPU adapter')
  const request = requestLimits(adapter.limits)
  if (!request.ok) throw new GpuUnsupportedError(request.reason)
  const features = [...adapter.features].filter((name) => mode === 'auto' || name !== CORE_FEATURE)
  let device: GpuDeviceLike
  try {
    device = await adapter.requestDevice({ requiredFeatures: features, requiredLimits: request.limits })
  } catch (error) {
    throw new GpuUnsupportedError(`the GPU refused the device: ${error instanceof Error ? error.message : String(error)}`)
  }
  // A browser without compatibility-level adapters gives a core one first; it may not name the core feature.
  const compatibility = core === null && !device.features.has(CORE_FEATURE)
  if (compatibility) exposeBindingViewDimension(device)
  return { device, compatibility }
}
