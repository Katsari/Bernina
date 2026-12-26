/**
 * The frame as a graph of passes: the scene into an HDR target with normals
 * and motion vectors, then every enabled pass in order, then the
 * renderer's sRGB output transform. A new effect is one `RenderPass` in
 * `passes/` and one entry in `PASS_ORDER`.
 *
 * Contracts: `resize` follows the canvas and the pass targets follow the
 * renderer's size. A tier change disposes the graph and builds a new one.
 */
import { RenderPipeline, type Node, type PerspectiveCamera, type RenderTarget, type Scene, type Texture, type WebGPURenderer } from 'three/webgpu'
import { mrt, output, pass, velocity } from 'three/tsl'
import { NORMAL_FLAG, sceneNormalOutput } from '../materials/nodes/lib/soft-foliage'
import { MIRROR_TARGET, noMirror } from '../materials/nodes/lib/lake-mirror'
import type { FrameBuffers, RenderPass } from './pass'
import { ambientOcclusionPass } from './passes/ambient-occlusion'
import { atmospherePass } from './passes/atmosphere'
import { cloudsPass } from './passes/clouds'
import { temporalResolvePass } from './passes/temporal-resolve'
import { lakeReflectionPass } from './passes/lake-reflection'
import { motesPass } from './passes/motes'
import { depthOfFieldPass } from './passes/depth-of-field'
import { toneMapPass } from './passes/tone-map'
import { glowPass } from './passes/glow'
import { gouacheGradePass } from './passes/gouache-grade'
import { photoFilterPass } from './passes/photo-filter'
import { windCurlsPass } from './passes/wind-curls'
import { canvasSize, type CanvasBox, type CanvasSize, type TierSettings } from './settings'
import { scanPixels, type FrameScan } from './frame-scan'
import type { FrameUniforms } from '../lighting/frame-uniforms'
import type { OverlayScene } from './overlay'

// Fullscreen Kuwahara and its structure tensor are omitted so silhouettes stay crisp and GPU time funds foliage and water.
const PASS_ORDER: ((uniforms: FrameUniforms, overlay: OverlayScene) => RenderPass)[] = [
  ambientOcclusionPass, atmospherePass, cloudsPass, temporalResolvePass, lakeReflectionPass, motesPass, depthOfFieldPass, toneMapPass,
  glowPass, gouacheGradePass, windCurlsPass, photoFilterPass,
]

export interface RenderGraph {
  /** The names of the passes built for these settings, in order. */
  readonly passes: readonly string[]
  /** The scene pass's depth, at scene scale; it holds the last drawn frame until the next one. */
  readonly sceneDepth: Texture
  render(): void
  /**
   * Whether this graph's frames reach the screen. Another tier's graph is
   * drawn now and then only to build its pipelines; it then leaves the frame
   * uniforms every graph shares, such as the clouds' sky and shadow map, to
   * the graph on screen. Off when built.
   */
  show(shown: boolean): void
  /** Reads back the scene pass's colour and every pass target and counts NaN, infinite and negative pixels in each. */
  scan(): Promise<Record<string, FrameScan>>
  /**
   * Sizes the drawing buffer for `box` as `canvasSize` says and sets the
   * camera's aspect; the caller gives the canvas the CSS size returned.
   */
  resize(box: CanvasBox): CanvasSize
  dispose(): void
}

export function buildRenderGraph(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, settings: TierSettings, uniforms: FrameUniforms, overlay: OverlayScene): RenderGraph {
  const pipeline = new RenderPipeline(renderer)
  const scenePass = pass(scene, camera)
  // Alpha of the normal target flags foliage, which the AO and atmosphere passes treat more softly, and the near layer, which AO skips.
  scenePass.setMRT(mrt({ output, normal: sceneNormalOutput(NORMAL_FLAG.solid), velocity, [MIRROR_TARGET]: noMirror() }))
  if (settings.sceneScale !== 1) scenePass.setResolutionScale(settings.sceneScale)

  const made = PASS_ORDER.map((make) => ({ make, pass: make(uniforms, overlay) })).filter(({ pass }) => pass.enabled(settings))
  const passes = made.map(({ pass }) => pass)
  /** The passes after an occasional one, made a second time for its output. */
  const copies: RenderPass[] = []
  /** One output per occasional pass, each with only that pass; the first active one is shown. */
  const occasional: { color: Node<'vec4'>; active: () => boolean }[] = []
  let frame: FrameBuffers = {
    color: scenePass.getTextureNode('output'),
    scene: scenePass.getTextureNode('output'),
    depth: scenePass.getTextureNode('depth'),
    normal: scenePass.getTextureNode('normal'),
    velocity: scenePass.getTextureNode('velocity'),
    mirror: scenePass.getTextureNode(MIRROR_TARGET),
    camera,
  }
  for (let k = 0; k < made.length; k++) {
    const step = made[k]!.pass
    if (step.active) {
      let forked = step.build(frame, settings)
      for (const later of made.slice(k + 1)) {
        if (later.pass.active) continue
        const copy = later.make(uniforms, overlay)
        copies.push(copy)
        forked = copy.build(forked, settings)
      }
      occasional.push({ color: forked.color, active: () => step.active!() })
      continue
    }
    frame = step.build(frame, settings)
  }
  const usual = frame.color
  pipeline.outputNode = usual
  let showing: (typeof occasional)[number] | null = null

  return {
    passes: passes.map((p) => p.name),
    sceneDepth: scenePass.getTexture('depth'),
    render() {
      // Switching the output rebuilds its shader the first time only; three.js keeps both builds.
      const wanted = occasional.find((o) => o.active()) ?? null
      if (wanted !== showing) {
        showing = wanted
        pipeline.outputNode = wanted ? wanted.color : usual
        pipeline.needsUpdate = true
      }
      pipeline.render()
    },
    show(shown) {
      for (const step of passes) step.show?.(shown)
    },
    async scan() {
      const targets: Record<string, RenderTarget> = {}
      for (const step of [...passes, ...copies]) Object.assign(targets, step.targets?.())
      const scans: Record<string, FrameScan> = {}
      // The scene's other targets hold normals and signed motion, which may be negative.
      for (const [name, target] of [['scene', scenePass.renderTarget] as const, ...Object.entries(targets)]) {
        const { width, height } = target
        for (let index = 0; index < (name === 'scene' ? 1 : target.textures.length); index++) {
          const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, index)
          scans[index === 0 ? name : `${name} ${index}`] = scanPixels(pixels as Float32Array | Uint16Array, width, height)
        }
      }
      return scans
    },
    resize(box) {
      const size = canvasSize(box, settings.maxPixelRatio, settings.sceneScale, settings.aoScale)
      renderer.setPixelRatio(1)
      renderer.setSize(size.width, size.height, false)
      camera.aspect = size.width / Math.max(size.height, 1)
      camera.updateProjectionMatrix()
      return size
    },
    dispose() {
      for (const step of [...passes, ...copies]) step.dispose()
      scenePass.dispose()
      pipeline.dispose()
    },
  }
}
