/**
 * Reads how far the scene is at one point of the frame, for photo mode's
 * focus: one pixel drawn from the scene depth and read back. Made on the
 * first focus and kept for the next, so a tap compiles nothing.
 */
import { clamp, float, floor, log, perspectiveDepthToViewZ, select, texture, uniform, vec4 } from 'three/tsl'
import { DepthTexture, NodeMaterial, QuadMesh, RenderTarget, Vector2, type PerspectiveCamera, type Texture, type WebGPURenderer } from 'three/webgpu'

/** Depth past this is the sky, focused at infinity. */
const SKY = 0.999999
/** Packed value for the sky. */
const SKY_PACKED = 65535

export class FocusProbe {
  private readonly target = new RenderTarget(1, 1, { depthBuffer: false })
  private readonly material = new NodeMaterial()
  private readonly quad: QuadMesh
  private readonly placeholder = new DepthTexture(1, 1)
  /** Where to read, 0 to 1 across and down the frame. */
  private readonly at = uniform(new Vector2(0.5, 0.5))
  private readonly depth = texture(this.placeholder, this.at)
  private readonly near = uniform(0.1)
  private readonly far = uniform(1000)
  private busy = false

  constructor(private readonly renderer: WebGPURenderer) {
    // Metres packed as a logarithm in 16 bits, as the poster's scene mask does.
    const d = this.depth.x
    const viewZ = perspectiveDepthToViewZ(d, this.near, this.far).negate()
    const packed = floor(clamp(log(viewZ.div(this.near)).div(log(this.far.div(this.near))), 0, 1).mul(65534).add(0.5))
    const v = select(d.lessThan(SKY), packed, float(SKY_PACKED))
    const hi = floor(v.div(256))
    this.material.fragmentNode = vec4(0, hi.div(255), v.sub(hi.mul(256)).div(255), 1)
    this.material.depthTest = false
    this.material.depthWrite = false
    this.quad = new QuadMesh(this.material)
  }

  /**
   * Metres along the view to the scene at (`u`, `v`), 0 to 1 from the top
   * left; Infinity on the sky; null while another read is in flight. Call
   * right after a frame is drawn, before the next overwrites `depth`.
   */
  async read(depth: Texture, camera: PerspectiveCamera, u: number, v: number): Promise<number | null> {
    if (this.busy) return null
    this.busy = true
    try {
      this.depth.value = depth
      // Render targets are sampled as the screen is laid out, from the top left.
      this.at.value.set(u, v)
      this.near.value = camera.near
      this.far.value = camera.far
      const before = this.renderer.getRenderTarget()
      this.renderer.setRenderTarget(this.target)
      this.quad.render(this.renderer)
      this.renderer.setRenderTarget(before)
      const bytes = (await this.renderer.readRenderTargetPixelsAsync(this.target, 0, 0, 1, 1)) as Uint8Array
      const packed = bytes[1]! * 256 + bytes[2]!
      return packed >= SKY_PACKED ? Infinity : camera.near * Math.exp((packed / 65534) * Math.log(camera.far / camera.near))
    } finally {
      this.busy = false
    }
  }

  dispose(): void {
    this.target.dispose()
    this.material.dispose()
    this.placeholder.dispose()
  }
}
