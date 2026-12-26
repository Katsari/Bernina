/**
 * Times the shader and pipeline builds three.js does: the totals under the
 * loading screen, and each build after it with the material and the time it
 * took, since every one is work a frame waits for. Private renderer members
 * are touched only here.
 */
import type { WebGPURenderer } from 'three/webgpu'

interface RenderObjectLike {
  material?: { name?: string; type?: string } | null
  object?: { name?: string } | null
}

interface BuildInternals {
  _nodes: {
    getForRender(renderObject: RenderObjectLike, useAsync?: boolean): unknown
    _createNodeBuilder(renderObject: RenderObjectLike, material: unknown): unknown
  }
  backend: {
    createProgram(stage: { stage?: string; name?: string }): void
    createRenderPipeline(renderObject: RenderObjectLike, promises: Promise<unknown>[] | null): void
  }
}

export interface LateBuild {
  /** `node` for the TSL build on the CPU, `program` for a shader module, `pipeline` for a render pipeline. */
  kind: 'node' | 'program' | 'pipeline'
  name: string
  /** ms of JS time on the main thread. */
  ms: number
  /** `performance.now()` when it began. */
  at: number
}

/** Count and ms of one kind of build. */
export interface BuildSum {
  n: number
  ms: number
}

/** Builds before `arm`, main-thread ms. */
export type BuildTotals = Record<LateBuild['kind'], BuildSum>

const KEPT = 500

function nameOf(renderObject: RenderObjectLike): string {
  const material = renderObject.material
  return `${renderObject.object?.name || '?'} / ${material?.name || material?.type || '?'}`
}

function emptyTotals(): BuildTotals {
  return { node: { n: 0, ms: 0 }, program: { n: 0, ms: 0 }, pipeline: { n: 0, ms: 0 } }
}

export class BuildWatch {
  private readonly internals: BuildInternals
  private readonly originals: {
    node: BuildInternals['_nodes']['getForRender']
    nodeBuilder: BuildInternals['_nodes']['_createNodeBuilder']
    program: BuildInternals['backend']['createProgram']
    pipeline: BuildInternals['backend']['createRenderPipeline']
  }
  private armed = false
  private builds: LateBuild[] = []
  private readonly start = emptyTotals()
  /** Node, program and pipeline builds after `arm`, over the whole session, those in `aside` left out. */
  count = 0
  /** Every build since the watch began, the start's and those in `aside` included. */
  total = 0
  /** Main-thread ms of every build counted in `total`. */
  totalMs = 0
  private asideDepth = 0

  constructor(renderer: WebGPURenderer) {
    const internals = renderer as unknown as BuildInternals
    this.internals = internals
    const nodes = internals._nodes
    const backend = internals.backend
    this.originals = {
      node: nodes.getForRender.bind(nodes),
      nodeBuilder: nodes._createNodeBuilder.bind(nodes),
      program: backend.createProgram.bind(backend),
      pipeline: backend.createRenderPipeline.bind(backend),
    }
    const timed = <T>(kind: LateBuild['kind'], name: () => string, run: () => T): T => {
      const at = performance.now()
      const result = run()
      this.note(kind, name, at, performance.now() - at)
      return result
    }
    // A render object whose material was built for another one takes that build from a cache; only a new node builder is a build.
    let madeBuilders = 0
    nodes._createNodeBuilder = (renderObject, material) => {
      madeBuilders++
      return this.originals.nodeBuilder(renderObject, material)
    }
    nodes.getForRender = (renderObject, useAsync) => {
      // An async build yields between its stages, so its time is not the main thread's.
      if (useAsync) return this.originals.node(renderObject, useAsync)
      const at = performance.now()
      const made = madeBuilders
      const result = this.originals.node(renderObject, useAsync)
      if (madeBuilders !== made) this.note('node', () => nameOf(renderObject), at, performance.now() - at)
      return result
    }
    backend.createProgram = (stage) => timed('program', () => `${stage.name || '?'} ${stage.stage ?? ''}`, () => this.originals.program(stage))
    backend.createRenderPipeline = (renderObject, promises) => timed('pipeline', () => nameOf(renderObject), () => this.originals.pipeline(renderObject, promises))
  }

  /** From now on every build is listed and counted; the totals so far are the start's. */
  arm(): void {
    this.armed = true
  }

  /** Runs `run` with its builds left out of the late ones: work no frame on screen waits for, such as the other tier's warming. */
  aside<T>(run: () => T): T {
    this.asideDepth++
    try {
      return run()
    } finally {
      this.asideDepth--
    }
  }

  /** The builds before `arm`, in ms rounded to a tenth. */
  startTotals(): BuildTotals {
    const totals = emptyTotals()
    for (const kind of Object.keys(totals) as LateBuild['kind'][]) {
      totals[kind] = { n: this.start[kind].n, ms: Math.round(this.start[kind].ms * 10) / 10 }
    }
    return totals
  }

  private note(kind: LateBuild['kind'], name: () => string, at: number, ms: number): void {
    this.total++
    this.totalMs += ms
    if (this.asideDepth > 0) return
    if (!this.armed) {
      this.start[kind].n++
      this.start[kind].ms += ms
      return
    }
    this.count++
    this.builds.push({ kind, name: name(), ms: Math.round(ms * 10) / 10, at: Math.round(at) })
    if (this.builds.length > KEPT) this.builds.shift()
  }

  /** The builds since the last read, the last 500 of them, and starts again. */
  read(): LateBuild[] {
    const builds = this.builds
    this.builds = []
    return builds
  }

  dispose(): void {
    this.internals._nodes.getForRender = this.originals.node
    this.internals._nodes._createNodeBuilder = this.originals.nodeBuilder
    this.internals.backend.createProgram = this.originals.program
    this.internals.backend.createRenderPipeline = this.originals.pipeline
  }
}
