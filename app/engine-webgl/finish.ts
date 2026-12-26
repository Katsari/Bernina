// On High the scene is drawn into one render target, then to the screen with bloom,
// light shafts, the colour grade and a vignette (`materials/finish.ts`).
import {
  BufferAttribute,
  BufferGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  OrthographicCamera,
  SRGBColorSpace,
  UnsignedByteType,
  WebGLRenderTarget,
  type PerspectiveCamera,
  type ShaderMaterial,
  type Vector3,
  type WebGLRenderer,
} from 'three'
import { aimShafts, createFinishMaterial } from './materials'

export class FinishPass {
  /**
   * sRGB 8-bit: the hardware encodes on write and decodes on read, so the
   * shadows keep the precision the screen has, at the memory of 8 bits. Its
   * mipmaps are the bloom's blur.
   */
  readonly target: WebGLRenderTarget
  private readonly mesh: Mesh
  private readonly material: ShaderMaterial
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)

  /** @param samples MSAA samples, since the canvas antialiasing does not reach a render target. */
  constructor(samples: number) {
    this.target = new WebGLRenderTarget(1, 1, {
      type: UnsignedByteType,
      colorSpace: SRGBColorSpace,
      samples,
      generateMipmaps: true,
      minFilter: LinearMipmapLinearFilter,
      magFilter: LinearFilter,
      depthBuffer: true,
      // Nothing reads this depth after the scene, so the resolve copies colour only.
      resolveDepthBuffer: false,
    })
    this.target.texture.name = 'finish'
    // One triangle covering the screen: no diagonal seam, fewer fragments shaded twice.
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
    this.material = createFinishMaterial(this.target.texture)
    this.mesh = new Mesh(geometry, this.material)
    this.mesh.frustumCulled = false
    this.mesh.name = 'finish'
  }

  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.round(width))
    const h = Math.max(1, Math.round(height))
    if (this.target.width === w && this.target.height === h) return
    this.target.setSize(w, h)
    ;(this.material.uniforms.uTexel!.value as { set(x: number, y: number): void }).set(1 / w, 1 / h)
  }

  /** The renderer must be back on the screen. */
  draw(renderer: WebGLRenderer, camera: PerspectiveCamera, toSun: Vector3, shafts: number): void {
    aimShafts(this.material, camera, toSun, shafts)
    const autoReset = renderer.info.autoReset
    // The pass is one triangle; the overlay should keep counting the scene.
    renderer.info.autoReset = false
    renderer.render(this.mesh, this.camera)
    renderer.info.autoReset = autoReset
  }

  dispose(): void {
    this.target.dispose()
    this.mesh.geometry.dispose()
    this.material.dispose()
  }
}
