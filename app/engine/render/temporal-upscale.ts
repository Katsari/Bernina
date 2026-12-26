/**
 * Our temporal resolve: it gathers the jittered scene pass over frames into
 * an image at output size, upscaling when the scene pass is drawn smaller
 * (TAAU on High) and anti-aliasing at full size (TRAA on Ultra).
 *
 * The frame so far is drawn into a texture at the scene pass's own size, so
 * each texel is one jittered scene sample and lines up with the scene's
 * depth and motion. At output size it would be a stretched copy whose texels
 * the jitter never covers, and edges would crawl by a pixel.
 *
 * What keeps a still view still:
 * - History is dropped only where the surface now seen lies behind every
 *   surface seen round that spot last frame, in view distance. A single
 *   jittered depth sample at an edge flips between the near and the far
 *   side from frame to frame and would throw the history away there.
 * - The history is read with a Catmull-Rom filter, so accumulating does
 *   not blur it, and clipped toward the neighbourhood mean in YCoCg.
 * - The current frame counts less where no scene sample fell near the
 *   output pixel, and bright samples count less (luma weighting).
 *
 * Where a clear pane flagged the velocity target (`lib/see-through.ts`),
 * the motion comes from the depth behind the pane and the camera's own
 * movement, as for a still world.
 *
 * Private three.js state (the render pipeline's view offset owner and the
 * velocity node's projection) is touched here and nowhere else.
 */
import { FloatType, HalfFloatType, Matrix4, NodeMaterial, NodeUpdateType, QuadMesh, RenderTarget, RendererUtils, TempNode, Vector2, DepthTexture } from 'three/webgpu'
import type { Camera, Node, NodeBuilder, NodeFrame, PerspectiveCamera, TextureNode, WebGPURenderer } from 'three/webgpu'
import {
  Fn, If, OnAfterRenderPipeline, OnBeforeRenderPipeline, abs, clamp, convertToTexture, exp, float, int, ivec2, max, min, mix, passTexture,
  perspectiveDepthToViewZ, select, sqrt, texture, uniform, uv, vec2, vec3, vec4, velocity,
} from 'three/tsl'
import { SEE_THROUGH_VELOCITY_Z } from '../materials/nodes/lib/see-through'

/** Jitter phases, Halton (2, 3): enough to cover every output pixel of a 0.67 scale pass. */
const PHASES = 16
/** Share of the current frame where a scene sample lands on the output pixel's centre, with the camera still. */
const CURRENT_WEIGHT = 0.07
/** Share when the nearest sample is half an input pixel away. */
const CURRENT_WEIGHT_FAR = 0.025
/** Output pixels of motion a frame at which the current frame fully takes over. */
const MOTION_FULL = 24
/** A surface this much farther than every surface seen there last frame, as a share of its distance, was hidden then. */
const DISOCCLUDED_SHARE = 0.03
/** Neighbourhood box half-size in standard deviations, still and moving. */
const GAMMA_STILL = 1.25
const GAMMA_MOVING = 0.75

function halton(index: number, base: number): number {
  let fraction = 1
  let result = 0
  let i = index
  while (i > 0) {
    fraction /= base
    result += fraction * (i % base)
    i = Math.floor(i / base)
  }
  return result
}

const JITTER: readonly [number, number][] = Array.from({ length: PHASES }, (_, k) => [halton(k + 1, 2) - 0.5, halton(k + 1, 3) - 0.5])

const toYCoCg = (c: Node<'vec3'>): Node<'vec3'> =>
  vec3(c.r.mul(0.25).add(c.g.mul(0.5)).add(c.b.mul(0.25)), c.r.mul(0.5).sub(c.b.mul(0.5)), c.r.mul(-0.25).add(c.g.mul(0.5)).sub(c.b.mul(0.25)))
const fromYCoCg = (c: Node<'vec3'>): Node<'vec3'> => vec3(c.x.add(c.y).sub(c.z), c.x.add(c.z), c.x.sub(c.y).sub(c.z))

/** The render pipeline state three.js keeps on the builder's context; one node may own the camera's view offset. */
interface PipelineState {
  viewOffsetOwner?: unknown
}

/** `velocity` exposes the projection it reprojects with; its type declaration leaves the setter out. */
interface VelocityProjection {
  setProjectionMatrix(matrix: Matrix4): void
}

const size = new Vector2()
const scratch = new Matrix4()

/**
 * The camera's projection without jitter, for the motion vectors. three.js
 * bakes into each material's shader either this matrix or the camera's own,
 * whichever is set when the material compiles; a material compiled outside
 * the render graph with the camera's jittered projection would move by the
 * jitter every frame while standing still. So it is set once, before any
 * material compiles, and never cleared; each resolve refreshes it.
 */
const UNJITTERED = new Matrix4()
;(velocity as unknown as VelocityProjection).setProjectionMatrix(UNJITTERED)
/** Filled on first use; three.js makes a fresh state when handed none. */
let rendererState = undefined as unknown as RendererUtils.RendererState

export class TemporalUpscaleNode extends TempNode {
  private readonly beauty: TextureNode
  /** Last frame's result, read by the resolve; it and `resolved` swap roles every frame, so the result is never copied. */
  private history = new RenderTarget(1, 1, { depthBuffer: false, type: HalfFloatType })
  private resolved = new RenderTarget(1, 1, { depthBuffer: false, type: HalfFloatType })
  private readonly historyTexture: TextureNode
  private readonly previousDepth = new RenderTarget(1, 1, { depthBuffer: false, depthTexture: new DepthTexture(1, 1) })
  private readonly resolveMaterial = new NodeMaterial()
  private readonly seedMaterial = new NodeMaterial()
  private readonly output: TextureNode
  private readonly quad = new QuadMesh(this.resolveMaterial)
  private readonly jitter = uniform(new Vector2())
  private readonly nearFar = uniform(new Vector2())
  /** From this frame's clip space, unjittered, to last frame's, for a still world. */
  private readonly toPreviousClip = uniform(new Matrix4())
  private readonly previousViewProjection = new Matrix4()
  private hasPrevious = false
  private phase = 0
  private syncOffset = false

  constructor(
    beauty: Node<'vec4'>,
    private readonly depth: TextureNode,
    private readonly motion: TextureNode,
    private readonly camera: Camera,
    /** The scene pass's share of the output size; the frame so far is drawn at that size, one texel per scene sample. */
    sceneScale: number,
  ) {
    super('vec4')
    const input = convertToTexture(beauty)
    input.setResolutionScale(sceneScale)
    this.beauty = input
    this.updateBeforeType = NodeUpdateType.FRAME
    // One name for both, so the pass keeps one label in the GPU profile.
    this.history.texture.name = 'temporal.resolved'
    this.resolved.texture.name = 'temporal.resolved'
    this.previousDepth.depthTexture!.name = 'temporal.previousDepth'
    this.resolveMaterial.name = 'temporal.resolve'
    this.seedMaterial.name = 'temporal.seed'
    this.output = passTexture(this as unknown as Parameters<typeof passTexture>[0], this.resolved.texture)
    this.historyTexture = texture(this.history.texture)
  }

  getTextureNode(): TextureNode {
    return this.output
  }

  /** The targets it draws into, for the frame checks. */
  targets(): Record<string, RenderTarget> {
    // After a frame `history` holds the result just drawn, and `resolved` the one before, to be drawn over next.
    return { 'resolve history': this.resolved, 'resolve output': this.history }
  }

  private sourceTarget(): RenderTarget {
    return (this.beauty as unknown as { renderTarget: RenderTarget }).renderTarget
  }

  private jitterCamera(width: number, height: number): void {
    const camera = this.camera as PerspectiveCamera
    camera.updateProjectionMatrix()
    UNJITTERED.copy(camera.projectionMatrix)
    const [x, y] = JITTER[this.phase]!
    this.jitter.value.set(x, y)
    camera.setViewOffset(width, height, x, y, width, height)
  }

  private clearJitter(): void {
    ;(this.camera as PerspectiveCamera).clearViewOffset()
    this.phase = (this.phase + 1) % PHASES
  }

  override updateBefore(frame: NodeFrame): boolean | undefined {
    const renderer = frame.renderer as WebGPURenderer | null
    if (!renderer) return undefined
    const camera = this.camera as PerspectiveCamera
    this.nearFar.value.set(camera.near, camera.far)
    const source = this.sourceTarget()
    renderer.getDrawingBufferSize(size)
    rendererState = RendererUtils.resetRendererState(renderer, rendererState)
    const toWorld = scratch.copy(UNJITTERED).invert().premultiply(camera.matrixWorld)
    if (!this.hasPrevious) this.previousViewProjection.copy(UNJITTERED).multiply(camera.matrixWorldInverse)
    this.toPreviousClip.value.copy(this.previousViewProjection).multiply(toWorld)
    this.previousViewProjection.copy(UNJITTERED).multiply(camera.matrixWorldInverse)
    this.hasPrevious = true
    const restart = this.history.width !== size.width || this.history.height !== size.height
    if (restart) {
      this.history.setSize(size.width, size.height)
      this.resolved.setSize(size.width, size.height)
      renderer.initRenderTarget(this.history)
      renderer.initRenderTarget(this.resolved)
      // A fresh history is the current frame stretched, so nothing fades in from black.
      renderer.setRenderTarget(this.history)
      this.quad.material = this.seedMaterial
      this.quad.name = 'temporal.seed'
      this.quad.render(renderer)
    }
    if (this.syncOffset) {
      this.jitterCamera(source.texture.width, source.texture.height)
      this.syncOffset = false
    }
    renderer.setRenderTarget(this.resolved)
    this.quad.material = this.resolveMaterial
    this.quad.name = 'temporal.resolve'
    this.quad.render(renderer)
    renderer.setRenderTarget(null)
    const written = this.resolved
    this.resolved = this.history
    this.history = written
    this.output.value = written.texture
    this.historyTexture.value = written.texture
    // The copy keeps the depth's own size, which may trail the colour target's by a frame after a resize.
    const current = this.depth.value as { image?: { width: number; height: number } }
    const width = current.image?.width ?? 0
    const height = current.image?.height ?? 0
    if (width > 0 && height > 0) {
      if (this.previousDepth.width !== width || this.previousDepth.height !== height) {
        this.previousDepth.setSize(width, height)
        renderer.initRenderTarget(this.previousDepth)
      }
      renderer.copyTextureToTexture(this.depth.value, this.previousDepth.depthTexture!)
    }
    RendererUtils.restoreRendererState(renderer, rendererState)
    return undefined
  }

  override setup(builder: NodeBuilder): TextureNode {
    const context = builder.context as { renderPipelineState?: PipelineState }
    const state = context.renderPipelineState
    const inPipeline = (builder as unknown as { renderPipeline?: unknown }).renderPipeline
    if (inPipeline && state && !state.viewOffsetOwner) {
      state.viewOffsetOwner = this
      this.syncOffset = true
      OnBeforeRenderPipeline(() => {
        const target = this.sourceTarget()
        this.jitterCamera(target.texture.width, target.texture.height)
      })
      OnAfterRenderPipeline(() => this.clearJitter())
    }
    if ((builder.renderer as { reversedDepthBuffer?: boolean }).reversedDepthBuffer === true) this.previousDepth.depthTexture!.type = FloatType

    const beauty = this.beauty
    const depth = this.depth
    const motion = this.motion
    const previousDepth = texture(this.previousDepth.depthTexture!)
    const historyTexture = this.historyTexture
    const jitter = this.jitter
    const nearFar = this.nearFar
    const toPreviousClip = this.toPreviousClip
    const reversed = (builder.renderer as { reversedDepthBuffer?: boolean }).reversedDepthBuffer === true

    /** Depth from 0 at the near plane to 1 at the far one, whichever way the renderer stores it. */
    const depthAt = (source: TextureNode, texel: Node<'ivec2'>): Node<'float'> => (reversed ? float(1).sub(source.load(texel).r) : source.load(texel).r)
    const viewDistance = (d: Node<'float'>): Node<'float'> => perspectiveDepthToViewZ(d, nearFar.x, nearFar.y).negate()

    /** Catmull-Rom history in five bilinear reads (after Jimenez), at output uv `at` for a target `px` pixels wide and high. */
    const historyAt = (at: Node<'vec2'>, px: Node<'vec2'>): Node<'vec3'> => {
      const position = at.mul(px)
      const centre = position.sub(0.5).floor().add(0.5)
      const f = position.sub(centre)
      const w0 = f.mul(f.mul(f.mul(-0.5).add(1)).sub(0.5))
      const w1 = f.mul(f).mul(f.mul(1.5).sub(2.5)).add(1)
      const w2 = f.mul(f.mul(f.mul(-1.5).add(2)).add(0.5))
      const w3 = f.mul(f).mul(f.mul(0.5).sub(0.5))
      const w12 = w1.add(w2)
      const t0 = centre.sub(1).div(px)
      const t3 = centre.add(2).div(px)
      const t12 = centre.add(w2.div(w12)).div(px)
      const read = (x: Node<'float'>, y: Node<'float'>) => historyTexture.sample(vec2(x, y)).rgb.max(0)
      const sum = read(t12.x, t0.y).mul(w12.x.mul(w0.y))
        .add(read(t0.x, t12.y).mul(w0.x.mul(w12.y)))
        .add(read(t12.x, t12.y).mul(w12.x.mul(w12.y)))
        .add(read(t3.x, t12.y).mul(w3.x.mul(w12.y)))
        .add(read(t12.x, t3.y).mul(w12.x.mul(w3.y)))
      const weight = w12.x.mul(w0.y).add(w0.x.mul(w12.y)).add(w12.x.mul(w12.y)).add(w3.x.mul(w12.y)).add(w12.x.mul(w3.y))
      return sum.div(max(weight, 1e-4)).max(0)
    }

    const resolve = Fn(() => {
      const at = uv()
      const inTexels = beauty.size(int(0)) as Node<'ivec2'>
      const inSize = vec2(inTexels)
      const lastIn = inSize.sub(1)
      const outSize = vec2(historyTexture.size(int(0)) as Node<'ivec2'>)
      const pIn = at.mul(inSize)
      const nearest = pIn.sub(vec2(0.5).add(jitter)).round().toVar()
      const clampIn = (p: Node<'vec2'>) => ivec2(clamp(p, vec2(0), lastIn))

      // The nearest surface round the pixel leads the motion, so an edge moves with its foreground.
      const closest = float(2).toVar()
      const closestTexel = vec2(0).toVar()
      const sum = vec3(0).toVar()
      const weights = float(0).toVar()
      const m1 = vec3(0).toVar()
      const m2 = vec3(0).toVar()
      const low = vec3(1e9).toVar()
      const high = vec3(-1e9).toVar()
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const tap = nearest.add(vec2(dx, dy))
          const texel = clampIn(tap)
          const d = depthAt(depth, texel).toVar()
          If(d.lessThan(closest), () => {
            closest.assign(d)
            closestTexel.assign(vec2(texel))
          })
          const c = beauty.load(texel).rgb.max(0).toVar()
          const offset = pIn.sub(tap.add(vec2(0.5).add(jitter)))
          const w = exp(offset.dot(offset).mul(-2.29))
          sum.addAssign(c.mul(w))
          weights.addAssign(w)
          const y = toYCoCg(c).toVar()
          m1.addAssign(y)
          m2.addAssign(y.mul(y))
          low.assign(min(low, y))
          high.assign(max(high, y))
        }
      }
      const current = sum.div(max(weights, 1e-5)).toVar()
      const written = motion.load(ivec2(closestTexel)).toVar()
      const closestUv = closestTexel.add(0.5).div(inSize)
      const rawDepth = depth.load(ivec2(closestTexel)).r
      const clip = vec4(closestUv.x.mul(2).sub(1), float(1).sub(closestUv.y.mul(2)), rawDepth, 1)
      const previousClip = toPreviousClip.mul(clip)
      const cameraMotion = clip.xy.sub(previousClip.xy.div(previousClip.w))
      const seeThrough = written.z.greaterThan(SEE_THROUGH_VELOCITY_Z * 0.5)
      const move = select(seeThrough, cameraMotion, written.xy).mul(vec2(0.5, -0.5))
      const historyUv = at.sub(move).toVar()
      const movedPixels = move.mul(outSize).length()
      const moving = movedPixels.div(MOTION_FULL).saturate()

      // Disoccluded only when the nearest surface now is behind everything seen round the history point last frame.
      // The four texels round the history point: the bilinear footprint is enough to see both sides of an edge.
      const previousTap = historyUv.mul(inSize).sub(0.5).floor()
      const previousFar = float(0).toVar()
      for (let dy = 0; dy <= 1; dy++) {
        for (let dx = 0; dx <= 1; dx++) {
          previousFar.assign(max(previousFar, depthAt(previousDepth, clampIn(previousTap.add(vec2(dx, dy))))))
        }
      }
      const nowDistance = viewDistance(closest)
      const thenDistance = viewDistance(previousFar)
      const inside = historyUv.greaterThanEqual(vec2(0)).all().and(historyUv.lessThanEqual(vec2(1)).all())
      const disoccluded = nowDistance.greaterThan(thenDistance.mul(1 + DISOCCLUDED_SHARE).add(0.05))
      const valid = inside.and(disoccluded.not())

      const mean = m1.div(9)
      const sigma = sqrt(max(m2.div(9).sub(mean.mul(mean)), vec3(0)))
      const gamma = mix(float(GAMMA_STILL), float(GAMMA_MOVING), moving)
      const boxLow = max(low, mean.sub(sigma.mul(gamma)))
      const boxHigh = min(high, mean.add(sigma.mul(gamma)))
      const historyY = toYCoCg(historyAt(historyUv, outSize)).toVar()
      // Clip along the line to the mean, not per channel, so the hue holds.
      const centre = boxLow.add(boxHigh).mul(0.5)
      const extent = boxHigh.sub(boxLow).mul(0.5).add(1e-5)
      const offset = historyY.sub(centre)
      const unit = abs(offset.div(extent))
      const outside = max(unit.x, max(unit.y, unit.z))
      const clipped = select(outside.greaterThan(1), centre.add(offset.div(outside)), historyY)

      const gap = pIn.sub(nearest.add(vec2(0.5).add(jitter)))
      const coverage = exp(gap.dot(gap).mul(-4))
      const still = mix(float(CURRENT_WEIGHT_FAR), float(CURRENT_WEIGHT), coverage)
      const weight = select(valid, mix(still, float(1), moving), float(1))
      const currentY = toYCoCg(current)
      const wc = weight.div(currentY.x.add(1))
      const wh = float(1).sub(weight).div(clipped.x.add(1))
      const blended = currentY.mul(wc).add(clipped.mul(wh)).div(max(wc.add(wh), 1e-5))
      return vec4(fromYCoCg(blended).max(0), 1)
    })

    this.resolveMaterial.colorNode = resolve()
    this.resolveMaterial.needsUpdate = true
    this.seedMaterial.colorNode = Fn(() => vec4(beauty.sample(uv()).rgb.max(0), 1))()
    this.seedMaterial.needsUpdate = true
    return this.output
  }

  override dispose(): void {
    super.dispose()
    this.history.dispose()
    this.resolved.dispose()
    this.previousDepth.dispose()
    this.resolveMaterial.dispose()
    this.seedMaterial.dispose()
  }
}
