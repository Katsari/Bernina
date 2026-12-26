/**
 * One sun, render graph and camera per tier, each kept for the session.
 * three.js keys the lights a material is built for by scene and camera, so
 * with a camera of its own each tier keeps its own built materials and
 * pipelines. Once a tier has drawn a frame, switching back to it builds
 * nothing. The High rig draws with the systems' camera, Ultra with a copy
 * taken each frame.
 */
import { PerspectiveCamera, type InstancedMesh, type Mesh, type Object3D, type Scene, type Sprite, type WebGPURenderer } from 'three/webgpu'
import { buildRenderGraph, type RenderGraph } from '../render/pipeline'
import { drawEverything, hasVertices } from '../render/warm'
import type { CanvasBox, CanvasSize, RenderSettings, Tier } from '../render/settings'
import { BackgroundPipelines } from '../render/background-pipelines'
import { createSun, type SunLight } from '../lighting/sun'
import type { FrameUniforms } from '../lighting/frame-uniforms'
import type { OverlayScene } from '../render/overlay'

/** A layer no object uses, which a warming batch and the warmed rig's lights share for one draw. */
const WARM_LAYER = 5
/** Objects in the first warming batch, and the most in one. */
const WARM_BATCH_FIRST = 4
const WARM_BATCH_MOST = 256

/** Shows `objects` and their parents for one draw on the warm layer, unculled, an empty instanced mesh with one copy; returns what puts them back. */
function showForWarm(objects: readonly Object3D[]): () => void {
  const shown: Object3D[] = []
  const unculled: Object3D[] = []
  const emptied: InstancedMesh[] = []
  for (const object of objects) {
    object.layers.enable(WARM_LAYER)
    if (object.frustumCulled) {
      object.frustumCulled = false
      unculled.push(object)
    }
    const instanced = object as InstancedMesh
    if (instanced.isInstancedMesh && instanced.count === 0) {
      instanced.count = 1
      emptied.push(instanced)
    }
    for (let at: Object3D | null = object; at; at = at.parent) {
      if (at.visible) continue
      at.visible = true
      shown.push(at)
    }
  }
  return () => {
    for (const object of objects) object.layers.disable(WARM_LAYER)
    for (const object of shown) object.visible = false
    for (const object of unculled) object.frustumCulled = true
    for (const mesh of emptied) mesh.count = 0
  }
}

export interface TierRig {
  readonly settings: RenderSettings
  readonly camera: PerspectiveCamera
  readonly graph: RenderGraph
  readonly sun: SunLight
}

export class TierRigs {
  private readonly rigs = new Map<Tier, TierRig>()
  private box: CanvasBox | null = null
  private warming: { rig: TierRig; objects: Object3D[]; next: number; batch: number; base: number } | null = null
  /** The objects each rig has drawn in a warming. */
  private readonly warmed = new WeakMap<TierRig, WeakSet<Object3D>>()
  current: TierRig | null = null
  private readonly background: BackgroundPipelines

  constructor(
    private readonly renderer: WebGPURenderer,
    private readonly scene: Scene,
    /** The camera the systems move. */
    private readonly camera: PerspectiveCamera,
    private readonly uniforms: FrameUniforms,
    private readonly overlay: OverlayScene,
  ) {
    this.background = new BackgroundPipelines(renderer)
  }

  /** The rig of `tier` with `settings`, made now when there is none or its settings changed. Not shown. */
  rig(settings: RenderSettings): TierRig {
    const kept = this.rigs.get(settings.tier)
    if (kept && JSON.stringify(kept.settings) === JSON.stringify(settings)) return kept
    if (kept) this.drop(kept)
    const camera = settings.tier === 'high' ? this.camera : new PerspectiveCamera()
    this.follow(camera)
    const sun = createSun(this.renderer, this.scene, settings, this.uniforms)
    sun.show(false)
    const rig: TierRig = { settings, camera, sun, graph: buildRenderGraph(this.renderer, this.scene, camera, settings, this.uniforms, this.overlay) }
    this.rigs.set(settings.tier, rig)
    if (this.current) this.current.sun.show(true)
    return rig
  }

  /** Draws with the rig for `settings` from now on and sizes the canvas for it; returns the canvas size. */
  use(settings: RenderSettings): CanvasSize | null {
    const rig = this.rig(settings)
    if (this.current !== rig) {
      this.current?.sun.show(false)
      this.current?.graph.show(false)
      rig.sun.show(true)
      rig.graph.show(true)
      this.current = rig
    }
    return this.box ? rig.graph.resize(this.box) : null
  }

  /** The other tier's rig for the current one's backend, made when missing. */
  other(settings: (tier: Tier) => RenderSettings): TierRig | null {
    if (!this.current) return null
    return this.rig(settings(this.current.settings.tier === 'high' ? 'ultra' : 'high'))
  }

  /** Sizes the canvas for the current rig; the others take the new size when next used. */
  resize(box: CanvasBox): CanvasSize | null {
    this.box = box
    return this.current ? this.current.graph.resize(box) : null
  }

  /** Moves the current sun round the camera; call before the scene's matrices are updated. */
  place(): void {
    this.current?.sun.follow(this.camera)
  }

  render(): void {
    const rig = this.current
    if (!rig) return
    this.follow(rig.camera)
    rig.graph.render()
  }

  /**
   * Draws a frame of `rig`, with every object shown, to build its
   * pipelines; the current rig's frame is drawn after it in the same task,
   * so the screen shows only that. Returns the objects shown.
   */
  warm(rig: TierRig): number {
    const current = this.current
    if (!current) return 0
    this.follow(rig.camera)
    if (rig !== current) {
      current.sun.show(false)
      rig.sun.show(true)
      rig.sun.follow(this.camera)
      this.scene.updateMatrixWorld()
    }
    try {
      return drawEverything(this.scene, () => rig.graph.render())
    } finally {
      if (rig !== current) {
        rig.sun.show(false)
        current.sun.show(true)
        this.render()
      }
    }
  }

  /**
   * Draws `root` once through the current rig's render graph, every mesh
   * under it shown and unculled, on a layer only it and the rig's lights
   * share: its materials build for the scene pass and each shadow map, the
   * very contexts that will draw it. `root` joins the scene for the draw
   * when outside it. For under the loading screen only: afterwards the
   * shadow maps and the temporal history hold `root` alone until redrawn.
   * Returns the objects drawn.
   */
  precompile(root: Object3D): number {
    const rig = this.current
    if (!rig) return 0
    const objects: Object3D[] = []
    root.traverse((object) => {
      if (((object as Mesh).isMesh || (object as Sprite).isSprite) && hasVertices(object)) objects.push(object)
    })
    const outside = root.parent === null
    if (outside) this.scene.add(root)
    this.follow(rig.camera)
    const cameraLayers = rig.camera.layers.mask
    rig.camera.layers.mask = 1 << WARM_LAYER
    rig.sun.sun.layers.enable(WARM_LAYER)
    rig.sun.sky.layers.enable(WARM_LAYER)
    rig.sun.follow(this.camera)
    rig.sun.casterLayers(1 << WARM_LAYER)
    this.scene.updateMatrixWorld()
    const restore = showForWarm(objects)
    try {
      rig.graph.render()
    } finally {
      restore()
      rig.sun.casterLayers(null)
      rig.camera.layers.mask = cameraLayers
      if (outside) this.scene.remove(root)
      this.scene.updateMatrixWorld()
    }
    return objects.length
  }

  /**
   * Draws one frame of `rig`'s render graph with no object in it, so its
   * passes build their materials and targets; the objects come in batches
   * from `startWarming`. The current rig's frame is drawn after it.
   */
  warmPasses(rig: TierRig): void {
    const current = this.current
    if (!current || rig === current) return
    this.follow(rig.camera)
    const cameraLayers = rig.camera.layers.mask
    rig.camera.layers.mask = 1 << WARM_LAYER
    current.sun.show(false)
    rig.sun.show(true)
    rig.sun.follow(this.camera)
    rig.sun.casterLayers(1 << WARM_LAYER)
    this.scene.updateMatrixWorld()
    try {
      rig.graph.render()
    } finally {
      rig.sun.casterLayers(null)
      rig.sun.show(false)
      current.sun.show(true)
      rig.camera.layers.mask = cameraLayers
      this.scene.updateMatrixWorld()
      this.render()
    }
  }

  /**
   * Starts building the pipelines of `rig` in small batches, one batch a
   * frame from `warmStep`, for every object the scene holds that the rig
   * has not drawn. A batch draws its objects, shown and unculled, into the
   * rig's scene target with its outputs and into its shadow maps, on a
   * layer only they and the rig's lights share. three.js drops a material
   * built for a tier once no object of that tier uses it, so objects that
   * stream in later are drawn too, as `warmStep` finds them.
   */
  startWarming(rig: TierRig): void {
    if (!this.current || rig === this.current) return
    const drawn = this.warmed.get(rig) ?? new WeakSet<Object3D>()
    this.warmed.set(rig, drawn)
    const objects: Object3D[] = []
    this.scene.traverse((object) => {
      if (((object as Mesh).isMesh || (object as Sprite).isSprite) && !drawn.has(object) && hasVertices(object)) objects.push(object)
    })
    rig.sun.sun.layers.enable(WARM_LAYER)
    rig.sun.sky.layers.enable(WARM_LAYER)
    this.warming = { rig, objects, next: 0, batch: this.warming?.batch ?? WARM_BATCH_FIRST, base: this.warming?.base ?? Infinity }
  }

  /** Objects the warming has still to draw; 0 when it is done or none runs. */
  get warmingLeft(): number {
    return this.warming ? Math.max(this.warming.objects.length - this.warming.next, 0) : 0
  }

  /**
   * Draws the next batch of the warming through the rig's render graph,
   * sized so a batch takes about `budgetMs`. Call before the frame is
   * drawn, which then covers what this drew on the canvas. Its pipelines
   * compile in the background, so the frames after it do not wait for them.
   */
  warmStep(budgetMs: number): void {
    const warming = this.warming
    const current = this.current
    if (!warming || !current) return
    if (warming.rig === current) {
      this.warming = null
      return
    }
    if (warming.next >= warming.objects.length) return
    const began = performance.now()
    const batch = warming.objects.slice(warming.next, warming.next + warming.batch).filter((object) => object.parent !== null && hasVertices(object))
    warming.next += warming.batch
    const drawn = this.warmed.get(warming.rig)!
    for (const object of batch) drawn.add(object)
    const { rig } = warming
    this.follow(rig.camera)
    const cameraLayers = rig.camera.layers.mask
    rig.camera.layers.mask = 1 << WARM_LAYER
    current.sun.show(false)
    rig.sun.show(true)
    rig.sun.follow(this.camera)
    rig.sun.casterLayers(1 << WARM_LAYER)
    this.scene.updateMatrixWorld()
    const restore = showForWarm(batch)
    try {
      // Through the rig's own graph, so every material is built for the very context its scene pass draws in.
      this.background.during(() => rig.graph.render())
    } finally {
      restore()
      rig.sun.casterLayers(null)
      rig.sun.show(false)
      current.sun.show(true)
      rig.camera.layers.mask = cameraLayers
      this.scene.updateMatrixWorld()
    }
    // The passes cost the same whatever the batch, so the batch is sized on what it adds over the quickest step.
    const total = performance.now() - began
    warming.base = Math.min(warming.base, total)
    const ms = total - warming.base
    warming.batch = ms < budgetMs / 2 ? Math.min(warming.batch * 2, WARM_BATCH_MOST) : ms > budgetMs ? Math.max(warming.batch >> 1, 1) : warming.batch
  }

  private follow(camera: PerspectiveCamera): void {
    if (camera === this.camera) return
    camera.copy(this.camera, false)
  }

  private drop(rig: TierRig): void {
    if (this.current === rig) this.current = null
    rig.graph.dispose()
    rig.sun.dispose()
    this.rigs.delete(rig.settings.tier)
  }

  /** Every rig, before a new set of settings from a shot. */
  clear(): void {
    for (const rig of [...this.rigs.values()]) this.drop(rig)
  }

  dispose(): void {
    this.clear()
    this.background.dispose()
  }
}
