import type { Node, RenderTarget } from 'three/webgpu'
import type { RenderPass } from '../pass'
import { TemporalUpscaleNode } from '../temporal-upscale'

/** The temporal resolve at full scale (TRAA), or upscaling a scaled scene pass to the output size (TAAU). */
export function temporalResolvePass(): RenderPass {
  let resolve: TemporalUpscaleNode | null = null
  return {
    name: 'temporal-resolve',
    enabled: (settings) => settings.antiAliasing !== 'none',
    build(frame, settings) {
      const node = new TemporalUpscaleNode(frame.color, frame.depth, frame.velocity, frame.camera, settings.sceneScale)
      resolve = node
      // The node itself goes in the graph, so the pipeline runs its resolve every frame.
      return { ...frame, color: node as unknown as Node<'vec4'>, colorTexture: node.getTextureNode() }
    },
    targets(): Record<string, RenderTarget> {
      return resolve?.targets() ?? {}
    },
    dispose() {
      resolve?.dispose()
      resolve = null
    },
  }
}
