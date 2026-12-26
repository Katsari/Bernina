/**
 * The volumetric clouds' own draws, made once a frame before the frame's
 * full-screen pass reads them:
 *
 * 1. The cloud shadow map round the eye (`lighting/cloud-shadow.ts` reads it).
 * 2. The march: one of every 2 by 2 pixels of the cloud buffer, in turn, is
 *    marched through the cloud layer toward the view, with a few steps
 *    toward the sun from each, and hazed by the air in front of the cloud.
 * 3. The resolve: each buffer pixel takes the new march where it was marched
 *    and its own last value, found again where the cloud was last frame,
 *    elsewhere. So a pixel is marched every fourth frame and the rest is
 *    reprojected.
 * 4. God rays: how much open, cloudless sky lies on the way from each pixel
 *    toward the sun on screen.
 *
 * The clouds seen are the painted sprites (`lighting/painted-clouds.ts`),
 * placed where this field has cloud; the march is kept for the god rays.
 * The buffer reaches `OVERSCAN` of the view past each edge. Targets are
 * named for the GPU pass timers.
 */
import {
  HalfFloatType, LinearFilter, Matrix4, NodeMaterial, NodeUpdateType, QuadMesh, RedFormat, RenderTarget, RendererUtils, TempNode, Vector2, Vector3, Vector4,
  type NodeFrame, type PassNode, type PerspectiveCamera, type TextureNode,
} from 'three/webgpu'
import {
  Break, Fn, If, Loop, abs, clamp, dot, exp, float, getScreenPositionFromClip, getViewPosition, interleavedGradientNoise, max, min, mix, outputStruct, passTexture, pow, property,
  select, smoothstep, texture, uniform, uv, vec3, vec4,
} from 'three/tsl'
import type { Node } from 'three/webgpu'
import type { FrameUniforms } from '../../lighting/frame-uniforms'
import { cloudField } from '../../lighting/cloud-volume'
import { DRIFT_WRAP } from '../../weather/wind'
import { DECK_SCALES } from '../../sky/cloud-deck'
import { airAlong } from '../../lighting/aerial'
import { skyRadiance } from '../../lighting/sky'
import type { TierSettings } from '../settings'
import { isSky } from '../sky-mask'
import { AIR_LOOK } from '../../painterly/look/air'

/** Share of the view's width and height the buffer reaches past each edge. */
export const OVERSCAN = 0.1
/** Metres past which no cloud is marched; the haze has taken them by then. */
const FARTHEST = 60_000
/** Shortest march step, metres, so a short path through the layer is not oversampled. */
const SHORTEST_STEP = 25
/** Metres toward the sun the light march reaches at most, and its steps as shares of that. */
const LIGHT_REACH = 1400
const LIGHT_SHARES = [0.04, 0.12, 0.26, 0.5, 0.9] as const
/** The 2 by 2 pixel marched in each of four frames, in an order that spreads them. */
const MARCH_ORDER = [[0, 0], [1, 1], [1, 0], [0, 1]] as const
/**
 * Where in its pixel each march of that pixel aims, in turn (Halton 2 and 3,
 * centred): a cloud edge is far thinner than a pixel, so a ray through the
 * middle alone draws the outline as steps.
 */
const SUBPIXEL = [[0, -0.167], [-0.25, 0.167], [0.25, -0.389], [-0.375, -0.056], [0.125, 0.278], [-0.125, -0.278], [0.375, 0.056], [-0.438, 0.389]] as const
/** Share of a marched pixel that takes the new march when its history is good; more lets the march's noise through as flicker. */
const FRESH_SHARE = 0.15
/** Metres the eye may jump in one frame before the history is dropped as a cut. */
const CUT_METRES = 400
/** Metres across the cloud shadow map, round the eye. */
const SHADOW_SPAN = 24_000
/** Brightness of the sun's and the sky's light on the clouds, tuned so lit tops stay sculpted and never clip into bloom. */
const SUN_GAIN = 0.56
const SKY_GAIN = 0.36
/** How fast the sky's light fades with the optical depth of the cloud toward the sun. */
const SKY_SHADE = 0.16
/** Forward and back lobes of the clouds' scattering, and the forward lobe's share: the silver lining against the sun. */
const FORWARD_G = 0.62
const BACK_G = -0.22
const FORWARD_SHARE = 0.52
/** Light scattered many times inside a cloud: each octave keeps this share of the last one's light, extinction and anisotropy. */
const OCTAVE_LIGHT = 0.52
const OCTAVE_DEPTH = 0.38
const OCTAVES = 3
/** Metres the dark rim of a cloud's lit side is measured over. */
const POWDER_METRES = 75

export interface CloudBufferTextures {
  /** rgb pre-multiplied lit and hazed volumetric cloud radiance, a transmittance (1 clear sky to 0 opaque cloud). */
  clouds: TextureNode
  /** r how much open sky lies toward the sun, 0 to 1; 0 while the sun is off screen. */
  rays: TextureNode
}

function linearTexture(target: RenderTarget, name: string, index = 0): void {
  target.textures[index]!.name = name
  target.textures[index]!.minFilter = LinearFilter
  target.textures[index]!.magFilter = LinearFilter
  target.textures[index]!.generateMipmaps = false
}

function pairTarget(name: string): RenderTarget {
  const target = new RenderTarget(1, 1, { depthBuffer: false, type: HalfFloatType, count: 2 })
  linearTexture(target, name, 0)
  linearTexture(target, `${name} info`, 1)
  return target
}

/**
 * The camera's projection without the temporal resolve's sub-pixel jitter.
 * The buffer is gathered over frames and read by the sky a frame later, so
 * a jittered march would shake every cloud by up to half a pixel.
 */
function unjitteredProjection(camera: PerspectiveCamera, out: Matrix4): Matrix4 {
  const near = camera.near
  const top = (near * Math.tan((camera.fov * Math.PI) / 360)) / camera.zoom
  const width = camera.aspect * 2 * top
  let left = -0.5 * width
  if (camera.filmOffset !== 0) left += (near * camera.filmOffset) / camera.getFilmWidth()
  return out.makePerspective(left, left + width, top, -top, near, camera.far, camera.coordinateSystem, camera.reversedDepth)
}

/** Henyey-Greenstein phase for the cosine `mu` between light and view, scaled so light scattered evenly is 1. */
function phase(mu: Node<'float'>, g: number): Node<'float'> {
  return float(1 - g * g).div(pow(mu.mul(-2 * g).add(1 + g * g), 1.5))
}

export class CloudBufferNode extends TempNode {
  static get type(): string {
    return 'CloudBufferNode'
  }

  private readonly march = pairTarget('clouds march')
  private readonly history = [pairTarget('clouds'), pairTarget('clouds')] as const
  /** Fixed output texture for `cloudsPass`, avoiding ping-pong texture swapping inside cached WebGPU bind groups. */
  private readonly cloudOutput = new RenderTarget(1, 1, { depthBuffer: false, type: HalfFloatType })
  private readonly raysTarget = new RenderTarget(1, 1, { depthBuffer: false, type: HalfFloatType, format: RedFormat })
  private readonly shadowTarget = new RenderTarget(1, 1, { depthBuffer: false, type: HalfFloatType, format: RedFormat })
  private readonly marchMaterial = new NodeMaterial()
  private readonly resolveMaterial = new NodeMaterial()
  private readonly copyMaterial = new NodeMaterial()
  private readonly raysMaterial = new NodeMaterial()
  private raysBuilt = false
  private readonly shadowMaterial = new NodeMaterial()
  private readonly quad = new QuadMesh(this.shadowMaterial)
  private readonly projectionInverse = uniform(new Matrix4())
  /** This frame's projection without jitter, for reading the buffer at a pixel of the jittered scene. */
  private readonly projection = uniform(new Matrix4())
  private readonly cameraWorld = uniform(new Matrix4())
  private readonly eye = uniform(new Vector3())
  private readonly lastViewProjection = uniform(new Matrix4())
  private readonly bufferSize = uniform(new Vector2(1, 1))
  private readonly marchSize = uniform(new Vector2(1, 1))
  private readonly marchPixel = uniform(new Vector2())
  private readonly marchAim = uniform(new Vector2())
  private readonly noiseShift = uniform(0)
  /** Metres the wind carried the clouds along x and z since the last frame. */
  private readonly driftStep = uniform(new Vector2())
  private readonly lastDrift = new Vector2(NaN, NaN)
  /** World XZ of the middle of this node's cloud shadow map, metres. */
  private readonly shadowOrigin = uniform(new Vector2())
  private readonly historyOn = uniform(0)
  /** xy the sun's place on screen, z 0 to 1 how much its rays show. */
  private readonly sunScreen = uniform(new Vector3())
  private readonly previousColour: TextureNode
  private readonly previousInfo: TextureNode
  /** The buffer just resolved, for this node's own god rays and copy into `cloudOutput`. */
  private readonly resolvedColour: TextureNode
  private readonly latest: CloudBufferTextures
  private readonly marchColour = texture(this.march.textures[0]!)
  private readonly marchInfo = texture(this.march.textures[1]!)
  private current = 0
  private frames = 0
  private onScreen = false
  private cutFrames = 4
  private readonly lastEye = new Vector3(Infinity, 0, 0)
  private readonly size = new Vector2()
  private readonly sunPoint = new Vector3()
  private readonly sunClip = new Vector4()
  private readonly viewProjectionNow = new Matrix4()
  // Filled by `resetRendererState` on the first frame.
  private state = {} as RendererUtils.RendererState

  constructor(
    private readonly frameUniforms: FrameUniforms,
    private readonly depth: TextureNode,
    private readonly camera: PerspectiveCamera,
    private readonly settings: TierSettings,
  ) {
    super('vec4')
    this.updateBeforeType = NodeUpdateType.FRAME
    linearTexture(this.cloudOutput, 'clouds output')
    this.raysTarget.texture.name = 'god rays'
    this.shadowTarget.texture.name = 'cloud shadow'
    this.shadowTarget.texture.minFilter = LinearFilter
    this.shadowTarget.texture.magFilter = LinearFilter
    this.previousColour = texture(this.history[1].textures[0]!)
    this.previousInfo = texture(this.history[1].textures[1]!)
    this.resolvedColour = texture(this.history[0].textures[0]!)
    // three reads a pass texture's node to know when to call `updateBefore`; this node is not a PassNode, but that is all it reads.
    const asPass = this as unknown as PassNode
    this.latest = {
      clouds: passTexture(asPass, this.cloudOutput.texture),
      rays: passTexture(asPass, this.raysTarget.texture),
    }
  }

  /**
   * Whether the frames drawn reach the screen. Only then does the node hand
   * its shadow map to the frame uniforms: a graph drawn only
   * to build its pipelines would put its own, older clouds on screen.
   */
  get shown(): boolean {
    return this.onScreen
  }

  set shown(on: boolean) {
    // Drawn only now and then while hidden, the history is stale.
    if (on && !this.onScreen) this.cutFrames = 4
    this.onScreen = on
  }

  textures(): CloudBufferTextures {
    return this.latest
  }

  /** The targets, by name, for the frame checks. */
  targets(): Record<string, RenderTarget> {
    return { 'clouds march': this.march, clouds: this.history[this.current]!, 'god rays': this.raysTarget, 'cloud shadow': this.shadowTarget }
  }

  override updateBefore(frame: NodeFrame): undefined {
    const renderer = frame.renderer
    if (!renderer) return undefined
    this.state = RendererUtils.resetRendererState(renderer, this.state)
    const u = this.frameUniforms
    const camera = this.camera

    const drawn = renderer.getDrawingBufferSize(this.size)
    const width = Math.max(2, Math.round(drawn.x * this.settings.cloudScale))
    const height = Math.max(2, Math.round(drawn.y * this.settings.cloudScale))
    if (this.history[0].width !== width || this.history[0].height !== height) {
      for (const target of this.history) target.setSize(width, height)
      this.march.setSize(Math.ceil(width / 2), Math.ceil(height / 2))
      this.cloudOutput.setSize(width, height)
      this.raysTarget.setSize(width, height)
      this.cutFrames = 4
    }
    this.bufferSize.value.set(width, height)
    this.marchSize.value.set(Math.ceil(width / 2), Math.ceil(height / 2))
    const shadowSize = this.settings.cloudShadowSize
    if (this.shadowTarget.width !== shadowSize) this.shadowTarget.setSize(shadowSize, shadowSize)

    unjitteredProjection(camera, this.projection.value)
    this.projectionInverse.value.copy(this.projection.value).invert()
    this.cameraWorld.value.copy(camera.matrixWorld)
    this.eye.value.setFromMatrixPosition(camera.matrixWorld)
    this.viewProjectionNow.multiplyMatrices(this.projection.value, camera.matrixWorldInverse)
    if (this.eye.value.distanceTo(this.lastEye) > CUT_METRES) this.cutFrames = 4
    this.lastEye.copy(this.eye.value)
    this.historyOn.value = this.cutFrames > 0 ? 0 : 1
    this.cutFrames = Math.max(0, this.cutFrames - 1)
    // Our own count: three's frame id can step more than once between two of our frames.
    this.frames++
    const order = MARCH_ORDER[this.frames % 4]!
    this.marchPixel.value.set(order[0], order[1])
    const aim = SUBPIXEL[Math.floor(this.frames / 4) % SUBPIXEL.length]!
    this.marchAim.value.set(aim[0], aim[1])
    this.noiseShift.value = (this.frames % 32) * 5.588
    const drift = u.cloudDrift.value
    const wrapped = (d: number) => d - Math.round(d / DRIFT_WRAP) * DRIFT_WRAP
    this.driftStep.value.set(Number.isNaN(this.lastDrift.x) ? 0 : wrapped(drift.x - this.lastDrift.x), Number.isNaN(this.lastDrift.y) ? 0 : wrapped(drift.y - this.lastDrift.y))
    this.lastDrift.set(drift.x, drift.y)

    const sun = this.sunPoint.copy(u.sunDirection.value).multiplyScalar(1e4).add(this.eye.value)
    const clip = this.sunClip.set(sun.x, sun.y, sun.z, 1).applyMatrix4(this.viewProjectionNow)
    const sx = (clip.x / clip.w) * 0.5 + 0.5
    const sy = 0.5 - (clip.y / clip.w) * 0.5
    // The rays fade as the sun leaves the screen, over a third of its width.
    const outside = Math.max(0, -sx, sx - 1, -sy, sy - 1)
    this.sunScreen.value.set(sx, sy, clip.w > 0 ? Math.max(0, 1 - outside / 0.35) : 0)

    // The shadows drift a few metres a second, so every other frame is enough; the map and its origin move together.
    if (this.frames % 2 === 0 || (this.onScreen && u.cloudShadow.value !== this.shadowTarget.texture)) {
      const texel = SHADOW_SPAN / shadowSize
      this.shadowOrigin.value.set(Math.round(this.eye.value.x / texel) * texel, Math.round(this.eye.value.z / texel) * texel)
      this.draw(renderer, this.shadowMaterial, this.shadowTarget)
    }
    this.draw(renderer, this.marchMaterial, this.march)
    const target = this.history[this.current]!
    const previous = this.history[1 - this.current]!
    this.previousColour.value = previous.textures[0]!
    this.previousInfo.value = previous.textures[1]!
    this.draw(renderer, this.resolveMaterial, target)
    this.resolvedColour.value = target.textures[0]!
    this.draw(renderer, this.copyMaterial, this.cloudOutput)
    if (this.onScreen) this.publish()
    // With the sun off screen the composite gives the rays no weight, so the draw is skipped, but for one
    // in the first frame, under the loading screen, that builds its pipeline before the sun first comes into view.
    if (this.settings.godRayTaps > 0 && (this.sunScreen.value.z > 0 || !this.raysBuilt)) {
      this.draw(renderer, this.raysMaterial, this.raysTarget)
      this.raysBuilt = true
    }
    this.lastViewProjection.value.copy(this.viewProjectionNow)
    this.current = 1 - this.current

    RendererUtils.restoreRendererState(renderer, this.state)
    return undefined
  }

  /** Hands this frame's shadow map, with the origin it was drawn for, to the frame uniforms. */
  private publish(): void {
    const u = this.frameUniforms
    u.cloudShadowOrigin.value.copy(this.shadowOrigin.value)
    u.cloudShadowScale.value = 1 / SHADOW_SPAN
    u.cloudShadow.value = this.shadowTarget.texture
  }

  private draw(renderer: NonNullable<NodeFrame['renderer']>, material: NodeMaterial, target: RenderTarget): void {
    this.quad.material = material
    this.quad.name = material.name
    renderer.setRenderTarget(target)
    this.quad.render(renderer)
  }

  override setup(): Node<'vec4'> {
    const u = this.frameUniforms
    const field = cloudField(u)
    const sky = skyRadiance(u)
    const settings = this.settings

    /** Screen UV, which may lie past the edges, for a buffer UV. */
    const screenOf = (bufferUV: Node<'vec2'>) => bufferUV.mul(1 + 2 * OVERSCAN).sub(OVERSCAN)
    const bufferOf = (screen: Node<'vec2'>) => screen.add(OVERSCAN).div(1 + 2 * OVERSCAN)
    const rayOf = (screen: Node<'vec2'>) => this.cameraWorld.mul(vec4(getViewPosition(screen, float(0.5), this.projectionInverse), 0)).xyz.normalize()
    /** Metres to the ground at a buffer pixel's middle, or `FARTHEST` over the sky and past the screen's edges. */
    const groundLimit = (screen: Node<'vec2'>) => {
      const depth = this.depth.sample(clamp(screen, 0, 1)).r
      const onScreen = screen.x.greaterThanEqual(0).and(screen.x.lessThanEqual(1)).and(screen.y.greaterThanEqual(0)).and(screen.y.lessThanEqual(1))
      const metres = getViewPosition(clamp(screen, 0, 1), depth, this.projectionInverse).length()
      return min(select(onScreen.and(isSky(depth).not()), metres, float(FARTHEST)), FARTHEST)
    }

    // 1. Shadow map: the share of the sun a column through the layer, along the sun, takes away.
    this.shadowMaterial.name = 'cloud shadow'
    this.shadowMaterial.fragmentNode = Fn(() => {
      const world = uv().sub(0.5).mul(SHADOW_SPAN).add(this.shadowOrigin)
      const sun = u.sunDirection
      const rise = max(sun.y, 0.25)
      const length = u.cloudTopY.sub(u.cloudBaseY).div(rise)
      const step = length.div(settings.cloudShadowSteps)
      const depth = float(0).toVar()
      for (let k = 0; k < settings.cloudShadowSteps; k++) {
        const along = step.mul(k + 0.5)
        const point = vec3(world.x, u.cloudBaseY, world.y).add(vec3(sun.x, rise, sun.z).mul(along))
        depth.addAssign(field.coarse(point))
      }
      const column = float(1).sub(exp(depth.mul(step).mul(u.cloudExtinction).negate()))
      // Under a grey deck the deck casts the shadow, and its gaps let the sun through onto the land.
      const drifted = world.sub(u.cloudDrift.xy)
      const noise = float(0).toVar()
      for (const scale of DECK_SCALES) {
        noise.addAssign(u.cloudNoise.sample(vec3(drifted.x, u.cloudDrift.z.mul(0.25), drifted.y).div(scale.tile)).level(float(0))[(['r', 'g', 'b'] as const)[scale.channel]].mul(scale.weight))
      }
      const deckShade = smoothstep(-AIR_LOOK.clouds.deckSoft, AIR_LOOK.clouds.deckSoft, noise.sub(u.cloudDeck.y))
      const shade = mix(column, deckShade, smoothstep(0, 0.5, u.cloudDeck.x))
      return vec4(shade, 0, 0, 1)
    })()

    // 2. March.
    const marchColour = property('vec4')
    const marchInfo = property('vec4')
    this.marchMaterial.name = 'clouds march'
    this.marchMaterial.colorNode = Fn(() => {
      const block = uv().mul(this.marchSize).floor()
      const pixel = block.mul(2).add(this.marchPixel)
      const screen = screenOf(pixel.add(0.5).add(this.marchAim).div(this.bufferSize))
      const direction = rayOf(screen).toVar()
      const eye = this.eye
      const limit = groundLimit(screen)
      const dy = select(abs(direction.y).lessThan(1e-4), float(1e-4), direction.y)
      const toBase = u.cloudBaseY.sub(eye.y).div(dy)
      const toTop = u.cloudTopY.sub(eye.y).div(dy)
      const enter = max(min(toBase, toTop), 0)
      const leave = min(max(toBase, toTop), limit)
      const step = max(leave.sub(enter).div(settings.cloudSteps), SHORTEST_STEP)
      const jitter = interleavedGradientNoise(pixel.add(this.noiseShift))
      const seen = float(1).toVar()
      const light = vec3(0).toVar()
      const weight = float(0).toVar()
      const weighted = float(0).toVar()

      const sun = u.sunDirection
      const mu = dot(direction, sun)
      const gloom = u.cloudGloom
      // Painted: warm sunlit tops, cool lavender undersides.
      const look = AIR_LOOK.clouds
      const shadeTint = vec3(1).mul(u.paintShadowTint)
      const shadeHue = mix(vec3(1), shadeTint.div(max(dot(shadeTint, vec3(0.2126, 0.7152, 0.0722)), 1e-4)), look.shadeTint)
      const sunLight = mix(vec3(1), vec3(1).mul(u.paintLightTint), look.litTint).mul(u.sunColor).mul(mix(1, 0.3, gloom)).mul(SUN_GAIN)
      // Clouds take the sky's light from above and cool lavender plus subtle warm twilight under-glow from below.
      const lowSun = float(1).sub(smoothstep(0.05, 0.35, sun.y)).mul(float(1).sub(u.night))
      const skyAbove = u.skyLight.mul(0.95).add(u.skyZenith.mul(0.2)).add(u.skyGlow.mul(0.32)).mul(mix(1, 0.72, gloom)).mul(SKY_GAIN)
      const skyBelow = shadeHue.mul(u.skyLight.mul(0.22).add(u.groundLight.mul(0.32))).add(u.skyGlow.mul(lowSun.mul(0.26))).mul(mix(1, 0.55, gloom)).mul(SKY_GAIN)
      const lobes = mix(phase(mu, BACK_G), phase(mu, FORWARD_G), FORWARD_SHARE)
      // Toward the sun the dark rim gives way to the silver lining.
      const powderShare = float(look.rim).mul(float(1).sub(smoothstep(0.2, 0.9, mu)))

      If(leave.greaterThan(enter), () => {
        Loop(settings.cloudSteps, ({ i }) => {
          const t = enter.add(float(i).add(jitter).mul(step))
          If(t.greaterThan(leave), () => {
            Break()
          })
          const point = eye.add(direction.mul(t))
          const density = field.density(point).toVar()
          If(density.greaterThan(0.002), () => {
            const sigma = density.mul(u.cloudExtinction)
            const toward = float(0).toVar()
            let last = 0
            for (let k = 0; k < settings.cloudLightSteps; k++) {
              const share = LIGHT_SHARES[Math.round((k * (LIGHT_SHARES.length - 1)) / Math.max(settings.cloudLightSteps - 1, 1))]!
              toward.addAssign(field.coarse(point.add(sun.mul(share * LIGHT_REACH))).mul((share - last) * LIGHT_REACH))
              last = share
            }
            const depth = toward.mul(u.cloudExtinction)
            const lit = float(0).toVar()
            for (let o = 0; o < OCTAVES; o++) {
              const keep = OCTAVE_LIGHT ** o
              const deep = OCTAVE_DEPTH ** o
              lit.addAssign(exp(depth.mul(-deep)).mul(keep).mul(o === 0 ? lobes : mix(phase(mu, BACK_G * deep), phase(mu, FORWARD_G * deep), FORWARD_SHARE)))
            }
            const powder = mix(float(1), float(1).sub(exp(sigma.mul(-2 * POWDER_METRES))).mul(1.6), powderShare)
            const height = clamp(field.heightIn(point.y), 0, 1)
            // The cloud above a point shades it from the sky too, so thick parts of a deck and a cumulus base read darker.
            const ambient = mix(skyBelow, skyAbove, smoothstep(0, 1, height)).mul(exp(depth.mul(-SKY_SHADE)).mul(0.55).add(0.45))
            const source = sunLight.mul(lit).mul(powder).add(ambient)
            const through = exp(sigma.mul(step).negate())
            const taken = seen.mul(float(1).sub(through))
            light.addAssign(source.mul(taken))
            weight.addAssign(taken)
            weighted.addAssign(taken.mul(t))
            seen.mulAssign(through)
          })
          If(seen.lessThan(0.015), () => {
            Break()
          })
        })
      })
      const front = select(weight.greaterThan(1e-4), weighted.div(max(weight, 1e-4)), limit)
      const { kept, air } = airAlong(u, sky, front, eye.y, eye.y.add(direction.y.mul(front)), direction)
      const covered = float(1).sub(seen)
      marchColour.assign(vec4(light.mul(kept).add(air.mul(vec3(1).sub(kept)).mul(covered)), seen))
      marchInfo.assign(vec4(front.div(1000), limit.div(1000), 0, 1))
      return vec4(0)
    })()
    this.marchMaterial.outputNode = outputStruct(marchColour, marchInfo)

    // 3. Resolve.
    const resolvedColour = property('vec4')
    const resolvedInfo = property('vec4')
    this.resolveMaterial.name = 'clouds resolve'
    this.resolveMaterial.colorNode = Fn(() => {
      const pixel = uv().mul(this.bufferSize).floor()
      const bufferUV = pixel.add(0.5).div(this.bufferSize)
      const block = pixel.div(2).floor()
      const offset = pixel.sub(block.mul(2))
      const fresh = offset.x.equal(this.marchPixel.x).and(offset.y.equal(this.marchPixel.y))
      const blockUV = block.add(0.5).div(this.marchSize)
      const marched = this.marchColour.sample(blockUV)
      const marchedInfo = this.marchInfo.sample(blockUV)
      const nearby = this.marchColour.sample(bufferUV)
      const nearbyInfo = this.marchInfo.sample(bufferUV)
      const metres = select(fresh, marchedInfo.r, nearbyInfo.r).mul(1000)
      const screen = screenOf(bufferUV)
      // The cloud seen here stood a drift step upwind last frame.
      const world = this.eye.add(rayOf(screen).mul(min(metres, FARTHEST))).sub(vec3(this.driftStep.x, 0, this.driftStep.y))
      const clip = this.lastViewProjection.mul(vec4(world, 1))
      const before = bufferOf(getScreenPositionFromClip(clip))
      const inside = clip.w.greaterThan(0).and(before.x.greaterThanEqual(0)).and(before.x.lessThanEqual(1)).and(before.y.greaterThanEqual(0)).and(before.y.lessThanEqual(1))
      const old = this.previousColour.sample(before)
      const oldInfo = this.previousInfo.sample(before)
      // A cloud last frame that ground now stands in front of is gone, not reprojected.
      const ground = groundLimit(screen)
      const hidden = oldInfo.r.mul(1000).greaterThan(ground.mul(1.1)).and(old.a.lessThan(0.99))
      const good = inside.and(hidden.not()).and(this.historyOn.greaterThan(0.5))
      const newColour = select(fresh, marched, nearby)
      const newInfo = select(fresh, marchedInfo, nearbyInfo)
      const share = select(fresh, float(FRESH_SHARE), float(0))
      resolvedColour.assign(select(good, mix(old, newColour, share), newColour))
      resolvedInfo.assign(vec4(select(good, mix(oldInfo.r, newInfo.r, share), newInfo.r), ground.div(1000), 0, 1))
      return vec4(0)
    })()
    this.resolveMaterial.outputNode = outputStruct(resolvedColour, resolvedInfo)

    // 4. God rays: open sky toward the sun, in steps along the screen.
    this.raysMaterial.name = 'god rays'
    this.raysMaterial.fragmentNode = Fn(() => {
      const bufferUV = uv()
      const screen = screenOf(bufferUV)
      const toSun = this.sunScreen.xy.sub(screen)
      const jitter = interleavedGradientNoise(bufferUV.mul(this.bufferSize).add(this.noiseShift))
      const open = float(0).toVar()
      If(this.sunScreen.z.greaterThan(0.001), () => {
        Loop(settings.godRayTaps, ({ i }) => {
          const tap = screen.add(toSun.mul(float(i).add(jitter).div(settings.godRayTaps)))
          const onScreen = tap.x.greaterThanEqual(0).and(tap.x.lessThanEqual(1)).and(tap.y.greaterThanEqual(0)).and(tap.y.lessThanEqual(1))
          const skyThere = isSky(this.depth.sample(clamp(tap, 0, 1)).r)
          const clear = this.resolvedColour.sample(bufferOf(tap)).a
          open.addAssign(select(onScreen.and(skyThere), clear, float(0)))
        })
      })
      return vec4(open.div(settings.godRayTaps), 0, 0, 1)
    })()

    this.copyMaterial.name = 'clouds copy'
    this.copyMaterial.fragmentNode = Fn(() => {
      const c = this.resolvedColour.sample(uv())
      return vec4(max(c.rgb, vec3(0)), clamp(c.a, 0, 1))
    })()

    for (const material of [this.shadowMaterial, this.marchMaterial, this.resolveMaterial, this.copyMaterial, this.raysMaterial]) material.needsUpdate = true
    return this.latest.rays
  }

  /**
   * Buffer UV for a point in view space of the jittered scene pass: the
   * buffer is drawn without jitter, so a plain screen UV would read it half a
   * scene pixel off, a different way each frame.
   */
  bufferAt(viewPosition: Node<'vec3'>): Node<'vec2'> {
    const screen = getScreenPositionFromClip(this.projection.mul(vec4(viewPosition, 1)))
    return screen.add(OVERSCAN).div(1 + 2 * OVERSCAN)
  }

  /** The god rays' pull toward the sun on screen: xy the sun's place, z 0 to 1 how much they show. */
  sunOnScreen(): Node<'vec3'> {
    return this.sunScreen
  }

  override dispose(): void {
    const u = this.frameUniforms
    if (u.cloudShadow.value === this.shadowTarget.texture) u.cloudShadow.value = u.cloudShadowFallback
    for (const target of [this.march, ...this.history, this.cloudOutput, this.raysTarget, this.shadowTarget]) target.dispose()
    for (const material of [this.shadowMaterial, this.marchMaterial, this.resolveMaterial, this.copyMaterial, this.raysMaterial]) material.dispose()
    super.dispose()
  }
}
