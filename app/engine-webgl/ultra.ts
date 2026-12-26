import {
  BufferAttribute,
  BufferGeometry,
  DepthTexture,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearSRGBColorSpace,
  Mesh,
  NearestFilter,
  OrthographicCamera,
  PCFShadowMap,
  RGBAFormat,
  UnsignedIntType,
  Vector3,
  WebGLRenderTarget,
  type DirectionalLight,
  type Material,
  type MeshToonMaterial,
  type Object3D,
  type PerspectiveCamera,
  type Scene,
  type ShaderMaterial,
  type WebGLRenderer,
} from 'three'
import { aimShafts, createAOMaterial, createFinishMaterial, setUltraFinish } from './materials/finish'
import { LOOK_TOON_LIGHTS } from './materials/look'
import { shadowCaster, shadowViewer, sunShadowHooksFit } from './materials/shadow'
import type { RenderPlan } from '../engine/render-plan'

const SHADOW_HALF = 400
const SHADOW_MAP_SIZE = 2048
/** Metres along the view for the covered square's centre: where the view meets the ground, within these. */
const SHADOW_AHEAD_MIN = 60
const SHADOW_AHEAD_MAX = 350
/** How far the light's camera stands back toward the sun, so ridges up to this far cast. */
const SHADOW_BACK = 3000
/** Depth range past the square's centre, for valleys far below the camera. */
const SHADOW_BELOW = 2500
const TAG_INTERVAL = 0.5

/**
 * Toon materials that never cast: flat cards, grass and flowers, lit windows,
 * and the coarse terrain and far ring, since the detail patches cover the whole map.
 */
const NO_CAST = /^(foliage-(card|grass|meadow|flowers)|building-windows|terrain$)/

const UP = new Vector3(0, 1, 0)

export interface TargetScan {
  width: number
  height: number
  nonFinite: number
  /** Pixels over 2 in luminance and over 4 times the brightest of their 8 neighbours. */
  lone: number
  max: number
  /** Pixels with a channel below zero, which the display encoding turns into NaN. */
  negative: number
  min: number
  /** Pixels whose alpha is outside 0 to 1; the light shafts read alpha as open sky. */
  alphaOut: number
  alphaMax: number
  /** Up to 8 offending pixels: x, y from the bottom, and their r, g, b, a. */
  examples: number[][]
}

declare global {
  interface Window {
    __ultraScan?: () => { scene: TargetScan; ao: TargetScan | null; mips: MipScan[] } | null
  }
}

function halfToFloat(h: number): number {
  const e = (h >> 10) & 0x1f
  const m = h & 0x3ff
  const sign = h & 0x8000 ? -1 : 1
  if (e === 0) return sign * m * 2 ** -24
  if (e === 31) return m ? Number.NaN : sign * Infinity
  return sign * (1 + m / 1024) * 2 ** (e - 15)
}

export interface MipScan {
  level: number
  nonFinite: number
  /** Brightest luminance; a box-filtered level can never exceed level 0's. */
  max: number
}

/** Debug only: allocates. */
function scanMip(renderer: WebGLRenderer, target: WebGLRenderTarget, level: number): MipScan {
  const gl = renderer.getContext() as WebGL2RenderingContext
  const texture = (renderer.properties.get(target.texture) as { __webglTexture?: WebGLTexture }).__webglTexture
  const out: MipScan = { level, nonFinite: 0, max: 0 }
  if (!texture) return out
  const w = Math.max(1, target.width >> level)
  const h = Math.max(1, target.height >> level)
  const fb = gl.createFramebuffer()
  const previous = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, level)
  const px = new Float32Array(w * h * 4)
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px)
  else out.nonFinite = -1
  gl.bindFramebuffer(gl.FRAMEBUFFER, previous)
  gl.deleteFramebuffer(fb)
  for (let k = 0; k < w * h; k++) {
    const r = px[k * 4]!
    const g = px[k * 4 + 1]!
    const b = px[k * 4 + 2]!
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(px[k * 4 + 3]!)) {
      out.nonFinite++
      continue
    }
    out.max = Math.max(out.max, 0.2126 * r + 0.7152 * g + 0.0722 * b)
  }
  return out
}

/** Debug only: allocates. */
function scanTarget(renderer: WebGLRenderer, target: WebGLRenderTarget): TargetScan {
  const { width, height } = target
  const raw = new Uint16Array(width * height * 4)
  renderer.readRenderTargetPixels(target, 0, 0, width, height, raw)
  const px = new Float32Array(raw.length)
  for (let i = 0; i < raw.length; i++) px[i] = halfToFloat(raw[i]!)
  const lum = new Float32Array(width * height)
  const out: TargetScan = { width, height, nonFinite: 0, lone: 0, max: 0, negative: 0, min: 0, alphaOut: 0, alphaMax: 0, examples: [] }
  for (let k = 0; k < width * height; k++) {
    const r = px[k * 4]!
    const g = px[k * 4 + 1]!
    const b = px[k * 4 + 2]!
    const a = px[k * 4 + 3]!
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a)) {
      out.nonFinite++
      if (out.examples.length < 8) out.examples.push([k % width, Math.floor(k / width), r, g, b, a])
      lum[k] = 0
      continue
    }
    const low = Math.min(r, g, b)
    if (low < -1e-3) {
      out.negative++
      if (out.examples.length < 8) out.examples.push([k % width, Math.floor(k / width), r, g, b, a])
    }
    out.min = Math.min(out.min, low)
    out.alphaMax = Math.max(out.alphaMax, a)
    if (a > 1.001 || a < -0.001) {
      out.alphaOut++
      if (out.examples.length < 8) out.examples.push([k % width, Math.floor(k / width), r, g, b, a])
    }
    lum[k] = 0.2126 * r + 0.7152 * g + 0.0722 * b
    out.max = Math.max(out.max, lum[k]!)
  }
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const k = y * width + x
      const l = lum[k]!
      if (l <= 2) continue
      let near = 0
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) near = Math.max(near, lum[k + dy * width + dx]!)
      if (l > 4 * near) {
        out.lone++
        if (out.examples.length < 8) out.examples.push([x, y, px[k * 4]!, px[k * 4 + 1]!, px[k * 4 + 2]!, px[k * 4 + 3]!])
      }
    }
  }
  return out
}

function isToon(material: Material | Material[]): material is MeshToonMaterial {
  return !Array.isArray(material) && (material as MeshToonMaterial).isMeshToonMaterial === true
}

export class Ultra {
  private shadowsOn = false
  private casters = 0
  private tagClock = 0
  private readonly scratch: { forward: Vector3; right: Vector3; up: Vector3; centre: Vector3 } = {
    forward: new Vector3(),
    right: new Vector3(),
    up: new Vector3(),
    centre: new Vector3(),
  }

  private pass: UltraPass | null = null

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly sun: DirectionalLight,
    private readonly samples: number,
    private readonly groundAt: (x: number, z: number) => number,
  ) {
    const shadow = sun.shadow
    shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE)
    const camera = shadow.camera as OrthographicCamera
    camera.left = -SHADOW_HALF
    camera.right = SHADOW_HALF
    camera.top = SHADOW_HALF
    camera.bottom = -SHADOW_HALF
    camera.near = 1
    camera.far = SHADOW_BACK + SHADOW_BELOW
    camera.updateProjectionMatrix()
    // Depth units over a 5.5 km range: 0.1 m. The normal offset, in metres,
    // one texel, is what keeps sunlit slopes free of acne.
    shadow.bias = -0.00002
    shadow.normalBias = 0.4
    // Texels of the PCF disc: with its five taps at a fixed turn, wider shows them as steps.
    shadow.radius = 2
    renderer.shadowMap.type = PCFShadowMap
    if (!sunShadowHooksFit(LOOK_TOON_LIGHTS)) console.warn('Ultra shadows: the toon shadow hooks no longer match three.js')
  }

  /** `strength` 0 to 1 is how dark a shadow is, faded for overcast and night. */
  update(plan: RenderPlan, dt: number, scene: Scene, camera: PerspectiveCamera, toSun: Vector3, strength: number): void {
    if (plan.shadows !== this.shadowsOn) {
      this.shadowsOn = plan.shadows
      this.renderer.shadowMap.enabled = plan.shadows
      this.sun.castShadow = plan.shadows
      this.tagClock = 0
      this.tag(scene)
      if (!plan.shadows) {
        this.sun.target.position.set(0, 0, 0)
        this.sun.target.updateMatrixWorld()
        this.sun.position.copy(toSun).multiplyScalar(10000)
      }
    }
    if (!plan.shadows) return
    this.tagClock += dt
    if (this.tagClock >= TAG_INTERVAL) {
      this.tagClock = 0
      this.tag(scene)
    }
    this.place(camera, toSun)
    // Low sun: the map's texels stretch along the ground and the shade step covers most faces anyway.
    const sunUp = Math.min(Math.max((toSun.y - 0.03) / 0.1, 0), 1)
    this.sun.shadow.intensity = strength * sunUp
    shadowViewer.value.copy(camera.position)
  }

  /** Snapped to whole texels so edges do not crawl as it moves. */
  private place(camera: PerspectiveCamera, toSun: Vector3): void {
    const { forward, right, up, centre } = this.scratch
    camera.getWorldDirection(forward)
    const p = camera.position
    const above = p.y - this.ground(p.x, p.z, p.y)
    const ahead = forward.y < -0.02 ? above / -forward.y : SHADOW_AHEAD_MAX
    centre.copy(p).addScaledVector(forward, Math.min(Math.max(ahead, SHADOW_AHEAD_MIN), SHADOW_AHEAD_MAX))
    centre.y = this.ground(centre.x, centre.z, centre.y)
    // The light camera's own axes, as `lookAt` builds them with +Y up.
    right.crossVectors(UP, toSun)
    if (right.lengthSq() < 1e-8) right.set(1, 0, 0)
    right.normalize()
    up.crossVectors(toSun, right)
    const texel = (2 * SHADOW_HALF) / SHADOW_MAP_SIZE
    const x = Math.round(centre.dot(right) / texel) * texel
    const y = Math.round(centre.dot(up) / texel) * texel
    const z = centre.dot(toSun)
    centre.copy(right).multiplyScalar(x).addScaledVector(up, y).addScaledVector(toSun, z)
    this.sun.target.position.copy(centre)
    this.sun.target.updateMatrixWorld()
    this.sun.position.copy(centre).addScaledVector(toSun, SHADOW_BACK)
    this.sun.updateMatrixWorld()
  }

  private ground(x: number, z: number, fallback: number): number {
    try {
      return this.groundAt(x, z)
    } catch {
      return fallback
    }
  }

  private tag(scene: Scene): void {
    const on = this.shadowsOn
    this.casters = 0
    scene.traverse((object: Object3D) => {
      const mesh = object as Mesh
      if (!mesh.isMesh || !isToon(mesh.material)) return
      const material = mesh.material
      mesh.receiveShadow = on
      const cast = on && !material.transparent && !NO_CAST.test(material.name)
      mesh.castShadow = cast
      if (cast) this.casters++
      if (cast && !mesh.customDepthMaterial) mesh.customDepthMaterial = shadowCaster(material)
    })
  }

  draw(plan: RenderPlan, scene: Scene, camera: PerspectiveCamera, width: number, height: number, toSun: Vector3, shafts: number): void {
    if (!this.pass) {
      const pass = new UltraPass(this.samples)
      this.pass = pass
      window.__ultraScan = () => pass.scan(this.renderer)
    }
    this.pass.draw(this.renderer, plan, scene, camera, width, height, toSun, shafts)
  }

  stats(): { shadowCasters: number; shadowStrength: number } {
    return { shadowCasters: this.casters, shadowStrength: this.shadowsOn ? Math.round(this.sun.shadow.intensity * 100) / 100 : 0 }
  }

  dispose(): void {
    if (this.pass) delete window.__ultraScan
    this.pass?.dispose()
  }
}

class UltraPass {
  private readonly target: WebGLRenderTarget
  private readonly aoTarget: WebGLRenderTarget
  private readonly finish: ShaderMaterial
  private readonly ao: ShaderMaterial
  private readonly mesh: Mesh
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private aoUsed = false

  constructor(samples: number) {
    const depth = new DepthTexture(1, 1, UnsignedIntType)
    // Half float keeps light over 1 for the tone curve. Its mipmaps are the bloom's blur, as on High.
    this.target = new WebGLRenderTarget(1, 1, {
      type: HalfFloatType,
      colorSpace: LinearSRGBColorSpace,
      samples,
      generateMipmaps: true,
      minFilter: LinearMipmapLinearFilter,
      magFilter: LinearFilter,
      depthBuffer: true,
      depthTexture: depth,
    })
    this.target.texture.name = 'finish-ultra'
    this.aoTarget = new WebGLRenderTarget(1, 1, {
      type: HalfFloatType,
      format: RGBAFormat,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
      depthBuffer: false,
    })
    this.aoTarget.texture.name = 'ultra-ao'
    this.finish = createFinishMaterial(this.target.texture, { depth, ao: this.aoTarget.texture })
    this.ao = createAOMaterial(depth)
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
    this.mesh = new Mesh(geometry, this.finish)
    this.mesh.frustumCulled = false
  }

  draw(renderer: WebGLRenderer, plan: RenderPlan, scene: Scene, camera: PerspectiveCamera, width: number, height: number, toSun: Vector3, shafts: number): void {
    const w = Math.max(1, Math.round(width))
    const h = Math.max(1, Math.round(height))
    if (this.target.width !== w || this.target.height !== h) {
      this.target.setSize(w, h)
      this.aoTarget.setSize(Math.ceil(w / 2), Math.ceil(h / 2))
    }
    const u = this.finish.uniforms
    ;(u.uTexel!.value as { set(x: number, y: number): void }).set(1 / w, 1 / h)
    setUltraFinish(this.finish, plan.ao, plan.tone)
    aimShafts(this.finish, camera, toSun, shafts)

    renderer.setRenderTarget(this.target)
    renderer.render(scene, camera)

    const autoReset = renderer.info.autoReset
    // The passes are one triangle each; the overlay should keep counting the scene.
    renderer.info.autoReset = false
    this.aoUsed = plan.ao
    if (plan.ao) {
      const tanHalf = Math.tan((camera.fov * Math.PI) / 360)
      const a = this.ao.uniforms
      ;(a.uTexel!.value as { set(x: number, y: number): void }).set(1 / w, 1 / h)
      ;(a.uNearFar!.value as { set(x: number, y: number): void }).set(camera.near, camera.far)
      ;(a.uTanHalf!.value as { set(x: number, y: number): void }).set(tanHalf * camera.aspect, tanHalf)
      ;(u.uNearFar!.value as { set(x: number, y: number): void }).set(camera.near, camera.far)
      ;(u.uAOTexel!.value as { set(x: number, y: number): void }).set(1 / this.aoTarget.width, 1 / this.aoTarget.height)
      this.mesh.material = this.ao
      renderer.setRenderTarget(this.aoTarget)
      renderer.render(this.mesh, this.camera)
    }
    this.mesh.material = this.finish
    renderer.setRenderTarget(null)
    renderer.render(this.mesh, this.camera)
    renderer.info.autoReset = autoReset
  }

  scan(renderer: WebGLRenderer): { scene: TargetScan; ao: TargetScan | null; mips: MipScan[] } {
    return {
      scene: scanTarget(renderer, this.target),
      ao: this.aoUsed ? scanTarget(renderer, this.aoTarget) : null,
      mips: [2, 3, 4, 5].map((level) => scanMip(renderer, this.target, level)),
    }
  }

  dispose(): void {
    this.target.depthTexture?.dispose()
    this.target.dispose()
    this.aoTarget.dispose()
    this.mesh.geometry.dispose()
    this.finish.dispose()
    this.ao.dispose()
  }
}
