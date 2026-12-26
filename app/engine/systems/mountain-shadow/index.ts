/**
 * The shadows of the peaks over the whole box as a world-fixed map in the
 * frame uniforms, so a ridge's shadow lies still on the ground and reaches
 * across valleys far beyond the cascaded shadow maps. The sun reads it
 * (`lighting/cascades.ts`); materials never sample it themselves.
 *
 * A new map is baked off the main thread when the sun has turned half a
 * degree or new heights have arrived, and cross-faded in over the old one,
 * so shadows creep instead of jumping.
 */
import { ClampToEdgeWrapping, DataTexture, LinearFilter, RGFormat, UnsignedByteType } from 'three/webgpu'
import { CHUNK_PIXELS } from '../../terrain/chunk-build'
import { SHADOW_MAP_SIZE, ShadowBaker, type SunDirection } from '../../terrain/mountain-shadow'
import type { ShadowBakeSource } from '../../terrain/shadow-bake'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import type { FrameContext, System, SystemContext } from '../system'
import type { Streamer } from '../streaming'

/** Degrees the sun turns before a new bake. The flowing day turns it about 0.15 degrees a second, so a bake every 3 s or so. */
const TURN_DEGREES = 0.5
/** Seconds of the cross-fade to a new map, and after a jump of the sun (the time slider). */
const FADE_S = 2
const FADE_FAST_S = 0.4
/** A turn larger than this, in degrees, takes the fast fade. */
const JUMP_DEGREES = 4
/** Seconds between bakes while streamed heights keep arriving. */
const REBAKE_S = 1

export interface MountainShadowReadout {
  bakes: number
  /** Wall time of the last bake, from sending the grid to the map in the texture, ms. */
  lastBakeMs: number
}

export class MountainShadowSystem implements System {
  readonly name = 'mountain-shadow'
  private uniforms: FrameUniforms | null = null
  private baker: ShadowBaker | null = null
  private source: ShadowBakeSource | null = null
  private streaming: Streamer | null = null
  private texture: DataTexture | null = null
  private stopTiles: (() => void) | null = null
  private readonly bakedSun: SunDirection = { x: 0, y: 0, z: 0 }
  private readonly turnCos = Math.cos((TURN_DEGREES * Math.PI) / 180)
  private hasMap = false
  private baking = false
  private heightsDirty = false
  /** `FrameContext.now` of the last bake's start, ms. */
  private lastBakeAt = -Infinity
  private fadeRate = 1 / FADE_S
  private lastNow = -1
  private disposed = false
  private readonly out: MountainShadowReadout = { bakes: 0, lastBakeMs: 0 }

  constructor(private readonly makeSource: () => ShadowBakeSource) {}

  async init(context: SystemContext): Promise<void> {
    const { data, uniforms, events } = context
    this.uniforms = uniforms
    this.streaming = context.streaming
    this.baker = new ShadowBaker(data.field, SHADOW_MAP_SIZE)
    // Averages the whole field once while the loading screen is up; later tiles redo only their own texels.
    this.baker.prepare()
    this.source = this.makeSource()
    const size = SHADOW_MAP_SIZE
    const texture = new DataTexture(new Uint8Array(size * size * 2), size, size, RGFormat, UnsignedByteType)
    texture.magFilter = LinearFilter
    texture.minFilter = LinearFilter
    texture.wrapS = ClampToEdgeWrapping
    texture.wrapT = ClampToEdgeWrapping
    texture.generateMipmaps = false
    texture.name = 'mountain-shadow'
    this.texture = texture
    uniforms.mountainShadowScale.value = 1 / (2 * data.field.half)
    this.stopTiles = events.on('tileArrived', ({ r, c }) => {
      this.baker?.heightsChanged(c * CHUNK_PIXELS, r * CHUNK_PIXELS, (c + 1) * CHUNK_PIXELS, (r + 1) * CHUNK_PIXELS)
      this.heightsDirty = true
    })
  }

  update(frame: FrameContext): void {
    const uniforms = this.uniforms
    if (!uniforms) return
    const wallDt = this.lastNow < 0 ? 0 : Math.min((frame.now - this.lastNow) / 1000, 0.1)
    this.lastNow = frame.now
    const blend = uniforms.mountainShadowBlend
    if (blend.value < 1) {
      // Under the loading screen nobody sees the cross-fade, and the start waits for it.
      blend.value = this.streaming?.hurry ? 1 : Math.min(1, blend.value + wallDt * this.fadeRate)
      return
    }
    if (this.baking || this.disposed) return
    const sun = uniforms.sunDirection.value
    const b = this.bakedSun
    const turned = b.x * sun.x + b.y * sun.y + b.z * sun.z < this.turnCos
    const heights = this.heightsDirty && frame.now - this.lastBakeAt >= REBAKE_S * 1000
    if (this.hasMap && !turned && !heights) return
    this.lastBakeAt = frame.now
    void this.bake({ x: sun.x, y: sun.y, z: sun.z })
  }

  private async bake(sun: SunDirection): Promise<void> {
    const { baker, source, texture, uniforms } = this
    if (!baker || !source || !texture || !uniforms) return
    this.baking = true
    this.heightsDirty = false
    const started = performance.now()
    let map: Uint8Array
    try {
      map = await source.bake(baker.grid(), sun)
    } finally {
      this.baking = false
    }
    if (this.disposed) return
    const data = texture.image.data as Uint8Array
    // Red keeps what is shown now, green takes the new map, and the blend runs from red to green.
    for (let k = 0; k < map.length; k++) {
      data[2 * k] = this.hasMap ? data[2 * k + 1]! : map[k]!
      data[2 * k + 1] = map[k]!
    }
    texture.needsUpdate = true
    const b = this.bakedSun
    const turned = this.hasMap ? (Math.acos(Math.min(1, b.x * sun.x + b.y * sun.y + b.z * sun.z)) * 180) / Math.PI : 0
    b.x = sun.x
    b.y = sun.y
    b.z = sun.z
    if (!this.hasMap) {
      // The first map shows at once, so a pinned time never fades its shadows in.
      uniforms.mountainShadow.value = texture
      uniforms.mountainShadowBlend.value = 1
      this.hasMap = true
    } else {
      this.fadeRate = 1 / (turned > JUMP_DEGREES ? FADE_FAST_S : FADE_S)
      uniforms.mountainShadowBlend.value = 0
    }
    this.out.bakes++
    this.out.lastBakeMs = performance.now() - started
  }

  settled(): boolean {
    return this.hasMap && !this.baking && !this.heightsDirty && (this.uniforms?.mountainShadowBlend.value ?? 0) >= 1
  }

  readout(): Readonly<MountainShadowReadout> {
    return this.out
  }

  /** The texture shown, for tests; null before the first bake. */
  shownMap(): DataTexture | null {
    return this.hasMap ? this.texture : null
  }

  dispose(): void {
    this.disposed = true
    this.stopTiles?.()
    this.source?.dispose()
    if (this.uniforms) {
      this.uniforms.mountainShadow.value = this.uniforms.mountainShadowFallback
      this.uniforms.mountainShadowBlend.value = 1
    }
    this.texture?.dispose()
  }
}
