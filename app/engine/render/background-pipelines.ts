/**
 * Render pipelines made inside `during` compile in the background with
 * `createRenderPipelineAsync`, so a draw that only builds them, such as a
 * batch of the other tier's warming, does not hold the GPU process's
 * command stream (and every frame after it) while the driver compiles.
 * Objects whose pipeline is still compiling are left out of that draw.
 * Private renderer members are touched only here.
 */
import type { WebGPURenderer } from 'three/webgpu'

interface PipelineInternals {
  backend: {
    createRenderPipeline(renderObject: unknown, promises: Promise<unknown>[] | null): void
  }
}

export class BackgroundPipelines {
  private readonly backend: PipelineInternals['backend']
  private readonly original: PipelineInternals['backend']['createRenderPipeline']
  private readonly wrapped: PipelineInternals['backend']['createRenderPipeline']
  private depth = 0

  constructor(renderer: WebGPURenderer) {
    this.backend = (renderer as unknown as PipelineInternals).backend
    const original = this.backend.createRenderPipeline
    this.original = original
    // three.js compiles asynchronously when given a list to add its promise to; nothing waits on the list.
    this.wrapped = (renderObject, promises) => original.call(this.backend, renderObject, promises ?? (this.depth > 0 ? [] : null))
    this.backend.createRenderPipeline = this.wrapped
  }

  during<T>(run: () => T): T {
    this.depth++
    try {
      return run()
    } finally {
      this.depth--
    }
  }

  /** Puts the backend's own method back, unless something wrapped it after this. */
  dispose(): void {
    if (this.backend.createRenderPipeline === this.wrapped) this.backend.createRenderPipeline = this.original
  }
}
